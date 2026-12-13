import fs from 'node:fs';
import path from 'node:path';
import { isSupportedMediaFile, isImageFile, getImageMimeInfo, buildNonCollidingOutputPath } from '../shared/media';
import type { BatchOutputOptions, CliSummary, GPUMode } from '../shared/types';

export interface ParsedCliArgs {
  isCli: boolean;
  help: boolean;
  version: boolean;
  files: string[];
  rawInputs: string[];
  manifestPaths: string[];
  outputPath?: string;
  outDir?: string;
  overwrite: boolean;
  keepName: boolean;
  recursive: boolean;
  gpuMode: GPUMode;
  json: boolean;
  jsonl: boolean;
  quiet: boolean;
  dryRun: boolean;
  failOnSkip: boolean;
  errors: string[];
}

const VALID_GPU_MODES = new Set<GPUMode>(['preferred', 'strict', 'cpu-only']);

const CLI_ONLY_FLAGS = new Set([
  '--cli',
  '--headless',
  '-h',
  '--help',
  '-v',
  '--version',
  '-o',
  '--output',
  '-d',
  '--out-dir',
  '--overwrite',
  '--keep-name',
  '-r',
  '--recursive',
  '--gpu',
  '--json',
  '--jsonl',
  '-q',
  '--quiet',
  '--dry-run',
  '--fail-on-skip',
]);

const CHROMIUM_PASSTHROUGH_PREFIXES = [
  '--no-sandbox',
  '--disable-gpu',
  '--enable-logging',
  '--log-level',
  '--user-data-dir',
  '--remote-debugging-port',
  '--inspect',
  '--headless',
  '--ozone-platform',
  '--use-gl',
];

function isChromiumPassthrough(arg: string): boolean {
  return CHROMIUM_PASSTHROUGH_PREFIXES.some(prefix => arg === prefix || arg.startsWith(`${prefix}=`));
}

export function readManifestFiles(manifestPath: string, deleteAfterRead = false): string[] {
  if (!manifestPath || !fs.existsSync(manifestPath)) {
    return [];
  }
  try {
    const buf = fs.readFileSync(manifestPath);
    const content = buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe
      ? buf.toString('utf16le')
      : buf.toString('utf8');
    const parsed = JSON.parse(content);
    const files = Array.isArray(parsed?.files)
      ? parsed.files.filter((f: unknown): f is string => typeof f === 'string' && f.length > 0)
      : [];
    if (deleteAfterRead) {
      fs.unlink(manifestPath, () => {});
    }
    return files;
  } catch {
    return [];
  }
}

function collectMediaFromDirectory(dirPath: string, recursive: boolean, out: string[]): void {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (recursive) {
        collectMediaFromDirectory(fullPath, true, out);
      }
    } else if (entry.isFile() && isSupportedMediaFile(fullPath)) {
      out.push(fullPath);
    }
  }
}

export function resolveCliInputs(
  rawInputs: string[],
  options: { recursive: boolean; cwd?: string }
): { files: string[]; errors: string[] } {
  const cwd = options.cwd ?? process.cwd();
  const resolved: string[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();

  const pushUnique = (filePath: string) => {
    const normalized = path.resolve(filePath);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      resolved.push(normalized);
    }
  };

  for (const input of rawInputs) {
    const abs = path.resolve(cwd, input);
    if (!fs.existsSync(abs)) {
      errors.push(`Input path not found: ${input}`);
      continue;
    }

    const stat = fs.statSync(abs);
    if (stat.isDirectory()) {
      const dirFiles: string[] = [];
      collectMediaFromDirectory(abs, options.recursive, dirFiles);
      for (const f of dirFiles) {
        pushUnique(f);
      }
    } else if (stat.isFile()) {
      if (!isSupportedMediaFile(abs)) {
        errors.push(`Unsupported media format: ${input}`);
      } else {
        pushUnique(abs);
      }
    }
  }

  return { files: resolved, errors };
}

