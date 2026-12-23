// Outfit → "Componi": scegli tu i capi dall'armadio e li vedi su un manichino.
// Ogni capo si mette da solo al suo posto; con le dita lo sposti e lo ingrandisci.
// Con "Anteprima realistica" il ponte (Cloudflare, modello FLUX.2) genera una foto
// di un manichino che indossa proprio quei capi.
import { $, el, chip, toast } from './ui.js';
import { outfitsDb, meta, newId } from './db.js';
import { CATEGORIES, label } from './taxonomy.js';
import { loadImage, drawScaled, toBlob } from './image.js';
import { bridge } from './sources.js';
import * as worn from './worn.js';

// Posti sul manichino: centro (cx, cy), larghezza e altezza in % del palco.
// align: come si appoggia il capo nel suo riquadro (in alto, in basso, al centro).
const SLOTS = [
  { k: 'intero', name: 'Vestito', cats: ['vestito', 'completo'], box: [50, 50, 54, 64], align: 'top', z: 1 },
  { k: 'sotto', name: 'Sotto', cats: ['pantaloni', 'jeans', 'shorts', 'gonna'], box: [50, 69, 38, 46], align: 'top', z: 2 },
  { k: 'sopra', name: 'Sopra', cats: ['top', 'camicia', 'maglione', 'costume'], box: [50, 32, 54, 31], align: 'top', z: 3 },
  { k: 'giacca', name: 'Giacca', cats: ['giacca'], box: [50, 35, 62, 40], align: 'top', z: 4 },
  { k: 'scarpe', name: 'Scarpe', cats: ['scarpe'], box: [50, 93, 36, 9], align: 'bottom', z: 5 },
  { k: 'borsa', name: 'Borsa', cats: ['borsa'], box: [83, 55, 26, 22], align: 'center', z: 6 },
  { k: 'accessorio', name: 'Accessori', cats: ['accessorio', 'altro'], box: [17, 32, 22, 16], align: 'center', z: 7 },
  { k: 'cappello', name: 'Cappello', cats: ['cappello'], box: [50, 7, 28, 12], align: 'bottom', z: 8 },
];
const slotOf = cat => SLOTS.find(s => s.cats.includes(cat)) || SLOTS[SLOTS.length - 2];
const EN = {
  top: 'top / t-shirt', camicia: 'shirt', maglione: 'sweater', giacca: 'jacket', pantaloni: 'trousers', jeans: 'jeans',
  shorts: 'shorts', gonna: 'skirt', vestito: 'dress', completo: 'jumpsuit', scarpe: 'pair of shoes', borsa: 'bag',
  cappello: 'hat', costume: 'swimwear top', accessorio: 'accessory', altro: 'accessory',
};

let ctx = null;              // { getItems, urlFor, openDetail }
let onSaved = () => {};      // ridisegna "Salvati"
let layers = {};             // slot -> { id, dx, dy, s }
let pick = 'sopra';          // posto scelto nel selettore
let selected = null;         // posto selezionato sul manichino
let preview = null;          // { blob, url, sig } ultima anteprima realistica
let busy = false;
let saveTimer = null;
const pointers = new Map();
let gesture = null;

const byId = () => new Map(ctx.getItems().map(i => [i.id, i]));

/* ---------- Avvio ---------- */

export async function initCompose(c, saved) {
  ctx = c;
  if (saved) onSaved = saved;
  // Scheda e pannello si aggiungono da soli alla schermata Outfit.
  const seg = $('o-tab-new').parentElement;
  seg.classList.add('seg4');
  const tabBtn = el('button', { id: 'o-tab-compose', class: 'seg-btn', role: 'tab', 'aria-selected': 'false', type: 'button', text: 'Componi' });
  seg.insertBefore(tabBtn, $('o-tab-saved'));
  $('o-tab-new').textContent = 'Crea look';
  $('o-new-pane').after(buildPane());
  try {
    const d = await meta.get('composeDraft');
    if (d && d.layers) layers = d.layers;
  } catch { /* ignora */ }
  return tabBtn;
}

