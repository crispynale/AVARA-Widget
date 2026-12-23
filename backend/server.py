import asyncio
import json
import logging
import importlib.metadata
import sys
import time
from dataclasses import dataclass, field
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
from tts_engine import TTSEngine, prepare_edge_tts_text # type: ignore
import re



@dataclass
class EdgeResult:
    seq: Optional[int]
    audio_parts: list = field(default_factory=list)
    error: Optional[BaseException] = None
    attempts: int = 0
    queued_at: float = 0.0
    completed_at: float = 0.0
    stage: str = "primary"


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
    if not re.search(r'[a-zA-Zа-яА-ЯёЁәіңғүұқөһӘІҢҒҮҰҚӨҺ0-9]', text):
        return ""
    return text


TTS_MAX_CHARS = 160
TTS_MIN_FRAGMENT_CHARS = 18
EDGE_TTS_TROUBLESHOOTING_URL = "https://github.com/rany2/edge-tts/blob/master/TROUBLESHOOTING.md"


def _tts_brackets_balanced(text: str) -> bool:
    return text.count("[") <= text.count("]") and text.count("(") <= text.count(")")


def _is_numeric_punctuation(text: str, index: int) -> bool:
    return (
        0 < index < len(text) - 1
        and text[index] in ",.:"
        and text[index - 1].isdigit()
        and text[index + 1].isdigit()
    )


def _is_abbreviation_period(text: str, index: int) -> bool:
    if index < 0 or index >= len(text) or text[index] != ".":
        return False
    before = text[:index + 1].lower()
    return re.search(
        r"(?:\bт\.е|\bт\.д|\bт\.п|\bт\.к|\bг|\bул|\bим|\bстр|\bрис|\bмлн|\bтыс|\bруб|\bкоп|\bдр|\bсм|\bмин|\bсек)\.$",
        before,
    ) is not None


def _safe_tts_boundary(text: str, position: int, punctuation: Optional[str] = None) -> bool:
    if punctuation in (",", ".", ":") and _is_numeric_punctuation(text, position - 1):
        return False
    if punctuation == "." and _is_abbreviation_period(text, position - 1):
        return False
    # Avoid leaving a bare number at the end of a chunk where its unit/context follows.
    left = text[:position].rstrip()
    if re.search(r"\b\d+(?:[,.]\d+)?$", left):
        return False
    return _tts_brackets_balanced(text[:position])


def _tts_natural_cut(text: str, max_chars: int = TTS_MAX_CHARS) -> int:
    window = text[:max_chars + 1]
    punctuation = [
        match.end() for match in re.finditer(r"[,;:\n]", window)
        if match.end() >= min(60, max_chars)
        and _safe_tts_boundary(text, match.end(), match.group(0)[-1])
    ]
    if punctuation:
        return punctuation[-1]
    spaces = [
        match.end() for match in re.finditer(r"\s+", window)
        if match.end() >= min(60, max_chars)
        and _safe_tts_boundary(text, match.end())
    ]
    if spaces:
        return spaces[-1]
    # If the preferred boundary is unavailable, choose any safe whitespace
    # before the size limit instead of cutting through a word.
    fallback_spaces = [
        match.end() for match in re.finditer(r"\s+", window)
        if _safe_tts_boundary(text, match.end())
    ]
    if fallback_spaces:
        return fallback_spaces[-1]
    hard_cut = min(max_chars, len(text))
    return hard_cut if _safe_tts_boundary(text, hard_cut) else 0


def take_tts_chunks(buffer: str, *, final: bool = False, max_chars: int = TTS_MAX_CHARS, first_chunk_min_chars: int = 0):
    """Emit completed sentences early and split long text at safe readable boundaries."""
    chunks = []
    remaining = buffer
    while remaining.strip():
        boundary_end = None
        for match in re.finditer(r"[.!?]+(?=\s|$)|\n+", remaining):
            candidate_source = remaining[:match.end()]
            last_punctuation = match.end() - 1
            if _is_numeric_punctuation(remaining, last_punctuation):
                continue
            if match.group(0).endswith(".") and _is_abbreviation_period(remaining, last_punctuation):
                continue
            if not _tts_brackets_balanced(candidate_source):
                continue
            candidate = candidate_source.strip()
            if re.fullmatch(r"\d+\.", candidate) or re.search(r"\bт\.е\.$", candidate, re.IGNORECASE):
                continue
            # Allow a short complete first sentence (e.g. "Да, конечно.") to start TTS immediately
            # instead of waiting for sentence 2; keep TTS_MIN_FRAGMENT_CHARS for subsequent chunks.
            minimum = 10 if (not chunks and first_chunk_min_chars) else TTS_MIN_FRAGMENT_CHARS
            if len(candidate) >= minimum:
                boundary_end = match.end()
                break

        if not chunks and first_chunk_min_chars and not final:
            early_comma_end = None
            for match in re.finditer(r",\s*", remaining):
                if match.end() >= first_chunk_min_chars and _safe_tts_boundary(remaining, match.end(), ","):
                    early_comma_end = match.end()
                    break
            if early_comma_end is not None and (boundary_end is None or early_comma_end < boundary_end):
                boundary_end = early_comma_end

        if boundary_end is not None:
            if boundary_end > max_chars:
                cut = _tts_natural_cut(remaining, max_chars)
                if cut:
                    chunks.append(remaining[:cut].strip())
                    remaining = remaining[cut:].lstrip()
                    continue
            else:
                chunks.append(remaining[:boundary_end].strip())
                remaining = remaining[boundary_end:].lstrip()
                continue

        if len(remaining) <= max_chars and not final:
            break
        if len(remaining) > max_chars:
            cut = _tts_natural_cut(remaining, max_chars)
            if not cut:
                if final:
                    chunks.append(remaining.strip())
                    remaining = ""
                    continue
                break
            chunks.append(remaining[:cut].strip())
            remaining = remaining[cut:].lstrip()
            continue
        if final and remaining.strip():
            chunks.append(remaining.strip())
            remaining = ""
    return chunks, remaining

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
logger.info(
    "[TTS_TRACE] event=backend_runtime python=%r server_file=%r "
    "edge_tts_version=%s sys_prefix=%r",
    sys.executable, os.path.abspath(__file__),
    importlib.metadata.version("edge-tts"), sys.prefix,
)


