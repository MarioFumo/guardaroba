// Ritocco a mano dello scontorno: pennello "Cancella" / "Ripristina",
// zoom con due dita, oppure "rifai" con l'AI o sul telefono per quel capo.
import { $, toast, ask, openSheet, guards } from './ui.js';
import { loadImage, drawScaled, toBlob, cropToContent, forAI, polygonPixels, cloudCutout } from './image.js';
import { analyze, settings as aiSettings } from './ai.js';
import { removeBg } from './bg.js';
import { smartMask } from './cutout.js';

const WORK = 1024;        // lato lungo dell'immagine su cui si lavora
const CUT_SIDE = 900;     // lato lungo usato da cropToContent per gli scontorni salvati
const MAX_UNDO = 20;

let photo = null;         // canvas della foto (W x H)
let mask = null;          // canvas maschera: bianco = si tiene
let view = null;          // canvas mostrato
let W = 0, H = 0;
let item = null, onSave = null;
let mode = 'erase';
let undo = [];
let changed = false;
let busy = false;
const tf = { s: 1, x: 0, y: 0, fit: 1 };
const pointers = new Map();
let stroke = null;        // { last: [x, y] }
let pinch = null;

function ctx2d(c) { return c.getContext('2d', { willReadFrequently: true }); }
function newCanvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }

function setStatus(text, cls = '') { $('e-status').textContent = text; $('e-status').className = 'status ' + cls; }

/* ---------- Disegno ---------- */

function render() {
  const g = view.getContext('2d');
  g.clearRect(0, 0, W, H);
  // Le parti tolte restano visibili, sbiadite: così si vede cosa ripristinare.
  const ghost = Number($('e-ghost').value) / 100;
  if (ghost > 0) {
    g.globalAlpha = ghost;
    g.drawImage(photo, 0, 0);
  }
  g.globalAlpha = 1;
  const t = composite();
  g.drawImage(t, 0, 0);
}

let compC = null;
function composite() {
  if (!compC) compC = newCanvas(W, H);
  const g = compC.getContext('2d');
  g.globalCompositeOperation = 'source-over';
  g.clearRect(0, 0, W, H);
  g.drawImage(photo, 0, 0);
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(mask, 0, 0);
  g.globalCompositeOperation = 'source-over';
  return compC;
}

function pushUndo() {
  undo.push(ctx2d(mask).getImageData(0, 0, W, H));
  if (undo.length > MAX_UNDO) undo.shift();
}

function fillMask(drawFn) {
  pushUndo();
  const g = mask.getContext('2d');
  g.globalCompositeOperation = 'source-over';
  g.clearRect(0, 0, W, H);
  drawFn(g);
  changed = true;
  render();
}

// Trasforma qualsiasi immagine con trasparenza in maschera bianca.
function maskFromAlpha(g, img, x = 0, y = 0, w = W, h = H) {
  g.drawImage(img, x, y, w, h);
  g.globalCompositeOperation = 'source-in';
  g.fillStyle = '#fff';
  g.fillRect(0, 0, W, H);
  g.globalCompositeOperation = 'source-over';
}

/* ---------- Posizione dello scontorno attuale sulla foto ---------- */

// Lo scontorno salvato è un ritaglio della foto: cerchiamo dove sta,
// confrontando i colori di alcuni punti del capo.
function locate(photoSmall, cut) {
  const pw = photoSmall.width, ph = photoSmall.height, cw = cut.width, ch = cut.height;
  if (cw > pw || ch > ph) return null;
  const P = ctx2d(photoSmall).getImageData(0, 0, pw, ph).data;
  const C = ctx2d(cut).getImageData(0, 0, cw, ch).data;
  const samples = [];
  const step = Math.max(1, Math.floor(Math.sqrt((cw * ch) / 900)));
  for (let y = 0; y < ch; y += step) {
    for (let x = 0; x < cw; x += step) {
      const i = (y * cw + x) * 4;
      if (C[i + 3] > 220) samples.push([x, y, C[i], C[i + 1], C[i + 2]]);
    }
  }
  if (samples.length < 20) return null;
  const pick = samples.length > 260 ? samples.filter((_, i) => i % Math.ceil(samples.length / 260) === 0) : samples;
  const score = (ox, oy, limit) => {
    let e = 0;
    for (const [x, y, r, g, b] of pick) {
      const j = ((oy + y) * pw + ox + x) * 4;
      e += Math.abs(P[j] - r) + Math.abs(P[j + 1] - g) + Math.abs(P[j + 2] - b);
      if (e > limit) return e;
    }
    return e;
  };
  let best = Infinity, bx = 0, by = 0;
  for (let oy = 0; oy <= ph - ch; oy += 2) {
    for (let ox = 0; ox <= pw - cw; ox += 2) {
      const e = score(ox, oy, best);
      if (e < best) { best = e; bx = ox; by = oy; }
    }
  }
  for (let oy = Math.max(0, by - 2); oy <= Math.min(ph - ch, by + 2); oy++) {
    for (let ox = Math.max(0, bx - 2); ox <= Math.min(pw - cw, bx + 2); ox++) {
      const e = score(ox, oy, best);
      if (e < best) { best = e; bx = ox; by = oy; }
    }
  }
  const perChannel = best / (pick.length * 3);
  return perChannel < 14 ? { x: bx, y: by } : null;
}