function buildPane() {
  return el('section', { id: 'o-compose-pane', class: 'pane', hidden: true }, [
    el('h2', { class: 'pane-title', text: 'Componi il tuo look' }),
    el('p', { class: 'hint', text: 'Scegli i capi qui sotto: vanno da soli sul manichino. Tocca un capo per selezionarlo, trascinalo con un dito, ingrandiscilo con due.' }),
    el('div', { id: 'c-stage', class: 'c-stage' }, [mannequin()]),
    el('div', { class: 'row c-tools' }, [
      el('button', { id: 'c-smaller', class: 'pill ghost', type: 'button', text: '−', 'aria-label': 'Rimpicciolisci', onclick: () => scaleSel(1 / 1.1) }),
      el('button', { id: 'c-bigger', class: 'pill ghost', type: 'button', text: '+', 'aria-label': 'Ingrandisci', onclick: () => scaleSel(1.1) }),
      el('button', { id: 'c-remove', class: 'pill ghost', type: 'button', text: 'Togli', onclick: removeSel }),
      el('button', { class: 'pill ghost', type: 'button', text: '↺ Posizioni', onclick: resetPos }),
    ]),
    el('div', { id: 'c-slots', class: 'chips c-slots' }),
    el('div', { id: 'c-items', class: 'c-items' }),
    el('p', { id: 'c-empty', class: 'hint', hidden: true }),
    el('input', { id: 'c-title', class: 'text-in', maxlength: '60', placeholder: 'Nome del look (facoltativo), es. Aperitivo in centro' }),
    el('div', { class: 'row c-actions' }, [
      el('button', { id: 'c-preview', class: 'pill', type: 'button', text: '✨ Anteprima realistica', onclick: makePreview }),
      el('button', { id: 'c-save', class: 'pill ghost', type: 'button', text: '♡ Salva look', onclick: saveLook }),
    ]),
    el('p', { id: 'c-status', class: 'status' }),
    el('div', { id: 'c-result', class: 'c-result', hidden: true }),
    el('button', { class: 'link-btn', type: 'button', text: 'Svuota il manichino', onclick: clearAll }),
  ]);
}

// Manichino stilizzato (disegnato qui, niente immagini esterne).
function mannequin() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 300 500');
  svg.setAttribute('class', 'c-mannequin');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = `
    <defs><linearGradient id="mq" x1="0" x2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#f6e9f6"/></linearGradient></defs>
    <ellipse cx="150" cy="488" rx="70" ry="7" fill="#f3d6e6"/>
    <g fill="url(#mq)" stroke="#e7b8d3" stroke-width="2.5" stroke-linejoin="round">
      <ellipse cx="150" cy="38" rx="22" ry="27"/>
      <path d="M140 62h20v20h-20z"/>
      <path d="M150 80c-22 0-50 4-58 14-8 10-10 40-12 70-2 34-4 66-6 86l10 2c4-26 8-58 12-84 2 26-2 60-4 92 4 20 4 40 2 52h112c-2-12-2-32 2-52-2-32-6-66-4-92 4 26 8 58 12 84l10-2c-2-20-4-52-6-86-2-30-4-60-12-70-8-10-36-14-58-14z"/>
      <path d="M110 300c-2 40 0 100 6 160h22c4-56 8-110 10-150h4c2 40 6 94 10 150h22c6-60 8-120 6-160z"/>
      <ellipse cx="127" cy="468" rx="17" ry="7"/><ellipse cx="173" cy="468" rx="17" ry="7"/>
    </g>`;
  return svg;
}

/* ---------- Mostra ---------- */

export function showCompose() {
  render();
}

function render() {
  const items = byId();
  // Togli i capi che non ci sono più nell'armadio.
  for (const k of Object.keys(layers)) if (!items.has(layers[k].id)) delete layers[k];
  renderStage(items);
  renderPicker(items);
  const n = Object.keys(layers).length;
  $('c-preview').disabled = busy || !n;
  $('c-save').disabled = n < 2;
  $('c-remove').disabled = $('c-smaller').disabled = $('c-bigger').disabled = !selected || !layers[selected];
}

