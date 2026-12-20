import React, { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, Upload, FileText, X } from 'lucide-react';
import AvatarSelector from './AvatarSelector';
import VectorStoreManager from './VectorStoreManager';
import { getAssetUrl, isExtensionEnvironment } from '../utils/assets';
import { getUiText } from './uiI18n';

const Collapsible = ({ open, children }) => (
  <div
    style={{
      display: 'grid',
      gridTemplateRows: open ? '1fr' : '0fr',
      opacity: open ? 1 : 0,
      marginBottom: open ? 13 : 0,
      width: '100%',
      minWidth: 0,
      boxSizing: 'border-box',
      transition: 'grid-template-rows 0.24s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease, margin-bottom 0.24s ease',
      pointerEvents: open ? 'auto' : 'none',
    }}
    aria-hidden={!open}
  >
    <div style={{ overflow: 'hidden', minWidth: 0, width: '100%', boxSizing: 'border-box' }}>
      {children}
    </div>
  </div>
);

const Field = ({ label, children, hint }) => (
  <label className="settings-field">
    <span className="settings-field__label">{label}</span>
    {children}
    {hint && <span className="settings-field__hint">{hint}</span>}
  </label>
);

const Toggle = ({ checked, onChange, label, hint }) => (
  <label className="settings-toggle">
    <span><strong>{label}</strong>{hint && <small>{hint}</small>}</span>
    <input type="checkbox" checked={!!checked} onChange={(event) => onChange(event.target.checked)} />
    <i />
  </label>
);

const Secret = ({ value, onChange, placeholder, tAi }) => {
  const [shown, setShown] = useState(false);
  return (
    <div className="settings-secret">
      <input type={shown ? 'text' : 'password'} value={value || ''} onChange={onChange} placeholder={placeholder} autoComplete="off" />
      <button type="button" onClick={() => setShown(!shown)} aria-label={shown ? tAi.hideKey : tAi.showKey}>
        {shown ? <EyeOff size={16} /> : <Eye size={16} />}
      </button>
    </div>
  );
};

const BackgroundPicker = ({ value, onChange, tGen }) => {
  const bgs = [
    { value: '', label: tGen.bgStudio },
    { value: '/backgrounds/room_blur.webp', label: tGen.bgRoom },
    { value: '/backgrounds/blurred_lights.jpg', label: tGen.bgCity },
    { value: '/backgrounds/reception.png', label: tGen.bgReception },
  ];
  return (
    <div className="background-picker" role="radiogroup" aria-label={tGen.background}>
      {bgs.map((item) => (
        <button key={item.value} type="button" role="radio" aria-checked={value === item.value} className={value === item.value ? 'is-selected' : ''} onClick={() => onChange(item.value)}>
          <span className="background-picker__image" style={item.value ? { backgroundImage: `url(${getAssetUrl(item.value)})` } : undefined} />
          <span>{item.label}</span>
        </button>
      ))}
    </div>
  );
};

