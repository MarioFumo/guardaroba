// Schermata Shop: le novità che i negozi pubblicano sui loro profili ufficiali
// (Pinterest e Instagram), filtrate dall'AI in base agli stili che segui. Poi compri tu.
import { $, el, toast, chip } from './ui.js';
import { meta } from './db.js';
import { CATEGORIES, label } from './taxonomy.js';
import { matchProducts, pairWithWardrobe, settings as aiSettings } from './ai.js';
import { forAI } from './image.js';
import { call, bridge, ig, igUsername } from './sources.js';
import { followedStyles } from './inspo.js';
import { emo, spark } from './theme.js';
import { pushPill, onPillBack } from './pills.js';

const q = s => encodeURIComponent(s);
const google = (brand, s) => `https://www.google.com/search?tbm=shop&q=${q(brand + ' ' + s)}`;
export const BRANDS = [
  { id: 'zara', name: 'Zara', feed: 'zaraofficial/feed', search: s => `https://www.zara.com/it/it/search?searchTerm=${q(s)}` },
  { id: 'bershka', name: 'Bershka', feed: 'bershka/feed', search: s => google('Bershka', s) },
  { id: 'hm', name: 'H&M', feed: 'hm/feed', search: s => google('H&M', s) },
  { id: 'mango', name: 'Mango', feed: 'mangofashion/feed', search: s => google('Mango', s) },
  { id: 'asos', name: 'ASOS', feed: 'asos/feed', search: s => google('ASOS', s) },
  { id: 'zalando', name: 'Zalando', feed: 'zalando/feed', search: s => google('Zalando', s) },
  { id: 'shein', name: 'SHEIN', feed: 'sheinofficial/feed', search: s => google('SHEIN', s) },
  { id: 'massimodutti', name: 'Massimo Dutti', feed: 'massimodutti/feed', search: s => google('Massimo Dutti', s) },
  { id: 'primark', name: 'Primark', feed: 'primark/feed', search: s => google('Primark', s) },
];
const DEFAULT_BRANDS = ['zara', 'bershka', 'hm', 'mango', 'asos', 'zalando'];

const SYNC_EVERY = 12 * 3600e3;   // in automatico al massimo ogni 12 ore
const PER_BRAND = 8;              // novità per negozio a ogni ricerca
const BATCH = 8;                  // immagini per richiesta all'AI
const MAX_KEEP = 120;             // prodotti tenuti in memoria
const SHOW_FROM = 60;             // punteggio minimo per "Per te"
const ALERT_FROM = 75;            // punteggio minimo per l'avviso "guarda cosa è uscito"

let ctx = null;                   // { getItems, urlFor, openDetail }
let data = { items: [], seen: [], lastSync: 0 };
let brands = [...DEFAULT_BRANDS];
let custom = [];                  // negozi aggiunti da Instagram: { id: 'ig:nome', name, ig }
let wish = [];
let tab = 'for';
let styleFilter = null;
let syncing = false;
let ready = null;                 // promessa: dati caricati dal telefono

// Negozi aggiunti dalla persona tramite la loro pagina Instagram.
function igBrand(c) {
  return { ...c, search: s => google(c.name, s) };
}
const allBrands = () => [...BRANDS, ...custom.map(igBrand)];
// Armadio e scheda capo, condivisi con la schermata Ispirazione.
export const appCtx = () => ctx || { getItems: () => [], urlFor: null, openDetail: null };
const brandOf = id => allBrands().find(b => b.id === id) || { id, name: id.replace(/^ig:/, '@'), search: s => google(id.replace(/^ig:/, ''), s) };

// I negozi scelti (per i link "Cerca su…" anche fuori dallo Shop).
export async function shopBrands() {
  await ready;
  return allBrands().filter(b => brands.includes(b.id));
}

function ago(ts) {
  const d = Math.floor((Date.now() - ts) / 86400e3);
  if (d <= 0) return 'oggi';
  if (d === 1) return 'ieri';
  if (d < 30) return `${d}g fa`;
  return `${Math.floor(d / 30)}m fa`;
}