/* ---------- Vista: adatta, zoom, spostamento ---------- */

function applyTf() {
  $('e-view').style.transform = `translate(${tf.x}px, ${tf.y}px) scale(${tf.s})`;
}

function fit() {
  const st = $('e-stage').getBoundingClientRect();
  tf.fit = Math.min(st.width / W, st.height / H);
  tf.s = tf.fit;
  tf.x = (st.width - W * tf.s) / 2;
  tf.y = (st.height - H * tf.s) / 2;
  applyTf();
}

function toCanvas(e) {
  const r = view.getBoundingClientRect();
  return [((e.clientX - r.left) * W) / r.width, ((e.clientY - r.top) * H) / r.height];
}

function brushRadius() { return Number($('e-brush').value) / tf.s / 2; }

function paint(from, to) {
  const g = mask.getContext('2d');
  g.globalCompositeOperation = mode === 'erase' ? 'destination-out' : 'source-over';
  g.strokeStyle = '#fff';
  g.fillStyle = '#fff';
  g.lineCap = 'round';
  g.lineJoin = 'round';
  g.lineWidth = brushRadius() * 2;
  g.beginPath();
  g.moveTo(from[0], from[1]);
  g.lineTo(to[0] + 0.01, to[1]);
  g.stroke();
  g.globalCompositeOperation = 'source-over';
  changed = true;
  render();
}

/* ---------- Lente d'ingrandimento ---------- */

// Mentre passi il dito, in un angolo si vede ingrandita la zona sotto il dito,
// con il cerchio del pennello: così si lavora di precisione.
const LOUPE_ZOOM = 2.5;     // rispetto a quanto è ingrandita la foto sullo schermo
let checker = null;

function loupeBackground(g, size) {
  const bg = $('e-stage').dataset.bg || 'check';
  if (bg === 'check') {
    if (!checker) {
      const c = newCanvas(24, 24), cg = c.getContext('2d');
      cg.fillStyle = '#fff'; cg.fillRect(0, 0, 24, 24);
      cg.fillStyle = '#ffe3f0'; cg.fillRect(0, 0, 12, 12); cg.fillRect(12, 12, 12, 12);
      checker = g.createPattern(c, 'repeat');
    }
    g.fillStyle = checker;
  } else {
    g.fillStyle = { dark: '#2b2230', green: '#19c37d', white: '#ffffff' }[bg] || '#fff';
  }
  g.fillRect(0, 0, size, size);
}

function showLoupe(p, screen) {
  const lc = $('e-loupe');
  const px = lc.getBoundingClientRect().width || 120;   // grandezza sullo schermo
  const size = lc.width;
  const k = size / px;                                    // pixel della lente per pixel di schermo
  const zoom = tf.s * LOUPE_ZOOM;                         // pixel di schermo per pixel della foto
  const half = px / 2 / zoom;                             // metà lato, in pixel della foto
  const g = lc.getContext('2d');
  loupeBackground(g, size);
  g.imageSmoothingEnabled = zoom < 3;
  g.drawImage(view, p[0] - half, p[1] - half, half * 2, half * 2, 0, 0, size, size);
  // Cerchio del pennello e mirino al centro.
  const r = brushRadius() * zoom * k;
  g.lineWidth = 3;
  g.strokeStyle = mode === 'erase' ? '#ff4f9a' : '#2fae7b';
  g.beginPath(); g.arc(size / 2, size / 2, Math.max(4, r), 0, Math.PI * 2); g.stroke();
  g.strokeStyle = 'rgba(255,255,255,.9)';
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(size / 2 - 10, size / 2); g.lineTo(size / 2 + 10, size / 2);
  g.moveTo(size / 2, size / 2 - 10); g.lineTo(size / 2, size / 2 + 10);
  g.stroke();
  // Se il dito è nell'angolo della lente, la lente si sposta dall'altra parte.
  const nearLeft = screen[0] < px + 40 && screen[1] < px + 40;
  lc.classList.toggle('right', nearLeft);
  lc.hidden = false;
}