const ThesisDocUploader = ({ ragUrl, uploaderRole, tKnow, tAct }) => {
  const [file, setFile] = useState(null);
  const [docRole, setDocRole] = useState(uploaderRole === 'management' ? 'management' : 'hr');
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [status, setStatus] = useState({ text: '', kind: '' });
  const fileRef = useRef(null);

  useEffect(() => {
    if (uploaderRole === 'hr' && docRole === 'management') setDocRole('hr');
  }, [uploaderRole, docRole]);

  const pickFile = (f) => {
    if (!f) return;
    setFile(f);
    setStatus({ text: '', kind: '' });
  };

  const handleUpload = async () => {
    if (!file) { setStatus({ text: tKnow.uploadErrEmpty, kind: 'warn' }); return; }
    setBusy(true);
    setStatus({ text: `${tKnow.uploadIndexing} ${file.name}...`, kind: '' });
    try {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      const base = String(ragUrl || 'http://127.0.0.1:8090').replace(/\/+$/, '');
      const resp = await fetch(`${base}/admin/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: file.name, content_b64: btoa(bin), uploader_role: uploaderRole, doc_role: docRole }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        setStatus({ text: `(${resp.status}) ${data.detail || 'Error'}`, kind: 'err' });
      } else {
        setStatus({ text: `${tKnow.uploadDone}: ${data.doc_id} · ${data.chunks_added} ${tKnow.uploadChunks} (${data.doc_role})`, kind: 'ok' });
        setFile(null);
        if (fileRef.current) fileRef.current.value = '';
      }
    } catch (err) {
      setStatus({ text: `${tKnow.uploadNetErr}: ${err.message || err}`, kind: 'err' });
    } finally {
      setBusy(false);
    }
  };

  const statusColor = status.kind === 'ok' ? '#4ade80' : status.kind === 'err' ? '#f87171' : status.kind === 'warn' ? '#fbbf24' : 'rgba(226,232,240,0.75)';

  return (
    <div className="settings-field" style={{ borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 12, marginTop: 2, width: '100%', minWidth: 0, boxSizing: 'border-box' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 6, marginBottom: 4 }}>
        <span className="settings-field__label" style={{ margin: 0 }}>{tKnow.uploadTitle}</span>
        <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 999, background: 'rgba(79,140,255,0.16)', color: '#93c5fd', fontWeight: 600, whiteSpace: 'nowrap', flexShrink: 0 }}>
          {tKnow.uploadRoleBadge}: {uploaderRole}
        </span>
      </div>
      <input ref={fileRef} type="file" accept=".pdf,.docx,.txt,.md" style={{ display: 'none' }} onChange={(e) => pickFile(e.target.files?.[0] || null)} />
      <div
        role="button"
        tabIndex={0}
        onClick={() => !busy && fileRef.current?.click()}
        onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && !busy) fileRef.current?.click(); }}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => { e.preventDefault(); setDragOver(false); pickFile(e.dataTransfer?.files?.[0] || null); }}
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
          width: '100%', maxWidth: '100%', boxSizing: 'border-box', minWidth: 0,
          padding: '10px 12px', borderRadius: 12,
          border: `1px dashed ${dragOver ? '#60a5fa' : file ? 'rgba(96,165,250,0.55)' : 'rgba(255,255,255,0.16)'}`,
          background: dragOver ? 'rgba(59,130,246,0.14)' : 'rgba(255,255,255,0.04)',
          cursor: busy ? 'wait' : 'pointer', transition: 'all 0.18s ease',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1 }}>
          <div style={{
            width: 30, height: 30, borderRadius: 9, flexShrink: 0,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: file ? 'rgba(59,130,246,0.22)' : 'rgba(255,255,255,0.07)',
            color: file ? '#93c5fd' : 'rgba(226,232,240,0.8)',
          }}>
            {file ? <FileText size={15} /> : <Upload size={15} />}
          </div>
          <div style={{ minWidth: 0, flex: 1 }}>
            <div style={{ fontSize: 12.5, fontWeight: 600, color: '#f1f5f9', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {file ? file.name : tKnow.uploadPick}
            </div>
            <div style={{ fontSize: 11, color: 'rgba(148,163,184,0.85)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {file ? `${(file.size / 1024).toFixed(1)} ${tKnow.uploadReady}` : tKnow.uploadSub}
            </div>
          </div>
        </div>
        {file && !busy && (
          <button
            type="button"
            title={tKnow.uploadRemove}
            onClick={(e) => { e.stopPropagation(); setFile(null); if (fileRef.current) fileRef.current.value = ''; }}
            style={{
              background: 'rgba(255,255,255,0.08)', border: 'none', color: '#cbd5e1',
              width: 24, height: 24, borderRadius: 999, cursor: 'pointer',
              display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
            }}
          >
            <X size={13} />
          </button>
        )}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 8, marginTop: 4, width: '100%', boxSizing: 'border-box' }}>
        <select value={docRole} onChange={(e) => setDocRole(e.target.value)} style={{ width: '100%', boxSizing: 'border-box' }}>
          <option value="public">{tKnow.uploadAccess}: public</option>
          <option value="staff">{tKnow.uploadAccess}: staff</option>
          <option value="hr">{tKnow.uploadAccess}: hr</option>
          {uploaderRole === 'management' && <option value="management">{tKnow.uploadAccess}: management</option>}
        </select>
        <button type="button" className="settings-button settings-button--primary" disabled={busy || !file} onClick={handleUpload} style={{ width: '100%', opacity: (busy || !file) ? 0.55 : 1 }}>
          {busy ? tAct.indexing : tAct.upload}
        </button>
      </div>
      {status.text && (
        <span className="settings-field__hint" style={{ color: statusColor, marginTop: 4, display: 'block', wordBreak: 'break-word' }}>{status.text}</span>
      )}
    </div>
  );
};

export default function Settings({ settings, onSave, onCancel }) {
  const [draft, setDraft] = useState(settings);
  const [tab, setTab] = useState('general');
  useEffect(() => setDraft(settings), [settings]);

  const update = (key, value) => setDraft((current) => ({ ...current, [key]: value, ...(key === 'lipsyncMode' && value === 'azure' ? { ttsMode: 'azure' } : {}) }));
  const input = (key) => (event) => update(key, event.target.value);

  const t = getUiText(draft.language);
  const showAvatarOn = draft.showAvatar !== false;
  const isThesis = draft.ragProvider === 'thesis';
  const isThesisLocal = isThesis && (draft.thesisRagMode || 'hybrid') === 'local';
  const canUpload = isThesis && (draft.thesisUserRole === 'hr' || draft.thesisUserRole === 'management');
  const azureVisible = draft.model === 'azure-openai' || draft.sttModel === 'azure' || draft.ttsMode === 'azure';

  const tabs = [
    { id: 'general', label: t.tabs.general },
    { id: 'knowledge', label: t.tabs.knowledge },
    { id: 'ai', label: t.tabs.ai },
    { id: 'voice', label: t.tabs.voice },
    ...(azureVisible ? [{ id: 'azure', label: t.tabs.azure }] : []),
  ];
  useEffect(() => { if (tab === 'azure' && !azureVisible) setTab('ai'); }, [azureVisible, tab]);
  const submit = (event) => { event.preventDefault(); onSave(draft); };

  return (
    <form className="settings-panel settings-panel--tabs" onSubmit={submit}>
      <nav className="settings-tabs" aria-label={t.topbar.settings}>
        {tabs.map((item) => (
          <button key={item.id} type="button" className={tab === item.id ? 'is-active' : ''} onClick={() => setTab(item.id)}>
            {item.label}
          </button>
        ))}
      </nav>
      <div className="settings-panel__scroll settings-tab-content" onWheel={(e) => e.stopPropagation()}>
        {tab === 'general' && (
          <section className="settings-section">
            <div className="settings-section__heading"><span>{t.general.title}</span><small>{t.general.sub}</small></div>
            <Field label={t.general.language}>
              <select value={draft.language || 'RU'} onChange={input('language')}>
                <option value="RU">Русский (RU)</option>
                <option value="EN">English (EN)</option>
                <option value="KZ">Қазақ тілі (KZ)</option>
              </select>
            </Field>
            <Field label={t.general.widgetSize} hint={t.general.widgetSizeHint}>
              <select value={draft.widgetSize || 'medium'} onChange={input('widgetSize')}>
                <option value="small">{t.general.sizeSmall}</option>
                <option value="medium">{t.general.sizeMedium}</option>
                <option value="large">{t.general.sizeLarge}</option>
              </select>
            </Field>
            <Toggle checked={showAvatarOn} onChange={(value) => update('showAvatar', value)} label={t.general.showAvatar} hint={t.general.showAvatarHint} />
            <Collapsible open={showAvatarOn}>
              <Field label={t.general.avatar}>
                <AvatarSelector value={draft.selectedAvatarId} onChange={(value) => update('selectedAvatarId', value)} settings={draft} />
              </Field>
              <Field label={t.general.background}>
                <BackgroundPicker value={draft.backgroundUrl || ''} onChange={(value) => update('backgroundUrl', value)} tGen={t.general} />
              </Field>
              {!isExtensionEnvironment && (
                <Field label={t.general.camera} hint={t.general.cameraHint}>
                  <select value={draft.cameraType || 'perspective'} onChange={input('cameraType')}>
                    <option value="perspective">{t.general.camPersp}</option>
                    <option value="orthographic">{t.general.camOrtho}</option>
                  </select>
                </Field>
              )}
              <Toggle checked={draft.emotionsEnabled !== false} onChange={(value) => update('emotionsEnabled', value)} label={t.general.emotions} hint={t.general.emotionsHint} />
            </Collapsible>
            <Toggle checked={draft.allowInterrupt !== false} onChange={(value) => update('allowInterrupt', value)} label={t.general.interrupt} hint={t.general.interruptHint} />
          </section>
        )}

        {tab === 'knowledge' && (
          <section className="settings-section">
            <div className="settings-section__heading"><span>{t.knowledge.title}</span><small>{t.knowledge.sub}</small></div>
            <Field label={t.knowledge.provider}>
              <select value={draft.ragProvider || 'openai'} onChange={input('ragProvider')}>
                <option value="none">{t.knowledge.optNone}</option>
                <option value="thesis">{t.knowledge.optThesis}</option>
                <option value="openai">{t.knowledge.optOpenai}</option>
                <option value="local">{t.knowledge.optLocal}</option>
              </select>
            </Field>

            <Collapsible open={isThesis}>
              <Field label={t.knowledge.ragMode}>
                <select value={draft.thesisRagMode || 'hybrid'} onChange={input('thesisRagMode')}>
                  <option value="hybrid">{t.knowledge.modeHybrid}</option>
                  <option value="local">{t.knowledge.modeLocal}</option>
                  <option value="cloud">{t.knowledge.modeCloud}</option>
                </select>
              </Field>
              <Collapsible open={isThesisLocal}>
                <Field label={t.knowledge.localModel} hint={t.knowledge.localModelHint}>
                  <select value={draft.thesisOllamaModel || 'gemma4:e2b'} onChange={input('thesisOllamaModel')}>
                    <option value="gemma4:e2b">gemma4:e2b (recommended, think=off)</option>
                    <option value="qwen2.5:7b">qwen2.5:7b (Q4)</option>
                    <option value="qwen2.5:3b">qwen2.5:3b (fast)</option>
                    <option value="llama3.1:8b">llama3.1:8b (Q4)</option>
                  </select>
                </Field>
              </Collapsible>
              <Field label={t.knowledge.role}>
                <select value={draft.thesisUserRole || 'public'} onChange={input('thesisUserRole')}>
                  <option value="public">{t.knowledge.rolePublic}</option>
                  <option value="staff">{t.knowledge.roleStaff}</option>
                  <option value="hr">{t.knowledge.roleHr}</option>
                  <option value="management">{t.knowledge.roleMgmt}</option>
                </select>
              </Field>
              <Collapsible open={canUpload}>
                <ThesisDocUploader ragUrl={draft.thesisRagUrl || 'http://127.0.0.1:8090'} uploaderRole={draft.thesisUserRole || 'public'} tKnow={t.knowledge} tAct={t.actions} />
              </Collapsible>
              <Toggle checked={draft.thesisVoiceMode !== false} onChange={(value) => update('thesisVoiceMode', value)} label={t.knowledge.voiceMode} hint={t.knowledge.voiceModeHint} />
              <Field label={t.knowledge.ragUrl}>
                <input value={draft.thesisRagUrl || 'http://127.0.0.1:8090'} onChange={input('thesisRagUrl')} placeholder="http://127.0.0.1:8090" />
              </Field>
            </Collapsible>

            <Collapsible open={draft.ragProvider === 'openai'}>
              <Field label={t.ai.openaiKey}><Secret value={draft.openaiKey} onChange={input('openaiKey')} placeholder="sk-…" tAi={t.ai} /></Field>
              <VectorStoreManager activeStoreId={draft.openaiVectorStoreId} onActiveStoreChange={(vsId) => update('openaiVectorStoreId', vsId)} openaiKey={draft.openaiKey} />
            </Collapsible>

            <Toggle checked={draft.enableWebSearch === true} onChange={(value) => update('enableWebSearch', value)} label={t.knowledge.webSearch} hint={t.knowledge.webSearchHint} />
          </section>
        )}

        {tab === 'ai' && (
          <section className="settings-section">
            <div className="settings-section__heading"><span>{t.ai.title}</span><small>{t.ai.sub}</small></div>
            <Field label={t.ai.provider}>
              <select value={draft.model || 'gpt-4o-mini'} onChange={input('model')}>
                <option value="gpt-4o-mini">OpenAI GPT-4o mini</option>
                <option value="gpt-4o">OpenAI GPT-4o</option>
                <option value="gpt-6-luna">OpenAI GPT-6 Luna</option>
                <option value="azure-openai">Azure OpenAI</option>
                <option value="ollama">Ollama (Local)</option>
              </select>
            </Field>
            <Collapsible open={String(draft.model || '').startsWith('gpt')}>
              <Field label={t.ai.openaiKey}><Secret value={draft.openaiKey} onChange={input('openaiKey')} placeholder="sk-…" tAi={t.ai} /></Field>
            </Collapsible>
            <Collapsible open={draft.model === 'ollama'}>
              <Field label={t.ai.ollamaModel}><input value={draft.ollamaModel || ''} onChange={input('ollamaModel')} placeholder="gemma4:e2b" /></Field>
            </Collapsible>
            <Field label={`${t.ai.temperature}: ${draft.temperature ?? 0.7}`}>
              <input className="settings-range" type="range" min="0" max="1" step="0.1" value={draft.temperature ?? 0.7} onChange={(event) => update('temperature', Number(event.target.value))} />
            </Field>
            <Field label={t.ai.systemPrompt}><textarea rows="7" value={draft.systemPrompt || ''} onChange={input('systemPrompt')} /></Field>
          </section>
        )}

        {tab === 'voice' && (
          <section className="settings-section">
            <div className="settings-section__heading"><span>{t.voice.title}</span><small>{t.voice.sub}</small></div>
            <Field label={t.voice.stt}>
              <select value={draft.sttModel || 'base'} onChange={input('sttModel')}>
                <option value="base">{t.voice.sttWhisper}</option>
                <option value="azure">{t.voice.sttAzure}</option>
              </select>
            </Field>
            <Field label={t.voice.tts}>
              <select value={draft.ttsMode || 'edge-tts'} onChange={input('ttsMode')} disabled={draft.lipsyncMode === 'azure'}>
                <option value="edge-tts">Edge TTS</option>
                <option value="azure">Azure Speech</option>
                <option value="elevenlabs">ElevenLabs</option>
              </select>
            </Field>
            <Collapsible open={draft.ttsMode === 'elevenlabs'}>
              <Field label={t.voice.elKey}><Secret value={draft.elevenlabsKey} onChange={input('elevenlabsKey')} placeholder="ElevenLabs API key" tAi={t.ai} /></Field>
              <Field label={t.voice.elVoice}><input value={draft.elevenlabsVoiceId || ''} onChange={input('elevenlabsVoiceId')} placeholder="Voice ID" /></Field>
            </Collapsible>
            <Collapsible open={!draft.ttsMode || draft.ttsMode === 'edge-tts'}>
              <Field label={t.voice.edgeVoice}><input value={draft.edgeVoice || ''} onChange={input('edgeVoice')} placeholder="ru-RU-SvetlanaNeural" /></Field>
            </Collapsible>
            <Collapsible open={showAvatarOn}>
              <Field label={t.voice.lipsync}>
                <select value={draft.lipsyncMode || 'ovr'} onChange={input('lipsyncMode')}>
                  <option value="ovr">{t.voice.lipsyncOvr}</option>
                  <option value="azure">{t.voice.lipsyncAzure}</option>
                </select>
              </Field>
            </Collapsible>
          </section>
        )}

        {tab === 'azure' && (
          <section className="settings-section">
            <div className="settings-section__heading"><span>{t.azure.title}</span><small>{t.azure.sub}</small></div>
            <Collapsible open={draft.model === 'azure-openai'}>
              <Field label={t.azure.endpoint}><input value={draft.azureOpenaiEndpoint || ''} onChange={input('azureOpenaiEndpoint')} placeholder="https://…openai.azure.com" /></Field>
              <Field label={t.azure.apiKey}><Secret value={draft.azureOpenaiKey} onChange={input('azureOpenaiKey')} placeholder="Azure OpenAI key" tAi={t.ai} /></Field>
              <Field label={t.azure.deployment}><input value={draft.azureOpenaiDeployment || ''} onChange={input('azureOpenaiDeployment')} placeholder="deployment" /></Field>
            </Collapsible>
            <Collapsible open={draft.sttModel === 'azure' || draft.ttsMode === 'azure'}>
              <Field label={t.azure.speechRegion}><input value={draft.azureSpeechRegion || ''} onChange={input('azureSpeechRegion')} placeholder="eastus" /></Field>
              <Field label={t.azure.speechKey}><Secret value={draft.azureSpeechKey} onChange={input('azureSpeechKey')} placeholder="Azure Speech key" tAi={t.ai} /></Field>
              <Collapsible open={draft.ttsMode === 'azure'}>
                <Field label={t.azure.speechVoice}><input value={draft.azureVoice || ''} onChange={input('azureVoice')} placeholder="ru-RU-DariyaNeural" /></Field>
              </Collapsible>
            </Collapsible>
          </section>
        )}
      </div>
      <footer className="settings-panel__footer">
        <button type="button" className="settings-button settings-button--ghost" onClick={onCancel}>{t.actions.cancel}</button>
        <button type="submit" className="settings-button settings-button--primary">{t.actions.save}</button>
      </footer>
    </form>
  );
}
