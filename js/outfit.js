// Schermata Outfit: l'AI combina i capi dell'armadio per un'occasione.
import { $, el, chip, toast, ask } from './ui.js';
import { OCCASIONS, SEASONS, TONES, CATEGORIES, label, currentSeason } from './taxonomy.js';
import { suggestOutfits, settings as aiSettings } from './ai.js';
import { outfitsDb, meta, newId } from './db.js';
import * as worn from './worn.js';
import { initCompose, showCompose, loadItems, tryOn } from './compose.js';
import { spark } from './theme.js';
import { pushPill, onPillBack } from './pills.js';

// Nel collage: a sinistra i capi principali, a destra giacca, scarpe e accessori.
const SIDE = new Set(['giacca', 'scarpe', 'borsa', 'cappello', 'accessorio', 'costume', 'altro']);
const ORDER = CATEGORIES.map(c => c[0]);
const UPPER = ['top', 'camicia', 'maglione', 'vestito', 'completo'];
const LOWER = ['pantaloni', 'jeans', 'shorts', 'gonna', 'vestito', 'completo'];

let ctx = null;                 // { getItems, urlFor, openDetail }
const COUNTS = [['3', '3'], ['6', '6'], ['9', '9']];
const sel = { occasion: 'casual', season: currentSeason(), tone: 'normale', count: '6' };
let results = [];               // ultimi outfit proposti
let saved = [];                 // outfit salvati
let missing = '';

const sig = worn.sig;
const RECENT_OUTFIT_DAYS = 30;  // un completo indossato da meno di così non va riproposto
const RECENT_ITEM_DAYS = 7;     // un capo indossato da meno di così si evita se possibile
let tab = 'new';

export function initOutfits(c) {
  ctx = c;
  renderChoices();
  $('o-go').addEventListener('click', () => generate(false));
  $('o-more').addEventListener('click', () => generate(true));
  $('o-tab-new').addEventListener('click', () => showTab('new'));
  $('o-tab-saved').addEventListener('click', () => showTab('saved'));
  $('o-tab-diary').addEventListener('click', () => showTab('diary'));
  onPillBack('otab', 'new', t => { if (t !== tab) showTab(t, false); });
  initCompose(c, () => showOutfits()).then(btn => {
    btn.addEventListener('click', () => showTab('compose'));
  }).catch(err => console.error(err));
}

// record = false quando arriva dal tasto indietro (non aggiunge un passo).
function showTab(t, record = true) {
  if (record && t !== tab) pushPill('otab', t);
  tab = t;
  for (const name of ['new', 'compose', 'saved', 'diary']) {
    $('o-tab-' + name).setAttribute('aria-selected', String(t === name));
    $('o-' + name + '-pane').hidden = t !== name;
  }
  if (t === 'compose') showCompose();
  window.scrollTo(0, 0);
}

function goLabel() { return `Crea ${sel.count} look`; }

function renderChoices() {
  const group = (id, list, key) => $(id).replaceChildren(...list.map(([k, name]) =>
    chip(name, sel[key] === k, () => { sel[key] = k; renderChoices(); })));
  group('o-occasion', OCCASIONS, 'occasion');
  group('o-season', SEASONS, 'season');
  group('o-tone', TONES, 'tone');
  group('o-count', COUNTS, 'count');
  if (!$('o-go').disabled) $('o-go').textContent = goLabel();
}

function setStatus(text, cls = '') {
  $('o-status').textContent = text;
  $('o-status').className = 'status ' + cls;
}

// Ridisegna tutto (chiamata quando si apre la schermata o cambia l'armadio).
export async function showOutfits() {
  try { saved = (await outfitsDb.all()).sort((a, b) => b.createdAt - a.createdAt); } catch { saved = []; }
  await worn.load();
  renderResults();
  renderSaved();
  renderDiary();
  if (tab === 'compose') showCompose();
}

// Foto del look generata in "Componi" (anteprima realistica).
const photoUrls = new Map();
function lookPhoto(o) {
  if (!(o.photo instanceof Blob)) return null;
  let u = photoUrls.get(o.id);
  if (!u || u.blob !== o.photo) {
    if (u) URL.revokeObjectURL(u.url);
    u = { blob: o.photo, url: URL.createObjectURL(o.photo) };
    photoUrls.set(o.id, u);
  }
  return el('img', { class: 'look-photo', src: u.url, alt: 'Anteprima del look', loading: 'lazy' });
}

