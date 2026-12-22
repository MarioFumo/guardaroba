// Utilità per le immagini: caricare, ridurre, ritagliare, convertire.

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

// Foto originale, ridotta e compressa in JPEG.
export async function shrinkPhoto(blob, maxSide = 1280) {
  const img = await loadImage(blob);
  return toBlob(drawScaled(img, maxSide), 'image/jpeg', 0.85);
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

// Ritaglia la foto lungo il contorno indicato dall'AI (poligono normalizzato 0-1000).
// box = [ymin, xmin, ymax, xmax]. Il contorno può essere espresso rispetto
// all'intera immagine o rispetto al riquadro: si capisce da dove cadono i punti.
// Punti del contorno dell'AI in pixel, per un'immagine larga w e alta h (o null).
export function polygonPixels(box, mask, w, h) {
  if (!mask || mask.length < 3) return null;
  let pts = mask;
  if (box) {
    const [y0, x0, y1, x1] = box;
    const tol = 25;
    const inside = mask.filter(([x, y]) => x >= x0 - tol && x <= x1 + tol && y >= y0 - tol && y <= y1 + tol).length;
    if (inside / mask.length < 0.8) {
      pts = mask.map(([x, y]) => [x0 + (x * (x1 - x0)) / 1000, y0 + (y * (y1 - y0)) / 1000]);
    }
  }
  return pts.map(([x, y]) => [(x / 1000) * w, (y / 1000) * h]);
}

export async function cutoutFromPolygon(blob, box, mask) {
  if (!mask || mask.length < 3) return null;
  const img = await loadImage(blob);
  const w = img.naturalWidth, h = img.naturalHeight;

  let pts = mask;
  if (box) {
    const [y0, x0, y1, x1] = box;
    const tol = 25;
    const inside = mask.filter(([x, y]) => x >= x0 - tol && x <= x1 + tol && y >= y0 - tol && y <= y1 + tol).length;
    if (inside / mask.length < 0.8) {
      // Punti relativi al riquadro: li riporta sull'immagine intera.
      pts = mask.map(([x, y]) => [x0 + (x * (x1 - x0)) / 1000, y0 + (y * (y1 - y0)) / 1000]);
    }
  }
  const px = pts.map(([x, y]) => [(x / 1000) * w, (y / 1000) * h]);

  // Area del poligono: se è minuscola il contorno non è affidabile.
  let area = 0;
  for (let i = 0; i < px.length; i++) {
    const [ax, ay] = px[i], [bx, by] = px[(i + 1) % px.length];
    area += ax * by - bx * ay;
  }
  if (Math.abs(area) / 2 < w * h * 0.02) return null;

  const c = canvas(w, h);
  const ctx = c.getContext('2d');
  ctx.beginPath();
  px.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.save();
  ctx.clip();
  ctx.drawImage(img, 0, 0, w, h);
  ctx.restore();
  const png = await toBlob(c, 'image/png');
  return cropToContent(png);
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
