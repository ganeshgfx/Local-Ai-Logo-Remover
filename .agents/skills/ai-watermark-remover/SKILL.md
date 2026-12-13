---
name: ai-watermark-remover
description: >-
  Remove AI-generated watermarks (Gemini, Veo, and supported image/video watermarks)
  locally and offline via the AI Watermark Remover CLI. Use whenever the user asks to
  remove watermarks or logos from videos or images, batch-clean media folders, or verify
  watermark removal results from the command line.
---

# AI Watermark Remover (Agent Skill)

Run local, offline watermark detection and reverse alpha-blending removal on videos and images without opening the desktop GUI.

## How to Invoke

Pick the first available command on the machine:

1. **Global CLI** (if `npm link` was run in the repo):
   ```bash
   ai-watermark-remover [options] <file_or_dir...>
   ```
2. **Installed Windows App** (works from any working directory):
   ```powershell
   & "$env:LOCALAPPDATA\Programs\AI Watermark Remover\AI Watermark Remover.exe" --cli [options] <file_or_dir...>
   # or if installed system-wide:
   & "C:\Program Files\AI Watermark Remover\AI Watermark Remover.exe" --cli [options] <file_or_dir...>
   ```
3. **From Repository** (when inside the `Local-Ai-Logo-Remover` workspace):
   ```bash
   node bin/cli.js [options] <file_or_dir...>
   # or
   npm run cli -- [options] <file_or_dir...>
   ```
   > **Note:** When invoking Electron/`.exe` directly from an IDE or Node host, clear `ELECTRON_RUN_AS_NODE` first (`$env:ELECTRON_RUN_AS_NODE=""` in PowerShell). `bin/cli.js` clears it automatically.

## Recommended Agent Workflow

1. **Always pass `--json` (or `--jsonl` for long videos)** so `stdout` is pure, parseable JSON while progress logs stay on `stderr`.
2. **Preview large batches first** with `--dry-run --json` to verify resolved files and output paths before running inference.
3. **Use explicit output paths** (`-o` for single file, `-d` for directory batches) so downstream steps know exact output locations without guessing `_1`, `_2` suffixes.
4. **Inspect `results[].status`**:
   - `"completed"`: watermark removed; read `results[].outputPath`.
   - `"skipped"`: no confident watermark detected; `outputPath` is `null` (exit code is still `0` unless `--fail-on-skip` is passed).
   - `"failed"`: check `results[].errorMessage`.

## CLI Options Reference

| Flag | Description |
| :--- | :--- |
| `--cli`, `--headless` | Run headless without GUI window (automatic when using `bin/cli.js`) |
| `-o, --output <file>` | Exact output file path (single input file only) |
| `-d, --out-dir <dir>` | Output directory for batch processing |
| `--overwrite` | Overwrite existing output file instead of appending `_1`, `_2` |
| `--keep-name` | With `--out-dir`, keep original filename (omit `_gemini_removed`) |
| `-r, --recursive` | Recursively scan input directories |
| `--gpu <mode>` | `preferred` (default: WebGPU + WASM fallback), `strict`, or `cpu-only` |
| `--manifest <file>` | Read input file paths from JSON `{"files": [...]}` |
| `--json` | Emit final JSON summary on `stdout` |
| `--jsonl` | Stream NDJSON events (`start`, `progress`, `job_done`, `summary`) on `stdout` |
| `-q, --quiet` | Suppress human/progress logs |
| `--dry-run` | Validate inputs and print planned output paths without processing |
| `--fail-on-skip` | Exit with code `1` if any file is skipped |
| `-h, --help` | Show CLI help |
| `-v, --version` | Show CLI version |

## Supported Formats

- **Video**: `.mp4`, `.mov`, `.webm`, `.m4v`, `.mkv`, `.avi` (always exports `.mp4`)
- **Image**: `.png`, `.jpg`, `.jpeg`, `.webp`, `.bmp` (preserves format; `.bmp` exports `.png`)

## Common Examples

### Remove watermark from a single image with deterministic output
```bash
node bin/cli.js input.png -o clean.png --json
```

### Remove watermark from a video and stream progress
```bash
node bin/cli.js clip.mp4 -o clean.mp4 --jsonl
```

### Batch-clean a directory recursively into a clean folder
```bash
node bin/cli.js ./raw_media -r -d ./clean_media --keep-name --overwrite --json
```

### Force CPU fallback if GPU/WebGPU fails in a restricted environment
```bash
node bin/cli.js input.png --gpu cpu-only --json
```

## JSON Output Schema (`--json`)

```json
{
  "ok": true,
  "gpuMode": "preferred",
  "summary": {
    "total": 2,
    "completed": 1,
    "skipped": 1,
    "failed": 0,
    "cancelled": 0,
    "durationMs": 1420
  },
  "results": [
    {
      "inputPath": "C:\\media\\photo.png",
      "outputPath": "C:\\media\\photo_gemini_removed.png",
      "mediaType": "image",
      "status": "completed",
      "gpuBackend": "webgpu",
      "durationMs": 610
    },
    {
      "inputPath": "C:\\media\\clean.jpg",
      "outputPath": null,
      "mediaType": "image",
      "status": "skipped",
      "gpuBackend": "webgpu",
      "durationMs": 290
    }
  ]
}
```

## Exit Codes

- `0`: All files completed or skipped cleanly (unless `--fail-on-skip` is set)
- `1`: Processing failure, strict GPU error, or no supported files found
- `2`: Invalid CLI arguments or missing paths