def _read_nonnegative_env_int(name: str, default: int, *, minimum: int = 0) -> int:
    try:
        return max(minimum, int(os.getenv(name, str(default))))
    except (TypeError, ValueError):
        logger.warning("Invalid %s value; using %d", name, default)
        return default


EDGE_TTS_WORKERS = _read_nonnegative_env_int("EDGE_TTS_WORKERS", 1, minimum=1)
EDGE_TTS_CONNECTION_LIMIT = asyncio.Semaphore(EDGE_TTS_WORKERS)
EDGE_TTS_STAGGER_MS = _read_nonnegative_env_int("EDGE_TTS_STAGGER_MS", 0)
EDGE_TTS_DEFAULT_VOICE = os.getenv("EDGE_TTS_DEFAULT_VOICE", "en-US-AvaMultilingualNeural").strip() or "en-US-AvaMultilingualNeural"
EDGE_TTS_FALLBACK_VOICE = os.getenv("EDGE_TTS_FALLBACK_VOICE", "primary").strip()
EDGE_TTS_HEDGE_DELAY_S = float(os.getenv("EDGE_TTS_HEDGE_DELAY_S", "0.0"))
EDGE_TTS_FAST_FIRST_AUDIO_S = float(os.getenv("EDGE_TTS_FAST_FIRST_AUDIO_S", "4.5"))
THESIS_DEFENSE_TTS_TIMEOUT_S = float(os.getenv("THESIS_DEFENSE_TTS_TIMEOUT_S", "5.0"))
THESIS_DEFENSE_TTS_NOTICE = "озвучка недоступна"
_EDGE_ACTIVE_SYNTHESES = 0


def build_edge_recovery_plan(text_to_speak: str, selected_voice: str, defense_mode: bool) -> list:
    """Build ordered Edge-TTS recovery stages strictly keeping one voice for the response."""
    plan = [("primary", text_to_speak, selected_voice, 0.0)]
    if defense_mode:
        plan.append(("fallback_voice", text_to_speak, selected_voice, 0.6))
    else:
        plan.append(("fallback_voice", text_to_speak, selected_voice, 0.8))
        plan.append(("fallback_voice", text_to_speak, selected_voice, 1.6))
    split_parts = _split_edge_recovery_text(text_to_speak)
    if split_parts:
        plan.append(("split", split_parts, selected_voice, 0.4))
    return plan


async def synthesize_edge_hedged(
    synth_factory,
    *,
    first_audio_timeout_s: float,
    total_timeout_s: float,
    hedge_delay_s: float = 0.0,
    request_id: str = "-",
    seq: Optional[int] = None,
):
    """Run Edge-TTS synthesis with optional hedged failover when a node stalls before first audio."""
    started = time.perf_counter()

    async def _cancel_tasks(*tasks):
        pending = [t for t in tasks if t is not None and not t.done()]
        for t in pending:
            t.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)

    primary_event = asyncio.Event()
    primary_task = asyncio.create_task(synth_factory(primary_event))
    primary_wait = asyncio.create_task(primary_event.wait())
    hedge_task = None
    hedge_wait = None

    try:
        use_hedge = 0.0 < hedge_delay_s < first_audio_timeout_s
        initial_wait = hedge_delay_s if use_hedge else first_audio_timeout_s

        done, _ = await asyncio.wait(
            {primary_task, primary_wait},
            timeout=initial_wait,
            return_when=asyncio.FIRST_COMPLETED,
        )

        if primary_task in done:
            await _cancel_tasks(primary_wait)
            result = await primary_task
            if not result:
                raise RuntimeError("Edge-TTS returned no audio")
            return result
        if primary_wait in done:
            elapsed = time.perf_counter() - started
            result = await asyncio.wait_for(primary_task, timeout=max(0.01, total_timeout_s - elapsed))
            if not result:
                raise RuntimeError("Edge-TTS returned no audio")
            return result

        if not use_hedge:
            raise asyncio.TimeoutError(
                f"No first audio byte within {first_audio_timeout_s:.1f} seconds"
            )

        logger.info(
            "[TTS_TRACE] request=%s seq=%s event=edge_hedge_start delay_ms=%.1f",
            request_id, seq if seq is not None else "-", (time.perf_counter() - started) * 1000,
        )
        hedge_event = asyncio.Event()
        hedge_task = asyncio.create_task(synth_factory(hedge_event))
        hedge_wait = asyncio.create_task(hedge_event.wait())

        elapsed_so_far = time.perf_counter() - started
        race_timeout = max(first_audio_timeout_s - elapsed_so_far, min(first_audio_timeout_s, 4.0))
        race_deadline = time.perf_counter() + race_timeout

        candidates = {
            "primary": (primary_task, primary_wait),
            "hedge": (hedge_task, hedge_wait),
        }
        active = {"primary", "hedge"}
        last_error: Optional[BaseException] = None

        while active:
            remaining = race_deadline - time.perf_counter()
            if remaining <= 0:
                break
            watch = set()
            for name in active:
                t, w = candidates[name]
                watch.add(t)
                watch.add(w)
            done, _ = await asyncio.wait(
                watch, timeout=remaining, return_when=asyncio.FIRST_COMPLETED,
            )
            if not done:
                break

            for name in list(active):
                t, w = candidates[name]
                if t in done:
                    await _cancel_tasks(w)
                    try:
                        result = await t
                        if not result:
                            raise RuntimeError("Edge-TTS returned no audio")
                    except asyncio.CancelledError:
                        raise
                    except BaseException as err:
                        last_error = err
                        active.discard(name)
                        continue
                    for other_name in list(active):
                        if other_name != name:
                            ot, ow = candidates[other_name]
                            await _cancel_tasks(ot, ow)
                    logger.info(
                        "[TTS_TRACE] request=%s seq=%s event=edge_hedge_won winner=%s elapsed_ms=%.1f",
                        request_id, seq if seq is not None else "-", name,
                        (time.perf_counter() - started) * 1000,
                    )
                    return result

                if w in done:
                    for other_name in list(active):
                        if other_name != name:
                            ot, ow = candidates[other_name]
                            await _cancel_tasks(ot, ow)
                    logger.info(
                        "[TTS_TRACE] request=%s seq=%s event=edge_hedge_won winner=%s elapsed_ms=%.1f",
                        request_id, seq if seq is not None else "-", name,
                        (time.perf_counter() - started) * 1000,
                    )
                    elapsed = time.perf_counter() - started
                    result = await asyncio.wait_for(t, timeout=max(0.01, total_timeout_s - elapsed))
                    if not result:
                        raise RuntimeError("Edge-TTS returned no audio")
                    return result

        if last_error is not None and not active:
            raise last_error
        raise asyncio.TimeoutError(
            f"No first audio byte within {time.perf_counter() - started:.1f} seconds"
        )
    finally:
        await _cancel_tasks(primary_task, primary_wait, hedge_task, hedge_wait)