function hideLoupe() { $('e-loupe').hidden = true; }

function stageXY(e) {
  const r = $('e-stage').getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
}

function startPinch() {
  const [a, b] = [...pointers.values()];
  const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  pinch = { d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, mid, s: tf.s, x: tf.x, y: tf.y };
}

function onDown(e) {
  if (busy) return;
  $('e-stage').setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, stageXY(e));
  if (pointers.size === 1) {
    pushUndo();
    const p = toCanvas(e);
    stroke = { last: p, moved: false };
    paint(p, p);
    showLoupe(p, stageXY(e));
  } else if (pointers.size === 2) {
    // Secondo dito: era uno zoom, non una pennellata.
    if (stroke) {
      const snap = undo.pop();
      if (snap) { ctx2d(mask).putImageData(snap, 0, 0); render(); }
      stroke = null;
    }
    hideLoupe();
    startPinch();
  }
  e.preventDefault();
}

function onMove(e) {
  if (!pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, stageXY(e));
  if (pinch && pointers.size >= 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a[0] - b[0], a[1] - b[1]) || 1;
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const s = Math.min(tf.fit * 8, Math.max(tf.fit * 0.7, (pinch.s * d) / pinch.d));
    const cx = (pinch.mid[0] - pinch.x) / pinch.s, cy = (pinch.mid[1] - pinch.y) / pinch.s;
    tf.s = s;
    tf.x = mid[0] - cx * s;
    tf.y = mid[1] - cy * s;
    applyTf();
  } else if (stroke) {
    const p = toCanvas(e);
    paint(stroke.last, p);
    stroke.last = p;
    showLoupe(p, stageXY(e));
  }
  e.preventDefault();
}

function onUp(e) {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinch = null;
  if (!pointers.size) { stroke = null; hideLoupe(); }
}

// Rotella del mouse (computer): zoom attorno al puntatore.
function onWheel(e) {
  e.preventDefault();
  const [mx, my] = stageXY(e);
  const s = Math.min(tf.fit * 8, Math.max(tf.fit * 0.7, tf.s * (e.deltaY < 0 ? 1.15 : 1 / 1.15)));
  const cx = (mx - tf.x) / tf.s, cy = (my - tf.y) / tf.s;
  tf.s = s; tf.x = mx - cx * s; tf.y = my - cy * s;
  applyTf();
}

/* ---------- Rifai in automatico ---------- */

async function redoAI() {
  if (busy) return;
  busy = true;
  setStatus("L'AI sta ritagliando di nuovo il capo…");
  try {
    // Prima il modello professionale sul ponte; se non c'è, contorno di Gemini + colori.
    const cloud = await cloudCutout(item.photo);
    if (cloud) {
      const img = await loadImage(cloud);
      fillMask(g => maskFromAlpha(g, img));
      setStatus('Fatto! Ritocca con il pennello se serve.', 'ok');
      return;
    }
    if (!aiSettings.getKey()) throw new Error('Prima aggiungi la chiave Gemini nelle impostazioni.');
    const r = await analyze(await forAI(item.photo, 1280), { segment: true });
    const pts = polygonPixels(r.box, r.mask, W, H);
    const box = r.box ? [r.box[1] / 1000 * W, r.box[0] / 1000 * H, r.box[3] / 1000 * W, r.box[2] / 1000 * H] : null;
    // Il contorno dell'AI viene corretto guardando i colori della foto.
    const m = smartMask(photo, pts, box);
    if (!m) throw new Error("L'AI non ha trovato il contorno: ritocca a mano.");
    fillMask(g => g.drawImage(m, 0, 0));
    setStatus('Fatto! Ritocca con il pennello se serve.', 'ok');
  } catch (err) {
    setStatus((err && err.message) || 'Non è riuscito.', 'err');
  } finally {
    busy = false;
  }
}

