import { useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';

export const TOUR_KEY = 'avara-tour-v1';

// 4 шага тура — target = CSS selector элемента для подсветки
const TOUR_STEPS = [
    {
        target:   '.avatar-background',
        titleKey: 'tourStep1Title',
        textKey:  'tourStep1Text',
        position: 'bottom',
    },
    {
        target:   '.bottom-input-bar',
        titleKey: 'tourStep2Title',
        textKey:  'tourStep2Text',
        position: 'top',
    },
    {
        target:   '#widgets-btn',
        titleKey: 'tourStep3Title',
        textKey:  'tourStep3Text',
        position: 'bottom',
    },
    {
        target:   '#settings-btn',
        titleKey: 'tourStep4Title',
        textKey:  'tourStep4Text',
        position: 'bottom',
    },
];

const TRANSLATIONS = {
    RU: {
        welcomeTitle:   'Привет! Я Ника 👋',
        welcomeText:    'Позвольте показать вам как со мной работать. Это займёт меньше минуты.',
        startTour:      'Начать экскурсию',
        skipTour:       'Пропустить',
        next:           'Далее',
        back:           'Назад',
        finish:         'Готово',
        stepOf:         (c, t) => `${c} из ${t}`,
        tourStep1Title: 'Ваш AI-ассистент',
        tourStep1Text:  'Это Ника — она отвечает на вопросы голосом и текстом на трёх языках.',
        tourStep2Title: 'Напишите или скажите',
        tourStep2Text:  'Введите вопрос или нажмите микрофон. Удержите для записи, свайп вправо — непрерывный режим VAD.',
        tourStep3Title: 'Виджеты',
        tourStep3Text:  'Добавляйте и перемещайте виджеты: часы, заметки, icebreakers и многое другое.',
        tourStep4Title: 'Настройки',
        tourStep4Text:  'Выберите язык, голос, модель AI и другие параметры под ваш сценарий.',
    },
    EN: {
        welcomeTitle:   "Hi! I'm Nika 👋",
        welcomeText:    "Let me show you around. It'll take less than a minute.",
        startTour:      'Start tour',
        skipTour:       'Skip',
        next:           'Next',
        back:           'Back',
        finish:         'Done',
        stepOf:         (c, t) => `${c} of ${t}`,
        tourStep1Title: 'Your AI assistant',
        tourStep1Text:  'This is Nika — she answers questions by voice and text in three languages.',
        tourStep2Title: 'Type or speak',
        tourStep2Text:  'Type a question or tap the mic. Hold to record, swipe right for continuous VAD mode.',
        tourStep3Title: 'Widgets',
        tourStep3Text:  'Add and rearrange widgets: clock, notes, icebreakers and more.',
        tourStep4Title: 'Settings',
        tourStep4Text:  'Choose language, voice, AI model and other options for your scenario.',
    },
    KZ: {
        welcomeTitle:   'Сәлем! Мен Ника 👋',
        welcomeText:    'Жұмысты бірге бастайық. Бұл бір минуттан аз уақыт алады.',
        startTour:      'Экскурсияны бастау',
        skipTour:       'Өткізіп жіберу',
        next:           'Келесі',
        back:           'Артқа',
        finish:         'Дайын',
        stepOf:         (c, t) => `${c} / ${t}`,
        tourStep1Title: 'AI-көмекшіңіз',
        tourStep1Text:  'Бұл Ника — ол үш тілде дауыс және мәтін арқылы сұрақтарға жауап береді.',
        tourStep2Title: 'Жазыңыз немесе айтыңыз',
        tourStep2Text:  'Сұрақ жазыңыз немесе микрофонды басыңыз. Ұстап тұру — дауыс жазбасы, оңға сырғыту — VAD режимі.',
        tourStep3Title: 'Виджеттер',
        tourStep3Text:  'Виджеттерді қосыңыз және жылжытыңыз: сағат, жазбалар және т.б.',
        tourStep4Title: 'Параметрлер',
        tourStep4Text:  'Тіл, дауыс, AI моделі және басқа параметрлерді таңдаңыз.',
    },
};

// Padding вокруг подсвеченного элемента
const PAD = 10;

function getRect(selector) {
    const el = document.querySelector(selector);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { top: r.top, left: r.left, width: r.width, height: r.height };
}

// ── TourTooltip ──────────────────────────────────────────────────────
function TourTooltip({ step, rect, t, currentStep, totalSteps, onNext, onBack, onSkip }) {
    const isLast = currentStep === totalSteps - 1;

    const TOOLTIP_W = 290;
    const GAP = 14;

    const vw = window.innerWidth;
    const vh = window.innerHeight;

    let top, left;

    if (step.position === 'top') {
        top  = rect.top - PAD - GAP - 160; // tooltip above element (approx h=160)
        left = rect.left + rect.width / 2 - TOOLTIP_W / 2;
    } else {
        top  = rect.top + rect.height + PAD + GAP;
        left = rect.left + rect.width / 2 - TOOLTIP_W / 2;
    }

    // Clamp so tooltip never goes off-screen
    left = Math.max(12, Math.min(left, vw - TOOLTIP_W - 12));
    top  = Math.max(12, Math.min(top, vh - 220));

    return (
        <motion.div
            className="onb-tooltip"
            style={{ top, left, width: TOOLTIP_W }}
            initial={{ opacity: 0, y: step.position === 'top' ? 8 : -8, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, scale: 0.95 }}
            transition={{ delay: 0.08, duration: 0.22, ease: 'easeOut' }}
        >
            <div className="onb-tooltip-header">
                <span className="onb-step-counter">{t.stepOf(currentStep + 1, totalSteps)}</span>
                <button className="onb-btn-skip-small" onClick={onSkip}>{t.skipTour}</button>
            </div>

            <h3 className="onb-tooltip-title">{t[step.titleKey]}</h3>
            <p className="onb-tooltip-text">{t[step.textKey]}</p>

            {/* Dot progress */}
            <div className="onb-dots">
                {Array.from({ length: totalSteps }).map((_, i) => (
                    <div key={i} className={`onb-dot${i === currentStep ? ' active' : ''}`} />
                ))}
            </div>

            <div className="onb-tooltip-actions">
                {currentStep > 0 && (
                    <button className="onb-btn-ghost-sm" onClick={onBack}>{t.back}</button>
                )}
                <button className="onb-btn-primary-sm" onClick={onNext}>
                    {isLast ? t.finish : t.next}
                </button>
            </div>
        </motion.div>
    );
}

// ── SpotlightOverlay ──────────────────────────────────────────────────
function SpotlightOverlay({ rect, children }) {
    if (!rect) return null;

    const x = rect.left - PAD;
    const y = rect.top - PAD;
    const w = rect.width + PAD * 2;
    const h = rect.height + PAD * 2;

    // Build an SVG mask: full screen dark rect with a transparent rounded cutout
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    return (
        <div className="onb-overlay onb-overlay-tour" style={{ pointerEvents: 'none' }}>
            {/* Dark mask with transparent hole */}
            <svg
                className="onb-spotlight-svg"
                width={vw}
                height={vh}
                viewBox={`0 0 ${vw} ${vh}`}
                style={{ position: 'absolute', inset: 0 }}
            >
                <defs>
                    <mask id="onb-mask">
                        <rect width={vw} height={vh} fill="white" />
                        <rect x={x} y={y} width={w} height={h} rx="10" ry="10" fill="black" />
                    </mask>
                </defs>
                <rect
                    width={vw}
                    height={vh}
                    fill="rgba(0,0,0,0.62)"
                    mask="url(#onb-mask)"
                />
                {/* Highlight border around the focused element */}
                <rect
                    x={x} y={y} width={w} height={h}
                    rx="10" ry="10"
                    fill="none"
                    stroke="rgba(59,130,246,0.7)"
                    strokeWidth="2"
                />
            </svg>

            {/* Pointer-events-on layer for tooltip */}
            <div style={{ position: 'absolute', inset: 0, pointerEvents: 'auto' }}>
                {children}
            </div>
        </div>
    );
}

// ── OnboardingTour (main export) ──────────────────────────────────────
export function OnboardingTour({ language = 'RU', onComplete }) {
    const [phase, setPhase]         = useState('welcome');
    const [step, setStep]           = useState(0);
    const [rect, setRect]           = useState(null);
    const [activeLang, setActiveLang] = useState(language); // local lang override

    const t = TRANSLATIONS[activeLang] || TRANSLATIONS['RU'];

    // Update spotlight rect whenever step changes — scroll element into view first (mobile)
    useEffect(() => {
        if (phase !== 'tour') return;

        const target = TOUR_STEPS[step].target;
        let timeoutId;

        const update = () => {
            const el = document.querySelector(target);
            if (el) {
                el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
                // Wait for scroll to settle before measuring
                timeoutId = setTimeout(() => setRect(getRect(target)), 150);
            } else {
                setRect(null);
            }
        };

        update();
        window.addEventListener('resize', update);
        return () => {
            window.removeEventListener('resize', update);
            clearTimeout(timeoutId);
        };
    }, [phase, step]);

    const finish = useCallback(() => {
        localStorage.setItem(TOUR_KEY, 'done');
        setPhase('done');
        onComplete?.(activeLang);
    }, [onComplete, activeLang]);

    const next = () => {
        if (step < TOUR_STEPS.length - 1) setStep(s => s + 1);
        else finish();
    };

    const back = () => {
        if (step > 0) setStep(s => s - 1);
    };

    if (phase === 'done') return null;

    return (
        <AnimatePresence mode="wait">

            {/* ── WELCOME MODAL ── */}
            {phase === 'welcome' && (
                <motion.div
                    key="welcome-overlay"
                    className="onb-overlay"
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.25 }}
                >
                    <motion.div
                        className="onb-welcome-card"
                        initial={{ opacity: 0, scale: 0.92, y: 18 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.95, y: 8 }}
                        transition={{ type: 'spring', stiffness: 280, damping: 26 }}
                    >
                        <h2 className="onb-welcome-title">{t.welcomeTitle}</h2>

                        {/* Language picker */}
                        <div className="onb-lang-picker">
                            {['RU', 'EN', 'KZ'].map(lang => (
                                <button
                                    key={lang}
                                    className={`onb-lang-pill${activeLang === lang ? ' active' : ''}`}
                                    onClick={() => setActiveLang(lang)}
                                >
                                    {lang}
                                </button>
                            ))}
                        </div>

                        <p className="onb-welcome-text">{t.welcomeText}</p>
                        <div className="onb-welcome-actions">
                            <button
                                className="onb-btn-primary"
                                onClick={() => setPhase('tour')}
                            >
                                {t.startTour}
                            </button>
                            <button className="onb-btn-ghost" onClick={finish}>
                                {t.skipTour}
                            </button>
                        </div>
                    </motion.div>
                </motion.div>
            )}

            {/* ── SPOTLIGHT TOUR ── */}
            {phase === 'tour' && (
                <motion.div
                    key={`tour-step-${step}`}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.18 }}
                    style={{ position: 'fixed', inset: 0, zIndex: 9000 }}
                >
                    <SpotlightOverlay rect={rect}>
                        {rect && (
                            <TourTooltip
                                step={TOUR_STEPS[step]}
                                rect={rect}
                                t={t}
                                currentStep={step}
                                totalSteps={TOUR_STEPS.length}
                                onNext={next}
                                onBack={back}
                                onSkip={finish}
                            />
                        )}
                    </SpotlightOverlay>
                </motion.div>
            )}

        </AnimatePresence>
    );
}
