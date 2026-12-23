import { HeadAudioService } from './HeadAudioService';

export class AudioService {
    static sharedCtx = null;
    static sharedAnalyser = null;
    static activeSourceNode = null;
    static sharedRafId = null;
    
    static decodedQueue = [];
    static sequenceStates = new Map();
    static finishedSequences = new Map();
    static pendingRequests = 0;
    static nextStartTime = 0;
    static isPlaybackRunning = false;
    static currentTTSVolume = 0;
    static currentMicVolume = 0;
    static currentVisemeId = -1;
    static currentBlendshapeGroups = [];
    static currentVisemesTimeline = []; // Полный таймлайн viseme ID по офсетам (ms) для time-lookup в Avatar.jsx
    static blendshapesStartTime = 0;
    static visemesTimers = [];
    static visemesLogged = 0;
    
    // PTT (Push-to-Talk) static fields
    static pttRecorder = null;
    static pttChunks = [];
    static pttStream = null;
    static pttAnalyser = null;
    static pttRafId = null;
    
    // --- Глобальный Микрофон ---
    static globalHardwareStream = null;
    static globalMicStream = null; // Синтетический поток для записи/VAD
    static globalAnalyzerCtx = null;
    static globalAnalyser = null;
    static globalRafId = null;

    constructor(onSpeechComplete, onSpeechStart, onVolume) {
        this.onSpeechComplete = onSpeechComplete;
        this.onSpeechStart = onSpeechStart;
        this.onVolume = onVolume;
        this.myvad = null;
    }

    /**
     * UNLOCK AUDIO for mobile browsers.
     * Initializes the Web Audio engine. 
     * Essential to call this on a USER GESTURE (click).
     */
    static async unlockAudio() {
        if (this.sharedCtx && this.sharedCtx.state === 'running') {
            return;
        }
        if (!this.sharedCtx) {
            console.log("[Audio] Initializing Web Audio Context...");
            const AudioContextClass = window.AudioContext || window.webkitAudioContext;
            this.sharedCtx = new AudioContextClass();
            this.sharedAnalyser = this.sharedCtx.createAnalyser();
            this.sharedAnalyser.smoothingTimeConstant = 0.15;
            this.sharedAnalyser.connect(this.sharedCtx.destination);
            
            // Initialize HeadAudio Service
            await HeadAudioService.init(this.sharedCtx);
        }

        if (this.sharedCtx.state === 'suspended') {
            await this.sharedCtx.resume();
        }

        // Prime the engine with a silent buffer
        const buffer = this.sharedCtx.createBuffer(1, 1, 22050);
        const source = this.sharedCtx.createBufferSource();
        source.buffer = buffer;
        source.connect(this.sharedCtx.destination);
        source.start(0);

        console.log("[Audio] Engine status:", this.sharedCtx.state);
    }

