import { getAssetUrl, getAssetBlobUrl, getAssetBlobUrlSync, isExtensionEnvironment } from '../utils/assets';
import React, { useRef, useEffect, useLayoutEffect, memo, useState, useCallback } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { useGLTF, useAnimations, Environment, Html, useProgress } from '@react-three/drei';
import * as THREE from 'three';
import { AudioService } from '../services/audio';
import { HeadAudioService } from '../services/HeadAudioService';

const MOUTH_MORPHS = [
    // ARKit стандарт
    'jawOpen', 'mouthClose', 'mouthFunnel', 'mouthPucker',
    'mouthSmileLeft', 'mouthSmileRight', 'mouthRollLower', 'mouthRollUpper',
    'mouthLowerDownLeft', 'mouthLowerDownRight', 'mouthStretchLeft',
    'mouthStretchRight', 'mouthPressLeft', 'mouthPressRight',
    // Daz Genesis 9 нативные визем-блендшейпы
    'aa_ah_ax_01', 'aa_02', 'ao_03', 'ey_eh_uh_04', 'er_05',
    'y_iy_ih_ix_06', 'w_uw_07', 'ow_08', 'aw_09', 'oy_10', 'ay_11',
    'h_12', 'r_13', 'l_14', 's_z_15', 'sh_ch_jh_zh_16', 'th_dh_17',
    'f_v_18', 'd_t_n_19', 'k_g_ng_20', 'p_b_m_21'
];

// Reusable math scratchpad to prevent GC allocations during 60+ FPS useFrame loops
const _headPos = new THREE.Vector3();
const _toCamera = new THREE.Vector3();

