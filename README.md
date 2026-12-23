# AVARA — 3D AI Avatar Embedded Widget & Chrome Extension

<p align="center">
  <img src="public/promo.png" width="100%" alt="AVARA Widget Showcase" style="border-radius: 12px; box-shadow: 0 12px 36px rgba(0,0,0,0.3);"/>
</p>

<p align="center">
  <strong>Next-Generation Conversational 3D AI Assistant for Web & Browser Extension</strong>
</p>

<p align="center">
  <a href="https://github.com/crispynale/AVARA-Widget"><img src="https://img.shields.io/badge/GitHub-Repository-blue?logo=github" alt="Repo"/></a>
  <img src="https://img.shields.io/badge/Manifest-V3-success?logo=googlechrome" alt="Manifest V3"/>
  <img src="https://img.shields.io/badge/React-18-61dafb?logo=react" alt="React 18"/>
  <img src="https://img.shields.io/badge/Three.js-R3F-black?logo=three.js" alt="Three.js"/>
  <img src="https://img.shields.io/badge/FastAPI-Python_3.11+-009688?logo=fastapi" alt="FastAPI"/>
  <img src="https://img.shields.io/badge/License-Proprietary-red" alt="License"/>
</p>

---

## 🌟 Overview

**AVARA Widget** is a compact, interactive 3D AI avatar assistant designed to seamlessly embed into any website or run as a **Chrome Extension (Manifest V3)** across the entire web.

Powered by **Three.js / React Three Fiber**, real-time WebSocket communication, synchronized lip-sync, and a FastAPI backend with RAG (Knowledge Base) and Web Search capabilities, AVARA delivers an engaging conversational experience without disturbing the host page layout.

---

## ✨ Key Capabilities

### 🌐 Dual Deployment Targets
1. **Standalone Embed Mode (`http://127.0.0.1:5173`)**:
   - Embeds seamlessly into any website via an isolated iframe or host container.
   - Includes a full offline clone of the official AVARA website (`public/host-page/index.html`) as the default background host.
2. **Google Chrome Extension (Manifest V3)**:
   - Injects directly into **any webpage** via an isolated **Shadow DOM** (`dist-extension`).
   - Branded AVARA toolbar icon with live online/offline status bar, `Alt+A` toggle shortcut, and clean tab state sync via `chrome.runtime` background service worker.
   - Background service worker proxies local backend, OpenAI Vector Stores, Thesis `rag_lab` uploads, and Ollama model discovery so all features work on HTTPS sites without Mixed Content or CSP errors.

### 🎭 High-Fidelity 3D Avatar (Nika)
- **WebGL 2.0 Real-Time Rendering**: Photorealistic lighting (HDRI environment), skin shader, and responsive camera viewport.
- **Natural Idle & Breathing Animations**: Organic eye blinks, subtle head turns, and reactive emotions (*happy*, *sad*, *neutral*).
- **Dual Lip-Sync Engine**:
  - **OVR Visemes**: Real-time spectral audio analysis via `wawa-lipsync` for Edge-TTS and ElevenLabs.
  - **ARKit BlendShapes**: 52+ facial blendshapes synchronized at 60 FPS for maximum realism.
- **Zero T-Pose / Warm WebGL Context**: The WebGL scene and 3D skeleton remain preserved in memory when minimized. Unminimizing is instantaneous with zero reload latency or T-pose glitching.

### 📐 Ergonomic & Adaptive Widget UI
- **Floating Branded Launcher**: Sleek circular launcher with AVARA logo, breathing glow, and hover levitation in the bottom-right corner.
- **Collapsible Chat Overlay**: Collapse the transcript with a single tap to view the full 3D avatar viewport, or expand it for reading conversations.
- **3 Responsive Sizes**: `Small`, `Medium`, and `Large`, with automatic height capping to always fit comfortably on the screen.
- **Dynamic Zoom Counter-Scaling (Ctrl+ / Ctrl-)**:
  - Dynamically calculates viewport DPI and applies CSS counter-scaling (`zoom = 1 / zoomFactor`).
  - The widget never blows up or disappears when the user changes browser zoom or uses high-DPI scaling.
