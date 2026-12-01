import asyncio
import json
import logging
import time
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, UploadFile, File, Form # type: ignore
from fastapi.middleware.cors import CORSMiddleware # type: ignore
import uvicorn # type: ignore
import re

# Import our real domain logic
from app_logic import AppLogic # type: ignore
from faster_whisper import WhisperModel # type: ignore
import tempfile
import os
from typing import List, Optional, cast
import base64
import azure.cognitiveservices.speech as speechsdk # type: ignore
from tts_engine import TTSEngine # type: ignore
import re

def strip_markdown_links_for_tts(text: str) -> str:
    """
    Умная очистка текста для TTS: полностью убирает URL, сноски, markdown-ссылки,
    домены и фразы-приписки источников ('Подробнее на сайте...', 'Источник: ...'),
    чтобы аватар вслух произносил только живую речь без мусора.
    """
    if not text:
        return ""
    # 0. Убрать сноски вида 【4:0†source】 или 【doc:file.md】
    text = re.sub(r'【[^】]*】', '', text)
    # 1. QR-токены [QR_CODE:...] и числовые сноски [1], [2]
    text = re.sub(r'\[QR_CODE:[\s\S]*?\]', '', text)
    text = re.sub(r'\[\d+\]', '', text)
    # 2. Фразы-приписки перед источниками
    text = re.sub(r'(?i)\b(?:источники?|читайте\s+на|ссылк[аи]|source|references?)\s*:\s*', '', text)
    text = re.sub(r'(?i)\b(?:подробнее(?:\s+можно\s+прочитать|\s+читайте)?\s*(?:на|в)?\s*(?:сайте|портале|странице|источнике)?)[:\s]*', '', text)
    # 3. Любые markdown-ссылки [label](url) — полностью вырезаем для голоса
    text = re.sub(r'!?\[[^\]]*\]\([^)]*\)', '', text)
    # 4. Голые URL (http/https/www/qr://) и домены
    text = re.sub(r'(?:https?://|www\.|qr://)\S+', '', text)
    text = re.sub(r'\b[a-zA-Z0-9-]+\.(?:com|org|ru|net|io|edu|gov|kz|by)(?:/\S*)?', '', text)
    # 5. Пустые скобки
    text = re.sub(r'\(\s*\)', '', text)
    text = re.sub(r'\[\s*\]', '', text)
    # 6. Артефакты пунктуации
    text = re.sub(r'\s+([,.:;!?])', r'\1', text)
    text = re.sub(r'([,;:])\s*[,;:]+', r'\1', text)
    text = re.sub(r'[:\-—]\s*$', '.', text)
    text = re.sub(r'\.{2,}', '.', text)
    # 7. Лишние пробелы
    text = re.sub(r'[ \t]{2,}', ' ', text).strip()
    # 8. Если не осталось букв или цифр — не озвучивать
    if not re.search(r'[a-zA-Zа-яА-ЯёЁ0-9]', text):
        return ""
    return text
from dotenv import load_dotenv

# Load secrets from .env file
load_dotenv()

SSL_KEY_PATH = os.getenv("SSL_KEY_PATH", "key.pem")
SSL_CERT_PATH = os.getenv("SSL_CERT_PATH", "cert.pem")

# Silence noisy library logs
logging.getLogger("transformers").setLevel(logging.WARNING)
logging.getLogger("sentence_transformers").setLevel(logging.WARNING)
logging.getLogger("httpx").setLevel(logging.WARNING)
logging.getLogger("faiss").setLevel(logging.WARNING)

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = FastAPI(title="AI Avatar Web Backend")

# We must allow the React Vite dev server (usually localhost:5173 or 5174)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"], # In production, restrict this!
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Initialize the real LLM logic
app_logic = AppLogic()
tts_engine = TTSEngine()

from intent_router import intent_router
# Router will initialize lazily on first request to avoid startup conflicts

# whisper_models = {} e.g. {"base": model_instance}
whisper_models = {}

def get_whisper_model(model_size: str):
    if model_size not in whisper_models or whisper_models[model_size] is None:
        logger.info(f"Initializing Whisper STT model '{model_size}' on CPU...")
        whisper_models[model_size] = WhisperModel(model_size, device="cpu", compute_type="int8")
        logger.info(f"Whisper STT Model '{model_size}' loaded.")
    return whisper_models[model_size]

def unload_whisper():
    global whisper_models
    if whisper_models:
        logger.info("Unloading Whisper STT models...")
        whisper_models = {}
        import gc
        gc.collect()

@app.on_event("startup")
async def on_startup_prewarm():
    """
    Pre-warms the default Whisper STT model and semantic router in a background thread
    so the first user interaction has zero cold-start delay.
    """
    def _warmup():
        try:
            logger.info("[Prewarm] Warming up default Whisper STT model...")
            get_whisper_model("base")
            logger.info("[Prewarm] Whisper STT model ready.")
        except Exception as e:
            logger.warning(f"[Prewarm] Whisper warmup skipped: {e}")

        try:
            logger.info("[Prewarm] Initializing intent router...")
            from intent_router import intent_router
            _ = getattr(intent_router, 'routes', None)
            logger.info("[Prewarm] Intent router ready.")
        except Exception as e:
            logger.warning(f"[Prewarm] Intent router warmup skipped: {e}")

    asyncio.create_task(asyncio.to_thread(_warmup))

