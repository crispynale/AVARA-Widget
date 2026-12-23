import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
// CSS is imported as a raw string and injected into Shadow DOM at runtime (no fetch needed)
import appStyles from './index.css?inline';

const ROOT_ID = 'avara-ai-assistant-root';

function initAssistant() {
  if (typeof window.__avaraCleanup === 'function') {
    try {
      window.__avaraCleanup();
    } catch {}
    window.__avaraCleanup = null;
  }
  const existing = document.getElementById(ROOT_ID);
  if (existing) {
    try {
      existing.remove();
    } catch {
      return;
    }
  }

  // Don't inject widget into the local AVARA web app to prevent duplicate widgets
  const isLocalDevHost =
    window.location.hostname === 'localhost' ||
    window.location.hostname === '127.0.0.1';
  if (isLocalDevHost && (document.getElementById('root') || window.location.port === '5173' || window.location.port === '8080')) {
    console.log('[AVARA Extension] Skipping content script injection: local AVARA web app detected.');
    return;
  }

  // 1. Create host container
  const host = document.createElement('div');
  host.id = ROOT_ID;
  host.style.setProperty('position', 'fixed', 'important');
  host.style.setProperty('z-index', '2147483647', 'important');
  host.style.setProperty('right', '18px', 'important');
  host.style.setProperty('bottom', '18px', 'important');
  host.style.setProperty('width', 'auto', 'important');
  host.style.setProperty('height', 'auto', 'important');
  host.style.setProperty('margin', '0', 'important');
  host.style.setProperty('padding', '0', 'important');
  host.style.setProperty('border', 'none', 'important');
  host.style.setProperty('background', 'transparent', 'important');
  host.style.setProperty('pointer-events', 'none', 'important');
  document.documentElement.appendChild(host);

  // 2. Attach Shadow DOM for complete CSS isolation from the host page
  const shadowRoot = host.attachShadow({ mode: 'open' });

  // 3. Inject app CSS as inline <style> — works reliably in Shadow DOM on any origin
  const appStyle = document.createElement('style');
  appStyle.textContent = appStyles;
  shadowRoot.appendChild(appStyle);

  // 4. Host reset styles — corner anchoring, pointer-events isolation
  //    NOTE: We use CSS `zoom` (not transform:scale) for zoom compensation.
  //    CSS zoom doesn't create a new stacking context, so position:fixed children
  //    continue to anchor to the viewport corner correctly.
  const resetStyle = document.createElement('style');
  resetStyle.textContent = `
    :host {
      all: initial;
      position: fixed !important;
      z-index: 2147483647 !important;
      right: 18px !important;
      bottom: 18px !important;
      width: auto !important;
      height: auto !important;
      pointer-events: none !important;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif !important;
    }
    .avara-extension-container {
      display: flex !important;
      flex-direction: column !important;
      align-items: flex-end !important;
      justify-content: flex-end !important;
      width: auto !important;
      height: auto !important;
      margin: 0 !important;
      padding: 0 !important;
      pointer-events: none !important;
    }
    .avara-extension-container .embed-shell {
      position: static !important;
      width: auto !important;
      height: auto !important;
      overflow: visible !important;
      display: contents !important;
    }
    .avara-extension-container .avara-widget-container {
      display: contents !important;
    }
    .avara-extension-container .avatar-widget {
      position: relative !important;
      right: auto !important;
      bottom: auto !important;
      margin: 0 !important;
      padding: 0 !important;
      pointer-events: auto !important;
    }
    .avara-extension-container .avatar-widget--closed {
      display: none !important;
      visibility: hidden !important;
      pointer-events: none !important;
      opacity: 0 !important;
    }
    .avara-extension-container .avatar-widget--closed::before,
    .avara-extension-container .avatar-widget--closed::after {
      display: none !important;
      content: none !important;
      opacity: 0 !important;
      visibility: hidden !important;
    }
    .avara-extension-container .widget-launcher {
      position: relative !important;
      right: auto !important;
      bottom: auto !important;
      margin: 0 !important;
      pointer-events: auto !important;
    }
  `;
  shadowRoot.appendChild(resetStyle);

  // 5. Mount React application
  const mountContainer = document.createElement('div');
  mountContainer.className = 'avara-extension-container';
  shadowRoot.appendChild(mountContainer);

  const root = ReactDOM.createRoot(mountContainer);
  root.render(<App isExtension={true} />);

  // ─────────────────────────────────────────────────────────────────
  // 6. Dynamic Zoom Compensation via CSS `zoom`
  //
  //  When the user changes browser zoom (Ctrl+/Ctrl-), window.devicePixelRatio
  //  changes proportionally. We capture the "natural" DPR at extension load time
  //  (possibly corrected by the exact Chrome tab zoom from background.js), then
  //  continuously compute the ratio between current DPR and natural DPR.
  //
  //  We apply  host.style.zoom = 1/zoomFactor  so the widget always appears at
  //  its natural pixel size regardless of page zoom.
  //
  //  Using CSS `zoom` (not `transform: scale`) is critical here because:
  //  - `transform: scale` creates a new stacking context which breaks children
  //    that use `position: fixed` — they anchor to the transformed element, not
  //    the viewport.
  //  - CSS `zoom` shrinks/grows the layout box itself without a stacking context,
  //    so our corner anchoring via `:host { right; bottom }` keeps working.
  // ─────────────────────────────────────────────────────────────────
  let baseDpr = window.devicePixelRatio || 1;
  let chromeZoom = 1; // exact zoom from background.js, default 1

  function applyZoomCompensation() {
    try {
      const currentDpr = window.devicePixelRatio || 1;
      // Zoom factor = how much the user zoomed relative to the natural state
      const zoomFactor = currentDpr / baseDpr;
      const totalZoom = Math.max(0.2, Math.min(zoomFactor, 5));
      // Counter-zoom so physical on-screen size is constant
      host.style.zoom = String(1 / totalZoom);
    } catch (err) {
      console.warn('[AVARA Zoom]', err);
    }
  }

  // Query actual Chrome tab zoom from background.js so we start with the right baseDpr
  try {
    if (chrome.runtime?.id) {
      chrome.runtime.sendMessage({ type: 'AVARA_GET_ZOOM' }, (res) => {
        if (chrome.runtime.lastError) return;
        if (res && typeof res.zoom === 'number' && res.zoom > 0) {
          chromeZoom = res.zoom;
          // Recalibrate: baseDpr is DPR at zoom=1 reference
          baseDpr = (window.devicePixelRatio || 1) / chromeZoom;
          applyZoomCompensation();
        }
      });
    }
  } catch {}

  // Initial application (before we hear back from background)
  applyZoomCompensation();

  // Listen to window resize (Ctrl+/Ctrl- triggers this in Chrome)
  window.addEventListener('resize', applyZoomCompensation, { passive: true });
  window.visualViewport?.addEventListener('resize', applyZoomCompensation, { passive: true });

  // DPR change watcher — fires immediately when DPR changes (page zoom change)
  let disposed = false;
  function watchDPR() {
    if (disposed) return;
    const dpr = window.devicePixelRatio || 1;
    const mq = window.matchMedia(`(resolution: ${dpr}dppx)`);
    mq.addEventListener('change', () => {
      if (disposed) return;
      applyZoomCompensation();
      watchDPR(); // re-arm for next change
    }, { once: true });
  }
  watchDPR();

  // 7. Listen for messages from background (toggle, zoom change)
  const onRuntimeMessage = (msg) => {
    if (msg.type === 'AVARA_TOGGLE_WIDGET') {
      const launcher = shadowRoot.querySelector('.widget-launcher');
      const collapseBtn = shadowRoot.querySelector('[data-avara-collapse="true"]') || shadowRoot.querySelector('.widget-topbar button[title="Свернуть"]');
      if (launcher) launcher.click();
      else if (collapseBtn) collapseBtn.click();
    } else if (msg.type === 'AVARA_ZOOM_CHANGED' && msg.zoom) {
      chromeZoom = Number(msg.zoom) || 1;
      baseDpr = (window.devicePixelRatio || 1) / chromeZoom;
      applyZoomCompensation();
    }
  };
  try {
    chrome.runtime.onMessage.addListener(onRuntimeMessage);
  } catch {
    // Ignored if context already invalidated
  }

  window.__avaraCleanup = () => {
    disposed = true;
    window.removeEventListener('resize', applyZoomCompensation);
    window.visualViewport?.removeEventListener('resize', applyZoomCompensation);
    try {
      chrome.runtime.onMessage.removeListener(onRuntimeMessage);
    } catch {}
    try {
      root.unmount();
    } catch {}
    try {
      host.remove();
    } catch {}
  };

  console.log('[AVARA] 3D Assistant successfully mounted into page.');
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initAssistant);
} else {
  initAssistant();
}