- **Text-Only Mode (`showAvatar: false`)**: One toggle converts the assistant into an ultra-compact text-only chat window.
- **Physics Clear Animation**: Clearing chat simulates physical falling bubbles using 2D physics before resetting.

### 🧠 Intelligent Conversational AI Backend
- **Real-Time Streaming**: Token-by-token text streaming over WebSockets (`/ws/chat`).
- **Push-to-Talk (PTT) Voice Input**: Hold-to-record voice input with animated audio level bars.
- **Speech-to-Text (STT)**: Fast voice transcription using Faster-Whisper / OpenAI Whisper.
- **Knowledge Base (RAG)**: Built-in FAISS retrieval and integrated **Thesis RAG (`rag_lab`)** corporate search engine (Hybrid BM25 + E5-large + BGE-reranker) with RBAC roles (`public`, `staff`, `hr`, `management`), prompt-injection defense, source citations, and role-gated drag-and-drop document upload (`hr`/`management`).
- **Local & Cloud LLMs**: Supports **OpenAI** (cloud) and local **Ollama** models (`gemma4:e2b` default, with live auto-detected model picker in Settings).
- **3-Language Interface**: Instant UI switching between **Russian (RU)**, **English (EN)**, and **Kazakh (KZ)** with collapsible settings groups and lightweight text-first defaults (`showAvatar: false`, `audioEnabled: true`).
- **Live Web Search**: Automatic web verification with interactive external link chips.

---

## 🖼️ UI Showcase & Key Features

<p align="center">
  <img src="docs/screenshots/01_widget_chat_rag.png" width="100%" alt="AVARA Widget Live Corporate RAG Chat with Citations" />
  <br/>
  <em>Compact text-first chat widget embedded on the host page answering a corporate policy question via local <code>rag_lab</code> + Ollama with grounded source citation badges.</em>
</p>

| General & 3-Language UI (`RU`/`EN`/`KZ`) | AI Tab & Live Local Ollama Picker | Knowledge Base, RBAC & Upload |
| :---: | :---: | :---: |
| <img src="docs/screenshots/02_settings_general_i18n.png" width="260" alt="General Settings & Language Switcher" /> | <img src="docs/screenshots/03_settings_ai_ollama.png" width="260" alt="AI Tab with Live Local Ollama Models" /> | <img src="docs/screenshots/04_settings_knowledge_upload.png" width="260" alt="Knowledge Base RBAC & Drag-and-Drop Uploader" /> |
| Instant `RU`/`EN`/`KZ` UI switching, responsive sizing, and collapsible 3D avatar mode (`showAvatar: false` by default). | Custom rounded dropdowns auto-populated from local Ollama (`/api/tags`), with `gemma4:e2b` recommended by default. | Role-gated (`hr`/`management`) drag-and-drop PDF/DOCX/TXT/MD uploader with RBAC access level & `rag_lab` service URL. |

---

## 🛠️ Architecture & Tech Stack

```
AVARA Platform Architecture
┌─────────────────────────────────────────────────────────────┐
│                      Client Layers                          │
│                                                             │
│  [ Chrome Extension (Manifest V3) ]    [ Standalone Web ]   │
│         Shadow DOM Host                Host Page (Iframe)   │
│                 │                               │           │
│                 └──────────────┬────────────────┘           │
│                                │                            │
│                  ┌─────────────▼────────────┐               │
│                  │  React 18 + Vite 6 App   │               │
│                  │  - R3F / Three.js 3D     │               │
│                  │  - Dynamic Zoom Engine   │               │
│                  │  - Glassmorphic UI       │               │
│                  └─────────────┬────────────┘               │
└────────────────────────────────┼────────────────────────────┘
                                 │ WebSocket / HTTP
┌────────────────────────────────▼────────────────────────────┐
│                    FastAPI AI Backend                       │
│  - WebSocket Server (/ws/chat)                              │
│  - Whisper STT (/stt)                                       │
│  - LLM Orchestrator (OpenAI / Ollama)                       │
│  - TTS & Viseme Engine (Edge-TTS / Piper ONNX / ElevenLabs) │
│  - RAG Manager (FAISS + Thesis rag_lab HTTP Client)         │
└─────────────────────────────────────────────────────────────┘
```