function AvatarModel({ isSpeaking, isGreeting, emotion, emotionsEnabled, idleFrequency, avatarConfig, language, lipsyncMode, modelPath }) {
    const lipsyncModeRef = useRef(lipsyncMode ?? 'auto');
    useEffect(() => {
        lipsyncModeRef.current = lipsyncMode ?? 'auto';
        console.log('[LIPSYNC MODE]', lipsyncModeRef.current);
    }, [lipsyncMode]);

    const group = useRef();
    const finalModelPath = modelPath || getAssetUrl(avatarConfig?.modelPath || '/assets/Nika.glb');
    // Don't render until we have a valid model path
    const { scene, animations } = useGLTF(finalModelPath);

    const { actions, mixer } = useAnimations(animations, group);

    const findClip = (clips, keyword) => {
        if (!clips) return null;
        const clip = clips.find(c => c.name.toLowerCase().includes(keyword.toLowerCase()));
        return clip ? clip.name : (clips.length > 0 ? clips[0].name : null);
    };

    const lastIdleSwitch = useRef(0);
    const currentActionName = useRef('');
    const smoothedVolRef = useRef(0);

    // --- State machine для плавных переходов речи ---
    // 'idle'    — аватар молчит, все рото-морфы плавно возвращаются к 0
    // 'speaking' — применяем данные от Azure / viseme
    // 'ending'  — аудио закончилось, ещё EXIT_DELAY_MS мс применяем последний кадр
    const speechState   = useRef('idle');
    const speechEndTimer = useRef(null);
    const speechEndStartTime = useRef(0);
    const frameCountRef = useRef(0);
    const kzSmoothedVol = useRef(0);


    // --- 1. Natural Eye & Gaze Logic ---
    const eyeBones = useRef({ left: null, right: null });
    const gazeState = useRef({
        curPitch: 0, curYaw: 0,
        tgtPitch: 0, tgtYaw: 0,
        velPitch: 0, velYaw: 0,
        wanderPitch: 0, wanderYaw: 0,
        saccadeOffPitch: 0, saccadeOffYaw: 0,
        state: 'Tracking',
        lastWanderTime: 0,
        lastSaccadeTime: 0,
        lastDistractTime: 0,
        distractDuration: 0,
        distractTgtPitch: 0, distractTgtYaw: 0,
        blinkProgress: 0,
        blinkPhase: 'waiting',
        nextBlinkTime: 0,
        lastBlinkTime: 0
    });

    const localStateRef = useRef({
        isSpeaking,
        isGreeting,
        hasPlayedGreeting: false,
        isTransitioning: false
    });

    useEffect(() => {
        localStateRef.current.isSpeaking = isSpeaking;
        localStateRef.current.isGreeting = isGreeting;
        if (isSpeaking && currentActionName.current === 'Idle' && !localStateRef.current.isTransitioning) {
            playNextAction();
        }
    }, [isSpeaking, isGreeting]);

    const faceMeshesRef = useRef([]);
    const neckBonesRef = useRef([]);
    const headBoneRef = useRef(null);

    useEffect(() => {
        if (!scene) return;
        const meshes = [];
        const necks = [];
        headBoneRef.current = null;
        scene.traverse((child) => {
            if (child.isBone) {
                const name = child.name.toLowerCase();
                if (name === 'head') headBoneRef.current = child;
                if (name.includes('eye')) {
                    if (name.includes('l')) eyeBones.current.left = child;
                    if (name.includes('r')) eyeBones.current.right = child;
                }
                if (name.includes('neck')) necks.push(child);
            }
            if (child.isMesh && child.morphTargetInfluences?.length > 0) {
                meshes.push(child);
            }
        });
        neckBonesRef.current = necks;
        faceMeshesRef.current = meshes;
    }, [scene]);

    const [isPosed, setIsPosed] = useState(false);

    const playNextAction = () => {
        if (!actions || !mixer) return;
        let nextName = 'Idle';
        let loopStyle = THREE.LoopRepeat;
        let fadeDuration = 0.5;

        if (localStateRef.current.isGreeting && !localStateRef.current.hasPlayedGreeting) {
            nextName = findClip(animations, 'greet') || 'Greeting';
            loopStyle = THREE.LoopOnce;
            localStateRef.current.hasPlayedGreeting = true;
        } else if (localStateRef.current.isSpeaking) {
            const talkKeyword = avatarConfig?.talkAnimationKeyword || 'speak';
            const variants = animations.filter(c => c.name.toLowerCase().includes(talkKeyword.toLowerCase())).map(c => c.name);
            
            if (variants.length > 1) {
                const others = variants.filter(v => v !== currentActionName.current);
                nextName = others[Math.floor(Math.random() * others.length)];
            } else {
                nextName = variants[0] || 'Speak';
            }
            
            loopStyle = THREE.LoopOnce;
            fadeDuration = 0.4;
        } else {
            const idleKeyword = avatarConfig?.idleAnimationKeyword || 'idle';
            nextName = findClip(animations, idleKeyword) || 'Idle';
            loopStyle = THREE.LoopRepeat;
            fadeDuration = 0.5; // smoother crossfade
        }

        if (nextName === currentActionName.current && loopStyle === THREE.LoopRepeat) return;

        const prevAction = actions[currentActionName.current];
        const nextAction = actions[nextName];
        if (!nextAction) return;

        localStateRef.current.isTransitioning = true;
        if (prevAction && prevAction !== nextAction) {
            nextAction.reset();
            nextAction.setLoop(loopStyle, Infinity);
            nextAction.setEffectiveTimeScale(1);
            nextAction.setEffectiveWeight(1);
            nextAction.play();
            prevAction.crossFadeTo(nextAction, fadeDuration, true);
        } else {
            // Initial play: apply weight 1 immediately (NO fadeIn from 0 weight to prevent T-pose flash)
            nextAction.reset();
            nextAction.setLoop(loopStyle, Infinity);
            nextAction.setEffectiveTimeScale(1);
            nextAction.setEffectiveWeight(1);
            nextAction.play();
        }
        nextAction.clampWhenFinished = (loopStyle === THREE.LoopOnce); 
        currentActionName.current = nextName;

        setTimeout(() => { localStateRef.current.isTransitioning = false; }, fadeDuration * 1000);
    };

    useEffect(() => {
        if (!mixer) return;
        const handleFinished = (e) => {
            if (e.action._clip.name !== 'Idle') playNextAction();
        };
        mixer.addEventListener('finished', handleFinished);
        return () => mixer.removeEventListener('finished', handleFinished);
    }, [mixer, actions]);

    useLayoutEffect(() => {
        if (actions && mixer && !currentActionName.current) {
            playNextAction();
            mixer.update(0.001); // Pre-tick mixer so bones adopt the Idle pose before initial render
            setIsPosed(true);
        }
    }, [actions, mixer]);

    useFrame((state, delta) => {
        HeadAudioService.update(delta);
        if (!scene || !group.current || !actions) return;
        const DISABLE_MANUAL_BONES = true; // Temporary diagnostic flag
        const t = state.clock.getElapsedTime();
        const gaze = gazeState.current;

        if (t - gaze.lastWanderTime > 2.0) {
            const r = Math.random();
            if (r < 0.35) { gaze.wanderYaw = -3 + Math.random() * 2; gaze.wanderPitch = (Math.random() - 0.5) * 2; }
            else if (r < 0.7) { gaze.wanderYaw = 3 + Math.random() * 2; gaze.wanderPitch = (Math.random() - 0.5) * 2; }
            else { gaze.wanderPitch = 6 + Math.random() * 2; gaze.wanderYaw = (Math.random() - 0.5) * 2; }
            gaze.lastWanderTime = t;
        }

        if (gaze.state === 'Tracking' && t - gaze.lastSaccadeTime > 1.8) {
            gaze.saccadeOffPitch = (Math.random() - 0.5) * 3;
            gaze.saccadeOffYaw = (Math.random() - 0.5) * 3;
            gaze.lastSaccadeTime = t;
            setTimeout(() => { gaze.saccadeOffPitch = 0; gaze.saccadeOffYaw = 0; }, 60);
        }

        if (gaze.state === 'Tracking' && t - gaze.lastDistractTime > 5.5) {
            if (Math.random() < 0.4) {
                gaze.state = 'Distracted';
                gaze.distractTgtYaw = (Math.random() - 0.5) * 45;
                gaze.distractTgtPitch = 15 + Math.random() * 20;
                gaze.distractDuration = 0.8 + Math.random() * 1.2;
                gaze.lastDistractTime = t;
            } else { gaze.lastDistractTime = t; }
        }

        if (gaze.state === 'Distracted' && t - gaze.lastDistractTime > gaze.distractDuration) {
            gaze.state = 'Returning';
            setTimeout(() => { gaze.state = 'Tracking'; }, 400);
        }

        if (gaze.state === 'Tracking') {
            const head = headBoneRef.current || scene.getObjectByName('Head') || scene.getObjectByName('head');
            if (head) {
                head.getWorldPosition(_headPos);
                _headPos.y += 0.05;
            } else if (group.current) {
                group.current.getWorldPosition(_headPos);
                _headPos.y += 1.7;
            }
            _toCamera.copy(state.camera.position).sub(_headPos).normalize();
            gaze.tgtYaw = THREE.MathUtils.clamp(Math.atan2(_toCamera.x, _toCamera.z) * THREE.MathUtils.RAD2DEG, -35, 35);
            const rawPitch = Math.atan2(-_toCamera.y, Math.sqrt(_toCamera.x ** 2 + _toCamera.z ** 2)) * THREE.MathUtils.RAD2DEG;
            gaze.tgtPitch = THREE.MathUtils.clamp(rawPitch + 12, -20, 35);
            gaze.tgtYaw += gaze.wanderYaw; gaze.tgtPitch += gaze.wanderPitch;
        } else if (gaze.state === 'Distracted') {
            gaze.tgtYaw = gaze.distractTgtYaw; gaze.tgtPitch = gaze.distractTgtPitch;
        } else if (gaze.state === 'Returning') {
            gaze.tgtYaw = 0; gaze.tgtPitch = 0;
        }

        gaze.curYaw = THREE.MathUtils.lerp(gaze.curYaw, gaze.tgtYaw, 0.12);
        gaze.curPitch = THREE.MathUtils.lerp(gaze.curPitch, gaze.tgtPitch, 0.12);

        if (!isSpeaking && !isGreeting && currentActionName.current === 'Idle' && !localStateRef.current.isTransitioning) {
            if (state.clock.elapsedTime - lastIdleSwitch.current > (idleFrequency || 60)) {
                const stretch = actions['Stretch'] || actions['stretch'];
                if (stretch) {
                    actions['Idle'].fadeOut(0.8);
                    stretch.reset().setLoop(THREE.LoopOnce).fadeIn(0.8).play();
                    stretch.clampWhenFinished = true;
                    currentActionName.current = 'Stretch';
                    lastIdleSwitch.current = state.clock.elapsedTime;
                }
            }
        }

        neckBonesRef.current.forEach(bone => {
            const factor = emotion === 'Thinking' ? 0.3 : 0.05;
            const targetY = (Math.sin(t * 0.4) * (factor * 3)) + (gaze.curYaw * 0.005);
            const targetX = (Math.cos(t * 0.3) * factor) + (gaze.curPitch * 0.005);

            if (!DISABLE_MANUAL_BONES) {
                bone.rotation.y = THREE.MathUtils.lerp(bone.rotation.y, targetY, 0.05);
                bone.rotation.x = THREE.MathUtils.lerp(bone.rotation.x, targetX, 0.05);
            }
        });

        const targetVol = isSpeaking ? (AudioService.currentTTSVolume || 0) : 0;
        smoothedVolRef.current = THREE.MathUtils.lerp(smoothedVolRef.current, targetVol, 0.45);
        const v = smoothedVolRef.current;
        const fy = gaze.curYaw;
        const fp = gaze.curPitch;

        // Precompute gaze morph target weights
        const lookInL = fy < 0 ? -fy / 35 : 0;
        const lookOutL = fy > 0 ? fy / 35 : 0;
        const lookInR = fy > 0 ? fy / 35 : 0;
        const lookOutR = fy < 0 ? -fy / 35 : 0;
        const lookUpL = fp < 0 ? -fp / 25 : 0;
        const lookUpR = fp < 0 ? -fp / 25 : 0;
        const lookDownL = fp > 0 ? fp / 35 : 0;
        const lookDownR = fp > 0 ? fp / 35 : 0;

        faceMeshesRef.current.forEach(face => {
            const dict = face.morphTargetDictionary;
            const influences = face.morphTargetInfluences;
            if (!influences || !dict) return;

            // --- Apply Gaze Morph Targets (allocation-free) ---
            if (dict.eyeLookInLeft !== undefined) influences[dict.eyeLookInLeft] = THREE.MathUtils.lerp(influences[dict.eyeLookInLeft], lookInL, 0.25);
            if (dict.eyeLookOutLeft !== undefined) influences[dict.eyeLookOutLeft] = THREE.MathUtils.lerp(influences[dict.eyeLookOutLeft], lookOutL, 0.25);
            if (dict.eyeLookInRight !== undefined) influences[dict.eyeLookInRight] = THREE.MathUtils.lerp(influences[dict.eyeLookInRight], lookInR, 0.25);
            if (dict.eyeLookOutRight !== undefined) influences[dict.eyeLookOutRight] = THREE.MathUtils.lerp(influences[dict.eyeLookOutRight], lookOutR, 0.25);
            if (dict.eyeLookUpLeft !== undefined) influences[dict.eyeLookUpLeft] = THREE.MathUtils.lerp(influences[dict.eyeLookUpLeft], lookUpL, 0.25);
            if (dict.eyeLookUpRight !== undefined) influences[dict.eyeLookUpRight] = THREE.MathUtils.lerp(influences[dict.eyeLookUpRight], lookUpR, 0.25);
            if (dict.eyeLookDownLeft !== undefined) influences[dict.eyeLookDownLeft] = THREE.MathUtils.lerp(influences[dict.eyeLookDownLeft], lookDownL, 0.25);
            if (dict.eyeLookDownRight !== undefined) influences[dict.eyeLookDownRight] = THREE.MathUtils.lerp(influences[dict.eyeLookDownRight], lookDownR, 0.25);

            const isLikelyFace = face.name.toLowerCase().includes('head') ||
                                 face.name.toLowerCase().includes('face') ||
                                 face.morphTargetsNeedUpdate !== undefined;
            if (!isLikelyFace && face.morphTargetInfluences.length < 30) return;

            // --- Lipsync: HeadAudio Neural + Audio Volume Fallback ---
            const targets = HeadAudioService.getTargetMorphs();
            const hasTargets = targets && Object.keys(targets).length > 0;

            if (hasTargets) {
                // Применяем целевые веса с плавным переходом
                for (const morphName in targets) {
                    const idx = dict[morphName];
                    if (idx !== undefined) {
                        influences[idx] = THREE.MathUtils.damp(
                            influences[idx],
                            Math.min(targets[morphName], 1.0),
                            25,
                            delta
                        );
                    }
                }

                // Гасим морфы, которых нет в текущих targets
                for (let m = 0; m < MOUTH_MORPHS.length; m++) {
                    const morphName = MOUTH_MORPHS[m];
                    if (targets[morphName] !== undefined) continue;
                    const idx = dict[morphName];
                    if (idx !== undefined) {
                        influences[idx] = THREE.MathUtils.damp(influences[idx], 0, 25, delta);
                    }
                }
            } else if (isSpeaking && v > 0.02) {
                // FALLBACK: живые движения губ по громкости аудио (volume-driven lipsync)
                // Гарантирует артикуляцию даже при блокировке AudioWorklet политикой CSP страницы
                const jawTarget = Math.min(0.72, v * 1.5);
                const lipTarget = Math.min(0.48, v * 0.95);
                const fallbackTargets = {
                    'jawOpen': jawTarget,
                    'aa_ah_ax_01': jawTarget * 0.85,
                    'mouthLowerDownLeft': lipTarget * 0.35,
                    'mouthLowerDownRight': lipTarget * 0.35,
                    'mouthFunnel': lipTarget * 0.25,
                };
                const fallbackKeys = new Set(Object.keys(fallbackTargets));
                for (const [morphName, targetWeight] of Object.entries(fallbackTargets)) {
                    const idx = dict[morphName];
                    if (idx === undefined) continue;
                    influences[idx] = THREE.MathUtils.damp(influences[idx], targetWeight, 22, delta);
                }
                for (const morphName of MOUTH_MORPHS) {
                    if (fallbackKeys.has(morphName)) continue;
                    const idx = dict[morphName];
                    if (idx === undefined) continue;
                    influences[idx] = THREE.MathUtils.damp(influences[idx], 0, 25, delta);
                }
            } else {
                // Не говорит — плавно закрыть рот
                for (const morphName of MOUTH_MORPHS) {
                    const idx = dict[morphName];
                    if (idx === undefined) continue;
                    influences[idx] = THREE.MathUtils.damp(influences[idx], 0, 25, delta);
                }
            }

            // --- Apply Eye Blinking ---
            ['eyeBlinkLeft', 'eyeBlinkRight'].forEach(n => {
                const idx = dict[n];
                if (idx !== undefined) influences[idx] = THREE.MathUtils.lerp(influences[idx] || 0, gaze.blinkProgress, 0.7);
            });

            // --- Apply Emotions ---
            const emotionsList = ['Happy', 'Sad', 'Surprised', 'Angry', 'Scared', 'Blush', 'Laugh', 'Discussed'];
            emotionsList.forEach(emo => {
                const idx = dict[emo];
                if (idx !== undefined) {
                    if (!emotionsEnabled) {
                        // Эмоции отключены — гасим всё до нуля
                        influences[idx] = THREE.MathUtils.lerp(influences[idx] || 0, 0, 0.06);
                        return;
                    }
                    const isCurrent = emotion && (emotion.toLowerCase().includes(emo.toLowerCase()) || (emo === 'Discussed' && emotion.toLowerCase().includes('disgusted')));
                    let targetGoal = isCurrent ? 0.6 : 0;
                    if (!isCurrent && emo === 'Happy') targetGoal = 0.15;
                    influences[idx] = THREE.MathUtils.lerp(influences[idx] || 0, targetGoal, 0.04);
                }
            });

            // --- ABSOLUTE NAN PURGER ---
            // If any influence is NaN, the entire mesh will disappear in WebGL. 
            // This loop guarantees safety and forces recovery from a stalled corrupted state.
            for (let i = 0; i < influences.length; i++) {
                if (isNaN(influences[i]) || !isFinite(influences[i])) {
                    influences[i] = 0;
                }
            }

            face.morphTargetsNeedUpdate = true;
        });

        if (gaze.blinkPhase === 'waiting') {
            if (t > gaze.nextBlinkTime) { gaze.blinkPhase = 'closing'; gaze.blinkProgress = 0; }
        } else if (gaze.blinkPhase === 'closing') {
            gaze.blinkProgress += delta * 18;
            if (gaze.blinkProgress >= 1) { gaze.blinkProgress = 1; gaze.blinkPhase = 'opening'; }
        } else if (gaze.blinkPhase === 'opening') {
            gaze.blinkProgress -= delta * 8;
            if (gaze.blinkProgress <= 0) {
                gaze.blinkProgress = 0; gaze.blinkPhase = 'waiting';
                gaze.lastBlinkTime = t; gaze.nextBlinkTime = t + 2.5 + Math.random() * 4.5;
                if (Math.random() < 0.15) gaze.nextBlinkTime = t + 0.15;
            }
        }
    });

    if (!scene) return null;
    return <primitive ref={group} object={scene} position={[0, -1.55, 0]} visible={isPosed} />;
}

