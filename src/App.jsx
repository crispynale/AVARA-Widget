import React, { useCallback, useEffect, useRef, useState } from 'react';
import { message } from 'antd';
import { ArrowLeft, ChevronDown, ChevronUp, ExternalLink, FileText, Globe, MessageCircle, MessageCircleMore, Mic, Send, Settings as SettingsIcon, Square, Trash2, Volume2, VolumeX } from 'lucide-react';
import AvatarCanvas from './components/Avatar';
import PhysicsClearOverlay from './components/PhysicsClearOverlay';
import Settings from './components/Settings';
import { getUiText } from './components/uiI18n';
import { AudioService } from './services/audio';
import { AvatarLoader } from './services/AvatarLoader';
import { ChatWebSocket, sendAudioForSTT } from './services/backend';
import { getAssetUrl, isExtensionEnvironment } from './utils/assets';

const STARTER_PROMPTS = [
  'Чем ты можешь мне помочь?',
  'Расскажи что-нибудь интересное',
  'Какие у тебя возможности?',
  'Помоги придумать идею',
  'Найди последние новости',
  'Объясни что-нибудь простыми словами',
  'Посоветуй что почитать',
  'Что нового в мире технологий?',
  'Помоги решить задачу',
  'Расскажи интересный факт',
  'Составь краткое резюме темы',
  'Напиши короткую историю',
  'Как ты работаешь?',
  'Поговори со мной',
];
function pickStarters(pool, n = 3) {
  const arr = [...pool];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr.slice(0, n);
}

const DEFAULT_SETTINGS = {
  model: 'gpt-4o-mini', temperature: 0.7, ttsMode: 'edge-tts',
  systemPrompt: 'You are Nika, a helpful AI avatar. Respond in the same language as the user. Keep replies concise and helpful.',
  language: 'RU', sttModel: 'base', selectedAvatarId: 'nika', idleAnimationFrequency: 200,
  lipsyncMode: 'auto', allowInterrupt: true, emotionsEnabled: true, voiceMode: 'ptt', proactiveEnabled: false,
  widgetSize: 'small', showAvatar: false, cameraType: 'perspective',
};
const STATUS_LABELS = { idle: 'Онлайн', listening: 'Слушаю...', thinking: 'Думаю...', speaking: 'Говорю...' };

function AvatarFallback() {
  return (
    <div className="avatar-loading" aria-label="Загрузка аватара">
      <div className="avatar-loading__spinner" />
    </div>
  );
}

function DocBadge({ name }) {
  const cleanName = (name || '').replace(/^(?:doc:\s*)+/i, '').trim();
  const handleClick = (e) => {
    e.stopPropagation();
    message.info({
      content: `Источник (база знаний): ${cleanName}`,
      duration: 3,
    });
  };
  return (
    <span
      className="chat-badge chat-badge--doc"
      title={`Источник (база знаний): ${cleanName}`}
      onClick={handleClick}
      role="note"
    >
      <FileText size={11} className="chat-badge__icon" />
      <span className="chat-badge__text">{cleanName}</span>
    </span>
  );
}

