import React, { useEffect, useRef, useState } from 'react';
import Matter from 'matter-js';
import { createPortal } from 'react-dom';

const PhysicsClearOverlay = ({ onComplete, containerElement }) => {
    const containerRef = useRef(null);
    const [isInitialized, setIsInitialized] = useState(false);
    const [mountNode, setMountNode] = useState(null);
    const [containerSize, setContainerSize] = useState({ width: 0, height: 0 });
    const physicsRef = useRef({
        engine: null,
        clones: [],
        bodies: []
    });
    const [, setTick] = useState(0);
    const requestRef = useRef(null);

    useEffect(() => {
        // 1. Locate the chat transcript container
        const transcriptEl = containerElement || document.querySelector('.widget-transcript') || document.querySelector('.chat-floating-area');
        if (!transcriptEl) {
            onComplete();
            return;
        }

        const bubbles = transcriptEl.querySelectorAll('.chat-bubble, .wgt-chat-bubble');
        if (bubbles.length === 0) {
            onComplete();
            return;
        }

        const tRect = transcriptEl.getBoundingClientRect();
        const scrollTop = transcriptEl.scrollTop || 0;
        setMountNode(transcriptEl);

        // 2. Setup Matter physics: snappy pop and dynamic fall with real collisions
        const engine = Matter.Engine.create({
            gravity: { x: 0, y: 1.7 }, // Slightly faster, crisp falling speed
            enableSleeping: false
        });

        const targetBubbles = Array.from(bubbles).slice(-25);

        // Capture EXACT offsetLeft and offsetTop relative to transcriptEl
        // This is 100% immune to scroll, padding, margins, flex alignment, or borders!
        const newClones = targetBubbles.map((bubble, i) => {
            const rect = bubble.getBoundingClientRect();
            if (rect.width < 5 || rect.height < 5) return null;

            const origLeft = bubble.offsetLeft;
            const origTop = bubble.offsetTop;
            const centerX = origLeft + rect.width / 2;
            const centerY = origTop + rect.height / 2;

            // Collision geometry: slightly inset body with chamfered rounded corners so bubbles
            // bounce and roll off each other like real physical cards/bubbles!
            const body = Matter.Bodies.rectangle(
                centerX,
                centerY,
                Math.max(10, rect.width - 4),
                Math.max(10, rect.height - 4),
                {
                    restitution: 0.45,  // Bouncy collisions between bubbles
                    friction: 0.1,      // Smooth sliding contacts
                    frictionAir: 0.018, // Crisper, slightly faster descent
                    density: 0.002,     // Gives solid mass for satisfying collisions
                    chamfer: { radius: 8 } // Rounded collision corners so they don't snag abruptly
                }
            );

            // Stronger, juicier upward kick:
            // Negative Y velocity (-3.8 to -5.2 px/frame) gives an energetic pop upward
            // Varied X velocity and angular spin create lively collisions as bubbles push off each other
            const randomX = (Math.random() - 0.5) * 2.4;
            const randomY = -(Math.random() * 1.4 + 3.8); // Punchier upward kick
            const randomAngular = (Math.random() - 0.5) * 0.07;

            Matter.Body.setVelocity(body, { x: randomX, y: randomY });
            Matter.Body.setAngularVelocity(body, randomAngular);

            // Hide original bubble
            bubble.style.visibility = 'hidden';

            return {
                id: i,
                html: bubble.innerHTML,
                className: bubble.className,
                w: rect.width,
                h: rect.height,
                body: body,
                origLeft: origLeft,
                origTop: origTop,
                spawnX: centerX,
                spawnY: centerY
            };
        }).filter(Boolean);

        if (newClones.length === 0) {
            onComplete();
            return;
        }

        // Side walls to keep bubbles within chat column width
        const thickness = 60;
        const totalHeight = tRect.height + scrollTop + 400;
        const walls = [
            Matter.Bodies.rectangle(-thickness / 2, totalHeight / 2, thickness, totalHeight * 2, { isStatic: true, restitution: 0.4 }),
            Matter.Bodies.rectangle(tRect.width + thickness / 2, totalHeight / 2, thickness, totalHeight * 2, { isStatic: true, restitution: 0.4 })
        ];

        Matter.World.add(engine.world, [...newClones.map(c => c.body), ...walls]);

        physicsRef.current = {
            engine,
            clones: newClones,
            bodies: newClones.map(c => c.body)
        };

        setIsInitialized(true);

        // 3. Animation loop: 1.35s total duration for a crisp, punchy fall
        const startTime = Date.now();
        const duration = 1350;

        const update = () => {
            const elapsed = Date.now() - startTime;
            if (elapsed > duration) {
                finalize();
                return;
            }

            Matter.Engine.update(engine, 1000 / 60);

            // Progressive fade-out in the last 350ms
            if (containerRef.current && elapsed > duration - 350) {
                const fade = (duration - elapsed) / 350;
                containerRef.current.style.opacity = String(Math.max(0, Math.min(1, fade)));
            }

            setTick(t => t + 1);
            requestRef.current = requestAnimationFrame(update);
        };
        requestRef.current = requestAnimationFrame(update);

        const finalize = () => {
            if (requestRef.current) cancelAnimationFrame(requestRef.current);
            try {
                Matter.World.clear(engine.world, false);
                Matter.Engine.clear(engine);
            } catch {
                /* safe cleanup */
            }
            physicsRef.current = { engine: null, clones: [], bodies: [] };
            onComplete();
        };

        return () => {
            if (requestRef.current) cancelAnimationFrame(requestRef.current);
            try {
                Matter.World.clear(engine.world, false);
                Matter.Engine.clear(engine);
            } catch {
                /* safe cleanup */
            }
            physicsRef.current = { engine: null, clones: [], bodies: [] };
        };
    }, [onComplete, containerElement]);

    if (!isInitialized || !mountNode) return null;

    return createPortal(
        <div 
            ref={containerRef}
            style={{
                position: 'absolute',
                left: 0,
                top: 0,
                width: '100%',
                height: '100%',
                pointerEvents: 'none',
                background: 'transparent',
                overflow: 'visible',
                zIndex: 2
            }}
        >
            {physicsRef.current.clones.map(clone => {
                const { x, y } = clone.body.position;
                const angle = clone.body.angle;

                // Displacement relative to the initial spawn position
                const dx = x - clone.spawnX;
                const dy = y - clone.spawnY;

                // Start position is EXACTLY origLeft and origTop!
                const renderX = clone.origLeft + dx;
                const renderY = clone.origTop + dy;

                return (
                    <div
                        key={clone.id}
                        className={clone.className}
                        style={{
                            animation: 'none',
                            transition: 'none',
                            position: 'absolute',
                            left: 0,
                            top: 0,
                            width: clone.w,
                            height: clone.h,
                            transform: `translate(${renderX}px, ${renderY}px) rotate(${angle}rad)`,
                            margin: 0,
                            boxSizing: 'border-box',
                            pointerEvents: 'none'
                        }}
                        dangerouslySetInnerHTML={{ __html: clone.html }}
                    />
                );
            })}
        </div>,
        mountNode
    );
};

export default PhysicsClearOverlay;