@app.get("/status")
async def read_status():
    return {"status": "ok", "message": "Backend is running"}

@app.get("/api/backgrounds")
async def list_backgrounds():
    """Scans the public/backgrounds directory and returns available image filenames."""
    IMAGE_EXTS = {'.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif'}
    server_dir = os.path.dirname(os.path.abspath(__file__))
    bg_dir = os.path.normpath(os.path.join(server_dir, '..', 'public', 'backgrounds'))
    
    if not os.path.isdir(bg_dir):
        return {"backgrounds": []}
    
    files = sorted([
        f for f in os.listdir(bg_dir)
        if os.path.isfile(os.path.join(bg_dir, f)) and os.path.splitext(f)[1].lower() in IMAGE_EXTS
    ])
    return {"backgrounds": [f"/backgrounds/{f}" for f in files]}

@app.get("/api/gallery-images")
async def list_gallery_images():
    """Scans public/assets/gallery and returns all images found."""
    IMAGE_EXTS = {'.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif'}
    server_dir = os.path.dirname(os.path.abspath(__file__))
    gallery_dir = os.path.normpath(os.path.join(server_dir, '..', 'public', 'assets', 'gallery'))
    
    if not os.path.isdir(gallery_dir):
        return {"images": []}
    
    files = sorted([
        f for f in os.listdir(gallery_dir)
        if os.path.isfile(os.path.join(gallery_dir, f)) and os.path.splitext(f)[1].lower() in IMAGE_EXTS
    ])
    
    images = []
    for f in files:
        # Simple name: remove extension, replace '-' or '_' with space
        name = os.path.splitext(f)[0].replace('_', ' ').replace('-', ' ').title()
        images.append({
            "src": f"/assets/gallery/{f}",
            "caption": name
        })
    return {"images": images}

CONFIG_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "config.json")
TEMPLATES_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "templates.json")

@app.get("/api/templates")
async def get_templates():
    """Returns saved widget templates from templates.json."""
    if os.path.exists(TEMPLATES_FILE):
        try:
            with open(TEMPLATES_FILE, "r", encoding="utf-8") as f:
                return json.load(f)
        except Exception as e:
            logger.error(f"Error reading templates: {e}")
    return {}

@app.post("/api/templates")
async def save_templates(templates_data: dict):
    """Saves widget templates to templates.json."""
    try:
        os.makedirs(os.path.dirname(TEMPLATES_FILE), exist_ok=True)
        with open(TEMPLATES_FILE, "w", encoding="utf-8") as f:
            json.dump(templates_data, f, ensure_ascii=False, indent=2)
        return {"status": "success"}
    except Exception as e:
        logger.error(f"Error saving templates: {e}")
        return {"status": "error", "message": str(e)}

@app.get("/api/settings")
async def get_settings():
    """Returns saved settings from config.json. Falls back to safe defaults (and .env) if missing."""
    settings = {}
    if os.path.exists(CONFIG_FILE):
        try:
            with open(CONFIG_FILE, "r", encoding="utf-8") as f:
                settings = json.load(f)
        except Exception as e:
            logger.error(f"Error reading config: {e}")
            
    # Inject missing secrets from .env
    if not settings.get("openaiKey"):
        settings["openaiKey"] = os.getenv("OPENAI_API_KEY", "")
    if not settings.get("elevenlabsKey"):
        settings["elevenlabsKey"] = os.getenv("ELEVENLABS_API_KEY", "")
    if not settings.get("azureSpeechRegion"):
        settings["azureSpeechRegion"] = os.getenv("AZURE_SPEECH_REGION", "")
    if not settings.get("azureSpeechKey"):
        settings["azureSpeechKey"] = os.getenv("AZURE_SPEECH_KEY", "")
    if not settings.get("azureSearchEndpoint"):
        settings["azureSearchEndpoint"] = os.getenv("AZURE_SEARCH_ENDPOINT", "")
    if not settings.get("azureSearchKey"):
        settings["azureSearchKey"] = os.getenv("AZURE_SEARCH_KEY", "")
    if not settings.get("azureSearchIndex"):
        settings["azureSearchIndex"] = os.getenv("AZURE_SEARCH_INDEX", "")
    if not settings.get("azureOpenaiEndpoint"):
        settings["azureOpenaiEndpoint"] = os.getenv("AZURE_OPENAI_ENDPOINT", "")
    if not settings.get("azureOpenaiKey"):
        settings["azureOpenaiKey"] = os.getenv("AZURE_OPENAI_KEY", "")

    return settings

