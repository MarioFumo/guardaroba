// Utilità per le immagini: caricare, ridurre, ritagliare, convertire.
import { smartMask } from './cutout.js';
import { bridge } from './sources.js';

export function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Immagine non leggibile')); };
    img.src = url;
  });
}

function canvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

export function toBlob(c, type = 'image/jpeg', quality = 0.86) {
  return new Promise((resolve, reject) => {
    c.toBlob(b => (b ? resolve(b) : reject(new Error('Conversione immagine fallita'))), type, quality);
  });
}

// Disegna l'immagine ridotta in modo che il lato lungo sia al massimo maxSide.
export function drawScaled(img, maxSide) {
  const w = img.naturalWidth || img.width;
  const h = img.naturalHeight || img.height;
  const k = Math.min(1, maxSide / Math.max(w, h));
  const c = canvas(w * k, h * k);
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

// Foto originale, ridotta e compressa in JPEG. Le parti trasparenti (foto già scontornate
// dal telefono) diventano bianche: su fondo bianco lo scontorno poi è perfetto.
export async function shrinkPhoto(blob, maxSide = 1280) {
  const img = await loadImage(blob);
  const src = drawScaled(img, maxSide);
  const c = canvas(src.width, src.height);
  const g = c.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(src, 0, 0);
  return toBlob(c, 'image/jpeg', 0.85);
}

// Quanta parte dell'immagine è trasparente (0-1).
function transparentShare(c) {
  const d = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
  let t = 0, n = 0;
  for (let i = 3; i < d.length; i += 16) { n++; if (d[i] < 20) t++; }
  return n ? t / n : 0;
}

/* ---------- Scontorno sul ponte (Cloudflare Images, modello BiRefNet) ---------- */

const CLOUD_OFF = 'guardaroba.cloudCutoutOff';

// PNG grande come la foto, con lo sfondo trasparente; null se il ponte non lo sa fare.
export async function cloudCutout(blob) {
  const base = bridge.get();
  if (!base) return null;
  try { if (Date.now() < Number(localStorage.getItem(CLOUD_OFF) || 0)) return null; } catch { /* ignora */ }
  const pause = hours => { try { localStorage.setItem(CLOUD_OFF, String(Date.now() + hours * 3600e3)); } catch { /* ignora */ } };
  try {
    const jpg = await shrinkPhoto(blob, 1280);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 25000);
    const res = await fetch(base + '/cutout', { method: 'POST', body: jpg, headers: { 'Content-Type': 'image/jpeg' }, signal: ctrl.signal });
    clearTimeout(timer);
    // Ponte vecchio o senza "Images": si riprova tra un po', intanto si scontorna sul telefono.
    if (res.status === 501 || res.status === 404 || res.status === 405) { pause(0.25); return null; }
    if (!res.ok) return null;
    const png = await res.blob();
    const c = drawScaled(await loadImage(png), 1280);
    const share = transparentShare(c);
    if (share < 0.02) { pause(0.25); return null; }   // nessuno sfondo tolto: il servizio non è attivo
    if (share > 0.98) return null;                     // non ha trovato il capo
    return toBlob(c, 'image/png');
  } catch (err) {
    // Ponte lento o irraggiungibile: per un'ora si scontorna sul telefono.
    console.warn('Scontorno sul ponte non riuscito', err);
    pause(1);
    return null;
  }
}

// Ritaglia un'immagine scontornata attorno al capo, con un po' di margine,
// e la salva come PNG (mantiene la trasparenza).
export async function cropToContent(blob, maxSide = 900, { keepParts = true } = {}) {
  const img = await loadImage(blob);
  const src = drawScaled(img, maxSide);
  const ctx = src.getContext('2d', { willReadFrequently: true });
  const { width: w, height: h } = src;
  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;
  // Elimina i residui semitrasparenti dello sfondo.
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 60) data[i] = 0;
  }
  if (keepParts) keepMainParts(data, w, h);
  ctx.putImageData(imgData, 0, 0);
  let minX = w, minY = h, maxX = -1, maxY = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    for (let x = 0; x < w; x++) {
      if (data[row + x * 4 + 3] > 24) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  // Quasi niente in primo piano: lo scontorno non ha trovato il capo.
  const area = (maxX - minX + 1) * (maxY - minY + 1);
  if (maxX < 0 || area < w * h * 0.02) return null;
  const pad = Math.round(Math.max(maxX - minX, maxY - minY) * 0.04);
  minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad);
  maxX = Math.min(w - 1, maxX + pad); maxY = Math.min(h - 1, maxY + pad);
  const out = canvas(maxX - minX + 1, maxY - minY + 1);
  out.getContext('2d').drawImage(src, minX, minY, out.width, out.height, 0, 0, out.width, out.height);
  return toBlob(out, 'image/png');
}