// append = true: aggiunge altri look a quelli già proposti, senza ripeterli.
async function generate(append) {
  if (!aiSettings.getKey()) { toast('Prima aggiungi la chiave Gemini nelle impostazioni.'); return; }
  const items = ctx.getItems();
  const hasUpper = items.some(i => UPPER.includes(i.category));
  const hasLower = items.some(i => LOWER.includes(i.category));
  if (items.length < 3 || !hasUpper || !hasLower) {
    setStatus("Per creare un outfit servono nell'armadio almeno un capo sopra e uno sotto (o un vestito) e qualche altro capo.", 'err');
    return;
  }
  const btn = append ? $('o-more') : $('o-go');
  const before = btn.textContent;
  $('o-go').disabled = $('o-more').disabled = true;
  btn.textContent = 'Sto creando i look…';
  setStatus("L'AI sta abbinando i tuoi capi…");
  try {
    const profile = await meta.get('styleProfile');
    const notes = await meta.get('styleNotes');
    const p = profile || (notes ? { summary: notes, styles: [], colors: [], tips: [] } : null);
    await worn.load();
    const stats = worn.itemStats();
    const recentOutfits = worn.all().filter(w => worn.daysSince(w.date) < RECENT_OUTFIT_DAYS);
    const r = await suggestOutfits({
      wardrobe: items.map(i => ({
        id: i.id, name: i.name, category: i.category, colors: i.colors, pattern: i.pattern,
        seasons: i.seasons, formality: i.formality, styles: i.styles,
        wornDays: stats.has(i.id) ? worn.daysSince(stats.get(i.id).last) : null,
      })),
      recentItemDays: RECENT_ITEM_DAYS,
      wornOutfits: recentOutfits.map(w => ({ items: w.items, days: worn.daysSince(w.date) })),
      occasion: label(OCCASIONS, sel.occasion),
      season: label(SEASONS, sel.season),
      tone: label(TONES, sel.tone),
      extra: $('o-extra').value.trim(),
      profile: p,
      count: Number(sel.count),
      avoid: [...results, ...saved].map(o => o.items),
    });
    const seen = new Set((append ? results : []).map(o => sig(o.items)));
    const fresh = r.outfits
      .filter(o => !seen.has(sig(o.items)) && seen.add(sig(o.items)))
      .map(o => ({ ...o, occasion: sel.occasion, season: sel.season, tone: sel.tone }));
    results = append ? results.concat(fresh) : fresh;
    missing = r.missing || missing;
    if (!fresh.length) setStatus(append ? 'Nessun look nuovo: prova a cambiare occasione o tono.' : "L'AI non è riuscita a creare look validi: riprova o aggiungi qualche capo.", 'err');
    else setStatus(append ? (fresh.length === 1 ? '1 look nuovo aggiunto.' : `${fresh.length} look nuovi aggiunti.`) : '');
    renderResults();
    if (append && fresh.length) {
      const cards = $('o-results').children;
      cards[cards.length - fresh.length]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  } catch (err) {
    setStatus((err && err.message) || 'Non sono riuscito a creare i look.', 'err');
  } finally {
    $('o-go').disabled = $('o-more').disabled = false;
    btn.textContent = append ? before : goLabel();
  }
}

function heartIcon(filled) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '22');
  svg.setAttribute('height', '22');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z');
  path.setAttribute('fill', filled ? 'currentColor' : 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '2');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

function collage(ids) {
  const byId = new Map(ctx.getItems().map(i => [i.id, i]));
  const its = ids.map(id => byId.get(id)).filter(Boolean)
    .sort((a, b) => ORDER.indexOf(a.category) - ORDER.indexOf(b.category));
  const main = its.filter(i => !SIDE.has(i.category));
  const side = its.filter(i => SIDE.has(i.category));
  const stats = worn.itemStats();
  const piece = it => {
    const st = stats.get(it.id);
    return el('button', {
      class: 'piece', type: 'button', 'aria-label': it.name || label(CATEGORIES, it.category),
      onclick: () => ctx.openDetail(it.id),
    }, [
      el('img', { src: ctx.urlFor(it), alt: '', loading: 'lazy' }),
      st ? el('span', { class: 'piece-tag' + (worn.daysSince(st.last) < RECENT_ITEM_DAYS ? ' recent' : ''), text: worn.short(st.last) }) : null,
    ]);
  };
  const both = main.length && side.length;
  return el('div', { class: 'collage' + (both ? '' : ' one') }, [
    el('div', { class: 'col' }, (main.length ? main : side).map(piece)),
    both ? el('div', { class: 'col' }, side.map(piece)) : null,
  ]);
}

function hangerIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '20');
  svg.setAttribute('height', '20');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M10 6a2 2 0 1 1 2 2v2L3 16.5c-.8.6-.4 1.5.5 1.5h17c.9 0 1.3-.9.5-1.5L12 10');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '2');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