async function redoPhone() {
  if (busy) return;
  busy = true;
  setStatus('Scontorno sul telefono… (la prima volta scarica il modello, ~55 MB)');
  try {
    const out = await removeBg(item.photo, (key, p) => {
      if (/fetch/.test(key) && p < 1) setStatus(`Scarico il modello (solo la prima volta): ${Math.round(p * 100)}%`);
      else setStatus('Scontorno sul telefono…');
    }, { cloud: false });
    const img = await loadImage(out);
    fillMask(g => maskFromAlpha(g, img));
    setStatus('Fatto! Ritocca con il pennello se serve.', 'ok');
  } catch (err) {
    setStatus('Scontorno sul telefono non riuscito.', 'err');
  } finally {
    busy = false;
  }
}

/* ---------- Apertura e salvataggio ---------- */

function setMode(m) {
  mode = m;
  $('e-erase').setAttribute('aria-selected', String(m === 'erase'));
  $('e-restore').setAttribute('aria-selected', String(m === 'restore'));
}

export async function openEditor(it, save) {
  item = it;
  onSave = save;
  undo = [];
  changed = false;
  compC = null;
  setStatus('Preparo la foto…');
  setMode('erase');
  openSheet($('editor'));

  const img = await loadImage(it.photo);
  photo = drawScaled(img, WORK);
  W = photo.width; H = photo.height;
  mask = newCanvas(W, H);
  view = $('e-canvas');
  view.width = W; view.height = H;

  const g = mask.getContext('2d');
  let ok = false;
  if (it.cutout) {
    try {
      const cut = await loadImage(it.cutout);
      const small = drawScaled(img, CUT_SIDE);
      const cutC = drawScaled(cut, 99999);
      const pos = locate(small, cutC);
      if (pos) {
        const k = W / small.width;
        maskFromAlpha(g, cut, pos.x * k, pos.y * k, cutC.width * k, cutC.height * k);
        ok = true;
      }
    } catch (err) { console.warn(err); }
  }
  if (!ok) { g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); }
  render();
  requestAnimationFrame(fit);
  setStatus(ok ? 'Passa il dito sulle parti da togliere. Con "Ripristina" le rimetti.' : 'Parti dalla foto intera: cancella lo sfondo, oppure tocca "Rifai".');
}

async function finish() {
  if (busy) return;
  busy = true;
  setStatus('Salvo…');
  try {
    const png = await toBlob(composite(), 'image/png');
    const cut = await cropToContent(png, CUT_SIDE, { keepParts: false });
    if (!cut) { setStatus('Hai cancellato quasi tutto: ripristina il capo.', 'err'); return; }
    await onSave(cut);
    changed = false;
    history.back();
    toast('Scontorno aggiornato ✨');
  } catch (err) {
    setStatus('Salvataggio non riuscito.', 'err');
  } finally {
    busy = false;
  }
}

export function initEditor() {
  const st = $('e-stage');
  st.addEventListener('pointerdown', onDown);
  st.addEventListener('pointermove', onMove);
  st.addEventListener('pointerup', onUp);
  st.addEventListener('pointercancel', onUp);
  st.addEventListener('wheel', onWheel, { passive: false });
  $('e-erase').addEventListener('click', () => setMode('erase'));
  $('e-restore').addEventListener('click', () => setMode('restore'));
  $('e-undo').addEventListener('click', () => {
    const snap = undo.pop();
    if (!snap) { toast('Niente da annullare'); return; }
    ctx2d(mask).putImageData(snap, 0, 0);
    render();
  });
  $('e-zoom').addEventListener('click', fit);
  // Quanto si vedono le parti tolte (0 = per niente: si vede solo il capo ritagliato).
  $('e-ghost').addEventListener('input', () => { if (W) render(); });
  // Sfondo di contrasto: su scuro o verde si vedono meglio i residui chiari.
  for (const b of document.querySelectorAll('.e-bg')) {
    b.addEventListener('click', () => {
      for (const o of document.querySelectorAll('.e-bg')) o.setAttribute('aria-pressed', String(o === b));
      $('e-stage').dataset.bg = b.dataset.bg;
    });
  }
  $('e-all').addEventListener('click', () => fillMask(g => { g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); }));
  $('e-ai').addEventListener('click', redoAI);
  $('e-phone').addEventListener('click', redoPhone);
  $('e-save').addEventListener('click', finish);
  window.addEventListener('resize', () => { if (!$('editor').hidden && W) fit(); });
  guards.set($('editor'), async () => {
    if (busy) return false;
    if (!changed) return true;
    return ask('Uscire senza salvare?', 'Le modifiche allo scontorno andranno perse.', 'Esci');
  });
}
