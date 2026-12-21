import type { JobRecord, GPUMode, BatchOutputOptions } from '../shared/types';
import {
  SUPPORTED_VIDEO_EXTENSIONS,
  SUPPORTED_IMAGE_EXTENSIONS,
  isImageFile,
  isVideoFile,
  isSupportedMediaFile,
  getImageMimeInfo,
  buildNonCollidingOutputPath,
} from '../shared/media';
import { detectCapabilities, selectOrtProvider, type OrtProvider } from './gpuPolicy';
import { configureOrt, getModelPath, loadModel } from './modelLoader';
import { createOnnxBridge } from './onnxBridge';
import { polishWatermarkOutline } from './residualPolish';
import {
  inspectGeminiVideoFile,
  detectGeminiVideoWatermark,
  removeGeminiVideoWatermark,
} from '../vendor/video/videoExport.js';
import {
  applyVideoResidualCleanupAsync,
  VIDEO_DENOISE_BACKENDS,
} from '../vendor/video/videoCleanupBackends.js';
import { resolveAllenkFdncnnRuntimeProfile } from '../vendor/video/videoDenoiseRuntimePolicy.js';
import { getAutomaticVideoPresetConfig } from '../vendor/video/videoPresetPolicy.js';
import { WatermarkEngine } from '../vendor/core/watermarkEngine.js';
import nodePath from 'node:path';
import nodeFs from 'node:fs';

export {
  SUPPORTED_VIDEO_EXTENSIONS,
  SUPPORTED_IMAGE_EXTENSIONS,
  isImageFile,
  isVideoFile,
  isSupportedMediaFile,
  getImageMimeInfo,
};

export type ProgressCallback = (update: Partial<JobRecord>) => void;

export interface PipelineOptions extends BatchOutputOptions {
  gpuMode: GPUMode;
  onProgress: ProgressCallback;
  signal: AbortSignal;
}

let cachedProvider: OrtProvider | null = null;

export async function initEngine(gpuMode: GPUMode): Promise<OrtProvider> {
  if (cachedProvider) return cachedProvider;
  const caps = await detectCapabilities();
  const provider = selectOrtProvider(caps, gpuMode);
  configureOrt(provider, caps.threadCount);
  cachedProvider = provider;
  return provider;
}

async function createFdncnnCleanupRuntime(
  position: { width?: number; height?: number } | null | undefined,
  provider: OrtProvider,
  isVeoText = false
): Promise<{ bridge: any; padding: number } | null> {
  if (!position || !position.width) return null;
  try {
    const profile = resolveAllenkFdncnnRuntimeProfile(position);
    const watermarkSize = Math.max(Number(position.width) || 0, Number(position.height ?? position.width) || 0);
    const modelPath = getModelPath(watermarkSize, isVeoText);
    const session = await loadModel(modelPath, provider);
    const bridge = await createOnnxBridge({
      session,
      executionProvider: provider,
      width: profile.modelWidth,
      height: profile.modelHeight,
    });
    return { bridge, padding: profile.padding };
  } catch (err) {
    console.warn('FDnCNN cleanup runtime unavailable, falling back to canvas cleanup:', err);
    return null;
  }
}

