import { processMediaFile, isImageFile, isSupportedMediaFile } from './processingPipeline';
import type { JobRecord, BatchState, GPUMode, BatchOutputOptions } from '../shared/types';

type BatchListener = (state: BatchState) => void;

export interface AddFilesOptions extends BatchOutputOptions {
  gpuMode?: GPUMode;
}

class BatchOrchestrator {
  private jobs: JobRecord[] = [];
  private jobOutputOptions = new Map<string, BatchOutputOptions>();
  private abortControllers = new Map<string, AbortController>();
  private globalAbort = new AbortController();
  private listeners: BatchListener[] = [];
  private running = false;
  private gpuMode: GPUMode = 'preferred';

  subscribe(fn: BatchListener) {
    this.listeners.push(fn);
    return () => {
      this.listeners = this.listeners.filter(l => l !== fn);
    };
  }

  private notify() {
    const state = this.getState();
    this.listeners.forEach(l => l(state));
  }

  getState(): BatchState {
    return {
      jobs: [...this.jobs],
      total: this.jobs.length,
      completed: this.jobs.filter(j => j.stage === 'completed').length,
      failed: this.jobs.filter(j => j.stage === 'failed').length,
      skipped: this.jobs.filter(j => j.stage === 'skipped').length,
      cancelled: this.jobs.filter(j => j.stage === 'cancelled').length,
      isRunning: this.running,
      gpuMode: this.gpuMode,
    };
  }

  addFiles(filePaths: string[], modeOrOptions: GPUMode | AddFilesOptions = 'preferred') {
    const opts: AddFilesOptions = typeof modeOrOptions === 'string'
      ? { gpuMode: modeOrOptions }
      : modeOrOptions || {};
    this.gpuMode = opts.gpuMode ?? 'preferred';
    const outputOptions: BatchOutputOptions = {
      outputPath: opts.outputPath,
      outDir: opts.outDir,
      overwrite: opts.overwrite,
      keepName: opts.keepName,
    };

    const activePaths = new Set(
      this.jobs
        .filter(j => ['queued', 'initializing', 'detecting', 'removing', 'exporting'].includes(j.stage))
        .map(j => j.filePath)
    );

    const uniquePaths = Array.from(new Set(filePaths)).filter(
      p => !activePaths.has(p) && isSupportedMediaFile(p)
    );
    if (uniquePaths.length === 0) return;

    const newJobs: JobRecord[] = uniquePaths.map(p => ({
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      filePath: p,
      fileName: p.split(/[\\/]/).pop() || p,
      fileSizeBytes: 0,
      stage: 'queued' as const,
      progress: 0,
      framesCurrent: 0,
      framesTotal: 0,
      mediaType: isImageFile(p) ? 'image' : 'video',
    }));
    for (const job of newJobs) {
      this.jobOutputOptions.set(job.id, outputOptions);
    }
    this.jobs.push(...newJobs);
    this.notify();
    if (!this.running) this.runNext();
  }

  cancelJob(jobId: string) {
    const ctrl = this.abortControllers.get(jobId);
    if (ctrl) ctrl.abort();
    const job = this.jobs.find(j => j.id === jobId);
    if (job && job.stage === 'queued') {
      job.stage = 'cancelled';
      this.notify();
    }
  }

  cancelAll() {
    this.globalAbort.abort();
    this.globalAbort = new AbortController();
    this.jobs
      .filter(j => ['queued', 'initializing', 'detecting', 'removing', 'exporting'].includes(j.stage))
      .forEach(j => {
        j.stage = 'cancelled';
      });
    this.notify();
  }

  clearFinished() {
    const activeJobs = this.jobs.filter(j =>
      ['queued', 'initializing', 'detecting', 'removing', 'exporting'].includes(j.stage)
    );
    const activeIds = new Set(activeJobs.map(j => j.id));
    for (const id of this.jobOutputOptions.keys()) {
      if (!activeIds.has(id)) {
        this.jobOutputOptions.delete(id);
      }
    }
    this.jobs = activeJobs;
    this.notify();
  }

  private updateJob(id: string, update: Partial<JobRecord>) {
    const job = this.jobs.find(j => j.id === id);
    if (job) {
      Object.assign(job, update);
      if (
        update.stage &&
        ['completed', 'skipped', 'failed', 'cancelled'].includes(update.stage) &&
        !job.completedAt
      ) {
        job.completedAt = Date.now();
      }
    }
    this.notify();
  }

  private async runNext() {
    const nextJob = this.jobs.find(j => j.stage === 'queued');
    if (!nextJob) {
      this.running = false;
      this.notify();
      return;
    }

    this.running = true;
    const ctrl = new AbortController();
    this.abortControllers.set(nextJob.id, ctrl);

    // Combine with global abort
    this.globalAbort.signal.addEventListener('abort', () => ctrl.abort());

    try {
      nextJob.startedAt = Date.now();
      const outputOpts = this.jobOutputOptions.get(nextJob.id) || {};
      const result = await processMediaFile(nextJob.filePath, nextJob.id, {
        ...outputOpts,
        gpuMode: this.gpuMode,
        onProgress: update => this.updateJob(nextJob.id, update),
        signal: ctrl.signal,
      });
      nextJob.completedAt = Date.now();
      if (result.skipped) {
        this.updateJob(nextJob.id, { stage: 'skipped', progress: 100 });
      } else {
        this.updateJob(nextJob.id, { stage: 'completed', progress: 100, outputPath: result.outputPath });
      }
    } catch (err: any) {
      nextJob.completedAt = Date.now();
      if (err?.name === 'AbortError' || ctrl.signal.aborted) {
        this.updateJob(nextJob.id, { stage: 'cancelled', progress: nextJob.progress });
      } else {
        this.updateJob(nextJob.id, {
          stage: 'failed',
          errorMessage: err?.message || String(err),
          progress: nextJob.progress,
        });
      }
    } finally {
      this.abortControllers.delete(nextJob.id);
    }

    // Always continue to next job regardless of error
    this.runNext();
  }
}

export const batchOrchestrator = new BatchOrchestrator();
export type { BatchListener };
