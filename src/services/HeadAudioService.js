import { getAssetUrl, getAssetBlobUrl } from '../utils/assets';
import { HeadAudio } from '@met4citizen/headaudio/dist/headaudio.min.mjs';

/**
 * Mapping from 15 Oculus visemes to ARKit + Daz Genesis 9 morph targets.
 * Rules:
 * - NEVER use mouthClose (distorts lower lip)
 * - DO NOT use mouthStretch (makes mouth unnaturally wide)
 * - viseme_PP -> mouthPressLeft, mouthPressRight, p_b_m_21
 * - viseme_aa -> jawOpen, mouthLowerDownLeft, mouthLowerDownRight, aa_ah_ax_01
 * - viseme_O  -> jawOpen, mouthFunnel, mouthPucker, ow_08
 * - viseme_U  -> mouthPucker, mouthFunnel, w_uw_07
 * - viseme_I  -> mouthSmileLeft, mouthSmileRight, y_iy_ih_ix_06
 */
const OCULUS_TO_ARKIT = {
  viseme_aa: {
    jawOpen: 0.65,
    mouthLowerDownLeft: 0.25,
    mouthLowerDownRight: 0.25,
    aa_ah_ax_01: 0.85
  },
  viseme_E: {
    jawOpen: 0.35,
    mouthSmileLeft: 0.20,
    mouthSmileRight: 0.20,
    ey_eh_uh_04: 0.80
  },
  viseme_I: {
    jawOpen: 0.15,
    mouthSmileLeft: 0.35,
    mouthSmileRight: 0.35,
    y_iy_ih_ix_06: 0.75
  },
  viseme_O: {
    jawOpen: 0.50,
    mouthFunnel: 0.60,
    mouthPucker: 0.30,
    ow_08: 0.85
  },
  viseme_U: {
    mouthPucker: 0.80,
    mouthFunnel: 0.40,
    w_uw_07: 0.85
  },
  viseme_PP: {
    mouthPressLeft: 0.80,
    mouthPressRight: 0.80,
    p_b_m_21: 0.90
  },
  viseme_SS: {
    jawOpen: 0.08,
    mouthSmileLeft: 0.15,
    mouthSmileRight: 0.15,
    s_z_15: 0.75
  },
  viseme_TH: {
    jawOpen: 0.12,
    th_dh_17: 0.75
  },
  viseme_DD: {
    jawOpen: 0.12,
    d_t_n_19: 0.75
  },
  viseme_FF: {
    jawOpen: 0.10,
    mouthRollLower: 0.35,
    f_v_18: 0.80
  },
  viseme_kk: {
    jawOpen: 0.22,
    k_g_ng_20: 0.75
  },
  viseme_nn: {
    jawOpen: 0.10,
    d_t_n_19: 0.65
  },
  viseme_RR: {
    jawOpen: 0.15,
    mouthFunnel: 0.25,
    r_13: 0.75
  },
  viseme_CH: {
    jawOpen: 0.18,
    mouthFunnel: 0.30,
    sh_ch_jh_zh_16: 0.75
  },
  viseme_sil: {}
};

class HeadAudioServiceClass {
  constructor() {
    this.audioCtx = null;
    this.headaudio = null;
    this.initialized = false;
    this.isInitializing = false;
    this._initPromise = null;
    this.isActive = false;
    this.visemeWeights = {};
    this.targetMorphs = {};
  }

  init(audioCtx) {
    if (!audioCtx) return Promise.resolve();
    if (this.initialized && this.audioCtx === audioCtx && this.headaudio) {
      if (audioCtx.state === 'suspended') {
        audioCtx.resume().catch(() => {});
      }
      return Promise.resolve();
    }
    if (this.isInitializing && this._initPromise) {
      return this._initPromise;
    }
    this.isInitializing = true;
    this.audioCtx = audioCtx;

    this._initPromise = (async () => {
      try {
        if (audioCtx.state === 'suspended') {
          await audioCtx.resume().catch(() => {});
        }

        // Add AudioWorklet module from public/assets (idempotent guard)
        if (!HeadAudioServiceClass._workletContexts) HeadAudioServiceClass._workletContexts = new WeakSet();
        if (!HeadAudioServiceClass._workletContexts.has(audioCtx)) {
          // AudioWorklet.addModule requires a real URL (not blob:) in extension mode
          const workletUrl = getAssetUrl('/assets/headaudio-worklet.js');
          await audioCtx.audioWorklet.addModule(workletUrl);
          HeadAudioServiceClass._workletContexts.add(audioCtx);
        }

        // Create HeadAudio node
        this.headaudio = new HeadAudio(audioCtx, {
          processorOptions: {
            visemeEventsEnabled: true
          },
          parameterData: {
            vadGateActiveDb: -40,
            vadGateInactiveDb: -50
          }
        });

        // Load neural net model from public/assets
        const modelBinUrl = await getAssetBlobUrl('/assets/model-en-mixed.bin');
        await this.headaudio.loadModel(modelBinUrl);

        // Subscribe to onvalue for viseme updates
        this.headaudio.onvalue = (key, value) => {
          this.visemeWeights[key] = value;
          this._recomputeTargets();
        };

        this.initialized = true;
        console.log('[HeadAudioService] Initialized successfully');
      } catch (err) {
        console.error('[HeadAudioService] Initialization failed:', err);
      } finally {
        this.isInitializing = false;
      }
    })();

    return this._initPromise;
  }

  connectSource(sourceNode) {
    if (!sourceNode) return;
    if (this.headaudio) {
      try {
        sourceNode.connect(this.headaudio);
      } catch (err) {
        console.warn('[HeadAudioService] connectSource warning:', err);
      }
      return;
    }
    // If not yet fully initialized, connect as soon as ready
    if (this._initPromise) {
      this._initPromise.then(() => {
        if (this.headaudio) {
          try {
            sourceNode.connect(this.headaudio);
          } catch (err) {
            console.warn('[HeadAudioService] connectSource delayed error:', err);
          }
        }
      });
    }
  }

  update(delta) {
    if (!this.headaudio) return;
    // Always tick the engine regardless of isActive — HeadAudio needs continuous updates
    const dtMs = delta ? (delta < 1 ? delta * 1000 : delta) : 16.6;
    this.headaudio.update(dtMs);
  }

  getTargetMorphs() {
    return this.targetMorphs;
  }

  setActive(active) {
    this.isActive = !!active;
    if (!active) {
      this._resetTargets();
    }
  }

  stop() {
    this.isActive = false;
    this._resetTargets();
    if (this.headaudio) {
      try {
        this.headaudio.stop();
      } catch (e) {}
      try {
        this.headaudio.disconnect();
      } catch (e) {}
      this.headaudio = null;
    }
    // Reset so next init() call creates a fresh AudioWorklet node
    this.initialized = false;
    this._initPromise = null;
  }

  _resetTargets() {
    this.visemeWeights = {};
    this.targetMorphs = {};
  }

  _recomputeTargets() {
    // Always compute targets from current weights, isActive gates morph application in Avatar.jsx
    const targets = {};
    for (const [viseme, weight] of Object.entries(this.visemeWeights)) {
      if (weight <= 0.005) continue;
      const morphMapping = OCULUS_TO_ARKIT[viseme];
      if (!morphMapping) continue;
      for (const [morphName, morphMultiplier] of Object.entries(morphMapping)) {
        const val = weight * morphMultiplier;
        targets[morphName] = Math.min(1.0, (targets[morphName] || 0) + val);
      }
    }
    this.targetMorphs = targets;
  }
}

export const HeadAudioService = new HeadAudioServiceClass();
