"""
tts_engine.py — Multi-lingual Edge-TTS wrapper
================================================
Supports English, Russian, and Kazakh voices.
Detects language from the text automatically.
"""
import io
import os
import re
import ssl
import socket
import time
import wave
from pathlib import Path
import certifi
import edge_tts # type: ignore
from edge_tts.config import TTSConfig # type: ignore
from edge_tts.constants import WSS_URL, WSS_HEADERS, SEC_MS_GEC_VERSION # type: ignore
from edge_tts.drm import DRM # type: ignore
from edge_tts.protocol import connect_id, date_to_string, ssml_headers_plus_data, get_headers_and_data, mkssml # type: ignore
from edge_tts.text import remove_incompatible_characters # type: ignore
import logging
import aiohttp # type: ignore
import asyncio
from contextvars import ContextVar
import azure.cognitiveservices.speech as speechsdk # type: ignore
from typing import Optional, AsyncGenerator, cast, Tuple, List

logger = logging.getLogger(__name__)

_EDGE_TTS_TRACE: ContextVar[Optional[dict]] = ContextVar("edge_tts_trace", default=None)


def _install_edge_handshake_timing():
    """Trace Edge-TTS WebSocket upgrade latency without changing its transport."""
    original_ws_connect = aiohttp.ClientSession._ws_connect
    if getattr(original_ws_connect, "_avara_edge_timing", False):
        return

    async def traced_ws_connect(session, url, *args, **kwargs):
        trace = _EDGE_TTS_TRACE.get()
        if not trace or "speech.platform.bing.com" not in str(url):
            return await original_ws_connect(session, url, *args, **kwargs)

        trace["handshake_attempts"] += 1
        attempt = trace["handshake_attempts"]
        started = time.perf_counter()
        trace["handshake_started_at"] = started
        logger.info(
            "[TTS_TRACE] request=%s seq=%s event=edge_ws_handshake_start attempt=%s",
            trace["request_id"], trace["seq"], attempt,
        )
        try:
            result = await original_ws_connect(session, url, *args, **kwargs)
        except Exception as error:
            elapsed_ms = (time.perf_counter() - started) * 1000
            trace["handshake_completed_at"] = None
            logger.warning(
                "[TTS_TRACE] request=%s seq=%s event=edge_ws_handshake_failed "
                "attempt=%s elapsed_ms=%.1f error_type=%s",
                trace["request_id"], trace["seq"], attempt, elapsed_ms,
                type(error).__name__,
            )
            raise

        completed = time.perf_counter()
        trace["handshake_completed_at"] = completed
        logger.info(
            "[TTS_TRACE] request=%s seq=%s event=edge_ws_handshake_complete "
            "attempt=%s handshake_ms=%.1f",
            trace["request_id"], trace["seq"], attempt, (completed - started) * 1000,
        )
        return result

    traced_ws_connect._avara_edge_timing = True
    aiohttp.ClientSession._ws_connect = traced_ws_connect


_install_edge_handshake_timing()


# Voice map for Azure (high quality)
AZURE_VOICE_MAP = {
    "en": "en-US-AriaNeural",
    "ru": "ru-RU-DariyaNeural",
    "kk": "kk-KZ-AigulNeural",
}

# Voice map for Edge-TTS (single stable female multilingual voice across RU/EN/KZ)
EDGE_VOICE_MAP = {
    "en": "en-US-AvaMultilingualNeural",
    "ru": "en-US-AvaMultilingualNeural",
    "kk": "en-US-AvaMultilingualNeural",
}

# Local Piper ONNX voice map (female voices across all 3 languages, ~150-250ms on CPU)
PIPER_VOICE_MAP = {
    "ru": "ru_RU-irina-medium",
    "en": "en_US-amy-medium",
    "kk": "kk_KZ-issai-high",
}
# Multi-speaker Piper models: force female speaker ID (3 = ISSAI_KazakhTTS_F1_Raya)
PIPER_SPEAKER_ID_MAP = {
    "kk_KZ-issai-high": 3,
}
PIPER_MODELS_DIR = Path(__file__).resolve().parent / "models" / "piper"


