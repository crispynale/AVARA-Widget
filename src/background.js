// AVARA Chrome Extension - Background Service Worker

const BACKEND_WS_URLS = [
  'ws://127.0.0.1:8080/ws/chat',
  'ws://localhost:8080/ws/chat',
];

const BACKEND_HTTP_URLS = [
  'http://127.0.0.1:8080',
  'http://localhost:8080',
];

// On-demand asset base64 cache (populated lazily only when strict page CSP blocks chrome-extension:// fetch)
const assetBase64Cache = new Map();

let candidateIndex = 0;
let backendWs = null;
let isWsReady = false;
let reconnectTimer = null;
let activeAudioPortId = null;
let activeHttpUrl = BACKEND_HTTP_URLS[0];
let lastBackendPingAt = 0;
let lastBackendPongAt = 0;
let pendingQueryPayload = null;

function updateActionBadge(ready) {
  if (!chrome.action) return;
  const suffix = ready ? 'on' : 'off';
  try {
    chrome.action.setBadgeText({ text: '' }).catch(() => {});
    chrome.action.setIcon({
      path: {
        16: `icons/icon16_${suffix}.png`,
        32: `icons/icon32_${suffix}.png`,
        48: `icons/icon48_${suffix}.png`,
      },
    }).catch(() => {});
    chrome.action.setTitle({
      title: ready
        ? 'AVARA — Онлайн (Alt+A)'
        : 'AVARA — Офлайн (запустите бэкенд)',
    }).catch(() => {});
  } catch {}
}

updateActionBadge(false);

const conversationState = {
  messages: [],
  status: 'idle',
  emotion: 'neutral',
  isOpen: true,
};

if (chrome.storage?.local) {
  chrome.storage.local.get(['avara_widget_open'], (res) => {
    if (res && res.avara_widget_open !== undefined) {
      conversationState.isOpen = Boolean(res.avara_widget_open);
    }
  });
}

const connectedPorts = new Map();
let portSeq = 0;

function broadcastToPorts(msg, excludePortId = null) {
  for (const [id, port] of connectedPorts.entries()) {
    if (excludePortId && id === excludePortId) continue;
    try {
      port.postMessage(msg);
    } catch {
      connectedPorts.delete(id);
    }
  }
}