class AvatarErrorBoundary extends React.Component {
    constructor(props) {
        super(props);
        this.state = { hasError: false, error: null };
    }
    static getDerivedStateFromError(error) {
        return { hasError: true, error };
    }
    componentDidCatch(error, info) {
        console.error('[Avatar Error]', error, info);
    }
    render() {
        if (this.state.hasError) {
            return (
                <div style={{
                    width: '100%', height: '100%',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    background: 'radial-gradient(circle at center, #1a1a2e 0%, #0f0f17 100%)',
                    flexDirection: 'column', gap: '12px', color: 'rgba(255,255,255,0.4)',
                    fontSize: '13px'
                }}>
                    <div style={{ fontSize: '40px', opacity: 0.3 }}>👤</div>
                    <span>Avatar unavailable</span>
                </div>
            );
        }
        return this.props.children;
    }
}

function DynamicCamera({ cameraState }) {
    const { camera, size } = useThree();
    
    // Exact portrait framing (head, neck and shoulders):
    // Position: [0.0, -0.02, 1.09]
    // Target: [0.0, -0.1, 0.02]
    const pos = new THREE.Vector3().fromArray(cameraState?.position || [0.0, -0.02, 1.09]);
    const tgt = new THREE.Vector3().fromArray(cameraState?.target || [0.0, -0.1, 0.02]);
    const aspect = (size.width || 380) / (size.height || 390);

    useLayoutEffect(() => {
        camera.position.copy(pos);
        camera.lookAt(tgt);
        if (camera.isPerspectiveCamera) {
            camera.fov = 42;
            camera.aspect = aspect;
            camera.updateProjectionMatrix();
        } else if (camera.isOrthographicCamera) {
            const d = pos.distanceTo(tgt) || 1.1;
            const halfHeight = d * Math.tan((42 / 2) * (Math.PI / 180));
            camera.manual = true;
            camera.top = halfHeight;
            camera.bottom = -halfHeight;
            camera.left = -halfHeight * aspect;
            camera.right = halfHeight * aspect;
            camera.zoom = 1;
            camera.updateProjectionMatrix();
        }
    }, [camera, aspect, cameraState]);

    return null;
}

