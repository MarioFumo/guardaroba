// Fonti collegate: bacheche Pinterest lette tramite il "ponte" (Cloudflare Worker).
// Le immagini nuove diventano ispirazioni e passano dall'analisi dell'AI.
import { $, el, toast, ask } from './ui.js';
import { meta, newId } from './db.js';

const BRIDGE_STORE = 'guardaroba.bridge';
const DEFAULT_BRIDGE = 'https://guardaroba-ponte.mariodicevi93.workers.dev';
const MAX_PER_SYNC = 12;          // nuove immagini per bacheca a ogni aggiornamento
const AUTO_EVERY = 6 * 3600e3;    // aggiornamento automatico ogni 6 ore
const MAX_SEEN = 600;

let sources = [];                 // [{ id, type, ref, title, seen: [], lastSync, imported }]
let addBlobs = null;              // funzione di inspo.js che salva le immagini
let syncing = false;

export const bridge = {
  // Di base il ponte già creato su Cloudflare: funziona per tutti senza inserirlo.
  get() { try { return localStorage.getItem(BRIDGE_STORE) || DEFAULT_BRIDGE; } catch { return DEFAULT_BRIDGE; } },
  set(u) { try { localStorage.setItem(BRIDGE_STORE, u); } catch { /* ignora */ } },
};

function normalizeBridge(u) {
  let s = String(u || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  return s.replace(/\/+$/, '');
}

// Usata anche dalla schermata Shop.
export async function call(path) {
  const base = bridge.get();
  if (!base) throw new Error('Prima imposta il ponte nelle impostazioni.');
  let r;
  try { r = await fetch(base + path); } catch {
    throw new Error("Il ponte non risponde: controlla l'indirizzo nelle impostazioni o la connessione.");
  }
  if (!r.ok) {
    const j = await r.json().catch(() => ({}));
    throw new Error(j.error || `Il ponte ha risposto ${r.status}`);
  }
  return r;
}

async function save() { await meta.set('sources', sources); }

function setStatus(text, cls = '') {
  $('src-status').textContent = text;
  $('src-status').className = 'status ' + cls;
}

export async function initSources(addFn) {
  addBlobs = addFn;
  try { sources = (await meta.get('sources')) || []; } catch { sources = []; }

  $('src-add').addEventListener('click', addFromInput);
  $('src-link').addEventListener('keydown', e => { if (e.key === 'Enter') addFromInput(); });
  $('src-sync').addEventListener('click', () => syncAll(false));
  $('src-setup').addEventListener('click', () => $('btn-settings').click());

  // Impostazioni: indirizzo del ponte.
  $('btn-settings').addEventListener('click', () => {
    $('s-bridge').value = bridge.get();
    $('s-bridge-status').textContent = bridge.get() ? 'Ponte impostato.' : 'Nessun ponte impostato.';
    $('s-bridge-status').className = 'status';
  });
  $('s-bridge-save').addEventListener('click', async () => {
    const u = normalizeBridge($('s-bridge').value);
    const st = $('s-bridge-status');
    if (!u) { bridge.set(''); st.textContent = 'Ponte rimosso.'; st.className = 'status'; render(); return; }
    st.textContent = 'Verifico il ponte…';
    st.className = 'status';
    try {
      const r = await fetch(u + '/health');
      const j = await r.json();
      if (j.app !== 'guardaroba-ponte') throw new Error();
      bridge.set(u);
      $('s-bridge').value = u;
      st.textContent = 'Funziona! Ora puoi collegare le bacheche Pinterest nella scheda Ispirazione.';
      st.className = 'status ok';
      render();
    } catch {
      st.textContent = "Il ponte non risponde. Controlla l'indirizzo (deve finire con .workers.dev) e che il codice sia stato pubblicato.";
      st.className = 'status err';
    }
  });
  render();
}

function render() {
  const ready = !!bridge.get();
  $('src-setup-box').hidden = ready;
  $('src-controls').hidden = !ready;
  $('src-list').replaceChildren(...sources.map(s => el('div', { class: 'src' }, [
    el('div', { class: 'src-main' }, [
      el('b', { text: s.title || s.ref }),
      el('span', { class: 'hint', text: `${s.ref} · ${s.imported || 0} idee importate${s.lastSync ? ' · aggiornata ' + ago(s.lastSync) : ''}` }),
    ]),
    el('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Scollega ' + (s.title || s.ref), text: '✕', onclick: () => removeSource(s) }),
  ])));
}