function connectBackendWs() {
  if (backendWs && (backendWs.readyState === WebSocket.CONNECTING || backendWs.readyState === WebSocket.OPEN)) {
    return;
  }

  const currentWsUrl = BACKEND_WS_URLS[candidateIndex];

  try {
    backendWs = new WebSocket(currentWsUrl);

    backendWs.onopen = () => {
      lastBackendPingAt = 0;
      lastBackendPongAt = Date.now();
      console.log(`[AVARA Background] Connected to Python backend on ${currentWsUrl}`);
      isWsReady = true;
      activeHttpUrl = BACKEND_HTTP_URLS[candidateIndex];
      updateActionBadge(true);
      broadcastToPorts({ type: 'WS_READY', isReady: true });
      if (pendingQueryPayload) {
        const queued = pendingQueryPayload;
        pendingQueryPayload = null;
        try {
          backendWs.send(JSON.stringify(queued));
        } catch (err) {
          console.warn('[AVARA Background] Failed to flush queued query:', err);
        }
      }
    };

    backendWs.onmessage = async (event) => {
      try {
        const data = JSON.parse(event.data);

        if (data.type === 'pong') {
          lastBackendPongAt = Date.now();
          return;
        } else if (data.type === 'token') {
          const currentMsgs = conversationState.messages;
          const last = currentMsgs[currentMsgs.length - 1];
          if (last && last.role === 'assistant') {
            last.text = (last.text || '') + (data.text || '');
          }
          broadcastToPorts({
            type: 'TOKEN_STREAM',
            token: data.text,
            queryId: last?.id,
          });
        } else if (data.type === 'text_replace') {
          const currentMsgs = conversationState.messages;
          const last = currentMsgs[currentMsgs.length - 1];
          if (last && last.role === 'assistant') {
            last.text = data.text || '';
          }
          broadcastToPorts({
            type: 'TEXT_REPLACE',
            text: data.text,
            queryId: last?.id,
          });
        } else if (data.type === 'status') {
          conversationState.status = data.status;
          broadcastToPorts({ type: 'WS_EVENT', data });
          if (data.status === 'idle') {
            // Synchronize full messages array when response completes
            broadcastToPorts({
              type: 'SYNC_MESSAGES',
              messages: conversationState.messages,
            });
          }
        } else if (data.type === 'emotion') {
          conversationState.emotion = data.name;
          broadcastToPorts({ type: 'WS_EVENT', data });
        } else if (data.type === 'audio_chunk' || data.type === 'audio_with_visemes') {
          let targetPortId = activeAudioPortId && connectedPorts.has(activeAudioPortId) ? activeAudioPortId : null;
          let targetPort = targetPortId ? connectedPorts.get(targetPortId) : null;
          if (!targetPort) {
            const firstEntry = connectedPorts.entries().next().value;
            if (firstEntry) {
              [targetPortId, targetPort] = firstEntry;
            }
          }
          if (targetPort) {
            try {
              targetPort.postMessage({ type: 'WS_EVENT', data });
            } catch {
              if (targetPortId !== null) connectedPorts.delete(targetPortId);
              if (activeAudioPortId === targetPortId) activeAudioPortId = null;
            }
          }
        } else if (data.type === 'history_cleared') {
          conversationState.messages = [];
          conversationState.status = 'idle';
          broadcastToPorts({ type: 'SYNC_MESSAGES', messages: [] });
          broadcastToPorts({ type: 'WS_EVENT', data });
        } else {
          broadcastToPorts({ type: 'WS_EVENT', data });
        }
      } catch (err) {
        console.error('[AVARA Background] Error parsing WS message:', err);
      }
    };

    backendWs.onclose = (event) => {
      console.warn(`[AVARA Background] Backend WebSocket closed code=${event.code} reason=${event.reason || '(none)'}`);
      isWsReady = false;
      updateActionBadge(false);
      broadcastToPorts({ type: 'WS_READY', isReady: false });
      candidateIndex = (candidateIndex + 1) % BACKEND_WS_URLS.length;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connectBackendWs, 2000);
    };

    backendWs.onerror = () => {
      console.warn(`[AVARA Background] WS connection error on ${currentWsUrl}`);
    };
  } catch (err) {
    console.error('[AVARA Background] Failed to initiate WebSocket:', err);
    candidateIndex = (candidateIndex + 1) % BACKEND_WS_URLS.length;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connectBackendWs, 2000);
  }
}

// Inject content script into all open tabs on startup/reload
async function injectIntoExistingTabs() {
  if (!chrome.scripting || !chrome.tabs) return;
  try {
    const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
    for (const tab of tabs) {
      if (!tab.id || !tab.url) continue;
      if (
        tab.url.startsWith('chrome://') ||
        tab.url.startsWith('chrome-extension://') ||
        tab.url.startsWith('https://chromewebstore.google.com') ||
        tab.url.startsWith('https://chrome.google.com/webstore')
      ) {
        continue;
      }
      chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ['contentScript.js'],
      }).catch(() => {});
    }
  } catch (err) {
    console.warn('[AVARA Background] Could not inject into existing tabs:', err);
  }
}

// Connect on extension startup
connectBackendWs();
injectIntoExistingTabs();

chrome.runtime.onInstalled.addListener(() => {
  console.log('[AVARA] Extension installed successfully.');
  connectBackendWs();
  injectIntoExistingTabs();
});