export function parseCliArgs(rawArgs: string[], cwd = process.cwd()): ParsedCliArgs {
  const result: ParsedCliArgs = {
    isCli: false,
    help: false,
    version: false,
    files: [],
    rawInputs: [],
    manifestPaths: [],
    overwrite: false,
    keepName: false,
    recursive: false,
    gpuMode: 'preferred',
    json: false,
    jsonl: false,
    quiet: false,
    dryRun: false,
    failOnSkip: false,
    errors: [],
  };

  let stopFlags = false;

  const readValue = (flag: string, inlineValue: string | undefined, idx: number): { value?: string; nextIdx: number } => {
    if (inlineValue !== undefined) {
      if (!inlineValue) {
        result.errors.push(`Missing value for ${flag}`);
      }
      return { value: inlineValue, nextIdx: idx };
    }
    const next = rawArgs[idx + 1];
    if (!next || next.startsWith('-')) {
      result.errors.push(`Missing value for ${flag}`);
      return { value: undefined, nextIdx: idx };
    }
    return { value: next, nextIdx: idx + 1 };
  };

  for (let i = 0; i < rawArgs.length; i++) {
    const arg = rawArgs[i];
    if (!arg) continue;

    if (stopFlags) {
      result.rawInputs.push(arg);
      continue;
    }

    if (arg === '--') {
      stopFlags = true;
      continue;
    }

    const eqIdx = arg.indexOf('=');
    const flag = eqIdx >= 0 ? arg.slice(0, eqIdx) : arg;
    const inlineVal = eqIdx >= 0 ? arg.slice(eqIdx + 1) : undefined;

    if (CLI_ONLY_FLAGS.has(flag)) {
      result.isCli = true;
    }

    if (flag === '--cli' || flag === '--headless') {
      result.isCli = true;
    } else if (flag === '-h' || flag === '--help') {
      result.help = true;
    } else if (flag === '-v' || flag === '--version') {
      result.version = true;
    } else if (flag === '-o' || flag === '--output') {
      const { value, nextIdx } = readValue(flag, inlineVal, i);
      i = nextIdx;
      if (value) result.outputPath = path.resolve(cwd, value);
    } else if (flag === '-d' || flag === '--out-dir') {
      const { value, nextIdx } = readValue(flag, inlineVal, i);
      i = nextIdx;
      if (value) result.outDir = path.resolve(cwd, value);
    } else if (flag === '--overwrite') {
      result.overwrite = true;
    } else if (flag === '--keep-name') {
      result.keepName = true;
    } else if (flag === '-r' || flag === '--recursive') {
      result.recursive = true;
    } else if (flag === '--gpu') {
      const { value, nextIdx } = readValue(flag, inlineVal, i);
      i = nextIdx;
      if (value) {
        if (VALID_GPU_MODES.has(value as GPUMode)) {
          result.gpuMode = value as GPUMode;
        } else {
          result.errors.push(`Invalid --gpu mode "${value}". Expected: preferred, strict, or cpu-only.`);
        }
      }
    } else if (flag === '--json') {
      result.json = true;
    } else if (flag === '--jsonl') {
      result.jsonl = true;
    } else if (flag === '-q' || flag === '--quiet') {
      result.quiet = true;
    } else if (flag === '--dry-run') {
      result.dryRun = true;
    } else if (flag === '--fail-on-skip') {
      result.failOnSkip = true;
    } else if (flag === '--manifest') {
      const { value, nextIdx } = readValue(flag, inlineVal, i);
      i = nextIdx;
      if (value) result.manifestPaths.push(path.resolve(cwd, value));
    } else if (arg.startsWith('-')) {
      if (!isChromiumPassthrough(arg)) {
        result.errors.push(`Unknown option: ${arg}`);
      }
    } else {
      result.rawInputs.push(arg);
    }
  }

  if (result.outputPath && result.outDir) {
    result.errors.push('Cannot use --output and --out-dir together.');
  }

  if (result.json && result.jsonl) {
    result.errors.push('Cannot use --json and --jsonl together.');
  }

  if (!result.isCli) {
    // Preserve non-CLI behavior when only plain paths or --manifest are passed (Explorer launch)
    const manifestFiles = result.manifestPaths.flatMap(mp => readManifestFiles(mp, true));
    const directFiles = result.rawInputs.filter(p => {
      if (fs.existsSync(p)) {
        try {
          if (fs.statSync(p).isDirectory()) return false;
        } catch {}
        return true;
      }
      return !p.endsWith('.js') && !p.endsWith('.ts') && !p.endsWith('.json');
    });
    result.files = [...manifestFiles, ...directFiles];
    return result;
  }

  if (result.help || result.version) {
    return result;
  }

  const manifestFiles = result.manifestPaths.flatMap(mp => {
    if (!fs.existsSync(mp)) {
      result.errors.push(`Manifest file not found: ${mp}`);
      return [];
    }
    return readManifestFiles(mp, false);
  });

  const combinedInputs = [...manifestFiles, ...result.rawInputs];
  if (combinedInputs.length === 0) {
    result.errors.push('No input files or directories specified.');
    return result;
  }

  const resolved = resolveCliInputs(combinedInputs, { recursive: result.recursive, cwd });
  result.files = resolved.files;
  result.errors.push(...resolved.errors);

  if (result.files.length === 0 && result.errors.length === 0) {
    result.errors.push('No supported video or image files found.');
  }

  if (result.outputPath && result.files.length > 1) {
    result.errors.push('--output (-o) can only be used with a single input file. Use --out-dir (-d) for batches.');
  }

  return result;
}

