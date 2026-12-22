import { db, newId, askPersist, storageInfo } from './db.js';
import { CATEGORIES, COLORS, PATTERNS, SEASONS, STYLES, FORMALITY, AI_LEVELS, label } from './taxonomy.js';
import { shrinkPhoto, cropToContent, forAI, cutoutFromPolygon } from './image.js';
import { removeBg, preloadModel } from './bg.js';
import { analyze, testKey, settings as aiSettings } from './ai.js';
import { exportBackup, importBackup } from './backup.js';
import { $, toast, el, ask, chip, stack, guards, openSheet } from './ui.js';
import { initOutfits, showOutfits } from './outfit.js';
import { initInspo, showInspo, pickInspo } from './inspo.js';
import * as worn from './worn.js';
import { initEditor, openEditor } from './editor.js';
import { initShop, showShop } from './shop.js';

const VERSION = '2.7.0';

const state = {
  items: [],
  filter: { cat: null, color: null, season: null, review: false },
  urls: new Map(),           // id -> objectURL dell'immagine mostrata
};

/* ---------- Immagini ---------- */

function imageOf(item) {
  return item.useCutout && item.cutout ? item.cutout : item.photo;
}

function urlFor(item) {
  const blob = imageOf(item);
  const key = item.id + (item.useCutout && item.cutout ? ':c' : ':p') + ':' + (item.updatedAt || 0);
  const cached = state.urls.get(item.id);
  if (cached && cached.key === key) return cached.url;
  if (cached) URL.revokeObjectURL(cached.url);
  const url = URL.createObjectURL(blob);
  state.urls.set(item.id, { key, url });
  return url;
}

function dropUrl(id) {
  const c = state.urls.get(id);
  if (c) { URL.revokeObjectURL(c.url); state.urls.delete(id); }
}

/* ---------- Griglia e filtri ---------- */

function matches(item) {
  if (item.pending) return true;   // i capi in lavorazione si vedono sempre
  const f = state.filter;
  if (f.review && !item.needsReview) return false;
  if (f.cat && item.category !== f.cat) return false;
  if (f.color && !(item.colors || []).includes(f.color)) return false;
  if (f.season && !(item.seasons || []).includes(f.season)) return false;
  return true;
}

function renderFilters() {
  const f = state.filter;
  const ready = state.items.filter(i => !i.pending);
  const counts = {};
  for (const it of ready) counts[it.category] = (counts[it.category] || 0) + 1;

  const cats = $('cat-chips');
  cats.replaceChildren(
    chip(`Tutto · ${ready.length}`, !f.cat, () => { f.cat = null; render(); }),
    ...CATEGORIES.filter(([k]) => counts[k]).map(([k, name]) =>
      chip(`${name} · ${counts[k]}`, f.cat === k, () => { f.cat = f.cat === k ? null : k; render(); })),
  );

  const extra = $('extra-chips');
  const used = new Set(ready.flatMap(i => i.colors || []));
  const seasonsUsed = new Set(ready.flatMap(i => i.seasons || []));
  const toReview = ready.filter(i => i.needsReview).length;
  extra.replaceChildren(
    ...(toReview ? [chip(`Da rivedere · ${toReview}`, f.review, () => { f.review = !f.review; render(); })] : []),
    ...SEASONS.filter(([k]) => seasonsUsed.has(k)).map(([k, name]) =>
      chip(name, f.season === k, () => { f.season = f.season === k ? null : k; render(); })),
    ...COLORS.filter(([k]) => used.has(k)).map(([k, name, hex]) =>
      chip(name, f.color === k, () => { f.color = f.color === k ? null : k; render(); }, hex)),
  );
  extra.hidden = !ready.length;
  cats.hidden = !ready.length;
}

