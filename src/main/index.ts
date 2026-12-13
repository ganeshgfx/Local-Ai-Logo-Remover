import { app, BrowserWindow, ipcMain, dialog, shell } from 'electron';
import path from 'path';
import fs from 'fs';
import { IPC } from '../shared/ipcChannels';
import { isImageFile } from '../shared/media';
import type { CliBatchConfig, CliFileResult, CliSummary } from '../shared/types';
import {
  parseCliArgs,
  previewCliOutputPath,
  computeCliExitCode,
  formatHelpText,
  type ParsedCliArgs,
} from './cli';

// Enable GPU hardware video decoding, encoding, rasterization, and WebGPU
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('enable-features', 'VaapiVideoDecoder,VaapiVideoEncoder,PlatformHEVCDecoderSupport,WebGPU');
app.commandLine.appendSwitch('enable-unsafe-webgpu');

const logFile = path.join(app.getPath('userData'), 'app-debug.log');
function log(msg: string) {
  try {
    fs.appendFileSync(logFile, `[${new Date().toISOString()}] ${msg}\n`);
  } catch {}
}

log(`App starting, argv: ${JSON.stringify(process.argv)}`);

process.on('uncaughtException', (err) => {
  log(`UNCAUGHT EXCEPTION: ${err.stack || err}`);
});

process.on('unhandledRejection', (reason) => {
  log(`UNHANDLED REJECTION: ${reason}`);
});

function getRawArgs(argv: string[]): string[] {
  return app.isPackaged ? argv.slice(1) : argv.slice(2);
}

const cliArgs = parseCliArgs(getRawArgs(process.argv));

let mainWindow: BrowserWindow | null = null;
let rendererReady = false;
const pendingFiles: string[] = [];

function createWindow(options: { hidden?: boolean } = {}): BrowserWindow {
  const hidden = Boolean(options.hidden);
  log(`createWindow called (hidden=${hidden})`);
  const iconPath = app.isPackaged
    ? path.join(process.resourcesPath, '../resources/icon.ico')
    : path.join(__dirname, '../../resources/icon.ico');
  const win = new BrowserWindow({
    width: 920,
    height: 700,
    minWidth: 720,
    minHeight: 540,
    title: 'AI Watermark Remover',
    icon: iconPath,
    skipTaskbar: hidden,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: false,
      nodeIntegration: true,
      sandbox: false,
      backgroundThrottling: !hidden,
    },
    backgroundColor: '#000000',
    show: false,
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https:') || url.startsWith('http:')) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (url !== win.webContents.getURL()) {
      event.preventDefault();
      if (url.startsWith('https:') || url.startsWith('http:')) {
        shell.openExternal(url);
      }
    }
  });

  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    log(`RENDERER CONSOLE [${level}] ${message} (${sourceId}:${line})`);
  });

  win.webContents.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL) => {
    log(`FAIL LOAD ${errorCode}: ${errorDescription} (${validatedURL})`);
  });

  win.webContents.on('did-finish-load', () => {
    log('did-finish-load fired');
  });

  win.webContents.on('render-process-gone', (_e, details) => {
    log(`RENDER PROCESS GONE: ${JSON.stringify(details)}`);
  });

  if (!hidden) {
    win.once('ready-to-show', () => {
      log('ready-to-show fired, showing window');
      win.show();
    });
  }

  if (process.env.VITE_DEV_SERVER_URL) {
    win.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    const indexPath = path.join(__dirname, '../dist/index.html');
    log(`Loading index from ${indexPath}, exists=${fs.existsSync(indexPath)}`);
    if (fs.existsSync(indexPath)) {
      win.loadFile(indexPath);
    } else {
      win.loadFile(path.join(__dirname, '../renderer/index.html'));
    }
  }

  return win;
}

function emitCliErrorAndExit(args: ParsedCliArgs, message: string, errors: string[] = [message], code = 1): never {
  if (args.json) {
    process.stdout.write(`${JSON.stringify({ ok: false, error: message, errors }, null, 2)}\n`);
  } else if (args.jsonl) {
    process.stdout.write(`${JSON.stringify({ event: 'error', error: message, errors })}\n`);
  } else {
    for (const err of errors) {
      process.stderr.write(`Error: ${err}\n`);
    }
  }
  app.exit(code);
  throw new Error(message);
}