function ago(t) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'ora';
  if (m < 60) return `${m} min fa`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} h fa` : `${Math.round(h / 24)} g fa`;
}

async function addFromInput() {
  const link = $('src-link').value.trim();
  if (!link) { setStatus('Incolla il link di una bacheca Pinterest.', 'err'); return; }
  const btn = $('src-add');
  btn.disabled = true;
  setStatus('Collego la bacheca…');
  try {
    const data = await (await call('/pinterest?board=' + encodeURIComponent(link))).json();
    if (sources.some(s => s.type === 'pinterest' && s.ref === data.board)) {
      setStatus('Questa bacheca è già collegata.');
      return;
    }
    if (!data.items.length) {
      setStatus('La bacheca sembra vuota o privata: deve essere pubblica.', 'err');
      return;
    }
    const src = { id: newId(), type: 'pinterest', ref: data.board, title: data.title, seen: [], lastSync: 0, imported: 0 };
    sources.push(src);
    await save();
    $('src-link').value = '';
    render();
    const n = await syncOne(src, data.items);
    setStatus(`Bacheca "${src.title}" collegata: ${n} idee in arrivo.`, 'ok');
  } catch (err) {
    setStatus(err.message, 'err');
  } finally {
    btn.disabled = false;
  }
}

async function removeSource(s) {
  if (!(await ask('Scollegare questa bacheca?', 'Le ispirazioni già importate restano; non ne arriveranno di nuove.', 'Scollega'))) return;
  sources = sources.filter(x => x.id !== s.id);
  await save();
  render();
}

// Importa le immagini nuove di una bacheca.
async function syncOne(src, items) {
  if (!items) items = (await (await call('/pinterest?board=' + encodeURIComponent(src.ref))).json()).items;
  const fresh = items.filter(i => !src.seen.includes(i.id)).slice(0, MAX_PER_SYNC);
  const entries = [];
  for (const it of fresh) {
    try {
      const blob = await (await call('/img?url=' + encodeURIComponent(it.image))).blob();
      entries.push({ blob, source: { type: src.type, ref: src.ref, title: src.title, link: it.link, caption: it.title } });
    } catch (err) {
      console.warn('Immagine non scaricata', err);
    }
    src.seen.push(it.id);
  }
  src.seen = src.seen.slice(-MAX_SEEN);
  src.lastSync = Date.now();
  src.imported = (src.imported || 0) + entries.length;
  await save();
  render();
  if (entries.length) await addBlobs(entries);
  return entries.length;
}

// Aggiorna tutte le bacheche (in automatico al massimo ogni 6 ore).
export async function syncAll(auto) {
  if (syncing || !bridge.get() || !sources.length) return;
  if (auto && sources.every(s => Date.now() - (s.lastSync || 0) < AUTO_EVERY)) return;
  syncing = true;
  $('src-sync').disabled = true;
  setStatus('Cerco idee nuove nelle bacheche…');
  let total = 0;
  const errors = [];
  for (const s of sources) {
    try { total += await syncOne(s); } catch (err) { errors.push(`${s.title}: ${err.message}`); }
  }
  setStatus(errors.length ? errors.join(' · ') : total ? `${total} idee nuove importate.` : 'Nessuna idea nuova per ora.', errors.length ? 'err' : 'ok');
  $('src-sync').disabled = false;
  syncing = false;
}