// Tiene solo le parti grandi del capo (es. due scarpe sì, briciole di sfondo no).
function keepMainParts(data, w, h) {
  const label = new Int32Array(w * h);
  const sizes = [0];
  const stack = new Int32Array(w * h);
  let next = 1;
  for (let start = 0; start < w * h; start++) {
    if (label[start] || data[start * 4 + 3] === 0) continue;
    let top = 0, size = 0;
    stack[top++] = start;
    label[start] = next;
    while (top) {
      const p = stack[--top];
      size++;
      const x = p % w, y = (p - x) / w;
      const nb = [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1];
      for (const q of nb) {
        if (q >= 0 && !label[q] && data[q * 4 + 3] !== 0) { label[q] = next; stack[top++] = q; }
      }
    }
    sizes.push(size);
    next++;
  }
  if (next <= 2) return;
  const biggest = Math.max(...sizes);
  const keep = sizes.map(s => s >= biggest * 0.08);
  for (let p = 0; p < w * h; p++) {
    if (label[p] && !keep[label[p]]) data[p * 4 + 3] = 0;
  }
}

// Contorno dell'AI (poligono normalizzato 0-1000) in pixel, per un'immagine larga w e alta h.
// box = [ymin, xmin, ymax, xmax]. I modelli non sono coerenti: alcuni danno i punti
// come [x, y], altri come [y, x] (come il riquadro), altri ancora relativi al riquadro.
// Si sceglie l'interpretazione che combacia meglio con il riquadro.
export function polygonPixels(box, mask, w, h) {
  if (!mask || mask.length < 3) return null;
  let pts = mask;
  if (box) {
    const [y0, x0, y1, x1] = box;
    const swap = mask.map(([a, b]) => [b, a]);
    const rel = m => m.map(([x, y]) => [x0 + (x * (x1 - x0)) / 1000, y0 + (y * (y1 - y0)) / 1000]);
    const err = m => {
      let ax = Infinity, bx = -Infinity, ay = Infinity, by = -Infinity;
      for (const [x, y] of m) { ax = Math.min(ax, x); bx = Math.max(bx, x); ay = Math.min(ay, y); by = Math.max(by, y); }
      return Math.abs(ax - x0) + Math.abs(bx - x1) + Math.abs(ay - y0) + Math.abs(by - y1);
    };
    const cands = [mask, swap, rel(mask), rel(swap)];
    const errs = cands.map(err);
    pts = cands[errs.indexOf(Math.min(...errs))];
  }
  return pts.map(([x, y]) => [(x / 1000) * w, (y / 1000) * h]);
}

// Scontorno a partire dal contorno dell'AI, corretto guardando i colori (cutout.js).
// Funziona anche senza contorno: usa il riquadro, o in mancanza solo la foto.
export async function cutoutFromPolygon(blob, box, mask) {
  // Prima il modello professionale sul ponte; fuori dal riquadro dell'AI
  // (es. la gruccia sopra il capo) si cancella tutto.
  const cloud = await cloudCutout(blob);
  if (cloud) {
    const ci = await loadImage(cloud);
    const c = drawScaled(ci, 1280);
    if (box) {
      const g = c.getContext('2d');
      const W = c.width, H = c.height, pad = 0.03;
      const x0 = Math.max(0, box[1] / 1000 - pad) * W, y0 = Math.max(0, box[0] / 1000 - pad) * H;
      const x1 = Math.min(1, box[3] / 1000 + pad) * W, y1 = Math.min(1, box[2] / 1000 + pad) * H;
      g.save();
      g.beginPath();
      g.rect(0, 0, W, H);
      g.rect(x0, y0, x1 - x0, y1 - y0);
      g.clip('evenodd');
      g.clearRect(0, 0, W, H);
      g.restore();
    }
    const cut = await cropToContent(await toBlob(c, 'image/png'));
    if (cut) return cut;
  }
  const img = await loadImage(blob);
  const src = drawScaled(img, 1280);
  const W = src.width, H = src.height;
  const pts = polygonPixels(box, mask, W, H);
  const bx = box ? [box[1] / 1000 * W, box[0] / 1000 * H, box[3] / 1000 * W, box[2] / 1000 * H] : null;
  const m = smartMask(src, pts, bx);
  if (!m) return null;
  const g = src.getContext('2d');
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(m, 0, 0);
  g.globalCompositeOperation = 'source-over';
  return cropToContent(await toBlob(src, 'image/png'));
}

// Scontorno solo sul telefono, senza AI: leggero, funziona anche su iPhone.
// Restituisce un PNG grande come la foto (come la libreria di scontorno).
export async function localCutout(blob) {
  const img = await loadImage(blob);
  const src = drawScaled(img, 1280);
  const m = smartMask(src, null, null);
  if (!m) throw new Error('Scontorno non riuscito');
  const g = src.getContext('2d');
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(m, 0, 0);
  g.globalCompositeOperation = 'source-over';
  return toBlob(src, 'image/png');
}

// Versione su fondo bianco, piccola, da mandare all'AI.
export async function forAI(blob, maxSide = 768) {
  const img = await loadImage(blob);
  const w = img.naturalWidth, h = img.naturalHeight;
  const k = Math.min(1, maxSide / Math.max(w, h));
  const c = canvas(w * k, h * k);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  const jpg = await toBlob(c, 'image/jpeg', 0.82);
  return blobToBase64(jpg);
}

export function blobToDataURL(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

export async function blobToBase64(blob) {
  const url = await blobToDataURL(blob);
  return url.slice(url.indexOf(',') + 1);
}

export async function dataURLToBlob(url) {
  const res = await fetch(url);
  return res.blob();
}
