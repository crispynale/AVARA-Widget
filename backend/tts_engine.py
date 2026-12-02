"""
tts_engine.py — Multi-lingual Edge-TTS wrapper
================================================
Supports English, Russian, and Kazakh voices.
Detects language from the text automatically.
"""
import re
import socket
import time
import edge_tts # type: ignore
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

# Voice map for Edge-TTS (specifically supported voices)
EDGE_VOICE_MAP = {
    "en": "en-US-AriaNeural",
    "ru": "ru-RU-SvetlanaNeural",
    "kk": "kk-KZ-AigulNeural",
}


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
    text = re.sub(r"[\U0001F000-\U0001FAFF\u2600-\u27BF\uFE0F\u200D]+", "", text)
    text = re.sub(r"\s+([,.:;!?])", r"\1", text)
    text = re.sub(r"\s{2,}", " ", text).strip()
    return text if re.search(r"[a-zA-Zа-яА-ЯёЁ0-9]", text) else ""


class TTSEngine:
    def __init__(self, default_voice: str = "ru-RU-SvetlanaNeural"):
        self.default_voice = default_voice
        self._azure_speech_config = None
        self._az_params = {"key": "", "region": "", "voice": ""}
        self._edge_connector: Optional[aiohttp.TCPConnector] = None

    def _get_edge_connector(self) -> aiohttp.TCPConnector:
        """Lazily create a persistent IPv4 TCPConnector on the running event loop."""
        if self._edge_connector is None or self._edge_connector.closed:
            self._edge_connector = aiohttp.TCPConnector(
                family=socket.AF_INET,
                limit=10,
                ttl_dns_cache=300,
            )
        return self._edge_connector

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

        # Strip emotion tags like *Happy* AND any trailing/unclosed stars before speaking
        clean_text = re.sub(r"\*[^*]*\*?", "", text).strip()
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
        elif engine == "azure" and azure_speech_key and azure_speech_region:
            async for chunk, visemes, blendshapes in self._generate_azure_stream(
                clean_text, azure_speech_key, azure_speech_region, voice
            ):
                yield chunk, visemes, blendshapes
        else:
            # Clean presentation-only markup only for Edge-TTS; preserve Azure/ElevenLabs behavior.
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
        try:
            logger.info(
                "[TTS_TRACE] request=%s seq=%s event=edge_communicate_text "
                "chars=%d voice=%s text=%r",
                trace["request_id"], trace["seq"], len(text), voice, text,
            )
            communicate = edge_tts.Communicate(
                text,
                voice,
                connector=self._get_edge_connector(),
                connect_timeout=5,
                receive_timeout=15,
                max_retries=0,
                retry_delay=0.5,
            )
            async for chunk in communicate.stream():
                if chunk["type"] != "audio":
                    continue
                if first_audio_at is None:
                    first_audio_at = time.perf_counter()
                    if first_audio_event is not None:
                        first_audio_event.set()
                    trace["first_audio_at"] = first_audio_at
                    hs_start = trace["handshake_started_at"]
                    hs_end = trace["handshake_completed_at"]
                    handshake_ms = (hs_end - hs_start) * 1000 if hs_start and hs_end else None
                    after_handshake_ms = (first_audio_at - hs_end) * 1000 if hs_end else None
                    logger.info(
                        "[TTS_TRACE] request=%s seq=%s event=edge_first_audio "
                        "total_ms=%.1f handshake_ms=%s after_handshake_ms=%s attempts=%d",
                        trace["request_id"], trace["seq"], (first_audio_at - started) * 1000,
                        f"{handshake_ms:.1f}" if handshake_ms is not None else "n/a",
                        f"{after_handshake_ms:.1f}" if after_handshake_ms is not None else "n/a",
                        trace["handshake_attempts"],
                    )
                audio_data.extend(chunk["data"])

            if not audio_data:
                raise RuntimeError("Edge-TTS returned no audio bytes")
            ready_at = time.perf_counter()
            logger.info(
                "[TTS_TRACE] request=%s seq=%s event=edge_audio_ready elapsed_ms=%.1f bytes=%d",
                trace["request_id"], trace["seq"], (ready_at - started) * 1000, len(audio_data),
            )
            yield bytes(audio_data), []
        except asyncio.CancelledError:
            raise
        except Exception as error:
            logger.error(
                "[TTS_TRACE] request=%s seq=%s event=edge_error elapsed_ms=%.1f error_type=%s "
                "detail=reported_once_by_request_worker",
                trace["request_id"], trace["seq"], (time.perf_counter() - started) * 1000,
                type(error).__name__,
            )
            raise
        finally:
            _EDGE_TTS_TRACE.reset(trace_token)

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