export async function processVideoFile(
  filePath: string,
  jobId: string,
  options: PipelineOptions
): Promise<{ outputPath: string; skipped: boolean }> {
  const { gpuMode, onProgress, signal } = options;

  onProgress({ id: jobId, stage: 'initializing', progress: 2 });

  const provider = await initEngine(gpuMode);
  onProgress({ id: jobId, gpuBackend: provider, progress: 5 });

  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');

  // Build File object from path
  const fileBuffer = nodeFs.readFileSync(filePath);
  const fileName = nodePath.basename(filePath);
  const file = new File([fileBuffer], fileName);
  onProgress({ id: jobId, fileSizeBytes: fileBuffer.byteLength });

  const info = await inspectGeminiVideoFile(file);
  onProgress({ id: jobId, stage: 'detecting', progress: 10, framesTotal: info?.frameCountEstimate ?? 0 });

  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');

  onProgress({ id: jobId, stage: 'detecting', progress: 15 });
  const detected = await detectGeminiVideoWatermark(file, {
    sampleCount: 6,
    signal,
    onProgress: (p: any) => {
      const pct = typeof p === 'number' ? p : p?.progress ?? 0;
      onProgress({ id: jobId, progress: 15 + Math.round(pct * 15) });
    },
  });

  const detection = detected?.detection ?? detected;
  if (!detection || !detection.isConfident) {
    onProgress({ id: jobId, stage: 'skipped', progress: 100 });
    return { outputPath: '', skipped: true };
  }

  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');

  onProgress({ id: jobId, stage: 'removing', progress: 30 });

  const outputPath = buildOutputPath(filePath, options);

  const preset = getAutomaticVideoPresetConfig(detection, info);
  const isVeoText = detection?.watermarkKind === 'veo-text';
  const fdncnn = preset.denoiseBackend === VIDEO_DENOISE_BACKENDS.ALLENK_FDNCNN_BROWSER_SPIKE
    ? await createFdncnnCleanupRuntime(detection?.position, provider, isVeoText)
    : null;

  let lastProgressUpdate = 0;

  const result = await removeGeminiVideoWatermark(file, {
    detection: detected,
    executionProvider: provider,
    hardwareAcceleration: 'prefer-hardware',
    latencyMode: 'realtime',
    alphaGain: preset.alphaGain,
    adaptiveAlpha: preset.adaptiveAlpha,
    highQualityCleanup: preset.highQualityCleanup,
    denoiseBackend: fdncnn ? preset.denoiseBackend : VIDEO_DENOISE_BACKENDS.CANVAS_FOOTPRINT_POLISH,
    edgeDenoiseStrength: preset.edgeDenoiseStrength,
    residualCleanupStrength: preset.residualCleanupStrength,
    allenkFdncnnRuntime: fdncnn?.bridge,
    allenkFdncnnPadding: fdncnn?.padding,
    onProgress: (progressInfo: any, totalFrames?: number) => {
      let current = 0;
      let total = 0;
      let pctRatio = 0;

      if (typeof progressInfo === 'object' && progressInfo !== null) {
        current = progressInfo.processedFrames ?? 0;
        total = progressInfo.frameEstimate ?? totalFrames ?? 0;
        pctRatio = typeof progressInfo.progress === 'number' ? progressInfo.progress : (total > 0 ? current / total : 0);
      } else if (typeof progressInfo === 'number') {
        current = progressInfo;
        total = totalFrames ?? 0;
        pctRatio = total > 0 ? current / total : 0;
      }

      const now = performance.now();
      // Throttle React state updates to at most once per 80ms (avoids freezing the encoder loop)
      if (now - lastProgressUpdate < 80 && current < total && current > 0) {
        return;
      }
      lastProgressUpdate = now;

      const pct = Math.min(88, 30 + Math.round(pctRatio * 55));
      onProgress({ id: jobId, stage: 'removing', progress: pct, framesCurrent: current, framesTotal: total });
    },
    signal,
  });

  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');

  onProgress({ id: jobId, stage: 'exporting', progress: 90 });

  // Write output blob to disk
  nodeFs.mkdirSync(nodePath.dirname(outputPath), { recursive: true });
  const arrayBuffer = await result.blob.arrayBuffer();
  nodeFs.writeFileSync(outputPath, Buffer.from(arrayBuffer));

  onProgress({ id: jobId, stage: 'completed', progress: 100, outputPath });
  return { outputPath, skipped: false };
}

function resolveOutputPath(
  inputPath: string,
  targetExt: string,
  options?: BatchOutputOptions
): string {
  return buildNonCollidingOutputPath(inputPath, targetExt, nodeFs.existsSync, nodePath, options);
}

export function buildOutputPath(inputPath: string, options?: BatchOutputOptions): string {
  return resolveOutputPath(inputPath, '.mp4', options);
}

export function buildImageOutputPath(
  inputPath: string,
  outputExt?: string,
  options?: BatchOutputOptions
): string {
  const ext = nodePath.extname(inputPath);
  const targetExt = outputExt || ext || '.png';
  return resolveOutputPath(inputPath, targetExt, options);
}

export function previewOutputPath(inputPath: string, options?: BatchOutputOptions): string {
  if (isImageFile(inputPath)) {
    const mimeInfo = getImageMimeInfo(options?.outputPath || inputPath);
    return buildImageOutputPath(inputPath, mimeInfo.outputExt, options);
  }
  return buildOutputPath(inputPath, options);
}

export async function exportCanvasToBlob(canvas: any, mimeType: string): Promise<Blob> {
  const tryExport = async (type: string) => {
    if (typeof canvas?.convertToBlob === 'function') {
      return await canvas.convertToBlob({ type, quality: 0.95 });
    }
    if (typeof canvas?.toBlob === 'function') {
      return await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((blob: Blob | null) => {
          if (blob) resolve(blob);
          else reject(new Error('Failed to encode image blob'));
        }, type, 0.95);
      });
    }
    throw new Error('Canvas blob export API is unavailable');
  };

  try {
    return await tryExport(mimeType);
  } catch (err) {
    if (mimeType !== 'image/png') {
      return await tryExport('image/png');
    }
    throw err;
  }
}

