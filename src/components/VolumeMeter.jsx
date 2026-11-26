import React, { useEffect, useRef } from 'react';
import { AudioService } from '../services/audio';

/**
 * High-performance Vertical Volume Meter.
 * Grows from bottom to top.
 * Acts as a subtle activity indicator next to the microphone.
 */
export default function VolumeMeter({ type = 'mic', active = false }) {
    const barRef = useRef(null);

    useEffect(() => {
        let rafId;
        const update = () => {
            if (barRef.current) {
                const vol = type === 'mic' 
                    ? AudioService.currentMicVolume 
                    : AudioService.currentTTSVolume;
                
                // Scale for vertical height (0 to 100%)
                const height = active ? (vol * 100) : 0;
                
                // Ensure a small minimum height when active so it's visible
                const displayHeight = active ? Math.max(4, height) : 0;
                barRef.current.style.height = `${displayHeight}%`;
                
                // Color mapping
                if (height > 80) barRef.current.style.background = '#ff4d4f';
                else if (height > 40) barRef.current.style.background = '#faad14';
                else barRef.current.style.background = 'var(--apple-blue)';
                
                barRef.current.style.opacity = active ? '1' : '0';
            }
            rafId = requestAnimationFrame(update);
        };

        rafId = requestAnimationFrame(update);

        return () => {
            if (rafId) cancelAnimationFrame(rafId);
        };
    }, [active, type]);

    return (
        <div className="volume-meter-vertical-container" style={{
            width: '3px',
            height: '20px',
            background: 'transparent', // Removed the "unnecessary stick" background
            borderRadius: '1.5px',
            overflow: 'hidden',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'flex-end', // Grow from bottom to top
            margin: '0 10px',
            pointerEvents: 'none'
        }}>
            <div 
                ref={barRef} 
                className="volume-meter-bar-vertical" 
                style={{
                    width: '100%',
                    height: '0%',
                    background: 'var(--apple-blue)',
                    borderRadius: '1.5px',
                    transition: 'height 0.1s ease-out, background 0.2s ease, opacity 0.3s ease',
                    opacity: 0
                }} 
            />
        </div>
    );
}