function setStatus(text, cls = '') { $('sh-status').textContent = text; $('sh-status').className = 'status ' + cls; }

export function initShop(c) {
  ctx = c;
  ready = (async () => {
    try { data = (await meta.get('shop')) || data; } catch { /* ignora */ }
    try { brands = (await meta.get('shopBrands')) || brands; } catch { /* ignora */ }
    try { custom = (await meta.get('shopCustom')) || []; } catch { /* ignora */ }
    try { wish = (await meta.get('wishlist')) || []; } catch { /* ignora */ }
  })();
  onPillBack('stab', 'for', t => { if (t !== tab) showTab(t, false); });
  $('sh-tab-for').addEventListener('click', () => showTab('for'));
  $('sh-tab-wish').addEventListener('click', () => showTab('wish'));
  $('sh-sync').addEventListener('click', () => sync(false));
  $('sh-ig-add').addEventListener('click', addIgShop);
  $('sh-ig-name').addEventListener('keydown', e => { if (e.key === 'Enter') addIgShop(); });
  $('sh-notify').addEventListener('click', askNotify);
  // Novità dei negozi preferiti: si controllano anche senza aprire lo Shop.
  setTimeout(() => checkShopInBackground(() => !$('view-shop').hidden).catch(err => console.warn(err)), 6000);
  return ready;
}

// record = false quando arriva dal tasto indietro (non aggiunge un passo).
function showTab(t, record = true) {
  if (record && t !== tab) pushPill('stab', t);
  tab = t;
  $('sh-tab-for').setAttribute('aria-selected', String(t === 'for'));
  $('sh-tab-wish').setAttribute('aria-selected', String(t === 'wish'));
  $('sh-for-pane').hidden = t !== 'for';
  $('sh-wish-pane').hidden = t !== 'wish';
  window.scrollTo(0, 0);
}

export async function showShop() {
  await ready;
  setBadge(false);
  render();
  if (Date.now() - (data.lastSync || 0) > SYNC_EVERY) sync(true);
}

/* ---------- Ricerca delle novità ---------- */