function card(o) {
  const savedOne = saved.find(s => sig(s.items) === sig(o.items));
  const heart = el('button', {
    class: 'heart', type: 'button', 'aria-pressed': savedOne ? 'true' : 'false',
    onclick: () => toggleSave(o),
  }, [heartIcon(!!savedOne), document.createTextNode(savedOne ? 'Salvato' : 'Salva')]);
  const last = worn.outfitLast(o.items);
  const today = last != null && worn.daysSince(last) === 0;
  const wear = el('button', {
    class: 'wear', type: 'button', 'aria-pressed': today ? 'true' : 'false',
    onclick: () => markWorn(o),
  }, [hangerIcon(), document.createTextNode(today ? 'Indossato oggi' : 'Indossato')]);
  return el('article', { class: 'outfit' }, [
    last != null ? el('p', { class: 'worn-note' + (worn.daysSince(last) < RECENT_OUTFIT_DAYS ? ' recent' : ''), text: `Già indossato ${worn.ago(last)}` }) : null,
    lookPhoto(o),
    collage(o.items),
    el('h3', { text: o.title }),
    o.why ? el('p', { text: o.why }) : null,
    o.occasion ? el('p', { class: 'meta-line', text: `${label(OCCASIONS, o.occasion)} · ${label(SEASONS, o.season)}` }) : null,
    el('div', { class: 'row actions' }, [
      el('button', { class: 'link-btn', type: 'button', onclick: () => { showTab('compose'); tryOn(o.items); } }, [spark(), ' Provalo']),
      el('button', { class: 'link-btn', type: 'button', text: '✏️ Modifica', onclick: () => { loadItems(o.items); showTab('compose'); } }),
      wear, heart,
    ]),
  ]);
}

// Segna il completo come indossato oggi (con conferma).
async function markWorn(o) {
  await worn.load();
  if (worn.wornToday(o.items)) { toast('Questo look è già nel diario di oggi.'); return; }
  const ok = await ask('Indossato oggi?', `Confermi di aver indossato oggi "${o.title || 'questo look'}"?`, 'Sì', false, 'No');
  if (!ok) return;
  try {
    await worn.add({ items: o.items, title: o.title });
    toast('Aggiunto al diario: lo trovi in "Diario"');
  } catch {
    toast('Non sono riuscito a salvarlo.');
  }
  await showOutfits();
  ctx.onWorn?.();
}

function diaryCard(r) {
  return el('article', { class: 'outfit' }, [
    el('p', { class: 'diary-date', text: worn.dayLabel(r.date) }),
    collage(r.items),
    el('h3', { text: r.title || 'Look' }),
    el('div', { class: 'row actions' }, [
      el('button', { class: 'link-btn', type: 'button', onclick: () => unWorn(r) , text: 'Togli dal diario' }),
    ]),
  ]);
}

async function unWorn(r) {
  const ok = await ask('Togliere dal diario?', `"${r.title || 'Questo look'}" del ${new Date(r.date).toLocaleDateString('it-IT')} verrà tolto dalla cronologia.`, 'Togli', true, 'Annulla');
  if (!ok) return;
  await worn.remove(r.id);
  await showOutfits();
  ctx.onWorn?.();
}

function renderDiary() {
  const ids = new Set(ctx.getItems().map(i => i.id));
  const list = worn.all().filter(r => r.items.some(id => ids.has(id)));
  $('o-diary').replaceChildren(...list.map(diaryCard));
  $('o-diary-empty').hidden = list.length > 0;
}

async function toggleSave(o) {
  const existing = saved.find(s => sig(s.items) === sig(o.items));
  try {
    if (existing) {
      await outfitsDb.del(existing.id);
      toast('Look tolto dai salvati');
    } else {
      await outfitsDb.put({
        id: newId(), createdAt: Date.now(), title: o.title, why: o.why, items: o.items,
        occasion: o.occasion, season: o.season, tone: o.tone,
      });
      toast('Look salvato: lo trovi in "Salvati"');
    }
  } catch (err) {
    toast('Non sono riuscito a salvare.');
  }
  await showOutfits();
}

function renderResults() {
  $('o-results').replaceChildren(...results.map(card));
  $('o-more').hidden = !results.length;
  $('o-missing').hidden = !missing;
  $('o-missing').textContent = missing ? `Consiglio: ${missing}` : '';
}

function renderSaved() {
  const ids = new Set(ctx.getItems().map(i => i.id));
  // Mostra solo gli outfit che hanno ancora almeno 2 capi nell'armadio.
  const list = saved.filter(o => o.items.filter(id => ids.has(id)).length >= 2);
  $('o-saved').replaceChildren(...list.map(card));
  $('o-saved-empty').hidden = list.length > 0;
  $('o-saved-count').textContent = list.length ? `· ${list.length}` : '';
}
