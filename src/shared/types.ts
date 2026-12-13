export type ProcessingStage =
  | 'queued'
  | 'initializing'
  | 'detecting'
  | 'removing'
  | 'exporting'
  | 'completed'
  | 'skipped'
  | 'failed'
  | 'cancelled';

export type GPUMode = 'preferred' | 'strict' | 'cpu-only';

export type MediaType = 'video' | 'image';

export interface JobRecord {
  id: string;
  filePath: string;
  fileName: string;
  fileSizeBytes: number;
  stage: ProcessingStage;
  progress: number;
  framesCurrent: number;
  framesTotal: number;
  errorMessage?: string;
  outputPath?: string;
  startedAt?: number;
  completedAt?: number;
  gpuBackend?: string;
  mediaType?: MediaType;
}

export interface BatchState {
  jobs: JobRecord[];
  total: number;
  completed: number;
  failed: number;
  skipped: number;
  cancelled: number;
  isRunning: boolean;
  gpuMode: GPUMode;
}

export interface EngineCapabilities {
  webgpu: boolean;
  hardwareVideoDecoder: boolean;
  hardwareVideoEncoder: boolean;
  wasmThreads: boolean;
  threadCount: number;
}

export interface BatchOutputOptions {
  outputPath?: string;
  outDir?: string;
  overwrite?: boolean;
  keepName?: boolean;
}

export interface CliBatchConfig extends BatchOutputOptions {
  files: string[];
  gpuMode: GPUMode;
}

export interface CliFileResult {
  inputPath: string;
  outputPath: string | null;
  mediaType: MediaType;
  status: 'completed' | 'skipped' | 'failed' | 'cancelled';
  gpuBackend?: string;
  errorMessage?: string;
  durationMs: number;
}

export interface CliSummary {
  ok: boolean;
  gpuMode: GPUMode;
  summary: {
    total: number;
    completed: number;
    skipped: number;
    failed: number;
    cancelled: number;
    durationMs: number;
  };
  results: CliFileResult[];
}