export function previewCliOutputPath(inputPath: string, options?: BatchOutputOptions): string {
  const targetExt = isImageFile(inputPath)
    ? getImageMimeInfo(options?.outputPath || inputPath).outputExt
    : '.mp4';
  return buildNonCollidingOutputPath(inputPath, targetExt, fs.existsSync, path, options);
}

export function computeCliExitCode(summary: CliSummary, failOnSkip = false): number {
  if (!summary.ok || summary.summary.failed > 0 || summary.summary.cancelled > 0) {
    return 1;
  }
  if (failOnSkip && summary.summary.skipped > 0) {
    return 1;
  }
  return 0;
}

export function formatHelpText(commandName = 'ai-watermark-remover'): string {
  return `AI Watermark Remover — Local CLI for removing AI watermarks from videos and images

Usage:
  ${commandName} [options] <file_or_dir...>
  "AI Watermark Remover.exe" --cli [options] <file_or_dir...>

Options:
  --cli, --headless        Run headless without opening the GUI window
  -o, --output <file>      Output file path (single input file only)
  -d, --out-dir <dir>      Output directory for processed files
  --overwrite              Overwrite existing output instead of adding _1, _2
  --keep-name              With --out-dir, keep original filename (no _gemini_removed suffix)
  -r, --recursive          Recursively scan directories for supported media
  --gpu <mode>             preferred (default) | strict | cpu-only
  --manifest <file>        Read input file paths from JSON {"files": [...]}
  --json                   Print machine-readable JSON summary to stdout
  --jsonl                  Stream newline-delimited JSON events to stdout
  -q, --quiet              Suppress progress logs
  --dry-run                Validate inputs and preview outputs without processing
  --fail-on-skip           Exit with code 1 if any file has no detected watermark
  -h, --help               Show this help message
  -v, --version            Show version

Supported Formats:
  Video: .mp4, .mov, .webm, .m4v, .mkv, .avi (exports .mp4)
  Image: .png, .jpg, .jpeg, .webp, .bmp (exports matching format; .bmp -> .png)

Exit Codes:
  0  All files completed (or skipped cleanly when no watermark found)
  1  Processing failure, strict GPU error, or no valid inputs
  2  Invalid CLI arguments

Examples:
  ${commandName} photo.png --json
  ${commandName} clip.mp4 -o clean.mp4 --gpu preferred
  ${commandName} ./raw_media -r -d ./clean_media --overwrite --json
`;
}
