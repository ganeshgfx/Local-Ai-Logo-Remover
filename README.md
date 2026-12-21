# AI Watermark Remover — Windows File Explorer Integration

A high-performance Windows desktop application that integrates directly into the Windows File Explorer right-click context menu (Windows 10 & Windows 11 modern context menu) to detect and remove AI-generated watermarks from videos and images locally and offline.

---

## Supported Formats

- **Video**: `.mp4`, `.mov`, `.webm`, `.m4v`, `.mkv`, `.avi`
- **Image**: `.png`, `.jpg`, `.jpeg`, `.webp`, `.bmp`

---

## Architecture & Overview

- **Desktop Shell**: Electron + Vite + React + TypeScript. Single-instance application handling multi-file batches and manifest inputs.
- **Engine Core**: Native integration with upstream video and image modules (`mediabunny`, `WebCodecs`, canvas pixel solvers).
- **GPU Inference & AI Restoration**:
  - `onnxruntime-web` execution provider with WebGPU support (`ort-wasm-simd-threaded.jsep.wasm`) and multi-threaded WASM SIMD fallback.
  - Bundled AllenK FDnCNN models:
    - `model_core_fp32_86x74.onnx` (Text watermarks)
    - `model_core_fp32_104.onnx` (Watermarks ≤ 56px)
    - `model_core_fp32_200.onnx` (Default / large watermarks)
  - WebGPU compute shader pipeline (`webgpuPixelOps.ts`) for hardware-accelerated reverse alpha-blending pixel operations.
- **Windows Shell Integration**:
  - **Windows 11**: Native C++ COM component implementing `IExplorerCommand` & `IShellItemArray`, packaged via MSIX Sparse Package for modern context menus.
  - **Windows 10**: Registry-based multi-file shell integration (`register_win10.ps1`).

---

## Directory Structure

```
ai-watermark-remover/
├── .agents/
│   └── skills/
│       └── ai-watermark-remover/
│           └── SKILL.md            # Cross-agent skill definition
├── bin/
│   └── cli.js                      # Cross-platform Node CLI launcher
├── native/                         # Windows C++ Shell Extension & Manifests
│   ├── CMakeLists.txt              # CMake configuration for shell extension DLL
│   ├── dllmain.cpp                 # DLL entry point & COM ClassFactory
│   ├── GeminiRemoverCommand.h      # IExplorerCommand declaration
│   ├── GeminiRemoverCommand.cpp    # Multi-file collection & app invocation
│   ├── GeminiRemoverShellExt.def   # DLL exports
│   └── registry/
│       ├── register_win10.ps1      # Windows 10 shell integration script
│       ├── unregister_win10.ps1    # Uninstaller script for context menu
│       └── SparsePackage/
│           ├── AppxManifest.xml    # Windows 11 MSIX Sparse Package manifest
│           └── register_win11.ps1  # Windows 11 sparse registration script
├── resources/
│   ├── models/allenk-fdncnn/       # Bundled ONNX models (104, 200, 86x74)
│   └── onnxruntime/                # Bundled ORT WASM & WebGPU runtimes
├── src/
│   ├── engine/
│   │   ├── batchOrchestrator.ts    # Sequential batch processing & cancellation
│   │   ├── gpuPolicy.ts            # WebGPU & hardware codec capability detection
│   │   ├── modelLoader.ts          # Singleton ONNX session cache
│   │   ├── onnxBridge.ts           # Bridge to upstream FDnCNN runtime
│   │   ├── processingPipeline.ts   # Video inspection, watermark detection & removal
│   │   └── webgpuPixelOps.ts       # WGSL compute shader for reverse alpha blending
│   ├── main/
│   │   ├── cli.ts                  # CLI argument parsing & directory resolution
│   │   └── index.ts                # Electron main process, headless CLI & IPC
│   ├── preload/
│   │   └── index.ts                # Context bridge APIs
│   ├── renderer/
│   │   ├── App.tsx                 # Processing UI, headless runner & controls
│   │   ├── main.tsx                # React mount point
│   │   └── styles/app.css          # Theme styles
│   ├── shared/
│   │   ├── ipcChannels.ts          # IPC constants
│   │   ├── media.ts                # Media extension classification & output paths
│   │   └── types.ts                # TypeScript data definitions
│   └── vendor/                     # Vendored upstream core & video modules
├── choco/                          # Chocolatey package files
├── tests/
│   ├── engine/
│   │   └── pipeline.test.ts        # Pipeline & batch orchestrator unit tests
│   └── main/
│       └── cli.test.ts             # CLI parser & exit code unit tests
├── package.json
├── tsconfig.json
├── vite.config.ts
└── vitest.config.ts
```

---

## Installation