def is_thesis_defense_mode(rag_provider: str, settings: dict) -> bool:
    """Defense mode is enabled by default for the thesis RAG provider."""
    if str(rag_provider or "").strip().lower() != "thesis":
        return False
    return bool(settings.get("thesisDefenseMode", True))


def get_edge_first_audio_timeout_s(rag_provider: str, settings: dict) -> float:
    """Cap first-audio TTS wait at 5.0s in thesis defense mode so text never stalls on Edge-TTS."""
    if is_thesis_defense_mode(rag_provider, settings):
        return THESIS_DEFENSE_TTS_TIMEOUT_S
    return 10.0

def _split_edge_recovery_text(text: str) -> Optional[tuple[str, str]]:
    """Split near the midpoint, preferring a comma boundary, then a word boundary."""
    clean = text.strip()
    if len(clean) < 2:
        return None
    midpoint = len(clean) // 2
    commas = [
        m.end() for m in re.finditer(r",\s*", clean)
        if not _is_numeric_punctuation(clean, m.start())
        and _safe_tts_boundary(clean, m.end(), ",")
    ]
    boundary = min(commas, key=lambda pos: abs(pos - midpoint)) if commas else None
    if boundary is None or boundary <= 0 or boundary >= len(clean):
        spaces = [
            m.end() for m in re.finditer(r"\s+", clean)
            if _safe_tts_boundary(clean, m.end())
        ]
        if not spaces:
            return None
        boundary = min(spaces, key=lambda pos: abs(pos - midpoint))
    left, right = clean[:boundary].strip(), clean[boundary:].strip()
    return (left, right) if left and right else None


app = FastAPI(title="AI Avatar Web Backend")

_event_loop_lag_task: Optional[asyncio.Task] = None


async def _monitor_event_loop_lag(interval_s: float = 0.1, warn_after_ms: float = 200.0) -> None:
    loop = asyncio.get_running_loop()
    expected_wakeup = loop.time() + interval_s
    while True:
        await asyncio.sleep(max(0.0, expected_wakeup - loop.time()))
        actual_wakeup = loop.time()
        lag_ms = max(0.0, (actual_wakeup - expected_wakeup) * 1000)
        if lag_ms > warn_after_ms:
            logger.warning(
                "[TTS_TRACE] event=event_loop_lag lag_ms=%.1f threshold_ms=%.0f",
                lag_ms, warn_after_ms,
            )
        expected_wakeup = actual_wakeup + interval_s

# Restrict CORS to local widget/backend origins and local Chrome Extension
_CORS_ORIGINS = [
    o.strip()
    for o in os.getenv(
        "AVARA_CORS_ORIGINS",
        "http://127.0.0.1:5173,http://localhost:5173,http://127.0.0.1:8080,http://localhost:8080",
    ).split(",")
    if o.strip()
]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_CORS_ORIGINS,
    allow_origin_regex=r"^chrome-extension://[a-z]{32}$",
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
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
    global _event_loop_lag_task
    if _event_loop_lag_task is None or _event_loop_lag_task.done():
        _event_loop_lag_task = asyncio.create_task(
            _monitor_event_loop_lag(), name="event-loop-lag-monitor",
        )
    warm_started = time.perf_counter()

    async def _warm_edge_tts(voice_name: str):
        audio_bytes = 0
        async for audio, _, _ in tts_engine.generate_audio_stream(
            "Проверка голоса.", engine="edge-tts", voice=voice_name,
            trace_id="startup", sentence_index=0,
        ):
            audio_bytes += len(audio)
        return audio_bytes

    warm_voice = EDGE_TTS_DEFAULT_VOICE
    try:
        warm_audio_bytes = await asyncio.wait_for(_warm_edge_tts(warm_voice), timeout=10)
        logger.info(
            "[TTS_TRACE] event=edge_warmup_complete voice=%s audio_bytes=%d elapsed_ms=%.1f",
            warm_voice, warm_audio_bytes, (time.perf_counter() - warm_started) * 1000,
        )
    except Exception as error:
        logger.warning(
            "[TTS_TRACE] event=edge_warmup_failed voice=%s elapsed_ms=%.1f error=%s: %s",
            warm_voice, (time.perf_counter() - warm_started) * 1000, type(error).__name__, error,
        )

    # Keep the existing Whisper STT, Piper TTS, and intent-router warmup in the background.
    def _warmup():
        try:
            logger.info("[Prewarm] Warming up local Piper TTS voices (RU/EN/KZ)...")
            tts_engine.prewarm_piper_voices_sync()
        except Exception as e:
            logger.warning(f"[Prewarm] Piper TTS warmup skipped: {e}")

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


