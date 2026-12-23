// Outfit → "Componi": scegli tu i capi dall'armadio e li vedi in una griglia
// ordinata (cappello in alto, maglia e giacca in mezzo, scarpe in basso).
// Con "Anteprima realistica" il ponte (Cloudflare, modello FLUX.2) genera una foto
// di un manichino, o della persona stessa (sua foto), che indossa proprio quei capi.
import { $, el, chip, toast } from './ui.js';
import { outfitsDb, meta, newId } from './db.js';
import { CATEGORIES, label } from './taxonomy.js';
import { loadImage, drawScaled, toBlob, shrinkPhoto } from './image.js';
import { bridge } from './sources.js';
import * as worn from './worn.js';
import { emo, spark } from './theme.js';

// Posti nella griglia (area CSS) e ordine di scelta.
const SLOTS = [
  { k: 'intero', name: 'Vestito', cats: ['vestito', 'completo'] },
  { k: 'sotto', name: 'Sotto', cats: ['pantaloni', 'jeans', 'shorts', 'gonna'] },
  { k: 'sopra', name: 'Sopra', cats: ['top', 'camicia', 'maglione', 'costume'] },
  { k: 'giacca', name: 'Giacca', cats: ['giacca'] },
  { k: 'scarpe', name: 'Scarpe', cats: ['scarpe'] },
  { k: 'borsa', name: 'Borsa', cats: ['borsa'] },
  { k: 'accessorio', name: 'Accessori', cats: ['accessorio', 'altro'] },
  { k: 'cappello', name: 'Cappello', cats: ['cappello'] },
];
const slotOf = cat => SLOTS.find(s => s.cats.includes(cat)) || SLOTS[SLOTS.length - 2];
const EN = {
  top: 'top / t-shirt', camicia: 'shirt', maglione: 'sweater', giacca: 'jacket', pantaloni: 'trousers', jeans: 'jeans',
  shorts: 'shorts', gonna: 'skirt', vestito: 'dress', completo: 'jumpsuit', scarpe: 'pair of shoes', borsa: 'bag',
  cappello: 'hat', costume: 'swimwear top', accessorio: 'accessory', altro: 'accessory',
};

let ctx = null;              // { getItems, urlFor, openDetail }
let onSaved = () => {};      // ridisegna "Salvati"
let layers = {};             // slot -> { id }
let pick = 'sopra';          // posto scelto nel selettore
let preview = null;          // { blob, url, sig } ultima anteprima realistica
let busy = false;
let mode = 'manichino';      // anteprima su: 'manichino' o 'me' (foto della persona)
let myPhoto = null;          // Blob della foto a figura intera
let myPhotoUrl = '';
let quality = 'normale';     // 'normale': modello leggero (tante al giorno) · 'alta': modello grande (poche)
let saveTimer = null;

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
    if (d && d.mode) mode = d.mode;
    if (d && d.quality) quality = d.quality;
    const ph = await meta.get('tryonPhoto');
    if (ph && ph.buf) setMyPhoto(new Blob([ph.buf], { type: ph.type || 'image/jpeg' }));
  } catch { /* ignora */ }
  return tabBtn;
}

function buildPane() {
  return el('section', { id: 'o-compose-pane', class: 'pane', hidden: true }, [
    el('h2', { class: 'pane-title', text: 'Componi il tuo look' }),
    el('p', { class: 'hint', text: 'Tocca un riquadro o una categoria e scegli il capo qui sotto. Tocca di nuovo un capo per toglierlo.' }),
    el('div', { id: 'c-stage', class: 'c-board' }),
    el('div', { id: 'c-slots', class: 'chips c-slots' }),
    el('div', { id: 'c-items', class: 'c-items' }),
    el('p', { id: 'c-empty', class: 'hint', hidden: true }),
    el('p', { class: 'label', text: 'Anteprima realistica su:' }),
    el('div', { id: 'c-mode', class: 'opts' }),
    el('div', { id: 'c-me', class: 'c-me', hidden: true }),
    el('p', { class: 'label', text: 'Qualità:' }),
    el('div', { id: 'c-quality', class: 'opts' }),
    el('p', { id: 'c-quality-hint', class: 'hint' }),
    el('input', { id: 'c-me-file', type: 'file', accept: 'image/*', hidden: true, onchange: onMyPhoto }),
    el('input', { id: 'c-title', class: 'text-in', maxlength: '60', placeholder: 'Nome del look (facoltativo), es. Aperitivo in centro' }),
    el('div', { class: 'row c-actions' }, [
      el('button', { id: 'c-preview', class: 'pill', type: 'button', onclick: makePreview }, [spark(), ' Anteprima realistica']),
      el('button', { id: 'c-save', class: 'pill ghost', type: 'button', text: '♡ Salva look', onclick: saveLook }),
    ]),
    el('p', { id: 'c-status', class: 'status' }),
    el('div', { id: 'c-result', class: 'c-result', hidden: true }),
    el('button', { class: 'link-btn', type: 'button', text: 'Svuota', onclick: clearAll }),
  ]);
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
  $('c-preview').disabled = busy || !n || (mode === 'me' && !myPhoto);
  $('c-save').disabled = n < 2;
  renderMode();
}

