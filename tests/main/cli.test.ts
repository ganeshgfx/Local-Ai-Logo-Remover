import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  parseCliArgs,
  previewCliOutputPath,
  computeCliExitCode,
  formatHelpText,
} from '../../src/main/cli';
import type { CliSummary } from '../../src/shared/types';

describe('CLI Argument Parser & Helpers', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'awr-cli-test-'));
    fs.writeFileSync(path.join(tmpDir, 'photo.png'), 'png');
    fs.writeFileSync(path.join(tmpDir, 'clip.mp4'), 'mp4');
    fs.writeFileSync(path.join(tmpDir, 'notes.txt'), 'txt');
    const subDir = path.join(tmpDir, 'nested');
    fs.mkdirSync(subDir);
    fs.writeFileSync(path.join(subDir, 'deep.jpg'), 'jpg');
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('keeps GUI mode when only plain files are passed (Explorer launch)', () => {
    const imgPath = path.join(tmpDir, 'photo.png');
    const parsed = parseCliArgs([imgPath], tmpDir);
    expect(parsed.isCli).toBe(false);
    expect(parsed.files).toEqual([imgPath]);
    expect(parsed.errors).toEqual([]);
  });

  it('parses CLI flags and single file output path', () => {
    const parsed = parseCliArgs(
      ['--cli', 'photo.png', '-o', 'clean/out.png', '--gpu', 'cpu-only', '--json'],
      tmpDir
    );
    expect(parsed.isCli).toBe(true);
    expect(parsed.errors).toEqual([]);
    expect(parsed.files).toEqual([path.join(tmpDir, 'photo.png')]);
    expect(parsed.outputPath).toBe(path.join(tmpDir, 'clean', 'out.png'));
    expect(parsed.gpuMode).toBe('cpu-only');
    expect(parsed.json).toBe(true);
  });

  it('expands directory non-recursively by default and recursively with -r', () => {
    const nonRec = parseCliArgs(['--cli', tmpDir], tmpDir);
    expect(nonRec.errors).toEqual([]);
    expect(nonRec.files).toEqual([
      path.join(tmpDir, 'clip.mp4'),
      path.join(tmpDir, 'photo.png'),
    ]);

    const rec = parseCliArgs(['--cli', tmpDir, '-r'], tmpDir);
    expect(rec.errors).toEqual([]);
    expect(rec.files).toEqual([
      path.join(tmpDir, 'clip.mp4'),
      path.join(tmpDir, 'nested', 'deep.jpg'),
      path.join(tmpDir, 'photo.png'),
    ]);
  });

  it('reads manifest without deleting it in CLI mode', () => {
    const manifestPath = path.join(tmpDir, 'manifest.json');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({ files: [path.join(tmpDir, 'photo.png')] }),
      'utf8'
    );
    const parsed = parseCliArgs(['--cli', '--manifest', manifestPath], tmpDir);
    expect(parsed.errors).toEqual([]);
    expect(parsed.files).toEqual([path.join(tmpDir, 'photo.png')]);
    expect(fs.existsSync(manifestPath)).toBe(true);
  });

  it('reports validation errors for conflicting or invalid options', () => {
    const bothOut = parseCliArgs(['--cli', 'photo.png', '-o', 'a.png', '-d', 'out'], tmpDir);
    expect(bothOut.errors.some(e => e.includes('--output and --out-dir'))).toBe(true);

    const multiSingleOut = parseCliArgs(['--cli', 'photo.png', 'clip.mp4', '-o', 'a.png'], tmpDir);
    expect(multiSingleOut.errors.some(e => e.includes('single input file'))).toBe(true);

    const badGpu = parseCliArgs(['--cli', 'photo.png', '--gpu', 'turbo'], tmpDir);
    expect(badGpu.errors.some(e => e.includes('Invalid --gpu'))).toBe(true);

    const missingFile = parseCliArgs(['--cli', 'missing.png'], tmpDir);
    expect(missingFile.errors.some(e => e.includes('not found'))).toBe(true);
  });

  it('previews output paths with outDir, keepName, and overwrite', () => {
    const img = path.join(tmpDir, 'photo.png');
    const vid = path.join(tmpDir, 'clip.mp4');
    const outDir = path.join(tmpDir, 'clean');

    expect(previewCliOutputPath(img, { outDir })).toBe(path.join(outDir, 'photo_gemini_removed.png'));
    expect(previewCliOutputPath(img, { outDir, keepName: true })).toBe(path.join(outDir, 'photo.png'));
    expect(previewCliOutputPath(vid, { outputPath: path.join(outDir, 'final.mp4') })).toBe(
      path.join(outDir, 'final.mp4')
    );
  });

  it('computes proper exit codes for completed, skipped, and failed batches', () => {
    const okSummary: CliSummary = {
      ok: true,
      gpuMode: 'preferred',
      summary: { total: 2, completed: 1, skipped: 1, failed: 0, cancelled: 0, durationMs: 100 },
      results: [],
    };
    expect(computeCliExitCode(okSummary, false)).toBe(0);
    expect(computeCliExitCode(okSummary, true)).toBe(1);

    const failSummary: CliSummary = {
      ok: false,
      gpuMode: 'preferred',
      summary: { total: 1, completed: 0, skipped: 0, failed: 1, cancelled: 0, durationMs: 50 },
      results: [],
    };
    expect(computeCliExitCode(failSummary, false)).toBe(1);
  });

  it('formats CLI help text', () => {
    const help = formatHelpText();
    expect(help).toContain('--json');
    expect(help).toContain('--out-dir');
    expect(help).toContain('Exit Codes');
  });
});
