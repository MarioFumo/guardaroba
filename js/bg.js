// Scontorno sul telefono con @imgly/background-removal (gratuito, licenza AGPL).
// Il modello (~45 MB) e il motore (~12 MB) si scaricano la prima volta;
// poi il service worker li tiene in cache.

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
  const m = await lib();
  await m.preload(config(onProgress));
}

export async function removeBg(blob, onProgress) {
  const m = await lib();
  return m.removeBackground(blob, config(onProgress));
}
