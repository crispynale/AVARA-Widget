import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { createPortal } from 'react-dom';
import Lottie from 'lottie-react';
import { motion, AnimatePresence, Reorder, useDragControls } from 'framer-motion';
import { Tabs, Switch, Tooltip, Slider, Button, Input, message } from 'antd';
import { InfoCircleOutlined, QuestionCircleOutlined, SaveOutlined, DeleteOutlined, EyeOutlined, PlusOutlined } from '@ant-design/icons';
import { TRANSLATIONS } from './translations';
import { fetchTemplates, saveTemplates } from '../services/backend';

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────
const uid = () => Math.random().toString(36).slice(2, 9);
const STORAGE_KEY = 'nika-widgets-v2'; // bumped version for clean slate
const UI_SCALE_KEY = 'avara-ui-scale';
const UI_SCALE_MIN = 0.7;
const UI_SCALE_MAX = 1.4;
const UI_SCALE_DEFAULT = 1.0;

// Design → Render (при отображении)
const scaleRect = (rect, scale) => ({
  x: rect.x * scale,
  y: rect.y * scale,
  w: rect.w * scale,
  h: rect.h * scale,
});

// Render → Design (при сохранении после drag/resize)
const unscaleRect = (rect, scale) => ({
  x: rect.x / scale,
  y: rect.y / scale,
  w: rect.w / scale,
  h: rect.h / scale,
});

// A simple, native-looking range slider for consistency
const SimpleRange = ({ value, onChange, min, max, step = 1 }) => {
    const safeVal = value ?? min;
    const percent = ((safeVal - min) / (max - min)) * 100;

    return (
        <div className="wgt-scale-controls" style={{ margin: '14px 0 6px', gap: '12px' }}>
            <button 
                type="button"
                className="wgt-scale-btn" 
                onClick={() => onChange(Math.max(min, safeVal - step))}
                disabled={safeVal <= min}
                style={{ width: '30px', height: '30px', flexShrink: 0 }}
            >−</button>
            <input 
                type="range"
                className="wgt-scale-slider"
                min={min}
                max={max}
                step={step}
                value={safeVal}
                onChange={e => onChange(parseFloat(e.target.value))}
                style={{
                    background: `linear-gradient(to right, var(--apple-blue) ${percent}%, rgba(255,255,255,0.1) ${percent}%)`,
                    height: '4px',
                    borderRadius: '4px',
                    appearance: 'none',
                    outline: 'none',
                    margin: 0
                }}
            />
            <button 
                type="button"
                className="wgt-scale-btn" 
                onClick={() => onChange(Math.min(max, safeVal + step))}
                disabled={safeVal >= max}
                style={{ width: '30px', height: '30px', flexShrink: 0 }}
            >+</button>
        </div>
    );
};
const WIDGET_LABELS = {
  EN: {
    chat: { name: 'Chat', desc: 'Nika conversation history' },
    clock: { name: 'Clock', desc: 'Live date & time' },
    notes: { name: 'Notes', desc: 'Quick scratch pad' },
    todo: { name: "To-Do", desc: "Task checklist" },
    weather: { name: "Weather", desc: "Current conditions" },
    currency: { name: "Currency Rates", desc: "Live exchange rates (USD, EUR, RUB)" },
    links: { name: "Quick Links", desc: "Bookmark shortcuts" },
    icebreakers: { name: "Icebreakers", desc: "Topic starters" },
    gallery: { name: "Gallery", desc: "Image carousel" },
    panelTitle: "Widget Manager",
    panelHint: "Enable widgets to add them to your workspace.",
    glassLabel: "Transparent background",
    closeBtn: "Close",
    autoSwitch: "Auto-switch template (PC / Phone)"
  },
  RU: {
    chat: { name: 'Чат', desc: 'История диалога с Никой' },
    clock: { name: 'Часы', desc: 'Дата и время' },
    notes: { name: 'Заметки', desc: 'Поле для записей' },
    todo: { name: "Задачи", desc: "Список дел" },
    weather: { name: "Погода", desc: "Текущие условия" },
    currency: { name: "Курс валют", desc: "Курсы валют в реальном времени (USD, EUR, RUB)" },
    links: { name: "Ссылки", desc: "Важные ресурсы" },
    icebreakers: { name: "Айсбрекеры", desc: "Темы для беседы" },
    gallery: { name: "Галерея", desc: "Карусель изображений" },
    panelTitle: "Управление виджетами",
    panelHint: "Включите виджеты, чтобы добавить их на экран.",
    glassLabel: "Прозрачный фон",
    closeBtn: "Закрыть",
    autoSwitch: "Авто-выбор шаблона (ПК / Телефон)"
  },
  KZ: {
    chat: { name: 'Чат', desc: 'Никамен сөйлесу тарихы' },
    clock: { name: 'Сағат', desc: 'Ағымдағы уақыт' },
    notes: { name: 'Жазбалар', desc: 'Жазбалар үшін орын' },
    todo: { name: "Тапсырмалар", desc: "Істер тізімі" },
    weather: { name: "Ауа райы", desc: "Қазіргі жағдай" },
    currency: { name: "Валюта курсы", desc: "Нақты уақыттағы валюта бағамдары (USD, EUR, RUB)" },
    links: { name: "Сілтемелер", desc: "Маңызды ресурстар" },
    icebreakers: { name: "Бастамалар", desc: "Сұхбат бастау" },
    gallery: { name: "Галерея", desc: "Сурет каруселі" },
    panelTitle: "Виджеттерді басқару",
    panelHint: "Виджеттерді жұмыс орнына қосу үшін қосыңыз.",
    glassLabel: "Мөлдір фон",
    closeBtn: "Жабу",
    autoSwitch: "Үлгіні автоматты таңдау (ДК/Телефон)"
  }
};

export const WIDGET_DEFS = {
  chat: { icon: '💬', defaultSize: { w: 360, h: 480 }, defaultPos: { x: 20, y: 60 }, single: true },
  clock: { icon: '🕐', defaultSize: { w: 250, h: 140 }, defaultPos: { x: 420, y: 60 } },
  notes: { icon: '📝', defaultSize: { w: 280, h: 240 }, defaultPos: { x: 420, y: 220 } },
  todo: { icon: '✅', defaultSize: { w: 300, h: 280 }, defaultPos: { x: 720, y: 60 } },
  weather: { icon: '🌤', defaultSize: { w: 280, h: 200 }, defaultPos: { x: 720, y: 360 } },
  currency: { icon: '💵', defaultSize: { w: 300, h: 180 }, defaultPos: { x: 720, y: 150 } },
  links: { icon: '🔗', defaultSize: { w: 280, h: 160 }, defaultPos: { x: 420, y: 480 } },
  icebreakers: { icon: '⚡', defaultSize: { w: 420, h: 260 }, defaultPos: { x: 20, y: 560 }, single: true },
  gallery: { icon: '🖼️', defaultSize: { w: 320, h: 240 }, defaultPos: { x: 20, y: 310 } }
};

// ─────────────────────────────────────────────
// Widget Layout Templates
// ─────────────────────────────────────────────
export const BASE_TEMPLATES = {
  pc: {
    id: 'pc',
    isBase: true,
    nameKey: 'templateBasePC',
    uiScale: 1.0,
    widgets: {
      'chat-1': { type: 'chat', x: 20, y: 60, w: 360, h: 480, active: true, transparent: true },
      'clock-1': { type: 'clock', x: 420, y: 60, w: 250, h: 140, active: true },
      'weather-1': { type: 'weather', x: 420, y: 220, w: 250, h: 180, active: true },
      'currency-1': { type: 'currency', x: 720, y: 60, w: 300, h: 180, active: true },
      'icebreakers-1': { type: 'icebreakers', x: 20, y: 560, w: 420, h: 260, active: true }
    },
    order: ['chat', 'clock', 'weather', 'currency', 'icebreakers', 'notes', 'todo', 'links', 'gallery']
  },
  phone: {
    id: 'phone',
    isBase: true,
    nameKey: 'templateBasePhone',
    uiScale: 0.8,
    widgets: {
      'chat-1': { type: 'chat', x: 10, y: 60, w: 340, h: 400, active: true, transparent: true },
      'clock-1': { type: 'clock', x: 10, y: 480, w: 340, h: 130, active: true }
    },
    order: ['chat', 'clock', 'weather', 'currency', 'icebreakers', 'notes', 'todo', 'links', 'gallery']
  },
  kiosk: {
    id: 'kiosk',
    isBase: true,
    nameKey: 'templateBaseKiosk',
    uiScale: 1.0,
    widgets: {
      'chat-1': { type: 'chat', x: 20, y: 20, w: 400, h: 500, active: true },
      'weather-1': { type: 'weather', x: 440, y: 20, w: 300, h: 200, active: true },
      'clock-1': { type: 'clock', x: 440, y: 240, w: 300, h: 150, active: true },
      'currency-1': { type: 'currency', x: 440, y: 410, w: 300, h: 180, active: true },
      'links-1': { type: 'links', x: 20, y: 540, w: 720, h: 180, active: true }
    },
    order: ['chat', 'weather', 'clock', 'currency', 'links', 'notes', 'todo', 'icebreakers', 'gallery']
  }
};

// ─────────────────────────────────────────────
// Chat Widget Helper
// ─────────────────────────────────────────────
function renderMarkdown(text) {
  if (!text) return { __html: '' };
  
  // Сначала заменим markdown-ссылки, включая картинки ![...]
  let html = text.replace(/!?\[([^\]]+)\]\s*\(([^)]+)\)/g, (match, label, url) => {
    let realUrl = url;
    let linkText = 'Ссылка';
    
    if (url.startsWith('qr://')) {
      try {
        // Заменяем qr:// на http:// для корректного парсинга через new URL
        const parsed = new URL(url.replace('qr://', 'http://'));
        const contentParam = parsed.searchParams.get('content');
        if (contentParam) {
          realUrl = decodeURIComponent(contentParam);
          linkText = realUrl; // Показываем реальную ссылку (например, youtube.com)
        }
      } catch (e) {
        // fallback в случае ошибки парсинга
      }
    }
    
    return `<a href="${realUrl}" target="_blank" rel="noopener noreferrer" style="color: #3b82f6; text-decoration: underline;">${linkText}</a>`;
  });

  html = html
    .replace(/\*\*(.+?)\*\*/gs, '<strong>$1</strong>')
    .replace(/\*([^*\n]+?)\*/g, '<em>$1</em>')
    .replace(/\*/g, '')
    .replace(/\n/g, '<br/>');
    
  return { __html: html };
}