### Technology Breakdown
- **Frontend**: React 18, Vite 6, Three.js, `@react-three/fiber`, `@react-three/drei`, Lucide Icons, Ant Design.
- **Audio & Lip-Sync**: Web Audio API, `wawa-lipsync`, Silero VAD (ONNX Runtime Web).
- **Extension**: Chrome Manifest V3, Webpack/Vite dual-target bundling, Shadow DOM injection.
- **Backend**: FastAPI, Uvicorn, LangChain, FAISS CPU, Sentence-Transformers, Edge-TTS, Piper TTS (ONNX), Faster-Whisper.

### ⚡ Performance & Low-Latency Pipeline
- **Allocation-Free 60+ FPS Render Loop**: 3D gaze tracking and morph target calculations use cached bone references and reusable vector scratchpads, eliminating Garbage Collection spikes and micro-stutters.
- **Zero-Copy Audio Decoding & Silence Trimming**: WebSocket audio payloads decode directly into `ArrayBuffer` and Web Audio `decodeAudioData`, with automatic leading/trailing MP3 silence trimming (`_trimSilence`) for natural transitions between sentences.
- **True Streaming Responses API & Persistent HTTP/2 Client**: OpenAI Responses API (`gpt-6-luna`) streams text tokens (`response.output_text.delta`) live, reuses the `AsyncOpenAI` connection pool across queries, and omits unnecessary reasoning overhead on `gpt-6-luna` for fast time-to-first-token (~0.7–1.5 s).
- **Local Offline Piper TTS (RU / EN / KZ Female Voices)**: `piper-tts` (`>=1.2.0`) runs lightweight ONNX models on CPU (~220–650 ms per sentence, 0% GPU/VRAM, 0 network calls), pre-warmed in the background on server startup with female voices for all three languages (`ru_RU-irina-medium`, `en_US-amy-medium`, `kk_KZ-issai-high` Raya `speaker_id=3`).
- **Persistent Pre-Warmed Edge-TTS WebSocket**: `edge-tts` (`>=7.4.2`) pre-warms a persistent WebSocket while the LLM is thinking (`0 ms` handshake on reuse), defaults to a single stable multilingual female voice (`en-US-AvaMultilingualNeural`), and uses sequential synthesis (`EDGE_TTS_WORKERS=1`) with slow-node eviction, retry + split recovery, and a 5-second Defense Mode safeguard.
- **Fast First-Sentence TTS Chunking**: The server emits completed phrases while the LLM is streaming (up to 160 characters), avoids splitting decimal numbers, abbreviations, or unbalanced brackets, and lets short complete first sentences start speaking immediately.
- **Zero Cold-Start Model Pre-Warming**: Piper TTS voices, Whisper STT models, and semantic routing tables pre-warm asynchronously in background threads on FastAPI startup.

---

## 🚀 Quick Start

### Prerequisites
- **Node.js**: v18.0 or higher
- **Python**: v3.11 or higher
- **Git** with Git LFS support

### 1. Clone the Repository
```bash
git clone https://github.com/crispynale/AVARA-Widget.git
cd AVARA-Widget
```

### 2. Configure Backend Credentials
Create `backend/.env` based on `backend/.env.example`:
```env
OPENAI_API_KEY=your_openai_api_key_here
# Optional Azure / ElevenLabs keys can be configured here
```

### 3. Launch via Windows Batch (All-in-One)
Double-click or run:
```bat
run_app.bat
```
`run_app.bat` automatically:
- Creates and configures Python `.venv`
- Installs backend and frontend dependencies if absent
- Generates local SSL certificates if needed
- Launches the FastAPI backend (`http://localhost:8080`)
- Starts the Vite frontend (`http://127.0.0.1:5173`)

> **Full stack with Thesis RAG (`rag_lab`) + local Ollama:** run `..\rag_lab\run_thesis_widget.bat`, which additionally starts Ollama (`gemma4:e2b`) and the `rag_lab` retrieval service on `http://127.0.0.1:8090`.

---

## 🧩 Building the Chrome Extension

To build the ready-to-load Chrome Extension:

```bash
npm run build:extension
```

This compiles all React components, Three.js shaders, CSS, and background service workers into the `dist-extension/` directory.

