import React, { useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, Upload, FileText, X } from 'lucide-react';
import AvatarSelector from './AvatarSelector';
import VectorStoreManager from './VectorStoreManager';
import { getAssetUrl, isExtensionEnvironment } from '../utils/assets';

const BACKGROUNDS = [
  { value: '', label: 'Студийный градиент' }, { value: '/backgrounds/room_blur.webp', label: 'Мягкий интерьер' },
  { value: '/backgrounds/blurred_lights.jpg', label: 'Огни города' }, { value: '/backgrounds/reception.png', label: 'Ресепшен' },
];
const Field = ({ label, children, hint }) => <label className="settings-field"><span className="settings-field__label">{label}</span>{children}{hint && <span className="settings-field__hint">{hint}</span>}</label>;
const Toggle = ({ checked, onChange, label, hint }) => <label className="settings-toggle"><span><strong>{label}</strong>{hint && <small>{hint}</small>}</span><input type="checkbox" checked={!!checked} onChange={(event) => onChange(event.target.checked)} /><i /></label>;
const Secret = ({ value, onChange, placeholder }) => { const [shown, setShown] = useState(false); return <div className="settings-secret"><input type={shown ? 'text' : 'password'} value={value || ''} onChange={onChange} placeholder={placeholder} autoComplete="off" /><button type="button" onClick={() => setShown(!shown)} aria-label={shown ? 'Скрыть ключ' : 'Показать ключ'}>{shown ? <EyeOff size={16} /> : <Eye size={16} />}</button></div>; };
const BackgroundPicker = ({ value, onChange }) => <div className="background-picker" role="radiogroup" aria-label="Фон сцены">{BACKGROUNDS.map((item) => <button key={item.value} type="button" role="radio" aria-checked={value === item.value} className={value === item.value ? 'is-selected' : ''} onClick={() => onChange(item.value)}><span className="background-picker__image" style={item.value ? { backgroundImage: `url(${getAssetUrl(item.value)})` } : undefined} /><span>{item.label}</span></button>)}</div>;