/* ---------- Anteprima su di me: la foto della persona ---------- */

function setMyPhoto(blob) {
  if (myPhotoUrl) URL.revokeObjectURL(myPhotoUrl);
  myPhoto = blob;
  myPhotoUrl = blob ? URL.createObjectURL(blob) : '';
}

function renderMode() {
  $('c-mode').replaceChildren(
    chip('🧍‍♀️ Manichino', mode === 'manichino', () => setMode('manichino')),
    chip('📷 La mia foto', mode === 'me', () => setMode('me')),
  );
  $('c-quality').replaceChildren(
    chip('Normale', quality === 'normale', () => { quality = 'normale'; changed(); }),
    chip('Alta', quality === 'alta', () => { quality = 'alta'; changed(); }),
  );
  $('c-quality-hint').textContent = quality === 'alta'
    ? 'Più fedele nei dettagli, ma gratis solo circa 6 anteprime al giorno.'
    : 'Molto buona e gratis fino a circa 80-100 anteprime al giorno.';
  const box = $('c-me');
  box.hidden = mode !== 'me';
  if (mode !== 'me') return;
  box.replaceChildren(...(myPhoto ? [
    el('img', { src: myPhotoUrl, alt: 'La tua foto' }),
    el('div', {}, [
      el('p', { class: 'hint', text: 'I capi scelti verranno "indossati" da te in questa foto.' }),
      el('div', { class: 'row wrap' }, [
        el('button', { class: 'pill ghost', type: 'button', text: 'Cambia foto', onclick: () => $('c-me-file').click() }),
        el('button', { class: 'link-btn', type: 'button', text: 'Togli', onclick: removeMyPhoto }),
      ]),
    ]),
  ] : [
    el('div', {}, [
      el('p', { class: 'hint', text: 'Carica una tua foto a figura intera: in piedi, di fronte, braccia lungo i fianchi, testa e piedi visibili, buona luce. Resta solo su questo telefono; viene inviata al ponte solo per creare l\'anteprima e non viene conservata.' }),
      el('button', { class: 'pill', type: 'button', text: '📷 Carica la tua foto', onclick: () => $('c-me-file').click() }),
    ]),
  ]));
}

function setMode(m) {
  mode = m;
  changed();
}

async function onMyPhoto(e) {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const blob = await shrinkPhoto(f, 1024);
    await meta.set('tryonPhoto', { buf: await blob.arrayBuffer(), type: blob.type || 'image/jpeg' });
    setMyPhoto(blob);
    toast(`Foto salvata ${emo('heart')}`);
    changed();
  } catch {
    toast('Questa foto non si può leggere.');
  }
}

async function removeMyPhoto() {
  await meta.set('tryonPhoto', null).catch(() => {});
  setMyPhoto(null);
  changed();
}

function renderStage(items) {
  const board = $('c-stage');
  const whole = !!layers.intero;
  board.classList.toggle('whole', whole);
  const show = ['cappello', 'accessorio', 'giacca', whole ? 'intero' : 'sopra', 'borsa', ...(whole ? [] : ['sotto']), 'scarpe'];
  board.replaceChildren(...show.map(k => {
    const s = SLOTS.find(x => x.k === k);
    const L = layers[k];
    const it = L && items.get(L.id);
    return el('button', {
      class: 'c-cell' + (it ? ' full' : '') + (pick === k ? ' on' : ''), type: 'button',
      style: `grid-area:${k}`, 'data-slot': k,
      'aria-label': it ? `${s.name}: ${it.name || label(CATEGORIES, it.category)}` : `Scegli ${s.name}`,
      onclick: () => { pick = k; render(); $('c-items').scrollIntoView({ behavior: 'smooth', block: 'nearest' }); },
    }, it ? [
      el('img', { src: ctx.urlFor(it), alt: '', draggable: 'false' }),
      el('span', { class: 'c-x', role: 'button', 'aria-label': 'Togli', text: '×', onclick: e => { e.stopPropagation(); delete layers[k]; changed(); } }),
    ] : [el('span', { class: 'c-plus', text: '+' }), el('span', { class: 'c-name', text: s.name })]);
  }));
}

