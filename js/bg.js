// Scontorno sul telefono con @imgly/background-removal (gratuito, licenza AGPL).
// Il modello (~45 MB) e il motore (~12 MB) si scaricano la prima volta;
// poi il service worker li tiene in cache.

import { localCutout, cloudCutout } from './image.js';

const LIB_URL = 'https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.7.0/+esm';
let libPromise = null;

function lib() {
  if (!libPromise) {
    libPromise = import(LIB_URL).catch(err => {
      libPromise = null;
      throw err;
    });
  }
  return libPromise;
}

function config(onProgress) {
  return {
    model: 'isnet_quint8',
    device: 'cpu',
    output: { format: 'image/png', quality: 0.9 },
    progress: (key, current, total) => {
      if (onProgress && total) onProgress(key, current / total);
    },
  };
}

export async function preloadModel(onProgress) {
  if (isIOS) { if (onProgress) onProgress('fetch', 1); return; }
  const m = await lib();
  await m.preload(config(onProgress));
}

// Su iPhone il modello è troppo pesante (Safari chiude la pagina per la memoria):
// si usa lo scontorno leggero di cutout.js. Lo stesso se il modello non parte.
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export async function removeBg(blob, onProgress, { cloud = true } = {}) {
  // Prima il ponte (modello BiRefNet di Cloudflare): veloce e preciso, il telefono non fa fatica.
  const out = cloud ? await cloudCutout(blob) : null;
  if (out) return out;
  if (isIOS) return localCutout(blob);
  try {
    const m = await lib();
    return await m.removeBackground(blob, config(onProgress));
  } catch (err) {
    console.warn('Modello di scontorno non disponibile, uso quello leggero', err);
    return localCutout(blob);
  }
}
