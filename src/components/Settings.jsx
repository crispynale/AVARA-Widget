import React, { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, Upload, FileText, X, ChevronDown, Check } from 'lucide-react';
import AvatarSelector from './AvatarSelector';
import VectorStoreManager from './VectorStoreManager';
import { getAssetUrl, isExtensionEnvironment } from '../utils/assets';
import { getUiText } from './uiI18n';

const FALLBACK_OLLAMA_MODELS = [
  { value: 'gemma4:e2b', label: 'gemma4:e2b (recommended)' },
  { value: 'qwen2.5:7b', label: 'qwen2.5:7b (Q4)' },
  { value: 'qwen2.5:3b', label: 'qwen2.5:3b (fast)' },
  { value: 'llama3.1:8b', label: 'llama3.1:8b (Q4)' },
];

const Collapsible = ({ open, children }) => (
  <div
    style={{
      display: 'grid',
      gridTemplateRows: open ? '1fr' : '0fr',
      opacity: open ? 1 : 0,
      marginBottom: open ? 11 : 0,
      width: 'calc(100% + 6px)',
      marginLeft: -3,
      marginRight: -3,
      minWidth: 0,
      boxSizing: 'border-box',
      transition: 'grid-template-rows 0.24s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease, margin-bottom 0.24s ease',
      pointerEvents: open ? 'auto' : 'none',
    }}
    aria-hidden={!open}
  >
    <div style={{ overflow: open ? 'visible' : 'hidden', minWidth: 0, width: '100%', boxSizing: 'border-box', padding: open ? '3px 3px 4px' : '0 3px' }}>
      {children}
    </div>
  </div>
);