function renderStage(items) {
  const stage = $('c-stage');
  for (const n of [...stage.querySelectorAll('.c-layer')]) n.remove();
  for (const s of SLOTS) {
    const L = layers[s.k];
    if (!L) continue;
    const it = items.get(L.id);
    const [cx, cy, w, h] = s.box;
    const W = w * L.s, H = h * L.s;
    const node = el('div', {
      class: 'c-layer' + (selected === s.k ? ' sel' : ''),
      style: `left:${cx + L.dx - W / 2}%;top:${cy + L.dy - H / 2}%;width:${W}%;height:${H}%;z-index:${s.z}`,
      'data-slot': s.k,
    }, [el('img', { src: ctx.urlFor(it), alt: it.name || '', draggable: 'false', style: `object-position:center ${s.align}` })]);
    stage.append(node);
  }
}

function renderPicker(items) {
  const all = [...items.values()];
  const counts = {};
  for (const it of all) { const s = slotOf(it.category).k; counts[s] = (counts[s] || 0) + 1; }
  $('c-slots').replaceChildren(...SLOTS.filter(s => counts[s.k]).map(s =>
    chip(`${s.name} · ${counts[s.k]}`, pick === s.k, () => { pick = s.k; render(); })));
  if (!counts[pick]) pick = (SLOTS.find(s => counts[s.k]) || SLOTS[2]).k;
  const list = all.filter(it => slotOf(it.category).k === pick);
  const stats = worn.itemStats();
  $('c-items').replaceChildren(...list.map(it => {
    const on = layers[pick] && layers[pick].id === it.id;
    const st = stats.get(it.id);
    return el('button', {
      class: 'c-item' + (on ? ' on' : ''), type: 'button', 'aria-pressed': on ? 'true' : 'false',
      'aria-label': it.name || label(CATEGORIES, it.category),
      onclick: () => toggleItem(it),
    }, [
      el('img', { src: ctx.urlFor(it), alt: '', loading: 'lazy' }),
      st ? el('span', { class: 'piece-tag', text: worn.short(st.last) }) : null,
    ]);
  }));
  $('c-empty').hidden = all.length > 0;
  $('c-empty').textContent = 'Aggiungi qualche capo all\'armadio per comporre i tuoi look.';
}

/* ---------- Scelta dei capi ---------- */

function toggleItem(it) {
  const s = slotOf(it.category);
  if (layers[s.k] && layers[s.k].id === it.id) {
    delete layers[s.k];
    if (selected === s.k) selected = null;
  } else {
    layers[s.k] = { id: it.id, dx: 0, dy: 0, s: 1 };
    // Un vestito sostituisce sopra e sotto, e viceversa.
    if (s.k === 'intero') { delete layers.sopra; delete layers.sotto; }
    if (s.k === 'sopra' || s.k === 'sotto') delete layers.intero;
    selected = s.k;
  }
  changed();
}

// Carica un look (proposto dall'AI o salvato) sul manichino.
export function loadItems(ids, layout = null) {
  const items = byId();
  layers = {};
  for (const id of ids) {
    const it = items.get(id);
    if (!it) continue;
    const s = slotOf(it.category);
    if (layers[s.k]) continue;
    layers[s.k] = layout && layout[s.k] && layout[s.k].id === id ? { ...layout[s.k] } : { id, dx: 0, dy: 0, s: 1 };
  }
  if (layers.intero) { delete layers.sopra; delete layers.sotto; }
  selected = null;
  changed();
}

function changed() {
  preview = null;
  $('c-result').hidden = true;
  render();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => meta.set('composeDraft', { layers }).catch(() => {}), 400);
}

function scaleSel(f) {
  const L = selected && layers[selected];
  if (!L) return;
  L.s = Math.min(2.5, Math.max(0.4, L.s * f));
  changed();
}

function removeSel() {
  if (!selected || !layers[selected]) return;
  delete layers[selected];
  selected = null;
  changed();
}

