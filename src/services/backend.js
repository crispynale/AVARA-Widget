import axios from 'axios';
import { AudioService } from './audio';

const isExtension = typeof chrome !== 'undefined' && Boolean(chrome?.runtime?.id);

export function getApiBaseUrl() {
    if (isExtension) {
        return localStorage.getItem('nika_backend_http_url') || 'http://localhost:8080';
    }
    return '';
}

export function getWsBaseUrl() {
    if (isExtension) {
        return localStorage.getItem('nika_backend_ws_url') || 'ws://localhost:8080/ws/chat';
    }
    return (window.location.protocol === 'https:' ? 'wss://' : 'ws://') + window.location.host + '/ws/chat';
}

export const sendAudioForSTT = async (audioBlob, model = 'base', extraData = {}) => {
    if (isExtension) {
        // In extension mode, delegate to background service worker to bypass page CSP & Mixed Content
        const reader = new FileReader();
        const base64Promise = new Promise((resolve, reject) => {
            reader.onloadend = () => {
                const res = reader.result;
                const base64 = typeof res === 'string' ? res.split(',')[1] : '';
                resolve(base64);
            };
            reader.onerror = reject;
            reader.readAsDataURL(audioBlob);
        });

        const audioBase64 = await base64Promise;
        return new Promise((resolve, reject) => {
            chrome.runtime.sendMessage({
                type: 'AVARA_STT',
                audioBase64,
                model,
                extraData,
            }, (response) => {
                if (chrome.runtime.lastError) {
                    reject(new Error(chrome.runtime.lastError.message));
                } else if (response && response.success) {
                    resolve(response.data);
                } else {
                    reject(new Error(response?.error || 'STT failed'));
                }
            });
        });
    }

    const formData = new FormData();
    formData.append('audio', audioBlob, 'recording.wav');
    formData.append('model', model);
    if (extraData.azureRegion) formData.append('azureRegion', extraData.azureRegion);
    if (extraData.azureKey) formData.append('azureKey', extraData.azureKey);

    try {
        const response = await axios.post(`${getApiBaseUrl()}/stt`, formData, {
            headers: {
                'Content-Type': 'multipart/form-data',
            },
        });
        return response.data;
    } catch (error) {
        console.error('Error in STT request:', error);
        throw error;
    }
};

export const fetchTemplates = async () => {
    if (isExtension) {
        return new Promise((resolve) => {
            chrome.runtime.sendMessage({ type: 'AVARA_FETCH_TEMPLATES' }, (response) => {
                resolve(response?.data || {});
            });
        });
    }
    try {
        const response = await axios.get(`${getApiBaseUrl()}/api/templates`);
        return response.data;
    } catch (error) {
        console.error('Error fetching templates:', error);
        return {};
    }
};

export const saveTemplates = async (templatesData) => {
    if (isExtension) {
        return new Promise((resolve, reject) => {
            chrome.runtime.sendMessage({ type: 'AVARA_SAVE_TEMPLATES', data: templatesData }, (response) => {
                if (response?.success) resolve(response.data);
                else reject(new Error(response?.error || 'Failed saving templates'));
            });
        });
    }
    try {
        const response = await axios.post(`${getApiBaseUrl()}/api/templates`, templatesData);
        return response.data;
    } catch (error) {
        console.error('Error saving templates:', error);
        throw error;
    }
};

// Full duplex WebSocket / Extension Bridge class
export class ChatWebSocket {
    constructor(onStatus, onToken, onEmotion, onAudioBlob, onSyncMessages = null, onReadyChange = null, onSyncOpen = null) {
        this.onStatus = onStatus;
        this.onToken = onToken;
        this.onEmotion = onEmotion;
        this.onAudioBlob = onAudioBlob;
        this.onSyncMessages = onSyncMessages;
        this.onReadyChange = onReadyChange;
        this.onSyncOpen = onSyncOpen;
        this._pendingQuery = null;
        this.isReady = false;
        this._isClosed = false;
        this._extensionHeartbeatTimer = null;
        this._bridgeReconnectTimer = null;
        this._isPageCached = false;
        this._onExtensionPageHide = (event) => {
            if (!event.persisted || this._isClosed) return;
            this._isPageCached = true;
            if (this._bridgeReconnectTimer) {
                clearTimeout(this._bridgeReconnectTimer);
                this._bridgeReconnectTimer = null;
            }
            this._stopExtensionHeartbeat();
            const port = this.port;
            this.port = null;
            if (port) {
                try { port.disconnect(); } catch {}
            }
        };
        this._onExtensionPageShow = (event) => {
            if (!event.persisted || this._isClosed) return;
            this._isPageCached = false;
            if (this.port) return;
            if (this._bridgeReconnectTimer) {
                clearTimeout(this._bridgeReconnectTimer);
                this._bridgeReconnectTimer = null;
            }
            console.info('[AVARA Bridge] Page restored from back/forward cache; reconnecting.');
            this._connectExtensionBridge();
        };

        if (isExtension) {
            window.addEventListener('pagehide', this._onExtensionPageHide);
            window.addEventListener('pageshow', this._onExtensionPageShow);
            this._connectExtensionBridge();
        } else {
            this._connectDirectWs();
        }
    }