@app.on_event("shutdown")
async def stop_event_loop_lag_monitor():
    global _event_loop_lag_task
    if _event_loop_lag_task is not None:
        _event_loop_lag_task.cancel()
        try:
            await _event_loop_lag_task
        except asyncio.CancelledError:
            pass
        _event_loop_lag_task = None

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

_SECRET_SETTING_KEYS = (
    "openaiKey",
    "elevenlabsKey",
    "azureSpeechKey",
    "azureSearchKey",
    "azureOpenaiKey",
)

@app.get("/api/settings")
async def get_settings():
    """Returns saved settings from config.json WITHOUT exposing raw API keys."""
    settings = {}
    if os.path.exists(CONFIG_FILE):
        try:
            with open(CONFIG_FILE, "r", encoding="utf-8") as f:
                settings = json.load(f)
        except Exception as e:
            logger.error(f"Error reading config: {e}")

    # Report presence flags only — NEVER return raw secrets over HTTP
    sanitized = dict(settings)
    env_map = {
        "openaiKey": "OPENAI_API_KEY",
        "elevenlabsKey": "ELEVENLABS_API_KEY",
        "azureSpeechKey": "AZURE_SPEECH_KEY",
        "azureSearchKey": "AZURE_SEARCH_KEY",
        "azureOpenaiKey": "AZURE_OPENAI_KEY",
    }
    for k, env_name in env_map.items():
        has_val = bool(settings.get(k) or os.getenv(env_name, ""))
        sanitized[f"has_{k}"] = has_val
        sanitized[k] = ""

    if not sanitized.get("azureSpeechRegion"):
        sanitized["azureSpeechRegion"] = os.getenv("AZURE_SPEECH_REGION", "")
    if not sanitized.get("azureSearchEndpoint"):
        sanitized["azureSearchEndpoint"] = os.getenv("AZURE_SEARCH_ENDPOINT", "")
    if not sanitized.get("azureSearchIndex"):
        sanitized["azureSearchIndex"] = os.getenv("AZURE_SEARCH_INDEX", "")
    if not sanitized.get("azureOpenaiEndpoint"):
        sanitized["azureOpenaiEndpoint"] = os.getenv("AZURE_OPENAI_ENDPOINT", "")

    return sanitized

@app.post("/api/settings")
async def save_settings(settings: dict):
    """Saves settings to config.json, preserving existing secrets if omitted/empty."""
    try:
        existing = {}
        if os.path.exists(CONFIG_FILE):
            with open(CONFIG_FILE, "r", encoding="utf-8") as f:
                existing = json.load(f)
        merged = dict(settings)
        for k in _SECRET_SETTING_KEYS:
            if not merged.get(k) and existing.get(k):
                merged[k] = existing[k]
        with open(CONFIG_FILE, "w", encoding="utf-8") as f:
            json.dump(merged, f, ensure_ascii=False, indent=2)
            
        # Update AppLogic instances dynamically
        app_logic.set_openai_key(merged.get("openaiKey") or os.getenv("OPENAI_API_KEY", ""))
        app_logic.set_azure_openai_credentials(
            merged.get("azureOpenaiEndpoint", ""),
            merged.get("azureOpenaiKey") or os.getenv("AZURE_OPENAI_KEY", "")
        )
            
        return {"status": "success", "message": "Settings saved to server."}
    except Exception as e:
        logger.error(f"Error saving config: {e}")
        return {"status": "error", "message": str(e)}