// Manage long-lived Port connections from tabs
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'avara-bridge') return;

  const portId = ++portSeq;
  connectedPorts.set(portId, port);

  if (!backendWs || backendWs.readyState === WebSocket.CLOSED) {
    connectBackendWs();
  }

  // Send full synced state to newly loaded/refreshed tab
  port.postMessage({
    type: 'SYNC_STATE',
    isReady: isWsReady,
    status: conversationState.status,
    emotion: conversationState.emotion,
    messages: conversationState.messages,
    isOpen: conversationState.isOpen,
  });

  port.onMessage.addListener((msg) => {
    if (msg.action === 'KEEPALIVE') {
      const now = Date.now();
      if (!backendWs || backendWs.readyState === WebSocket.CLOSED) {
        connectBackendWs();
      } else if (backendWs.readyState === WebSocket.OPEN) {
        if (lastBackendPongAt && now - lastBackendPongAt > 45000) {
          console.warn('[AVARA Background] Backend heartbeat timed out; reconnecting.');
          backendWs.close(4000, 'heartbeat timeout');
          return;
        }
        if (now - lastBackendPingAt >= 15000) {
          try {
            backendWs.send(JSON.stringify({ type: 'ping', timestamp: now }));
            lastBackendPingAt = now;
          } catch (err) {
            console.warn('[AVARA Background] Heartbeat send failed:', err?.message || err);
          }
        }
      }
      return;
    }

    if (msg.action === 'QUERY') {
      activeAudioPortId = portId;
      const queryId = msg.queryId || `nika-${Date.now()}`;

      const userMsg = { id: `user-${Date.now()}`, role: 'user', text: msg.text };
      const assistantMsg = { id: queryId, role: 'assistant', text: '' };
      conversationState.messages.push(userMsg, assistantMsg);

      // Immediately sync messages across all tabs so other tabs show the user message in real time
      broadcastToPorts({
        type: 'SYNC_MESSAGES',
        messages: conversationState.messages,
        queryId,
      });

      const wsPayload = {
        type: 'query',
        text: msg.text,
        settings: msg.settings,
        isProactive: msg.isProactive || false,
        is_proactive: msg.isProactive || false,
        image_b64: msg.imageB64 || null,
      };
      if (backendWs && backendWs.readyState === WebSocket.OPEN) {
        backendWs.send(JSON.stringify(wsPayload));
      } else {
        console.warn('[AVARA Background] WS not open, queuing query and reconnecting...');
        pendingQueryPayload = wsPayload;
        connectBackendWs();
      }
    } else if (msg.action === 'INTERRUPT') {
      if (backendWs && backendWs.readyState === WebSocket.OPEN) {
        backendWs.send(JSON.stringify({ type: 'interrupt' }));
      }
      broadcastToPorts({ type: 'WS_EVENT', data: { type: 'interrupt' } });
    } else if (msg.action === 'RESET') {
      conversationState.messages = [];
      conversationState.status = 'idle';
      if (backendWs && backendWs.readyState === WebSocket.OPEN) {
        backendWs.send(JSON.stringify({ type: 'clear_history' }));
      }
      broadcastToPorts({ type: 'SYNC_MESSAGES', messages: [] });
      broadcastToPorts({ type: 'WS_EVENT', data: { type: 'history_cleared' } });
    } else if (msg.action === 'SET_OPEN') {
      conversationState.isOpen = Boolean(msg.isOpen);
      if (chrome.storage?.local) {
        chrome.storage.local.set({ avara_widget_open: conversationState.isOpen }).catch(() => {});
      }
      broadcastToPorts({ type: 'SET_OPEN', isOpen: conversationState.isOpen }, portId);
    }
  });

  port.onDisconnect.addListener(() => {
    connectedPorts.delete(portId);
    if (activeAudioPortId === portId) activeAudioPortId = null;
  });
});

// Listen for action click & keyboard shortcut (Alt+A) to toggle widget on active tab
chrome.action.onClicked.addListener((tab) => {
  if (tab.id) {
    chrome.tabs.sendMessage(tab.id, { type: 'AVARA_TOGGLE_WIDGET' }).catch(() => {});
  }
});

if (chrome.commands?.onCommand) {
  chrome.commands.onCommand.addListener(async (command) => {
    if (command !== 'toggle-widget') return;
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab?.id) {
        chrome.tabs.sendMessage(tab.id, { type: 'AVARA_TOGGLE_WIDGET' }).catch(() => {});
      }
    } catch {}
  });
}