function renderGrid() {
  const grid = $('grid');
  const shown = state.items.filter(matches);
  const stats = worn.itemStats();
  const cards = [];
  for (const it of shown) {
    const useCut = it.useCutout && it.cutout;
    cards.push(el('button', {
      class: 'card' + (useCut ? '' : ' photo') + (it.pending ? ' working' : ''),
      type: 'button',
      onclick: () => (it.pending ? toast('Questo capo è ancora in lavorazione.') : openDetail(it.id)),
    }, [
      el('img', { src: urlFor(it), alt: it.name || label(CATEGORIES, it.category), loading: 'lazy', decoding: 'async' }),
      el('span', { text: it.pending ? 'In lavorazione…' : it.name || label(CATEGORIES, it.category) }),
      it.needsReview && !it.pending ? el('i', { class: 'badge', title: 'Da rivedere' }) : null,
      stats.has(it.id) && !it.pending ? el('b', { class: 'worn-pill' + (worn.daysSince(stats.get(it.id).last) < 7 ? ' recent' : ''), text: worn.short(stats.get(it.id).last), title: 'Ultima volta indossato' }) : null,
    ]));
  }
  grid.replaceChildren(...cards);

  const empty = !state.items.length;
  $('empty').hidden = !empty;
  $('no-results').hidden = empty || shown.length > 0;
  const cta = $('empty-cta');
  if (cta) cta.textContent = aiSettings.getKey() ? 'Aggiungi il primo capo' : "Prima imposta l'AI (gratis)";
  const n = state.items.filter(i => !i.pending).length;
  $('count').textContent = n ? `${n} cap${n === 1 ? 'o' : 'i'}` : '';
}

function render() {
  renderFilters();
  renderGrid();
}

async function reload() {
  state.items = (await db.all()).sort((a, b) => b.createdAt - a.createdAt);
  render();
  if (view === 'outfit') showOutfits();
}

/* ---------- Schermate (Armadio, Outfit, Ispirazione) ---------- */

let view = 'closet';
const TITLES = { closet: 'Musa', outfit: 'Outfit', inspo: 'Ispirazione', shop: 'Shop' };

// Tasto indietro del telefono: da Outfit o Ispirazione torna all'Armadio,
// chiude i fogli aperti; solo dall'Armadio esce dall'app.
function setView(v, how = 'replace') {
  const from = view;
  view = v;
  for (const name of Object.keys(TITLES)) $('view-' + name).hidden = name !== v;
  for (const t of document.querySelectorAll('.tab')) {
    if (t.dataset.view === v) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
  }
  $('title').textContent = TITLES[v];
  $('count').hidden = v !== 'closet';
  $('tagline').hidden = v !== 'closet';
  $('btn-add').hidden = v === 'outfit' || v === 'shop';
  $('btn-add').setAttribute('aria-label', v === 'inspo' ? 'Aggiungi ispirazioni' : 'Aggiungi capi');
  try {
    const url = v === 'closet' ? location.pathname : '#' + v;
    if (how === 'push' && from === 'closet' && v !== 'closet') history.pushState({ view: v, pushed: true }, '', url);
    else if (how !== 'pop') history.replaceState({ ...(history.state || {}), view: v }, '', url);
  } catch { /* ignora */ }
  window.scrollTo(0, 0);
  if (v === 'outfit') showOutfits();
  if (v === 'inspo') showInspo();
  if (v === 'shop') showShop();
}

