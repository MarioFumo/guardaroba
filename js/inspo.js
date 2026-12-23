// Schermata Ispirazione: foto di look che piacciono (screenshot da Pinterest,
// Instagram...) e profilo di stile che l'AI ne ricava.
import { $, el, toast, openSheet, ask, swatch } from './ui.js';
import { inspoDb, meta, newId } from './db.js';
import { analyzeInspiration, buildStyleProfile, recreateLook, settings as aiSettings } from './ai.js';
import { shrinkPhoto, forAI } from './image.js';
import { STYLES, COLORS, label } from './taxonomy.js';
import { initSources, syncAll } from './sources.js';
import { shopBrands, appCtx } from './shop.js';
import { emo, spark } from './theme.js';

let list = [];
const urls = new Map();
let busy = false;
let current = null;
let notesTimer = null;
let follow = {};          // stile -> false se non lo segui più (di base li segui tutti)
let styleFilter = null;

const colorHex = k => (COLORS.find(c => c[0] === k) || [k, k, '#999'])[2];

function urlFor(it) {
  const key = it.id + ':' + (it.updatedAt || it.createdAt);
  const c = urls.get(it.id);
  if (c && c.key === key) return c.url;
  if (c) URL.revokeObjectURL(c.url);
  const url = URL.createObjectURL(it.photo);
  urls.set(it.id, { key, url });
  return url;
}

export async function initInspo() {
  $('id-recreate').addEventListener('click', recreateCurrent);
  try { $('p-notes').value = (await meta.get('styleNotes')) || ''; } catch { /* ignora */ }
  try { follow = (await meta.get('followStyles')) || {}; } catch { /* ignora */ }
  $('p-notes').addEventListener('input', () => {
    clearTimeout(notesTimer);
    notesTimer = setTimeout(() => meta.set('styleNotes', $('p-notes').value.trim()).catch(() => {}), 500);
  });
  $('p-update').addEventListener('click', () => updateProfile(false));
  $('file-inspo').addEventListener('change', e => {
    const files = [...e.target.files];
    e.target.value = '';
    if (files.length) addFiles(files);
  });
  $('id-delete').addEventListener('click', deleteCurrent);
  $('st-filter').addEventListener('click', () => { styleFilter = null; renderStyles(); renderGrid(); });
  $('id-retry').addEventListener('click', retryCurrent);
  if (/android/i.test(navigator.userAgent)) {
    $('i-hint').textContent += ' Con l\'app installata puoi anche usare Condividi → Musa dalla Galleria.';
  }
  await reload();
  processPending();
  await initSources(addBlobs);
}

export function pickInspo() { $('file-inspo').click(); }

export async function showInspo() {
  await reload();
  renderProfile();
  processPending();
  syncAll(true);
}

// Immagini arrivate dalle bacheche collegate.
export async function addBlobs(entries) {
  const base = Date.now();
  for (let i = 0; i < entries.length; i++) {
    try {
      const photo = await shrinkPhoto(entries[i].blob, 1280);
      await inspoDb.put({ id: newId(), createdAt: base + i, photo, pending: true, source: entries[i].source });
    } catch (err) {
      console.warn(err);
    }
  }
  await reload();
  processPending();
}

async function reload() {
  try { list = (await inspoDb.all()).sort((a, b) => b.createdAt - a.createdAt); } catch { list = []; }
  // Ispirazioni analizzate prima che esistessero gli "stili": l'AI le riguarda una volta.
  for (const it of list) {
    if (!it.pending && !it.failed && it.description && it.aesthetic === undefined && !it.aestheticTried) {
      it.pending = true;
      it.aestheticTried = true;
      inspoDb.put(it).catch(() => {});
    }
  }
  renderStyles();
  renderGrid();
}

/* ---------- Stili salvati (estetiche) ---------- */

function styleGroups() {
  const m = new Map();
  for (const it of list) {
    if (!it.aesthetic) continue;
    if (!m.has(it.aesthetic)) m.set(it.aesthetic, []);
    m.get(it.aesthetic).push(it);
  }
  return [...m.entries()].sort((a, b) => b[1].length - a[1].length);
}