def detect_text_language(text: str, default_lang: str = "ru") -> str:
    """Detect language with priority for Kazakh and Russian, never defaulting digits/symbols to English."""
    # Specific Kazakh letters: ә, і, ң, ғ, ү, ұ, қ, ө, һ
    if any(c in text.lower() for c in "әіңғүұқөһ"):
        return "kk"
    # Cyrillic detection for Russian
    if re.search(r"[а-яёА-ЯЁ]", text):
        return "ru"
    # Latin letter detection for English
    if re.search(r"[a-zA-Z]", text):
        return "en"
    # If text consists only of numbers, dots, or symbols (e.g. "1.", "3.14", "2024"):
    # NEVER switch to English! Keep the default Russian language.
    return default_lang


EMOTION_TAG_RE = re.compile(
    r"\*(?:Happy|Sad|Surprised|Angry|Scared|Blush|Laugh|Disgusted|Thinking)\*?",
    re.IGNORECASE,
)


def strip_emotion_tags(text: str) -> str:
    """Strip only known avatar emotion tags (e.g. *Happy*) without deleting markdown or '*' prose."""
    if not text:
        return ""
    cleaned = EMOTION_TAG_RE.sub("", text)
    # Remove any trailing unclosed emotion prefix at the very end of a streamed fragment (e.g. "*Hap")
    cleaned = re.sub(r"\*[A-Za-z]{1,12}$", "", cleaned)
    return cleaned.strip()