function renderPicker(items) {
  const all = [...items.values()];
  const counts = {};
  for (const it of all) { const s = slotOf(it.category).k; counts[s] = (counts[s] || 0) + 1; }
  $('c-slots').replaceChildren(...SLOTS.filter(s => counts[s.k] || s.k === pick).map(s =>
    chip(`${s.name} · ${counts[s.k] || 0}`, pick === s.k, () => { pick = s.k; render(); })));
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
  const name = SLOTS.find(x => x.k === pick).name.toLowerCase();
  $('c-empty').hidden = list.length > 0;
  $('c-empty').textContent = all.length ? `Nell'armadio non hai ancora capi di tipo "${name}".` : 'Aggiungi qualche capo all\'armadio per comporre i tuoi look.';
}

/* ---------- Scelta dei capi ---------- */

function toggleItem(it) {
  const s = slotOf(it.category);
  if (layers[s.k] && layers[s.k].id === it.id) {
    delete layers[s.k];
  } else {
    layers[s.k] = { id: it.id };
    // Un vestito sostituisce sopra e sotto, e viceversa.
    if (s.k === 'intero') { delete layers.sopra; delete layers.sotto; }
    if (s.k === 'sopra' || s.k === 'sotto') delete layers.intero;
  }
  changed();
}

// Carica un look (proposto dall'AI o salvato) nella griglia.
export function loadItems(ids) {
  const items = byId();
  layers = {};
  for (const id of ids) {
    const it = items.get(id);
    if (!it) continue;
    const s = slotOf(it.category);
    if (layers[s.k]) continue;
    layers[s.k] = { id };
  }
  if (layers.intero) { delete layers.sopra; delete layers.sotto; }
  changed();
}

// Prova subito un look (per esempio uno creato dall'AI): lo carica e crea l'anteprima.
export async function tryOn(ids) {
  loadItems(ids);
  $('c-result').hidden = true;
  await makePreview();
}

function changed() {
  preview = null;
  $('c-result').hidden = true;
  render();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => meta.set('composeDraft', { layers, mode, quality }).catch(() => {}), 400);
}

