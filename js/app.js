import { db, newId, askPersist, storageInfo } from './db.js';
import { CATEGORIES, COLORS, PATTERNS, SEASONS, STYLES, FORMALITY, label } from './taxonomy.js';
import { shrinkPhoto, cropToContent, forAI } from './image.js';
import { removeBg, preloadModel } from './bg.js';
import { analyze, testKey, settings as aiSettings } from './ai.js';
import { exportBackup, importBackup } from './backup.js';

const VERSION = '1.0.0';
const $ = id => document.getElementById(id);

const state = {
  items: [],
  pending: [],               // capi in elaborazione (segnaposto nella griglia)
  filter: { cat: null, color: null, season: null, review: false },
  urls: new Map(),           // id -> objectURL dell'immagine mostrata
};

/* ---------- Utilità interfaccia ---------- */

let toastTimer;
function toast(msg, ms = 3200) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

function el(tag, attrs = {}, children = []) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') e.textContent = v;
    else if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c) e.append(c);
  return e;
}

function swatch(hex) {
  const d = el('span', { class: 'dot' });
  d.style.background = hex;
  return d;
}

// Dialog di conferma (alert/confirm non sono affidabili nelle app installate).
function ask(title, text, yesLabel = 'Conferma', danger = true) {
  return new Promise(resolve => {
    const d = $('dialog');
    $('dlg-title').textContent = title;
    $('dlg-text').textContent = text;
    const yes = $('dlg-yes'), no = $('dlg-no');
    yes.textContent = yesLabel;
    yes.className = danger ? 'pill danger' : 'pill';
    const done = v => {
      d.hidden = true;
      yes.onclick = no.onclick = d.onclick = null;
      resolve(v);
    };
    yes.onclick = () => done(true);
    no.onclick = () => done(false);
    d.onclick = e => { if (e.target === d) done(false); };
    d.hidden = false;
  });
}

/* ---------- Fogli e tasto "indietro" ---------- */

const stack = [];
let skipGuard = false;
const guards = new Map(); // foglio -> funzione che può bloccare la chiusura

function openSheet(sheet) {
  sheet.hidden = false;
  stack.push(sheet);
  document.body.classList.add('locked');
  history.pushState({ sheet: stack.length }, '');
}

function hideTop() {
  const s = stack.pop();
  if (s) s.hidden = true;
  if (!stack.length) document.body.classList.remove('locked');
}

async function requestClose() {
  const top = stack[stack.length - 1];
  if (!top) return;
  const guard = guards.get(top);
  if (guard && !(await guard())) return;
  skipGuard = true;
  history.back();
}

window.addEventListener('popstate', async () => {
  if (!$('dialog').hidden) { $('dlg-no').click(); }
  const top = stack[stack.length - 1];
  if (!top) return;
  if (skipGuard) { skipGuard = false; hideTop(); return; }
  const guard = guards.get(top);
  if (guard && !(await guard())) {
    history.pushState({ sheet: stack.length }, '');
    return;
  }
  hideTop();
});

document.addEventListener('click', e => {
  if (e.target.closest('[data-close]')) { e.preventDefault(); requestClose(); return; }
  // Tocco sullo sfondo scuro di un foglio piccolo: chiude.
  if (e.target.classList?.contains('sheet-wrap') && e.target.id !== 'dialog') requestClose();
});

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
  const f = state.filter;
  if (f.review && !item.needsReview) return false;
  if (f.cat && item.category !== f.cat) return false;
  if (f.color && !(item.colors || []).includes(f.color)) return false;
  if (f.season && !(item.seasons || []).includes(f.season)) return false;
  return true;
}

function chip(text, pressed, onclick, dotHex) {
  return el('button', { class: 'chip', 'aria-pressed': pressed ? 'true' : 'false', onclick, type: 'button' },
    [dotHex ? swatch(dotHex) : null, document.createTextNode(text)]);
}

function renderFilters() {
  const f = state.filter;
  const counts = {};
  for (const it of state.items) counts[it.category] = (counts[it.category] || 0) + 1;

  const cats = $('cat-chips');
  cats.replaceChildren(
    chip(`Tutto · ${state.items.length}`, !f.cat, () => { f.cat = null; render(); }),
    ...CATEGORIES.filter(([k]) => counts[k]).map(([k, name]) =>
      chip(`${name} · ${counts[k]}`, f.cat === k, () => { f.cat = f.cat === k ? null : k; render(); })),
  );

  const extra = $('extra-chips');
  const used = new Set(state.items.flatMap(i => i.colors || []));
  const seasonsUsed = new Set(state.items.flatMap(i => i.seasons || []));
  const toReview = state.items.filter(i => i.needsReview).length;
  extra.replaceChildren(
    ...(toReview ? [chip(`Da rivedere · ${toReview}`, f.review, () => { f.review = !f.review; render(); })] : []),
    ...SEASONS.filter(([k]) => seasonsUsed.has(k)).map(([k, name]) =>
      chip(name, f.season === k, () => { f.season = f.season === k ? null : k; render(); })),
    ...COLORS.filter(([k]) => used.has(k)).map(([k, name, hex]) =>
      chip(name, f.color === k, () => { f.color = f.color === k ? null : k; render(); }, hex)),
  );
  extra.hidden = !state.items.length;
  cats.hidden = !state.items.length;
}