const ThesisDocUploader = ({ ragUrl, uploaderRole }) => {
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
    if (!file) { setStatus({ text: 'Выберите файл (.pdf, .docx, .txt, .md)', kind: 'warn' }); return; }
    setBusy(true);
    setStatus({ text: `Индексация ${file.name}...`, kind: '' });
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
        setStatus({ text: `Ошибка (${resp.status}): ${data.detail || 'загрузка отклонена'}`, kind: 'err' });
      } else {
        setStatus({ text: `Готово: ${data.doc_id} · ${data.chunks_added} чанк. (${data.doc_role})`, kind: 'ok' });
        setFile(null);
        if (fileRef.current) fileRef.current.value = '';
      }
    } catch (err) {
      setStatus({ text: `Нет связи с rag_lab: ${err.message || err}`, kind: 'err' });
    } finally {
      setBusy(false);
    }
  };

  const statusColor = status.kind === 'ok' ? '#4ade80' : status.kind === 'err' ? '#f87171' : status.kind === 'warn' ? '#fbbf24' : 'rgba(226,232,240,0.75)';

  return (
    <div className="settings-field" style={{ borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 12, marginTop: 8 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
        <span className="settings-field__label" style={{ margin: 0 }}>Загрузка документа в rag_lab</span>
        <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 999, background: 'rgba(79,140,255,0.16)', color: '#93c5fd', fontWeight: 600 }}>
          роль: {uploaderRole}
        </span>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept=".pdf,.docx,.txt,.md"
        style={{ display: 'none' }}
        onChange={(e) => pickFile(e.target.files?.[0] || null)}
      />
      <div
        role="button"
        tabIndex={0}
        onClick={() => !busy && fileRef.current?.click()}
        onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && !busy) fileRef.current?.click(); }}
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => { e.preventDefault(); setDragOver(false); pickFile(e.dataTransfer?.files?.[0] || null); }}
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          padding: '10px 14px',
          borderRadius: 14,
          border: `1px dashed ${dragOver ? '#60a5fa' : file ? 'rgba(96,165,250,0.55)' : 'rgba(255,255,255,0.16)'}`,
          background: dragOver ? 'rgba(59,130,246,0.14)' : 'rgba(255,255,255,0.04)',
          cursor: busy ? 'wait' : 'pointer',
          transition: 'all 0.18s ease',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
          <div style={{
            width: 32, height: 32, borderRadius: 10, flexShrink: 0,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            background: file ? 'rgba(59,130,246,0.22)' : 'rgba(255,255,255,0.07)',
            color: file ? '#93c5fd' : 'rgba(226,232,240,0.8)',
          }}>
            {file ? <FileText size={16} /> : <Upload size={16} />}
          </div>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 600, color: '#f1f5f9', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {file ? file.name : 'Выбрать или перетащить файл'}
            </div>
            <div style={{ fontSize: 11, color: 'rgba(148,163,184,0.85)' }}>
              {file ? `${(file.size / 1024).toFixed(1)} КБ · готов к индексации` : 'PDF, DOCX, TXT, MD · до 15 МБ'}
            </div>
          </div>
        </div>
        {file && !busy && (
          <button
            type="button"
            title="Убрать файл"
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
      <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center' }}>
        <select value={docRole} onChange={(e) => setDocRole(e.target.value)} style={{ flex: 1 }}>
          <option value="public">Доступ: public</option>
          <option value="staff">Доступ: staff</option>
          <option value="hr">Доступ: hr</option>
          {uploaderRole === 'management' && <option value="management">Доступ: management</option>}
        </select>
        <button
          type="button"
          className="settings-button settings-button--primary"
          disabled={busy || !file}
          onClick={handleUpload}
          style={{ minWidth: 112, opacity: (busy || !file) ? 0.55 : 1 }}
        >
          {busy ? 'Индексация…' : 'Загрузить'}
        </button>
      </div>
      {status.text && (
        <span className="settings-field__hint" style={{ color: statusColor, marginTop: 6, display: 'block' }}>
          {status.text}
        </span>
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
  const azureVisible = draft.model === 'azure-openai' || draft.sttModel === 'azure' || draft.ttsMode === 'azure';
  const tabs = [{ id: 'general', label: 'Общие' }, { id: 'ai', label: 'ИИ' }, { id: 'voice', label: 'Голос' }, { id: 'knowledge', label: 'База знаний' }, ...(azureVisible ? [{ id: 'azure', label: 'Azure' }] : [])];
  useEffect(() => { if (tab === 'azure' && !azureVisible) setTab('ai'); }, [azureVisible, tab]);
  const submit = (event) => { event.preventDefault(); onSave(draft); };

  return <form className="settings-panel settings-panel--tabs" onSubmit={submit}>
    <nav className="settings-tabs" aria-label="Разделы настроек">{tabs.map((item) => <button key={item.id} type="button" className={tab === item.id ? 'is-active' : ''} onClick={() => setTab(item.id)}>{item.label}</button>)}</nav>
    <div className="settings-panel__scroll settings-tab-content" onWheel={(e) => e.stopPropagation()}>
      {tab === 'general' && <section className="settings-section"><div className="settings-section__heading"><span>Внешний вид и поведение</span><small>Основные параметры ассистента</small></div><Toggle checked={draft.showAvatar !== false} onChange={(value) => update('showAvatar', value)} label="3D-аватар" hint="Отображать интерактивную 3D-сцену с аватаром" /><Field label="Аватар"><AvatarSelector value={draft.selectedAvatarId} onChange={(value) => update('selectedAvatarId', value)} settings={draft} /></Field><Field label="Размер окна ассистента" hint="Размер меняется после сохранения"><select value={draft.widgetSize || 'medium'} onChange={input('widgetSize')}><option value="small">Маленький</option><option value="medium">Средний</option><option value="large">Большой</option></select></Field><Field label="Язык интерфейса"><select value={draft.language || 'RU'} onChange={input('language')}><option value="RU">Русский</option><option value="EN">English</option><option value="KZ">Қазақ тілі</option></select></Field><Field label="Фон сцены"><BackgroundPicker value={draft.backgroundUrl || ''} onChange={(value) => update('backgroundUrl', value)} /></Field>{!isExtensionEnvironment && <Field label="Проекция камеры" hint="Перспектива выглядит естественнее; ортография убирает искажение перспективы"><select value={draft.cameraType || 'perspective'} onChange={input('cameraType')}><option value="perspective">Перспектива</option><option value="orthographic">Ортография</option></select></Field>}<Toggle checked={draft.emotionsEnabled !== false} onChange={(value) => update('emotionsEnabled', value)} label="Эмоции аватара" hint="Выражение лица в ответах" /><Toggle checked={draft.allowInterrupt !== false} onChange={(value) => update('allowInterrupt', value)} label="Разрешить перебивание" hint="Останавливать ответ при речи пользователя" /></section>}
      {tab === 'ai' && <section className="settings-section"><div className="settings-section__heading"><span>Модель и ответы</span><small>Поставщик и стиль диалога</small></div><Field label="Поставщик / модель"><select value={draft.model || 'gpt-4o-mini'} onChange={input('model')}><option value="gpt-4o-mini">OpenAI GPT-4o mini</option><option value="gpt-4o">OpenAI GPT-4o</option><option value="gpt-6-luna">OpenAI GPT-6 Luna</option><option value="azure-openai">Azure OpenAI</option><option value="ollama">Локальная Ollama</option></select></Field>{String(draft.model || '').startsWith('gpt') && <Field label="OpenAI API key"><Secret value={draft.openaiKey} onChange={input('openaiKey')} placeholder="sk-…" /></Field>}{draft.model === 'ollama' && <Field label="Имя локальной модели"><input value={draft.ollamaModel || ''} onChange={input('ollamaModel')} placeholder="gemma4:e2b" /></Field>}<Field label={`Температура: ${draft.temperature ?? 0.7}`}><input className="settings-range" type="range" min="0" max="1" step="0.1" value={draft.temperature ?? 0.7} onChange={(event) => update('temperature', Number(event.target.value))} /></Field><Field label="Системная инструкция"><textarea rows="7" value={draft.systemPrompt || ''} onChange={input('systemPrompt')} /></Field></section>}
      {tab === 'voice' && <section className="settings-section"><div className="settings-section__heading"><span>Голос и распознавание</span><small>Как Nika слышит и отвечает</small></div><Field label="Распознавание речи"><select value={draft.sttModel || 'base'} onChange={input('sttModel')}><option value="base">Локальный Whisper</option><option value="azure">Azure Speech</option></select></Field><Field label="Движок озвучивания"><select value={draft.ttsMode || 'edge-tts'} onChange={input('ttsMode')} disabled={draft.lipsyncMode === 'azure'}><option value="edge-tts">Edge TTS</option><option value="azure">Azure Speech</option><option value="elevenlabs">ElevenLabs</option></select></Field><Field label="Синхронизация губ"><select value={draft.lipsyncMode || 'ovr'} onChange={input('lipsyncMode')}><option value="ovr">HeadAudio — анализ аудио</option><option value="azure">Azure BlendShapes</option></select></Field>{draft.ttsMode === 'elevenlabs' ? <><Field label="ElevenLabs API key"><Secret value={draft.elevenlabsKey} onChange={input('elevenlabsKey')} placeholder="Ключ ElevenLabs" /></Field><Field label="ID голоса ElevenLabs"><input value={draft.elevenlabsVoiceId || ''} onChange={input('elevenlabsVoiceId')} placeholder="Voice ID" /></Field></> : draft.ttsMode !== 'azure' && <Field label="Голос Edge TTS"><input value={draft.edgeVoice || ''} onChange={input('edgeVoice')} placeholder="ru-RU-SvetlanaNeural" /></Field>}</section>}
      {tab === 'knowledge' && <section className="settings-section"><div className="settings-section__heading"><span>База знаний</span><small>Источник дополнительных данных для ответов</small></div><Field label="Провайдер RAG"><select value={draft.ragProvider || 'openai'} onChange={input('ragProvider')}><option value="none">Отключена</option><option value="thesis">Корпоративный RAG (rag_lab Thesis)</option><option value="openai">OpenAI (Vector Stores)</option><option value="local">Локальная FAISS</option></select></Field>{draft.ragProvider === 'thesis' && <><Field label="URL сервиса rag_lab"><input value={draft.thesisRagUrl || 'http://127.0.0.1:8090'} onChange={input('thesisRagUrl')} placeholder="http://127.0.0.1:8090" /></Field><Field label="Режим генерации (rag_lab)"><select value={draft.thesisRagMode || 'hybrid'} onChange={input('thesisRagMode')}><option value="hybrid">Гибрид (локальный поиск + облачная LLM)</option><option value="local">Полностью локальный (Ollama)</option><option value="cloud">Облачный (OpenAI)</option></select></Field><Field label="Роль доступа (RBAC)"><select value={draft.thesisUserRole || 'public'} onChange={input('thesisUserRole')}><option value="public">public (Студент / Гость)</option><option value="staff">staff (Сотрудник)</option><option value="hr">hr (HR-специалист)</option><option value="management">management (Руководство / Аудит)</option></select></Field>{(draft.thesisUserRole === 'hr' || draft.thesisUserRole === 'management') && <ThesisDocUploader ragUrl={draft.thesisRagUrl || 'http://127.0.0.1:8090'} uploaderRole={draft.thesisUserRole} />}<Toggle checked={draft.thesisVoiceMode !== false} onChange={(value) => update('thesisVoiceMode', value)} label="Голосовой режим виджета" hint="Короткие фразы ≤180 символов без markdown и [C1] для Edge-TTS" /></>}{draft.ragProvider === 'openai' && <><Field label="OpenAI API key"><Secret value={draft.openaiKey} onChange={input('openaiKey')} placeholder="sk-…" /></Field><VectorStoreManager activeStoreId={draft.openaiVectorStoreId} onActiveStoreChange={(vsId) => update('openaiVectorStoreId', vsId)} openaiKey={draft.openaiKey} /></>}<Toggle checked={draft.enableWebSearch === true} onChange={(value) => update('enableWebSearch', value)} label="Интернет-поиск" hint="Разрешить поиск актуальной информации" /></section>}
      {tab === 'azure' && <section className="settings-section"><div className="settings-section__heading"><span>Подключение Azure</span><small>Поля появляются только для выбранных Azure-сервисов</small></div>{draft.model === 'azure-openai' && <><Field label="Azure OpenAI endpoint"><input value={draft.azureOpenaiEndpoint || ''} onChange={input('azureOpenaiEndpoint')} placeholder="https://…openai.azure.com" /></Field><Field label="Azure OpenAI API key"><Secret value={draft.azureOpenaiKey} onChange={input('azureOpenaiKey')} placeholder="Ключ Azure OpenAI" /></Field><Field label="Deployment / модель"><input value={draft.azureOpenaiDeployment || ''} onChange={input('azureOpenaiDeployment')} placeholder="Имя deployment" /></Field></>}{(draft.sttModel === 'azure' || draft.ttsMode === 'azure') && <><Field label="Azure Speech region"><input value={draft.azureSpeechRegion || ''} onChange={input('azureSpeechRegion')} placeholder="eastus" /></Field><Field label="Azure Speech API key"><Secret value={draft.azureSpeechKey} onChange={input('azureSpeechKey')} placeholder="Ключ Azure Speech" /></Field>{draft.ttsMode === 'azure' && <Field label="Azure voice"><input value={draft.azureVoice || ''} onChange={input('azureVoice')} placeholder="ru-RU-DariyaNeural" /></Field>}</>}</section>}
    </div>
    <footer className="settings-panel__footer"><button type="button" className="settings-button settings-button--ghost" onClick={onCancel}>Отмена</button><button type="submit" className="settings-button settings-button--primary">Сохранить изменения</button></footer>
  </form>;
}