const CustomSelect = ({ value, onChange, options, disabled = false }) => {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e) => {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      const inside = wrapRef.current && (path.includes(wrapRef.current) || wrapRef.current.contains(e.target));
      if (!inside) setOpen(false);
    };
    const onKey = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const selected = options.find((o) => o.value === value) || options[0] || { value, label: String(value || '') };

  return (
    <div ref={wrapRef} style={{ position: 'relative', width: '100%', minWidth: 0, boxSizing: 'border-box', zIndex: open ? 60 : 'auto' }}>
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => !disabled && setOpen((v) => !v)}
        style={{
          width: '100%',
          minHeight: 38,
          padding: '8px 12px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          borderRadius: open ? '11px 11px 6px 6px' : '11px',
          border: `1px solid ${open ? '#5d93ff' : 'rgba(201, 218, 255, 0.16)'}`,
          background: open ? 'rgba(22, 34, 59, 0.96)' : 'rgba(255, 255, 255, 0.075)',
          boxShadow: open ? '0 0 0 2px rgba(93, 147, 255, 0.28)' : 'none',
          color: '#f5f8ff',
          fontSize: 13,
          fontWeight: 500,
          fontFamily: 'inherit',
          textAlign: 'left',
          cursor: disabled ? 'not-allowed' : 'pointer',
          opacity: disabled ? 0.55 : 1,
          transition: 'border-color 0.16s ease, background 0.16s ease, box-shadow 0.16s ease, border-radius 0.16s ease',
          boxSizing: 'border-box',
        }}
      >
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, flex: 1 }}>
          {selected.label}
        </span>
        <ChevronDown
          size={15}
          style={{
            flexShrink: 0,
            color: '#bdd2ff',
            transform: open ? 'rotate(180deg)' : 'rotate(0deg)',
            transition: 'transform 0.18s ease',
          }}
        />
      </button>

      {open && (
        <div
          role="listbox"
          style={{
            position: 'absolute',
            top: 'calc(100% + 4px)',
            left: 0,
            right: 0,
            width: '100%',
            boxSizing: 'border-box',
            background: '#0f172a',
            border: '1px solid rgba(140, 185, 255, 0.28)',
            borderRadius: 12,
            padding: 4,
            boxShadow: '0 14px 32px rgba(2, 6, 23, 0.65)',
            maxHeight: 210,
            overflowY: 'auto',
            zIndex: 70,
          }}
        >
          {options.map((opt) => {
            const isSel = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={isSel}
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                style={{
                  width: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  padding: '8px 10px',
                  borderRadius: 8,
                  border: 'none',
                  background: isSel ? 'rgba(93, 147, 255, 0.22)' : 'transparent',
                  color: isSel ? '#ffffff' : 'rgba(226, 232, 240, 0.9)',
                  fontSize: 12.5,
                  fontWeight: isSel ? 600 : 500,
                  fontFamily: 'inherit',
                  textAlign: 'left',
                  lineHeight: 1.3,
                  cursor: 'pointer',
                  transition: 'background 0.12s ease',
                  boxSizing: 'border-box',
                }}
                onMouseEnter={(e) => { if (!isSel) e.currentTarget.style.background = 'rgba(255, 255, 255, 0.07)'; }}
                onMouseLeave={(e) => { if (!isSel) e.currentTarget.style.background = 'transparent'; }}
              >
                <span style={{ minWidth: 0, flex: 1, wordBreak: 'break-word' }}>{opt.label}</span>
                {isSel && <Check size={14} style={{ flexShrink: 0, color: '#60a5fa' }} />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};

const Field = ({ label, children, hint }) => (
  <div className="settings-field">
    <span className="settings-field__label">{label}</span>
    {children}
    {hint && <span className="settings-field__hint">{hint}</span>}
  </div>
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
      const uploadPayload = { filename: file.name, content_b64: btoa(bin), uploader_role: uploaderRole, doc_role: docRole };
      let ok = false;
      let statusCode = 0;
      let data = {};
      if (isExtensionEnvironment && chrome?.runtime?.sendMessage) {
        const res = await new Promise((resolve) => {
          chrome.runtime.sendMessage(
            { type: 'AVARA_THESIS_UPLOAD', baseUrl: base, payload: uploadPayload },
            (r) => resolve(chrome.runtime.lastError ? { success: false, error: chrome.runtime.lastError.message } : r),
          );
        });
        if (!res?.success && !res?.data) {
          throw new Error(res?.error || 'Upload bridge error');
        }
        ok = Boolean(res.ok);
        statusCode = res.status || (ok ? 200 : 500);
        data = res.data || {};
      } else {
        const resp = await fetch(`${base}/admin/upload`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(uploadPayload),
        });
        ok = resp.ok;
        statusCode = resp.status;
        data = await resp.json();
      }
      if (!ok) {
        setStatus({ text: `(${statusCode}) ${data.detail || 'Error'}`, kind: 'err' });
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
  const accessOptions = [
    { value: 'public', label: `${tKnow.uploadAccess}: public` },
    { value: 'staff', label: `${tKnow.uploadAccess}: staff` },
    { value: 'hr', label: `${tKnow.uploadAccess}: hr` },
    ...(uploaderRole === 'management' ? [{ value: 'management', label: `${tKnow.uploadAccess}: management` }] : []),
  ];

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
        <CustomSelect value={docRole} onChange={setDocRole} options={accessOptions} />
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
  const [ollamaOptions, setOllamaOptions] = useState(FALLBACK_OLLAMA_MODELS);
  useEffect(() => setDraft(settings), [settings]);

  // Fetch actually installed local Ollama models (via background bridge in extension mode to avoid HTTPS Mixed Content)
  useEffect(() => {
    let active = true;
    const applyModels = (d) => {
      if (!active || !d || !Array.isArray(d.models) || !d.models.length) return;
      const fetched = d.models
        .map((m) => String(m.name || '').trim())
        .filter(Boolean)
        .map((name) => ({
          value: name,
          label: name.startsWith('gemma4:e2b') ? `${name} (recommended)` : name,
        }));
      if (fetched.length) setOllamaOptions(fetched);
    };
    if (isExtensionEnvironment && chrome?.runtime?.sendMessage) {
      try {
        chrome.runtime.sendMessage({ type: 'AVARA_OLLAMA_TAGS' }, (res) => {
          if (!chrome.runtime.lastError && res?.success && res.data) {
            applyModels(res.data);
          }
        });
      } catch {}
    } else {
      fetch('http://127.0.0.1:11434/api/tags')
        .then((r) => (r.ok ? r.json() : null))
        .then(applyModels)
        .catch(() => {});
    }
    return () => { active = false; };
  }, []);

  const update = (key, value) => setDraft((current) => ({ ...current, [key]: value }));
  const input = (key) => (event) => update(key, event.target.value);

  const t = getUiText(draft.language);
  const showAvatarOn = draft.showAvatar !== false;
  const isThesis = draft.ragProvider === 'thesis';
  const isThesisLocal = isThesis && (draft.thesisRagMode || 'hybrid') === 'local';
  const canUpload = isThesis && (draft.thesisUserRole === 'hr' || draft.thesisUserRole === 'management');

  const tabs = [
    { id: 'general', label: t.tabs.general },
    { id: 'ai', label: t.tabs.ai },
    { id: 'knowledge', label: t.tabs.knowledge },
    { id: 'voice', label: t.tabs.voice },
  ];
  const submit = (event) => { event.preventDefault(); onSave(draft); };

  const aiModelValue = (draft.model === 'ollama') ? 'ollama' : 'gpt-6-luna';
  const ensureModelInList = (val) => {
    if (!val || ollamaOptions.some((o) => o.value === val)) return ollamaOptions;
    return [{ value: val, label: val }, ...ollamaOptions];
  };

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
              <CustomSelect
                value={draft.language || 'RU'}
                onChange={(v) => update('language', v)}
                options={[
                  { value: 'RU', label: 'Русский (RU)' },
                  { value: 'EN', label: 'English (EN)' },
                  { value: 'KZ', label: 'Қазақ тілі (KZ)' },
                ]}
              />
            </Field>
            <Field label={t.general.widgetSize} hint={t.general.widgetSizeHint}>
              <CustomSelect
                value={draft.widgetSize || 'medium'}
                onChange={(v) => update('widgetSize', v)}
                options={[
                  { value: 'small', label: t.general.sizeSmall },
                  { value: 'medium', label: t.general.sizeMedium },
                  { value: 'large', label: t.general.sizeLarge },
                ]}
              />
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
                  <CustomSelect
                    value={draft.cameraType || 'perspective'}
                    onChange={(v) => update('cameraType', v)}
                    options={[
                      { value: 'perspective', label: t.general.camPersp },
                      { value: 'orthographic', label: t.general.camOrtho },
                    ]}
                  />
                </Field>
              )}
              <Toggle checked={draft.emotionsEnabled !== false} onChange={(value) => update('emotionsEnabled', value)} label={t.general.emotions} hint={t.general.emotionsHint} />
            </Collapsible>
            <Toggle checked={draft.allowInterrupt !== false} onChange={(value) => update('allowInterrupt', value)} label={t.general.interrupt} hint={t.general.interruptHint} />
          </section>
        )}

        {tab === 'ai' && (
          <section className="settings-section">
            <div className="settings-section__heading"><span>{t.ai.title}</span><small>{t.ai.sub}</small></div>
            <Field label={t.ai.provider}>
              <CustomSelect
                value={aiModelValue}
                onChange={(v) => update('model', v)}
                options={[
                  { value: 'gpt-6-luna', label: 'OpenAI GPT-6 Luna' },
                  { value: 'ollama', label: 'Ollama (Local)' },
                ]}
              />
            </Field>
            <Collapsible open={String(aiModelValue).startsWith('gpt')}>
              <Field label={t.ai.openaiKey}><Secret value={draft.openaiKey} onChange={input('openaiKey')} placeholder="sk-…" tAi={t.ai} /></Field>
            </Collapsible>
            <Collapsible open={aiModelValue === 'ollama'}>
              <Field label={t.ai.ollamaModel}>
                <CustomSelect
                  value={draft.ollamaModel || 'gemma4:e2b'}
                  onChange={(v) => update('ollamaModel', v)}
                  options={ensureModelInList(draft.ollamaModel || 'gemma4:e2b')}
                />
              </Field>
            </Collapsible>
            <Field label={`${t.ai.temperature}: ${draft.temperature ?? 0.7}`}>
              <input className="settings-range" type="range" min="0" max="1" step="0.1" value={draft.temperature ?? 0.7} onChange={(event) => update('temperature', Number(event.target.value))} />
            </Field>
            <Field label={t.ai.systemPrompt}><textarea rows="7" value={draft.systemPrompt || ''} onChange={input('systemPrompt')} /></Field>
          </section>
        )}

        {tab === 'knowledge' && (
          <section className="settings-section">
            <div className="settings-section__heading"><span>{t.knowledge.title}</span><small>{t.knowledge.sub}</small></div>
            <Field label={t.knowledge.provider}>
              <CustomSelect
                value={draft.ragProvider || 'openai'}
                onChange={(v) => update('ragProvider', v)}
                options={[
                  { value: 'none', label: t.knowledge.optNone },
                  { value: 'thesis', label: t.knowledge.optThesis },
                  { value: 'openai', label: t.knowledge.optOpenai },
                  { value: 'local', label: t.knowledge.optLocal },
                ]}
              />
            </Field>

            <Collapsible open={isThesis}>
              <Field label={t.knowledge.ragMode}>
                <CustomSelect
                  value={draft.thesisRagMode || 'hybrid'}
                  onChange={(v) => update('thesisRagMode', v)}
                  options={[
                    { value: 'hybrid', label: t.knowledge.modeHybrid },
                    { value: 'local', label: t.knowledge.modeLocal },
                    { value: 'cloud', label: t.knowledge.modeCloud },
                  ]}
                />
              </Field>
              <Collapsible open={isThesisLocal}>
                <Field label={t.knowledge.localModel} hint={t.knowledge.localModelHint}>
                  <CustomSelect
                    value={draft.thesisOllamaModel || 'gemma4:e2b'}
                    onChange={(v) => update('thesisOllamaModel', v)}
                    options={ensureModelInList(draft.thesisOllamaModel || 'gemma4:e2b')}
                  />
                </Field>
              </Collapsible>
              <Field label={t.knowledge.role}>
                <CustomSelect
                  value={draft.thesisUserRole || 'public'}
                  onChange={(v) => update('thesisUserRole', v)}
                  options={[
                    { value: 'public', label: t.knowledge.rolePublic },
                    { value: 'staff', label: t.knowledge.roleStaff },
                    { value: 'hr', label: t.knowledge.roleHr },
                    { value: 'management', label: t.knowledge.roleMgmt },
                  ]}
                />
              </Field>
              <Collapsible open={canUpload}>
                <ThesisDocUploader ragUrl={draft.thesisRagUrl || 'http://127.0.0.1:8090'} uploaderRole={draft.thesisUserRole || 'public'} tKnow={t.knowledge} tAct={t.actions} />
              </Collapsible>
              <Field label={t.knowledge.ragUrl}>
                <input value={draft.thesisRagUrl || 'http://127.0.0.1:8090'} onChange={input('thesisRagUrl')} placeholder="http://127.0.0.1:8090" />
              </Field>
            </Collapsible>

            <Collapsible open={draft.ragProvider === 'openai'}>
              {draft.ragProvider === 'openai' && (
                <>
                  <Field label={t.ai.openaiKey}><Secret value={draft.openaiKey} onChange={input('openaiKey')} placeholder="sk-…" tAi={t.ai} /></Field>
                  <VectorStoreManager activeStoreId={draft.openaiVectorStoreId} onActiveStoreChange={(vsId) => update('openaiVectorStoreId', vsId)} openaiKey={draft.openaiKey} />
                </>
              )}
            </Collapsible>

            <Toggle checked={draft.enableWebSearch === true} onChange={(value) => update('enableWebSearch', value)} label={t.knowledge.webSearch} hint={t.knowledge.webSearchHint} />
          </section>
        )}

        {tab === 'voice' && (
          <section className="settings-section">
            <div className="settings-section__heading"><span>{t.voice.title}</span><small>{t.voice.sub}</small></div>
            <Field label={t.voice.stt}>
              <CustomSelect
                value="base"
                onChange={(v) => update('sttModel', v)}
                options={[{ value: 'base', label: t.voice.sttWhisper }]}
              />
            </Field>
            <Field label={t.voice.tts}>
              <CustomSelect
                value={draft.ttsMode === 'azure' ? 'edge-tts' : (draft.ttsMode || 'edge-tts')}
                onChange={(v) => update('ttsMode', v)}
                options={[
                  { value: 'edge-tts', label: 'Edge TTS' },
                  { value: 'piper', label: t.voice.ttsPiper },
                  { value: 'elevenlabs', label: 'ElevenLabs' },
                ]}
              />
            </Field>
            <Collapsible open={draft.ttsMode === 'elevenlabs'}>
              <Field label={t.voice.elKey}><Secret value={draft.elevenlabsKey} onChange={input('elevenlabsKey')} placeholder="ElevenLabs API key" tAi={t.ai} /></Field>
              <Field label={t.voice.elVoice}><input value={draft.elevenlabsVoiceId || ''} onChange={input('elevenlabsVoiceId')} placeholder="Voice ID" /></Field>
            </Collapsible>
            <Collapsible open={draft.ttsMode === 'piper'}>
              <Field label={t.voice.piperVoice} hint={t.voice.piperVoiceHint}>
                <input value={draft.piperVoice || ''} onChange={input('piperVoice')} placeholder="ru_RU-irina-medium" />
              </Field>
            </Collapsible>
            <Collapsible open={!draft.ttsMode || draft.ttsMode === 'edge-tts' || draft.ttsMode === 'azure'}>
              <Field label={t.voice.edgeVoice}><input value={draft.edgeVoice || ''} onChange={input('edgeVoice')} placeholder="en-US-AvaMultilingualNeural" /></Field>
            </Collapsible>
            <Collapsible open={showAvatarOn}>
              <Field label={t.voice.lipsync}>
                <CustomSelect
                  value="ovr"
                  onChange={(v) => update('lipsyncMode', v)}
                  options={[{ value: 'ovr', label: t.voice.lipsyncOvr }]}
                />
              </Field>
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