// Gli stili che segui: servono allo Shop e agli outfit.
export async function followedStyles() {
  if (!list.length) await reload();
  return styleGroups().map(([name]) => name).filter(n => follow[n] !== false);
}

function renderStyles() {
  const groups = styleGroups();
  $('st-box').hidden = !groups.length;
  if (styleFilter && !groups.some(([n]) => n === styleFilter)) styleFilter = null;
  $('st-row').replaceChildren(...groups.map(([name, items]) => {
    const on = follow[name] !== false;
    return el('div', { class: 'style-card' + (styleFilter === name ? ' active' : '') }, [
      el('button', { class: 'style-cover', type: 'button', 'aria-label': 'Mostra ' + name, onclick: () => { styleFilter = styleFilter === name ? null : name; renderStyles(); renderGrid(); } }, [
        el('img', { src: urlFor(items[0]), alt: '', loading: 'lazy' }),
        items[1] ? el('img', { src: urlFor(items[1]), alt: '', loading: 'lazy' }) : null,
      ]),
      el('div', { class: 'style-info' }, [
        el('b', { text: name }),
        el('span', { class: 'hint', text: `${items.length} ${items.length === 1 ? 'idea' : 'idee'}` }),
      ]),
      el('button', {
        class: 'style-follow', type: 'button', 'aria-pressed': on ? 'true' : 'false',
        text: on ? '♥ Seguito' : '♡ Segui',
        onclick: async () => {
          follow[name] = !on;
          await meta.set('followStyles', follow).catch(() => {});
          renderStyles();
          toast(on ? `Non segui più "${name}"` : `Segui "${name}": lo Shop ti mostrerà novità così ${emo('heart')}`);
        },
      }),
    ]);
  }));
  $('st-filter').hidden = !styleFilter;
  $('st-filter').textContent = styleFilter ? `Stai vedendo solo "${styleFilter}" · tocca per vedere tutto` : '';
}

async function addFiles(files) {
  const base = Date.now();
  for (let i = 0; i < files.length; i++) {
    try {
      const photo = await shrinkPhoto(files[i], 1280);
      await inspoDb.put({ id: newId(), createdAt: base + i, photo, pending: true });
    } catch (err) {
      toast('Una foto non si può leggere.');
    }
  }
  await reload();
  processPending();
}

// Analizza le ispirazioni nuove, una alla volta; poi aggiorna il profilo.
async function processPending() {
  if (busy) return;
  const todo = list.filter(i => i.pending).sort((a, b) => a.createdAt - b.createdAt);
  if (!todo.length) return;
  if (!aiSettings.getKey()) {
    $('p-status').textContent = 'Aggiungi la chiave Gemini nelle impostazioni per analizzare le ispirazioni.';
    return;
  }
  busy = true;
  let analyzed = 0;
  for (const it of todo) {
    try {
      // Le foto arrivate da "Condividi" sono a piena risoluzione: le riduce.
      const photo = it.raw ? await shrinkPhoto(it.photo, 1280) : it.photo;
      const r = await analyzeInspiration(await forAI(photo, 1024));
      const next = { ...it, ...r, photo, updatedAt: Date.now() };
      delete next.pending;
      delete next.raw;
      if (await inspoDb.get(it.id)) await inspoDb.put(next);
      analyzed++;
    } catch (err) {
      console.warn(err);
      if (err && ['quota', 'key', 'network', 'nokey'].includes(err.kind)) {
        $('p-status').textContent = err.message + ' Le foto restano in attesa e verranno analizzate più tardi.';
        break;
      }
      const next = { ...it, failed: true, updatedAt: Date.now() };
      delete next.pending;
      if (await inspoDb.get(it.id)) await inspoDb.put(next);
    }
    await reload();
  }
  busy = false;
  if (analyzed) updateProfile(true);
}