for (const t of document.querySelectorAll('.tab')) {
  t.addEventListener('click', () => {
    const v = t.dataset.view;
    if (v === view) { window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
    // Tornando all'Armadio si "consuma" il passo nella cronologia, come col tasto indietro.
    if (v === 'closet' && history.state && history.state.pushed && !history.state.sheet) { history.back(); return; }
    setView(v, 'push');
  });
}
window.addEventListener('popstate', e => {
  // I fogli (schede, impostazioni…) li gestisce ui.js; qui si allinea la schermata.
  if (stack.length) return;
  const v = (e.state && e.state.view) || 'closet';
  if (v !== view && TITLES[v]) setView(v, 'pop');
});

/* ---------- Aggiunta capi ---------- */

// Ogni foto scelta viene salvata subito sul telefono come "in lavorazione":
// se la pagina si ricarica o l'app si chiude, il lavoro riprende da dove era.
//
// Due modi di togliere lo sfondo:
// - "ai" (predefinito): una sola richiesta a Gemini dà contorno + scheda;
//   il telefono non fa calcoli pesanti e si elaborano più capi insieme.
// - "phone": scontorno sul telefono (bordi più precisi, più lento), mentre
//   l'AI compila la scheda del capo precedente.

const BG_MODE_STORE = 'guardaroba.bgMode';
const AI_PARALLEL = 3;
function bgMode() {
  try { return localStorage.getItem(BG_MODE_STORE) === 'phone' ? 'phone' : 'ai'; } catch { return 'ai'; }
}

const queue = [];          // id dei capi da elaborare
let running = false;
let total = 0, done = 0;
let problems = null;
let lastSingle = null;     // se è stato aggiunto un solo capo, poi si apre la scheda

function setQueueText(text) {
  $('queue').hidden = false;
  $('queue-text').textContent = text;
  $('queue-fill').style.width = `${Math.round((done / Math.max(1, total)) * 100)}%`;
}

// Salva il capo solo se esiste ancora (l'utente potrebbe averlo cancellato).
async function saveIfExists(item) {
  if (!(await db.get(item.id))) return false;
  await db.put(item);
  return true;
}

async function enqueue(files, removeBackground) {
  const list = [...files].filter(f => f && (f.type.startsWith('image/') || !f.type));
  if (!list.length) return;
  askPersist();
  const base = Date.now();
  let added = 0;
  for (let i = 0; i < list.length; i++) {
    setQueueText(list.length > 1 ? `Salvo le foto: ${i + 1} di ${list.length}…` : 'Salvo la foto…');
    try {
      const photo = await shrinkPhoto(list[i]);
      const item = {
        id: newId(), createdAt: base + i, updatedAt: base + i,
        name: '', category: 'altro', colors: [], pattern: 'tinta_unita', seasons: [], formality: 2, styles: [], notes: '',
        photo, cutout: null, useCutout: false, needsReview: true, aiModel: null,
        pending: { bg: removeBackground, ai: true },
      };
      await db.put(item);
      queue.push(item.id);
      total++;
      added++;
      lastSingle = list.length === 1 ? item.id : null;
    } catch (err) {
      console.error(err);
      toast(`Una foto non si può leggere${err && err.message ? ': ' + err.message : ''}.`, 5000);
    }
  }
  await reload();
  if (added && !running) runQueue();
}

async function runQueue() {
  running = true;
  problems = { bg: 0, ai: 0, nokey: false, quota: false };
  let aiChain = Promise.resolve();
  const active = new Set();

  const finishOne = async () => {
    done++;
    await reload();
    if (running) setQueueText(done < total ? `Fatti ${done} di ${total}…` : 'Quasi fatto…');
  };

  while (queue.length) {
    const id = queue.shift();
    const n = done + 1;
    let item = await db.get(id);
    if (!item || !item.pending) { done++; continue; }

    if (item.pending.bg && bgMode() === 'ai' && aiSettings.getKey()) {
      // Modo AI: più capi insieme, ognuno con una sola richiesta.
      while (active.size >= AI_PARALLEL) await Promise.race(active);
      setQueueText(total > 1 ? `L'AI sta ritagliando e riconoscendo i capi… (${done} di ${total})` : "L'AI sta ritagliando e riconoscendo il capo…");
      const job = (async () => {
        try { await fullAIStep(item); } catch (err) { console.error(err); }
        finally { active.delete(job); }
        await finishOne();
      })();
      active.add(job);
      continue;
    }

    try {
      if (item.pending.bg) item = await backgroundStep(item, n);
    } catch (err) {
      console.error(err);
    }
    // L'AI lavora in fila, ma in parallelo allo scontorno del capo successivo.
    const current = item;
    aiChain = aiChain.then(() => aiStep(current)).catch(err => console.error(err)).then(finishOne);
    await reload();
  }
  await Promise.all([...active]);
  await aiChain;

  setQueueText('Fatto!');
  setTimeout(() => { if (!running) $('queue').hidden = true; }, 1500);
  running = false;
  total = done = 0;

  const notes = [];
  if (problems.bg) notes.push(`sfondo non tolto su ${problems.bg} foto`);
  if (problems.nokey) notes.push('aggiungi la chiave Gemini nelle impostazioni per compilare le schede da sola');
  else if (problems.quota) notes.push('limite gratuito di Gemini raggiunto: riprova più tardi con "Rianalizza"');
  else if (problems.ai) notes.push(`scheda da completare a mano su ${problems.ai} capi`);
  if (notes.length) { const t = notes.join(' · '); toast(t[0].toUpperCase() + t.slice(1), 6000); }

  const single = lastSingle;
  lastSingle = null;
  if (single && !stack.length && (await db.get(single))) openDetail(single);
}

function noteAIError(err) {
  console.warn('AI fallita', err);
  if (err.kind === 'nokey') problems.nokey = true;
  else if (err.kind === 'quota') problems.quota = true;
  else problems.ai++;
  if (err.kind === 'key') toast('La chiave Gemini non funziona: controllala nelle impostazioni.', 5000);
}

function applyTags(target, r) {
  Object.assign(target, {
    name: r.name, category: r.category, colors: r.colors, pattern: r.pattern,
    seasons: r.seasons, formality: r.formality, styles: r.styles, aiModel: r.model,
  });
}

// Modo AI: contorno e scheda in una sola richiesta.
async function fullAIStep(item) {
  const next = { ...item, updatedAt: Date.now() };
  delete next.pending;
  try {
    const r = await analyze(await forAI(item.photo, 1024), { segment: true });
    applyTags(next, r);
    // Da rivedere se non è un capo o se l'AI non è abbastanza sicura (vedi impostazioni).
    next.needsReview = !r.isClothing || r.confidence < aiSettings.reviewThreshold();
    let cutout = null;
    try { cutout = await cutoutFromPolygon(item.photo, r.box, r.mask); } catch (err) { console.warn(err); }
    if (!cutout) problems.bg++;
    next.cutout = cutout;
    next.useCutout = !!cutout;
  } catch (err) {
    noteAIError(err);
  }
  await saveIfExists(next);
}

async function backgroundStep(item, n) {
  const head = total > 1 ? `Capo ${n} di ${total} · ` : '';
  setQueueText(head + 'tolgo lo sfondo…');
  let cutout = null;
  try {
    const raw = await removeBg(item.photo, (key, p) => {
      if (/fetch/.test(key) && p < 1) setQueueText(`${head}scarico il modello di scontorno (solo la prima volta): ${Math.round(p * 100)}%`);
      else setQueueText(head + 'tolgo lo sfondo…');
    });
    cutout = await cropToContent(raw);
    if (!cutout) problems.bg++;
  } catch (err) {
    console.warn('Scontorno fallito', err);
    problems.bg++;
  }
  const next = { ...item, cutout, useCutout: !!cutout, updatedAt: Date.now(), pending: { ...item.pending, bg: false } };
  await saveIfExists(next);
  return next;
}

async function aiStep(item) {
  const next = { ...item, updatedAt: Date.now() };
  delete next.pending;
  if (!aiSettings.getKey()) {
    problems.nokey = true;
  } else {
    try {
      const r = await analyze(await forAI(next.cutout || next.photo));
      applyTags(next, r);
      next.needsReview = !r.isClothing || r.confidence < aiSettings.reviewThreshold();
    } catch (err) {
      noteAIError(err);
    }
  }
  await saveIfExists(next);
}

// All'avvio riprende i capi rimasti in lavorazione.
function resumePending() {
  const left = state.items.filter(i => i.pending).sort((a, b) => a.createdAt - b.createdAt);
  if (!left.length || running) return;
  for (const it of left) { queue.push(it.id); total++; }
  toast(`Riprendo ${left.length} cap${left.length === 1 ? 'o' : 'i'} rimast${left.length === 1 ? 'o' : 'i'} in lavorazione.`);
  runQueue();
}

$('btn-add').addEventListener('click', () => (view === 'inspo' ? pickInspo() : openSheet($('add-sheet'))));
$('add-camera').addEventListener('click', () => $('file-camera').click());
$('add-gallery').addEventListener('click', () => $('file-gallery').click());
for (const id of ['file-camera', 'file-gallery']) {
  $(id).addEventListener('change', e => {
    const files = [...e.target.files];
    e.target.value = '';
    if (!files.length) return;
    const bg = $('opt-bg').checked;
    if (stack[stack.length - 1] === $('add-sheet')) history.back();
    enqueue(files, bg);
  });
}

/* ---------- Scheda capo ---------- */

let editing = null;   // copia del capo in modifica
let dirty = false;

function optionGroup(container, list, isSelected, onToggle, withDot) {
  container.replaceChildren(...list.map(([k, name, hex]) =>
    chip(name, isSelected(k), () => { onToggle(k); dirty = true; fillForm(); }, withDot ? hex : null)));
}

function toggleIn(arr, k) {
  const i = arr.indexOf(k);
  if (i >= 0) arr.splice(i, 1); else arr.push(k);
}

function fillForm() {
  const it = editing;
  optionGroup($('f-cat'), CATEGORIES, k => it.category === k, k => { it.category = k; });
  optionGroup($('f-colors'), COLORS, k => it.colors.includes(k), k => toggleIn(it.colors, k), true);
  optionGroup($('f-pattern'), PATTERNS, k => it.pattern === k, k => { it.pattern = k; });
  optionGroup($('f-seasons'), SEASONS, k => it.seasons.includes(k), k => toggleIn(it.seasons, k));
  optionGroup($('f-styles'), STYLES, k => it.styles.includes(k), k => toggleIn(it.styles, k));
  $('f-formal').value = it.formality;
  $('f-formal-label').textContent = FORMALITY[it.formality] || '';
  $('d-img').src = urlFor(it);
  $('d-toggle-img').hidden = !it.cutout;
  $('d-toggle-img').textContent = it.useCutout ? 'Usa la foto originale' : 'Usa la foto scontornata';
  $('d-title').textContent = it.name || label(CATEGORIES, it.category);
  const st = worn.itemStats().get(it.id);
  $('d-worn').textContent = st
    ? `Indossato ${st.count} ${st.count === 1 ? 'volta' : 'volte'} · ultima ${worn.ago(st.last)} (${new Date(st.last).toLocaleDateString('it-IT')})`
    : 'Mai indossato in un look del diario';
}

async function openDetail(id) {
  const it = await db.get(id);
  if (!it) return;
  editing = { ...it, colors: [...(it.colors || [])], seasons: [...(it.seasons || [])], styles: [...(it.styles || [])] };
  dirty = false;
  $('f-name').value = it.name || '';
  $('f-notes').value = it.notes || '';
  fillForm();
  $('detail').querySelector('.sheet').scrollTop = 0;
  openSheet($('detail'));
}

guards.set($('detail'), async () => {
  if (!dirty) return true;
  return ask('Uscire senza salvare?', 'Le modifiche a questo capo andranno perse.', 'Esci');
});

$('f-name').addEventListener('input', e => { editing.name = e.target.value; dirty = true; $('d-title').textContent = e.target.value || label(CATEGORIES, editing.category); });
$('f-notes').addEventListener('input', e => { editing.notes = e.target.value; dirty = true; });
$('f-formal').addEventListener('input', e => { editing.formality = +e.target.value; dirty = true; $('f-formal-label').textContent = FORMALITY[editing.formality]; });
$('d-form').addEventListener('submit', e => e.preventDefault());

$('d-toggle-img').addEventListener('click', () => {
  editing.useCutout = !editing.useCutout;
  editing.updatedAt = Date.now();
  dirty = true;
  fillForm();
});

$('d-save').addEventListener('click', async () => {
  editing.name = $('f-name').value.trim();
  editing.notes = $('f-notes').value.trim();
  editing.needsReview = false;
  editing.updatedAt = Date.now();
  await db.put(editing);
  dirty = false;
  await reload();
  history.back();
  toast('Salvato');
});

$('d-ai').addEventListener('click', async () => {
  const btn = $('d-ai');
  if (!aiSettings.getKey()) { toast('Prima aggiungi la chiave Gemini nelle impostazioni.'); return; }
  btn.disabled = true;
  btn.textContent = 'Analizzo…';
  try {
    // Se manca lo scontorno e si usa il modo AI, chiede anche il contorno.
    const segment = !editing.cutout && bgMode() === 'ai';
    const r = await analyze(await forAI(segment ? editing.photo : imageOf(editing), segment ? 1024 : 768), { segment });
    const keepName = editing.name;
    applyTags(editing, r);
    editing.name = r.name || keepName;
    if (segment) {
      const cutout = await cutoutFromPolygon(editing.photo, r.box, r.mask).catch(() => null);
      if (cutout) { editing.cutout = cutout; editing.useCutout = true; editing.updatedAt = Date.now(); }
    }
    $('f-name').value = editing.name;
    dirty = true;
    fillForm();
    toast(r.isClothing ? 'Scheda aggiornata: controlla e salva' : "L'AI non è sicura che sia un capo: controlla");
  } catch (err) {
    toast((err && err.message) || 'Analisi non riuscita.', 5000);
  } finally {
    btn.disabled = false;
    btn.textContent = "Rianalizza con l'AI";
  }
});

// Ritocco a mano (o "rifai") dello scontorno di questo capo.
$('d-retouch').addEventListener('click', () => {
  openEditor(editing, async cutout => {
    const now = Date.now();
    editing.cutout = cutout;
    editing.useCutout = true;
    editing.updatedAt = now;
    const cur = await db.get(editing.id);
    if (cur) await db.put({ ...cur, cutout, useCutout: true, updatedAt: now });
    fillForm();
    await reload();
  }).catch(err => { console.error(err); toast('Non riesco ad aprire la foto.'); });
});
initEditor();

$('d-delete').addEventListener('click', async () => {
  if (!(await ask('Eliminare questo capo?', 'Non si può annullare.', 'Elimina'))) return;
  await db.del(editing.id);
  dropUrl(editing.id);
  dirty = false;
  await reload();
  history.back();
  toast('Capo eliminato');
});

/* ---------- Impostazioni ---------- */

async function refreshStorage() {
  const info = await storageInfo();
  const mb = b => (b / 1048576).toFixed(b > 104857600 ? 0 : 1);
  $('s-storage').textContent = info ? `Spazio usato: ${mb(info.usage)} MB` : '';
}

function setStatus(id, text, cls = '') {
  const s = $(id);
  s.textContent = text;
  s.className = 'status ' + cls;
}

$('btn-settings').addEventListener('click', () => {
  $('s-key').value = aiSettings.getKey();
  $('s-key').type = 'password';
  $('s-key-show').textContent = 'Mostra';
  setStatus('s-key-status', aiSettings.getKey() ? 'Chiave salvata.' : 'Nessuna chiave salvata.');
  showBgMode();
  showLevel();
  setStatus('s-reanalyze-status', '');
  refreshStorage();
  openSheet($('settings'));
});

$('s-key-show').addEventListener('click', () => {
  const i = $('s-key');
  i.type = i.type === 'password' ? 'text' : 'password';
  $('s-key-show').textContent = i.type === 'password' ? 'Mostra' : 'Nascondi';
});

$('s-key-save').addEventListener('click', async () => {
  const key = $('s-key').value.trim();
  aiSettings.setKey(key);
  renderGrid();
  if (!key) { setStatus('s-key-status', 'Chiave rimossa.'); return; }
  setStatus('s-key-status', 'Verifico la chiave…');
  try {
    const model = await testKey(key);
    setStatus('s-key-status', `Funziona! Userò il modello ${model}.`, 'ok');
  } catch (err) {
    setStatus('s-key-status', (err && err.message) || 'Verifica non riuscita.', 'err');
  }
});

function showLevel() {
  const cur = aiSettings.getLevel();
  $('s-level').replaceChildren(...AI_LEVELS.map(([k, name, desc]) => {
    const input = el('input', { type: 'radio', name: 'ailevel', value: k });
    input.checked = k === cur;
    input.addEventListener('change', () => aiSettings.setLevel(k));
    return el('label', { class: 'radio' }, [input, el('span', {}, [el('b', { text: name }), document.createTextNode(': ' + desc)])]);
  }));
  const n = toReanalyze().length;
  $('s-reanalyze').textContent = n ? `Rianalizza i capi da rivedere (${n})` : 'Rianalizza i capi da rivedere';
  $('s-reanalyze').disabled = !n;
}

// Capi "da rivedere" o rimasti in "Altro": l'AI ci riprova.
function toReanalyze() {
  return state.items.filter(i => !i.pending && (i.needsReview || i.category === 'altro'));
}

$('s-reanalyze').addEventListener('click', async () => {
  if (!aiSettings.getKey()) { setStatus('s-reanalyze-status', 'Prima aggiungi la chiave Gemini qui sopra.', 'err'); return; }
  const list = toReanalyze();
  if (!list.length) return;
  for (const it of list) {
    await db.put({ ...it, pending: { bg: !it.cutout, ai: true }, updatedAt: Date.now() });
    queue.push(it.id);
    total++;
  }
  setStatus('s-reanalyze-status', `${list.length} cap${list.length === 1 ? 'o' : 'i'} in coda: li vedi aggiornarsi nell'armadio.`, 'ok');
  await reload();
  if (!running) runQueue();
  showLevel();
});

function showBgMode() {
  const m = bgMode();
  for (const r of document.querySelectorAll('input[name="bgmode"]')) r.checked = r.value === m;
  $('s-phone-extra').hidden = m !== 'phone';
}
for (const r of document.querySelectorAll('input[name="bgmode"]')) {
  r.addEventListener('change', () => {
    try { localStorage.setItem(BG_MODE_STORE, r.value); } catch { /* ignora */ }
    showBgMode();
  });
}

$('s-preload').addEventListener('click', async () => {
  const btn = $('s-preload');
  btn.disabled = true;
  setStatus('s-preload-status', 'Scarico…');
  try {
    await preloadModel((key, p) => setStatus('s-preload-status', `Scarico… ${Math.round(p * 100)}%`));
    setStatus('s-preload-status', 'Modello pronto: ora lo scontorno funziona anche offline.', 'ok');
  } catch (err) {
    setStatus('s-preload-status', 'Download non riuscito. Riprova con una connessione migliore.', 'err');
  } finally {
    btn.disabled = false;
  }
});

$('s-export').addEventListener('click', async () => {
  if (!state.items.length) { setStatus('s-backup-status', "L'armadio è vuoto: niente da salvare."); return; }
  setStatus('s-backup-status', 'Preparo il backup…');
  try {
    const how = await exportBackup(state.items);
    setStatus('s-backup-status', how === 'shared' ? 'Backup pronto: salvalo in File o Drive.' : 'Backup scaricato.', 'ok');
  } catch (err) {
    if (err && err.name === 'AbortError') setStatus('s-backup-status', 'Backup annullato.');
    else setStatus('s-backup-status', 'Backup non riuscito: ' + ((err && err.message) || 'errore'), 'err');
  }
});

$('s-import').addEventListener('click', () => $('file-backup').click());
$('file-backup').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  if (!(await ask('Ripristinare il backup?', 'I capi del backup verranno aggiunti; quelli già presenti verranno sovrascritti.', 'Ripristina', false))) return;
  setStatus('s-backup-status', 'Ripristino…');
  try {
    const n = await importBackup(file, db);
    await reload();
    refreshStorage();
    setStatus('s-backup-status', `Ripristinati ${n} capi.`, 'ok');
  } catch (err) {
    setStatus('s-backup-status', 'File non valido: ' + ((err && err.message) || 'errore'), 'err');
  }
});