@app.post("/api/settings")
async def save_settings(settings: dict):
    """Saves settings to config.json, applying dynamic logic changes instantly if needed."""
    try:
        with open(CONFIG_FILE, "w", encoding="utf-8") as f:
            json.dump(settings, f, ensure_ascii=False, indent=2)
            
        # Update AppLogic instances dynamically
        app_logic.set_openai_key(settings.get("openaiKey", ""))
        app_logic.set_azure_openai_credentials(
            settings.get("azureOpenaiEndpoint", ""),
            settings.get("azureOpenaiKey", "")
        )
            
        return {"status": "success", "message": "Settings saved to server."}
    except Exception as e:
        logger.error(f"Error saving config: {e}")
        return {"status": "error", "message": str(e)}

@app.post("/upload-rag")
async def upload_rag_document(file: UploadFile = File(...)):
    """Uploads a .txt or .md document to the RAG data directory."""
    if not file.filename.endswith((".txt", ".md")):
        return {"status": "error", "message": "Only .txt and .md files are supported"}
    
    file_path = os.path.join("data", file.filename)
    os.makedirs("data", exist_ok=True)
    
    content = await file.read()
    with open(file_path, "wb") as f:
        f.write(content)
    
    # Reload RAG documents
    app_logic.rag.load_documents()
    return {"status": "success", "message": f"Uploaded {file.filename} and re-indexed RAG."}

@app.post("/api/upload-to-openai")
async def upload_to_openai_vector_store():
    """
    Загружает текущий документ из data/ в OpenAI Vector Store.
    Используется когда ragProvider=openai.
    """
    from fastapi import HTTPException
    from fastapi.responses import JSONResponse
    from pathlib import Path
    try:
        from functions.vector_store_manager import (
            create_or_get_vector_store,
            delete_old_files,
            upload_file_to_vector_store
        )
        
        if not app_logic.openai_client:
            return JSONResponse(
                {"status": "error", "message": "OpenAI client not initialized. Set OpenAI API key first."},
                status_code=400
            )
        
        # Получить или создать vector store
        vector_store_id = await create_or_get_vector_store(app_logic.openai_client)
        
        # Сохранить ID в app_logic для последующих запросов
        app_logic.openai_vector_store_id = vector_store_id
        
        # Сохранить vector_store_id в config чтобы переживал перезапуск
        try:
            import json
            config_path = os.path.join(os.path.dirname(__file__), "config.json")
            existing_config = {}
            if os.path.exists(config_path):
                with open(config_path, "r", encoding="utf-8") as f:
                    existing_config = json.load(f)
            existing_config["openaiVectorStoreId"] = vector_store_id
            with open(config_path, "w", encoding="utf-8") as f:
                json.dump(existing_config, f, indent=2)
            logger.info(f"[UploadToOpenAI] Vector store ID saved to config: {vector_store_id}")
        except Exception as e:
            logger.warning(f"[UploadToOpenAI] Could not save to config: {e}")
        
        # Найти документы в data/
        docs_path = Path("data")
        
        # Только текстовые документы — НЕ .json (templates.json и т.п. не нужны в vector store)
        ALLOWED_EXTENSIONS = {".md", ".txt", ".pdf"}
        files = [f for f in docs_path.iterdir() if f.suffix.lower() in ALLOWED_EXTENSIONS]
        
        if not files:
            return JSONResponse(
                {"status": "error", "message": f"No files found in {docs_path}"},
                status_code=400
            )
        
        # Удалить старые файлы
        deleted = await delete_old_files(app_logic.openai_client, vector_store_id)
        
        # Загрузить новые
        results = []
        for file_path in files:
            result = await upload_file_to_vector_store(
                app_logic.openai_client,
                str(file_path),
                vector_store_id
            )
            results.append({"file": file_path.name, **result})
        
        success_count = sum(1 for r in results if r["status"] == "ok")
        
        return JSONResponse({
            "status": "ok",
            "vector_store_id": vector_store_id,
            "deleted_old": deleted,
            "uploaded": results,
            "summary": f"{success_count}/{len(results)} files uploaded successfully"
        })
        
    except Exception as e:
        logger.error(f"[UploadToOpenAI] Error: {e}")
        return JSONResponse(
            {"status": "error", "message": str(e)},
            status_code=500
        )


def _save_vector_store_id_to_config(vs_id: str):
    try:
        cfg = {}
        if os.path.exists(CONFIG_FILE):
            with open(CONFIG_FILE, "r", encoding="utf-8") as f:
                cfg = json.load(f)
        cfg["openaiVectorStoreId"] = vs_id
        with open(CONFIG_FILE, "w", encoding="utf-8") as f:
            json.dump(cfg, f, ensure_ascii=False, indent=2)
        logger.info(f"[Config] Saved openaiVectorStoreId: {vs_id}")
    except Exception as e:
        logger.warning(f"[Config] Failed to save openaiVectorStoreId: {e}")


