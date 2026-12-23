import React, { useState, useEffect, useRef } from 'react';
import { 
  FolderPlus, Trash2, UploadCloud, RefreshCw, FileText, 
  CheckCircle2, Clock, AlertCircle, Database, Check, Loader2 
} from 'lucide-react';
import { message } from 'antd';
import { isExtensionEnvironment } from '../utils/assets';

async function apiRequest(path, { method = 'GET', body, files } = {}) {
  if (isExtensionEnvironment && chrome?.runtime?.sendMessage) {
    let encodedFiles;
    if (files && files.length > 0) {
      encodedFiles = await Promise.all(
        Array.from(files).map(async (file) => {
          const buf = await file.arrayBuffer();
          const bytes = new Uint8Array(buf);
          let bin = '';
          for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
          return {
            field: 'files',
            name: file.name,
            mime: file.type || 'application/octet-stream',
            base64: btoa(bin),
          };
        }),
      );
    }
    const res = await new Promise((resolve) => {
      chrome.runtime.sendMessage(
        { type: 'AVARA_BACKEND_API', path, method, body, files: encodedFiles },
        (r) => resolve(chrome.runtime.lastError ? { success: false, error: chrome.runtime.lastError.message } : r),
      );
    });
    if (!res?.success) throw new Error(res?.error || 'Backend unreachable');
    return res.data || {};
  }

  const opts = { method };
  if (files && files.length > 0) {
    const formData = new FormData();
    for (let i = 0; i < files.length; i++) formData.append('files', files[i]);
    opts.body = formData;
  } else if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
    opts.headers = { 'Content-Type': 'application/json' };
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(path, opts);
  return res.json();
}

function formatBytes(bytes, decimals = 1) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const dm = decimals < 0 ? 0 : decimals;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
}