    /**
     * Инициализирует глобальный микрофон.
     * Забирает аппаратный микрофон, пропускает его через анализатор громкости,
     * и отдает безопасный синтетический поток (MediaStreamDestination), 
     * чтобы обойти баги Chrome при шаринге микрофона между AudioContext'ами.
     */
    static async initGlobalMic() {
        if (this.globalMicStream) return this.globalMicStream;
        
        try {
            console.log("[AudioService] Requesting hardware mic...");
            this.globalHardwareStream = await navigator.mediaDevices.getUserMedia({ 
                audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } 
            });
            
            this.globalAnalyzerCtx = new (window.AudioContext || window.webkitAudioContext)();
            if (this.globalAnalyzerCtx.state === 'suspended') {
                this.globalAnalyzerCtx.resume().catch(console.error);
            }
            
            const source = this.globalAnalyzerCtx.createMediaStreamSource(this.globalHardwareStream);
            this.globalAnalyser = this.globalAnalyzerCtx.createAnalyser();
            this.globalAnalyser.fftSize = 256;
            
            const destination = this.globalAnalyzerCtx.createMediaStreamDestination();
            const dummyGain = this.globalAnalyzerCtx.createGain();
            dummyGain.gain.value = 0;
            
            source.connect(this.globalAnalyser);
            this.globalAnalyser.connect(destination);
            this.globalAnalyser.connect(dummyGain);
            dummyGain.connect(this.globalAnalyzerCtx.destination);
            
            this.globalMicStream = destination.stream;
            
            const updateVolume = () => {
                if (!this.globalAnalyser) return;
                const dataArray = new Uint8Array(this.globalAnalyser.frequencyBinCount);
                this.globalAnalyser.getByteFrequencyData(dataArray);
                let sum = 0;
                for (let i = 0; i < dataArray.length; i++) sum += dataArray[i];
                const average = sum / dataArray.length;
                AudioService.currentMicVolume = Math.min(average / 80, 1);
                this.globalRafId = requestAnimationFrame(updateVolume);
            };
            updateVolume();
            
            return this.globalMicStream;
        } catch (e) {
            console.error("[AudioService] Mic access denied", e);
            throw e;
        }
    }

    static closeGlobalMic() {
        if (this.globalRafId) {
            cancelAnimationFrame(this.globalRafId);
            this.globalRafId = null;
        }
        if (this.globalAnalyser) {
            this.globalAnalyser.disconnect();
            this.globalAnalyser = null;
        }
        if (this.globalAnalyzerCtx) {
            this.globalAnalyzerCtx.close().catch(() => {});
            this.globalAnalyzerCtx = null;
        }
        if (this.globalHardwareStream) {
            this.globalHardwareStream.getTracks().forEach(t => t.stop());
            this.globalHardwareStream = null;
        }
        this.globalMicStream = null;
        AudioService.currentMicVolume = 0;
    }

    async startListening() {
        try {
            console.log("[AudioService] Starting VAD...");
            await AudioService.initGlobalMic();

            const vadLib = window.vad;
            if (!vadLib || !vadLib.MicVAD) return;

            if (window.ort) {
                window.ort.env.wasm.wasmPaths = "/vad/";
            }

            const hardwareStream = AudioService.globalHardwareStream;

            this.myvad = await vadLib.MicVAD.new({
                stream: hardwareStream,
                startOnLoad: true,
                model: "v5",
                modelURL: "/vad/silero_vad_v5.onnx",
                workletURL: "/vad/vad.worklet.bundle.min.js",
                onSpeechStart: () => {
                    if (this.onSpeechStart) this.onSpeechStart();
                },
                onSpeechEnd: (audio) => {
                    const wavBuffer = vadLib.utils.encodeWAV(audio);
                    const blob = new Blob([wavBuffer], { type: "audio/wav" });
                    if (this.onSpeechComplete) this.onSpeechComplete(blob);
                },
                onFrameProcessed: (probabilities) => {
                    // Анимация громкости теперь управляется глобально в initGlobalMic!
                },
            });
        } catch (err) {
            console.error("[AudioService] Mic error:", err);
            alert("Microphone error: " + (err.message || "Permissions denied"));
        }
    }

    stopListening() {
        if (this.myvad) {
            this.myvad.pause();
            this.myvad = null;
        }
        AudioService.closeGlobalMic();
    }

    pauseListening() {
        if (this.myvad) {
            console.log("[AudioService] Pausing listener...");
            this.myvad.pause();
        }
    }

    resumeListening() {
        if (this.myvad) {
            console.log("[AudioService] Resuming listener...");
            this.myvad.start();
        }
    }

    static async startPTTRecording() {
        try {
            console.log('[PTT] Requesting mic for PTT...');
            await this.initGlobalMic();
            
            const hardwareStream = this.globalHardwareStream;
            
            this.pttChunks = [];
            // Используем opus если поддерживается (он эффективнее)
            this.pttRecorder = new MediaRecorder(hardwareStream, {
                mimeType: MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
                    ? 'audio/webm;codecs=opus'
                    : 'audio/webm'
            });
            
            this.pttRecorder.ondataavailable = (e) => {
                if (e.data.size > 0) this.pttChunks.push(e.data);
            };
            
            this.pttRecorder.start(100); // chunk каждые 100мс
            
            console.log('[PTT] Recording started with global analyzer');
            return true;
        } catch (err) {
            console.error('[PTT] Failed to start PTT:', err);
            return false;
        }
    }

    static stopPTTRecording(keepMicOpen = false) {
        return new Promise((resolve) => {
            if (!this.pttRecorder || this.pttRecorder.state === 'inactive') {
                resolve(null);
                return;
            }
            
            this.pttRecorder.onstop = async () => {
                const webmBlob = new Blob(this.pttChunks, {
                    type: this.pttRecorder.mimeType || 'audio/webm'
                });
                this.pttChunks = [];
                
                this.pttStream = null;
                this.pttRecorder = null;
                
                if (!keepMicOpen) {
                    this.closeGlobalMic();
                }
                
                if (webmBlob.size < 1000) {
                    resolve(null);
                    return;
                }
                
                // Конвертировать webm → WAV через Web Audio API (Azure STT требует WAV PCM)
                try {
                    const wavBlob = await AudioService._webmToWav(webmBlob);
                    console.log('[PTT] WAV blob size:', wavBlob.size);
                    resolve(wavBlob);
                } catch (err) {
                    console.error('[PTT] WAV conversion failed:', err);
                    resolve(null);
                }
            };
            
            this.pttRecorder.stop();
        });
    }

    /**
     * Конвертация webm/opus (MediaRecorder) → WAV (16-bit PCM mono)
     * Использует Web Audio API для декодирования и ручную сборку WAV заголовка.
     */
    static async _webmToWav(webmBlob) {
        const arrayBuffer = await webmBlob.arrayBuffer();
        
        // Декодировать webm через Web Audio API
        const audioCtx = this.sharedCtx || new AudioContext();
        const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
        
        // Взять первый канал (моно достаточно для STT)
        const channelData = audioBuffer.getChannelData(0);
        const sampleRate = audioBuffer.sampleRate;
        
        // Если нужна передискретизация до 16000 Hz (оптимум для Azure STT)
        let samples = channelData;
        let targetRate = sampleRate;
        
        if (sampleRate !== 16000) {
            const ratio = sampleRate / 16000;
            const newLength = Math.round(channelData.length / ratio);
            samples = new Float32Array(newLength);
            for (let i = 0; i < newLength; i++) {
                const srcIdx = Math.min(Math.floor(i * ratio), channelData.length - 1);
                samples[i] = channelData[srcIdx];
            }
            targetRate = 16000;
        }
        
        // Конвертировать Float32 [-1,1] → Int16 PCM
        const pcm = new Int16Array(samples.length);
        for (let i = 0; i < samples.length; i++) {
            const s = Math.max(-1, Math.min(1, samples[i]));
            pcm[i] = s < 0 ? s * 32768 : s * 32767;
        }
        
        // Собрать WAV файл с заголовком
        const wavBuffer = AudioService._buildWavBuffer(pcm, targetRate);
        return new Blob([wavBuffer], { type: 'audio/wav' });
    }

    /**
     * Формирует WAV заголовок (44 байта) + PCM данные
     */
    static _buildWavBuffer(pcmData, sampleRate) {
        const numChannels = 1;
        const bitsPerSample = 16;
        const byteRate = sampleRate * numChannels * bitsPerSample / 8;
        const blockAlign = numChannels * bitsPerSample / 8;
        const dataSize = pcmData.length * 2; // Int16 = 2 байта
        const buffer = new ArrayBuffer(44 + dataSize);
        const view = new DataView(buffer);
        
        const writeStr = (offset, str) => {
            for (let i = 0; i < str.length; i++) {
                view.setUint8(offset + i, str.charCodeAt(i));
            }
        };
        
        writeStr(0, 'RIFF');
        view.setUint32(4, 36 + dataSize, true);
        writeStr(8, 'WAVE');
        writeStr(12, 'fmt ');
        view.setUint32(16, 16, true);           // chunk size
        view.setUint16(20, 1, true);            // PCM format
        view.setUint16(22, numChannels, true);
        view.setUint32(24, sampleRate, true);
        view.setUint32(28, byteRate, true);
        view.setUint16(32, blockAlign, true);
        view.setUint16(34, bitsPerSample, true);
        writeStr(36, 'data');
        view.setUint32(40, dataSize, true);
        
        // Запись PCM данных
        const pcmOffset = 44;
        for (let i = 0; i < pcmData.length; i++) {
            view.setInt16(pcmOffset + i * 2, pcmData[i], true);
        }
        
        return buffer;
    }

    static isPlaying() {
        return this.isPlaybackRunning || this.activeSourceNode !== null || (this.decodedQueue && this.decodedQueue.length > 0) || (this.pendingRequests > 0);
    }

    static stopAllTTS() {
        this.decodedQueue = [];
        this.sequenceStates.clear();
        this.finishedSequences.clear();
        this.pendingRequests = 0;
        this.nextStartTime = 0;
        this.visemesTimers.forEach(clearTimeout);
        this.visemesTimers = [];
        this.currentVisemeId = -1;
        this.currentBlendshapeGroups = [];
        this.currentVisemesTimeline = []; // Сброс таймлайна viseme при остановке TTS
        this.blendshapesStartTime = 0;
        if (this.activeSourceNode) {
            try {
                this.activeSourceNode.onended = null;
                this.activeSourceNode.stop();
            } catch (e) { }
            this.activeSourceNode = null;
        }
        this.isPlaybackRunning = false;
        this.currentTTSVolume = 0;
        HeadAudioService.stop();
        if (this.sharedRafId) cancelAnimationFrame(this.sharedRafId);
    }

    static async playTTS(audioData, onUpdateVolume, visemes = [], blendshapeGroups = [], trace = {}) {
        AudioService.pendingRequests = (AudioService.pendingRequests || 0) + 1;
        return new Promise(async (resolve, reject) => {
            try {
                if (!this.sharedCtx || this.sharedCtx.state !== 'running') {
                    await this.unlockAudio();
                }
                if (!HeadAudioService.initialized) {
                    await HeadAudioService.init(this.sharedCtx);
                }
                let arrayBuffer;
                if (audioData instanceof ArrayBuffer) {
                    arrayBuffer = audioData;
                } else if (audioData?.buffer instanceof ArrayBuffer) {
                    arrayBuffer = audioData.buffer;
                } else if (audioData instanceof Blob) {
                    arrayBuffer = await audioData.arrayBuffer();
                } else if (typeof audioData === 'string') {
                    const response = await fetch(audioData);
                    arrayBuffer = await response.arrayBuffer();
                } else {
                    throw new Error('Unsupported audio data format');
                }
                const decodedBuffer = await this.sharedCtx.decodeAudioData(arrayBuffer);
                const audioBuffer = this._trimSilence(decodedBuffer);
                const queuedAt = performance.now();
                const item = {
                    buffer: audioBuffer,
                    onUpdateVolume,
                    resolve: () => {
                        AudioService.pendingRequests = Math.max(0, (AudioService.pendingRequests || 1) - 1);
                        if (AudioService.pendingRequests === 0 && AudioService.decodedQueue.length === 0 && !AudioService.activeSourceNode) {
                            AudioService.isPlaybackRunning = false;
                        }
                        if (resolve) resolve();
                    },
                    visemes,
                    blendshapeGroups,
                    trace,
                    queuedAt,
                };
                this._enqueueDecoded(item);
                console.info(
                    '[TTS_TRACE]', trace, 'event=client_audio_decoded',
                    'decode_ms=' + (queuedAt - (trace.receivedPerfMs ?? queuedAt)).toFixed(1),
                    'queue_depth=' + this.decodedQueue.length,
                );
                this._startPlaybackIfNeeded();
            } catch (err) {
                AudioService.pendingRequests = Math.max(0, (AudioService.pendingRequests || 1) - 1);
                if (trace?.requestId && Number.isInteger(trace?.seq)) {
                    this.skipTTS(trace);
                }
                if (AudioService.pendingRequests === 0 && AudioService.decodedQueue.length === 0 && !AudioService.activeSourceNode) {
                    AudioService.isPlaybackRunning = false;
                }
                console.error("[Audio] playTTS failed:", err);
                reject(err);
            }
        });
    }

    /**
     * Trims leading/trailing MP3 encoder silence from Edge-TTS chunks so sentences
     * flow naturally without ~350-500ms artificial gaps between chunks.
     */
    static _trimSilence(audioBuffer, threshold = 0.004, leadPadMs = 20, tailPadMs = 65, fadeMs = 5) {
        try {
            if (!audioBuffer || !this.sharedCtx || audioBuffer.length < 256) return audioBuffer;
            const sr = audioBuffer.sampleRate;
            const ch0 = audioBuffer.getChannelData(0);
            const len = ch0.length;

            let start = 0;
            while (start < len && Math.abs(ch0[start]) < threshold) start++;
            if (start >= len) return audioBuffer; // pure silence, leave untouched

            let end = len - 1;
            while (end > start && Math.abs(ch0[end]) < threshold) end--;

            const leadSamples = Math.round((leadPadMs / 1000) * sr);
            const tailSamples = Math.round((tailPadMs / 1000) * sr);
            const trimStart = Math.max(0, start - leadSamples);
            const trimEnd = Math.min(len, end + 1 + tailSamples);
            const newLen = trimEnd - trimStart;

            // Only allocate a trimmed buffer if we actually save at least 40ms
            if (newLen <= 0 || len - newLen < Math.round(0.04 * sr)) {
                return audioBuffer;
            }

            const numChannels = audioBuffer.numberOfChannels;
            const trimmed = this.sharedCtx.createBuffer(numChannels, newLen, sr);
            const fadeSamples = Math.min(Math.round((fadeMs / 1000) * sr), Math.floor(newLen / 4));

            for (let c = 0; c < numChannels; c++) {
                const src = audioBuffer.getChannelData(c);
                const dst = trimmed.getChannelData(c);
                dst.set(src.subarray(trimStart, trimEnd));
                for (let i = 0; i < fadeSamples; i++) {
                    const g = i / fadeSamples;
                    dst[i] *= g;
                    dst[newLen - 1 - i] *= g;
                }
            }
            return trimmed;
        } catch {
            return audioBuffer;
        }
    }

    static _enqueueDecoded(item) {
        const { requestId, seq } = item.trace || {};
        if (!requestId || !Number.isInteger(seq)) {
            this.decodedQueue.push(item);
            return;
        }
        const partIndex = Number.isInteger(item.trace.partIndex) ? item.trace.partIndex : 0;
        const partCount = Number.isInteger(item.trace.partCount) ? Math.max(1, item.trace.partCount) : 1;
        let state = this.sequenceStates.get(requestId);
        if (!state) {
            state = { nextSeq: 1, pending: new Map(), skipped: new Set(), partCounts: new Map(), nextPart: new Map(), lastSeq: null };
            if (this.finishedSequences.has(requestId)) {
                state.lastSeq = this.finishedSequences.get(requestId);
                this.finishedSequences.delete(requestId);
            }
            this.sequenceStates.set(requestId, state);
        }
        let parts = state.pending.get(seq);
        if (!parts) {
            parts = new Map();
            state.pending.set(seq, parts);
        }
        parts.set(partIndex, item);
        state.partCounts.set(seq, partCount);
        this._flushSequence(requestId, state);
    }

    static _flushSequence(requestId, state) {
        while (true) {
            if (state.skipped.delete(state.nextSeq)) {
                state.pending.delete(state.nextSeq);
                state.partCounts.delete(state.nextSeq);
                state.nextPart.delete(state.nextSeq);
                state.nextSeq += 1;
                continue;
            }
            const seqParts = state.pending.get(state.nextSeq);
            if (!seqParts) break;
            const expectedParts = state.partCounts.get(state.nextSeq) || 1;
            let nextPart = state.nextPart.get(state.nextSeq) || 0;
            while (seqParts.has(nextPart)) {
                this.decodedQueue.push(seqParts.get(nextPart));
                seqParts.delete(nextPart);
                nextPart += 1;
            }
            if (nextPart < expectedParts) {
                state.nextPart.set(state.nextSeq, nextPart);
                break;
            }
            state.pending.delete(state.nextSeq);
            state.partCounts.delete(state.nextSeq);
            state.nextPart.delete(state.nextSeq);
            state.nextSeq += 1;
        }
        if (state.lastSeq !== null && state.nextSeq > state.lastSeq && state.pending.size === 0) {
            this.sequenceStates.delete(requestId);
        }
    }

    static skipTTS(trace = {}) {
        const { requestId, seq } = trace;
        if (!requestId || !Number.isInteger(seq)) return;
        let state = this.sequenceStates.get(requestId);
        if (!state) {
            state = { nextSeq: 1, pending: new Map(), skipped: new Set(), partCounts: new Map(), nextPart: new Map(), lastSeq: null };
            this.sequenceStates.set(requestId, state);
        }
        state.skipped.add(seq);
        this._flushSequence(requestId, state);
        this._startPlaybackIfNeeded();
    }

    static finishTTSSequence(requestId, lastSeq) {
        if (!requestId) return;
        const state = this.sequenceStates.get(requestId);
        const sequenceEnd = Number.isInteger(lastSeq) ? lastSeq : 0;
        if (!state) {
            if (sequenceEnd > 0) this.finishedSequences.set(requestId, sequenceEnd);
            return;
        }
        state.lastSeq = sequenceEnd;
        this._flushSequence(requestId, state);
    }

    static _startPlaybackIfNeeded() {
        if (!this.isPlaybackRunning && this.decodedQueue.length > 0) this._playbackLoop();
    }

    static _playbackLoop() {
        if (this.decodedQueue.length === 0) {
            this.isPlaybackRunning = false;
            // Delay zeroing nextStartTime to allow for network jitter in streaming
            setTimeout(() => { 
                if (!this.isPlaybackRunning && this.decodedQueue.length === 0) {
                    this.nextStartTime = 0; 
                }
            }, 1000);
            return;
        }

        this.isPlaybackRunning = true;
        const item = this.decodedQueue.shift();
        const { buffer, onUpdateVolume, resolve, visemes, blendshapeGroups, trace = {}, queuedAt = performance.now() } = item;
        const chunkId = Date.now() + Math.random();

        const now = this.sharedCtx.currentTime;
        const startTime = Math.max(now, this.nextStartTime);
        const startDelayMs = (startTime - now) * 1000;
        console.info('[TTS_TRACE]', trace, 'event=client_playback_scheduled', 'queue_wait_ms=' + (performance.now() - queuedAt).toFixed(1), 'scheduled_delay_ms=' + startDelayMs.toFixed(1), 'duration_s=' + buffer.duration.toFixed(2));

        // Sync BlendShapes и viseme timeline строго к расписанию AudioContext
        setTimeout(() => {
            AudioService.currentChunkId = chunkId;
            AudioService.currentBlendshapeGroups = blendshapeGroups || [];
            // Сохраняем полный timeline для time-based lookup в Avatar.jsx (казахский kk-KZ и др.)
            // Visemes уже отсортированы по audioOffsetMs (сервер сортирует по audio_offset)
            AudioService.currentVisemesTimeline = visemes || [];
            if (visemes?.length > 0) {
                console.log('[KZ RECV] visemes received:', visemes.length, visemes[0]);
            }
        }, startDelayMs);
        
        if (visemes && visemes.length > 0) {
            visemes.forEach(v => {
                const timer = setTimeout(() => {
                    AudioService.currentVisemeId = v.visemeId;
                }, startDelayMs + v.audioOffsetMs);
                AudioService.visemesTimers.push(timer);
            });
        }
        
        const sourceNode = this.sharedCtx.createBufferSource();
        sourceNode.buffer = buffer;
        sourceNode.connect(this.sharedAnalyser);
        
        // Connect to HeadAudio for real-time lipsync
        // connectSource handles delayed connection if not yet initialized
        HeadAudioService.init(this.sharedCtx);
        HeadAudioService.setActive(true);
        HeadAudioService.connectSource(sourceNode);
        
        this.activeSourceNode = sourceNode;

        const tick = () => {
            if (!this.activeSourceNode) {
                AudioService.currentTTSVolume = 0;
                onUpdateVolume(0);
                return;
            }
            const arr = new Uint8Array(this.sharedAnalyser.frequencyBinCount);
            this.sharedAnalyser.getByteFrequencyData(arr);
            let sum = 0;
            for (let i = 0; i < arr.length; i++) sum += arr[i];
            const vol = Math.min(sum / arr.length / 128, 1);
            AudioService.currentTTSVolume = vol;
            onUpdateVolume(vol);
            this.sharedRafId = requestAnimationFrame(tick);
        };

        sourceNode.onended = () => {
            console.info('[TTS_TRACE]', trace, 'event=client_playback_ended', 'duration_s=' + buffer.duration.toFixed(2));
            if (this.sharedRafId) cancelAnimationFrame(this.sharedRafId);
            AudioService.currentTTSVolume = 0;
            onUpdateVolume(0);
            this.activeSourceNode = null;
            
            // If no more chunks in queue and no pending requests, mark as not running
            if (this.decodedQueue.length === 0 && (!this.pendingRequests || this.pendingRequests <= 1)) {
                this.isPlaybackRunning = false;
                AudioService.currentBlendshapeGroups = [];
                AudioService.currentVisemesTimeline = [];
                AudioService.currentVisemeId = 0;
                HeadAudioService.setActive(false);
            }

            if (resolve) resolve();
            this._playbackLoop();
        };

        AudioService.currentChunkId = chunkId;
        AudioService.currentChunkStartTime = startTime;
        sourceNode.start(startTime);
        setTimeout(() => console.info('[TTS_TRACE]', trace, 'event=client_playback_started', 'actual_delay_ms=' + (performance.now() - queuedAt).toFixed(1)), startDelayMs);

        this.nextStartTime = startTime + buffer.duration;
        tick();
    }
}