function AvatarCanvas({ isSpeaking, isGreeting, emotion, emotionsEnabled, idleFrequency, avatarConfig, backgroundUrl, language, lipsyncMode, cameraType, isOpen = true }) {
    const [resolvedModelPath, setResolvedModelPath] = useState(() => {
        if (!isExtensionEnvironment) return getAssetUrl(avatarConfig?.modelPath || '/assets/Nika.glb');
        return getAssetBlobUrlSync(avatarConfig?.modelPath || '/assets/Nika.glb');
    });
    const [resolvedHdrPath, setResolvedHdrPath] = useState(() => {
        if (!isExtensionEnvironment) return getAssetUrl('/hdri/potsdamer_platz_1k.hdr');
        return getAssetBlobUrlSync('/hdri/potsdamer_platz_1k.hdr');
    });

    useEffect(() => {
        let active = true;
        const targetModel = avatarConfig?.modelPath || '/assets/Nika.glb';
        getAssetBlobUrl(targetModel).then((url) => {
            if (active) setResolvedModelPath(url);
        });
        getAssetBlobUrl('/hdri/potsdamer_platz_1k.hdr').then((url) => {
            if (active) setResolvedHdrPath(url);
        });
        return () => { active = false; };
    }, [avatarConfig?.modelPath]);

    // The compact widget is a conversation surface, not a model viewer. A stable
    // camera prevents accidental drags and avoids continuous localStorage writes.
    const [cameraState] = useState({
        position: [0.0, -0.02, 1.09],
        target: [0.0, -0.1, 0.02]
    });

    const canvasStyle = {
        width: '100%',
        height: '100%',
        borderRadius: 'inherit',
        background: backgroundUrl
            ? `url(${getAssetUrl(backgroundUrl)}) center/cover no-repeat`
            : 'radial-gradient(circle at 50% 38%, #687991 0%, #283243 55%, #0b1220 100%)'
    };

    const loadingFallback = (
        <div style={{
            width: '100%', height: '100%',
            background: canvasStyle.background,
            display: 'flex', alignItems: 'center', justifyContent: 'center'
        }}>
            <div style={{
                width: '32px', height: '32px',
                border: '3px solid rgba(255,255,255,0.1)',
                borderTop: '3px solid rgba(255,255,255,0.5)',
                borderRadius: '50%',
                animation: 'spin 1s linear infinite'
            }}/>
            <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
        </div>
    );

    if (isExtensionEnvironment && (!resolvedModelPath || !resolvedHdrPath)) {
        return <div style={canvasStyle} />;
    }

    return (
        <AvatarErrorBoundary>
            <div style={{ width: '100%', height: '100%', position: 'relative', borderRadius: 'inherit', overflow: 'hidden' }}>
                <Canvas
                    frameloop={isOpen ? 'always' : 'never'}
                    resize={{ offsetSize: true, scroll: false }}
                    camera={{ position: [0.0, -0.02, 1.09], fov: 42 }}
                    dpr={1}
                    style={canvasStyle}
                    gl={{ preserveDrawingBuffer: false, powerPreference: 'high-performance', antialias: true }}
                >
                    <DynamicCamera cameraState={cameraState} />
                    <ambientLight intensity={0.6} />
                    <pointLight position={[10, 10, 10]} intensity={1.5} />
                    <React.Suspense fallback={null}>
                        <Environment files={resolvedHdrPath || getAssetUrl("/hdri/potsdamer_platz_1k.hdr")} />
                        <group position={[0, 0, 0]}>
                            <AvatarModel
                                isSpeaking={isSpeaking}
                                isGreeting={isGreeting}
                                emotion={emotion}
                                emotionsEnabled={emotionsEnabled}
                                idleFrequency={idleFrequency}
                                avatarConfig={avatarConfig}
                                language={language}
                                lipsyncMode={lipsyncMode}
                                modelPath={resolvedModelPath}
                            />
                        </group>
                    </React.Suspense>
                </Canvas>
                <PremiumAvatarLoader />
            </div>
        </AvatarErrorBoundary>
    );
}