export default function VectorStoreManager({ activeStoreId, onActiveStoreChange, openaiKey }) {
  const [stores, setStores] = useState([]);
  const [selectedStoreId, setSelectedStoreId] = useState(activeStoreId || '');
  const [files, setFiles] = useState([]);
  const [loadingStores, setLoadingStores] = useState(false);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [newStoreName, setNewStoreName] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const fileInputRef = useRef(null);

  const loadStores = async () => {
    setLoadingStores(true);
    try {
      const data = await apiRequest('/api/vector-stores');
      if (data.stores) {
        setStores(data.stores);
        if (data.active_id && !selectedStoreId) {
          setSelectedStoreId(data.active_id);
        } else if (!selectedStoreId && data.stores.length > 0) {
          setSelectedStoreId(data.stores[0].id);
        }
      }
    } catch (err) {
      console.error('Failed to load vector stores:', err);
      message.error('Не удалось загрузить векторные хранилища');
    } finally {
      setLoadingStores(false);
    }
  };

  const loadFiles = async (storeId) => {
    if (!storeId) {
      setFiles([]);
      return;
    }
    setLoadingFiles(true);
    try {
      const data = await apiRequest(`/api/vector-stores/${storeId}/files`);
      setFiles(data.files || []);
    } catch (err) {
      console.error('Failed to load store files:', err);
      message.error('Ошибка загрузки списка файлов');
    } finally {
      setLoadingFiles(false);
    }
  };

  useEffect(() => {
    loadStores();
  }, []);

  useEffect(() => {
    if (activeStoreId && !selectedStoreId) {
      setSelectedStoreId(activeStoreId);
    }
  }, [activeStoreId]);

  useEffect(() => {
    if (selectedStoreId) {
      loadFiles(selectedStoreId);
    } else {
      setFiles([]);
    }
  }, [selectedStoreId]);

  const handleCreateStore = async () => {
    const name = newStoreName.trim();
    if (!name) {
      message.warning('Введите название нового хранилища');
      return;
    }
    setIsCreating(true);
    try {
      const data = await apiRequest('/api/vector-stores', { method: 'POST', body: { name } });
      if (data.status === 'ok') {
        message.success(`Хранилище "${name}" создано`);
        setNewStoreName('');
        await loadStores();
        setSelectedStoreId(data.id);
        if (onActiveStoreChange) {
          onActiveStoreChange(data.id);
        }
      } else {
        message.error(data.message || 'Ошибка создания хранилища');
      }
    } catch (err) {
      message.error('Не удалось создать хранилище');
    } finally {
      setIsCreating(false);
    }
  };

  const handleDeleteStore = async (storeId) => {
    const store = stores.find(s => s.id === storeId);
    const storeName = store ? store.name : storeId;
    if (!window.confirm(`Вы действительно хотите удалить хранилище "${storeName}" и все его файлы?`)) {
      return;
    }
    try {
      const data = await apiRequest(`/api/vector-stores/${storeId}`, { method: 'DELETE' });
      if (data.status === 'ok') {
        message.success('Хранилище удалено');
        const remaining = stores.filter(s => s.id !== storeId);
        setStores(remaining);
        const nextId = remaining.length > 0 ? remaining[0].id : '';
        setSelectedStoreId(nextId);
        if (storeId === activeStoreId && onActiveStoreChange) {
          onActiveStoreChange(nextId);
        }
      } else {
        message.error(data.message || 'Ошибка удаления хранилища');
      }
    } catch (err) {
      message.error('Не удалось удалить хранилище');
    }
  };

  const handleSetActive = async (storeId) => {
    try {
      const data = await apiRequest('/api/vector-stores/set-active', {
        method: 'POST',
        body: { vector_store_id: storeId },
      });
      if (data.status === 'ok') {
        message.success('Активное хранилище успешно переключено');
        if (onActiveStoreChange) {
          onActiveStoreChange(storeId);
        }
      }
    } catch (err) {
      message.error('Не удалось назначить активное хранилище');
    }
  };

  const handleFilesSelect = async (e) => {
    const selectedFiles = e.target.files;
    if (!selectedFiles || selectedFiles.length === 0 || !selectedStoreId) return;

    setUploading(true);
    try {
      const data = await apiRequest(`/api/vector-stores/${selectedStoreId}/files`, {
        method: 'POST',
        files: selectedFiles,
      });
      if (data.status === 'ok') {
        message.success(`Загружено файлов: ${data.uploaded_count} из ${data.total}`);
        loadFiles(selectedStoreId);
        loadStores(); // обновить счетчик файлов
      } else {
        message.error(data.message || 'Ошибка загрузки файлов');
      }
    } catch (err) {
      message.error('Не удалось загрузить файлы');
    } finally {
      setUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleDeleteFile = async (fileId, filename) => {
    if (!window.confirm(`Удалить файл "${filename}" из хранилища?`)) return;
    try {
      const data = await apiRequest(`/api/vector-stores/${selectedStoreId}/files/${fileId}`, {
        method: 'DELETE',
      });
      if (data.status === 'ok') {
        message.success(`Файл "${filename}" удален`);
        setFiles(prev => prev.filter(f => f.id !== fileId));
        loadStores(); // обновить статистику
      } else {
        message.error(data.message || 'Ошибка при удалении файла');
      }
    } catch (err) {
      message.error('Не удалось удалить файл');
    }
  };

  const currentStore = stores.find(s => s.id === selectedStoreId);
  const isActive = selectedStoreId && selectedStoreId === activeStoreId;

  return (
    <div className="vs-manager">
      {/* 1. Header с заголовком и кнопкой обновления */}
      <div className="vs-manager__header">
        <div className="vs-manager__title">
          <Database size={15} />
          <span>Векторные хранилища (Vector Stores)</span>
        </div>
        <button 
          type="button" 
          className="vs-manager__icon-btn" 
          onClick={() => { loadStores(); if (selectedStoreId) loadFiles(selectedStoreId); }}
          title="Обновить список хранилищ"
          disabled={loadingStores}
        >
          <RefreshCw size={13} className={loadingStores ? 'vs-spin' : ''} />
        </button>
      </div>

      {/* 2. Селектор хранилища */}
      <div className="vs-store-selector-row">
        <div className="vs-select-wrapper">
          <select 
            value={selectedStoreId} 
            onChange={(e) => setSelectedStoreId(e.target.value)}
            disabled={loadingStores || stores.length === 0}
          >
            {stores.length === 0 ? (
              <option value="">(Нет созданных хранилищ)</option>
            ) : (
              stores.map(s => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.file_counts?.total || 0} файлов) {s.id === activeStoreId ? '★ Активно' : ''}
                </option>
              ))
            )}
          </select>
        </div>

        {selectedStoreId && (
          <div className="vs-store-actions">
            {!isActive ? (
              <button
                type="button"
                className="vs-btn vs-btn--primary"
                onClick={() => handleSetActive(selectedStoreId)}
                title="Сделать это хранилище активным для ассистента"
              >
                <Check size={13} />
                <span>Использовать</span>
              </button>
            ) : (
              <span className="vs-badge vs-badge--active" title="Ассистент отвечает по этой базе">
                <CheckCircle2 size={12} />
                <span>Активно</span>
              </span>
            )}

            <button
              type="button"
              className="vs-btn vs-btn--danger"
              onClick={() => handleDeleteStore(selectedStoreId)}
              title="Удалить это хранилище и его файлы"
            >
              <Trash2 size={13} />
            </button>
          </div>
        )}
      </div>

      {/* 3. Создание нового хранилища */}
      <div className="vs-create-row">
        <input 
          type="text"
          className="vs-create-input"
          placeholder="Название нового хранилища..."
          value={newStoreName}
          onChange={(e) => setNewStoreName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); handleCreateStore(); } }}
        />
        <button
          type="button"
          className="vs-btn vs-btn--ghost"
          onClick={handleCreateStore}
          disabled={isCreating || !newStoreName.trim()}
        >
          {isCreating ? <Loader2 size={13} className="vs-spin" /> : <FolderPlus size={13} />}
          <span>Создать</span>
        </button>
      </div>

      {/* 4. Менеджер файлов текущего хранилища */}
      {selectedStoreId && (
        <div className="vs-files-section">
          <div className="vs-files-section__header">
            <span className="vs-files-section__label">
              Файлы в «{currentStore?.name || 'хранилище'}»
            </span>
            <span className="vs-files-section__count">
              {files.length} шт. • {formatBytes(currentStore?.usage_bytes || 0)}
            </span>
          </div>

          {/* Зона загрузки файлов */}
          <div 
            className="vs-dropzone" 
            onClick={() => fileInputRef.current?.click()}
          >
            <input 
              type="file" 
              ref={fileInputRef} 
              multiple 
              accept=".pdf,.docx,.txt,.md,.json" 
              style={{ display: 'none' }}
              onChange={handleFilesSelect}
            />
            {uploading ? (
              <div className="vs-dropzone__loading">
                <Loader2 size={18} className="vs-spin" />
                <span>Загрузка и индексация файлов в OpenAI...</span>
              </div>
            ) : (
              <div className="vs-dropzone__prompt">
                <UploadCloud size={18} />
                <span>Загрузить файлы (PDF, DOCX, TXT, MD)</span>
                <small>Нажмите или перетащите файлы сюда</small>
              </div>
            )}
          </div>

          {/* Список файлов */}
          <div className="vs-file-list">
            {loadingFiles ? (
              <div className="vs-file-list__empty">
                <Loader2 size={16} className="vs-spin" />
                <span>Загрузка списка файлов...</span>
              </div>
            ) : files.length === 0 ? (
              <div className="vs-file-list__empty">
                <span>В этом хранилище пока нет документов. Загрузите файлы выше.</span>
              </div>
            ) : (
              files.map(f => (
                <div key={f.id} className="vs-file-item">
                  <FileText size={15} className="vs-file-item__icon" />
                  <div className="vs-file-item__meta">
                    <span className="vs-file-item__name" title={f.filename}>{f.filename}</span>
                    <span className="vs-file-item__sub">
                      {formatBytes(f.size_bytes)} • {f.status === 'completed' ? (
                        <span className="vs-status vs-status--completed">
                          <CheckCircle2 size={10} /> готов
                        </span>
                      ) : f.status === 'in_progress' ? (
                        <span className="vs-status vs-status--progress">
                          <Clock size={10} /> обработка
                        </span>
                      ) : (
                        <span className="vs-status vs-status--failed">
                          <AlertCircle size={10} /> ошибка
                        </span>
                      )}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="vs-file-item__del-btn"
                    onClick={() => handleDeleteFile(f.id, f.filename)}
                    title="Удалить файл из базы"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
