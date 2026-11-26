import React, { useEffect, useState } from 'react';
import { AvatarLoader } from '../services/AvatarLoader';
import { getAssetUrl } from '../utils/assets';

import { TRANSLATIONS } from './translations';
const AvatarSelector = ({ value = 'nika', onChange, settings = {} }) => {
    const [avatars, setAvatars] = useState([]);
    const lang = settings.language || 'RU';
    const t = TRANSLATIONS[lang] || TRANSLATIONS.RU;

    useEffect(() => {
        AvatarLoader.fetchConfig().then(config => {
            setAvatars(config.avatars);
        });
    }, []);

    return (
        <div className="avatar-selector-grid">
            {avatars.map((avatar) => (
                <div 
                    key={avatar.id}
                    className={`avatar-thumb-card ${value === avatar.id ? 'active' : ''}`}
                    onClick={() => {
                        if (onChange) onChange(avatar.id);
                        AvatarLoader.preloadAvatar(avatar.modelPath);
                    }}
                >
                    <div className="avatar-thumb-wrapper">
                        <img src={getAssetUrl(avatar.thumbnailPath)} alt={avatar.name} />
                        {value === avatar.id && <div className="selected-badge">✓</div>}
                    </div>
                    <span className="avatar-name-label">{avatar.id === 'nika' ? 'Nika' : avatar.name}</span>
                    {avatar.id === 'nika' && <span className="avatar-subtitle-label">{t.avatarSubtitle}</span>}
                </div>
            ))}

            {/* Coming Soon Card */}
            <div className="avatar-thumb-card coming-soon disabled">
                <div className="avatar-thumb-wrapper">
                    <div className="coming-soon-placeholder">?</div>
                </div>
                <span className="avatar-name-label">{t.comingSoon}</span>
                <span className="avatar-subtitle-label">{t.comingSoonSubtitle}</span>
            </div>
        </div>
    );
};

export default AvatarSelector;