async function loadImageSource(blob: Blob): Promise<{ source: any; cleanup: () => void }> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    return {
      source: bitmap,
      cleanup: () => {
        try {
          bitmap.close();
        } catch {}
      },
    };
  }
  if (typeof Image !== 'undefined') {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Failed to load image file'));
      img.src = url;
    });
    return {
      source: img,
      cleanup: () => {
        URL.revokeObjectURL(url);
      },
    };
  }
  throw new Error('Image decoding runtime is unavailable');
}

export async function processImageFile(
  filePath: string,
  jobId: string,
  options: PipelineOptions
): Promise<{ outputPath: string; skipped: boolean }> {
  const { gpuMode, onProgress, signal } = options;

  onProgress({ id: jobId, stage: 'initializing', progress: 5, mediaType: 'image' });

  const provider = await initEngine(gpuMode);
  onProgress({ id: jobId, gpuBackend: provider, progress: 15 });

  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');

  const fileBuffer = nodeFs.readFileSync(filePath);
  const fileSize = fileBuffer.byteLength;
  onProgress({ id: jobId, fileSizeBytes: fileSize, stage: 'detecting', progress: 25 });

  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');

  const mimeInfo = getImageMimeInfo(filePath);
  const blob = new Blob([fileBuffer], { type: mimeInfo.mimeType });
  const { source, cleanup } = await loadImageSource(blob);

  if (signal.aborted) {
    cleanup();
    throw new DOMException('Cancelled', 'AbortError');
  }

  onProgress({ id: jobId, stage: 'removing', progress: 50 });

  let processedCanvas: any;
  let engine: any;
  try {
    engine = await WatermarkEngine.create();
    processedCanvas = await engine.removeWatermarkFromImage(source, {
      adaptiveMode: true,
    });
  } finally {
    cleanup();
  }

  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');

  const meta = processedCanvas?.__watermarkMeta;
  const isApplied = Boolean(meta?.applied);
  if (!isApplied) {
    onProgress({ id: jobId, stage: 'skipped', progress: 100 });
    return { outputPath: '', skipped: true };
  }

  if (meta?.position && engine) {
    try {
      const ctx = processedCanvas.getContext('2d', { willReadFrequently: true });
      const alphaKey = meta?.config?.alphaVariant === '20260520'
        ? '96-20260520'
        : (meta?.size || Math.max(meta.position.width || 0, meta.position.height || 0));
      const alphaMap = await engine.getAlphaMap(alphaKey);
      const fdncnn = await createFdncnnCleanupRuntime(meta.position, provider, false);
      if (ctx && alphaMap) {
        await applyVideoResidualCleanupAsync(ctx, meta.position, alphaMap, {
          denoiseBackend: fdncnn
            ? VIDEO_DENOISE_BACKENDS.ALLENK_FDNCNN_BROWSER_SPIKE
            : VIDEO_DENOISE_BACKENDS.CANVAS_FOOTPRINT_POLISH,
          allenkFdncnnRuntime: fdncnn?.bridge,
          allenkFdncnnPadding: fdncnn?.padding,
          edgeDenoiseStrength: fdncnn ? 1.8 : 1.0,
          residualCleanupStrength: fdncnn ? 0.5 : 1.0,
        });
        polishWatermarkOutline(ctx, meta.position, alphaMap);
      }
    } catch (cleanupErr) {
      console.warn('Post-removal image cleanup skipped:', cleanupErr);
    }
  }

  onProgress({ id: jobId, stage: 'exporting', progress: 85 });

  const exportMimeInfo = options.outputPath ? getImageMimeInfo(options.outputPath) : mimeInfo;
  const outputPath = buildImageOutputPath(filePath, exportMimeInfo.outputExt, options);
  nodeFs.mkdirSync(nodePath.dirname(outputPath), { recursive: true });
  const outputBlob = await exportCanvasToBlob(processedCanvas, exportMimeInfo.mimeType);
  const arrayBuffer = await outputBlob.arrayBuffer();
  nodeFs.writeFileSync(outputPath, Buffer.from(arrayBuffer));

  onProgress({ id: jobId, stage: 'completed', progress: 100, outputPath });
  return { outputPath, skipped: false };
}

export async function processMediaFile(
  filePath: string,
  jobId: string,
  options: PipelineOptions
): Promise<{ outputPath: string; skipped: boolean }> {
  if (isImageFile(filePath)) {
    return processImageFile(filePath, jobId, options);
  }
  return processVideoFile(filePath, jobId, options);
}