function renderGrid() {
  const grid = $('grid');
  const shown = state.items.filter(matches);
  const cards = state.pending.map(() => el('div', { class: 'card pending', 'aria-label': 'In elaborazione' }));
  for (const it of shown) {
    const useCut = it.useCutout && it.cutout;
    cards.push(el('button', {
      class: 'card' + (useCut ? '' : ' photo'),
      type: 'button',
      onclick: () => openDetail(it.id),
    }, [
      el('img', { src: urlFor(it), alt: it.name || label(CATEGORIES, it.category), loading: 'lazy', decoding: 'async' }),
      el('span', { text: it.name || label(CATEGORIES, it.category) }),
      it.needsReview ? el('i', { class: 'badge', title: 'Da rivedere' }) : null,
    ]));
  }
  grid.replaceChildren(...cards);

  const empty = !state.items.length && !state.pending.length;
  $('empty').hidden = !empty;
  $('no-results').hidden = empty || shown.length > 0 || state.pending.length > 0;
  const cta = $('empty-cta');
  if (cta) cta.textContent = aiSettings.getKey() ? 'Aggiungi il primo capo' : "Prima imposta l'AI (gratis)";
  $('count').textContent = state.items.length ? `${state.items.length} cap${state.items.length === 1 ? 'o' : 'i'}` : '';
}

function render() {
  renderFilters();
  renderGrid();
}

async function reload() {
  state.items = (await db.all()).sort((a, b) => b.createdAt - a.createdAt);
  render();
}

/* ---------- Aggiunta capi ---------- */

const queue = [];
let running = false;
let total = 0, done = 0;

function setQueueText(text) {
  $('queue').hidden = false;
  $('queue-text').textContent = text;
  $('queue-fill').style.width = `${Math.round((done / Math.max(1, total)) * 100)}%`;
}

function enqueue(files, removeBackground) {
  const list = [...files].filter(f => f && (f.type.startsWith('image/') || !f.type));
  if (!list.length) return;
  for (const f of list) {
    const job = { file: f, bg: removeBackground, single: list.length === 1 };
    queue.push(job);
    state.pending.push(job);
  }
  total += list.length;
  renderGrid();
  if (!running) runQueue();
}

async function runQueue() {
  running = true;
  const problems = { bg: 0, ai: 0, nokey: false, quota: false };
  let lastSavedId = null, singleJob = false;
  askPersist();

  while (queue.length) {
    const job = queue.shift();
    const n = done + 1;
    try {
      const saved = await processOne(job, n, problems);
      lastSavedId = saved.id;
      singleJob = job.single;
    } catch (err) {
      console.error(err);
      toast(`Non sono riuscito a salvare una foto${err && err.message ? ': ' + err.message : ''}.`, 5000);
    }
    done++;
    state.pending.splice(state.pending.indexOf(job), 1);
    await reload();
  }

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

  if (singleJob && lastSavedId && !stack.length) openDetail(lastSavedId);
}

async function processOne(job, n, problems) {
  const head = total > 1 ? `Capo ${n} di ${total} · ` : '';
  setQueueText(head + 'preparo la foto…');
  const photo = await shrinkPhoto(job.file);

  let cutout = null;
  if (job.bg) {
    setQueueText(head + 'tolgo lo sfondo…');
    try {
      const raw = await removeBg(photo, (key, p) => {
        if (/fetch/.test(key) && p < 1) setQueueText(`${head}scarico il modello di scontorno (solo la prima volta): ${Math.round(p * 100)}%`);
        else setQueueText(head + 'tolgo lo sfondo…');
      });
      cutout = await cropToContent(raw);
      if (!cutout) problems.bg++;
    } catch (err) {
      console.warn('Scontorno fallito', err);
      problems.bg++;
    }
  }

  const now = Date.now();
  const item = {
    id: newId(), createdAt: now, updatedAt: now,
    name: '', category: 'altro', colors: [], pattern: 'tinta_unita', seasons: [], formality: 2, styles: [], notes: '',
    photo, cutout, useCutout: !!cutout, needsReview: true, aiModel: null,
  };

  if (!aiSettings.getKey()) {
    problems.nokey = true;
  } else {
    setQueueText(head + "l'AI sta guardando il capo…");
    try {
      const r = await analyze(await forAI(cutout || photo));
      Object.assign(item, {
        name: r.name, category: r.category, colors: r.colors, pattern: r.pattern,
        seasons: r.seasons, formality: r.formality, styles: r.styles, aiModel: r.model,
        // Se l'AI dice che non è un capo, lo lasciamo da rivedere.
        needsReview: !r.isClothing,
      });
    } catch (err) {
      console.warn('AI fallita', err);
      if (err.kind === 'nokey') problems.nokey = true;
      else if (err.kind === 'quota') problems.quota = true;
      else problems.ai++;
      if (err.kind === 'key') toast('La chiave Gemini non funziona: controllala nelle impostazioni.', 5000);
    }
  }

  await db.put(item);
  return item;
}

$('btn-add').addEventListener('click', () => openSheet($('add-sheet')));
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
    const r = await analyze(await forAI(imageOf(editing)));
    Object.assign(editing, {
      name: r.name || editing.name, category: r.category, colors: r.colors, pattern: r.pattern,
      seasons: r.seasons, formality: r.formality, styles: r.styles, aiModel: r.model,
    });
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
  showBanner('Installa Guardaroba sulla schermata Home.', 'Installa', async () => {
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

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(err => console.warn('SW non registrato', err));
}

emptyState();
reload().catch(err => {
  console.error(err);
  toast("Non riesco ad aprire l'archivio del telefono. Se sei in navigazione privata, aprila in una scheda normale.", 8000);
});