// Single message requests (Assets Base64, STT, Settings, Templates, Screen Capture)
if (chrome.tabs?.onZoomChange) {
  chrome.tabs.onZoomChange.addListener(({ tabId, newZoomFactor }) => {
    chrome.tabs.sendMessage(tabId, { type: 'AVARA_ZOOM_CHANGED', zoom: newZoomFactor }).catch(() => {});
  });
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.type === 'AVARA_GET_ZOOM') {
    const tabId = sender?.tab?.id;
    if (tabId && chrome.tabs?.getZoom) {
      chrome.tabs.getZoom(tabId, (zoom) => {
        sendResponse({ success: true, zoom: zoom || 1 });
      });
      return true;
    }
    sendResponse({ success: true, zoom: 1 });
    return true;
  }
  if (request.type === 'AVARA_GET_ASSET_BASE64') {
    const cleanPath = request.path.startsWith('/') ? request.path.slice(1) : request.path;
    if (assetBase64Cache.has(cleanPath)) {
      sendResponse(assetBase64Cache.get(cleanPath));
      return false;
    }
    const url = chrome.runtime.getURL(cleanPath);
    fetch(url)
      .then((r) => r.blob())
      .then((blob) => {
        const reader = new FileReader();
        reader.onloadend = () => {
          const res = reader.result;
          const base64 = typeof res === 'string' ? res.split(',')[1] : '';
          const responsePayload = {
            success: true,
            base64,
            mime: cleanPath.endsWith('.glb') ? 'model/gltf-binary' :
                  cleanPath.endsWith('.hdr') ? 'image/vnd.radiance' :
                  cleanPath.endsWith('.js') ? 'application/javascript' :
                  'application/octet-stream',
          };
          assetBase64Cache.set(cleanPath, responsePayload);
          sendResponse(responsePayload);
        };
        reader.readAsDataURL(blob);
      })
      .catch((err) => {
        console.warn(`[AVARA Background] Failed base64 for ${cleanPath}:`, err);
        sendResponse({ success: false, error: err.message });
      });
    return true;
  }

  if (request.type === 'AVARA_CAPTURE_SCREEN') {
    chrome.tabs.captureVisibleTab(null, { format: 'jpeg', quality: 75 })
      .then((dataUrl) => {
        sendResponse({ success: true, dataUrl });
      })
      .catch((err) => {
        sendResponse({ success: false, error: err.message });
      });
    return true;
  }

  if (request.type === 'AVARA_STT') {
    handleSTT(request, sendResponse);
    return true;
  }

  if (request.type === 'AVARA_GET_SETTINGS') {
    fetch(`${activeHttpUrl}/api/settings`)
      .then((r) => r.json())
      .then((data) => sendResponse({ success: true, data }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.type === 'AVARA_SAVE_SETTINGS') {
    fetch(`${activeHttpUrl}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request.settings),
    })
      .then((r) => r.json())
      .then((data) => sendResponse({ success: true, data }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.type === 'AVARA_FETCH_TEMPLATES') {
    fetch(`${activeHttpUrl}/api/templates`)
      .then((r) => r.json())
      .then((data) => sendResponse({ success: true, data }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.type === 'AVARA_SAVE_TEMPLATES') {
    fetch(`${activeHttpUrl}/api/templates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request.data),
    })
      .then((r) => r.json())
      .then((data) => sendResponse({ success: true, data }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.type === 'AVARA_OLLAMA_TAGS') {
    fetch('http://127.0.0.1:11434/api/tags')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => sendResponse({ success: Boolean(data), data }))
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.type === 'AVARA_THESIS_UPLOAD') {
    const base = String(request.baseUrl || 'http://127.0.0.1:8090').replace(/\/+$/, '');
    fetch(`${base}/admin/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request.payload || {}),
    })
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        sendResponse({ success: true, ok: r.ok, status: r.status, data });
      })
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }

  if (request.type === 'AVARA_BACKEND_API') {
    const path = String(request.path || '');
    const method = String(request.method || 'GET').toUpperCase();
    const url = `${activeHttpUrl}${path.startsWith('/') ? path : '/' + path}`;
    const opts = { method };
    if (Array.isArray(request.files) && request.files.length > 0) {
      const formData = new FormData();
      for (const f of request.files) {
        const binary = atob(f.base64 || '');
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const blob = new Blob([bytes], { type: f.mime || 'application/octet-stream' });
        formData.append(f.field || 'files', blob, f.name || 'file');
      }
      opts.body = formData;
    } else if (request.body !== undefined && method !== 'GET' && method !== 'HEAD') {
      opts.headers = { 'Content-Type': 'application/json' };
      opts.body = JSON.stringify(request.body);
    }
    fetch(url, opts)
      .then(async (r) => {
        const data = await r.json().catch(() => ({}));
        sendResponse({ success: true, ok: r.ok, status: r.status, data });
      })
      .catch((err) => sendResponse({ success: false, error: err.message }));
    return true;
  }
});

async function handleSTT(request, sendResponse) {
  try {
    const binary = atob(request.audioBase64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: 'audio/wav' });

    const formData = new FormData();
    formData.append('audio', blob, 'recording.wav');
    formData.append('model', request.model || 'base');
    if (request.extraData?.azureRegion) formData.append('azureRegion', request.extraData.azureRegion);
    if (request.extraData?.azureKey) formData.append('azureKey', request.extraData.azureKey);

    const res = await fetch(`${activeHttpUrl}/stt`, {
      method: 'POST',
      body: formData,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    sendResponse({ success: true, data });
  } catch (err) {
    console.error('[AVARA Background] STT request failed:', err);
    sendResponse({ success: false, error: err.message });
  }
}