### System Requirements
- **OS**: Windows 10 or Windows 11 (64-bit)
- **Hardware**: GPU supporting WebGPU / DirectX 12 recommended for fast inference. Automatic fallback to multi-threaded CPU WASM SIMD if no supported GPU detected.
- **Offline**: Fully self-contained; no internet required after install.

### Method 1: Windows Installer (Recommended)
1. Download the latest release from [GitHub Releases](https://github.com/ganeshgfx/Local-Ai-Logo-Remover/releases):
   - Direct download: [AI.Watermark.Remover.Setup.1.0.1.exe](https://github.com/ganeshgfx/Local-Ai-Logo-Remover/releases/download/v1.0.1/AI.Watermark.Remover.Setup.1.0.1.exe)
   - SHA-256: `B4A0D3F494315F62CB9897F37C3E28E806B7B2F0FD0943229082D6503B6178D2`
2. Run the executable to install the application.
3. Launch from Start menu or right-click any supported video or image file in Windows Explorer.

### Method 2: Chocolatey
Install via Chocolatey package manager:
```powershell
choco install ai-watermark-remover
```

### Method 3: Install from Source (Development)
Prerequisites: [Node.js](https://nodejs.org/) (v18 or v20+) and [Git](https://git-scm.com/).

```bash
# 1. Clone repository
git clone https://github.com/ganeshgfx/Local-Ai-Logo-Remover.git
cd Local-Ai-Logo-Remover

# 2. Install dependencies
npm install

# 3. Start development server
npm run dev
```

---

## Build & Testing Instructions

### 1. Install Dependencies
```bash
npm install
```

### 2. Run Tests
```bash
npm test
```
All unit tests verify GPU policy selection, ONNX model path resolution, batch orchestrator state transitions, and CLI argument/path handling.

### 3. Build Production Bundle
```bash
npm run build
```
Builds the Electron main process and Vite renderer bundle with bundled WASM and ONNX assets.

### 4. Build Windows Installer (NSIS)
```bash
npm run build:win
```

---

## Command Line Interface (CLI) & AI Agent Usage

Run the remover headlessly from any terminal, script, or AI agent without opening the GUI window.

### Quick Start

```bash
# Run via Node CLI wrapper (from repo)
node bin/cli.js photo.png --json
npm run cli -- clip.mp4 -o clean.mp4

# Or install globally as `ai-watermark-remover`
npm link
ai-watermark-remover ./raw_media -r -d ./clean_media --overwrite --json

# Or invoke the packaged Windows executable directly
"AI Watermark Remover.exe" --cli photo.png --json
```

### CLI Options

- `--cli`, `--headless`: Run headless without opening the desktop window
- `--gui`: Launch the desktop GUI (when using `ai-watermark-remover` CLI wrapper)
- `-o, --output <file>`: Explicit output file path (single input file only)
- `-d, --out-dir <dir>`: Output directory for processed files
- `--overwrite`: Overwrite existing output files instead of adding `_1`, `_2`
- `--keep-name`: With `--out-dir`, keep original filename instead of adding `_gemini_removed`
- `-r, --recursive`: Recursively scan directories for supported media files
- `--gpu <mode>`: `preferred` (default), `strict`, or `cpu-only`
- `--manifest <file>`: Read input file paths from JSON `{"files": [...]}`
- `--json`: Output machine-readable JSON summary on `stdout`
- `--jsonl`: Stream newline-delimited JSON events (`start`, `progress`, `job_done`, `summary`)
- `-q, --quiet`: Suppress progress logs
- `--dry-run`: Preview resolved input/output paths without running inference
- `--fail-on-skip`: Exit with code `1` if any input file had no watermark detected

### Exit Codes

- `0`: All files completed (or skipped cleanly when no watermark was detected)
- `1`: Processing failure, strict GPU error, or no supported files found
- `2`: Invalid CLI arguments or missing paths

### AI Agent Skill File

A ready-to-use agent skill is included at [`.agents/skills/ai-watermark-remover/SKILL.md`](.agents/skills/ai-watermark-remover/SKILL.md) (no npm publish required).

- **Install globally via Skills CLI** (once pushed to GitHub):
  ```bash
  npx skills add ganeshgfx/Local-Ai-Logo-Remover -g -y
  ```
- **Workspace discovery**: Agents working inside this repo (Antigravity, Codex, Claude Code, Cursor) automatically discover `.agents/skills/ai-watermark-remover/SKILL.md`.
- **Manual global install** (copy skill folder for user-wide agent access):
  ```powershell
  # PowerShell (Windows)
  Copy-Item -Recurse -Force ".agents\skills\ai-watermark-remover" "$env:USERPROFILE\.agents\skills\"
  Copy-Item -Recurse -Force ".agents\skills\ai-watermark-remover" "$env:USERPROFILE\.gemini\config\skills\"
  ```
  ```bash
  # Bash (macOS / Linux)
  cp -r .agents/skills/ai-watermark-remover ~/.agents/skills/
  ```
- **Global CLI command** (optional, exposes `ai-watermark-remover` on `PATH` from any folder):
  ```bash
  npm link
  ```
  > **Note:** If external agents invoke the installed Windows desktop app (`AI Watermark Remover.exe --cli`) outside this repo, rebuild/reinstall the app (`npm run build:win`) so the installed binary includes CLI support.

---

## Windows Explorer Context Menu Setup

### Windows 11 (Modern Context Menu via Sparse MSIX)
From an elevated PowerShell session:
```powershell
powershell -ExecutionPolicy Bypass -File native\registry\SparsePackage\register_win11.ps1
```

### Windows 10 (Legacy Shell Menu)
From an elevated PowerShell session:
```powershell
powershell -ExecutionPolicy Bypass -File native\registry\register_win10.ps1
```

To remove the menu entry:
```powershell
powershell -ExecutionPolicy Bypass -File native\registry\unregister_win10.ps1
```

---

## Attributions & Acknowledgements

This application is built upon and inspired by outstanding open-source projects, academic research, and runtimes:

### Core Algorithm & Watermark Removal Engine
- **[allenk / GeminiWatermarkTool](https://github.com/allenk/GeminiWatermarkTool)** by **Allen Kuo (`allenk`)**
  - Original mathematical formulation for reverse alpha-blending pixel reconstruction (inverting Google's alpha composite equation rather than relying on blurry generative inpainting).
  - Pre-calculated embedded alpha maps, contour repair, adaptive detection heuristics, and candidate arbitration pipeline.
- **[allenk / VeoWatermarkRemover](https://github.com/allenk/VeoWatermarkRemover)** by **Allen Kuo (`allenk`)**
  - Video watermark detection templates, track state handling, and Veo text watermark heuristics.

### Deep Learning Architecture & Models
- **FDnCNN (Fast and Flexible Denoising Convolutional Neural Network)**
  - Architecture and research by Kai Zhang, Wangmeng Zuo, Yunjin Chen, Deyu Meng, and Lei Zhang (*"Beyond a Gaussian Denoiser: Residual Learning of Deep CNN for Image Denoising"*, IEEE TIP 2017).
  - Bundled ONNX models (`model_core_fp32_104.onnx`, `model_core_fp32_200.onnx`, `model_core_fp32_86x74.onnx`) derived from Allen Kuo's trained model weights for offline inference.

### Core Processing Libraries & Runtime
- **[ONNX Runtime Web](https://github.com/microsoft/onnxruntime)** (Microsoft — MIT License):
  - Hardware-accelerated neural network execution via WebGPU with multi-threaded WebAssembly SIMD fallback (`ort-wasm-simd-threaded.jsep.wasm`).
- **[mediabunny](https://github.com/remotion-dev/mediabunny)** (Remotion — MIT License):
  - High-performance client-side video demuxing, decoding, and encoding wrapper for WebCodecs.
- **W3C Standards (Chromium Engine)**:
  - **WebCodecs API**: Hardware video frame decoding and encoding.
  - **WebGPU (WGSL)**: Custom compute shaders for accelerated parallel reverse alpha-blending pixel operations.

### Desktop Shell & UI Framework
- **[Electron](https://github.com/electron/electron)** (OpenJS Foundation — MIT License)
- **[React](https://react.dev/) & [React DOM](https://github.com/facebook/react)** (Meta Platforms, Inc. — MIT License)
- **[Vite](https://vite.dev/)** & **[vite-plugin-electron](https://github.com/electron-vite/vite-plugin-electron)** (MIT License)
- **[Tailwind CSS](https://tailwindcss.com/)** (Tailwind Labs — MIT License)
- **[Lucide React](https://lucide.dev/)** (Lucide Contributors — ISC License)
- **[clsx](https://github.com/lukeed/clsx)**, **[tailwind-merge](https://github.com/dcastil/tailwind-merge)**, **[class-variance-authority](https://cva.style/)**

### Windows Shell & Native OS Integration
- **Microsoft Windows SDK**: C++ COM implementation (`IExplorerCommand`, `IObjectWithSite`, `IShellItemArray`) for File Explorer context menu integration.
- **Windows 11 MSIX Sparse Packages**: Identity registration for modern Windows 11 context menus.
- **Packaging & Distribution**: [Chocolatey Package](choco/ai-watermark-remover.nuspec) & NSIS installer via `electron-builder`.

---

## AI Code Disclaimer

> [!NOTE]
> Parts of this codebase, documentation, and configuration were developed with the assistance of Artificial Intelligence (AI) coding tools. While all components have been tested and verified, the software is provided "as is", without warranty of any kind. Users should evaluate and test it according to their own requirements and security standards.

---

## License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.
