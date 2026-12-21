import * as ort from 'onnxruntime-web';
import nodeFs from 'node:fs';
import nodePath from 'node:path';
import { pathToFileURL } from 'node:url';
import type { OrtProvider } from './gpuPolicy';

const sessionCache = new Map<string, ort.InferenceSession>();
let configured = false;

function findExistingDir(candidates: Array<string | undefined>): string | null {
  for (const dir of candidates) {
    if (dir && nodeFs.existsSync(dir)) {
      return dir;
    }
  }
  return null;
}

function getResourceBaseDirs(): string[] {
  const dirs: string[] = [];
  if (typeof process !== 'undefined' && (process as any).resourcesPath) {
    dirs.push((process as any).resourcesPath);
  }
  if (typeof __dirname === 'string') {
    dirs.push(nodePath.resolve(__dirname, '../../resources'));
    dirs.push(nodePath.resolve(__dirname, '../resources'));
  }
  if (typeof process !== 'undefined' && typeof process.cwd === 'function') {
    dirs.push(nodePath.resolve(process.cwd(), 'resources'));
  }
  return dirs;
}

export function resolveOnnxRuntimeDir(): string | null {
  const candidates = getResourceBaseDirs().map(base => nodePath.join(base, 'onnxruntime'));
  return findExistingDir(candidates);
}

export function resolveModelFilePath(modelPath: string): string {
  if (nodeFs.existsSync(modelPath)) {
    return modelPath;
  }
  const rel = modelPath.replace(/^\.\//, '');
  const candidates = getResourceBaseDirs().map(base => nodePath.join(base, rel));
  return findExistingDir(candidates) || modelPath;
}

export function configureOrt(_provider: OrtProvider, threadCount: number): void {
  if (configured) return;
  configured = true;
  const ortDir = resolveOnnxRuntimeDir();
  if (ortDir) {
    const dirUrl = pathToFileURL(ortDir).href;
    ort.env.wasm.wasmPaths = dirUrl.endsWith('/') ? dirUrl : `${dirUrl}/`;
  } else {
    ort.env.wasm.wasmPaths = './onnxruntime/';
  }
  ort.env.wasm.numThreads = threadCount;
}

export async function loadModel(
  modelPath: string,
  provider: OrtProvider
): Promise<ort.InferenceSession> {
  const resolvedPath = resolveModelFilePath(modelPath);
  const key = `${provider}:${resolvedPath}`;
  if (sessionCache.has(key)) return sessionCache.get(key)!;

  const sessionInput: string | Uint8Array = nodeFs.existsSync(resolvedPath)
    ? new Uint8Array(nodeFs.readFileSync(resolvedPath))
    : resolvedPath;

  const session = await ort.InferenceSession.create(sessionInput as any, {
    executionProviders: [provider === 'webgpu' ? { name: 'webgpu' } : 'wasm'],
    graphOptimizationLevel: 'all',
  });
  sessionCache.set(key, session);
  return session;
}

export function getModelPath(watermarkSize: number, isVeoText: boolean): string {
  if (isVeoText) return './models/allenk-fdncnn/model_core_fp32_86x74.onnx';
  if (watermarkSize <= 56) return './models/allenk-fdncnn/model_core_fp32_104.onnx';
  return './models/allenk-fdncnn/model_core_fp32_200.onnx';
}

export function releaseAll(): void {
  for (const s of sessionCache.values()) s.release();
  sessionCache.clear();
  configured = false;
}
