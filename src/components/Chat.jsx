import React, { useEffect, useRef, memo, useState } from 'react';
import { createPortal } from 'react-dom';

/**
 * Renders simple markdown to HTML for chat display.
 */
function renderMarkdown(text) {
    if (!text) return { __html: "" };
    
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

function Chat({ messages }) {
    const scrollRef = useRef(null);
    const [lightboxImage, setLightboxImage] = useState(null);

    useEffect(() => {
        if (scrollRef.current) {
            scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
        }
    }, [messages]);

    return (
        <>
            <div className="chat-floating-area" ref={scrollRef}>
                <div className="bubbles-wrapper" style={{ display: 'flex', flexDirection: 'column', width: '100%', marginTop: 'auto' }}>
                    {messages.map((msg) => (
                        <div
                            key={msg.id}
                            className={`chat-bubble ${msg.role === 'user' ? 'user' : 'nika'} ${msg.isProactive ? 'proactive' : ''}`}
                        >
                            {msg.role === 'nika'
                                ? <span dangerouslySetInnerHTML={renderMarkdown(msg.text || '')} />
                                : <span>{msg.text}</span>
                            }
                            {msg.imageB64 && (
                                <img
                                    src={`data:image/jpeg;base64,${msg.imageB64}`}
                                    alt="photo"
                                    className="chat-image-preview"
                                    onClick={() => setLightboxImage(`data:image/jpeg;base64,${msg.imageB64}`)}
                                />
                            )}
                        </div>
                    ))}
                </div>
            </div>

            {lightboxImage && createPortal(
                <div 
                    className="chat-lightbox-overlay"
                    onClick={() => setLightboxImage(null)}
                >
                    <button className="chat-lightbox-close" onClick={() => setLightboxImage(null)}>✕</button>
                    <div className="chat-lightbox-content" onClick={e => e.stopPropagation()}>
                        <img src={lightboxImage} alt="Zoomed" className="chat-lightbox-img" />
                    </div>
                </div>,
                document.body
            )}
        </>
    );
}

export default memo(Chat);