function resetPos() {
  for (const L of Object.values(layers)) { L.dx = 0; L.dy = 0; L.s = 1; }
  changed();
}

function clearAll() {
  layers = {};
  selected = null;
  changed();
}

/* ---------- Dita: selezione, trascinamento, zoom ---------- */

function stagePos(e) {
  const r = $('c-stage').getBoundingClientRect();
  return [((e.clientX - r.left) / r.width) * 100, ((e.clientY - r.top) / r.height) * 100];
}

export function bindGestures() {
  const st = $('c-stage');
  st.addEventListener('pointerdown', e => {
    const layer = e.target.closest('.c-layer');
    if (pointers.size === 0) {
      if (!layer) { if (selected) { selected = null; render(); } return; }
      selected = layer.dataset.slot;
      for (const n of st.querySelectorAll('.c-layer')) n.classList.toggle('sel', n === layer);
      $('c-remove').disabled = $('c-smaller').disabled = $('c-bigger').disabled = false;
    }
    if (!selected) return;
    st.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, stagePos(e));
    const L = layers[selected];
    if (pointers.size === 1) gesture = { kind: 'move', start: stagePos(e), dx: L.dx, dy: L.dy };
    else if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      gesture = { kind: 'pinch', d: Math.hypot(a[0] - b[0], a[1] - b[1]) || 1, s: L.s };
    }
    e.preventDefault();
  });
  st.addEventListener('pointermove', e => {
    if (!pointers.has(e.pointerId) || !gesture || !layers[selected]) return;
    pointers.set(e.pointerId, stagePos(e));
    const L = layers[selected];
    if (gesture.kind === 'move' && pointers.size === 1) {
      const p = stagePos(e);
      L.dx = Math.max(-45, Math.min(45, gesture.dx + p[0] - gesture.start[0]));
      L.dy = Math.max(-45, Math.min(45, gesture.dy + p[1] - gesture.start[1]));
    } else if (gesture.kind === 'pinch' && pointers.size >= 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a[0] - b[0], a[1] - b[1]) || 1;
      L.s = Math.min(2.5, Math.max(0.4, gesture.s * d / gesture.d));
    }
    renderStage(byId());
    e.preventDefault();
  });
  const up = e => {
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    if (pointers.size === 1 && layers[selected]) {
      const L = layers[selected];
      gesture = { kind: 'move', start: [...pointers.values()][0], dx: L.dx, dy: L.dy };
    }
    if (!pointers.size) { gesture = null; changed(); }
  };
  st.addEventListener('pointerup', up);
  st.addEventListener('pointercancel', up);
}

/* ---------- Anteprima realistica (ponte: FLUX.2 su Cloudflare) ---------- */

function setStatus(text, cls = '') { $('c-status').textContent = text; $('c-status').className = 'status ' + cls; }

// Il capo su fondo bianco, più piccolo di 512 px (limite del modello).
async function refImage(it) {
  const img = await loadImage(it.useCutout && it.cutout ? it.cutout : it.photo);
  const src = drawScaled(img, 496);
  const c = document.createElement('canvas');
  c.width = src.width; c.height = src.height;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(src, 0, 0);
  return toBlob(c, 'image/jpeg', 0.9);
}