async function updateProfile(auto) {
  const done = list.filter(i => !i.pending && !i.failed && i.description);
  const notes = $('p-notes').value.trim();
  if (!done.length && !notes) {
    if (!auto) $('p-status').textContent = 'Aggiungi almeno una foto di ispirazione o scrivi qualche nota sul tuo stile.';
    return;
  }
  if (!aiSettings.getKey()) {
    if (!auto) $('p-status').textContent = 'Prima aggiungi la chiave Gemini nelle impostazioni.';
    return;
  }
  const btn = $('p-update');
  btn.disabled = true;
  $('p-status').textContent = "L'AI sta studiando il tuo stile…";
  try {
    const p = await buildStyleProfile(done.slice(0, 40), notes);
    await meta.set('styleProfile', { ...p, basedOn: done.length, updatedAt: Date.now() });
    if (notes) await meta.set('styleNotes', notes);
    $('p-status').textContent = auto ? 'Profilo aggiornato con le nuove ispirazioni.' : 'Profilo aggiornato.';
    renderProfile();
  } catch (err) {
    $('p-status').textContent = (err && err.message) || 'Non sono riuscito ad aggiornare il profilo.';
  } finally {
    btn.disabled = false;
  }
}

async function renderProfile() {
  let p = null;
  try { p = await meta.get('styleProfile'); } catch { /* ignora */ }
  if (!p) return;
  $('p-summary').textContent = p.summary;
  $('p-tags').replaceChildren(
    ...p.styles.map(k => el('span', { class: 'chip', text: label(STYLES, k) })),
    ...p.colors.map(k => el('span', { class: 'chip' }, [swatch(colorHex(k)), document.createTextNode(label(COLORS, k))])),
  );
  $('p-tips').replaceChildren(...p.tips.map(t => el('li', { text: t })));
}

function renderGrid() {
  const shown = styleFilter ? list.filter(it => it.aesthetic === styleFilter) : list;
  $('i-grid').replaceChildren(...shown.map(it => el('button', {
    class: 'card photo' + (it.pending ? ' working' : ''), type: 'button',
    onclick: () => (it.pending ? toast("Questa foto è ancora in analisi.") : openInspo(it)),
  }, [
    el('img', { src: urlFor(it), alt: it.description || 'Ispirazione', loading: 'lazy' }),
    el('span', { class: 'caption', text: it.pending ? 'In analisi…' : it.failed ? 'Analisi non riuscita' : it.aesthetic || (it.styles || []).map(k => label(STYLES, k)).join(' · ') }),
  ])));
}

function openInspo(it) {
  it = list.find(x => x.id === it.id) || it;
  current = it;
  $('id-img').src = urlFor(it);
  $('id-desc').textContent = it.failed ? "L'AI non è riuscita ad analizzare questa foto." : it.description || '';
  $('id-tags').replaceChildren(
    ...(it.aesthetic ? [el('span', { class: 'chip aesthetic', text: '✦ ' + it.aesthetic })] : []),
    ...(it.styles || []).map(k => el('span', { class: 'chip', text: label(STYLES, k) })),
    ...(it.colors || []).map(k => el('span', { class: 'chip' }, [swatch(colorHex(k)), document.createTextNode(label(COLORS, k))])),
  );
  $('id-pieces').textContent = (it.pieces || []).length ? 'Capi chiave: ' + it.pieces.join(', ') : '';
  const src = it.source;
  $('id-source').hidden = !src;
  if (src) {
    const isIg = src.type === 'instagram';
    $('id-source-text').textContent = isIg ? `Da Instagram · @${src.ref}` : `Da Pinterest · ${src.title || src.ref}`;
    $('id-source-link').textContent = isIg ? 'apri il post' : 'apri il pin';
    $('id-source-link').href = src.link || '#';
    $('id-source-link').hidden = !src.link;
  }
  renderRecreate(it);
  openSheet($('inspo-detail'));
}

/* ---------- Ricrea il look: cosa hai già e cosa ti manca ---------- */