function PremiumAvatarLoader() {
    const { progress } = useProgress();
    const [visible, setVisible] = useState(() => progress < 100);
    const [shouldRender, setShouldRender] = useState(() => progress < 100);

    useEffect(() => {
        if (progress >= 100) {
            const fadeTimeout = setTimeout(() => setVisible(false), 120);
            const unmountTimeout = setTimeout(() => setShouldRender(false), 450);
            return () => {
                clearTimeout(fadeTimeout);
                clearTimeout(unmountTimeout);
            };
        } else {
            setVisible(true);
            setShouldRender(true);
        }
    }, [progress]);

    if (!shouldRender) return null;

    const rounded = Math.round(progress);

    return (
        <div style={{
            position: 'absolute',
            inset: 0,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            background: 'rgba(9, 13, 23, 0.72)',
            zIndex: 100,
            opacity: visible ? 1 : 0,
            pointerEvents: visible ? 'auto' : 'none',
            transition: 'opacity 0.28s cubic-bezier(0.2, 0.9, 0.25, 1)',
            willChange: 'opacity',
        }}>
            <div style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '12px',
                padding: '16px 22px',
                borderRadius: '18px',
                background: 'rgba(255, 255, 255, 0.04)',
                border: '1px solid rgba(255, 255, 255, 0.07)',
                boxShadow: '0 8px 30px rgba(0, 0, 0, 0.35)',
            }}>
                <div style={{ position: 'relative', width: '38px', height: '38px' }}>
                    <svg width="38" height="38" viewBox="0 0 38 38" style={{ transform: 'rotate(-90deg)' }}>
                        <circle
                            cx="19"
                            cy="19"
                            r="15"
                            stroke="rgba(255, 255, 255, 0.07)"
                            strokeWidth="2.5"
                            fill="transparent"
                        />
                        <circle
                            cx="19"
                            cy="19"
                            r="15"
                            stroke="url(#minimalLoaderGrad)"
                            strokeWidth="2.5"
                            fill="transparent"
                            strokeDasharray="94.2"
                            strokeDashoffset={94.2 - (94.2 * Math.max(progress, 6)) / 100}
                            strokeLinecap="round"
                            style={{ transition: 'stroke-dashoffset 0.2s ease-out' }}
                        />
                        <defs>
                            <linearGradient id="minimalLoaderGrad" x1="0%" y1="0%" x2="100%" y2="100%">
                                <stop offset="0%" stopColor="#5b96ff" />
                                <stop offset="100%" stopColor="#9a7cf6" />
                            </linearGradient>
                        </defs>
                    </svg>
                </div>
                <div style={{
                    fontSize: '12px',
                    fontWeight: 500,
                    letterSpacing: '0.02em',
                    color: 'rgba(230, 238, 255, 0.75)',
                    fontFamily: 'inherit',
                }}>
                    {rounded < 100 ? `Загрузка ${rounded}%` : 'Готово'}
                </div>
            </div>
        </div>
    );
}

try {
    useGLTF.preload(getAssetUrl('/assets/Nika.glb'));
} catch {}

export default memo(AvatarCanvas);