@app.get("/api/vector-stores")
async def get_vector_stores():
    """Возвращает список всех доступных Vector Stores и текущий активный ID."""
    from functions.vector_store_manager import list_vector_stores
    active_id = getattr(app_logic, "openai_vector_store_id", None) or os.getenv("OPENAI_VECTOR_STORE_ID", "")
    if not app_logic.openai_client:
        return {
            "stores": [],
            "active_id": active_id or None,
            "status": "warning",
            "message": "OpenAI API key не настроен."
        }
    stores = await list_vector_stores(app_logic.openai_client)
    return {
        "stores": stores,
        "active_id": active_id or None
    }


@app.post("/api/vector-stores")
async def create_new_vector_store(body: dict):
    """Создает новое хранилище и, если активного нет, делает его активным."""
    from functions.vector_store_manager import create_vector_store
    from fastapi.responses import JSONResponse
    if not app_logic.openai_client:
        return JSONResponse({"status": "error", "message": "OpenAI API key не настроен"}, status_code=400)
    
    name = (body.get("name") or "").strip() or "Новая база знаний"
    result = await create_vector_store(app_logic.openai_client, name)
    if result.get("status") == "ok":
        # Если активного хранилища еще нет, выберем созданное
        if not getattr(app_logic, "openai_vector_store_id", None):
            app_logic.openai_vector_store_id = result["id"]
            _save_vector_store_id_to_config(result["id"])
    return result


@app.post("/api/vector-stores/set-active")
async def set_active_vector_store(body: dict):
    """Переключает активный Vector Store для RAG/Responses API."""
    vs_id = (body.get("vector_store_id") or "").strip()
    app_logic.openai_vector_store_id = vs_id or None
    _save_vector_store_id_to_config(vs_id)
    logger.info(f"[Server] Active Vector Store set to: {app_logic.openai_vector_store_id}")
    return {"status": "ok", "active_id": app_logic.openai_vector_store_id}


@app.delete("/api/vector-stores/{vs_id}")
async def remove_vector_store(vs_id: str):
    """Удаляет векторное хранилище и его файлы из OpenAI."""
    from functions.vector_store_manager import delete_vector_store
    from fastapi.responses import JSONResponse
    if not app_logic.openai_client:
        return JSONResponse({"status": "error", "message": "OpenAI API key не настроен"}, status_code=400)
    
    res = await delete_vector_store(app_logic.openai_client, vs_id)
    if getattr(app_logic, "openai_vector_store_id", None) == vs_id:
        app_logic.openai_vector_store_id = None
        _save_vector_store_id_to_config("")
    return res


@app.get("/api/vector-stores/{vs_id}/files")
async def get_vector_store_files(vs_id: str):
    """Возвращает список файлов хранилища с именами и статусами."""
    from functions.vector_store_manager import list_store_files_with_details
    from fastapi.responses import JSONResponse
    if not app_logic.openai_client:
        return JSONResponse({"files": [], "error": "OpenAI API key не настроен"}, status_code=400)
    
    files = await list_store_files_with_details(app_logic.openai_client, vs_id)
    return {"files": files}


@app.post("/api/vector-stores/{vs_id}/files")
async def upload_files_to_store_endpoint(vs_id: str, files: List[UploadFile] = File(...)):
    """Загружает один или несколько файлов напрямую в указанный Vector Store."""
    from functions.vector_store_manager import upload_file_bytes_to_store
    from fastapi.responses import JSONResponse
    if not app_logic.openai_client:
        return JSONResponse({"status": "error", "message": "OpenAI API key не настроен"}, status_code=400)

    results = []
    for f in files:
        content = await f.read()
        res = await upload_file_bytes_to_store(
            app_logic.openai_client,
            content,
            f.filename or "document.txt",
            vs_id
        )
        results.append(res)
    
    success = sum(1 for r in results if r.get("status") == "ok")
    return {
        "status": "ok",
        "uploaded_count": success,
        "total": len(results),
        "results": results
    }


@app.delete("/api/vector-stores/{vs_id}/files/{file_id}")
async def remove_file_from_store_endpoint(vs_id: str, file_id: str):
    """Удаляет файл из хранилища и из Files API."""
    from functions.vector_store_manager import delete_file_from_store
    from fastapi.responses import JSONResponse
    if not app_logic.openai_client:
        return JSONResponse({"status": "error", "message": "OpenAI API key не настроен"}, status_code=400)
    
    res = await delete_file_from_store(app_logic.openai_client, vs_id, file_id)
    return res