def clean_tts_text(text: str) -> str:
    """Remove Markdown markup, links, bare URLs, and emoji before Edge-TTS."""
    tick = chr(96)
    code_block = tick * 3 + r"(?:[\w+-]+)?\s*([\s\S]*?)" + tick * 3
    text = re.sub(code_block, r"\1", text)
    inline_code = tick + "([^" + tick + "]*)" + tick
    text = re.sub(inline_code, r"\1", text)
    text = re.sub(r"!\[([^\]]*)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"(?:https?://|www\.)\S+", "", text)
    text = re.sub(r"(?m)^\s{0,3}(?:#{1,6}\s*|>\s*|[-+*]\s+|\d+[.)]\s+)", "", text)
    text = re.sub(r"[*_~]+", "", text)
    text = re.sub(r"[\U0001F000-\U0001FAFF\u2600-\u27BF\uFE0F\u200D\u200B\u200C\uFEFF]+", "", text)
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", text)
    text = re.sub(r"\s+([,.:;!?])", r"\1", text)
    text = re.sub(r"\s{2,}", " ", text).strip()
    return text if re.search(r"[a-zA-Zа-яА-ЯёЁәіңғүұқөһӘІҢҒҮҰҚӨҺ0-9]", text) else ""


def prepare_edge_tts_text(text: str) -> str:
    """Apply full emotion + markdown sanitization for Edge-TTS."""
    if not text or not text.strip():
        return ""
    cleaned = strip_emotion_tags(text).replace("**", "")
    if not cleaned:
        return ""
    return clean_tts_text(cleaned)


_EDGE_SSL_CTX = ssl.create_default_context(cafile=certifi.where())
_EDGE_WS_IDLE_TTL_S = 25.0
_EDGE_SLOW_NODE_THRESHOLD_S = 5.0


def _build_edge_ssml(voice: str, text: str) -> str:
    cfg = TTSConfig(voice, "+0%", "+0%", "+0Hz", "SentenceBoundary")
    safe_text = remove_incompatible_characters(text)
    return mkssml(cfg, safe_text)


class TTSEngine:
    def __init__(self, default_voice: str = "en-US-AvaMultilingualNeural"):
        self.default_voice = default_voice
        self._azure_speech_config = None
        self._az_params = {"key": "", "region": "", "voice": ""}
        self._edge_connector: Optional[aiohttp.TCPConnector] = None
        self._edge_ws_session: Optional[aiohttp.ClientSession] = None
        self._edge_ws: Optional[aiohttp.ClientWebSocketResponse] = None
        self._edge_ws_last_used: float = 0.0
        self._edge_ws_lock: Optional[asyncio.Lock] = None
        self._piper_voices: dict = {}
        self._piper_locks: dict[str, asyncio.Lock] = {}

    def _get_edge_ws_lock(self) -> asyncio.Lock:
        if self._edge_ws_lock is None:
            self._edge_ws_lock = asyncio.Lock()
        return self._edge_ws_lock

    def _get_edge_connector(self) -> aiohttp.TCPConnector:
        """Lazily create a persistent IPv4 TCPConnector on the running event loop."""
        if self._edge_connector is None or self._edge_connector.closed:
            self._edge_connector = aiohttp.TCPConnector(
                family=socket.AF_INET,
                limit=10,
                ttl_dns_cache=300,
            )
        return self._edge_connector

    async def _close_edge_ws(self) -> None:
        ws = self._edge_ws
        session = self._edge_ws_session
        self._edge_ws = None
        self._edge_ws_session = None
        self._edge_ws_last_used = 0.0
        if ws is not None and not ws.closed:
            try:
                await ws.close()
            except Exception:
                pass
        if session is not None and not session.closed:
            try:
                await session.close()
            except Exception:
                pass

    async def _ensure_edge_ws(self, receive_timeout: float = 15.0) -> aiohttp.ClientWebSocketResponse:
        now = time.monotonic()
        if (
            self._edge_ws is not None
            and not self._edge_ws.closed
            and (now - self._edge_ws_last_used) < _EDGE_WS_IDLE_TTL_S
        ):
            return self._edge_ws

        await self._close_edge_ws()

        drm_retried = False
        while True:
            url = (
                f"{WSS_URL}&ConnectionId={connect_id()}"
                f"&Sec-MS-GEC={DRM.generate_sec_ms_gec()}"
                f"&Sec-MS-GEC-Version={SEC_MS_GEC_VERSION}"
            )
            session = aiohttp.ClientSession(
                connector=self._get_edge_connector(),
                connector_owner=False,
                trust_env=True,
                timeout=aiohttp.ClientTimeout(connect=5, sock_connect=5),
            )
            try:
                ws = await session.ws_connect(
                    url,
                    compress=15,
                    headers=DRM.headers_with_muid(WSS_HEADERS),
                    ssl=_EDGE_SSL_CTX,
                    receive_timeout=receive_timeout,
                )
                await ws.send_str(
                    f"X-Timestamp:{date_to_string()}\r\n"
                    "Content-Type:application/json; charset=utf-8\r\n"
                    "Path:speech.config\r\n\r\n"
                    '{"context":{"synthesis":{"audio":{"metadataoptions":{'
                    '"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},'
                    '"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n'
                )
                self._edge_ws_session = session
                self._edge_ws = ws
                self._edge_ws_last_used = time.monotonic()
                return ws
            except aiohttp.ClientResponseError as err:
                await session.close()
                if err.status == 403 and not drm_retried:
                    DRM.handle_client_response_error(err)
                    drm_retried = True
                    continue
                raise
            except BaseException:
                await session.close()
                raise

    async def prewarm_edge_ws(self) -> None:
        """Pre-open the Edge TTS WebSocket while the LLM is thinking so handshake latency is hidden."""
        lock = self._get_edge_ws_lock()
        if lock.locked():
            return
        async with lock:
            try:
                await self._ensure_edge_ws()
            except Exception as err:
                logger.debug("[TTS_TRACE] event=edge_prewarm_ws_skipped error=%s", type(err).__name__)

    # ... (other methods)

    async def generate_audio_stream(
        self, 
        text: str, 
        engine: str = "edge-tts", 
        voice: Optional[str] = None,
        elevenlabs_key: Optional[str] = None,
        elevenlabs_voice_id: Optional[str] = None,
        azure_speech_key: Optional[str] = None,
        azure_speech_region: Optional[str] = None,
        trace_id: Optional[str] = None,
        sentence_index: Optional[int] = None,
        first_audio_event: Optional[asyncio.Event] = None,
    ) -> AsyncGenerator[Tuple[bytes, List[dict], List[dict]], None]:
        """
        Generates TTS and yields binary chunks with optional visemes.
        Supports 'edge-tts', 'elevenlabs', and 'azure'.
        """
        if not text or not text.strip():
            return

        # Strip known emotion tags like *Happy* without deleting markdown italics/bullets/math
        clean_text = strip_emotion_tags(text)
        # Also strip markdown bold symbols which GPT sometimes uses for names
        clean_text = clean_text.replace("**", "")
        if not clean_text:
            return

        if engine == "elevenlabs" and elevenlabs_key:
            v_id = cast(str, elevenlabs_voice_id) if elevenlabs_voice_id else "21m00Tcm4TlvDq8ikWAM"
            async for chunk, visemes in self._generate_elevenlabs_stream(
                clean_text, elevenlabs_key, v_id
            ):
                yield chunk, visemes, []
        elif engine == "piper":
            clean_text = clean_tts_text(clean_text)
            if not clean_text:
                return
            async for chunk, visemes in self._generate_piper_stream(
                clean_text, voice, trace_id=trace_id, sentence_index=sentence_index,
            ):
                yield chunk, visemes, []
        else:
            # Edge-TTS is the default free cloud TTS engine (Azure TTS disabled).
            clean_text = clean_tts_text(clean_text)
            if not clean_text:
                return
            async for chunk, visemes in self._generate_edge_stream(
                clean_text, voice, trace_id=trace_id, sentence_index=sentence_index,
                first_audio_event=first_audio_event,
            ):
                yield chunk, visemes, []

    async def _generate_edge_stream(
        self,
        text: str,
        voice: Optional[str] = None,
        trace_id: Optional[str] = None,
        sentence_index: Optional[int] = None,
        first_audio_event: Optional[asyncio.Event] = None,
    ) -> AsyncGenerator[Tuple[bytes, List[dict]], None]:
        if not voice:
            lang = detect_text_language(text)
            voice = EDGE_VOICE_MAP.get(lang, self.default_voice)
            logger.info("Edge-TTS auto-detected language: %s, voice: %s", lang, voice)

        started = time.perf_counter()
        trace = {
            "request_id": trace_id or "-",
            "seq": sentence_index if sentence_index is not None else "-",
            "handshake_attempts": 0,
            "handshake_started_at": None,
            "handshake_completed_at": None,
        }
        trace_token = _EDGE_TTS_TRACE.set(trace)
        first_audio_at = None
        audio_data = bytearray()
        reused_ws = False
        try:
            logger.info(
                "[TTS_TRACE] request=%s seq=%s event=edge_communicate_text "
                "chars=%d voice=%s text=%r",
                trace["request_id"], trace["seq"], len(text), voice, text,
            )
            async with self._get_edge_ws_lock():
                reused_ws = (
                    self._edge_ws is not None
                    and not self._edge_ws.closed
                    and (time.monotonic() - self._edge_ws_last_used) < _EDGE_WS_IDLE_TTL_S
                )
                ws = await self._ensure_edge_ws(receive_timeout=15.0)
                turn_started = time.perf_counter()
                await ws.send_str(
                    ssml_headers_plus_data(connect_id(), date_to_string(), _build_edge_ssml(voice, text))
                )
                turn_ended = False
                async for msg in ws:
                    if msg.type == aiohttp.WSMsgType.TEXT:
                        enc = msg.data.encode("utf-8")
                        params, _ = get_headers_and_data(enc, enc.find(b"\r\n\r\n"))
                        if params.get(b"Path") == b"turn.end":
                            turn_ended = True
                            break
                    elif msg.type == aiohttp.WSMsgType.BINARY:
                        if len(msg.data) < 2:
                            continue
                        hlen = int.from_bytes(msg.data[:2], "big")
                        if hlen > len(msg.data):
                            continue
                        params, data = get_headers_and_data(msg.data, hlen)
                        if params.get(b"Path") == b"audio" and data:
                            if first_audio_at is None:
                                first_audio_at = time.perf_counter()
                                if first_audio_event is not None:
                                    first_audio_event.set()
                                hs_start = trace["handshake_started_at"]
                                hs_end = trace["handshake_completed_at"]
                                handshake_ms = (hs_end - hs_start) * 1000 if hs_start and hs_end else 0.0
                                after_handshake_ms = (first_audio_at - turn_started) * 1000
                                logger.info(
                                    "[TTS_TRACE] request=%s seq=%s event=edge_first_audio "
                                    "total_ms=%.1f handshake_ms=%.1f after_handshake_ms=%.1f reused=%s",
                                    trace["request_id"], trace["seq"], (first_audio_at - started) * 1000,
                                    handshake_ms, after_handshake_ms, reused_ws,
                                )
                            audio_data.extend(data)
                    elif msg.type in (aiohttp.WSMsgType.CLOSE, aiohttp.WSMsgType.CLOSED, aiohttp.WSMsgType.ERROR):
                        break

                if not turn_ended or not audio_data:
                    await self._close_edge_ws()
                    raise RuntimeError("Edge-TTS connection closed before audio completed")

                self._edge_ws_last_used = time.monotonic()
                # If this Edge node was slow (>2.5s to first audio), evict it so the next sentence
                # reconnects to a fast (~0.25s) node instead of staying stuck on a slow backend!
                if first_audio_at is not None and (first_audio_at - turn_started) > _EDGE_SLOW_NODE_THRESHOLD_S:
                    logger.info(
                        "[TTS_TRACE] request=%s seq=%s event=edge_evict_slow_ws first_audio_ms=%.1f",
                        trace["request_id"], trace["seq"], (first_audio_at - turn_started) * 1000,
                    )
                    await self._close_edge_ws()

            ready_at = time.perf_counter()
            logger.info(
                "[TTS_TRACE] request=%s seq=%s event=edge_audio_ready elapsed_ms=%.1f bytes=%d reused=%s",
                trace["request_id"], trace["seq"], (ready_at - started) * 1000, len(audio_data), reused_ws,
            )
            yield bytes(audio_data), []
        except asyncio.CancelledError:
            await self._close_edge_ws()
            raise
        except Exception as error:
            await self._close_edge_ws()
            logger.error(
                "[TTS_TRACE] request=%s seq=%s event=edge_error elapsed_ms=%.1f error_type=%s "
                "detail=reported_once_by_request_worker",
                trace["request_id"], trace["seq"], (time.perf_counter() - started) * 1000,
                type(error).__name__,
            )
            raise
        finally:
            _EDGE_TTS_TRACE.reset(trace_token)

    def _load_piper_voice_sync(self, voice_name: str):
        """Load (and download on first use) a Piper ONNX voice model onto CPU."""
        if voice_name in self._piper_voices:
            return self._piper_voices[voice_name]
        from piper_tts import download_voices # type: ignore
        from piper_tts.voice import PiperVoice # type: ignore

        PIPER_MODELS_DIR.mkdir(parents=True, exist_ok=True)
        onnx_path = PIPER_MODELS_DIR / f"{voice_name}.onnx"
        json_path = PIPER_MODELS_DIR / f"{voice_name}.onnx.json"
        if not onnx_path.exists() or not json_path.exists():
            logger.info("[PiperTTS] Downloading voice model '%s' into %s ...", voice_name, PIPER_MODELS_DIR)
            download_voices.download_voice(voice_name, PIPER_MODELS_DIR)
        loaded = PiperVoice.load(str(onnx_path))
        self._piper_voices[voice_name] = loaded
        logger.info("[PiperTTS] Loaded voice '%s' on CPU", voice_name)
        return loaded

    def _synthesize_piper_wav_sync(self, text: str, voice_name: str) -> bytes:
        from piper_tts.config import SynthesisConfig # type: ignore

        voice = self._load_piper_voice_sync(voice_name)
        speaker_id = PIPER_SPEAKER_ID_MAP.get(voice_name)
        syn_cfg = SynthesisConfig(speaker_id=speaker_id) if speaker_id is not None else None
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wav_file:
            voice.synthesize_wav(text, wav_file, syn_config=syn_cfg)
        return buf.getvalue()

    def prewarm_piper_voices_sync(self) -> None:
        """Load and warm up locally downloaded Piper RU/EN/KZ female voices on CPU at startup."""
        for lang, voice_name in PIPER_VOICE_MAP.items():
            onnx_path = PIPER_MODELS_DIR / f"{voice_name}.onnx"
            if not onnx_path.exists():
                continue
            try:
                t0 = time.perf_counter()
                sample = "Привет." if lang == "ru" else ("Hello." if lang == "en" else "Сәлем.")
                self._synthesize_piper_wav_sync(sample, voice_name)
                logger.info(
                    "[TTS_TRACE] event=piper_warmup_complete lang=%s voice=%s elapsed_ms=%.1f",
                    lang, voice_name, (time.perf_counter() - t0) * 1000,
                )
            except Exception as err:
                logger.warning("[PiperTTS] Warmup skipped for %s: %s", voice_name, err)

    async def _generate_piper_stream(
        self,
        text: str,
        voice: Optional[str] = None,
        trace_id: Optional[str] = None,
        sentence_index: Optional[int] = None,
    ) -> AsyncGenerator[Tuple[bytes, List[dict]], None]:
        lang = detect_text_language(text)
        # Use custom voice only if it looks like a Piper voice id (e.g. ru_RU-irina-medium)
        voice_name = (
            voice.strip()
            if voice and "_" in voice and "-" in voice and not voice.endswith("Neural")
            else PIPER_VOICE_MAP.get(lang, PIPER_VOICE_MAP["ru"])
        )
        started = time.perf_counter()
        lock = self._piper_locks.setdefault(voice_name, asyncio.Lock())
        async with lock:
            wav_bytes = await asyncio.to_thread(self._synthesize_piper_wav_sync, text, voice_name)
        elapsed_ms = (time.perf_counter() - started) * 1000
        logger.info(
            "[TTS_TRACE] request=%s seq=%s event=piper_audio_ready voice=%s lang=%s chars=%d elapsed_ms=%.1f bytes=%d",
            trace_id or "-", sentence_index if sentence_index is not None else "-",
            voice_name, lang, len(text), elapsed_ms, len(wav_bytes),
        )
        if wav_bytes:
            yield wav_bytes, []

    async def _generate_elevenlabs_stream(self, text: str, api_key: str, voice_id: str) -> AsyncGenerator[Tuple[bytes, List[dict]], None]:
        url = f"https://api.elevenlabs.io/v1/text-to-speech/{voice_id}/stream"
        headers = {
            "Accept": "audio/mpeg",
            "Content-Type": "application/json",
            "xi-api-key": api_key,
        }
        # eleven_turbo_v2 — актуальная модель, доступна на бесплатном тарифе.
        # Поддерживает английский, русский и другие языки.
        payload = {
            "text": text,
            "model_id": "eleven_turbo_v2",
            "voice_settings": {
                "stability": 0.7,
                "similarity_boost": 0.8,
            },
        }

        async def _do_request(session: aiohttp.ClientSession, body: dict):
            async with session.post(url, json=body, headers=headers) as resp:
                if resp.status == 200:
                    audio_data = b""
                    async for chunk, _ in resp.content.iter_chunks():
                        audio_data += chunk
                    return audio_data, None
                else:
                    err_text = await resp.text()
                    return None, (resp.status, err_text)

        try:
            async with aiohttp.ClientSession() as session:
                audio, error = await _do_request(session, payload)

                # Если модель недоступна на тарифе — retry без явного model_id
                if error and error[0] == 401:
                    logger.warning(
                        f"[TTS] ElevenLabs: {error[1]}. "
                        "Retrying without explicit model_id..."
                    )
                    fallback_payload = {k: v for k, v in payload.items() if k != "model_id"}
                    audio, error = await _do_request(session, fallback_payload)

                if audio:
                    yield audio, []
                elif error:
                    logger.error(f"ElevenLabs API error ({error[0]}): {error[1]}")
        except Exception as e:
            logger.error(f"Error during ElevenLabs TTS: {e}")

    async def _generate_azure_stream(self, text: str, api_key: str, region: str, voice: Optional[str] = None) -> AsyncGenerator[Tuple[bytes, List[dict], List[dict]], None]:
        if not voice:
            lang = detect_text_language(text)
            if lang == "kk":
                # Используем MultilingualNeural голос для получения 3D BlendShapes (ARKit) на казахском
                voice = "en-US-AvaMultilingualNeural"
                logger.info(f"Azure-TTS using Multilingual voice for Kazakh: {voice}")
            else:
                voice = AZURE_VOICE_MAP.get(lang, self.default_voice)
                logger.info(f"Azure-TTS auto-detected language: {lang}, voice: {voice}")

        try:
            import json
            # Cache Azure config
            if (not self._azure_speech_config or 
                self._az_params["key"] != api_key or 
                self._az_params["region"] != region or
                self._az_params["voice"] != voice):
                
                logger.info(f"Initializing/Updating Azure Speech Config for voice: {voice}")
                self._azure_speech_config = speechsdk.SpeechConfig(subscription=api_key, region=region)
                self._azure_speech_config.speech_synthesis_voice_name = voice
                self._azure_speech_config.set_speech_synthesis_output_format(
                    speechsdk.SpeechSynthesisOutputFormat.Audio24Khz48KBitRateMonoMp3
                )
                self._az_params = {"key": api_key, "region": region, "voice": voice}
            
            # Use None for audio_config to bypass the 'parameter 2' SWIG type error with AudioOutputStream
            synthesizer = speechsdk.SpeechSynthesizer(speech_config=self._azure_speech_config, audio_config=None)
            
            blendshape_groups = []
            visemes = []
            _debug_logged = [False]  # Однократный лог первого события

            viseme_counter = [0]
            def viseme_callback(evt):
                # Явное приведение к int для избежания проблем с SWIG-объектами Azure SDK
                vid = int(evt.viseme_id)
                offset_ms = int(evt.audio_offset / 10000)
                
                # Сохраняем Viseme ID для fallback (kk-KZ и др.)
                visemes.append({"visemeId": vid, "audioOffsetMs": offset_ms})
                    
                if evt.animation:
                    try:
                        anim_data = json.loads(evt.animation)
                        frame_index = anim_data.get("FrameIndex", 0)
                        blendshapes_arrays = anim_data.get("BlendShapes", [])
                        
                        # Azure BlendShapes работают строго на 60 FPS (16.666мс/кадр)
                        # Офсет вычисляем из глобального FrameIndex, не из evt.audio_offset
                        for i, shape_array in enumerate(blendshapes_arrays):
                            absolute_frame = frame_index + i
                            blendshape_groups.append({
                                "frameIndex": absolute_frame,
                                "offsetMs": absolute_frame * 16.666666666666668,
                                "frames": shape_array 
                            })
                    except Exception as e:
                        logger.error(f"Error parsing Azure blendshapes: {e}")
                
            synthesizer.viseme_received.connect(viseme_callback)
            
            def synthesize():
                lang_code = voice[:5] if len(voice) >= 5 and voice[2] == '-' else 'en-US'
                viseme_type = "FacialExpression"
                
                # Если голос AvaMultilingual и текст казахский — оборачиваем в <lang> и замедляем
                inner_text = text
                if "Multilingual" in voice and detect_text_language(text) == "kk":
                    KZ_SPEECH_RATE = "-15%"
                    inner_text = f"<lang xml:lang='kk-KZ'><prosody rate='{KZ_SPEECH_RATE}'>{text}</prosody></lang>"

                ssml = f"""<speak version='1.0' 
                    xmlns='http://www.w3.org/2001/10/synthesis'
                    xmlns:mstts='http://www.w3.org/2001/mstts' 
                    xml:lang='{lang_code}'>
                  <voice name='{voice}'>
                    <mstts:viseme type='{viseme_type}'/>
                    {inner_text}
                  </voice>
                </speak>"""
                return synthesizer.speak_ssml_async(ssml).get()

            res = await asyncio.to_thread(synthesize)
            
            if res.reason == speechsdk.ResultReason.SynthesizingAudioCompleted:
                audio_data = res.audio_data
                if audio_data:
                    blendshape_groups.sort(key=lambda x: x['frameIndex'])
                    if len(blendshape_groups) == 0 and len(visemes) > 0:
                        logger.warning(f"[LANG DEBUG] Azure returned NO 3D BlendShapes for voice '{voice}'. Falling back to Viseme ID mode on frontend.")

                    yield audio_data, visemes, blendshape_groups
            else:
                logger.error(f"Azure TTS Synthesis failed: {res.reason}")
        except Exception as e:
            logger.error(f"Error during Azure TTS: {e}")