function clearAll() {
  layers = {};
  changed();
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

// Più capi in un'unica immagine (griglia a 2 colonne): così il modello, che accetta
// al massimo 4 immagini, riceve tutti i capi scelti.
async function collageImage(list) {
  const cols = list.length > 1 ? 2 : 1;
  const rows = Math.ceil(list.length / cols);
  const cell = Math.min(480, Math.floor(1024 / rows));
  const c = document.createElement('canvas');
  c.width = cols * cell; c.height = rows * cell;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  for (let i = 0; i < list.length; i++) {
    const img = await loadImage(list[i].useCutout && list[i].cutout ? list[i].cutout : list[i].photo);
    const src = drawScaled(img, cell - 24);
    const x = (i % cols) * cell + (cell - src.width) / 2;
    const y = Math.floor(i / cols) * cell + (cell - src.height) / 2;
    g.drawImage(src, x, y);
  }
  g.strokeStyle = '#d9d9d9';
  g.lineWidth = 3;
  for (let i = 1; i < cols; i++) { g.beginPath(); g.moveTo(i * cell, 0); g.lineTo(i * cell, c.height); g.stroke(); }
  for (let j = 1; j < rows; j++) { g.beginPath(); g.moveTo(0, j * cell); g.lineTo(c.width, j * cell); g.stroke(); }
  return toBlob(c, 'image/jpeg', 0.9);
}

const garment = it => `${EN[it.category] || 'garment'}${it.name ? ` ("${it.name}")` : ''}`;

async function makePreview() {
  if (busy) return;
  const base = bridge.get();
  if (!base) { setStatus('Serve il ponte (Impostazioni → Ponte).', 'err'); return; }
  const items = byId();
  // Prima i capi che si vedono di più.
  const order = ['intero', 'sopra', 'sotto', 'giacca', 'scarpe', 'borsa', 'cappello', 'accessorio'];
  const chosen = order.filter(k => layers[k]).map(k => items.get(layers[k].id)).filter(Boolean);
  const onMe = mode === 'me';
  if (onMe && !myPhoto) { setStatus('Prima carica una tua foto.', 'err'); return; }
  // Il modello accetta 4 immagini (la tua foto ne usa una): se i capi sono di più,
  // gli ultimi finiscono tutti insieme in un'unica immagine a griglia.
  const slots = onMe ? 3 : 4;
  if (!chosen.length) return;
  const single = chosen.length > slots ? chosen.slice(0, slots - 1) : chosen;
  const grouped = chosen.length > slots ? chosen.slice(slots - 1) : [];
  busy = true;
  render();
  setStatus("Creo l'anteprima… (circa 10-30 secondi)");
  try {
    const form = new FormData();
    const first = onMe ? 2 : 1;
    const parts = single.map((it, i) => `image ${i + first} is the ${garment(it)}`);
    if (grouped.length) {
      parts.push(`image ${single.length + first} is a collage of ${grouped.length} garments separated by grey lines; in reading order (left to right, top to bottom) they are: ${grouped.map(garment).join(', ')}`);
    }
    const hasJacket = chosen.some(it => it.category === 'giacca');
    const fidelity = 'Reproduce every garment faithfully: same colors, prints, text, fabric, length, fit and details. ';
    const jacket = hasJacket ? 'The jacket is worn open over the other clothes. ' : '';
    let w = 768, h = 1024;
    if (onMe) {
      const img = await loadImage(myPhoto);
      const r = img.width / img.height;
      const r16 = v => Math.max(256, Math.round(v / 16) * 16);
      if (r < 1) { h = 1024; w = r16(1024 * r); } else { w = 1024; h = r16(1024 / r); }
      form.append('prompt', `Image 1 is a photo of a person. Dress this same person in all the garments shown in the other reference images: ${parts.join('; ')}. ` +
        fidelity + jacket +
        'Clothes of the person that are not replaced stay as they are. ' +
        'Keep the face, hair, body shape, pose, framing, background and lighting exactly as in image 1. Realistic photo.');
    } else {
      form.append('prompt', `Full-body fashion catalog photo of a faceless glossy white female mannequin standing straight, front view, entirely visible from head to feet. ` +
        `The mannequin wears all and only these garments from the reference images: ${parts.join('; ')}. ` +
        fidelity + 'Do not add other clothes. ' + jacket +
        `Plain soft blush-pink seamless studio background, soft even lighting, realistic photo.`);
    }
    form.append('width', String(w));
    form.append('height', String(h));
    let k = 0;
    if (onMe) form.append(`input_image_${k++}`, myPhoto, 'persona.jpg');
    for (const it of single) form.append(`input_image_${k++}`, await refImage(it), `capo${k}.jpg`);
    if (grouped.length) form.append(`input_image_${k++}`, await collageImage(grouped), 'capi.jpg');
    const ask = async light => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 90000);
      try {
        return await fetch(base + '/tryon' + (light ? '?model=4b' : ''), { method: 'POST', body: form, signal: ctrl.signal });
      } finally {
        clearTimeout(timer);
      }
    };
    let res = await ask(quality !== 'alta');
    // Finite le anteprime "Alta" di oggi: riprova con il modello leggero, che consuma molto meno.
    if (res.status === 429 && quality === 'alta') {
      setStatus('Anteprime "Alta" finite per oggi: uso la qualità Normale…');
      res = await ask(true);
    }
    if (!res.ok) {
      const j = await res.json().catch(() => ({}));
      if (res.status === 404 || res.status === 405) throw new Error('Il ponte va aggiornato per le anteprime: chiedi a chi l\'ha installato.');
      throw new Error(j.error || `Il ponte ha risposto ${res.status}`);
    }
    const blob = await res.blob();
    if (preview && preview.url) URL.revokeObjectURL(preview.url);
    preview = { blob, url: URL.createObjectURL(blob), sig: worn.sig(Object.values(layers).map(l => l.id)), onMe };
    showResult();
    setStatus(`Ecco il tuo look ${emo('spark')}`, 'ok');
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
    el('img', { src: preview.url, alt: preview.onMe ? 'Anteprima del look su di te' : 'Anteprima del look sul manichino' }),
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
      items: ids, composed: true,
    };
    if (preview && preview.sig === s) rec.photo = preview.blob;
    await outfitsDb.put(rec);
    toast(old ? `Look aggiornato in "Salvati" ${emo('heart')}` : `Look salvato: lo trovi in "Salvati" ${emo('heart')}`);
    onSaved();
  } catch {
    toast('Non sono riuscita a salvare il look.');
  }
}