    _handleData(data) {
        if (!data) return;
        const isPro = data.isProactive || false;
        if (data.type === 'audio_skip') {
            const trace = { requestId: data.requestId, seq: data.seq };
            console.warn('[TTS_TRACE]', trace, 'event=client_audio_skip', data.reason || 'synthesis failed');
            if (data.defenseNotice && this.onStatus) {
                this.onStatus(data.defenseNotice);
            }
            AudioService.skipTTS(trace);
        } else if (data.type === 'audio_done') {
            AudioService.finishTTSSequence(data.requestId, data.lastSeq);
        } else if (data.type === 'audio_with_visemes' || data.type === 'audio_chunk') {
            const binary = atob(data.audio);
            const array = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) array[i] = binary.charCodeAt(i);
            const blob = new Blob([array], { type: 'audio/mpeg' });
            const trace = {
                requestId: data.requestId,
                seq: data.seq ?? data.sentenceIndex,
                partIndex: data.partIndex ?? 0,
                partCount: data.partCount ?? 1,
                sentenceIndex: data.sentenceIndex,
                serverSentAtMs: data.serverSentAtMs,
                receivedAtMs: Date.now(),
                receivedPerfMs: performance.now(),
            };
            const transportMs = Number.isFinite(trace.serverSentAtMs)
                ? trace.receivedAtMs - trace.serverSentAtMs
                : null;
            console.info(
                '[TTS_TRACE]', trace, 'event=client_audio_received',
                'bytes=' + blob.size, 'transport_ms=' + (transportMs ?? 'n/a'),
            );
            if (this.onAudioBlob) this.onAudioBlob(blob, data.visemes || [], data.blendshapeGroups || [], trace);
        } else if (data.type === 'status' && this.onStatus) {
            this.onStatus(data.status, isPro);
        } else if (data.type === 'token' && this.onToken) {
            this.onToken(data.text, false, isPro);
        } else if (data.type === 'text_replace' && this.onToken) {
            this.onToken(data.text, true, isPro);
        } else if (data.type === 'emotion' && this.onEmotion) {
            this.onEmotion(data.name, isPro);
        } else if (data.type === 'history_cleared' && this.onSyncMessages) {
            this.onSyncMessages([]);
        }
    }

    _connectExtensionBridge() {
        try {
            this.port = chrome.runtime.connect({ name: 'avara-bridge' });
            this._startExtensionHeartbeat();

            this.port.onMessage.addListener((msg) => {
                if (this._isClosed || this._isPageCached) return;

                if (msg.type === 'SYNC_STATE') {
                    this.isReady = Boolean(msg.isReady);
                    if (this.onReadyChange) this.onReadyChange(this.isReady);
                    if (this.onStatus && msg.status) this.onStatus(msg.status);
                    if (this.onSyncMessages && Array.isArray(msg.messages) && msg.messages.length > 0) {
                        this.onSyncMessages(msg.messages);
                    }
                    if (this.onSyncOpen && typeof msg.isOpen === 'boolean') {
                        this.onSyncOpen(msg.isOpen);
                    }
                } else if (msg.type === 'SET_OPEN') {
                    if (this.onSyncOpen && typeof msg.isOpen === 'boolean') {
                        this.onSyncOpen(msg.isOpen);
                    }
                } else if (msg.type === 'WS_READY') {
                    this.isReady = Boolean(msg.isReady);
                    if (this.onReadyChange) this.onReadyChange(this.isReady);
                } else if (msg.type === 'SYNC_MESSAGES') {
                    if (this.onSyncMessages && Array.isArray(msg.messages)) {
                        this.onSyncMessages(msg.messages);
                    }
                } else if (msg.type === 'TOKEN_STREAM') {
                    if (this.onToken) {
                        this.onToken(msg.token, false, false, msg.queryId);
                    }
                } else if (msg.type === 'TEXT_REPLACE') {
                    if (this.onToken) {
                        this.onToken(msg.text, true, false, msg.queryId);
                    }
                } else if (msg.type === 'WS_EVENT') {
                    this._handleData(msg.data);
                }
            });

            const port = this.port;
            port.onDisconnect.addListener(() => {
                this._stopExtensionHeartbeat();
                if (this.port === port) this.port = null;
                if (this._isClosed || this._isPageCached) return;
                this.isReady = false;
                if (this.onReadyChange) this.onReadyChange(false);
                if (chrome?.runtime?.id) {
                    if (this._bridgeReconnectTimer) clearTimeout(this._bridgeReconnectTimer);
                    this._bridgeReconnectTimer = setTimeout(() => {
                        this._bridgeReconnectTimer = null;
                        if (!this._isClosed && chrome?.runtime?.id) this._connectExtensionBridge();
                    }, 3000);
                }
            });
        } catch (err) {
            if (chrome?.runtime?.id) {
                console.warn('[AVARA Bridge] Port connection waiting for extension:', err?.message || err);
            }
        }
    }

    _startExtensionHeartbeat() {
        this._stopExtensionHeartbeat();
        const sendKeepalive = () => {
            if (this._isClosed || !this.port) return;
            try {
                this.port.postMessage({ action: 'KEEPALIVE', sentAt: Date.now() });
            } catch {}
        };
        sendKeepalive();
        this._extensionHeartbeatTimer = setInterval(sendKeepalive, 15000);
    }

    _stopExtensionHeartbeat() {
        if (this._extensionHeartbeatTimer) {
            clearInterval(this._extensionHeartbeatTimer);
            this._extensionHeartbeatTimer = null;
        }
    }

    _connectDirectWs() {
        const url = getWsBaseUrl();
        this.ws = new WebSocket(url);

        this.ws.onopen = () => {
            this.isReady = true;
            if (this.onReadyChange) this.onReadyChange(true);
            if (this._pendingQuery) {
                const { text, settings, isProactive, imageB64, queryId } = this._pendingQuery;
                this._pendingQuery = null;
                this.sendQuery(text, settings, isProactive, imageB64, queryId);
            }
        };

        this.ws.onmessage = async (event) => {
            if (event.data instanceof Blob) {
                if (this.onAudioBlob) this.onAudioBlob(event.data, [], []);
                return;
            }
            try {
                const data = JSON.parse(event.data);
                this._handleData(data);
            } catch (err) {
                console.error("Error parsing WS message:", err);
            }
        };

        this.ws.onclose = () => {
            if (this._isClosed) return;
            this.isReady = false;
            if (this.onReadyChange) this.onReadyChange(false);
            this._reconnectTimer = setTimeout(() => {
                if (!this._isClosed) this._connectDirectWs();
            }, 3000);
        };

        this.ws.onerror = () => {
            console.warn('[AVARA] Direct WebSocket connection failed (' + url + '). Is the backend running on localhost:8080?');
        };
    }

    isConnected() {
        if (isExtension) return this.isReady;
        return this.ws && this.ws.readyState === WebSocket.OPEN;
    }

    sendQuery(text, settings, isProactive = false, imageB64 = null, queryId = null) {
        if (isExtension) {
            if (this.port) {
                this.port.postMessage({
                    action: 'QUERY',
                    text,
                    settings,
                    isProactive,
                    imageB64: imageB64 || null,
                    queryId: queryId || `nika-${Date.now()}`
                });
            }
            return;
        }

        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify({
                type: 'query',
                text: text,
                settings: settings,
                is_proactive: isProactive,
                image_b64: imageB64 || null,
            }));
        } else {
            console.warn('[WS] Not ready, queuing message for when connected:', text.slice(0, 40));
            this._pendingQuery = { text, settings, isProactive, imageB64, queryId };
        }
    }

    sendInterrupt() {
        if (isExtension) {
            this.port?.postMessage({ action: 'INTERRUPT' });
        } else if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify({ type: 'interrupt' }));
        }
        AudioService.stopAllTTS();
    }

    sendReset() {
        if (isExtension) {
            this.port?.postMessage({ action: 'RESET' });
        } else if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify({ type: 'clear_history' }));
        }
    }

    sendSetOpen(isOpen) {
        if (isExtension && this.port) {
            this.port.postMessage({ action: 'SET_OPEN', isOpen: Boolean(isOpen) });
        }
    }

    close() {
        this._isClosed = true;
        if (this._bridgeReconnectTimer) clearTimeout(this._bridgeReconnectTimer);
        this._bridgeReconnectTimer = null;
        if (isExtension && this._onExtensionPageShow) {
            window.removeEventListener('pagehide', this._onExtensionPageHide);
            window.removeEventListener('pageshow', this._onExtensionPageShow);
        }
        this._stopExtensionHeartbeat();
        if (this._reconnectTimer) clearTimeout(this._reconnectTimer);
        if (this.port) {
            try { this.port.disconnect(); } catch {}
        }
        if (this.ws) {
            this.ws.onclose = null;
            try { this.ws.close(); } catch {}
        }
    }
}