function renderBubbleContent(rawText) {
  if (!rawText) return null;
  const clean = rawText.replace(/^\*(Happy|Sad)\*\s*/i, '');
  const combinedRegex = /(?:【(?:doc:)?(?:\d+:\d+†)?([^】]+)】)|(?:\[([^\]]+)\]\((https?:\/\/[^\s)]+)\))|(https?:\/\/[^\s<]+)/g;
  const parts = [];
  let lastIndex = 0;
  let match;

  while ((match = combinedRegex.exec(clean)) !== null) {
    if (match.index > lastIndex) {
      parts.push({ type: 'text', content: clean.substring(lastIndex, match.index) });
    }
    if (match[1]) {
      const docName = match[1].replace(/^(?:doc:\s*)+/i, '').trim();
      parts.push({ type: 'doc', name: docName });
    } else if (match[2] && match[3]) {
      parts.push({ type: 'link', label: match[2].trim(), url: match[3] });
    } else if (match[4]) {
      const url = match[4];
      const domain = url.replace(/^https?:\/\//, '').split('/')[0];
      parts.push({ type: 'link', label: domain, url });
    }
    lastIndex = combinedRegex.lastIndex;
  }

  if (lastIndex < clean.length) {
    parts.push({ type: 'text', content: clean.substring(lastIndex) });
  }

  return parts.map((part, idx) => {
    if (part.type === 'doc') {
      return <DocBadge key={idx} name={part.name} />;
    }
    if (part.type === 'link') {
      return (
        <a 
          key={idx} 
          href={part.url} 
          target="_blank" 
          rel="noopener noreferrer" 
          className="chat-badge chat-badge--web"
          title={part.url}
          onClick={(e) => e.stopPropagation()}
        >
          <Globe size={11} className="chat-badge__icon" />
          <span className="chat-badge__text">{part.label}</span>
          <ExternalLink size={10} className="chat-badge__ext" />
        </a>
      );
    }
    const lines = part.content.split('\n');
    return (
      <React.Fragment key={idx}>
        {lines.map((line, lIdx) => {
          const boldChunks = line.split(/(\*\*[^*]+\*\*)/g);
          return (
            <React.Fragment key={lIdx}>
              {lIdx > 0 && <br />}
              {boldChunks.map((bChunk, bIdx) => {
                if (bChunk.startsWith('**') && bChunk.endsWith('**')) {
                  return <strong key={bIdx}>{bChunk.slice(2, -2)}</strong>;
                }
                return bChunk;
              })}
            </React.Fragment>
          );
        })}
      </React.Fragment>
    );
  });
}