async function makePreview() {
  if (busy) return;
  const base = bridge.get();
  if (!base) { setStatus('Serve il ponte (Impostazioni → Ponte).', 'err'); return; }
  const items = byId();
  // Al massimo 4 capi: prima quelli che si vedono di più.
  const order = ['intero', 'sopra', 'sotto', 'giacca', 'scarpe', 'borsa', 'cappello', 'accessorio'];
  const chosen = order.filter(k => layers[k]).map(k => items.get(layers[k].id)).filter(Boolean);
  const used = chosen.slice(0, 4);
  if (!used.length) return;
  busy = true;
  render();
  setStatus(`Creo l'anteprima… (circa 10-30 secondi)${chosen.length > 4 ? ' · uso i primi 4 capi' : ''}`);
  try {
    const form = new FormData();
    const parts = used.map((it, i) => `image ${i + 1} is the ${EN[it.category] || 'garment'}${it.name ? ` ("${it.name}")` : ''}`);
    const hasJacket = used.some(it => it.category === 'giacca');
    form.append('prompt', `Full-body fashion catalog photo of a faceless glossy white female mannequin standing straight, front view, entirely visible from head to feet. ` +
      `The mannequin wears exactly these garments from the reference images: ${parts.join('; ')}. ` +
      `Reproduce every garment faithfully: same colors, prints, text, fabric, length, fit and details; do not add other clothes. ` +
      `${hasJacket ? 'The jacket is worn open over the other clothes. ' : ''}` +
      `Plain soft blush-pink seamless studio background, soft even lighting, realistic photo.`);
    form.append('width', '768');
    form.append('height', '1024');
    for (let i = 0; i < used.length; i++) form.append(`input_image_${i}`, await refImage(used[i]), `capo${i}.jpg`);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 90000);
    const res = await fetch(base + '/tryon', { method: 'POST', body: form, signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      if (res.status === 404 || res.status === 405) throw new Error('Il ponte va aggiornato per le anteprime: chiedi a chi l\'ha installato.');
      throw new Error(j.error || `Il ponte ha risposto ${res.status}`);
    }
    const blob = await res.blob();
    if (preview && preview.url) URL.revokeObjectURL(preview.url);
    preview = { blob, url: URL.createObjectURL(blob), sig: worn.sig(Object.values(layers).map(l => l.id)) };
    showResult();
    setStatus('Ecco il tuo look ✨', 'ok');
  } catch (err) {
    setStatus(err && err.name === 'AbortError' ? 'Ci sta mettendo troppo: riprova tra poco.' : ((err && err.message) || 'Anteprima non riuscita.'), 'err');
  } finally {
    busy = false;
    render();
  }
}

function showResult() {
  const box = $('c-result');
  box.replaceChildren(
    el('img', { src: preview.url, alt: 'Anteprima del look sul manichino' }),
    el('div', { class: 'row c-actions' }, [
      el('button', { class: 'pill ghost', type: 'button', text: '⬇︎ Salva nel telefono', onclick: downloadPreview }),
      el('button', { class: 'pill', type: 'button', text: '♡ Salva look con foto', onclick: saveLook }),
    ]),
    el('p', { class: 'hint', text: "L'anteprima è generata dall'AI: colori e forme sono fedeli, i dettagli piccoli (scritte, stampe) possono cambiare un po'." }),
  );
  box.hidden = false;
  box.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function downloadPreview() {
  if (!preview) return;
  const file = new File([preview.blob], `musa-look-${Date.now()}.${/png/.test(preview.blob.type) ? 'png' : 'jpg'}`, { type: preview.blob.type || 'image/jpeg' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Il mio look · Musa' }); } catch { /* annullato */ }
    return;
  }
  const a = el('a', { href: preview.url, download: file.name });
  document.body.append(a);
  a.click();
  a.remove();
}

/* ---------- Salva ---------- */

async function saveLook() {
  const ids = Object.values(layers).map(l => l.id);
  if (ids.length < 2) { toast('Scegli almeno 2 capi.'); return; }
  const title = $('c-title').value.trim() || 'Il mio look';
  const s = worn.sig(ids);
  try {
    const all = await outfitsDb.all();
    const old = all.find(o => worn.sig(o.items) === s);
    const rec = {
      ...(old || {}), id: old ? old.id : newId(), createdAt: old ? old.createdAt : Date.now(),
      title: old && !$('c-title').value.trim() ? old.title : title, why: (old && old.why) || '',
      items: ids, composed: true, layout: JSON.parse(JSON.stringify(layers)),
    };
    if (preview && preview.sig === s) rec.photo = preview.blob;
    await outfitsDb.put(rec);
    toast(old ? 'Look aggiornato in "Salvati" 💖' : 'Look salvato: lo trovi in "Salvati" 💖');
    onSaved();
  } catch {
    toast('Non sono riuscita a salvare il look.');
  }
}