### Loading into Google Chrome:
1. Open Chrome and navigate to `chrome://extensions/`.
2. Enable **Developer mode** (toggle in the top-right corner).
3. Click **Load unpacked** (*Загрузить распакованное расширение*).
4. Select the `dist-extension` folder inside this project.
5. The AVARA assistant will now appear on every webpage you visit!

---

## ⚙️ Settings & Configuration

Click the **⚙️ Settings** icon in the widget top bar to customize:

| Category | Available Options | Description |
|----------|-------------------|-------------|
| **General** | UI Language (`RU` / `EN` / `KZ`), Widget Size (`Small`, `Medium`, `Large`), 3D Avatar Toggle (collapses 3D background, camera & emotion controls when off) | Interface language, layout scale, and lightweight text-only vs. 3D avatar mode |
| **AI** | Provider (`OpenAI GPT-6 Luna` / `Ollama`), Local Ollama model picker, API Key, Temperature, System Instruction | Configure LLM provider, parameters, and response style |
| **Knowledge Base** | RAG Provider (`Thesis rag_lab` / `OpenAI Vector Stores` / `Built-in FAISS`), Deployment Mode (`Local Ollama` / `Hybrid` / `Cloud`), Local Ollama Model, RBAC Role (`public` / `staff` / `hr` / `management`), Drag-and-Drop Document Upload, Web Search | Corporate RAG search, Vector Stores management, access-level filtering, and live document ingestion |
| **Voice** | Audio Output Toggle, TTS Engine (`Edge-TTS` / `Piper TTS` / `ElevenLabs`), Edge/Piper Voice override, Local Whisper STT | Cloud or offline CPU speech synthesis and voice input settings |

---

## 📂 Project Structure

```
AVARA-Widget/
├── backend/                  # FastAPI Backend Server
│   ├── config/               # Domain config & loaders
│   ├── data/                 # RAG documents (Markdown, templates)
│   ├── functions/            # Tool registry & vector store helpers
│   ├── app_logic.py          # AI conversational orchestration
│   ├── intent_router.py      # Semantic query intent router
│   ├── rag_manager.py        # FAISS document retrieval
│   ├── thesis_rag_client.py  # HTTP client for rag_lab corporate RAG service
│   ├── server.py             # FastAPI entry point & WebSocket handler
│   ├── tts_engine.py         # Multi-provider TTS & viseme generator
│   ├── tests/                # Backend unit & integration tests
│   └── requirements.txt      # Python dependencies
├── extension/                # Extension Manifest & icons
│   ├── icons/                # AVARA toolbar icons (online/offline status bar)
│   └── manifest.json         # Chrome MV3 definition
├── public/                   # Static assets & 3D models
│   ├── assets/               # 3D avatar (Nika.glb), logos, thumbnails
│   ├── backgrounds/          # 3D stage backdrop textures
│   ├── hdri/                 # Lighting environment maps (.hdr)
│   ├── host-page/            # Local AVARA host website for iframe embed
│   ├── vad/                  # Silero VAD & ONNX WebAssembly bundles
│   └── promo.png             # Official showcase promo image
├── src/                      # React Frontend Source
│   ├── components/           # Avatar Canvas, Settings, Chat, Overlays, uiI18n.js
│   ├── services/             # Audio, Lip-sync, WebSocket backend client
│   ├── App.jsx               # Root widget application
│   ├── contentScript.jsx     # Chrome Extension Shadow DOM injector
│   ├── background.js         # Chrome MV3 background service worker
│   └── index.css             # Glassmorphic styles & zoom compensation
├── run_app.bat               # Windows quick-launch script
├── vite.config.js            # Standalone Vite config
└── vite.config.extension.js  # Extension build pipeline config
```

---

## 🔒 Security & Privacy

- All API keys and sensitive environment files (`.env`, `config.json`, `*.pem`, `*.key`) are strictly ignored via `.gitignore` and never committed to version control.
- In extension mode, microphone access is only requested upon explicit user interaction (holding the mic button).
- Audio recordings are processed in memory and never stored permanently on the server.

---

## 📜 License & Author

© 2026 **Tagir Suleimanov** ([@crispynale](https://github.com/crispynale)). All rights reserved.  
Contact: `tagirsuleimanov30@gmail.com`