export default function App({ isExtension = isExtensionEnvironment }) {
  const [settings, setSettings] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('nika-settings-v3') || '{}');
      return {
        ...DEFAULT_SETTINGS,
        ...saved,
        widgetSize: saved.widgetSize || 'small',
        cameraType: isExtension ? 'perspective' : (saved.cameraType || 'perspective'),
      };
    } catch {
      return DEFAULT_SETTINGS;
    }
  });
  const [avatarConfig, setAvatarConfig] = useState(null);
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState('');
  const [status, setStatus] = useState('idle');
  const [isAwaitingResponse, setIsAwaitingResponse] = useState(false);
  const [emotion, setEmotion] = useState('neutral');
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  const [isClearing, setIsClearing] = useState(false);
  const [starters, setStarters] = useState(() => pickStarters(STARTER_PROMPTS));
  const [isOpen, setIsOpen] = useState(() => {
    try {
      const saved = localStorage.getItem('avara_widget_open');
      if (saved !== null) return saved === 'true';
    } catch {}
    return true; // Keep open and active by default across tabs
  });

  const handleSetOpen = useCallback((nextOpen) => {
    setIsOpen(nextOpen);
    try {
      localStorage.setItem('avara_widget_open', String(nextOpen));
    } catch {}
    wsRef.current?.sendSetOpen(nextOpen);
  }, []);
  const [isChatCollapsed, setIsChatCollapsed] = useState(false);
  const [panelMode, setPanelMode] = useState('chat');
  const [previewSettings, setPreviewSettings] = useState(null);
  const [audioEnabled, setAudioEnabled] = useState(true);
  const audioEnabledRef = useRef(audioEnabled);
  const settingsRef = useRef(settings);
  const wsRef = useRef(null);
  const audioRef = useRef(null);
  const queryIdRef = useRef(null);
  const transcriptRef = useRef(null);
  const autoScrollTranscriptRef = useRef(true);
  const standaloneHostRef = useRef(null);
  const activeSettings = previewSettings || settings;
  const ui = getUiText(activeSettings.language);
  const showAvatar = activeSettings.showAvatar !== false;
  const displayStatus = isAwaitingResponse
    ? 'thinking'
    : (!audioEnabled && status === 'speaking' ? 'idle' : status);

  // Zoom compensation for standalone mode (mirrors contentScript.jsx behavior)
  useEffect(() => {
    if (isExtension) return;
    let baseDpr = window.devicePixelRatio || 1;

    const applyZoom = () => {
      try {
        const currentDpr = window.devicePixelRatio || 1;
        const zoomFactor = currentDpr / baseDpr;
        const totalZoom = Math.max(0.2, Math.min(zoomFactor, 5));
        if (standaloneHostRef.current) {
          standaloneHostRef.current.style.zoom = String(1 / totalZoom);
        }
      } catch (err) {
        console.warn('[AVARA Standalone Zoom]', err);
      }
    };

    applyZoom();

    window.addEventListener('resize', applyZoom, { passive: true });
    window.visualViewport?.addEventListener('resize', applyZoom, { passive: true });

    let active = true;
    function watchDPR() {
      if (!active) return;
      const dpr = window.devicePixelRatio || 1;
      const mq = window.matchMedia(`(resolution: ${dpr}dppx)`);
      mq.addEventListener('change', () => {
        applyZoom();
        watchDPR();
      }, { once: true });
    }
    watchDPR();

    return () => {
      active = false;
      window.removeEventListener('resize', applyZoom);
    };
  }, [isExtension]);

  useEffect(() => { settingsRef.current = settings; localStorage.setItem('nika-settings-v3', JSON.stringify(settings)); }, [settings]);
  useEffect(() => { audioEnabledRef.current = audioEnabled; }, [audioEnabled]);
  useEffect(() => {
    AvatarLoader.fetchConfig().then((config) => {
      const selected = settingsRef.current.selectedAvatarId || config.avatars[0]?.id;
      if (selected) setAvatarConfig(AvatarLoader.getAvatarConfig(selected));
    }).catch(() => setAvatarConfig(null));
  }, [activeSettings.selectedAvatarId]);
  useEffect(() => {
    if (isExtension) {
      chrome.runtime.sendMessage({ type: 'AVARA_GET_SETTINGS' }, (res) => {
        if (res && res.success && res.data && Object.keys(res.data).length) {
          setSettings((current) => ({
            ...current,
            ...res.data,
            cameraType: 'perspective',
          }));
        }
      });
    } else {
      fetch('/api/settings').then((response) => response.ok ? response.json() : {}).then((serverSettings) => {
        if (serverSettings && Object.keys(serverSettings).length) setSettings((current) => ({ ...current, ...serverSettings }));
      }).catch(() => {});
    }
  }, [isExtension]);
  useEffect(() => {
    const transcript = transcriptRef.current;
    if (transcript && autoScrollTranscriptRef.current) {
      transcript.scrollTop = transcript.scrollHeight;
    }
  }, [messages, status]);
  const handleTranscriptScroll = useCallback((event) => {
    const transcript = event.currentTarget;
    const distanceFromBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight;
    autoScrollTranscriptRef.current = distanceFromBottom < 48;
  }, []);
  useEffect(() => {
    if (!isClearing && messages.length === 0) {
      setStarters(pickStarters(STARTER_PROMPTS));
    }
  }, [isClearing, messages.length]);

  const addTranscript = useCallback((token, replace, _isPro, remoteQueryId) => {
    // In extension mode, background sends TOKEN_STREAM with queryId from its own state.
    // Use remoteQueryId if provided (cross-tab streaming), otherwise fall back to local queryIdRef.
    const id = remoteQueryId || queryIdRef.current;
    if (!id) return;
    setIsAwaitingResponse(false);
    setMessages((current) => {
      const index = current.findIndex((item) => item.id === id);
      if (index < 0) return [...current, { id, role: 'assistant', text: token }];
      const next = [...current];
      next[index] = { ...next[index], text: replace ? token : next[index].text + token };
      return next;
    });
  }, []);

  const toggleAudio = useCallback(() => {
    setAudioEnabled((prev) => {
      const next = !prev;
      if (!next) {
        AudioService.stopAllTTS();
        setIsSpeaking(false);
        setStatus((s) => (s === 'speaking' ? 'idle' : s));
      }
      return next;
    });
  }, []);

  const stopSpeaking = useCallback(() => {
    AudioService.stopAllTTS();
    wsRef.current?.sendInterrupt();
    setIsSpeaking(false);
    setStatus('idle');
    setIsAwaitingResponse(false);
  }, []);

  const onClearPhysicsComplete = useCallback(() => {
    setMessages([]);
    setIsClearing(false);
  }, []);

  const clearChat = useCallback(() => {
    if (isClearing) return;
    AudioService.stopAllTTS();
    wsRef.current?.sendInterrupt();
    setIsSpeaking(false);
    setStatus('idle');
    setIsAwaitingResponse(false);
    autoScrollTranscriptRef.current = true;
    queryIdRef.current = null;
    wsRef.current?.sendReset();

    // If chat is collapsed or avatar is taking full stage, clear instantly without physics
    if (isChatCollapsed && showAvatar) {
      setMessages([]);
      setIsClearing(false);
      return;
    }

    setIsClearing(true);
  }, [isClearing, isChatCollapsed, showAvatar]);

  useEffect(() => {
    const ws = new ChatWebSocket(
      (nextStatus) => {
        if (nextStatus === 'idle' && AudioService.isPlaying()) return;
        setStatus(nextStatus);
        if (nextStatus === 'thinking') setIsAwaitingResponse(true);
        if (nextStatus === 'idle') {
          setIsSpeaking(false);
          setIsAwaitingResponse(false);
        }
      },
      addTranscript,
      (nextEmotion) => { setEmotion(nextEmotion || 'neutral'); window.setTimeout(() => setEmotion('neutral'), 2200); },
      async (audioBlob, visemes = [], blendshapeGroups = [], trace = {}) => {
        if (!audioEnabledRef.current) {
          AudioService.skipTTS(trace);
          return;
        }
        setIsSpeaking(true);
        setStatus('speaking');
        try {
          await AudioService.playTTS(audioBlob, () => {}, visemes, blendshapeGroups, trace);
        } catch {
          /* Text replies remain usable if audio decoding fails. */
        } finally {
          if (!AudioService.isPlaying()) {
            setIsSpeaking(false);
            setStatus('idle');
          }
        }
      },
      (syncedMessages) => {
        if (Array.isArray(syncedMessages)) {
          setMessages(syncedMessages);
        }
      },
      (ready) => {
        setIsConnected(ready);
      },
      (syncedOpen) => {
        setIsOpen(syncedOpen);
        try {
          localStorage.setItem('avara_widget_open', String(syncedOpen));
        } catch {}
      }
    );
    ws.onReadyChange = setIsConnected;
    if (ws.isConnected()) setIsConnected(true);
    wsRef.current = ws;
    return () => ws.close();
  }, [addTranscript]);

  const submit = useCallback((text) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    AudioService.unlockAudio().catch(() => {});
    queryIdRef.current = `nika-${Date.now()}`;
    autoScrollTranscriptRef.current = true;
    if (!isExtension) {
      // In web mode, add user message locally immediately.
      // In extension mode, background broadcasts SYNC_MESSAGES with both user+assistant stubs.
      setMessages((current) => [...current, { id: `user-${Date.now()}`, role: 'user', text: trimmed }]);
    }
    setInput('');
    if (settingsRef.current.allowInterrupt || AudioService.isPlaybackRunning) stopSpeaking();
    setStatus('thinking');
    setIsAwaitingResponse(true);
    wsRef.current?.sendQuery(trimmed, settingsRef.current, false, null, queryIdRef.current);
  }, [stopSpeaking, isExtension]);
  const onSpeechComplete = useCallback(async (audioBlob) => {
    setStatus('thinking');
    try {
      const data = await sendAudioForSTT(audioBlob, settingsRef.current.sttModel, { azureRegion: settingsRef.current.azureSpeechRegion, azureKey: settingsRef.current.azureSpeechKey });
      if (data.text?.trim()) submit(data.text); else setStatus('idle');
    } catch { message.error('Не удалось распознать речь'); setStatus('idle'); }
  }, [submit]);
  useEffect(() => {
    audioRef.current = new AudioService(onSpeechComplete, () => { if (settingsRef.current.allowInterrupt || AudioService.isPlaybackRunning) stopSpeaking(); setStatus('listening'); }, () => {});
    return () => audioRef.current?.stopListening();
  }, [onSpeechComplete, stopSpeaking]);
  const startRecording = async () => {
    if (!isConnected || isRecording) return;
    if (settingsRef.current.allowInterrupt || AudioService.isPlaybackRunning) {
      stopSpeaking();
    }
    await AudioService.unlockAudio().catch(() => {});
    if (await AudioService.startPTTRecording()) { setIsRecording(true); setStatus('listening'); }
  };
  const finishRecording = async () => {
    if (!isRecording) return;
    setIsRecording(false);
    const blob = await AudioService.stopPTTRecording(false);
    if (blob) onSpeechComplete(blob); else setStatus('idle');
  };
  const saveSettings = (nextSettings) => {
    setSettings(nextSettings);
    if (isExtension) {
      chrome.runtime.sendMessage({ type: 'AVARA_SAVE_SETTINGS', settings: nextSettings }, (res) => {
        if (res && res.success) message.success('Настройки сохранены');
        else message.error('Не удалось сохранить настройки');
      });
    } else {
      fetch('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(nextSettings) })
        .then(() => message.success(ui.topbar.savedOk)).catch(() => message.error(ui.topbar.savedErr));
    }
    setPreviewSettings(null);
    setPanelMode('chat');
  };

  const closeSettings = () => { setPreviewSettings(null); setPanelMode('chat'); };

  return (
    <main className="embed-shell">
      {!isExtension && <iframe className="host-page" title="Исходная страница" src="/host-page/index.html" />}
      <div className="avara-widget-container" ref={standaloneHostRef}>
        {!isOpen && (
          <button
            type="button"
            className="widget-launcher widget-launcher--icon-only"
            onClick={() => handleSetOpen(true)}
            aria-label="Открыть ассистента"
            title="Открыть AVARA"
          >
            <div className="widget-launcher__icon-wrap">
              <img
                src={getAssetUrl('/assets/AVARA_Logo.svg')}
                alt="AVARA"
                className="widget-launcher__logo"
                width="26"
                height="24"
                draggable={false}
              />
            </div>
          </button>
        )}
        <section
          className={`avatar-widget avatar-widget--size-${settings.widgetSize || 'medium'} ${!showAvatar ? 'avatar-widget--no-avatar' : ''} ${isChatCollapsed && panelMode === 'chat' && showAvatar ? 'avatar-widget--chat-collapsed' : ''} ${isOpen ? 'avatar-widget--open' : 'avatar-widget--closed'}`}
          style={!isOpen ? { display: 'none' } : undefined}
          aria-label="Чат с AI-ассистентом"
        >
      <div className="widget-topbar">{panelMode === 'settings' ? <div className="widget-brand widget-brand--settings"><button className="widget-icon-button" onClick={closeSettings} aria-label={ui.topbar.backToChat}><ArrowLeft size={18} /></button><span>{ui.topbar.settings}</span></div> : <div className="widget-brand"><span className={`connection-dot ${isConnected ? 'connection-dot--ready' : ''}`} /><span>AVARA</span><small>{!isConnected ? ui.status.offline : (ui.status[displayStatus] || ui.status.idle)}</small></div>}<div className="widget-actions">
        {panelMode === 'chat' && <><button className="widget-icon-button" onClick={toggleAudio} title={audioEnabled ? ui.topbar.muteVoice : ui.topbar.unmuteVoice}>{audioEnabled ? <Volume2 size={17} /> : <VolumeX size={17} />}</button><button className="widget-icon-button" onClick={() => setPanelMode('settings')} title={ui.topbar.settings}><SettingsIcon size={17} /></button>{messages.length > 0 && <button className="widget-icon-button widget-icon-button--danger" onClick={clearChat} title={ui.topbar.clearChat}><Trash2 size={16} /></button>}</>}
        <button className="widget-icon-button" data-avara-collapse="true" onClick={() => handleSetOpen(false)} title={ui.topbar.minimize} aria-label={ui.topbar.minimize}><ChevronDown size={18} /></button>
      </div></div>
      {panelMode === 'settings' && (
        <Settings settings={settings} onSave={saveSettings} onCancel={closeSettings} />
      )}
      <div className="widget-main-view" style={{ display: panelMode === 'settings' ? 'none' : 'contents' }}>
        {showAvatar && (
          <div className="widget-avatar-stage" style={{ background: activeSettings.backgroundUrl ? `url(${getAssetUrl(activeSettings.backgroundUrl)}) center/cover no-repeat` : 'radial-gradient(circle at 50% 38%, #687991 0%, #283243 55%, #0b1220 100%)' }}>
            <React.Suspense fallback={<AvatarFallback />}>
              <AvatarCanvas isOpen={isOpen} isSpeaking={isSpeaking} isGreeting={false} emotion={emotion} emotionsEnabled={activeSettings.emotionsEnabled !== false} idleFrequency={activeSettings.idleAnimationFrequency} avatarConfig={avatarConfig} backgroundUrl={activeSettings.backgroundUrl} language={activeSettings.language} lipsyncMode={activeSettings.lipsyncMode} cameraType={isExtension ? 'perspective' : activeSettings.cameraType} />
            </React.Suspense>
            <button type="button" className="widget-chat-toggle" onClick={() => setIsChatCollapsed((current) => !current)} title={isChatCollapsed ? 'Развернуть чат' : 'Свернуть чат'} aria-label={isChatCollapsed ? 'Развернуть чат' : 'Свернуть чат'}>
              {isChatCollapsed ? <><MessageCircleMore size={16} /><span>Развернуть чат</span></> : <><MessageCircle size={16} /><span>Свернуть чат</span></>}
            </button>
          </div>
        )}
        {(!isChatCollapsed || !showAvatar) && (
          <div className="widget-transcript" ref={transcriptRef} onScroll={handleTranscriptScroll} aria-live="polite">
            {messages.length === 0 && !isClearing && (
              <div className="widget-empty-state">
                <div className="widget-greeting">
                  <div className="widget-greeting__logo-wrap" aria-hidden="true">
                    <img
                      src={getAssetUrl("/assets/AVARA_Logo.svg")}
                      alt="AVARA"
                      className="widget-greeting__logo"
                      width="42"
                      height="38"
                      draggable={false}
                    />
                  </div>
                  <div className="widget-greeting__title">{ui.topbar.greetingTitle}</div>
                  {!isConnected && (
                    <div style={{ fontSize: 12, color: 'rgba(148, 163, 184, 0.9)', marginTop: 4, textAlign: 'center' }}>
                      {ui.topbar.offlineHint}
                    </div>
                  )}
                </div>

                {(activeSettings.widgetSize !== 'small' || !showAvatar) && (
                  <div className="widget-starters">
                    {starters.map((text, i) => (
                      <button
                        key={text}
                        className="widget-starter-chip"
                        style={{ animationDelay: `${0.04 + i * 0.06}s` }}
                        onClick={() => submit(text)}
                        disabled={!isConnected}
                      >
                        {text}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {messages.map((item) => (
              <div key={item.id} className={`chat-bubble chat-bubble--${item.role}`}>
                {renderBubbleContent(item.text)}
              </div>
            ))}
            {isClearing && <PhysicsClearOverlay onComplete={onClearPhysicsComplete} containerElement={transcriptRef.current} />}
          </div>
        )}
        <form className="widget-composer" onSubmit={(event) => { event.preventDefault(); submit(input); }}>
          <button type="button" className={`widget-round-button ${isRecording ? 'widget-round-button--active' : ''}`} disabled={!isConnected} onPointerDown={startRecording} onPointerUp={finishRecording} onPointerLeave={finishRecording} aria-label={ui.topbar.holdToSpeak} title={ui.topbar.holdToSpeak}>{isRecording ? <span className="recording-bars" /> : <Mic size={18} />}</button>
          <input value={input} onChange={(event) => setInput(event.target.value)} placeholder={isConnected ? ui.topbar.inputPlaceholder : ui.topbar.connecting} disabled={!isConnected} aria-label={isConnected ? ui.topbar.inputPlaceholder : ui.topbar.connecting} />
          {status === 'thinking' || isSpeaking ? (
            <button type="button" className="widget-round-button widget-round-button--stop" onClick={stopSpeaking} aria-label={ui.topbar.stop} title={ui.topbar.stop}>
              <Square size={14} fill="currentColor" />
            </button>
          ) : (
            <button type="submit" className="widget-round-button widget-round-button--send" disabled={!isConnected || !input.trim()} aria-label={ui.topbar.send} title={ui.topbar.send}>
              <Send size={17} />
            </button>
          )}
        </form>
      </div>
    </section>
    </div>
  </main>
  );
}
