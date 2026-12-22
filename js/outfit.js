// Schermata Outfit: l'AI combina i capi dell'armadio per un'occasione.
import { $, el, chip, toast } from './ui.js';
import { OCCASIONS, SEASONS, TONES, CATEGORIES, label, currentSeason } from './taxonomy.js';
import { suggestOutfits, settings as aiSettings } from './ai.js';
import { outfitsDb, meta, newId } from './db.js';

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

const sig = ids => [...ids].sort().join('+');

export function initOutfits(c) {
  ctx = c;
  renderChoices();
  $('o-go').addEventListener('click', () => generate(false));
  $('o-more').addEventListener('click', () => generate(true));
  $('o-tab-new').addEventListener('click', () => showTab('new'));
  $('o-tab-saved').addEventListener('click', () => showTab('saved'));
}

function showTab(t) {
  $('o-tab-new').setAttribute('aria-selected', String(t === 'new'));
  $('o-tab-saved').setAttribute('aria-selected', String(t === 'saved'));
  $('o-new-pane').hidden = t !== 'new';
  $('o-saved-pane').hidden = t !== 'saved';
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
  renderResults();
  renderSaved();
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
    const r = await suggestOutfits({
      wardrobe: items.map(i => ({
        id: i.id, name: i.name, category: i.category, colors: i.colors, pattern: i.pattern,
        seasons: i.seasons, formality: i.formality, styles: i.styles,
      })),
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
  const piece = it => el('button', {
    class: 'piece', type: 'button', 'aria-label': it.name || label(CATEGORIES, it.category),
    onclick: () => ctx.openDetail(it.id),
  }, [el('img', { src: ctx.urlFor(it), alt: '', loading: 'lazy' })]);
  const both = main.length && side.length;
  return el('div', { class: 'collage' + (both ? '' : ' one') }, [
    el('div', { class: 'col' }, (main.length ? main : side).map(piece)),
    both ? el('div', { class: 'col' }, side.map(piece)) : null,
  ]);
}

function card(o) {
  const savedOne = saved.find(s => sig(s.items) === sig(o.items));
  const heart = el('button', {
    class: 'heart', type: 'button', 'aria-pressed': savedOne ? 'true' : 'false',
    onclick: () => toggleSave(o),
  }, [heartIcon(!!savedOne), document.createTextNode(savedOne ? 'Salvato' : 'Salva')]);
  return el('article', { class: 'outfit' }, [
    collage(o.items),
    el('h3', { text: o.title }),
    o.why ? el('p', { text: o.why }) : null,
    el('div', { class: 'row' }, [
      el('span', { class: 'hint', text: `${label(OCCASIONS, o.occasion)} · ${label(SEASONS, o.season)}` }),
      heart,
    ]),
  ]);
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
