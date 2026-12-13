import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { IPC } from '../shared/ipcChannels';
import type { CliBatchConfig, CliFileResult, CliSummary } from '../shared/types';

const electronAPI = {
  getPathForFile: (file: File) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return (file as any).path || '';
    }
  },
  getInitialFiles: () => ipcRenderer.invoke('get-initial-files'),
  selectFiles: () => ipcRenderer.invoke('select-files'),
  showInFolder: (path: string) => ipcRenderer.invoke('show-in-folder', path),
  signalReady: () => ipcRenderer.send('renderer:ready'),
  onAddFiles: (cb: (paths: string[]) => void) => {
    const handler = (_e: any, paths: string[]) => cb(paths);
    ipcRenderer.on('batch:add-files', handler);
    return () => ipcRenderer.removeListener('batch:add-files', handler);
  },
  onCancelJob: (cb: (jobId: string) => void) =>
    ipcRenderer.on('job:cancel', (_e, id) => cb(id)),
  onCancelAll: (cb: () => void) =>
    ipcRenderer.on('batch:cancel-all', () => cb()),
  cancelJob: (jobId: string) => ipcRenderer.send('job:cancel', jobId),
  cancelAll: () => ipcRenderer.send('batch:cancel-all'),
  getCliConfig: (): Promise<CliBatchConfig | null> => ipcRenderer.invoke(IPC.CLI_GET_CONFIG),
  sendCliProgress: (payload: { filePath: string; fileName: string; stage: string; progress: number; framesCurrent?: number; framesTotal?: number }) =>
    ipcRenderer.send(IPC.CLI_JOB_PROGRESS, payload),
  sendCliJobDone: (result: CliFileResult) => ipcRenderer.send(IPC.CLI_JOB_DONE, result),
  sendCliBatchDone: (summary: CliSummary) => ipcRenderer.send(IPC.CLI_BATCH_DONE, summary),
  sendCliFatalError: (error: string) => ipcRenderer.send(IPC.CLI_FATAL_ERROR, error),
};

(window as any).electronAPI = electronAPI;
try {
  if (contextBridge && contextBridge.exposeInMainWorld) {
    contextBridge.exposeInMainWorld('electronAPI', electronAPI);
  }
} catch {}

