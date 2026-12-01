"""
tts_engine.py — Multi-lingual Edge-TTS wrapper
================================================
Supports English, Russian, and Kazakh voices.
Detects language from the text automatically.
"""
import re
import time
import edge_tts # type: ignore
import logging
import aiohttp # type: ignore
import asyncio
import azure.cognitiveservices.speech as speechsdk # type: ignore
from typing import Optional, AsyncGenerator, cast, Tuple, List

logger = logging.getLogger(__name__)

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


class TTSEngine:
    def __init__(self, default_voice: str = "ru-RU-SvetlanaNeural"):
        self.default_voice = default_voice
        self._azure_speech_config = None
        self._az_params = {"key": "", "region": "", "voice": ""}
        self._edge_lock = asyncio.Lock()
        self._last_edge_done = 0.0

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
        openai_client = None,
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
            # Edge-TTS with automatic OpenAI TTS / gTTS fallback if Microsoft rate-limits the IP
            got_audio = False
            async for chunk, visemes in self._generate_edge_stream(clean_text, voice):
                got_audio = True
                yield chunk, visemes, []
            if not got_audio and openai_client is not None:
                try:
                    logger.warning("[TTS] Edge-TTS yielded no audio; falling back to OpenAI tts-1...")
                    resp = await asyncio.wait_for(
                        openai_client.audio.speech.create(
                            model="tts-1",
                            voice="nova",
                            input=clean_text,
                            response_format="mp3",
                        ),
                        timeout=10.0,
                    )
                    audio_bytes = resp.content
                    if audio_bytes:
                        got_audio = True
                        yield audio_bytes, [], []
                except Exception as fb_err:
                    logger.error(f"[TTS] OpenAI TTS fallback failed: {fb_err}")
            if not got_audio:
                try:
                    import io
                    from gtts import gTTS # type: ignore
                    lang = detect_text_language(clean_text)
                    gtts_lang = "ru" if lang in ("ru", "kk") else "en"
                    logger.warning(f"[TTS] Falling back to free gTTS (lang={gtts_lang})...")
                    def _run_gtts():
                        buf = io.BytesIO()
                        gTTS(clean_text, lang=gtts_lang).write_to_fp(buf)
                        return buf.getvalue()
                    gtts_bytes = await asyncio.wait_for(asyncio.to_thread(_run_gtts), timeout=8.0)
                    if gtts_bytes:
                        yield gtts_bytes, [], []
                except Exception as g_err:
                    logger.error(f"[TTS] gTTS fallback failed: {g_err}")

    async def _generate_edge_stream(self, text: str, voice: Optional[str] = None) -> AsyncGenerator[Tuple[bytes, List[dict]], None]:
        # Auto-detect language if no voice specified
        if not voice:
            lang = detect_text_language(text)
            voice = EDGE_VOICE_MAP.get(lang, self.default_voice)
            logger.info(f"Edge-TTS auto-detected language: {lang}, voice: {voice}")

        max_retries = 2
        # Keep per-attempt timeout tight (6s) so fallback (OpenAI tts-1 / gTTS)
        # triggers quickly if Microsoft throttles this IP.
        ATTEMPT_TIMEOUT = 6.0
        MIN_EDGE_COOLDOWN = 0.6

        async def _attempt(v: str) -> bytes:
            """Single Edge-TTS attempt, returns raw audio bytes or raises."""
            communicate = edge_tts.Communicate(text, v)
            audio_data = b""
            async for chunk in communicate.stream():
                if chunk["type"] == "audio":
                    audio_data += chunk["data"]
            if not audio_data:
                raise RuntimeError("No audio was received. Please verify that your parameters are correct.")
            return audio_data

        # Serialize Edge-TTS WebSocket requests with self._edge_lock and a short cooldown:
        # Microsoft closes back-to-back/concurrent connections with 1006 / NoAudioReceived.
        # Meanwhile server.py's asyncio.Queue keeps LLM token streaming unblocked.
        async with self._edge_lock:
            elapsed = time.monotonic() - self._last_edge_done
            if self._last_edge_done > 0 and elapsed < MIN_EDGE_COOLDOWN:
                await asyncio.sleep(MIN_EDGE_COOLDOWN - elapsed)

            for attempt in range(max_retries):
                try:
                    audio_data = await asyncio.wait_for(_attempt(voice), timeout=ATTEMPT_TIMEOUT)
                    self._last_edge_done = time.monotonic()
                    yield audio_data, []
                    return
                except asyncio.TimeoutError:
                    logger.warning(f"Edge-TTS attempt {attempt + 1}/{max_retries} timed out after {ATTEMPT_TIMEOUT}s")
                    if attempt < max_retries - 1:
                        await asyncio.sleep(0.4)
                except Exception as e:
                    err_msg = str(e)
                    is_transient = (
                        "No audio was received" in err_msg
                        or "1006" in err_msg
                        or "closed the connection" in err_msg
                        or "403" in err_msg
                        or "Invalid response status" in err_msg
                        or "Handshake" in err_msg
                        or "ConnectionReset" in err_msg
                        or "Connection" in err_msg
                    )
                    if attempt < max_retries - 1 and is_transient:
                        logger.warning(f"Edge-TTS attempt {attempt + 1}/{max_retries} failed ({e}), retrying in 0.40s...")
                        await asyncio.sleep(0.4)
                    else:
                        logger.error(f"Error generating Edge TTS (attempt {attempt + 1}/{max_retries}): {e}")
                        self._last_edge_done = time.monotonic()
                        return  # Give up gracefully — fallback or text-only continues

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