@app.get("/api/thesis-rag/health")
async def thesis_rag_health():
    """Proxy health check for the external rag_lab Thesis RAG service."""
    from thesis_rag_client import check_thesis_rag_health
    try:
        return await check_thesis_rag_health()
    except Exception as e:
        return {"status": "unreachable", "detail": str(e)}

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
    session_audio_skips = 0
    session_tts_recovery_counts = {"primary_attempts": 0, "fallback_attempts": 0, "split_attempts": 0, "primary_success": 0, "fallback_success": 0, "split_success": 0, "audio_skip": 0}
    
    # Hint current_task as an Optional asyncio Task
    current_task: Optional[asyncio.Task[Any]] = None
    
    async def run_query(q_data):
        try:
            start_time = time.perf_counter()
            request_id = q_data.get("request_id") or f"server-{time.time_ns()}"
            edge_error_detail_logged = False
            edge_error_active_counts = []
            logger.info(
                "[TTS_TRACE] request=%s event=query_start session_audio_skips=%d",
                request_id, session_audio_skips,
            )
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
                enable_web_search=bool(settings.get("enableWebSearch", False)),
                thesis_rag_url=settings.get("thesisRagUrl") or None,
                thesis_rag_mode=settings.get("thesisRagMode", "hybrid"),
                thesis_user_role=settings.get("thesisUserRole", "public"),
                thesis_voice_mode=bool(settings.get("thesisVoiceMode", True)),
                thesis_ollama_model=settings.get("thesisOllamaModel") or "gemma4:e2b",
            )
            rag_duration = (time.perf_counter() - start_rag) * 1000
            logger.info(f"RAG took {rag_duration:.2f}ms")

            # Stream processing
            token_buffer = ""
            full_text = ""
            sentence_buffer = ""
            
            tts_mode = settings.get("ttsMode", "edge-tts")
            if tts_mode == "azure":
                tts_mode = "edge-tts"
            if tts_mode == "piper":
                selected_voice = settings.get("piperVoice") or None
            else:
                selected_voice = settings.get("edgeVoice") or EDGE_TTS_DEFAULT_VOICE
            
            EMOTIONS = ["Happy", "Sad", "Surprised", "Angry", "Scared", "Blush", "Laugh", "Disgusted", "Thinking"]
            EMO_PATTERN = rf"\*({'|'.join(EMOTIONS)})\*"
            
            await websocket.send_json({"type": "status", "status": "thinking"})
            if tts_mode == "edge-tts":
                # Pre-open Edge TTS WebSocket in parallel while LLM is thinking (~750ms saved!)
                asyncio.create_task(tts_engine.prewarm_edge_ws())
            start_llm = time.perf_counter()
            first_token_sent = False

            chunks_spoken_count = 0

            # Edge-TTS pipeline: configurable concurrent workers, one ordered WebSocket sender.
            defense_mode = is_thesis_defense_mode(rag_provider, settings)
            first_audio_timeout_s = get_edge_first_audio_timeout_s(rag_provider, settings)
            edge_mode = (tts_mode == "edge-tts")
            edge_jobs: asyncio.Queue = asyncio.Queue()
            edge_results: asyncio.Queue = asyncio.Queue()
            edge_worker_count = EDGE_TTS_WORKERS
            edge_worker_tasks: list[asyncio.Task] = []
            edge_sender_task: Optional[asyncio.Task] = None
            tts_queue: asyncio.Queue = asyncio.Queue()
            pending_tts_tasks: list[asyncio.Task] = []
            edge_seq = 0

            async def _synthesize_tts_chunk(text_to_speak: str, seq: Optional[int] = None, voice_override: Optional[str] = None, first_audio_event: Optional[asyncio.Event] = None):
                results = []
                stream = tts_engine.generate_audio_stream(
                    text_to_speak, engine=tts_mode, voice=(voice_override or selected_voice),
                    elevenlabs_key=settings.get("elevenlabsKey"),
                    elevenlabs_voice_id=settings.get("elevenlabsVoiceId"),
                    azure_speech_key=settings.get("azureSpeechKey"),
                    azure_speech_region=settings.get("azureSpeechRegion"),
                    trace_id=request_id if (edge_mode or tts_mode == "piper") else None,
                    sentence_index=seq if (edge_mode or tts_mode == "piper") else None,
                    first_audio_event=first_audio_event if edge_mode else None,
                )
                async for chunk, visemes, blendshapes in stream:
                    b64 = base64.b64encode(chunk).decode("utf-8")
                    results.append((b64, visemes, blendshapes))
                return results

            async def _synthesize_with_deadlines(text_to_speak: str, seq: int, voice: str, *, allow_hedge: bool = True, first_audio_limit_s: Optional[float] = None):
                async with EDGE_TTS_CONNECTION_LIMIT:
                    return await _synthesize_with_deadlines_limited(
                        text_to_speak, seq, voice,
                        allow_hedge=allow_hedge,
                        first_audio_limit_s=first_audio_limit_s,
                    )

            async def _synthesize_with_deadlines_limited(text_to_speak: str, seq: int, voice: str, *, allow_hedge: bool = True, first_audio_limit_s: Optional[float] = None):
                global _EDGE_ACTIVE_SYNTHESES
                _EDGE_ACTIVE_SYNTHESES += 1
                total_timeout = max(25.0, 0.25 * len(text_to_speak))
                effective_first_audio_timeout = first_audio_limit_s if first_audio_limit_s is not None else first_audio_timeout_s
                try:
                    return await synthesize_edge_hedged(
                        lambda ev: _synthesize_tts_chunk(text_to_speak, seq, voice, ev),
                        first_audio_timeout_s=effective_first_audio_timeout,
                        total_timeout_s=total_timeout,
                        hedge_delay_s=EDGE_TTS_HEDGE_DELAY_S if allow_hedge else 0.0,
                        request_id=request_id,
                        seq=seq,
                    )
                except BaseException as error:
                    try:
                        setattr(error, "edge_active_connections", _EDGE_ACTIVE_SYNTHESES)
                    except Exception:
                        pass
                    raise
                finally:
                    _EDGE_ACTIVE_SYNTHESES = max(0, _EDGE_ACTIVE_SYNTHESES - 1)

            async def edge_worker(worker_id: int):
                nonlocal edge_error_detail_logged
                stagger_seconds = worker_id * EDGE_TTS_STAGGER_MS / 1000
                if stagger_seconds:
                    logger.info(
                        "[TTS_TRACE] request=%s event=edge_worker_stagger "
                        "worker=%d delay_ms=%d",
                        request_id, worker_id, int(stagger_seconds * 1000),
                    )
                    await asyncio.sleep(stagger_seconds)
                while True:
                    job = await edge_jobs.get()
                    try:
                        if job is None:
                            await edge_results.put(EdgeResult(seq=None))
                            return
                        seq, text_to_speak, queued_at = job
                        logger.info(
                            "[TTS_TRACE] request=%s seq=%d event=edge_worker_start "
                            "worker=%d queue_wait_ms=%.1f chars=%d text=%r",
                            request_id, seq, worker_id, (time.perf_counter() - queued_at) * 1000,
                            len(text_to_speak), text_to_speak,
                        )
                        attempts = 0
                        last_error = None
                        chunks_list = []
                        stage = "primary"
                        parts_for_send = []
                        voice = selected_voice
                        recovery_plan = build_edge_recovery_plan(
                            text_to_speak, selected_voice, defense_mode,
                        )

                        for stage_name, payload, stage_voice, retry_delay in recovery_plan:
                            stage = stage_name
                            if retry_delay:
                                await asyncio.sleep(retry_delay)
                            if stage_name == "split":
                                session_tts_recovery_counts["split_attempts"] += 1
                                produced = []
                                try:
                                    for part_index, part_text in enumerate(payload):
                                        part_audio = None
                                        part_err = None
                                        for part_try in range(2):
                                            if part_try > 0:
                                                await asyncio.sleep(0.25)
                                            attempts += 1
                                            try:
                                                part_audio = await _synthesize_with_deadlines(
                                                    part_text, seq, stage_voice, allow_hedge=(part_try == 0),
                                                )
                                                if not part_audio:
                                                    raise RuntimeError("Edge-TTS returned no audio for split part")
                                                part_err = None
                                                break
                                            except asyncio.CancelledError:
                                                raise
                                            except Exception as err:
                                                part_err = err
                                        if part_err is not None or not part_audio:
                                            raise part_err or RuntimeError("Edge-TTS returned no audio for split part")
                                        produced.extend((a, v, b, part_index, 2) for a, v, b in part_audio)
                                    parts_for_send = produced
                                    last_error = None
                                except asyncio.CancelledError:
                                    raise
                                except Exception as error:
                                    last_error = error
                                    active_at_error = getattr(error, "edge_active_connections", _EDGE_ACTIVE_SYNTHESES)
                                    edge_error_active_counts.append({"seq": seq, "stage": "split", "active": active_at_error})
                                    logger.warning(
                                        "[TTS_TRACE] request=%s seq=%d event=edge_recovery_failed "
                                        "stage=split error_type=%s active_edge_connections=%d",
                                        request_id, seq, type(error).__name__,
                                        getattr(error, "edge_active_connections", _EDGE_ACTIVE_SYNTHESES),
                                    )
                                    continue
                            else:
                                attempts += 1
                                session_tts_recovery_counts["primary_attempts" if stage_name == "primary" else "fallback_attempts"] += 1
                                attempt_started = time.perf_counter()
                                voice = stage_voice
                                # On primary attempt, bail out quickly (2.8s) if Microsoft routes us to a
                                # stalled 6-8s node so we reconnect to a fast (~1.2s) node without waiting.
                                stage_first_audio_s = (
                                    min(first_audio_timeout_s, EDGE_TTS_FAST_FIRST_AUDIO_S)
                                    if stage_name == "primary" and EDGE_TTS_FAST_FIRST_AUDIO_S > 0
                                    else first_audio_timeout_s
                                )
                                logger.info(
                                    "[TTS_TRACE] request=%s seq=%d event=edge_synthesis_start "
                                    "stage=%s attempt=%d first_audio_timeout_s=%.1f total_timeout_s=%.1f voice=%s",
                                    request_id, seq, stage_name, attempts, stage_first_audio_s,
                                    max(25.0, 0.25 * len(text_to_speak)), voice,
                                )
                                try:
                                    chunks_list = await _synthesize_with_deadlines(
                                        text_to_speak, seq, voice, first_audio_limit_s=stage_first_audio_s,
                                    )
                                    if not chunks_list:
                                        raise RuntimeError("Edge-TTS returned no audio")
                                    parts_for_send = [(a, v, b, 0, 1) for a, v, b in chunks_list]
                                    last_error = None
                                except asyncio.CancelledError:
                                    raise
                                except Exception as error:
                                    last_error = error
                                    active_at_error = getattr(error, "edge_active_connections", _EDGE_ACTIVE_SYNTHESES)
                                    edge_error_active_counts.append({"seq": seq, "stage": stage_name, "active": active_at_error})
                                    if not edge_error_detail_logged:
                                        edge_error_detail_logged = True
                                        error_detail = str(error).strip() or type(error).__name__
                                        if EDGE_TTS_TROUBLESHOOTING_URL not in error_detail:
                                            error_detail = f"{error_detail} troubleshooting={EDGE_TTS_TROUBLESHOOTING_URL}"
                                        logger.error(
                                            "[TTS_TRACE] request=%s seq=%d event=edge_error_detail "
                                            "stage=%s text=%r error_type=%s active_edge_connections=%d error=%s",
                                            request_id, seq, stage_name, text_to_speak,
                                            type(error).__name__,
                                            getattr(error, "edge_active_connections", _EDGE_ACTIVE_SYNTHESES),
                                            error_detail,
                                        )
                                    else:
                                        logger.warning(
                                            "[TTS_TRACE] request=%s seq=%d event=edge_recovery_failed "
                                            "stage=%s elapsed_ms=%.1f error_type=%s active_edge_connections=%d",
                                            request_id, seq, stage_name,
                                            (time.perf_counter() - attempt_started) * 1000,
                                            type(error).__name__,
                                            getattr(error, "edge_active_connections", _EDGE_ACTIVE_SYNTHESES),
                                        )
                                    continue

                            if last_error is None:
                                if stage_name == "split":
                                    session_tts_recovery_counts["split_success"] += 1
                                else:
                                    session_tts_recovery_counts["primary_success" if stage_name == "primary" else "fallback_success"] += 1
                                logger.info(
                                    "[TTS_TRACE] request=%s seq=%d event=edge_recovery_success "
                                    "stage=%s attempts=%d voice=%s part_count=%d",
                                    request_id, seq, stage_name, attempts, stage_voice,
                                    max((item[4] for item in parts_for_send), default=1),
                                )
                                break
                        await edge_results.put(EdgeResult(
                            seq=seq, audio_parts=parts_for_send if last_error is None else [],
                            error=last_error, attempts=attempts, queued_at=queued_at,
                            completed_at=time.perf_counter(), stage=stage,
                        ))
                    finally:
                        edge_jobs.task_done()

            async def send_edge_results():
                nonlocal session_audio_skips
                next_seq = 1
                done_workers = 0
                pending_results: dict[int, EdgeResult] = {}
                try:
                    while done_workers < edge_worker_count:
                        result: EdgeResult = await edge_results.get()
                        if result.seq is None:
                            done_workers += 1
                            continue
                        pending_results[result.seq] = result
                        while next_seq in pending_results:
                            ordered = pending_results.pop(next_seq)
                            send_error = ordered.error
                            if send_error is None:
                                try:
                                    for b64, visemes, blendshapes, part_index, part_count in ordered.audio_parts:
                                        sent_at = time.time()
                                        send_started = time.perf_counter()
                                        await websocket.send_json({
                                            "type": "audio_chunk", "audio": b64,
                                            "visemes": visemes, "blendshapeGroups": blendshapes,
                                            "requestId": request_id, "seq": next_seq,
                                            "partIndex": part_index, "partCount": part_count,
                                            "sentenceIndex": next_seq, "serverSentAtMs": int(sent_at * 1000),
                                            "isProactive": is_proactive,
                                        })
                                        logger.info(
                                            "[TTS_TRACE] request=%s seq=%d event=server_audio_sent "
                                            "stage=%s part=%d/%d attempts=%d send_ms=%.1f "
                                            "queue_to_send_ms=%.1f synthesis_to_send_ms=%.1f",
                                            request_id, next_seq, ordered.stage, part_index + 1, part_count,
                                            ordered.attempts, (time.perf_counter() - send_started) * 1000,
                                            (time.perf_counter() - ordered.queued_at) * 1000,
                                            (time.perf_counter() - ordered.completed_at) * 1000,
                                        )
                                except asyncio.CancelledError:
                                    raise
                                except Exception as error:
                                    send_error = error
                                    logger.exception(
                                        "[TTS_TRACE] request=%s seq=%d event=audio_send_failed",
                                        request_id, next_seq,
                                    )
                            if send_error is not None:
                                session_audio_skips += 1
                                session_tts_recovery_counts["audio_skip"] += 1
                                reason = str(send_error).strip() or type(send_error).__name__
                                try:
                                    skip_payload = {
                                        "type": "audio_skip", "requestId": request_id,
                                        "seq": next_seq, "attempts": ordered.attempts,
                                        "reason": reason, "isProactive": is_proactive,
                                    }
                                    if defense_mode:
                                        skip_payload["defenseNotice"] = THESIS_DEFENSE_TTS_NOTICE
                                    await websocket.send_json(skip_payload)
                                    logger.warning(
                                        "[TTS_TRACE] request=%s seq=%d event=audio_skip attempts=%d "
                                        "session_audio_skips=%d reason_type=%s",
                                        request_id, next_seq, ordered.attempts, session_audio_skips,
                                        type(send_error).__name__,
                                    )
                                except asyncio.CancelledError:
                                    raise
                                except Exception:
                                    logger.exception(
                                        "[TTS_TRACE] request=%s seq=%d event=audio_skip_send_failed",
                                        request_id, next_seq,
                                    )
                            next_seq += 1
                finally:
                    logger.info(
                        "[TTS_TRACE] request=%s event=tts_recovery_session_counts counts=%s "
                        "active_edge_connections_by_error=%s",
                        request_id, session_tts_recovery_counts, edge_error_active_counts,
                    )
                    try:
                        await websocket.send_json({
                            "type": "audio_done", "requestId": request_id,
                            "lastSeq": edge_seq, "isProactive": is_proactive,
                        })
                    except Exception:
                        logger.exception("[TTS_TRACE] request=%s event=audio_done_send_failed", request_id)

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
                                "blendshapeGroups": blendshapes,
                            })
                    except asyncio.CancelledError:
                        raise
                    except Exception as error:
                        logger.error("TTS sender chunk error: %s", error)

            if edge_mode:
                edge_worker_tasks = [
                    asyncio.create_task(edge_worker(worker_id))
                    for worker_id in range(edge_worker_count)
                ]
                edge_sender_task = asyncio.create_task(send_edge_results())
                tts_sender_task = None
            else:
                tts_sender_task = asyncio.create_task(_tts_sender())

            def _enqueue_tts(text_to_speak: str):
                nonlocal edge_seq
                if edge_mode:
                    edge_seq += 1
                    queued_at = time.perf_counter()
                    edge_jobs.put_nowait((edge_seq, text_to_speak, queued_at))
                    logger.info(
                        "[TTS_TRACE] request=%s seq=%d event=edge_queued chars=%d "
                        "queue_depth=%d queued_text=%r",
                        request_id, edge_seq, len(text_to_speak), edge_jobs.qsize(), text_to_speak,
                    )
                    return
                task = asyncio.create_task(_synthesize_tts_chunk(text_to_speak))
                pending_tts_tasks.append(task)
                tts_queue.put_nowait(task)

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

                    has_unclosed_link = (
                        sentence_buffer.count("[") > sentence_buffer.count("]") or
                        sentence_buffer.count("(") > sentence_buffer.count(")") or
                        sentence_buffer.count("\u3010") > sentence_buffer.count("\u3011") or
                        bool(re.search(r"https?://\S*$|www\.\S*$", sentence_buffer))
                    )
                    if edge_mode or tts_mode == "piper":
                        if not has_unclosed_link:
                            ready_chunks, sentence_buffer = take_tts_chunks(
                                sentence_buffer, final=False, max_chars=TTS_MAX_CHARS,
                                first_chunk_min_chars=25 if chunks_spoken_count == 0 else 0,
                            )
                            for ready_text in ready_chunks:
                                cleaned = prepare_edge_tts_text(strip_markdown_links_for_tts(ready_text))
                                if cleaned:
                                    chunks_spoken_count += 1
                                    _enqueue_tts(cleaned)
                        continue

                    # Preserve the existing short sentence behavior for Azure and ElevenLabs.
                    should_try_split = (
                        not has_unclosed_link
                        and any(punctuation in token_str for punctuation in ".!?\n")
                    )
                    if should_try_split:
                        _masked = sentence_buffer
                        _placeholders = {}
                        _placeholder_index = 0
                        split_mask_patterns = (
                            r"\u3010[^\u3011]*\u3011",
                            r"!?\[[^\]]*\]\([^)]*\)",
                            r"https?://\S+",
                            r"www\.\S+",
                            r"\b\d+\.\d+\b",
                            r"(?:^|\s)\d+\.(?=\s|$)",
                        )
                        for pattern in split_mask_patterns:
                            for match in list(re.finditer(pattern, _masked)):
                                key = f"\x00S{_placeholder_index}\x00"
                                _placeholders[key] = match.group(0)
                                _masked = _masked.replace(match.group(0), key, 1)
                                _placeholder_index += 1
                        parts = re.split(r"([.!?\n]+)", _masked)
                        if len(parts) > 2:
                            candidate = (parts[0] + parts[1]).strip()
                            min_len = 8 if chunks_spoken_count == 0 else 55
                            if len(candidate) >= min_len or not parts[2].strip():
                                speak_raw = parts[0] + parts[1]
                                remainder_raw = "".join(parts[2:])
                                for key, value in _placeholders.items():
                                    speak_raw = speak_raw.replace(key, value)
                                    remainder_raw = remainder_raw.replace(key, value)
                                to_speak = speak_raw.strip()
                                sentence_buffer = remainder_raw
                                cleaned = strip_markdown_links_for_tts(to_speak)
                                if cleaned:
                                    chunks_spoken_count += 1
                                    _enqueue_tts(cleaned)

                llm_done_at = time.perf_counter()
                logger.info(
                    "[TTS_TRACE] request=%s event=llm_done elapsed_ms=%.1f",
                    request_id, (llm_done_at - start_llm) * 1000,
                )

                if edge_mode:
                    final_chunks, _ = take_tts_chunks(
                        sentence_buffer.strip(), final=True, max_chars=TTS_MAX_CHARS,
                    )
                    for final_text in final_chunks:
                        cleaned = prepare_edge_tts_text(strip_markdown_links_for_tts(final_text))
                        if cleaned:
                            chunks_spoken_count += 1
                            _enqueue_tts(cleaned)
                    for _ in range(edge_worker_count):
                        edge_jobs.put_nowait(None)
                    await asyncio.gather(*edge_worker_tasks)
                    if edge_sender_task is not None:
                        await edge_sender_task
                else:
                    final_tts_text = strip_markdown_links_for_tts(sentence_buffer.strip())
                    if final_tts_text:
                        _enqueue_tts(final_tts_text)
                    tts_queue.put_nowait(None)
                    if tts_sender_task is not None:
                        await tts_sender_task

                tts_drain_done_at = time.perf_counter()
                logger.info(
                    "[TTS_TRACE] request=%s event=tts_drain_done after_llm_ms=%.1f "
                    "request_elapsed_ms=%.1f session_audio_skips=%d",
                    request_id, (tts_drain_done_at - llm_done_at) * 1000,
                    (tts_drain_done_at - start_time) * 1000, session_audio_skips,
                )

            except asyncio.CancelledError:
                if tts_sender_task is not None:
                    tts_sender_task.cancel()
                if edge_sender_task is not None:
                    edge_sender_task.cancel()
                for task in edge_worker_tasks + pending_tts_tasks:
                    if not task.done():
                        task.cancel()
                await asyncio.gather(
                    *edge_worker_tasks, *pending_tts_tasks,
                    *([edge_sender_task] if edge_sender_task is not None else []),
                    *([tts_sender_task] if tts_sender_task is not None else []),
                    return_exceptions=True,
                )
                raise

            
            except Exception:
                if edge_sender_task is not None and not edge_sender_task.done():
                    edge_sender_task.cancel()
                for task in edge_worker_tasks + pending_tts_tasks:
                    if not task.done():
                        task.cancel()
                if tts_sender_task is not None and not tts_sender_task.done():
                    tts_sender_task.cancel()
                await asyncio.gather(
                    *edge_worker_tasks, *pending_tts_tasks,
                    *([edge_sender_task] if edge_sender_task is not None else []),
                    *([tts_sender_task] if tts_sender_task is not None else []),
                    return_exceptions=True,
                )
                raise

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
            
            if msg_type == "ping":
                await websocket.send_json({"type": "pong", "timestamp": data.get("timestamp")})
                continue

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
                
    except WebSocketDisconnect as disconnect:
        logger.info(
            "WebSocket disconnected code=%s reason=%s",
            disconnect.code, disconnect.reason or "(none)",
        )
        if current_task is not None and not current_task.done(): # type: ignore
            current_task.cancel() # type: ignore

if __name__ == "__main__":
    is_dev = os.getenv("ENV") == "development"
    enable_ssl = os.getenv("ENABLE_SSL", "false").lower() in ("true", "1")
    
    bind_host = os.getenv("HOST", "127.0.0.1")
    if enable_ssl and os.path.exists(SSL_KEY_PATH) and os.path.exists(SSL_CERT_PATH):
        # HTTPS mode
        logger.info(f"Starting server on {bind_host}:8080 in {'dev' if is_dev else 'production'} mode with SSL (reload={is_dev})")
        uvicorn.run("server:app", host=bind_host, port=8080,
                    ssl_keyfile=SSL_KEY_PATH, 
                    ssl_certfile=SSL_CERT_PATH,
                    reload=is_dev)
    else:
        # HTTP fallback — works without SSL
        logger.info(f"Starting server on {bind_host}:8080 in {'dev' if is_dev else 'production'} mode WITHOUT SSL (reload={is_dev})")
        uvicorn.run("server:app", host=bind_host, port=8080, reload=is_dev)