function runDryRunCli(args: ParsedCliArgs): never {
  const outputOpts = {
    outputPath: args.outputPath,
    outDir: args.outDir,
    overwrite: args.overwrite,
    keepName: args.keepName,
  };
  const planned = args.files.map((inputPath) => ({
    inputPath,
    outputPath: previewCliOutputPath(inputPath, outputOpts),
    mediaType: isImageFile(inputPath) ? 'image' : 'video',
  }));

  if (args.json) {
    process.stdout.write(`${JSON.stringify({
      ok: true,
      dryRun: true,
      gpuMode: args.gpuMode,
      count: planned.length,
      files: planned,
    }, null, 2)}\n`);
  } else if (args.jsonl) {
    for (const item of planned) {
      process.stdout.write(`${JSON.stringify({ event: 'dry_run', ...item })}\n`);
    }
  } else {
    process.stdout.write(`Dry run (${planned.length} file(s), gpu: ${args.gpuMode}):\n`);
    for (const item of planned) {
      process.stdout.write(`  ${item.inputPath} -> ${item.outputPath}\n`);
    }
  }
  app.exit(0);
  throw new Error('Exited');
}

function startHeadlessCli(args: ParsedCliArgs): void {
  const logStream = args.json ? process.stderr : process.stdout;
  const writeHuman = (line: string) => {
    if (!args.quiet && !args.jsonl) {
      logStream.write(`${line}\n`);
    }
  };

  const cliConfig: CliBatchConfig = {
    files: args.files,
    gpuMode: args.gpuMode,
    outputPath: args.outputPath,
    outDir: args.outDir,
    overwrite: args.overwrite,
    keepName: args.keepName,
  };

  if (args.jsonl) {
    process.stdout.write(`${JSON.stringify({ event: 'start', total: args.files.length, gpuMode: args.gpuMode })}\n`);
  } else {
    writeHuman(`Processing ${args.files.length} file(s) [gpu: ${args.gpuMode}]...`);
  }

  let finished = false;
  let lastProgressKey = '';

  const finishWithExit = (code: number) => {
    if (finished) return;
    finished = true;
    app.exit(code);
  };

  ipcMain.handle(IPC.CLI_GET_CONFIG, () => cliConfig);

  ipcMain.on(IPC.CLI_JOB_PROGRESS, (_e, payload: {
    filePath: string;
    fileName: string;
    stage: string;
    progress: number;
    framesCurrent?: number;
    framesTotal?: number;
  }) => {
    if (args.jsonl) {
      process.stdout.write(`${JSON.stringify({ event: 'progress', ...payload })}\n`);
      return;
    }
    if (args.quiet) return;

    const bucket = Math.floor((payload.progress || 0) / 20);
    const key = `${payload.fileName}:${payload.stage}:${bucket}`;
    if (key === lastProgressKey) return;
    lastProgressKey = key;

    const frameInfo = payload.framesTotal && payload.framesTotal > 0 && payload.stage === 'removing'
      ? ` (${payload.framesCurrent || 0}/${payload.framesTotal} frames)`
      : '';
    writeHuman(`  [${payload.stage}] ${payload.fileName}: ${Math.round(payload.progress || 0)}%${frameInfo}`);
  });

  ipcMain.on(IPC.CLI_JOB_DONE, (_e, result: CliFileResult) => {
    if (args.jsonl) {
      process.stdout.write(`${JSON.stringify({ event: 'job_done', ...result })}\n`);
      return;
    }
    const sec = (result.durationMs / 1000).toFixed(2);
    const backend = result.gpuBackend ? `, gpu: ${result.gpuBackend}` : '';
    if (result.status === 'completed') {
      writeHuman(`[OK] ${result.inputPath} -> ${result.outputPath} (${sec}s${backend})`);
    } else if (result.status === 'skipped') {
      writeHuman(`[SKIP] ${result.inputPath} (no watermark detected, ${sec}s${backend})`);
    } else if (result.status === 'cancelled') {
      writeHuman(`[CANCELLED] ${result.inputPath}`);
    } else {
      process.stderr.write(`[FAIL] ${result.inputPath}: ${result.errorMessage || 'Unknown error'}\n`);
    }
  });

  ipcMain.on(IPC.CLI_BATCH_DONE, (_e, summary: CliSummary) => {
    if (args.json) {
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    } else if (args.jsonl) {
      process.stdout.write(`${JSON.stringify({ event: 'summary', ...summary })}\n`);
    } else {
      const s = summary.summary;
      writeHuman(
        `Done: ${s.completed} completed, ${s.skipped} skipped, ${s.failed} failed (${(s.durationMs / 1000).toFixed(2)}s)`
      );
    }
    finishWithExit(computeCliExitCode(summary, args.failOnSkip));
  });

  ipcMain.on(IPC.CLI_FATAL_ERROR, (_e, errorMsg: string) => {
    emitCliErrorAndExit(args, errorMsg || 'Renderer fatal error');
  });

  app.whenReady().then(() => {
    mainWindow = createWindow({ hidden: true });
    mainWindow.webContents.on('did-fail-load', (_e, code, desc) => {
      if (!finished) {
        emitCliErrorAndExit(args, `Failed to load renderer (${code}): ${desc}`);
      }
    });
    mainWindow.webContents.on('render-process-gone', (_e, details) => {
      if (!finished) {
        emitCliErrorAndExit(args, `Renderer process exited unexpectedly: ${details.reason}`);
      }
    });
  });

  const handleSignal = () => {
    if (!finished) {
      mainWindow?.webContents.send(IPC.CANCEL_ALL);
      finishWithExit(130);
    }
  };
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);
}