@app.get("/api/vector-stores/file-info")
async def get_file_info_by_name(name: str):
    """
    Ищет файл по (partial) имени в активном vector store.
    Возвращает file_id, полное имя, размер и ссылку для просмотра через OpenAI Files API.
    Используется frontend при клике на бейдж 【doc:...】.
    """
    from fastapi.responses import JSONResponse
    if not app_logic.openai_client:
        return JSONResponse({"error": "OpenAI API key не настроен"}, status_code=400)

    vs_id = getattr(app_logic, "openai_vector_store_id", None) or os.getenv("OPENAI_VECTOR_STORE_ID", "")
    if not vs_id:
        return JSONResponse({"error": "Нет активного vector store"}, status_code=404)

    try:
        from functions.vector_store_manager import list_store_files_with_details
        files = await list_store_files_with_details(app_logic.openai_client, vs_id)
        # Find best match by name (case-insensitive partial match)
        name_lower = name.lower()
        match = None
        for f in files:
            fname = (f.get("filename") or "").lower()
            if name_lower in fname or fname in name_lower:
                match = f
                break
        if not match:
            return JSONResponse({"error": f"Файл '{name}' не найден в базе знаний"}, status_code=404)

        return {
            "file_id": match.get("file_id"),
            "filename": match.get("filename"),
            "size": match.get("size"),
            "status": match.get("status"),
            "vector_store_id": vs_id,
            # OpenAI Files API viewer URL (requires auth, but opens in platform)
            "platform_url": f"https://platform.openai.com/storage/files/{match.get('file_id')}"
        }
    except Exception as e:
        logger.error(f"[FileInfo] Error: {e}")
        return JSONResponse({"error": str(e)}, status_code=500)


@app.post("/stt")
async def process_stt(
    audio: UploadFile = File(...), 
    model: str = Form("base"),
    azureRegion: str = Form(""),
    azureKey: str = Form("")
):
    """
    Receives an audio file (webm, wav, etc.) from the frontend's MediaRecorder.
    In the real implementation, we pass this to speech_to_text(audio_bytes).
    """
    audio_bytes = await audio.read()
    logger.info(f"Received audio file for STT, size: {len(audio_bytes)} bytes")
    
    # Write to temp file because faster-whisper expects a file path or file-like object
    with tempfile.NamedTemporaryFile(delete=False, suffix=".wav") as temp_audio:
        temp_audio.write(cast(bytes, audio_bytes))
        temp_audio_path = temp_audio.name
        
    try:
        # Lazy loading & Unloading based on current request
        if model == "azure":
            unload_whisper() # Unload Whisper if Azure STT is requested
            # Use Azure Speech SDK
            if not azureKey or not azureRegion:
                logger.error("STT Process Error: Azure credentials missing.")
                return {"text": ""}
                
            def transcribe_azure_sync():
                logger.info("STT: Starting transcription with Azure Speech SDK")
                speech_config = speechsdk.SpeechConfig(subscription=azureKey, region=azureRegion)
                
                # Auto-detect language between en-US, ru-RU, kk-KZ
                auto_detect_source_language_config = speechsdk.languageconfig.AutoDetectSourceLanguageConfig(
                    languages=["ru-RU", "en-US", "kk-KZ"]
                )
                
                audio_config = speechsdk.audio.AudioConfig(filename=temp_audio_path)
                speech_recognizer = speechsdk.SpeechRecognizer(
                    speech_config=speech_config, 
                    auto_detect_source_language_config=auto_detect_source_language_config, 
                    audio_config=audio_config
                )
                
                result = speech_recognizer.recognize_once_async().get()
                if result.reason == speechsdk.ResultReason.RecognizedSpeech:
                    # Note: We can also get the detected language via AutoDetectSourceLanguageResult(result)
                    return result.text, None
                elif result.reason == speechsdk.ResultReason.NoMatch:
                    logger.warning("No speech could be recognized by Azure STT.")
                    return "", None
                elif result.reason == speechsdk.ResultReason.Canceled:
                    cancellation_details = result.cancellation_details
                    logger.error(f"Azure STT Speech Recognition canceled: {cancellation_details.reason}")
                    if cancellation_details.reason == speechsdk.CancellationReason.Error:
                        logger.error(f"Azure STT Error details: {cancellation_details.error_details}")
                    return "", None
                return "", None

            try:
                start_stt = time.perf_counter()
                res = await asyncio.to_thread(transcribe_azure_sync) # type: ignore
                full_transcription, info = res
                duration = (time.perf_counter() - start_stt) * 1000
                logger.info(f"Azure STT Result: '{full_transcription}' ({duration:.2f}ms)")
            except Exception as e:
                logger.error(f"Azure STT Process Error: {e}")
                full_transcription = ""
                
        else:
            # faster-whisper's transcribe is synchronous and CPU intensive
            # We must consume the generator inside the thread to avoid blocking the event loop
            def transcribe_sync():
                # Restrict Whisper to specific languages to prevent hallucinations like 'Avăscol...'
                # We use language detection but suggest the most likely ones
                local_model = get_whisper_model(model)
                logger.info(f"STT: Starting transcription with model {model} for {temp_audio_path}")
                segments, info = local_model.transcribe(
                    temp_audio_path, 
                    beam_size=1, # Reduced from 5 for much faster inference
                    language=None, # Auto-detect
                    initial_prompt="Russian, Kazakh, English medical conversation.",
                    task="transcribe"
                )
                
                # Filter detections: if it's not one of our 3 core languages, we might want to warn or force
                detected_lang = info.language
                valid_langs = ['ru', 'kk', 'en']
                if detected_lang not in valid_langs:
                    logger.warning(f"Detected unlikely language: {detected_lang}. Proceeding with best effort.")

                full_text = "".join([segment.text for segment in segments])
                return full_text, info

            try:
                start_stt = time.perf_counter()
                res = await asyncio.to_thread(transcribe_sync) # type: ignore
                full_transcription, info = res
                duration = (time.perf_counter() - start_stt) * 1000
                logger.info(f"Local STT Result: '{full_transcription}' ({duration:.2f}ms)")
            except Exception as e:
                logger.error(f"STT Process Error: {e}")
                full_transcription = ""
                info = None
            
            if info:
                logger.info(f"STT Result: '{full_transcription}' (Language: {info.language})")
    except Exception as e:
        logger.error(f"STT Error: {e}")
        full_transcription = ""
    finally:
        # Cleanup
        if os.path.exists(temp_audio_path):
            os.remove(temp_audio_path)
    
    return {"text": full_transcription.strip()}

