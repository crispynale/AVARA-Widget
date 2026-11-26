/**
 * Universal asset URL resolver.
 * Works transparently in both regular Web app mode and Chrome Extension mode.
 */
export const isExtensionEnvironment = typeof chrome !== 'undefined' && Boolean(chrome?.runtime?.id);

export function getAssetUrl(path) {
  if (!path) return '';
  if (path.startsWith('http://') || path.startsWith('https://') || path.startsWith('data:') || path.startsWith('blob:')) {
    return path;
  }
  const cleanPath = path.startsWith('/') ? path.slice(1) : path;
  if (isExtensionEnvironment && chrome?.runtime?.getURL) {
    try {
      return chrome.runtime.getURL(cleanPath);
    } catch {
      // Fallback if extension context is invalidated
    }
  }
  return '/' + cleanPath;
}

const blobCache = new Map();

export function getAssetBlobUrlSync(path) {
  if (!path) return '';
  if (path.startsWith('http://') || path.startsWith('https://') || path.startsWith('data:') || path.startsWith('blob:')) {
    return path;
  }
  const cleanPath = path.startsWith('/') ? path.slice(1) : path;
  if (!isExtensionEnvironment) return '/' + cleanPath;
  return blobCache.get(cleanPath) || null;
}

/**
 * Resolves an asset to a local blob: URL in extension mode.
 * In web mode, returns standard asset URL.
 * Preserves extension hash (#.glb, #.hdr) so Three.js Drei loaders recognize format.
 */
export async function getAssetBlobUrl(path) {
  if (!path) return '';
  if (path.startsWith('http://') || path.startsWith('https://') || path.startsWith('data:') || path.startsWith('blob:')) {
    return path;
  }

  const cleanPath = path.startsWith('/') ? path.slice(1) : path;
  if (!isExtensionEnvironment) {
    return '/' + cleanPath;
  }

  if (blobCache.has(cleanPath)) {
    return blobCache.get(cleanPath);
  }

  const ext = cleanPath.includes('.') ? `.${cleanPath.split('.').pop()}` : '';
  const extensionUrl = chrome.runtime.getURL(cleanPath);

  // 1. Direct fetch inside content script (fastest, standard web accessible resource)
  try {
    const res = await fetch(extensionUrl);
    if (res.ok) {
      const blob = await res.blob();
      if (blob && blob.size > 0) {
        const rawBlobUrl = URL.createObjectURL(blob);
        const finalUrl = `${rawBlobUrl}#${ext}`;
        blobCache.set(cleanPath, finalUrl);
        return finalUrl;
      }
    }
  } catch {
    // If blocked by strict page CSP, fallback to background bridge base64
  }

  // 2. Fallback: Base64 binary bridge from background service worker
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ type: 'AVARA_GET_ASSET_BASE64', path: cleanPath }, (response) => {
        if (chrome.runtime.lastError || !response || !response.success || !response.base64) {
          console.warn('[AVARA Assets] Base64 fallback failed, using extension URL:', cleanPath);
          resolve(extensionUrl);
          return;
        }

        try {
          const binary = atob(response.base64);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
          }
          const mime = response.mime || (
            cleanPath.endsWith('.glb') ? 'model/gltf-binary' :
            cleanPath.endsWith('.hdr') ? 'image/vnd.radiance' :
            cleanPath.endsWith('.js') ? 'application/javascript' :
            'application/octet-stream'
          );
          const blob = new Blob([bytes], { type: mime });
          const rawBlobUrl = URL.createObjectURL(blob);
          const finalUrl = `${rawBlobUrl}#${ext}`;
          blobCache.set(cleanPath, finalUrl);
          resolve(finalUrl);
        } catch (err) {
          console.error('[AVARA Assets] Error decoding base64 blob:', err);
          resolve(extensionUrl);
        }
      });
    } catch {
      resolve(extensionUrl);
    }
  });
}