if (cliArgs.help) {
  process.stdout.write(`${formatHelpText()}\n`);
  app.exit(0);
} else if (cliArgs.version) {
  process.stdout.write(`ai-watermark-remover ${app.getVersion()}\n`);
  app.exit(0);
} else if (cliArgs.isCli) {
  if (cliArgs.errors.length > 0) {
    emitCliErrorAndExit(cliArgs, cliArgs.errors.join('; '), cliArgs.errors, 2);
  }
  if (cliArgs.dryRun) {
    runDryRunCli(cliArgs);
  }
  startHeadlessCli(cliArgs);
} else {
  // Single instance lock (GUI mode only)
  const gotLock = app.requestSingleInstanceLock();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', (_event, commandLine) => {
      const parsed = parseCliArgs(getRawArgs(commandLine));
      const filePaths = parsed.files;
      log(`second-instance files: ${JSON.stringify(filePaths)}`);
      const windows = BrowserWindow.getAllWindows();
      if (windows.length > 0) {
        const win = windows[0];
        if (win.isMinimized()) win.restore();
        win.focus();
        if (filePaths.length > 0) {
          if (rendererReady) {
            win.webContents.send('batch:add-files', filePaths);
          } else {
            pendingFiles.push(...filePaths);
          }
        }
      }
    });

    app.whenReady().then(() => {
      mainWindow = createWindow({ hidden: false });

      ipcMain.handle(IPC.CLI_GET_CONFIG, () => null);

      ipcMain.on('job:cancel', (_e, jobId: string) => {
        mainWindow?.webContents.send('job:cancel', jobId);
      });
      ipcMain.on('batch:cancel-all', () => {
        mainWindow?.webContents.send('batch:cancel-all');
      });

      let initialFiles = cliArgs.files;
      log(`Initial files parsed at launch: ${JSON.stringify(initialFiles)}`);

      ipcMain.handle('show-in-folder', (_e, filePath: string) => {
        if (filePath && fs.existsSync(filePath)) {
          shell.showItemInFolder(filePath);
        }
      });

      ipcMain.handle('select-files', async () => {
        if (!mainWindow) return [];
        const res = await dialog.showOpenDialog(mainWindow, {
          title: 'Select Videos or Images to Remove Watermark',
          properties: ['openFile', 'multiSelections'],
          filters: [
            { name: 'Media Files (Videos & Images)', extensions: ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v', 'png', 'jpg', 'jpeg', 'webp', 'bmp'] },
            { name: 'Video Files', extensions: ['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v'] },
            { name: 'Image Files', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] },
            { name: 'All Files', extensions: ['*'] },
          ],
        });
        return res.canceled ? [] : res.filePaths;
      });

      ipcMain.handle('get-initial-files', () => {
        log(`Renderer requested initial files: ${JSON.stringify(initialFiles)}`);
        const files = [...initialFiles, ...pendingFiles];
        initialFiles = [];
        pendingFiles.length = 0;
        return files;
      });

      ipcMain.on('renderer:ready', () => {
        rendererReady = true;
        log(`Renderer signalled ready. Pending files: ${JSON.stringify(pendingFiles)}`);
        if (pendingFiles.length > 0 && mainWindow) {
          mainWindow.webContents.send('batch:add-files', [...pendingFiles]);
          pendingFiles.length = 0;
        }
      });
    });

    app.on('window-all-closed', () => {
      if (process.platform !== 'darwin') app.quit();
    });
  }
}