async function sync(auto) {
  if (syncing) return;
  if (!bridge.get()) { setStatus('Serve il ponte di Pinterest (Impostazioni).', 'err'); return; }
  if (!aiSettings.getKey()) { setStatus('Serve la chiave Gemini (Impostazioni) per capire cosa è nel tuo stile.', 'err'); return; }
  syncing = true;
  $('sh-sync').disabled = true;
  setStatus('Guardo le novità dei negozi…');
  try {
    const seen = new Set(data.seen);
    const fresh = [];
    for (const id of brands) {
      const b = brandOf(id);
      try {
        if (b.ig && !ig.get()) continue;
        const feed = b.ig
          ? await (await call('/instagram?username=' + q(b.ig), ig.headers())).json()
          : await (await call('/pinterest?board=' + q(b.feed))).json();
        const items = feed.items
          .filter(it => !seen.has(it.id))
          .sort((x, y) => Date.parse(y.date || 0) - Date.parse(x.date || 0))
          .slice(0, PER_BRAND);
        for (const it of items) fresh.push({ ...it, brand: b.id });
      } catch (err) {
        console.warn(b.name, err);
      }
    }
    if (!fresh.length) {
      setStatus(auto ? '' : `Nessuna novità dall'ultima volta. Riprova più tardi ${emo('spark')}`);
      data.lastSync = Date.now();
      await meta.set('shop', data);
      return;
    }
    const followed = await followedStyles();
    const profile = await meta.get('styleProfile').catch(() => null);
    const counts = {};
    for (const it of ctx.getItems()) counts[it.category] = (counts[it.category] || 0) + 1;
    const wardrobe = Object.entries(counts).map(([k, n]) => `${label(CATEGORIES, k)}: ${n}`).join(', ');
    let done = 0, found = 0;
    const top = [];
    for (let i = 0; i < fresh.length; i += BATCH) {
      const batch = fresh.slice(i, i + BATCH);
      setStatus(`L'AI sta sfogliando le novità… ${done} di ${fresh.length}`);
      const imgs = [];
      for (const it of batch) {
        try {
          const small = it.image.replace(/\/\d+x\//, '/236x/');
          const blob = await (await call('/img?url=' + q(small))).blob();
          imgs.push({ it, b64: await forAI(blob, 400), ig: !!brandOf(it.brand).ig });
        } catch { /* immagine non disponibile */ }
      }
      if (imgs.length) {
        const res = await matchProducts({
          images: imgs.map(x => ({ b64: x.b64, brand: brandOf(x.it.brand).name, title: x.it.title })),
          profile, followed, wardrobe,
        });
        for (const r of res) {
          const x = imgs[r.i];
          if (!x || !r.isProduct || data.items.some(p => p.id === x.it.id)) continue;
          data.items.push({
            id: x.it.id, brand: x.it.brand, image: x.it.image, link: x.it.link, title: x.it.title,
            date: Date.parse(x.it.date || 0) || Date.now(), name: r.name, category: r.category,
            aesthetic: r.aesthetic, match: r.match, why: r.why, found: Date.now(),
            // Le foto di Instagram scadono dopo qualche giorno: teniamo una copia piccola.
            thumb: x.ig ? 'data:image/jpeg;base64,' + x.b64 : undefined,
          });
          if (r.match >= SHOW_FROM) found++;
          if (r.match >= ALERT_FROM) top.push(data.items[data.items.length - 1]);
        }
      }
      for (const it of batch) seen.add(it.id);
      done += batch.length;
      data.seen = [...seen].slice(-800);
      await meta.set('shop', data);
      render();
    }
    data.items.sort((a, b) => b.date - a.date);
    data.items = data.items.slice(0, MAX_KEEP);
    data.lastSync = Date.now();
    await meta.set('shop', data);
    setStatus(found ? `${found} novità nel tuo stile ${emo('heart')}` : 'Niente di nuovo nel tuo stile, per ora.', found ? 'ok' : '');
    if (top.length) announce(top.sort((a, b) => b.match - a.match));
  } catch (err) {
    setStatus((err && err.message) || 'Ricerca non riuscita.', 'err');
  } finally {
    syncing = false;
    $('sh-sync').disabled = false;
    render();
  }
}

/* ---------- Disegno ---------- */

function render() {
  // Negozi da seguire
  $('sh-brands').replaceChildren(...allBrands().map(b => chip(b.ig ? '📸 ' + b.name : b.name, brands.includes(b.id), async () => {
    brands = brands.includes(b.id) ? brands.filter(x => x !== b.id) : [...brands, b.id];
    await meta.set('shopBrands', brands);
    render();
  })));
  $('sh-ig-list').replaceChildren(...custom.map(c => el('span', { class: 'sh-ig-item' }, [
    document.createTextNode('@' + c.ig),
    el('button', { class: 'link-btn', type: 'button', text: 'togli', 'aria-label': 'Togli @' + c.ig, onclick: () => removeIgShop(c) }),
  ])));
  $('sh-ig-list').hidden = !custom.length;
  const n = typeof Notification === 'undefined' ? 'none' : Notification.permission;
  $('sh-notify').hidden = n === 'none' || n === 'denied';
  $('sh-notify').textContent = n === 'granted' ? '🔔 Avvisi attivi' : '🔔 Avvisami delle novità';
  $('sh-notify').disabled = n === 'granted';
  const visible = data.items.filter(p => brands.includes(p.brand) && p.match >= SHOW_FROM);
  // Filtro per stile
  const styles = [...new Set(visible.map(p => p.aesthetic).filter(Boolean))];
  if (styleFilter && !styles.includes(styleFilter)) styleFilter = null;
  $('sh-styles').hidden = styles.length < 2;
  $('sh-styles').replaceChildren(
    chip('Tutti', !styleFilter, () => { styleFilter = null; render(); }),
    ...styles.map(s => chip(s, styleFilter === s, () => { styleFilter = styleFilter === s ? null : s; render(); })),
  );
  const list = visible.filter(p => !styleFilter || p.aesthetic === styleFilter)
    .sort((a, b) => (b.date - a.date) || (b.match - a.match));
  $('sh-grid').replaceChildren(...list.map(card));
  $('sh-empty').hidden = list.length > 0;
  $('sh-last').textContent = data.lastSync ? `Ultima ricerca: ${ago(data.lastSync)}` : '';
  $('sh-wish-count').textContent = wish.length ? `· ${wish.length}` : '';
  $('sh-wish').replaceChildren(...wish.map(card));
  $('sh-wish-empty').hidden = wish.length > 0;
}

function card(p) {
  const b = brandOf(p.brand);
  const wished = wish.some(w => w.id === p.id);
  const pairBox = el('div', { class: 'pair', hidden: true });
  return el('article', { class: 'product' }, [
    el('div', { class: 'p-photo' }, [
      el('img', { src: p.thumb || p.image, alt: p.name, loading: 'lazy', referrerpolicy: 'no-referrer' }),
      el('span', { class: 'p-brand', text: b.name }),
      el('span', { class: 'p-new', text: ago(p.date) }),
      el('button', {
        class: 'p-heart', type: 'button', 'aria-pressed': wished ? 'true' : 'false', 'aria-label': 'Desideri',
        text: wished ? '♥' : '♡', onclick: () => toggleWish(p),
      }),
    ]),
    el('h3', { text: p.name || 'Novità' }),
    el('p', { class: 'p-why', text: p.why }),
    el('p', { class: 'p-meta', text: `${p.aesthetic ? p.aesthetic + ' · ' : ''}${'♥'.repeat(Math.max(1, Math.round(p.match / 20)))}` }),
    el('div', { class: 'p-actions' }, [
      el('a', { class: 'pill', href: p.link, target: '_blank', rel: 'noopener', text: 'Vedi 🛍️' }),
      el('a', { class: 'pill ghost', href: b.search(p.name), target: '_blank', rel: 'noopener', text: `Cerca su ${b.name}` }),
    ]),
    el('button', { class: 'link-btn', type: 'button', onclick: e => pair(p, pairBox, e.currentTarget) }, [spark(), ' Come lo abbino?']),
    pairBox,
  ]);
}

async function toggleWish(p) {
  if (wish.some(w => w.id === p.id)) {
    wish = wish.filter(w => w.id !== p.id);
    toast('Tolto dai desideri');
  } else {
    wish = [{ ...p, wishedAt: Date.now() }, ...wish];
    toast(`Aggiunto ai desideri ${emo('heart')}`);
  }
  await meta.set('wishlist', wish);
  render();
}

async function pair(p, box, btn) {
  const items = ctx.getItems();
  if (items.length < 2) { toast("Aggiungi qualche capo all'armadio per avere gli abbinamenti."); return; }
  if (!aiSettings.getKey()) { toast('Serve la chiave Gemini (Impostazioni).'); return; }
  btn.disabled = true;
  btn.textContent = 'Penso a come abbinarlo…';
  try {
    const b64 = p.thumb ? p.thumb.slice(p.thumb.indexOf(',') + 1)
      : await forAI(await (await call('/img?url=' + q(p.image.replace(/\/\d+x\//, '/236x/')))).blob(), 400);
    const r = await pairWithWardrobe({
      b64, name: p.name,
      wardrobe: items.map(i => ({ id: i.id, name: i.name, category: i.category, colors: i.colors })),
    });
    const byId = new Map(items.map(i => [i.id, i]));
    box.replaceChildren(
      el('div', { class: 'pair-row' }, r.items.map(id => byId.get(id)).filter(Boolean).map(it =>
        el('button', { class: 'pair-piece', type: 'button', onclick: () => ctx.openDetail(it.id) }, [el('img', { src: ctx.urlFor(it), alt: it.name || '' })]))),
      el('p', { text: r.tip }),
    );
    box.hidden = false;
    btn.replaceChildren(spark(), ' Con il tuo armadio:');
  } catch (err) {
    toast((err && err.message) || 'Non ci sono riuscita.');
    btn.replaceChildren(spark(), ' Come lo abbino?');
  } finally {
    btn.disabled = false;
  }
}

/* ---------- Negozi da Instagram ---------- */

async function addIgShop() {
  const raw = $('sh-ig-name').value.trim();
  const name = igUsername(raw) || (/^[\w.]{1,30}$/.test(raw) ? raw.toLowerCase() : '');
  if (!name) { setStatus('Scrivi il nome della pagina Instagram del negozio, es. @pullandbear.', 'err'); return; }
  if (!ig.get()) { setStatus('Prima collega Instagram in Impostazioni → Instagram.', 'err'); return; }
  if (custom.some(c => c.ig === name)) { setStatus(`@${name} c'è già.`); return; }
  $('sh-ig-add').disabled = true;
  setStatus(`Controllo @${name}…`);
  try {
    const page = await (await call('/instagram?username=' + q(name), ig.headers())).json();
    const c = { id: 'ig:' + name, name: page.title || name, ig: name };
    custom.push(c);
    brands = [...brands, c.id];
    await meta.set('shopCustom', custom);
    await meta.set('shopBrands', brands);
    $('sh-ig-name').value = '';
    setStatus(`Aggiunto ${c.name} ${emo('heart')} Tocca "Cerca novità" per vedere le sue uscite.`, 'ok');
    render();
  } catch (err) {
    setStatus((err && err.message) || 'Pagina non trovata.', 'err');
  } finally {
    $('sh-ig-add').disabled = false;
  }
}

async function removeIgShop(c) {
  custom = custom.filter(x => x.id !== c.id);
  brands = brands.filter(x => x !== c.id);
  await meta.set('shopCustom', custom);
  await meta.set('shopBrands', brands);
  render();
}

/* ---------- Avvisi: "guarda cosa è appena uscito" ---------- */

// All'apertura dell'app: se è passato abbastanza tempo cerca le novità in silenzio.
export async function checkShopInBackground(isShopOpen) {
  await ready;
  if (data.unseen) setBadge(true);
  if (syncing || !bridge.get() || !aiSettings.getKey()) return;
  if (Date.now() - (data.lastSync || 0) < SYNC_EVERY) return;
  await sync(true);
  if (isShopOpen()) setBadge(false);
}

function setBadge(on) {
  const t = document.querySelector('.tab[data-view="shop"]');
  if (t) t.classList.toggle('has-news', on);
  if (!on && data.unseen) { data.unseen = 0; meta.set('shop', data).catch(() => {}); }
}

function announce(top) {
  const p = top[0];
  const b = brandOf(p.brand).name;
  const more = top.length > 1 ? ` (e altre ${top.length - 1} novità)` : '';
  const text = `${b} ha appena pubblicato: ${p.name}. Penso che potrebbe piacerti ${emo('heart')}${more}`;
  if (document.querySelector('#view-shop:not([hidden])')) return;
  data.unseen = (data.unseen || 0) + top.length;
  meta.set('shop', data).catch(() => {});
  setBadge(true);
  toast(text + ' · Lo trovi nello Shop', 7000);
  if (typeof Notification !== 'undefined' && Notification.permission === 'granted' && navigator.serviceWorker) {
    navigator.serviceWorker.ready.then(r => r.showNotification(`Musa · novità per te ${emo('spark')}`, {
      body: text, icon: 'icon-192.png', badge: 'icon-192.png', tag: 'musa-shop', data: { url: './#shop' },
    })).catch(() => {});
  }
}

async function askNotify() {
  try {
    const r = await Notification.requestPermission();
    toast(r === 'granted' ? 'Fatto! Ti avviso quando esce qualcosa nel tuo stile 🔔' : 'Avvisi non attivati.');
  } catch { /* ignora */ }
  render();
}