@app.post("/proactive-prompt")
async def get_proactive_prompt(body: dict):
    """
    Generates a proactive message from Nika based on history and RAG.
    """
    history = body.get("history", [])
    user_text = body.get("lastUserText", "")
    
    response_text = await app_logic.generate_proactive_response(user_text, history)
    return {"text": response_text}


@app.post("/prompt")
async def prompt_handler(body: dict):
    """
    Legacy HTTP interface to get a single complete JSON response containing text, emotion, and TTS url.
    However, for the best Avatar experience, the WebSocket endpoint should be used to stream TTS bytes.
    """
    text = body.get("text", "")
    model = body.get("model", "gpt-4o")
    
    # We simulate a completed response here
    return {
        "text": f"This is a fallback standard response to '{text}' using {model}.",
        "emotion": "Happy",
        "ttsUrl": "" # In the old system, this required saving a WAV to /static/ and returning the URL
    }

@app.websocket("/ws/chat")
async def websocket_endpoint(websocket: WebSocket):
    await websocket.accept()
    logger.info("New WebSocket connection established")
    
    # Hint current_task as an Optional asyncio Task
    current_task: Optional[asyncio.Task[Any]] = None
    
    async def run_query(q_data):
        try:
            start_time = time.perf_counter()
            user_text = q_data.get("text", "")
            settings = q_data.get("settings", {})
            is_proactive = q_data.get("isProactive", False)
            image_b64 = q_data.get("image_b64", None)
            
            # Update credentials
            openai_key = settings.get("openaiKey", "")
            if openai_key:
                app_logic.set_openai_key(openai_key)
            azure_openai_endpoint = settings.get("azureOpenaiEndpoint", "")
            azure_openai_key = settings.get("azureOpenaiKey", "")
            if azure_openai_endpoint and azure_openai_key:
                app_logic.set_azure_openai_credentials(azure_openai_endpoint, azure_openai_key)

            logger.debug(f"[query] model={settings.get('model')} rag={settings.get('ragProvider')}")

            # Lazy unloading STT/RAG
            stt_model = settings.get("sttModel", "base")
            if stt_model == "azure":
                unload_whisper()

            rag_provider = settings.get("ragProvider", "local")
            # Не выгружать если openai — там тоже используется local FAISS для контекста
            if rag_provider not in ("local", "openai"):
                app_logic.rag.unload_local()

            # LLM Unloading Logic (Immediate VRAM cleanup when switching away from Ollama)
            current_model = settings.get("model", "gemma4:e2b")
            current_provider = "ollama"
            if current_model.startswith("gpt-") or current_model == "azure-openai":
                current_provider = "cloud"

            last_provider = getattr(app_logic, '_last_provider', None)
            last_model = getattr(app_logic, '_last_model', None)

            if last_provider == "ollama" and current_provider == "cloud" and last_model:
                logger.info(f"Switching from Ollama ({last_model}) to Cloud. Unloading model to free VRAM...")
                try:
                    # keep_alive=0 triggers immediate unloading in Ollama
                    await app_logic.ollama.chat(model=last_model, messages=[], keep_alive=0)
                except Exception as e:
                    logger.warning(f"Ollama unload failed: {e}")

            app_logic._last_provider = current_provider
            app_logic._last_model = current_model

            # RAG
            start_rag = time.perf_counter()
            generator = app_logic.ask_query(
                user_text=user_text,
                model=settings.get("model", "gemma4:e2b"),
                system_prompt=settings.get("systemPrompt", "You are Nika, a helpful AI avatar."),
                rag_provider=settings.get("ragProvider", "openai"),
                image_b64=image_b64,
                enable_web_search=bool(settings.get("enableWebSearch", False))
            )
            rag_duration = (time.perf_counter() - start_rag) * 1000
            logger.info(f"RAG took {rag_duration:.2f}ms")

            # Stream processing
            token_buffer = ""
            full_text = ""
            sentence_buffer = ""
            
            tts_mode = settings.get("ttsMode", "edge-tts")
            lang_setting = (settings.get("language") or "RU").upper()
            default_edge_voice = "ru-RU-SvetlanaNeural" if lang_setting == "RU" else ("kk-KZ-AigulNeural" if lang_setting == "KZ" else "en-US-AriaNeural")
            selected_voice = settings.get("azureVoice") if tts_mode == "azure" else (settings.get("edgeVoice") or default_edge_voice)
            
            EMOTIONS = ["Happy", "Sad", "Surprised", "Angry", "Scared", "Blush", "Laugh", "Disgusted", "Thinking"]
            EMO_PATTERN = rf"\*({'|'.join(EMOTIONS)})\*"
            
            await websocket.send_json({"type": "status", "status": "thinking"})
            start_llm = time.perf_counter()
            first_token_sent = False

            chunks_spoken_count = 0

            # Ordered async TTS pipeline: synthesize chunks concurrently without
            # blocking LLM token streaming, while sending audio in strict FIFO order.
            tts_queue: asyncio.Queue = asyncio.Queue()
            pending_tts_tasks: list[asyncio.Task] = []

            async def _synthesize_tts_chunk(text_to_speak: str):
                results = []
                stream = tts_engine.generate_audio_stream(
                    text_to_speak, engine=tts_mode, voice=selected_voice,
                    elevenlabs_key=settings.get("elevenlabsKey"),
                    elevenlabs_voice_id=settings.get("elevenlabsVoiceId"),
                    azure_speech_key=settings.get("azureSpeechKey"),
                    azure_speech_region=settings.get("azureSpeechRegion"),
                    openai_client=app_logic.openai_client,
                )
                async for chunk, visemes, blendshapes in stream:
                    b64 = base64.b64encode(chunk).decode('utf-8')
                    results.append((b64, visemes, blendshapes))
                return results

            async def _tts_sender():
                while True:
                    item = await tts_queue.get()
                    if item is None:
                        break
                    try:
                        chunks_list = await item
                        for b64, visemes, blendshapes in chunks_list:
                            await websocket.send_json({
                                "type": "audio_chunk",
                                "audio": b64,
                                "visemes": visemes,
                                "blendshapeGroups": blendshapes
                            })
                    except asyncio.CancelledError:
                        raise
                    except Exception as e:
                        logger.error(f"TTS sender chunk error: {e}")

            tts_sender_task = asyncio.create_task(_tts_sender())

            def _enqueue_tts(text_to_speak: str):
                t = asyncio.create_task(_synthesize_tts_chunk(text_to_speak))
                pending_tts_tasks.append(t)
                tts_queue.put_nowait(t)

            try:
                async for token in generator:
                    if not first_token_sent:
                        first_token_duration = (time.perf_counter() - start_llm) * 1000
                        logger.info(f"LLM First token in {first_token_duration:.2f}ms")
                        await websocket.send_json({"type": "status", "status": "speaking", "isProactive": is_proactive})
                        first_token_sent = True
                    
                    token_str = str(token)
                    full_text += token_str
                    token_buffer += token_str
                    sentence_buffer += token_str

                    # Display logic (text_replace)
                    display = re.sub(EMO_PATTERN, "", token_buffer, flags=re.IGNORECASE)
                    display = re.sub(r"\*\w*$", "", display) # Hide partial tag
                    await websocket.send_json({"type": "text_replace", "text": display, "isProactive": is_proactive})

                    # Sentence TTS logic: only split when punctuation is encountered and not in the middle of a link/bracket
                    has_unclosed_link = (
                        sentence_buffer.count('[') > sentence_buffer.count(']') or
                        sentence_buffer.count('(') > sentence_buffer.count(')') or
                        sentence_buffer.count('\u3010') > sentence_buffer.count('\u3011') or  # 【 】 OpenAI citations
                        bool(re.search(r'https?://\S*$|www\.\S*$', sentence_buffer))  # mid-URL
                    )
                    # Sentence TTS logic:
                    # - When Edge-TTS is active and healthy: buffer up to 500 chars to avoid Microsoft
                    #   rate-limiting rapid consecutive WebSocket handshakes.
                    # - When using paid engines (Azure / ElevenLabs) OR when Edge-TTS is in fallback
                    #   cooldown (OpenAI tts-1 / gTTS): split per sentence (8 / 55 chars) for instant voice!
                    use_single_edge_batch = (tts_mode == "edge-tts" and tts_engine.is_edge_available)
                    should_try_split = (
                        not has_unclosed_link
                        and any(p in token_str for p in ".!?\n")
                        and (not use_single_edge_batch or len(sentence_buffer) >= 500)
                    )
                    if should_try_split:
                        # Mask URLs/citations/numbers before splitting to avoid cutting inside them
                        _masked = sentence_buffer
                        _ph = {}
                        _idx = 0
                        split_mask_patterns = (
                            r'\u3010[^\u3011]*\u3011',
                            r'!?\[[^\]]*\]\([^)]*\)',
                            r'https?://\S+',
                            r'www\.\S+',
                            r'\b\d+\.\d+\b',          # Decimal numbers like 2.0, 3.14
                            r'(?:^|\s)\d+\.(?=\s|$)',  # List numbers like 1. , 2. 
                        )
                        for _pat in split_mask_patterns:
                            for _m in list(re.finditer(_pat, _masked)):
                                _k = f'\x00S{_idx}\x00'
                                _ph[_k] = _m.group(0)
                                _masked = _masked.replace(_m.group(0), _k, 1)
                                _idx += 1
                        parts = re.split(r'([.!?\n]+)', _masked)
                        # We need at least [content, punctuation, remainder]
                        if len(parts) > 2:
                            to_speak_candidate = (parts[0] + parts[1]).strip()
                            # Smart chunking threshold:
                            # Edge-TTS: Microsoft rate-limits rapid consecutive WebSocket handshakes
                            # from the same IP (close code 1006). Accumulate up to 500 chars so normal
                            # responses go in ONE reliable Edge-TTS call instead of colliding.
                            # Paid engines (Azure / ElevenLabs): keep fast 8 / 55 char chunking.
                            if use_single_edge_batch:
                                min_len = 500
                            else:
                                min_len = 8 if chunks_spoken_count == 0 else 55
                            if len(to_speak_candidate) >= min_len or not parts[2].strip():
                                to_speak_raw = (parts[0] + parts[1])
                                remainder_raw = "".join(parts[2:])
                                for _k, _v in _ph.items():
                                    to_speak_raw = to_speak_raw.replace(_k, _v)
                                    remainder_raw = remainder_raw.replace(_k, _v)
                                to_speak = to_speak_raw.strip()
                                sentence_buffer = remainder_raw
                                
                                tts_text = ""
                                if to_speak:
                                    tts_text = strip_markdown_links_for_tts(to_speak)
                                    if tts_text:
                                        chunks_spoken_count += 1
                                if tts_text:
                                    _enqueue_tts(tts_text)

                # Final flush of sentence buffer
                final_tts_text = strip_markdown_links_for_tts(sentence_buffer.strip())
                if final_tts_text:
                    _enqueue_tts(final_tts_text)

                # Signal end of TTS stream and wait for all audio chunks to finish sending in order
                tts_queue.put_nowait(None)
                await tts_sender_task
            except asyncio.CancelledError:
                tts_sender_task.cancel()
                for t in pending_tts_tasks:
                    if not t.done():
                        t.cancel()
                raise

            llm_total_duration = (time.perf_counter() - start_llm) * 1000
            logger.info(f"LLM Response complete ({llm_total_duration:.2f}ms)")
            
            # Emotion detection
            emotion = "Neutral"
            for e in EMOTIONS:
                if f"*{e}*" in full_text:
                    emotion = e
                    break
            await websocket.send_json({"type": "emotion", "name": emotion, "isProactive": is_proactive})
            
            await websocket.send_json({"type": "status", "status": "idle", "isProactive": is_proactive})
        except asyncio.CancelledError:
            logger.info("Generation task cancelled.")
            await websocket.send_json({"type": "status", "status": "idle"})
        except Exception as e:
            logger.error(f"Error in run_query: {e}")
            await websocket.send_json({"type": "status", "status": "idle"})

    try:
        while True:
            data_str = await websocket.receive_text()
            data = json.loads(data_str)
            msg_type = data.get("type")
            
            if msg_type == "interrupt":
                if current_task is not None and not current_task.done(): # type: ignore
                    current_task.cancel() # type: ignore
                    logger.info("Interrupt received: cancelling current task.")
                continue

            elif msg_type == "clear_history":
                app_logic.chat_history = []
                logger.info("[Server] Chat history cleared by client request.")
                await websocket.send_json({"type": "history_cleared"})
                continue

            if msg_type == "query":
                # If a new query comes while one is running, cancel the old one
                if current_task is not None and not current_task.done(): # type: ignore
                    current_task.cancel() # type: ignore
                
                current_task = asyncio.create_task(run_query(data)) # type: ignore
                
    except WebSocketDisconnect:
        logger.info("WebSocket disconnected")
        if current_task is not None and not current_task.done(): # type: ignore
            current_task.cancel() # type: ignore

if __name__ == "__main__":
    is_dev = os.getenv("ENV") == "development"
    enable_ssl = os.getenv("ENABLE_SSL", "false").lower() in ("true", "1")
    
    if enable_ssl and os.path.exists(SSL_KEY_PATH) and os.path.exists(SSL_CERT_PATH):
        # HTTPS mode
        logger.info(f"Starting server in {'dev' if is_dev else 'production'} mode with SSL (reload={is_dev})")
        uvicorn.run("server:app", host="0.0.0.0", port=8080,
                    ssl_keyfile=SSL_KEY_PATH, 
                    ssl_certfile=SSL_CERT_PATH,
                    reload=is_dev)
    else:
        # HTTP fallback — works without SSL
        logger.info(f"Starting server in {'dev' if is_dev else 'production'} mode WITHOUT SSL (reload={is_dev})")
        uvicorn.run("server:app", host="0.0.0.0", port=8080, reload=is_dev)
