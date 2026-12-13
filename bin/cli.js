#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '..');
const pkg = require(path.join(repoRoot, 'package.json'));

function getHelpText() {
  return `AI Watermark Remover — Local CLI for removing AI watermarks from videos and images

Usage:
  ai-watermark-remover [options] <file_or_dir...>
  ai-watermark-remover --gui [file_or_dir...]

Options:
  --cli, --headless        Run headless without opening the GUI window (default in CLI)
  --gui                    Launch the desktop GUI window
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
  ai-watermark-remover photo.png --json
  ai-watermark-remover clip.mp4 -o clean.mp4 --gpu preferred
  ai-watermark-remover ./raw_media -r -d ./clean_media --overwrite --json`;
}

function resolveRunner() {
  const customBin = process.env.AI_WATERMARK_REMOVER_BIN;
  if (customBin && fs.existsSync(customBin)) {
    return { command: customBin, baseArgs: [] };
  }

  // 1. Prefer repo Electron binary when built in dist/ & dist-electron/
  const distIndex = path.join(repoRoot, 'dist', 'index.html');
  const distMain = path.join(repoRoot, 'dist-electron', 'index.js');
  if (fs.existsSync(distIndex) && fs.existsSync(distMain)) {
    try {
      const electronPath = require('electron');
      if (typeof electronPath === 'string' && fs.existsSync(electronPath)) {
        return { command: electronPath, baseArgs: [repoRoot] };
      }
    } catch {
      // electron binary not installed in node_modules; fall through to packaged exe
    }
  }

  // 2. Repo unpacked build
  const unpackedExe = path.join(repoRoot, 'release', 'win-unpacked', 'AI Watermark Remover.exe');
  if (fs.existsSync(unpackedExe)) {
    return { command: unpackedExe, baseArgs: [] };
  }

  // 3. Installed Windows desktop app
  const winCandidates = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'AI Watermark Remover', 'AI Watermark Remover.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'AI Watermark Remover', 'AI Watermark Remover.exe'),
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'AI Watermark Remover', 'AI Watermark Remover.exe'),
  ].filter(Boolean);

  for (const candidate of winCandidates) {
    if (fs.existsSync(candidate)) {
      return { command: candidate, baseArgs: [] };
    }
  }

  return null;
}

function main() {
  const args = process.argv.slice(2);

  if (args.length === 0 || args.includes('-h') || args.includes('--help')) {
    process.stdout.write(`${getHelpText()}\n`);
    process.exit(0);
  }

  if (args.includes('-v') || args.includes('--version')) {
    process.stdout.write(`${pkg.name} ${pkg.version}\n`);
    process.exit(0);
  }

  const runner = resolveRunner();
  if (!runner) {
    process.stderr.write(
      'Error: Could not find Electron runtime or packaged "AI Watermark Remover.exe".\n' +
      'Run "npm run build" (with electron installed) or set AI_WATERMARK_REMOVER_BIN.\n'
    );
    process.exit(1);
  }

  const childEnv = { ...process.env };
  delete childEnv.ELECTRON_RUN_AS_NODE;

  const isGui = args.includes('--gui');
  if (isGui) {
    const passArgs = args.filter(a => a !== '--gui');
    const child = spawn(runner.command, [...runner.baseArgs, ...passArgs], {
      env: childEnv,
      detached: true,
      stdio: 'ignore',
    });
    child.unref();
    process.exit(0);
  }

  const hasCliFlag = args.includes('--cli') || args.includes('--headless');
  const spawnArgs = [...runner.baseArgs, ...(hasCliFlag ? [] : ['--cli']), ...args];

  const result = spawnSync(runner.command, spawnArgs, {
    env: childEnv,
    stdio: 'inherit',
  });

  if (result.error) {
    process.stderr.write(`Error launching AI Watermark Remover: ${result.error.message}\n`);
    process.exit(1);
  }

  process.exit(typeof result.status === 'number' ? result.status : 1);
}

main();
