import { isExtensionEnvironment } from '../utils/assets';
import { useGLTF } from '@react-three/drei';

const DEFAULT_AVATARS_CONFIG = {
  avatars: [
    {
      id: "nika",
      name: "Nika",
      modelPath: "/assets/Nika.glb",
      thumbnailPath: "/assets/Nika.jpg",
      visemeMap: {
        "1": 72, "2": 69, "3": 68, "4": 66, "5": 71, "6": 67, "7": 65, "8": 64,
        "9": 53, "10": 52, "11": 55, "12": 57, "13": 54, "14": 59, "15": 58,
        "16": 56, "17": 60, "18": 61, "19": 62, "20": 63, "21": 70
      },
      jawOpenIndex: 17,
      emotionMap: {
        Happy: 74, Sad: 75, Surprised: 76, Angry: 77, Scared: 78
      },
      idleAnimationKeyword: "idle",
      talkAnimationKeyword: "speak",
      visemeWeightMax: 0.6,
      jawOpenMax: 0.4,
      eyeBonesInverted: true
    }
  ]
};

let avatarsConfig = DEFAULT_AVATARS_CONFIG;

export const AvatarLoader = {
    async fetchConfig() {
        if (isExtensionEnvironment) {
            return DEFAULT_AVATARS_CONFIG;
        }
        try {
            const response = await fetch('/assets/avatars.json');
            if (response.ok) {
                avatarsConfig = await response.json();
            }
            return avatarsConfig || DEFAULT_AVATARS_CONFIG;
        } catch {
            return DEFAULT_AVATARS_CONFIG;
        }
    },

    getAvatarConfig(id) {
        if (!avatarsConfig) return DEFAULT_AVATARS_CONFIG.avatars[0];
        return avatarsConfig.avatars.find(a => a.id === id) || avatarsConfig.avatars[0];
    },

    preloadAvatar(modelPath) {
        if (!isExtensionEnvironment) {
            useGLTF.preload(modelPath);
        }
    },

    disposeAvatar(modelPath) {
        useGLTF.clear(modelPath);
    }
};