$('s-wipe').addEventListener('click', async () => {
  if (!(await ask("Cancellare tutto l'armadio?", 'Tutti i capi spariranno da questo telefono. Se non hai un backup, non si possono recuperare.', 'Cancella tutto'))) return;
  await db.clear();
  for (const id of [...state.urls.keys()]) dropUrl(id);
  await reload();
  refreshStorage();
  toast('Armadio svuotato');
});

$('s-version').textContent = VERSION;

/* ---------- Installazione ---------- */

const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let installEvent = null;

function showBanner(text, actionLabel, action) {
  try { if (localStorage.getItem('guardaroba.bannerClosed') === '1') return; } catch { /* ignora */ }
  const b = $('install-banner');
  b.replaceChildren(...[
    el('p', { text }),
    actionLabel ? el('button', { text: actionLabel, onclick: action, type: 'button' }) : null,
    el('button', { class: 'x', 'aria-label': 'Chiudi', text: '✕', type: 'button', onclick: () => {
      b.hidden = true;
      try { localStorage.setItem('guardaroba.bannerClosed', '1'); } catch { /* ignora */ }
    } }),
  ].filter(Boolean));
  b.hidden = false;
}

window.addEventListener('beforeinstallprompt', e => {
  e.preventDefault();
  installEvent = e;
  showBanner('Installa Musa sulla schermata Home.', 'Installa', async () => {
    installEvent.prompt();
    await installEvent.userChoice;
    installEvent = null;
    $('install-banner').hidden = true;
  });
});