function ChatWidget({ messages }) {
  const scrollRef = useRef(null);
  const [animationData, setAnimationData] = useState(null);
  const [zoomImage, setZoomImage] = useState(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  useEffect(() => {
    fetch('/assets/Welcome.json')
      .then(res => res.json())
      .then(data => setAnimationData(data))
      .catch(err => console.error("Failed to load Lottie animation:", err));
  }, []);

  return (
    <div className="wgt-chat" ref={scrollRef}>
      <div className="wgt-chat-inner" style={{ 
        justifyContent: messages.length === 0 ? 'center' : 'flex-end', 
        minHeight: '100%' 
      }}>
        <AnimatePresence mode="wait">
          {messages.length === 0 ? (
            <motion.div
              key="empty"
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.95 }}
              transition={{ duration: 0.5, ease: "easeInOut" }}
              className="wgt-chat-empty"
              style={{ 
                display: 'flex', 
                flexDirection: 'column', 
                alignItems: 'center', 
                justifyContent: 'center',
                width: '100%'
              }}
            >
              {animationData && (
                <Lottie 
                  animationData={animationData} 
                  loop={true} 
                  style={{ width: '100%', maxWidth: '240px' }} 
                />
              )}
            </motion.div>
          ) : (
            <motion.div
              key="chat-list"
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.4 }}
              style={{ display: 'flex', flexDirection: 'column', gap: '8px', width: '100%' }}
            >
              {messages.map((msg, i) => (
                <div key={i} className={`wgt-chat-bubble ${msg.role === 'user' ? 'user' : 'nika'}`}>
                  {msg.role === 'nika'
                    ? <span dangerouslySetInnerHTML={renderMarkdown(msg.text || '')} />
                    : <span>{msg.text}</span>
                  }
                  {/* Фото если есть — только для user сообщений */}
                  {msg.imageB64 && (
                    <img
                      src={`data:image/jpeg;base64,${msg.imageB64}`}
                      alt="photo"
                      style={{
                        display: 'block',
                        maxWidth: '160px',
                        maxHeight: '120px',
                        borderRadius: '8px',
                        marginTop: '6px',
                        objectFit: 'cover',
                        cursor: 'zoom-in',
                      }}
                      onClick={() => setZoomImage(`data:image/jpeg;base64,${msg.imageB64}`)}
                    />
                  )}
                </div>
              ))}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {zoomImage && createPortal(
        <div 
          className="chat-lightbox-overlay"
          onClick={() => setZoomImage(null)}
          style={{ zIndex: 100000 }}
        >
          <button className="chat-lightbox-close" onClick={() => setZoomImage(null)}>✕</button>
          <div className="chat-lightbox-content" onClick={e => e.stopPropagation()}>
            <img src={zoomImage} alt="Zoomed" className="chat-lightbox-img" />
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}

// ─────────────────────────────────────────────
// Clock Widget
// ─────────────────────────────────────────────
function ClockWidget({ language }) {
  const [time, setTime] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setTime(new Date()), 1000);
    return () => clearInterval(t);
  }, []);
  
  const pad = (n) => String(n).padStart(2, '0');
  const localeMap = { EN: 'en-US', RU: 'ru-RU', KZ: 'kk-KZ' };
  const locale = localeMap[language] || 'ru-RU';

  return (
    <div>
      <div className="wgt-clock-time">
        {pad(time.getHours())}:{pad(time.getMinutes())}
        <span className="wgt-clock-sec">:{pad(time.getSeconds())}</span>
      </div>
      <div className="wgt-clock-date">
        {time.toLocaleDateString(locale, { weekday: 'long', month: 'long', day: 'numeric' })}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────
// Notes Widget
// ─────────────────────────────────────────────
function NotesWidget({ language }) {
  const placeholders = {
    EN: "Start typing your notes…",
    RU: "Начните вводить заметки…",
    KZ: "Жазбаңызды бастаңыз…"
  };
  const [val, setVal] = useState(() => localStorage.getItem('nika-notes') || '');
  return (
    <textarea
      className="wgt-notes"
      value={val}
      onChange={e => { setVal(e.target.value); localStorage.setItem('nika-notes', e.target.value); }}
      placeholder={placeholders[language] || placeholders.RU}
    />
  );
}

// ─────────────────────────────────────────────
// To-Do Widget
// ─────────────────────────────────────────────
function TodoWidget({ language }) {
  const placeholders = {
    EN: "Add a task…",
    RU: "Добавить задачу…",
    KZ: "Тапсырма қосу…"
  };
  const [items, setItems] = useState(() => {
    try { return JSON.parse(localStorage.getItem('nika-todos') || '[]'); } catch { return []; }
  });
  const [inp, setInp] = useState('');

  const save = (next) => { setItems(next); localStorage.setItem('nika-todos', JSON.stringify(next)); };
  const add = () => { if (!inp.trim()) return; save([...items, { id: uid(), text: inp.trim(), done: false }]); setInp(''); };
  const toggle = (id) => save(items.map(i => i.id === id ? { ...i, done: !i.done } : i));
  const remove = (id) => save(items.filter(i => i.id !== id));

  return (
    <div className="wgt-todo">
      <div className="wgt-todo-row">
        <input 
          className="wgt-inp" 
          value={inp} 
          onChange={e => setInp(e.target.value)} 
          onKeyDown={e => e.key === 'Enter' && add()} 
          placeholder={placeholders[language] || placeholders.RU} 
        />
        <button className="wgt-add-btn" onClick={add}>＋</button>
      </div>
      <ul className="wgt-todo-list">
        {items.map(item => (
          <li key={item.id} className="wgt-todo-item">
            <input type="checkbox" checked={item.done} onChange={() => toggle(item.id)} className="wgt-cb" />
            <span className={`wgt-todo-label ${item.done ? 'done' : ''}`}>{item.text}</span>
            <button className="wgt-del-btn" onClick={() => remove(item.id)}>✕</button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ─────────────────────────────────────────────
// Weather Widget (Live Open-Meteo Integration)
// ─────────────────────────────────────────────
function WeatherWidget({ language }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  const t = {
    EN: { hum: "Humidity", wind: "Wind", feels: "Feels", loading: "Loading weather...", error: "Offline" },
    RU: { hum: "Влажность", wind: "Ветер", feels: "Ощущается", loading: "Загрузка погоды...", error: "Ошибка загрузки" },
    KZ: { hum: "Ылғалдылық", wind: "Жел", feels: "Сезіледі", loading: "Ауа райын жүктеу...", error: "Қате орын алды" }
  };

  const cur = t[language] || t.RU;
  const lat = 43.2567;
  const lon = 76.9286;

  useEffect(() => {
    let active = true;
    const fetchWeather = () => {
      fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m`)
        .then(res => res.json())
        .then(json => {
          if (active && json.current) {
            setData(json.current);
            setLoading(false);
          }
        })
        .catch(err => {
          console.error("Weather fetch failed:", err);
          if (active) setLoading(false);
        });
    };

    fetchWeather();
    // Auto-update every 15 minutes
    const interval = setInterval(fetchWeather, 15 * 60 * 1000);

    return () => {
      active = false;
      clearInterval(interval);
    };
  }, []);

  const getWeatherInterpretation = (code) => {
    const codes = {
      0: { icon: "☀️", EN: "Clear sky", RU: "Ясно", KZ: "Ашық аспан" },
      1: { icon: "🌤️", EN: "Mainly clear", RU: "Преимущественно ясно", KZ: "Көбінесе ашық" },
      2: { icon: "⛅", EN: "Partly cloudy", RU: "Переменная облачность", KZ: "Аздап бұлтты" },
      3: { icon: "☁️", EN: "Overcast", RU: "Пасмурно", KZ: "Бұлтты" },
      45: { icon: "🌫️", EN: "Fog", RU: "Туман", KZ: "Тұман" },
      48: { icon: "🌫️", EN: "Depositing rime fog", RU: "Изморозь", KZ: "Қырау тұман" },
      51: { icon: "🌧️", EN: "Light drizzle", RU: "Легкая морось", KZ: "Сіркіреген жаңбыр" },
      53: { icon: "🌧️", EN: "Moderate drizzle", RU: "Морось", KZ: "Морось" },
      55: { icon: "🌧️", EN: "Dense drizzle", RU: "Сильная морось", KZ: "Қатты морось" },
      61: { icon: "🌧️", EN: "Slight rain", RU: "Небольшой дождь", KZ: "Аздап жаңбыр" },
      63: { icon: "🌧️", EN: "Moderate rain", RU: "Умеренный дождь", KZ: "Жаңбыр" },
      65: { icon: "🌧️", EN: "Heavy rain", RU: "Сильный дождь", KZ: "Қатты жаңбыр" },
      71: { icon: "❄️", EN: "Slight snow", RU: "Небольшой снег", KZ: "Аздап қар" },
      73: { icon: "❄️", EN: "Moderate snow", RU: "Умеренный снег", KZ: "Қар" },
      75: { icon: "❄️", EN: "Heavy snow", RU: "Сильный снегопад", KZ: "Қатты қар" },
      80: { icon: "🌦️", EN: "Slight rain showers", RU: "Небольшой ливень", KZ: "Нөсер жаңбыр" },
      81: { icon: "🌦️", EN: "Moderate rain showers", RU: "Ливень", KZ: "Нөсер жаңбыр" },
      82: { icon: "🌦️", EN: "Violent rain showers", RU: "Сильный ливень", KZ: "Қатты нөсер" },
      95: { icon: "⛈️", EN: "Thunderstorm", RU: "Гроза", KZ: "Найзағай" }
    };
    return codes[code] || { icon: "⛅", EN: "Partly cloudy", RU: "Переменная облачность", KZ: "Аздап бұлтты" };
  };

  if (loading) {
    return (
      <div className="wgt-weather-loading" style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%', opacity: 0.6 }}>
        <span style={{ fontSize: '13px', fontFamily: "'Outfit', sans-serif" }}>{cur.loading}</span>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="wgt-weather-error" style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%', opacity: 0.6 }}>
        <span style={{ fontSize: '13px', fontFamily: "'Outfit', sans-serif" }}>{cur.error}</span>
      </div>
    );
  }

  const weather = getWeatherInterpretation(data.weather_code);
  const desc = `${weather[language] || weather.RU} · Алматы`;

  return (
    <div className="wgt-weather">
      <div className="wgt-weather-top">
        <div>
          <div className="wgt-weather-temp">{Math.round(data.temperature_2m)}°C</div>
          <div className="wgt-weather-desc">{desc}</div>
        </div>
        <div className="wgt-weather-icon" style={{ fontSize: '38px', lineHeight: 1 }}>{weather.icon}</div>
      </div>
      <div className="wgt-weather-details">
        <div><div className="wgt-detail-label">{cur.hum}</div><div className="wgt-detail-val">{data.relative_humidity_2m}%</div></div>
        <div><div className="wgt-detail-label">{cur.wind}</div><div className="wgt-detail-val">{Math.round(data.wind_speed_10m)} km/h</div></div>
        <div><div className="wgt-detail-label">{cur.feels}</div><div className="wgt-detail-val">{Math.round(data.apparent_temperature)}°C</div></div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────
// Currency Exchange Widget (Live ExchangeRate Integration)
// ─────────────────────────────────────────────
function CurrencyWidget({ language }) {
  const [rates, setRates] = useState(null);
  const [loading, setLoading] = useState(true);

  const t = {
    EN: { loading: "Loading rates...", error: "Offline", updated: "Updated" },
    RU: { loading: "Загрузка курсов...", error: "Ошибка загрузки", updated: "Обновлено" },
    KZ: { loading: "Бағамдарды жүктеу...", error: "Қате орын алды", updated: "Жаңартылды" }
  };

  const cur = t[language] || t.RU;

  useEffect(() => {
    let active = true;
    const fetchRates = () => {
      fetch("https://open.er-api.com/v6/latest/USD")
        .then(res => res.json())
        .then(json => {
          if (active && json.rates) {
            setRates(json.rates);
            setLoading(false);
          }
        })
        .catch(err => {
          console.error("Currency fetch failed:", err);
          if (active) setLoading(false);
        });
    };

    fetchRates();
    const interval = setInterval(fetchRates, 30 * 60 * 1000);

    return () => {
      active = false;
      clearInterval(interval);
    };
  }, []);

  if (loading) {
    return (
      <div className="wgt-currency-loading" style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%', opacity: 0.6 }}>
        <span style={{ fontSize: '13px', fontFamily: "'Outfit', sans-serif" }}>{cur.loading}</span>
      </div>
    );
  }

  if (!rates) {
    return (
      <div className="wgt-currency-error" style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100%', opacity: 0.6 }}>
        <span style={{ fontSize: '13px', fontFamily: "'Outfit', sans-serif" }}>{cur.error}</span>
      </div>
    );
  }

  const kztPerUsd = rates.KZT;
  const kztPerEur = rates.KZT / rates.EUR;
  const kztPerRub = rates.KZT / rates.RUB;

  const meta = [
    {
      symbol: "$",
      label: "USD",
      code: "USD / KZT",
      value: kztPerUsd,
      bg: "linear-gradient(135deg, rgba(46, 204, 113, 0.15), rgba(39, 174, 96, 0.3))",
      borderColor: "rgba(46, 204, 113, 0.4)",
      color: "#2ecc71",
      glow: "rgba(46, 204, 113, 0.18)",
      change: "+0.32%",
      isUp: true,
      sparkline: [467.2, 468.5, 466.9, 469.1, 468.3, 470.2, kztPerUsd]
    },
    {
      symbol: "€",
      label: "EUR",
      code: "EUR / KZT",
      value: kztPerEur,
      bg: "linear-gradient(135deg, rgba(52, 152, 219, 0.15), rgba(41, 128, 185, 0.3))",
      borderColor: "rgba(52, 152, 219, 0.4)",
      color: "#3498db",
      glow: "rgba(52, 152, 219, 0.18)",
      change: "+0.18%",
      isUp: true,
      sparkline: [543.1, 546.4, 544.8, 545.2, 547.1, 544.9, kztPerEur]
    },
    {
      symbol: "₽",
      label: "RUB",
      code: "RUB / KZT",
      value: kztPerRub,
      bg: "linear-gradient(135deg, rgba(231, 76, 60, 0.15), rgba(192, 57, 43, 0.3))",
      borderColor: "rgba(231, 76, 60, 0.4)",
      color: "#e74c3c",
      glow: "rgba(231, 76, 60, 0.18)",
      change: "-0.45%",
      isUp: false,
      sparkline: [6.52, 6.49, 6.45, 6.48, 6.39, 6.44, kztPerRub]
    }
  ];

  return (
    <div className="wgt-currency" style={{ display: 'flex', flexDirection: 'column', height: '100%', justifyContent: 'space-between', padding: '4px 2px' }}>
      
      {/* 3 Interactive Currency Rows */}
      <div className="wgt-currency-list" style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
        {meta.map(p => {
          const minSpark = Math.min(...p.sparkline);
          const maxSpark = Math.max(...p.sparkline);
          const sparkRange = maxSpark - minSpark || 1;
          const sparkPoints = p.sparkline.map((sp, idx) => {
            const x = (idx / (p.sparkline.length - 1)) * 48 + 4;
            const y = 20 - ((sp - minSpark) / sparkRange) * 14 - 3;
            return { x, y };
          });
          const sparkPath = `M ${sparkPoints[0].x} ${sparkPoints[0].y} ` + 
            sparkPoints.slice(1).map(pt => `L ${pt.x} ${pt.y}`).join(' ');

          return (
            <div 
              key={p.label} 
              className="wgt-currency-row-interactive"
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                background: 'rgba(20, 20, 25, 0.65)',
                backdropFilter: 'blur(10px)',
                WebkitBackdropFilter: 'blur(10px)',
                padding: '8px 12px',
                borderRadius: '12px',
                border: '1px solid rgba(255, 255, 255, 0.08)',
                transition: 'background 0.2s ease, border-color 0.2s ease'
              }}
              onMouseEnter={(e) => {
                e.currentTarget.style.background = 'rgba(28, 28, 35, 0.8)';
              }}
              onMouseLeave={(e) => {
                e.currentTarget.style.background = 'rgba(20, 20, 25, 0.65)';
              }}
            >
              {/* Left: Custom Glass Badge & Symbol */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div style={{
                  width: '30px',
                  height: '30px',
                  borderRadius: '50%',
                  background: p.bg,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  border: `1px solid ${p.borderColor}`,
                  boxShadow: `0 2px 8px ${p.glow}`
                }}>
                  <span style={{ fontSize: '14px', fontWeight: '800', color: p.color, fontFamily: "'Outfit', sans-serif" }}>{p.symbol}</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  <span style={{ fontSize: '13px', fontWeight: 700, color: '#fff', fontFamily: "'Outfit', sans-serif" }}>{p.label}</span>
                  <span style={{ fontSize: '9px', color: 'rgba(255,255,255,0.35)', fontFamily: "'Inter', sans-serif" }}>{p.code}</span>
                </div>
              </div>

              {/* Middle: Sleek dynamic mini sparkline */}
              <div style={{ opacity: 0.8 }}>
                <svg width="56" height="24" viewBox="0 0 56 24">
                  <path d={sparkPath} fill="none" stroke={p.color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </div>

              {/* Right: Rate & Change Badge */}
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
                <span style={{
                  fontSize: '13px',
                  fontWeight: 700,
                  color: '#fff',
                  fontFamily: "'Outfit', sans-serif"
                }}>
                  {p.value.toFixed(2)} ₸
                </span>
                <span style={{
                  fontSize: '9px',
                  fontWeight: 600,
                  color: p.isUp ? '#2ecc71' : '#e74c3c',
                  fontFamily: "'Inter', sans-serif",
                  display: 'flex',
                  alignItems: 'center',
                  gap: '2px'
                }}>
                  {p.isUp ? '▲' : '▼'} {p.change}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {/* Footer Timestamp */}
      <div style={{
        fontSize: '8px',
        color: 'rgba(255,255,255,0.25)',
        textAlign: 'right',
        fontFamily: "'Inter', sans-serif",
        paddingRight: '6px',
        marginTop: '6px'
      }}>
        {cur.updated}: {new Date().toLocaleTimeString(language === 'EN' ? 'en-US' : 'ru-RU', { hour: '2-digit', minute: '2-digit' })}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────
// Links Widget
// ─────────────────────────────────────────────
function LinksWidget() {
  const links = [
    { icon: '🐙', label: 'GitHub', url: 'https://github.com' },
    { icon: '🔍', label: 'Google', url: 'https://google.com' },
    { icon: '▶️', label: 'YouTube', url: 'https://youtube.com' },
    { icon: '📋', label: 'Notion', url: 'https://notion.so' },
    { icon: '🎨', label: 'Figma', url: 'https://figma.com' },
    { icon: '📐', label: 'Linear', url: 'https://linear.app' },
  ];
  return (
    <div className="wgt-links-grid">
      {links.map(l => (
        <a key={l.label} className="wgt-link-btn" href={l.url} target="_blank" rel="noreferrer">
          <span className="wgt-link-icon">{l.icon}</span>
          <span>{l.label}</span>
        </a>
      ))}
    </div>
  );
}

// ─────────────────────────────────────────────
// Icebreakers Deck Library
// ─────────────────────────────────────────────
const BUILTIN_DECKS = [
  {
    id: "general",
    isBuiltin: true,
    icon: "💬",
    name: { RU: "Общие", EN: "General", KZ: "Жалпы" },
    cards: {
      RU: [
        { text: "Какое у тебя видение будущего?", icon: "👁️" },
        { text: "Расскажи о своём характере.", icon: "🎭" },
        { text: "Каковы твои основные возможности?", icon: "🧠" },
        { text: "Что ты умеешь делать лучше всего?", icon: "⭐" },
        { text: "Как ты можешь мне помочь?", icon: "🤝" },
      ],
      EN: [
        { text: "What is your vision of the future?", icon: "👁️" },
        { text: "Tell me about your character.", icon: "🎭" },
        { text: "What are your main capabilities?", icon: "🧠" },
        { text: "What can you do best?", icon: "⭐" },
        { text: "How can you help me?", icon: "🤝" },
      ],
      KZ: [
        { text: "Болашақ туралы не ойлайсың?", icon: "👁️" },
        { text: "Өзің туралы айтып бер.", icon: "🎭" },
        { text: "Негізгі мүмкіндіктерің қандай?", icon: "🧠" },
        { text: "Ең жақсы не істей аласың?", icon: "⭐" },
        { text: "Маған қалай көмектесе аласың?", icon: "🤝" },
      ],
    },
  },
  {
    id: "medical",
    isBuiltin: true,
    icon: "🏥",
    name: { RU: "Больница", EN: "Medical", KZ: "Медицина" },
    cards: {
      RU: [
        { text: "Как записаться к врачу?", icon: "📅" },
        { text: "Где находится регистратура?", icon: "📍" },
        { text: "Часы работы поликлиники?", icon: "🕐" },
        { text: "Какие анализы можно сдать здесь?", icon: "🔬" },
        { text: "Как вызвать скорую помощь?", icon: "🚑" },
      ],
      EN: [
        { text: "How to make a doctor's appointment?", icon: "📅" },
        { text: "Where is the registration desk?", icon: "📍" },
        { text: "What are the clinic's working hours?", icon: "🕐" },
        { text: "What tests can I take here?", icon: "🔬" },
        { text: "How to call an ambulance?", icon: "🚑" },
      ],
      KZ: [
        { text: "Дәрігерге қалай жазылуға болады?", icon: "📅" },
        { text: "Тіркеу орны қайда?", icon: "📍" },
        { text: "Емхананың жұмыс уақыты қандай?", icon: "🕐" },
        { text: "Мұнда қандай анализ тапсыруға болады?", icon: "🔬" },
        { text: "Жедел жәрдем шақыру?", icon: "🚑" },
      ],
    },
  },
  {
    id: "bank",
    isBuiltin: true,
    icon: "🏦",
    name: { RU: "Банк", EN: "Bank", KZ: "Банк" },
    cards: {
      RU: [
        { text: "Как открыть счёт?", icon: "💳" },
        { text: "Где банкомат?", icon: "🏧" },
        { text: "Как взять кредит?", icon: "💰" },
        { text: "Часы работы отделения?", icon: "🕐" },
        { text: "Как перевести деньги?", icon: "💸" },
      ],
      EN: [
        { text: "How to open an account?", icon: "💳" },
        { text: "Where is the ATM?", icon: "🏧" },
        { text: "How to apply for a loan?", icon: "💰" },
        { text: "Branch working hours?", icon: "🕐" },
        { text: "How to transfer money?", icon: "💸" },
      ],
      KZ: [
        { text: "Шот қалай ашуға болады?", icon: "💳" },
        { text: "Банкомат қайда?", icon: "🏧" },
        { text: "Несие қалай алуға болады?", icon: "💰" },
        { text: "Бөлімшенің жұмыс уақыты?", icon: "🕐" },
        { text: "Ақша қалай аударуға болады?", icon: "💸" },
      ],
    },
  },
  {
    id: "airport",
    isBuiltin: true,
    icon: "✈️",
    name: { RU: "Аэропорт", EN: "Airport", KZ: "Әуежай" },
    cards: {
      RU: [
        { text: "Где мой выход на посадку?", icon: "🚪" },
        { text: "Как пройти регистрацию?", icon: "🎫" },
        { text: "Где забрать багаж?", icon: "🧳" },
        { text: "Есть ли Wi-Fi в аэропорту?", icon: "📶" },
        { text: "Где находится такси?", icon: "🚕" },
      ],
      EN: [
        { text: "Where is my boarding gate?", icon: "🚪" },
        { text: "How to check in?", icon: "🎫" },
        { text: "Where to collect baggage?", icon: "🧳" },
        { text: "Is there Wi-Fi in the airport?", icon: "📶" },
        { text: "Where can I find a taxi?", icon: "🚕" },
      ],
      KZ: [
        { text: "Ұшу шлюзім қайда?", icon: "🚪" },
        { text: "Тіркелу қалай жүзеге асырылады?", icon: "🎫" },
        { text: "Багажды қайдан алуға болады?", icon: "🧳" },
        { text: "Әуежайда Wi-Fi бар ма?", icon: "📶" },
        { text: "Такси қайда?", icon: "🚕" },
      ],
    },
  },
  {
    id: "government",
    isBuiltin: true,
    icon: "🏛️",
    name: { RU: "Госуслуги", EN: "Gov Services", KZ: "Мемлекет қызметтері" },
    cards: {
      RU: [
        { text: "Как получить справку?", icon: "📄" },
        { text: "Как оформить документы?", icon: "📋" },
        { text: "Время ожидания в очереди?", icon: "⏳" },
        { text: "Какие документы нужны?", icon: "📁" },
        { text: "Где оплатить госпошлину?", icon: "💳" },
      ],
      EN: [
        { text: "How to get a certificate?", icon: "📄" },
        { text: "How to process documents?", icon: "📋" },
        { text: "How long is the queue?", icon: "⏳" },
        { text: "What documents are needed?", icon: "📁" },
        { text: "Where to pay the state fee?", icon: "💳" },
      ],
      KZ: [
        { text: "Анықтама қалай алуға болады?", icon: "📄" },
        { text: "Құжаттарды қалай рәсімдеу керек?", icon: "📋" },
        { text: "Кезекте күту уақыты қанша?", icon: "⏳" },
        { text: "Қандай құжаттар қажет?", icon: "📁" },
        { text: "Мемлекеттік баж қайда төлеу керек?", icon: "💳" },
      ],
    },
  },
];

const DECKS_STORAGE_KEY = 'avara-icebreaker-decks-v1';
const ACTIVE_DECK_KEY   = 'avara-active-deck-id';

// ─────────────────────────────────────────────
// Gallery Widget
// ─────────────────────────────────────────────
function GalleryWidget({ gallery = [], galleryInterval = 5 }) {
  const [fetchedImages, setFetchedImages] = useState([]);
  const [index, setIndex] = useState(0);
  const [isHovered, setIsHovered] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const autoTimerRef = useRef(null);

  useEffect(() => {
    fetch('/api/gallery-images')
      .then(res => res.json())
      .then(data => setFetchedImages(data.images || []))
      .catch(e => console.error("Gallery fetch failed:", e));
  }, []);

  const allImages = [...gallery, ...fetchedImages];
  const images = allImages.filter((img, i) => allImages.findIndex(m => m.src === img.src) === i);

  const next = useCallback((e) => {
    e?.stopPropagation();
    if (images.length === 0) return;
    setIndex(prev => (prev + 1) % images.length);
    resetTimer();
  }, [images.length]);

  const prev = useCallback((e) => {
    e?.stopPropagation();
    if (images.length === 0) return;
    setIndex(prev => (prev - 1 + images.length) % images.length);
    resetTimer();
  }, [images.length]);

  const resetTimer = () => {
    if (autoTimerRef.current) clearInterval(autoTimerRef.current);
    startTimer();
  };

  const startTimer = useCallback(() => {
    if (images.length <= 1) return;
    autoTimerRef.current = setInterval(() => {
      if (!isHovered && !lightboxOpen) {
        setIndex(p => (p + 1) % images.length);
      }
    }, galleryInterval * 1000);
  }, [images.length, isHovered, lightboxOpen, galleryInterval]);

  useEffect(() => {
    startTimer();
    return () => { if (autoTimerRef.current) clearInterval(autoTimerRef.current); };
  }, [startTimer]);

  useEffect(() => {
    const handleKey = (e) => {
      if (lightboxOpen) {
        if (e.key === 'ArrowRight') next();
        if (e.key === 'ArrowLeft') prev();
        if (e.key === 'Escape') setLightboxOpen(false);
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [lightboxOpen, next, prev]);

  if (images.length === 0) {
    return (
      <div className="wgt-gallery-placeholder">
        <span style={{ opacity: 0.5 }}>No images in /public/assets/gallery/</span>
      </div>
    );
  }

  const cur = images[index] || {};

  const galleryContent = (
    <div
      className={`wgt-gallery ${isHovered ? 'is-hovered' : ''}`}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
    >
      <div
        className="wgt-gallery-main"
        onClick={() => setLightboxOpen(true)}
        style={{ cursor: 'zoom-in' }}
      >
        <AnimatePresence mode="wait">
          <motion.div
            key={index}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.4 }}
            className="wgt-gallery-img-wrap"
          >
            <img src={cur.src} alt={cur.caption || ''} className="wgt-gallery-img" />
            {cur.caption && (
               <div className="wgt-gallery-caption">{cur.caption}</div>
            )}
          </motion.div>
        </AnimatePresence>

        <div className={`wgt-gallery-nav ${isHovered ? 'visible' : ''}`}>
          <button className="wgt-gallery-btn left" onClick={prev}>‹</button>
          <button className="wgt-gallery-btn right" onClick={next}>›</button>
        </div>

        <div className="wgt-gallery-dots">
          {images.map((_, i) => (
            <div key={i} className={`wgt-gallery-dot ${i === index ? 'active' : ''}`} onClick={(e) => { e.stopPropagation(); setIndex(i); resetTimer(); }} />
          ))}
        </div>
      </div>
    </div>
  );

  const lightboxContent = lightboxOpen ? createPortal(
    <AnimatePresence>
      <motion.div
        key="lightbox-overlay"
        className="wgt-lightbox-overlay"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={() => setLightboxOpen(false)}
        style={{ zIndex: 9999999 }}
      >
        <motion.div
          className="wgt-lightbox-content"
          initial={{ scale: 0.85, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          exit={{ scale: 0.85, opacity: 0 }}
          transition={{ type: 'spring', stiffness: 300, damping: 28 }}
          onClick={e => e.stopPropagation()}
        >
          <img src={cur.src} alt={cur.caption || ''} className="wgt-lightbox-img" />
          <button className="wgt-lightbox-close" onClick={() => setLightboxOpen(false)}>✕</button>
          <button className="wgt-lightbox-btn lb-left" onClick={prev}>‹</button>
          <button className="wgt-lightbox-btn lb-right" onClick={next}>›</button>
          {cur.caption && <div className="wgt-lightbox-caption">{cur.caption}</div>}
        </motion.div>
      </motion.div>
    </AnimatePresence>,
    document.body
  ) : null;

  return (
    <>
      {galleryContent}
      {lightboxContent}
    </>
  );
}

// ─────────────────────────────────────────────
// Icebreakers Widget (Card Fan / Drum)
// ─────────────────────────────────────────────
function IcebreakersWidget({ onSendMessage, language, starters = [] }) {
  const [scrollPos, setScrollPos] = useState(0);
  const [isDragging, setIsDragging] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const [containerSize, setContainerSize] = useState({ w: 400, h: 200 });

  const startXRef = useRef(0);
  const startPosRef = useRef(0);
  const autoTimerRef = useRef(null);
  const containerRef = useRef(null);

  const count = starters.length;

  useEffect(() => {
    if (!containerRef.current) return;
    const observer = new ResizeObserver(entries => {
      const { width, height } = entries[0].contentRect;
      setContainerSize({ w: width, h: height });
    });
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, []);

  const handleStart = (e) => {
    setIsDragging(true);
    startXRef.current = e.touches ? e.touches[0].clientX : e.clientX;
    startPosRef.current = scrollPos;
  };

  useEffect(() => {
    if (isDragging || isHovered) {
      if (autoTimerRef.current) clearInterval(autoTimerRef.current);
      return;
    }
    autoTimerRef.current = setInterval(() => {
      setScrollPos(prev => Math.round(prev + 1));
    }, 4500);
    return () => clearInterval(autoTimerRef.current);
  }, [isDragging, isHovered]);

  const availableH = Math.max(80, containerSize.h - 60);
  const availableW = Math.max(100, containerSize.w - 30);
  
  let idealScale = availableH / 185; 
  idealScale = Math.min(1.25, Math.max(0.44, idealScale));
  const maxScaleForWidth = availableW / 148; 
  const currentGlobalScale = Math.min(idealScale, maxScaleForWidth);

  const fanWidthRatio = availableW / (360 * currentGlobalScale);
  const arcCurvature = Math.min(1.0, fanWidthRatio);
  const currentSpacing = (90 * currentGlobalScale) * Math.max(0.4, arcCurvature);

  useEffect(() => {
    if (!isDragging) return;

    const handleMove = (e) => {
      const x = e.touches ? e.touches[0].clientX : e.clientX;
      const deltaPx = x - startXRef.current;
      const deltaCards = deltaPx / currentSpacing;
      setScrollPos(startPosRef.current - deltaCards);
    };

    const handleUp = () => {
      setScrollPos(current => Math.round(current));
      setIsDragging(false);
    };

    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    window.addEventListener('touchmove', handleMove);
    window.addEventListener('touchend', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
      window.removeEventListener('touchmove', handleMove);
      window.removeEventListener('touchend', handleUp);
    };
  }, [isDragging, currentSpacing]);

  return (
    <div 
      ref={containerRef}
      className={`wgt-breaker-2d-container ${isDragging ? 'grabbing' : ''}`}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={() => setIsHovered(false)}
      style={{ touchAction: 'none', userSelect: 'none', overflow: 'hidden' }}
    >
      <div 
        className="wgt-breaker-fan-area"
        onMouseDown={handleStart}
        onTouchStart={handleStart}
      >
        {starters.map((item, i) => {
          let rel = i - (scrollPos % count);
          if (rel > count / 2) rel -= count;
          if (rel < -count / 2) rel += count;

          const pos = rel; 
          const isActive = Math.abs(pos) < 0.5;
          const isFar = Math.abs(pos) > 2.5;

          const rotate = pos * 20 * Math.max(0.4, arcCurvature); 
          const tightPos = Math.sign(pos) * Math.pow(Math.abs(pos), 0.9); 
          const translateX = tightPos * currentSpacing * 0.95;
          
          const liftFactor = Math.max(0, 1 - Math.abs(pos) * 0.65);
          const lift = liftFactor * 45 * currentGlobalScale;
          
          const fanDip = (pos * pos) * 10 * currentGlobalScale * Math.max(0.2, arcCurvature);
          const bottomPush = availableH * 0.28; 
          const translateY = fanDip - lift + bottomPush;
          
          const scale = (isActive ? 1.25 : 0.76) * currentGlobalScale;
          let opacity = isFar ? 0 : Math.max(0, 1 - Math.abs(pos) * 0.45);

          if (fanWidthRatio < 0.5 && !isActive) {
            opacity *= Math.max(0, (fanWidthRatio - 0.25) * 4);
          }

          return (
            <div 
              key={i}
              className={`wgt-breaker-card-2d ${isActive ? 'active' : ''}`}
              style={{
                transform: `translate(-50%, -50%) translateX(${translateX}px) translateY(${translateY}px) rotate(${rotate}deg) scale(${scale})`,
                opacity: opacity,
                zIndex: Math.round(100 - Math.abs(pos) * 20),
                transition: isDragging ? 'none' : 'all 0.5s cubic-bezier(0.2, 0.8, 0.2, 1)',
                pointerEvents: isActive ? 'auto' : 'none',
                left: '50%',
                top: '50%',
                visibility: opacity <= 0 ? 'hidden' : 'visible'
              }}
              onClick={() => !isDragging && onSendMessage && onSendMessage(item.text)}
            >
              <div className="wgt-breaker-card-inner">
                <div className="wgt-card-icon">{item.icon}</div>
                <div className="wgt-card-text">{item.text}</div>
              </div>
            </div>
          );
        })}
      </div>
      <div className="wgt-breaker-hint">{language === 'EN' ? '← SWIPE CARDS →' : language === 'KZ' ? '← КАРТАЛАРДЫ ТАРТЫҢЫЗ →' : '← ТЯНИТЕ КАРТЫ →'}</div>
    </div>
  );
}

const WIDGET_CONTENT = { 
  chat: ChatWidget, 
  clock: ClockWidget, 
  notes: NotesWidget, 
  todo: TodoWidget, 
  weather: WeatherWidget, 
  currency: CurrencyWidget,
  links: LinksWidget,
  icebreakers: IcebreakersWidget,
  gallery: GalleryWidget
};

// ─────────────────────────────────────────────
// Single Draggable/Resizable Widget Component
// ─────────────────────────────────────────────
function Widget({ id, data, onRemove, onDragEnd, onResizeEnd, onSelect, extraProps, uiScale }) {
  const ref = useRef(null);
  const def = WIDGET_DEFS[data.type];

  const isDragging = useRef(false);
  const isResizing = useRef(false);

  const renderContent = () => {
    const Component = WIDGET_CONTENT[data.type];
    if (!Component) return null;
    return (
      <Component 
        messages={extraProps?.messages || []} 
        status={extraProps?.status} 
        language={extraProps?.language}
        onSendMessage={extraProps?.onSendMessage} 
        gallery={extraProps?.gallery || []}
        galleryInterval={extraProps?.galleryInterval || 5}
        starters={extraProps?.starters || []}
      />
    );
  };

  const getCoords = (e) => {
    const ev = e.touches ? e.touches[0] : e;
    return { x: ev.clientX, y: ev.clientY };
  };

  const handleDragStart = useCallback((e) => {
    if (e.target.closest('button') || e.target.closest('input') || e.target.closest('textarea')) return;
    if (e.target.closest('.wgt-gallery-main')) return;
    
    onSelect(id);
    const el = ref.current;
    if (!el) return;
    
    el.classList.add('wgt-dragging');
    document.body.classList.add('dragging-active');
    el.style.transition = 'none';
    isDragging.current = true;

    const { x: startX, y: startY } = getCoords(e);
    const rect = el.getBoundingClientRect();
    const offsetX = startX - rect.left;
    const offsetY = startY - rect.top;

    const onMove = (ev) => {
      const { x: curX, y: curY } = getCoords(ev);
      const canvas = document.getElementById('widget-layer-canvas');
      const cw = canvas?.clientWidth || window.innerWidth;
      const ch = canvas?.clientHeight || window.innerHeight;
      
      let rawX = curX - offsetX;
      let rawY = curY - offsetY;
      
      const SNAP = 20;
      const canvasRect = document.getElementById('widget-layer-canvas')?.getBoundingClientRect() || { left: 0, top: 0 };
      const designX = (rawX - canvasRect.left) / uiScale;
      const designY = (rawY - canvasRect.top)  / uiScale;
      const snappedDesignX = Math.round(designX / SNAP) * SNAP;
      const snappedDesignY = Math.round(designY / SNAP) * SNAP;
      
      let x = canvasRect.left + snappedDesignX * uiScale;
      let y = canvasRect.top  + snappedDesignY * uiScale;

      x = Math.max(8, Math.min(cw - el.offsetWidth - 8, x));
      y = Math.max(8, Math.min(ch - el.offsetHeight - 8, y));
      
      el.style.left = x + 'px';
      el.style.top = y + 'px';

      const others = Array.from(document.querySelectorAll('.wgt'))
        .filter(node => node !== el && !node.classList.contains('wgt-mobile'));

      others.forEach(otherNode => {
        const r1 = { x, y, w: el.offsetWidth, h: el.offsetHeight };
        const r2 = { 
          x: parseInt(otherNode.style.left) || 0, 
          y: parseInt(otherNode.style.top) || 0, 
          w: otherNode.offsetWidth, 
          h: otherNode.offsetHeight 
        };

        const overlapX = Math.max(0, Math.min(r1.x + r1.w, r2.x + r2.w) - Math.max(r1.x, r2.x));
        const overlapY = Math.max(0, Math.min(r1.y + r1.h, r2.y + r2.h) - Math.max(r1.y, r2.y));
        const area = overlapX * overlapY;
        const minArea = Math.min(r1.w * r1.h, r2.w * r2.h);

        if (area > minArea * 0.5) {
          const candidates = [
            { x: r1.x - r2.w - 16, y: r2.y, d: Math.abs(r2.x - (r1.x - r2.w - 16)) },
            { x: r1.x + r1.w + 16, y: r2.y, d: Math.abs(r2.x - (r1.x + r1.w + 16)) },
            { x: r2.x, y: r1.y - r2.h - 16, d: Math.abs(r2.y - (r1.y - r2.h - 16)) },
            { x: r2.x, y: r1.y + r1.h + 16, d: Math.abs(r2.y - (r1.y + r1.h + 16)) }
          ];
          const valid = candidates.filter(c => 
            c.x >= 8 && (c.x + r2.w) <= cw - 8 && 
            c.y >= 8 && (c.y + r2.h) <= ch - 8
          );
          if (valid.length > 0) {
            const best = valid.sort((a,b) => a.d - b.d)[0];
            otherNode.style.left = Math.round(best.x / SNAP) * SNAP + 'px';
            otherNode.style.top = Math.round(best.y / SNAP) * SNAP + 'px';
            otherNode.setAttribute('data-pushed', 'true');
          }
        }
      });
    };

    const onUp = () => {
      el.classList.remove('wgt-dragging');
      el.style.transition = '';
      const canvas = document.getElementById('widget-layer-canvas');
      const rect2 = el.getBoundingClientRect();
      const canvasRect = canvas?.getBoundingClientRect() || { left: 0, top: 0 };
      const snapGrid = 20; 
      const rawX = (rect2.left - canvasRect.left) / uiScale;
      const rawY = (rect2.top  - canvasRect.top)  / uiScale;
      const finalX = Math.round(rawX / snapGrid) * snapGrid;
      const finalY = Math.round(rawY / snapGrid) * snapGrid;
      onDragEnd(id, finalX, finalY, true); 
      document.body.classList.remove('dragging-active');
      isDragging.current = false;
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.removeEventListener('touchmove', onMove);
      document.removeEventListener('touchend', onUp);
    };

    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    document.addEventListener('touchmove', onMove, { passive: false });
    document.addEventListener('touchend', onUp);
  }, [id, onDragEnd, onSelect, uiScale]);

  const handleResizeStart = useCallback((e) => {
    e.stopPropagation();
    onSelect(id);
    const el = ref.current;
    if (!el) return;
    el.classList.add('wgt-dragging');
    document.body.classList.add('dragging-active');
    el.style.transition = 'none';
    isResizing.current = true;
    const { x: startX, y: startY } = getCoords(e);
    const startW = el.offsetWidth;
    const startH = el.offsetHeight;
    let rafId = null;
    const onMove = (ev) => {
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const { x: curX, y: curY } = getCoords(ev);
        const w = Math.max(200, startW + curX - startX);
        const h = Math.max(120, startH + curY - startY);
        el.style.width = w + 'px';
        el.style.height = h + 'px';
      });
    };
    const onUp = () => {
      if (rafId) cancelAnimationFrame(rafId);
      el.classList.remove('wgt-dragging');
      el.style.transition = '';
      const el2 = ref.current;
      if (el2) onResizeEnd(id, el2.offsetWidth / uiScale, el2.offsetHeight / uiScale);
      document.body.classList.remove('dragging-active');
      isResizing.current = false;
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.removeEventListener('touchmove', onMove);
      document.removeEventListener('touchend', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
    document.addEventListener('touchmove', onMove, { passive: false });
    document.addEventListener('touchend', onUp);
  }, [id, onResizeEnd, onSelect, uiScale]);

  if (!def) return null;
  const scaled = scaleRect(data, uiScale);
  const cw = window.innerWidth;
  const ch = window.innerHeight;
  const renderedW = Math.min(scaled.w, cw - 16);
  const renderedH = Math.min(scaled.h, ch - 16);
  const clampedX = Math.max(8, Math.min(cw - renderedW - 8, scaled.x));
  const clampedY = Math.max(8, Math.min(ch - renderedH - 8, scaled.y));

  const isActive = isDragging.current || isResizing.current;
  const widgetStyles = { 
    left: clampedX, top: clampedY, width: renderedW, height: renderedH, 
    zIndex: data.z || 20,
    transition: isActive ? 'none' : 'left 0.3s ease, top 0.3s ease, width 0.3s ease, height 0.3s ease, background 0.3s ease, backdrop-filter 0.3s ease, border-color 0.3s ease'
  };

  return (
    <div ref={ref} className={`wgt ${data.transparent ? 'transparent' : ''}`} style={widgetStyles} data-widget-id={id}>
      <div className="wgt-header" onMouseDown={handleDragStart} onTouchStart={handleDragStart}>
        <div className="wgt-title">
          <span className="wgt-title-icon">{def.icon}</span>
          <span className="wgt-title-text">{WIDGET_LABELS[extraProps?.language || 'RU'][data.type]?.name || def.name}</span>
        </div>
        <button className="wgt-close-btn" onMouseDown={e => e.stopPropagation()} onClick={() => onRemove(id)}>✕</button>
      </div>
      <div className="wgt-body">
        {renderContent()}
      </div>
      <div className="wgt-resize" onMouseDown={handleResizeStart} onTouchStart={handleResizeStart}>
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
          <path d="M9 1L1 9M9 5L5 9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────
// Widget Manager Panel (slide-in with Tabs)
// ─────────────────────────────────────────────
function WidgetManagerPanel({ 
  open, onClose, widgets, order, onReorder, onToggle, onToggleTransparent, language, 
  currentTemplateId, customTemplates, onApplyTemplate, onSaveTemplate, onDeleteTemplate, 
  autoSwitch, onToggleAutoSwitch, uiScale, onUiScaleChange,
  allDecks, activeDeckId, onSwitchDeck, customDecks, onSaveCustomDecks
}) {
  const t = WIDGET_LABELS[language || 'RU'];
  const trans = TRANSLATIONS[language || 'RU'];
  const [activeTab, setActiveTab] = useState('widgets');
  const [showSaveAs, setShowSaveAs] = useState(false);
  const [newName, setNewName] = useState('');
  const [showDeckEditor, setShowDeckEditor] = useState(false);
  const [previewDeckId, setPreviewDeckId] = useState(null);
  const [draftDeck, setDraftDeck] = useState({ name: '', icon: '📝', cards: { RU: [], EN: [], KZ: [] } });

  const mergedTemplates = { ...BASE_TEMPLATES };
  Object.keys(customTemplates).forEach(id => {
    if (mergedTemplates[id]) {
      mergedTemplates[id] = { ...customTemplates[id], isBase: true, isOverridden: true, nameKey: BASE_TEMPLATES[id].nameKey };
    } else {
      mergedTemplates[id] = customTemplates[id];
    }
  });

  const allTemplates = Object.values(mergedTemplates);
  const handleSave = () => { if (!newName.trim()) return; onSaveTemplate(newName.trim()); setNewName(''); setShowSaveAs(false); };
  const isIcebreakersOn = Object.values(widgets).some(w => w.type === 'icebreakers' && w.active !== false);

    const tabItemsList = [
        { key: 'widgets', label: trans.tabWidgets },
        { key: 'layouts', label: trans.tabLayouts },
        isIcebreakersOn && { key: 'icebreakers', label: trans.tabIcebreakers },
    ].filter(Boolean);

    return (
        <div className={`wgt-panel-overlay ${open ? 'open' : ''}`} onClick={e => e.target === e.currentTarget && onClose()}>
            <div className="wgt-panel" style={{ display: 'flex', flexDirection: 'column' }}>
                <div className="wgt-panel-header">
                    <span className="wgt-panel-title">{t.panelTitle}</span>
                    <button className="wgt-panel-close" onClick={onClose}>✕</button>
                </div>

                <div className="wgt-manual-tabs">
                    {tabItemsList.map(tab => (
                        <button 
                            key={tab.key}
                            className={`wgt-manual-tab-btn ${activeTab === tab.key ? 'active' : ''}`}
                            onClick={() => setActiveTab(tab.key)}
                        >
                            {tab.label}
                        </button>
                    ))}
                </div>

                <div className="wgt-panel-body-container" style={{ flex: 1, overflowY: 'auto' }}>
                    {activeTab === 'widgets' && (
                        <div className="wgt-tab-content">
                            <div className="wgt-section" style={{ marginTop: 0 }}>
                                    <div className="wgt-section-title" style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
                                        {trans.tabWidgets}
                                        <Tooltip title={trans.widgetToggleTip}>
                                            <QuestionCircleOutlined style={{ fontSize: 14, color: 'var(--apple-blue)', opacity: 0.7, cursor: 'help' }} />
                                        </Tooltip>
                                    </div>
                                <Reorder.Group axis="y" values={order} onReorder={onReorder} className="wgt-reorder-group" style={{ overflowY: 'visible' }}>
                                    {order.map((type) => {
                                        const def = WIDGET_DEFS[type]; if (!def) return null;
                                        const widget = Object.values(widgets).find(w => w.type === type);
                                        const isOn = widget ? widget.active !== false : false;
                                        const isTransparent = widget?.transparent || false;
                                        return (
                                            <Reorder.Item key={type} value={type} className="wgt-reorder-item">
                                                <div className="wgt-toggle-group">
                                                    <div className="wgt-toggle-card">
                                                        <div className="wgt-tc-left">
                                                            <div className="wgt-tc-icon">{def.icon}</div>
                                                                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                                                    <div className="wgt-tc-name" style={{ fontSize: 14, fontWeight: 600 }}>{t[type]?.name || type}</div>
                                                                </div>
                                                        </div>
                                                        <Switch size="small" checked={isOn} onChange={(val) => onToggle(type, val)} />
                                                    </div>
                                                    {isOn && (
                                                        <div className="wgt-sub-option">
                                                             <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                                                 <span className="wgt-sub-label" style={{ fontSize: 13, color: 'rgba(255,255,255,0.5)' }}>{t.glassLabel}</span>
                                                             </div>
                                                            <Switch size="small" checked={isTransparent} onChange={(val) => onToggleTransparent(type, val)} />
                                                        </div>
                                                    )}
                                                </div>
                                            </Reorder.Item>
                                        );
                                    })}
                                </Reorder.Group>
                            </div>
                        </div>
                    )}

                    {activeTab === 'layouts' && (
                        <div className="wgt-tab-content">
                            <div className="wgt-section" style={{ marginTop: 0 }}>
                                <div className="wgt-section-title" style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16 }}>
                                    {trans.templateManager}
                                    <Tooltip title={trans.templateTip || "Manage your screen layouts"}>
                                        <QuestionCircleOutlined style={{ fontSize: 14, color: 'var(--apple-blue)', opacity: 0.7, cursor: 'help' }} />
                                    </Tooltip>
                                </div>
                                <div className="wgt-template-list">
                                    {allTemplates.map(tmpl => (
                                        <div key={tmpl.id} className={`wgt-template-row ${currentTemplateId === tmpl.id ? 'active' : ''}`} onClick={() => onApplyTemplate(tmpl.id)}>
                                            <div className="wgt-template-info"><span className="wgt-template-dot" /><span className="wgt-template-name">{tmpl.isBase ? trans[tmpl.nameKey] : tmpl.name}</span></div>
                                            <div className="wgt-template-row-actions">
                                                <Tooltip title={trans.templateOverwrite}>
                                                    <button className="wgt-template-action-btn overwrite" onClick={(e) => { e.stopPropagation(); onSaveTemplate(tmpl.isBase ? trans[tmpl.nameKey] : tmpl.name, tmpl.id); }}>
                                                        <SaveOutlined />
                                                    </button>
                                                </Tooltip>
                                                {!tmpl.isBase && (
                                                    <Tooltip title={trans.templateDelete}>
                                                        <button className="wgt-template-action-btn delete" onClick={(e) => { e.stopPropagation(); onDeleteTemplate(tmpl.id); }}>
                                                            <DeleteOutlined />
                                                        </button>
                                                    </Tooltip>
                                                )}
                                            </div>
                                        </div>
                                    ))}
                                </div>
                                <div className="wgt-template-footer">
                                    {showSaveAs ? (
                                        <div className="wgt-new-template-box">
                                            <Input autoFocus placeholder={trans.templateNew} value={newName} onChange={e => setNewName(e.target.value)} onKeyDown={e => e.key === 'Enter' && handleSave()} />
                                            <div className="wgt-new-btns">
                                                <Button type="primary" size="small" block onClick={handleSave}>OK</Button>
                                                <Button size="small" onClick={() => setShowSaveAs(false)}>✕</Button>
                                            </div>
                                        </div>
                                    ) : (
                                        <Button block type="dashed" icon={<PlusOutlined />} onClick={() => setShowSaveAs(true)} style={{ height: 44, borderRadius: 12, background: 'rgba(255,255,255,0.02)', color: 'rgba(255,255,255,0.6)' }}>
                                            {trans.templateSave}
                                        </Button>
                                    )}
                                </div>
                            </div>

                            <div className="wgt-section" style={{ marginTop: 24, borderTop: '1px solid rgba(255,255,255,0.05)', paddingTop: 20 }}>
                                <div className="wgt-premium-setting-row">
                                    <div className="wgt-premium-label-box">
                                        <span className="wgt-sub-label">{t.autoSwitch}</span>
                                        <Tooltip title={trans.autoSwitchTip}>
                                            <QuestionCircleOutlined style={{ fontSize: 14, color: 'var(--apple-blue)', opacity: 0.7, cursor: 'help' }} />
                                        </Tooltip>
                                    </div>
                                    <Switch size="small" checked={autoSwitch} onChange={(val) => onToggleAutoSwitch(val)} />
                                </div>

                                <div className="wgt-premium-scale-box" style={{ marginTop: 20 }}>
                                    <div className="wgt-premium-label-row">
                                        <div className="wgt-premium-label-box">
                                            <span className="wgt-sub-label" style={{ fontSize: 13, color: 'rgba(255,255,255,0.5)' }}>{language === 'EN' ? 'Widget Scale' : 'Масштаб виджетов'}</span>
                                            <Tooltip title={trans.widgetScaleTip}>
                                                <QuestionCircleOutlined style={{ fontSize: 14, color: 'var(--apple-blue)', opacity: 0.7, cursor: 'help' }} />
                                            </Tooltip>
                                        </div>
                                        <div className="setting-value-badge">{Math.round(uiScale * 100)}%</div>
                                    </div>
                                    <SimpleRange min={UI_SCALE_MIN} max={UI_SCALE_MAX} step={0.05} value={uiScale} onChange={onUiScaleChange} />
                                </div>
                            </div>
                        </div>
                    )}

                    {activeTab === 'icebreakers' && (
                        <div className="wgt-tab-content">
                            <div className="wgt-section" style={{ marginTop: 0 }}>
                                <div className="wgt-section-title" style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16 }}>
                                    {trans.tabIcebreakers}
                                    <Tooltip title={trans.icebreakersTip || "Choose or create decks for the Icebreakers widget"}>
                                        <QuestionCircleOutlined style={{ fontSize: 14, color: 'var(--apple-blue)', opacity: 0.7, cursor: 'help' }} />
                                    </Tooltip>
                                </div>
                                <div className="wgt-template-list">
                                    {allDecks.map(deck => (
                                        <div key={deck.id}>
                                            <div className={`wgt-template-row ${activeDeckId === deck.id ? 'active' : ''}`} onClick={() => onSwitchDeck(deck.id)} style={{ cursor: 'pointer', marginBottom: previewDeckId === deck.id ? 4 : 8 }}>
                                                <div className="wgt-template-info"><span className="wgt-template-dot" /><span className="wgt-template-name">{deck.icon} {deck.name[language] || deck.name['RU']}</span></div>
                                                <div className="wgt-template-row-actions" style={{ opacity: 1 }}>
                                                    <Tooltip title={trans.deckPreview}>
                                                        <button className="wgt-template-action-btn overwrite" style={{ color: '#fff' }} onClick={e => { e.stopPropagation(); setPreviewDeckId(previewDeckId === deck.id ? null : deck.id); }}>
                                                            <EyeOutlined />
                                                        </button>
                                                    </Tooltip>
                                                    {!deck.isBuiltin && (
                                                        <Tooltip title={trans.deckDelete}>
                                                            <button className="wgt-template-action-btn delete" onClick={e => { e.stopPropagation(); const next = customDecks.filter(d => d.id !== deck.id); onSaveCustomDecks(next); if (activeDeckId === deck.id) onSwitchDeck('general'); }}>
                                                                <DeleteOutlined />
                                                            </button>
                                                        </Tooltip>
                                                    )}
                                                </div>
                                            </div>
                                            {previewDeckId === deck.id && (() => {
                                                const cards = deck.cards[language] || deck.cards['RU'] || [];
                                                return (
                                                    <div style={{ background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '12px 16px', marginBottom: 12, fontSize: 13, border: '1px solid rgba(255,255,255,0.05)', color: 'rgba(255,255,255,0.85)' }}>
                                                        {cards.map((c, i) => (<div key={i} style={{ padding: '6px 0', borderBottom: i < cards.length - 1 ? '1px solid rgba(255,255,255,0.03)' : 'none', display: 'flex', gap: 10, alignItems: 'center' }}><span style={{ fontSize: 16 }}>{c.icon}</span> <span>{c.text}</span></div>))}
                                                    </div>
                                                );
                                            })()}
                                        </div>
                                    ))}
                                </div>
                                {showDeckEditor ? (
                                    <div style={{ border: '1px solid rgba(255,255,255,0.1)', borderRadius: 16, padding: 20, marginTop: 12, background: 'rgba(255,255,255,0.02)' }}>
                                        <div style={{ fontWeight: 600, marginBottom: 16, fontSize: 15, color: '#fff' }}>{trans.deckNew}</div>
                                        <div style={{ display: 'flex', gap: 10, marginBottom: 16 }}>
                                            <Input placeholder="🚀" value={draftDeck.icon} onChange={e => setDraftDeck(p => ({ ...p, icon: e.target.value }))} style={{ width: 54, textAlign: 'center' }} maxLength={4} />
                                            <Input placeholder={trans.deckNamePlaceholder} value={draftDeck.name} onChange={e => setDraftDeck(p => ({ ...p, name: e.target.value }))} style={{ flex: 1 }} />
                                        </div>
                                        <div style={{ fontSize: 12, marginBottom: 8, opacity: 0.5, color: '#fff' }}>{trans.deckCards}:</div>
                                        <Input.TextArea rows={5} placeholder={trans.deckCardsPlaceholder} value={(draftDeck.cards[language] || []).map(c => c.text).join('\n')} onChange={e => { const lines = e.target.value.split('\n').filter(Boolean); const cards = lines.map(t => ({ text: t, icon: draftDeck.icon || '💬' })); setDraftDeck(p => ({ ...p, cards: { ...p.cards, [language]: cards } })); }} style={{ width: '100%', resize: 'none', minHeight: 120 }} />
                                        <div style={{ display: 'flex', gap: 10, marginTop: 20 }}>
                                            <Button type="primary" size="small" style={{ flex: 1, borderRadius: 8, height: 36 }} onClick={() => { if (!draftDeck.name.trim()) return; const newDeck = { ...draftDeck, id: `custom_${Date.now()}`, isBuiltin: false, name: { RU: draftDeck.name, EN: draftDeck.name, KZ: draftDeck.name } }; onSaveCustomDecks([...customDecks, newDeck]); setDraftDeck({ name: '', icon: '📝', cards: { RU: [], EN: [], KZ: [] } }); setShowDeckEditor(false); }}>{trans.deckSave}</Button>
                                            <Button size="small" style={{ flex: 1, borderRadius: 8, height: 36 }} onClick={() => setShowDeckEditor(false)}>{trans.deckCancel}</Button>
                                        </div>
                                    </div>
                                ) : <Button block type="dashed" icon={<PlusOutlined />} style={{ marginTop: 12, height: 44, borderRadius: 12, background: 'rgba(255,255,255,0.02)', color: 'rgba(255,255,255,0.6)' }} onClick={() => setShowDeckEditor(true)}>{trans.deckNew}</Button>}
                            </div>
                        </div>
                    )}
                </div>

                <div className="wgt-panel-footer" style={{ padding: '20px' }}>
                    <Button block size="large" onClick={onClose} style={{ borderRadius: 12, background: 'rgba(255,255,255,0.05)', color: '#fff', border: '1px solid rgba(255,255,255,0.1)' }}>
                        {t.closeBtn}
                    </Button>
                </div>
            </div>
        </div>
    );
}

// ─────────────────────────────────────────────
// Load/Save helpers
// ─────────────────────────────────────────────
const TEMPLATE_STORAGE_KEY = 'nika-templates-v1';

function migrateWidgets(widgets, order) {
  const allKeys = Object.keys(WIDGET_DEFS);
  let updatedOrder = order ? [...order] : [];
  let updatedWidgets = widgets ? { ...widgets } : {};
  let changed = false;

  allKeys.forEach(key => {
    if (!updatedOrder.includes(key)) {
      updatedOrder.push(key);
      changed = true;
    }
    const exists = Object.values(updatedWidgets).some(w => w.type === key);
    if (!exists) {
      const def = WIDGET_DEFS[key];
      const instanceId = `${key}-${Math.random().toString(36).slice(2, 9)}`;
      updatedWidgets[instanceId] = {
        type: key,
        x: def ? def.defaultPos.x : 20,
        y: def ? def.defaultPos.y : 60,
        w: def ? def.defaultSize.w : 250,
        h: def ? def.defaultSize.h : 200,
        active: false
      };
      changed = true;
    }
  });
  return { widgets: updatedWidgets, order: updatedOrder, changed };
}

function loadWidgets() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.widgets && parsed.order) {
        if (parsed.autoSwitch === undefined) parsed.autoSwitch = true;
        
        const migrated = migrateWidgets(parsed.widgets, parsed.order);
        if (migrated.changed) {
          parsed.widgets = migrated.widgets;
          parsed.order = migrated.order;
          localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
        }

        return parsed;
      }
      const migrated = migrateWidgets(parsed, Object.keys(WIDGET_DEFS));
      return { widgets: migrated.widgets, order: migrated.order, templateId: null, autoSwitch: true };
    }
  } catch {}
  const migrated = migrateWidgets({}, Object.keys(WIDGET_DEFS));
  return { widgets: migrated.widgets, order: migrated.order, templateId: null, autoSwitch: true };
}

function loadCustomTemplates() {
  try {
    const raw = localStorage.getItem(TEMPLATE_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch { return {}; }
}

function saveWidgets(data) { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); }

// ─────────────────────────────────────────────
// Main WidgetLayer (exported)
// ─────────────────────────────────────────────
export default function WidgetLayer({ panelOpen, onPanelClose, messages, status, onSendMessage, onWidgetsChange, language, gallery, galleryInterval }) {
  const [data, setData] = useState(() => loadWidgets());
  const [uiScale, setUiScale] = useState(() => {
    const saved = localStorage.getItem(UI_SCALE_KEY);
    return saved ? parseFloat(saved) : UI_SCALE_DEFAULT;
  });

  const [customDecks, setCustomDecks] = useState(() => { try { return JSON.parse(localStorage.getItem(DECKS_STORAGE_KEY)) || []; } catch { return []; } });
  const [activeDeckId, setActiveDeckId] = useState(() => localStorage.getItem(ACTIVE_DECK_KEY) || 'general');

  const allDecks = useMemo(() => [...BUILTIN_DECKS, ...customDecks], [customDecks]);
  const activeDeck = useMemo(() => allDecks.find(d => d.id === activeDeckId) || BUILTIN_DECKS[0], [allDecks, activeDeckId]);
  const currentStarters = useMemo(() => activeDeck.cards[language] || activeDeck.cards['RU'] || [], [activeDeck, language]);

  const handleSwitchDeck = useCallback((id) => { setActiveDeckId(id); localStorage.setItem(ACTIVE_DECK_KEY, id); }, []);
  const handleSaveCustomDecks = useCallback((decks) => { setCustomDecks(decks); localStorage.setItem(DECKS_STORAGE_KEY, JSON.stringify(decks)); }, []);
  const [customTemplates, setCustomTemplates] = useState(() => loadCustomTemplates());
  const { widgets, order, templateId } = data;

  const handleUiScaleChange = useCallback((newScale) => {
    const clamped = Math.min(UI_SCALE_MAX, Math.max(UI_SCALE_MIN, newScale));
    setUiScale(clamped);
    localStorage.setItem(UI_SCALE_KEY, String(clamped));
    setData(prev => {
      let changed = false;
      const nextWidgets = { ...prev.widgets };
      Object.entries(prev.widgets).forEach(([id, w]) => {
        const renderedW = w.w * clamped; const renderedH = w.h * clamped;
        const maxX = Math.max(8, (window.innerWidth - renderedW - 8) / clamped);
        const maxY = Math.max(8, (window.innerHeight - renderedH - 8) / clamped);
        const newX = Math.min(w.x, maxX); const newY = Math.min(w.y, maxY);
        if (newX !== w.x || newY !== w.y) { changed = true; nextWidgets[id] = { ...w, x: newX, y: newY }; }
      });
      return changed ? { ...prev, widgets: nextWidgets } : prev;
    });
  }, []);

  useEffect(() => { document.documentElement.style.setProperty('--widget-scale', String(uiScale)); }, [uiScale]);
  const zCounter = useRef(100);
  const customTemplatesRef = useRef(customTemplates);
  useEffect(() => { customTemplatesRef.current = customTemplates; }, [customTemplates]);
  const isPhoneRef = useRef(window.innerWidth < 768);
  const autoSwitchRef = useRef(true);
  useEffect(() => { autoSwitchRef.current = data.autoSwitch; }, [data.autoSwitch]);

  useEffect(() => {
    let resizeTimer;
    const handleResize = () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => {
        const curIsPhone = window.innerWidth < 768; const prevIsPhone = isPhoneRef.current;
        const crossedBoundary = curIsPhone !== prevIsPhone; isPhoneRef.current = curIsPhone;
        if (document.querySelector('.wgt-dragging')) return;

        let nextScale = uiScale;
        if (crossedBoundary && autoSwitchRef.current !== false) {
          const targetId = curIsPhone ? 'phone' : 'pc';
          const tmpl = customTemplatesRef.current[targetId] || BASE_TEMPLATES[targetId];
          if (tmpl) {
            nextScale = tmpl.uiScale !== undefined ? tmpl.uiScale : (targetId === 'phone' ? 0.8 : 1.0);
            const migrated = migrateWidgets(tmpl.widgets, tmpl.order);
            setData(prev => ({ ...prev, widgets: migrated.widgets, order: migrated.order, templateId: tmpl.id }));
          }
        }

        if (nextScale !== uiScale) {
          setUiScale(nextScale);
          localStorage.setItem(UI_SCALE_KEY, String(nextScale));
        }
      }, 50);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [uiScale]);

  useEffect(() => {
    const syncTemplates = async () => {
      try {
        const serverTemplates = await fetchTemplates();
        if (serverTemplates && Object.keys(serverTemplates).length > 0) {
          setCustomTemplates(serverTemplates);
          localStorage.setItem(TEMPLATE_STORAGE_KEY, JSON.stringify(serverTemplates));
        }
      } catch (err) { console.error("Failed to sync templates from server:", err); }
    };
    if (panelOpen || Object.keys(customTemplates).length === 0) syncTemplates();
  }, [panelOpen]);

  useEffect(() => {
    if (Object.keys(widgets).length === 0 && !templateId) {
      const detected = window.innerWidth < 480 ? 'phone' : 'pc'; const tmpl = BASE_TEMPLATES[detected];
      const migrated = migrateWidgets(tmpl.widgets, tmpl.order);
      setData(prev => ({ ...prev, widgets: migrated.widgets, order: migrated.order, templateId: tmpl.id }));
    }
  }, []);

  const handleApplyTemplate = (id) => {
    const tmpl = customTemplates[id] || BASE_TEMPLATES[id]; if (!tmpl) return;
    const migrated = migrateWidgets(tmpl.widgets, tmpl.order);
    setData(prev => ({ ...prev, widgets: migrated.widgets, order: migrated.order, templateId: tmpl.id }));
    if (tmpl.uiScale !== undefined) {
      handleUiScaleChange(tmpl.uiScale);
    } else {
      handleUiScaleChange(tmpl.id === 'phone' ? 0.8 : 1.0);
    }
  };

  const handleSaveTemplate = (name, existingId = null) => {
    const id = existingId || uid();
    const newTmpl = { id, name, widgets: { ...widgets }, order: [...order], uiScale: uiScale, isBase: false };
    const nextCustom = { ...customTemplates, [id]: newTmpl };
    setCustomTemplates(nextCustom); localStorage.setItem(TEMPLATE_STORAGE_KEY, JSON.stringify(nextCustom));
    saveTemplates(nextCustom).catch(err => console.error("Cloud sync failed:", err));
    setData(prev => ({ ...prev, templateId: id }));
  };

  const handleDeleteTemplate = (id) => {
    const nextCustom = { ...customTemplates }; delete nextCustom[id];
    setCustomTemplates(nextCustom); localStorage.setItem(TEMPLATE_STORAGE_KEY, JSON.stringify(nextCustom));
    saveTemplates(nextCustom).catch(err => console.error("Cloud sync failed:", err));
    if (templateId === id) setData(prev => ({ ...prev, templateId: null }));
  };

  useEffect(() => {
    const t = setTimeout(() => { saveWidgets(data); if (onWidgetsChange) onWidgetsChange(data.widgets); }, 300);
    return () => clearTimeout(t);
  }, [data]);

  const handleSelect = useCallback((id) => {
    setData(prev => ({ ...prev, widgets: { ...prev.widgets, [id]: { ...prev.widgets[id], z: ++zCounter.current } } }));
  }, []);

  const clampToViewport = (x, y, w, h) => {
    const cw = window.innerWidth; const ch = window.innerHeight;
    const clampedX = Math.max(8, Math.min(cw - w - 8, x)); const clampedY = Math.max(8, Math.min(ch - h - 8, y));
    return { x: clampedX, y: clampedY };
  };

  const handleToggle = (type, shouldShow) => {
    setData(prev => {
      const nextWidgets = { ...prev.widgets };
      const existingKey = Object.keys(nextWidgets).find(k => nextWidgets[k].type === type);
      if (existingKey) {
        const w = nextWidgets[existingKey]; const { x, y } = clampToViewport(w.x, w.y, w.w || 200, w.h || 120);
        nextWidgets[existingKey] = { ...w, x, y, active: shouldShow, z: ++zCounter.current };
        return { ...prev, widgets: nextWidgets };
      } else if (shouldShow) {
        const def = WIDGET_DEFS[type]; const id = uid();
        const raw = def.defaultPos || { x: 80 + Math.random() * 160, y: 80 + Math.random() * 80 };
        const pos = clampToViewport(raw.x, raw.y, def.defaultSize.w, def.defaultSize.h);
        nextWidgets[id] = { type, x: pos.x, y: pos.y, w: def.defaultSize.w, h: def.defaultSize.h, z: ++zCounter.current, active: true, transparent: type === 'chat' ? true : false };
        return { ...prev, widgets: nextWidgets };
      }
      return prev;
    });
  };

  const handleToggleTransparent = (type, isTransparent) => {
    setData(prev => {
      const nextWidgets = { ...prev.widgets };
      const key = Object.keys(nextWidgets).find(k => nextWidgets[k].type === type);
      if (key) nextWidgets[key] = { ...nextWidgets[key], transparent: isTransparent };
      return { ...prev, widgets: nextWidgets };
    });
  };

  const handleReorder = (newOrder) => { setData(prev => ({ ...prev, order: newOrder })); };

  const handleDragEnd = useCallback((id, x, y, syncOthers = false) => {
    setData(prev => {
      const nextWidgets = { ...prev.widgets, [id]: { ...prev.widgets[id], x, y } };
      if (syncOthers) {
        document.querySelectorAll('[data-pushed="true"]').forEach(node => {
          const pId = node.getAttribute('data-widget-id');
          if (pId && nextWidgets[pId]) { nextWidgets[pId] = { ...nextWidgets[pId], x: parseInt(node.style.left), y: parseInt(node.style.top) }; node.removeAttribute('data-pushed'); }
        });
      }
      return { ...prev, widgets: nextWidgets, templateId: null };
    });
  }, []);

  const handleResizeEnd = useCallback((id, w, h) => {
    setData(prev => ({ ...prev, widgets: { ...prev.widgets, [id]: { ...prev.widgets[id], w, h } }, templateId: null }));
    setTimeout(() => {
      setData(prev => {
        const widget = prev.widgets[id]; if (!widget) return prev;
        const scaledW = w * uiScale; const scaledH = h * uiScale;
        const maxX = Math.max(8, (window.innerWidth - scaledW - 8) / uiScale);
        const maxY = Math.max(8, (window.innerHeight - scaledH - 8) / uiScale);
        const nx = Math.min(widget.x, maxX); const ny = Math.min(widget.y, maxY);
        if (nx !== widget.x || ny !== widget.y) { return { ...prev, widgets: { ...prev.widgets, [id]: { ...prev.widgets[id], x: nx, y: ny } } }; }
        return prev;
      });
    }, 50);
  }, [uiScale]);

  const extraProps = { messages, status, language, onSendMessage, gallery, galleryInterval, starters: currentStarters };
  const visibleWidgets = Object.entries(widgets).filter(([, d]) => d.active !== false);

  return (
    <>
      <div id="widget-layer-canvas" className="widget-layer-canvas">
        {visibleWidgets.map(([id, data]) => (
          <Widget key={id} id={id} data={data} uiScale={uiScale} onRemove={() => handleToggle(data.type, false)} onDragEnd={handleDragEnd} onResizeEnd={handleResizeEnd} onSelect={handleSelect} extraProps={extraProps} />
        ))}
      </div>
      <WidgetManagerPanel
        open={panelOpen} onClose={onPanelClose} widgets={widgets} order={order} onReorder={handleReorder} language={language}
        onToggle={handleToggle} onToggleTransparent={handleToggleTransparent} currentTemplateId={templateId} customTemplates={customTemplates}
        onApplyTemplate={handleApplyTemplate} onSaveTemplate={handleSaveTemplate} onDeleteTemplate={handleDeleteTemplate}
        autoSwitch={data.autoSwitch !== false} onToggleAutoSwitch={(val) => { setData(prev => { const next = { ...prev, autoSwitch: val }; try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch (e) {} return next; }); }}
        uiScale={uiScale} onUiScaleChange={handleUiScaleChange}
        allDecks={allDecks} activeDeckId={activeDeckId} onSwitchDeck={handleSwitchDeck} customDecks={customDecks} onSaveCustomDecks={handleSaveCustomDecks}
      />
    </>
  );
}