async function recreateCurrent() {
  const it = current;
  if (!it) return;
  if (!aiSettings.getKey()) { toast('Serve la chiave Gemini (Impostazioni).'); return; }
  const items = appCtx().getItems();
  const btn = $('id-recreate');
  btn.disabled = true;
  btn.textContent = 'Guardo nel tuo armadio…';
  try {
    const r = await recreateLook({
      b64: await forAI(it.photo, 640), description: it.description, pieces: it.pieces,
      wardrobe: items.map(i => ({ id: i.id, name: i.name, category: i.category, colors: i.colors })),
    });
    const fresh = (await inspoDb.get(it.id)) || it;
    const next = { ...fresh, recreate: { ...r, at: Date.now(), n: items.length } };
    await inspoDb.put(next);
    const i = list.findIndex(x => x.id === it.id);
    if (i >= 0) list[i] = next;
    renderGrid();
    if (current && current.id === it.id) { current = next; renderRecreate(next); }
  } catch (err) {
    toast((err && err.message) || 'Non ci sono riuscita, riprova.', 5000);
  } finally {
    btn.disabled = false;
    if (current) renderRecreate(current);
  }
}

async function renderRecreate(it) {
  const box = $('id-rec');
  const r = it.recreate;
  const btn = $('id-recreate');
  btn.hidden = !!r;
  btn.replaceChildren(spark(), ' Ricrea questo look');
  if (!r) { box.hidden = true; box.replaceChildren(); return; }
  const items = appCtx().getItems();
  const byId = new Map(items.map(i => [i.id, i]));
  const shops = await shopBrands().catch(() => []);
  const pieces = r.pieces.map(p => ({ ...p, have: p.have.filter(id => byId.has(id)) }));
  const got = pieces.filter(p => p.have.length).length;
  const miss = pieces.length - got;
  const sum = !pieces.length ? "Non sono riuscita a capire i capi di questo look."
    : !miss ? `Hai già tutto per questo look! 🎉`
    : got ? `Hai già ${got} ${got === 1 ? 'capo' : 'capi'} su ${pieces.length}: ti ${miss === 1 ? 'manca' : 'mancano'} ${miss} 🛍️`
    : `Per questo look ti ${miss === 1 ? 'manca' : 'mancano'} ${miss} ${miss === 1 ? 'capo' : 'capi'} 🛍️`;
  box.replaceChildren(
    el('p', { class: 'rec-sum', text: sum }),
    ...pieces.map(p => el('div', { class: 'rec-piece' }, [
      el('div', { class: 'rec-head' }, [
        el('b', { text: p.piece }),
        el('span', { class: 'rec-tag' + (p.have.length ? '' : ' miss'), text: p.have.length ? "Ce l'hai ✓" : 'Ti manca' }),
      ]),
      p.have.length
        ? el('div', { class: 'rec-have' }, p.have.map(id => byId.get(id)).map(x => el('button', {
          class: 'pair-piece', type: 'button', 'aria-label': x.name || 'Capo',
          onclick: () => appCtx().openDetail && appCtx().openDetail(x.id),
        }, [el('img', { src: appCtx().urlFor ? appCtx().urlFor(x) : '', alt: '' })])))
        : el('div', { class: 'rec-shops' }, (shops.length ? shops : [{ name: 'Google', search: s => `https://www.google.com/search?tbm=shop&q=${encodeURIComponent(s)}` }])
          .map(b => el('a', { href: b.search(p.buy), target: '_blank', rel: 'noopener', text: b.name }))),
    ])),
    r.tip ? el('p', { class: 'rec-tip', text: r.tip }) : null,
    el('button', {
      class: 'link-btn', type: 'button',
      text: r.n !== items.length ? "↻ Rifai con l'armadio di oggi" : '↻ Rifai',
      onclick: () => { btn.hidden = false; recreateCurrent(); },
    }),
  );
  box.hidden = false;
}

async function deleteCurrent() {
  if (!current) return;
  if (!(await ask('Eliminare questa ispirazione?', 'Non si può annullare.', 'Elimina'))) return;
  await inspoDb.del(current.id);
  const c = urls.get(current.id);
  if (c) { URL.revokeObjectURL(c.url); urls.delete(current.id); }
  current = null;
  history.back();
  await reload();
  toast('Ispirazione eliminata');
}

async function retryCurrent() {
  if (!current) return;
  const next = { ...current, pending: true, updatedAt: Date.now() };
  delete next.failed;
  await inspoDb.put(next);
  current = null;
  history.back();
  await reload();
  processPending();
}
