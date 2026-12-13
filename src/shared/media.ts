import type { BatchOutputOptions } from './types';

export const SUPPORTED_VIDEO_EXTENSIONS = ['.mp4', '.mov', '.webm', '.mkv', '.avi', '.m4v'] as const;
export const SUPPORTED_IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp', '.bmp'] as const;

const VIDEO_EXT_SET = new Set<string>(SUPPORTED_VIDEO_EXTENSIONS);
const IMAGE_EXT_SET = new Set<string>(SUPPORTED_IMAGE_EXTENSIONS);

export function isImageFile(filePath: string): boolean {
  if (!filePath || typeof filePath !== 'string') return false;
  const match = filePath.match(/\.([a-zA-Z0-9]+)$/);
  if (!match) return false;
  return IMAGE_EXT_SET.has(`.${match[1].toLowerCase()}`);
}

export function isVideoFile(filePath: string): boolean {
  if (!filePath || typeof filePath !== 'string') return false;
  const match = filePath.match(/\.([a-zA-Z0-9]+)$/);
  if (!match) return false;
  return VIDEO_EXT_SET.has(`.${match[1].toLowerCase()}`);
}

export function isSupportedMediaFile(filePath: string): boolean {
  return isImageFile(filePath) || isVideoFile(filePath);
}

export function getImageMimeInfo(filePath: string): { mimeType: string; outputExt: string } {
  const match = filePath ? filePath.match(/\.([a-zA-Z0-9]+)$/) : null;
  const ext = match ? `.${match[1].toLowerCase()}` : '.png';
  switch (ext) {
    case '.jpg':
    case '.jpeg':
      return { mimeType: 'image/jpeg', outputExt: ext };
    case '.webp':
      return { mimeType: 'image/webp', outputExt: '.webp' };
    case '.bmp':
      return { mimeType: 'image/png', outputExt: '.png' };
    case '.png':
    default:
      return { mimeType: 'image/png', outputExt: '.png' };
  }
}

export function buildNonCollidingOutputPath(
  inputPath: string,
  targetExt: string,
  existsFn: (candidate: string) => boolean,
  pathApi: { dirname(p: string): string; extname(p: string): string; basename(p: string, ext?: string): string; join(...parts: string[]): string },
  options?: BatchOutputOptions
): string {
  if (options?.outputPath) {
    return options.outputPath;
  }

  const ext = pathApi.extname(inputPath);
  const base = pathApi.basename(inputPath, ext);
  const dir = options?.outDir || pathApi.dirname(inputPath);
  const suffix = options?.outDir && options?.keepName ? '' : '_gemini_removed';
  let candidate = pathApi.join(dir, `${base}${suffix}${targetExt}`);

  if (options?.overwrite) {
    return candidate;
  }

  let counter = 1;
  while (existsFn(candidate)) {
    candidate = pathApi.join(dir, `${base}${suffix}_${counter}${targetExt}`);
    counter++;
  }
  return candidate;
}