if (!isStandalone() && isIOS) {
  showBanner('Su iPhone: tocca Condividi, poi "Aggiungi alla schermata Home". Così i capi restano salvati.');
}

/* ---------- Avvio ---------- */

function emptyState() {
  const sec = $('empty');
  if (!sec.querySelector('.pill')) {
    sec.append(el('p', {}, [el('button', {
      id: 'empty-cta', class: 'pill', type: 'button', text: aiSettings.getKey() ? 'Aggiungi il primo capo' : "Prima imposta l'AI (gratis)",
      onclick: () => (aiSettings.getKey() ? $('btn-add').click() : $('btn-settings').click()),
      style: 'margin-top:18px',
    })]));
  }
}

// Il service worker aggiunge gli header che permettono allo scontorno di usare
// tutti i core del telefono. Valgono dopo un ricaricamento: lo facciamo una
// volta sola, e mai mentre si stanno elaborando dei capi.
let willReload = false;
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(err => console.warn('SW non registrato', err));
  const tryIsolate = () => {
    let tried = false;
    try { tried = sessionStorage.getItem('guardaroba.coiReload') === '1'; } catch { tried = true; }
    if (self.crossOriginIsolated || tried || running) return;
    try { sessionStorage.setItem('guardaroba.coiReload', '1'); } catch { /* ignora */ }
    willReload = true;
    location.reload();
  };
  if (!navigator.serviceWorker.controller) {
    navigator.serviceWorker.addEventListener('controllerchange', tryIsolate, { once: true });
  } else if (!self.crossOriginIsolated) {
    // Service worker vecchio, senza gli header nuovi: si aggiorna e poi ricarica.
    navigator.serviceWorker.addEventListener('controllerchange', tryIsolate, { once: true });
  }
}

initOutfits({ getItems: () => state.items.filter(i => !i.pending), urlFor, openDetail, onWorn: () => renderGrid() });
worn.load().then(() => renderGrid()).catch(() => {});
initInspo().catch(err => console.error(err));
initShop({ getItems: () => state.items.filter(i => !i.pending), urlFor, openDetail }).catch(err => console.error(err));

// Da "Condividi" (Android) arrivano le foto; se arriva solo un link lo spieghiamo.
const params = new URLSearchParams(location.search);
if (params.get('shared') === 'link') {
  setTimeout(() => toast('Da Pinterest o Instagram arriva solo il link: fai uno screenshot del look e condividi quello.', 7000), 600);
}
if (params.get('shared')) {
  try { history.replaceState(null, '', location.pathname + location.hash); } catch { /* ignora */ }
}
const startView = location.hash.replace('#', '');
setView(TITLES[startView] ? startView : 'closet');

emptyState();
reload().then(() => { if (!willReload) resumePending(); }).catch(err => {
  console.error(err);
  toast("Non riesco ad aprire l'archivio del telefono. Se sei in navigazione privata, aprila in una scheda normale.", 8000);
});
