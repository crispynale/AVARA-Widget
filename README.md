# Nika - Embedded AI Avatar Widget

This project puts the existing AVARA AI avatar on top of the supplied saved web page as a compact, collapsible chat widget. The original FastAPI backend, WebSocket protocol, 3D Nika model, voice recognition, TTS, and lip-sync logic are retained.

## Quick Start

Run [run_app.bat](run_app.bat) from this directory. It starts the backend on port `8080` and the Vite frontend at `https://localhost:5173`.

The project requires Python 3.11+ and Node.js 18+. The private `backend/.env`, `backend/config.json`, and certificates are intentionally ignored by Git.

The host page is served from `public/host-page/index.html` in an iframe so its styles and scripts remain isolated from the widget.

---

[![Python Version](https://img.shields.io/badge/python-3.11%2B-blue.svg)](https://www.python.org/)
[![Node Version](https://img.shields.io/badge/node-18%2B-green.svg)](https://nodejs.org/)
[![Live Demo](https://img.shields.io/badge/demo-avara--ten.vercel.app-brightgreen)](https://avara-ten.vercel.app)
[![License: Proprietary](https://img.shields.io/badge/License-Proprietary-red.svg)](#)
[![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20macOS-lightgrey.svg)](#)

<p align="center">
  <img src="public/assets/screenshot_avara.png" width="100%" alt="AVARA Platform Screenshot" style="border-radius: 8px"/>
</p>

---

## 🌟 Overview

**AVARA** is a state-of-the-art AI Avatar Platform designed for interactive kiosks, educational assistants, and corporate concierges. It features a high-fidelity 3D avatar (Nika) capable of real-time voice interaction, semantic document retrieval (RAG), and a customizable widget-based interface.

The platform is built to be **Cloud-Ready** (Azure/OpenAI) but also **Local-First**, supporting fully offline execution via Ollama and Faster-Whisper.

---

## ✨ Key Features

### 🎙️ Advanced Voice Input (Telegram-style)
- **Push-to-Talk (PTT):** Hold the mic button to record, release to send. 
- **Gesture Control:** 
  - **Swipe UP:** Cancel current recording.
  - **Swipe RIGHT:** Lock into **Continuous VAD Mode** (stays active and listens automatically).
- **Auto-Interrupt:** Avatar automatically stops speaking if you start talking (configurable).

### 👁️ Vision — Image Input
- **Photo Attachment:** Attach any image directly to a chat message via the 📎 button or by dragging and dropping onto the chat.
- **Multimodal Queries:** Ask the avatar questions about the image ("What's in this photo?", "Explain this diagram") — powered by GPT-4o Vision or compatible multimodal models.
- **Preview & Clear:** Attached image is shown as a thumbnail in the input area before sending; can be removed with a single click.
- **Supported Formats:** JPG, PNG, WEBP, GIF — any standard browser-readable image.

### 👄 Dual-Mode LipSync
- **Azure BlendShapes (Online):** 55 ARKit blendshapes at 60fps for maximum expressiveness. Used automatically with Azure TTS.
- **OVR Visemes (Offline):** Real-time audio frequency analysis via `wawa-lipsync`. Works with Edge TTS, ElevenLabs, and local audio.

### 🧠 Intelligent Brain & RAG
- **Gemma 4 Support:** Optimized prompt architecture for local Gemma models via Ollama.
- **Smart Routing:** Uses **Semantic Router** (`intent_router.py`) to automatically detect when a query requires a Knowledge Base (RAG) search.
- **Docling Integration:** Intelligent PDF/Doc parsing with table preservation and semantic chunking.
- **Context Awareness:** Injected real-time system clock (date/time) for temporal queries.

### 🧭 Onboarding & UX
- **Onboarding Tour:** A 4-step spotlight tour (Welcome Modal + Spotlight) for first-time visitors (RU/EN/KZ).
- **Widget System:** Draggable, resizable components (Clock, Notes, Icebreakers, Chat).
- **Widget Scaling:** Global UI scale adjustment (70% - 140%) to fit any screen resolution.
- **Icebreakers Deck System:** Built-in scenarios (Hospital, Bank, Airport, Public Services) and support for custom card decks.

---

## 🛠️ Tech Stack

### Frontend
- **Framework:** React 18 (Vite 6)
- **3D Engine:** Three.js / React Three Fiber (R3F)
- **Animation:** Framer Motion 12, Lottie-react
- **Styling:** TailwindCSS 4, Ant Design 5
- **Physics:** Matter.js
- **LipSync:** `wawa-lipsync ^0.0.2` (Offline OVR viseme analysis)

### Backend
- **Framework:** FastAPI (Python 3.11+)
- **Routing:** `semantic-router` (Intent detection)
- **RAG:** `docling`, `langchain-docling`, `faiss-cpu`, `sentence-transformers`
- **AI Engine:** `ollama`, `openai`, `faster-whisper`
- **TTS:** `azure-cognitiveservices-speech`, `edge-tts`, `elevenlabs`

---

## ⚙️ System Requirements

| Component | Minimum | Recommended |
|-----------|---------|-------------|
| RAM | 4 GB | 8 GB (16 GB with local LLM) |
| CPU | Any modern x64 | — |
| GPU/VRAM | Not required | 8 GB+ for local Gemma4 |
| Browser | Chrome 90+, Edge 90+ | Chrome (WebGL 2.0 required) |
| OS | Windows 10+, Ubuntu 20.04+, macOS 12+ | — |
| Internet | Required for Azure cloud mode | Optional for local-only mode |

---

## 📋 Prerequisites

- **Node.js:** v18.0 or higher
- **Python:** v3.11 or higher
- **FFmpeg:** Required for audio decoding (STT).
- **Ollama:** Recommended for local LLM (gemma4:e2b).
- **Git LFS:** Required for downloading 3D models (.glb).

---

## 🚀 Installation

### 1. Clone & LFS
```bash
git lfs install
git clone https://github.com/crispynale/avara-ai-platform.git
cd avara-ai-platform
git lfs pull
```

### 2. Backend Setup
```bash
cd backend
python -m venv venv
# Activate venv (Windows: venv\Scripts\activate | Linux: source venv/bin/activate)
pip install -r requirements.txt
```

### 3. Frontend Setup
```bash
cd ..
npm install --legacy-peer-deps
```

---

## 🏃 Running the Application

### Windows (Recommended)
```bash
./run_app.bat
```
The launcher prompts you to choose a mode:

| Mode | Command | Best for |
|------|---------|----------|
| **[1] Development** | `npm run dev` | Local coding with hot-reload |
| **[2] Network** | `vite build` + `vite preview` | Fast WiFi access (<2 sec load) |

- **Development mode** starts the Vite dev server on `https://localhost:5173`. Changes to source files appear instantly (hot-reload), but loading over WiFi is slower (~20 s) due to unbundled ESM modules.
- **Network mode** automatically detects whether source files have changed since the last build. If unchanged, it skips the build step and launches in seconds. If code was modified, it rebuilds first. The preview server is accessible from any device on your local network at `https://<YOUR_IP>:5173`.

### Manual
**Terminal 1 — Backend:**
```bash
cd backend && python server.py
```
**Terminal 2 — Frontend (Dev):**
```bash
npm run dev
```
**Terminal 2 — Frontend (Network/Production):**
```bash
npm run network
```
Access at `https://localhost:5173`

---

## ⚙️ Configuration

Create a `.env` file in `backend/` based on `.env.example`:

| Variable | Description | Default / Source |
|----------|-------------|------------------|
| `AZURE_OPENAI_KEY` | Azure OpenAI API Key | Azure Portal → Keys and Endpoint |
| `AZURE_OPENAI_ENDPOINT` | Azure OpenAI Resource URL | Azure Portal → Keys and Endpoint |
| `AZURE_SPEECH_KEY` | Azure Speech API Key | Azure Portal → Keys and Endpoint |
| `AZURE_SPEECH_REGION` | Azure region (e.g. `eastus`) | Azure Portal → Overview |
| `AZURE_SEARCH_KEY` | Azure AI Search Admin Key | Azure Portal → Keys |
| `AZURE_SEARCH_ENDPOINT` | Azure AI Search URL | Azure Portal → Overview |
| `OPENAI_API_KEY` | Standard OpenAI API Key | platform.openai.com |
| `ELEVENLABS_API_KEY` | ElevenLabs API Key | elevenlabs.io Profile |
| `SSL_KEY_PATH` | Path to SSL private key | `key.pem` |
| `SSL_CERT_PATH` | Path to SSL certificate | `cert.pem` |

> All Azure credentials are optional — the system runs fully in local mode (Faster-Whisper + Ollama) without any cloud keys.

---

## 🤖 Local LLM (Ollama)

For the best experience without cloud keys, use **Gemma 4**.
1. Install [Ollama](https://ollama.ai).
2. Pull the recommended model:
```bash
ollama pull gemma4:e2b
```
AVARA automatically detects Ollama and enables `think=False` mode for Gemma models to ensure brief, human-like responses.

---

## 📂 Project Structure

```
avara-ai-platform/
├── backend/                  # FastAPI Server & AI Logic
│   ├── data/                 # RAG Documents (.pdf, .txt, .md)
│   ├── intent_router.py      # Semantic Routing (RAG vs LLM)
│   ├── rag_manager.py        # Docling-powered RAG pipeline
│   ├── tts_engine.py         # Multi-provider TTS (Azure/Edge/11Labs)
│   └── app_logic.py          # Core AI Orchestration
├── src/                      # React Frontend
│   ├── components/
│   │   ├── OnboardingTour.jsx # Spotlight Tour
│   │   ├── WidgetLayer.jsx    # Draggable Widget System
│   │   └── Avatar.jsx         # 3D Avatar Rendering
│   └── services/
│       ├── audio.js           # PTT/VAD & Waveform logic
│       └── WawaLipsyncService.js # OVR Lipsync Engine
└── run_app.bat               # Windows Quick-Launch
```

---

## 📚 Knowledge Base (RAG)

To add your own data to Nika's knowledge base:
1. Place your `.pdf`, `.txt`, or `.md` files in the `backend/data/` folder.
2. Restart the backend server.
3. The RAG system will automatically index the documents using **Docling** for semantic structure analysis.

> **Note:** On the first run, the system automatically determines when a query requires RAG via the `intent_router`.

---

## 🎨 Avatar Configuration

Avatars are defined in `public/assets/avatars.json`:

```json
{
  "id": "nika",
  "name": "Nika",
  "modelPath": "/assets/Nika.glb",
  "thumbnailPath": "/assets/Nika.jpg",
  "idleAnimationKeyword": "idle",
  "talkAnimationKeyword": "speak"
}
```

Multiple avatars can be added to the array and selected from the Settings panel at runtime.

---

## ❓ Troubleshooting

- **Docling Models:** On the first run with PDF files, Docling will download ~500MB of models (OCR/Structure). Ensure you have internet access.
- **Intent Router Init:** If the backend fails on first request with `Index not ready`, simply restart the backend server; it will re-initialize the semantic index.
- **OVR LipSync:** Requires a user interaction (click anywhere) to activate the Web Audio Context in the browser.
- **FFmpeg Error:** Ensure FFmpeg is in your system PATH. Test with `ffmpeg -version`.
- **HDR lighting fails to load (avatar invisible):** The 3D scene requires `potsdamer_platz_1k.hdr`. If the app crashes with `Failed to fetch` on first launch, download it manually (VPN may be required) and place at `public/hdri/potsdamer_platz_1k.hdr`.
- **Port 8000 already in use:** Another backend instance is running. Find and kill it:
```powershell
  netstat -ano | findstr :8000
  taskkill /F /PID <PID>
```

---

## 📜 License

© 2026 Tagir Suleimanov. Proprietary software.
All rights reserved. Unauthorized commercial use is prohibited.
Contact: tagirsuleimanov30@gmail.com
