// Tutto quello che passa da Gemini (piano gratuito di Google AI Studio):
// riconoscere i capi, ritagliarli, creare outfit, capire lo stile dalle ispirazioni.
import { CATEGORIES, COLORS, PATTERNS, SEASONS, STYLES, AI_LEVELS, keys } from './taxonomy.js';

const API = 'https://generativelanguage.googleapis.com/v1beta';
const KEY_STORE = 'guardaroba.geminiKey';
const MODELS_STORE = 'guardaroba.geminiModels';
const LEVEL_STORE = 'guardaroba.aiLevel';
const SPENT_STORE = 'guardaroba.geminiSpent';

// Il limite giornaliero gratuito vale per singolo modello e si azzera a mezzanotte
// (ora della California): i modelli esauriti oggi si saltano subito.
const quotaDay = () => new Date().toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles' });
function spentToday() {
  try {
    const v = JSON.parse(localStorage.getItem(SPENT_STORE) || 'null');
    return v && v.day === quotaDay() ? v.models : [];
  } catch { return []; }
}
function markSpent(model) {
  try { localStorage.setItem(SPENT_STORE, JSON.stringify({ day: quotaDay(), models: [...new Set([...spentToday(), model])] })); } catch { /* ignora */ }
}

export class AIError extends Error {
  constructor(message, kind) { super(message); this.kind = kind; }
}

export const settings = {
  getKey() { try { return localStorage.getItem(KEY_STORE) || ''; } catch { return ''; } },
  setKey(k) {
    try {
      localStorage.setItem(KEY_STORE, k.trim());
      localStorage.removeItem(MODELS_STORE);
    } catch { /* storage non disponibile */ }
  },
  getLevel() {
    try {
      const v = localStorage.getItem(LEVEL_STORE);
      return keys(AI_LEVELS).includes(v) ? v : 'decisa';
    } catch { return 'decisa'; }
  },
  setLevel(v) { try { localStorage.setItem(LEVEL_STORE, v); } catch { /* ignora */ } },
  // Sotto questa sicurezza (0-100) il capo resta "da rivedere".
  reviewThreshold() { return (AI_LEVELS.find(l => l[0] === settings.getLevel()) || AI_LEVELS[2])[3]; },
};

async function call(path, key, body) {
  let res;
  try {
    res = await fetch(`${API}/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-goog-api-key': key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new AIError('Nessuna connessione a internet.', 'network');
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = json.error?.message || `Errore ${res.status}`;
    if (res.status === 400 && /api key/i.test(msg)) throw new AIError('La chiave API non è valida.', 'key');
    if (res.status === 401 || res.status === 403) throw new AIError('La chiave API non è valida o non è abilitata.', 'key');
    if (res.status === 429) {
      const retry = (json.error?.details || []).find(d => d.retryDelay)?.retryDelay;
      const err = new AIError('Limite gratuito raggiunto per ora.', 'quota');
      err.retryMs = retry ? parseFloat(retry) * 1000 : 0;
      err.daily = /PerDay/i.test(JSON.stringify(json.error?.details || [])) || /per day/i.test(msg);
      throw err;
    }
    if (res.status === 404) throw new AIError(msg, 'model');
    throw new AIError(msg, res.status >= 500 ? 'server' : 'request');
  }
  return json;
}

// Sceglie i modelli "Flash" disponibili per questa chiave, dal più recente.
// Così l'app continua a funzionare anche quando Google rinomina i modelli.
function rankModels(list) {
  const bad = /(image|tts|audio|live|embed|vision|thinking|learnlm|computer|robotics|native|nano|aqa)/i;
  const usable = list
    .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map(m => m.name.replace(/^models\//, ''))
    .filter(n => /^gemini-/.test(n) && /flash/.test(n) && !bad.test(n));
  const ver = n => parseFloat((n.match(/^gemini-(\d+(?:\.\d+)?)/) || [0, 0])[1]);
  const score = n => {
    let s = ver(n) * 100;
    if (/preview|exp/.test(n)) s -= 1000;   // prima i modelli stabili
    if (/-\d{3}$|-\d{2}-\d{2}/.test(n)) s -= 5; // preferisce gli alias senza data
    if (/lite/.test(n)) s -= 20;               // "lite" come riserva
    return s;
  };
  return [...new Set(usable)].sort((a, b) => score(b) - score(a)).slice(0, 6);
}

async function models(key, refresh = false) {
  if (!refresh) {
    try {
      const saved = JSON.parse(localStorage.getItem(MODELS_STORE) || 'null');
      if (saved && saved.length) return saved;
    } catch { /* ignora */ }
  }
  const json = await call('models?pageSize=200', key);
  const ranked = rankModels(json.models || []);
  if (!ranked.length) throw new AIError('Nessun modello Gemini Flash disponibile per questa chiave.', 'model');
  try { localStorage.setItem(MODELS_STORE, JSON.stringify(ranked)); } catch { /* ignora */ }
  return ranked;
}

// Verifica la chiave e restituisce il modello che verrà usato.
export async function testKey(key) {
  const list = await models(key, true);
  return list[0];
}

function parseJSON(text) {
  const m = String(text || '').match(/[[{][\s\S]*[\]}]/);
  if (!m) throw new AIError("L'AI non ha risposto in modo leggibile.", 'parse');
  return JSON.parse(m[0]);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Manda una richiesta a Gemini e restituisce il JSON della risposta.
// Prova i modelli in ordine; gestisce limiti al minuto, modelli spariti e schemi rifiutati.
async function generate({ parts, schema, temperature = 0.2 }) {
  const key = settings.getKey();
  if (!key) throw new AIError('Manca la chiave API di Gemini.', 'nokey');
  let list = await models(key);
  let lastErr = null;
  const spent = spentToday();
  if (list.every(m => spent.includes(m))) {
    throw new AIError("Hai finito le richieste gratuite di oggi: riprova domani (si azzerano verso le 9 del mattino).", 'quota');
  }

  for (let i = 0; i < list.length; i++) {
    const model = list[i];
    if (spent.includes(model)) continue;
    let waits = 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      const body = {
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature,
          responseMimeType: 'application/json',
          // Primo tentativo: schema rigido e ragionamento minimo (più veloce).
          // Se il modello non li accetta, il secondo tentativo li toglie.
          ...(attempt === 0 ? { responseSchema: schema, thinkingConfig: { thinkingLevel: 'minimal' } } : {}),
        },
      };
      try {
        const json = await call(`models/${model}:generateContent`, key, body);
        const text = (json.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
        return { data: parseJSON(text), model };
      } catch (err) {
        lastErr = err;
        if (err.kind === 'key' || err.kind === 'network' || err.kind === 'nokey') throw err;
        if (err.kind === 'quota') {
          // Limite del giorno finito per questo modello: si passa al prossimo.
          if (err.daily) { markSpent(model); break; }
          // Limite al minuto: aspetta quanto indica Google (fino a 3 volte), poi riprova.
          if (err.retryMs && err.retryMs <= 60000 && waits < 3) { waits++; await sleep(err.retryMs + 500); attempt--; continue; }
          break;
        }
        if (err.kind === 'model') {
          // Modello sparito: aggiorna l'elenco una volta sola.
          if (i === 0) {
            try { list = await models(key, true); } catch { /* ignora */ }
          }
          break;
        }
        // Errore della richiesta (es. schema non accettato): riprova senza schema.
        if (attempt === 0 && (err.kind === 'request' || err.kind === 'parse')) continue;
        break;
      }
    }
  }
  if (lastErr && lastErr.daily && list.every(m => spentToday().includes(m))) {
    throw new AIError("Hai finito le richieste gratuite di oggi: riprova domani (si azzerano verso le 9 del mattino).", 'quota');
  }
  throw lastErr || new AIError('Analisi non riuscita.', 'unknown');
}

const imagePart = b64 => ({ inline_data: { mime_type: 'image/jpeg', data: b64 } });
const pick = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);
const pickMany = (arr, allowed, max) =>
  [...new Set((Array.isArray(arr) ? arr : []).filter(v => allowed.includes(v)))].slice(0, max);
const str = (v, max) => String(v || '').trim().slice(0, max);

/* ---------- Riconoscimento dei capi ---------- */

const ITEM_SCHEMA = {
  type: 'OBJECT',
  properties: {
    box_2d: { type: 'ARRAY', items: { type: 'INTEGER' } },
    mask: { type: 'ARRAY', items: { type: 'ARRAY', items: { type: 'INTEGER' } } },
    is_clothing: { type: 'BOOLEAN' },
    name: { type: 'STRING' },
    category: { type: 'STRING', enum: keys(CATEGORIES) },
    colors: { type: 'ARRAY', items: { type: 'STRING', enum: keys(COLORS) } },
    pattern: { type: 'STRING', enum: keys(PATTERNS) },
    seasons: { type: 'ARRAY', items: { type: 'STRING', enum: keys(SEASONS) } },
    formality: { type: 'INTEGER' },
    styles: { type: 'ARRAY', items: { type: 'STRING', enum: keys(STYLES) } },
    confidence: { type: 'INTEGER' },
  },
  required: ['is_clothing', 'name', 'category', 'colors', 'pattern', 'seasons', 'formality', 'styles', 'confidence'],
};

// Senza contorno: si usa quando lo sfondo è già stato tolto (o non serve).
const TAGS_SCHEMA = { ...ITEM_SCHEMA, properties: { ...ITEM_SCHEMA.properties } };
delete TAGS_SCHEMA.properties.box_2d;
delete TAGS_SCHEMA.properties.mask;

const LEVEL_RULES = {
  prudente: `Se non sei sicuro della categoria usa "altro". Per stagioni e stili indica solo quelli evidenti.`,
  equilibrata: `Scegli sempre la risposta più probabile. Usa "altro" solo se il capo non rientra davvero in nessuna categoria.`,
  decisa: `Devi sempre dare una risposta precisa: scegli comunque la categoria più probabile, anche se la foto è sfocata, di lato, piegata o in parte coperta. Non usare mai "altro" per un capo d'abbigliamento, scarpe, borse o accessori riconoscibili. Compila sempre colori, stagioni (almeno una) e stili (almeno uno).`,
};

function itemPrompt(segment) {
  return `Sei uno stylist esperto. Nella foto c'è un capo d'abbigliamento, delle scarpe, una borsa o un accessorio, spesso fotografato su un letto, sul pavimento o appeso.
Descrivilo in JSON:
- is_clothing: false solo se nella foto non c'è nessun capo o accessorio.
- name: nome breve in italiano, max 5 parole, con tipo, colore e un dettaglio utile (es. "Camicia oxford azzurra", "Sneakers bianche in pelle", "Berretto di lana marrone").
- category: una tra ${keys(CATEGORIES).join(', ')}. Guida: t-shirt, top, canotte, polo → top; camicie e bluse → camicia; maglioni, cardigan, felpe, maglie a maniche lunghe → maglione; giacche, giubbotti, piumini, cappotti, gilet → giacca; pantaloni, tute da ginnastica, leggings → pantaloni; jeans → jeans; bermuda → shorts; vestiti e abiti interi → vestito; tute intere e completi coordinati → completo; cappelli, berretti, cuffie, cappellini → cappello; costumi da bagno e intimo → costume; cinture, sciarpe, guanti, occhiali, gioielli, cravatte → accessorio.
- colors: 1-3 colori principali, dal più presente, tra ${keys(COLORS).join(', ')}. Usa "denim" per il jeans classico.
- pattern: una tra ${keys(PATTERNS).join(', ')}.
- seasons: stagioni in cui si indossa, tra ${keys(SEASONS).join(', ')}.
- formality: da 1 (molto casual) a 5 (molto elegante).
- styles: 1-3 stili tra ${keys(STYLES).join(', ')}.
- confidence: da 0 a 100, quanto sei sicuro di categoria e colori.
${LEVEL_RULES[settings.getLevel()]}
${segment ? `- box_2d: il riquadro del capo principale, [ymin, xmin, ymax, xmax] normalizzato da 0 a 1000.
- mask: il contorno preciso del capo principale come poligono di punti [x, y] normalizzati da 0 a 1000 rispetto all'intera immagine. Segui bene i bordi (maniche, colletto, lacci, spalline); usa almeno 40 punti. Se ci sono due scarpe, includile entrambe nel riquadro e fai il contorno della coppia. Non includere grucce, mani, letto o pavimento.
` : ''}Rispondi solo con il JSON.`;
}

function validBox(b) {
  if (!Array.isArray(b) || b.length !== 4 || !b.every(Number.isFinite)) return null;
  const [y0, x0, y1, x1] = b.map(v => Math.min(1000, Math.max(0, v)));
  return y1 > y0 && x1 > x0 ? [y0, x0, y1, x1] : null;
}

function validMask(m) {
  if (!Array.isArray(m)) return null;
  const pts = m.filter(p => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]))
    .map(p => [Math.min(1000, Math.max(0, p[0])), Math.min(1000, Math.max(0, p[1]))]);
  return pts.length >= 3 ? pts : null;
}

// Analizza un capo. imageB64 è un JPEG in base64.
// Con segment = true chiede anche il contorno del capo (per togliere lo sfondo).
export async function analyze(imageB64, { segment = false } = {}) {
  const { data: raw, model } = await generate({
    parts: [imagePart(imageB64), { text: itemPrompt(segment) }],
    schema: segment ? ITEM_SCHEMA : TAGS_SCHEMA,
  });
  const f = parseInt(raw.formality, 10);
  const c = parseInt(raw.confidence, 10);
  return {
    isClothing: raw.is_clothing !== false,
    name: str(raw.name, 80),
    category: pick(raw.category, keys(CATEGORIES), 'altro'),
    colors: pickMany(raw.colors, keys(COLORS), 3),
    pattern: pick(raw.pattern, keys(PATTERNS), 'tinta_unita'),
    seasons: pickMany(raw.seasons, keys(SEASONS), 4),
    formality: Number.isFinite(f) ? Math.min(5, Math.max(1, f)) : 2,
    styles: pickMany(raw.styles, keys(STYLES), 3),
    confidence: Number.isFinite(c) ? Math.min(100, Math.max(0, c)) : 70,
    box: validBox(raw.box_2d),
    mask: validMask(raw.mask),
    model,
  };
}

/* ---------- Ispirazioni e profilo di stile ---------- */

const INSPO_SCHEMA = {
  type: 'OBJECT',
  properties: {
    description: { type: 'STRING' },
    styles: { type: 'ARRAY', items: { type: 'STRING', enum: keys(STYLES) } },
    colors: { type: 'ARRAY', items: { type: 'STRING', enum: keys(COLORS) } },
    formality: { type: 'INTEGER' },
    pieces: { type: 'ARRAY', items: { type: 'STRING' } },
    aesthetic: { type: 'STRING' },
  },
  required: ['description', 'styles', 'colors', 'formality', 'pieces', 'aesthetic'],
};

// Nomi di stile riconoscibili (estetiche): l'AI sceglie tra questi o ne propone uno simile.
export const AESTHETICS = ['Old money', 'Clean girl', 'Coquette', 'Y2K', 'Streetwear', 'Minimal', 'Boho', 'Romantico',
  'Chic parigino', 'Preppy', 'Sporty', 'Grunge', 'Glam', 'Casual chic', 'Office', 'Vintage', 'Cottagecore', 'Mob wife', 'Scandi', 'Western'];

// Descrive il look di una foto di ispirazione (screenshot da Pinterest, Instagram...).
export async function analyzeInspiration(imageB64) {
  const { data } = await generate({
    parts: [imagePart(imageB64), { text: `Sei uno stylist. Questa è una foto di ispirazione di moda (può essere uno screenshot di Pinterest o Instagram, ignora testi e pulsanti dell'app).
Descrivi il look in JSON:
- description: 1-2 frasi in italiano sul look (capi, abbinamenti, mood).
- styles: 1-3 stili tra ${keys(STYLES).join(', ')}.
- colors: 1-4 colori principali tra ${keys(COLORS).join(', ')}.
- formality: da 1 (molto casual) a 5 (molto elegante).
- pieces: i capi chiave visibili, in italiano, brevi (es. "blazer oversize beige", "jeans a gamba larga").
- aesthetic: il nome dello stile/estetica del look, preferibilmente uno tra ${AESTHETICS.join(', ')}; se nessuno va bene, un nome breve simile (max 3 parole).
Rispondi solo con il JSON.` }],
    schema: INSPO_SCHEMA,
  });
  const f = parseInt(data.formality, 10);
  return {
    description: str(data.description, 300),
    styles: pickMany(data.styles, keys(STYLES), 3),
    colors: pickMany(data.colors, keys(COLORS), 4),
    formality: Number.isFinite(f) ? Math.min(5, Math.max(1, f)) : 3,
    pieces: (Array.isArray(data.pieces) ? data.pieces : []).map(p => str(p, 60)).filter(Boolean).slice(0, 8),
    aesthetic: niceAesthetic(data.aesthetic),
  };
}

// "old MONEY" -> "Old money"; se è uno di quelli noti usa la grafia standard.
export function niceAesthetic(v) {
  const s = str(v, 30).replace(/[#_]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  const known = AESTHETICS.find(a => a.toLowerCase() === s.toLowerCase());
  return known || s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

const PROFILE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    summary: { type: 'STRING' },
    styles: { type: 'ARRAY', items: { type: 'STRING', enum: keys(STYLES) } },
    colors: { type: 'ARRAY', items: { type: 'STRING', enum: keys(COLORS) } },
    tips: { type: 'ARRAY', items: { type: 'STRING' } },
  },
  required: ['summary', 'styles', 'colors', 'tips'],
};

// Riassume tutte le ispirazioni (e le note della persona) in un profilo di stile.
export async function buildStyleProfile(inspirations, notes) {
  const list = inspirations.map((x, i) =>
    `${i + 1}. ${x.description} | stili: ${x.styles.join(', ')} | colori: ${x.colors.join(', ')} | eleganza ${x.formality}/5 | capi: ${x.pieces.join(', ')}`).join('\n');
  const { data } = await generate({
    parts: [{ text: `Sei uno stylist personale. Ecco i look che piacciono a questa persona${notes ? ' e le sue note' : ''}.
${list || '(nessuna foto di ispirazione)'}
${notes ? `Note della persona sul suo stile: ${notes}` : ''}
Crea il suo profilo di stile in JSON:
- summary: 2-3 frasi in italiano, in seconda persona ("Ti piace..."), concrete.
- styles: 1-4 stili preferiti tra ${keys(STYLES).join(', ')}.
- colors: 2-6 colori preferiti tra ${keys(COLORS).join(', ')}.
- tips: 2-4 regole pratiche di abbinamento che rispecchiano questi gusti, brevi.
Rispondi solo con il JSON.` }],
    schema: PROFILE_SCHEMA,
    temperature: 0.4,
  });
  return {
    summary: str(data.summary, 500),
    styles: pickMany(data.styles, keys(STYLES), 4),
    colors: pickMany(data.colors, keys(COLORS), 6),
    tips: (Array.isArray(data.tips) ? data.tips : []).map(t => str(t, 140)).filter(Boolean).slice(0, 4),
  };
}

/* ---------- Outfit ---------- */

const OUTFIT_SCHEMA = {
  type: 'OBJECT',
  properties: {
    outfits: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          title: { type: 'STRING' },
          items: { type: 'ARRAY', items: { type: 'STRING' } },
          why: { type: 'STRING' },
        },
        required: ['title', 'items', 'why'],
      },
    },
    missing: { type: 'STRING' },
  },
  required: ['outfits'],
};

// Propone outfit usando SOLO i capi dell'armadio.
// wardrobe: [{ id, name, category, colors, pattern, seasons, formality, styles }]
export async function suggestOutfits({ wardrobe, occasion, season, tone, extra, profile, count = 3, avoid = [], wornOutfits = [], recentItemDays = 7 }) {
  // Codici brevi (c1, c2...) al posto degli id lunghi: l'AI li ricopia senza errori.
  const code = new Map(wardrobe.map((it, i) => [`c${i + 1}`, it.id]));
  const codeOf = new Map(wardrobe.map((it, i) => [it.id, `c${i + 1}`]));
  const lines = wardrobe.map(it =>
    `${codeOf.get(it.id)} | ${it.name || it.category} | ${it.category} | colori: ${(it.colors || []).join(', ') || '-'} | fantasia: ${it.pattern} | stagioni: ${(it.seasons || []).join(', ') || '-'} | eleganza ${it.formality}/5 | stili: ${(it.styles || []).join(', ') || '-'} | ${it.wornDays == null ? 'mai indossato' : it.wornDays === 0 ? 'indossato oggi' : `indossato ${it.wornDays} giorni fa`}`).join('\n');
  const profileText = profile && profile.summary
    ? `Profilo di stile della persona: ${profile.summary} Stili preferiti: ${profile.styles.join(', ')}. Colori preferiti: ${profile.colors.join(', ')}. Regole: ${profile.tips.join('; ')}.`
    : 'Nessun profilo di stile: scegli abbinamenti armoniosi e attuali.';
  const { data } = await generate({
    parts: [{ text: `Sei uno stylist personale. Crea ${count} outfit diversi tra loro usando SOLO i capi di questo armadio (uno per riga: id | nome | categoria | ...):
${lines}

Occasione: ${occasion}. Stagione: ${season}. Tono: ${tone}.
${extra ? `Richiesta della persona: ${extra}` : ''}
${profileText}
${wornOutfits.length ? `Completi indossati di recente (NON riproporli, nemmeno quasi uguali): ${wornOutfits.map(w => `${w.items.map(id => codeOf.get(id)).filter(Boolean).join('+')} (${w.days} giorni fa)`).join(' ; ')}` : ''}
${avoid.length ? `Evita di riproporre esattamente queste combinazioni: ${avoid.map(a => a.map(id => codeOf.get(id)).filter(Boolean).join('+')).join(' ; ')}` : ''}
Regole:
- Ogni outfit deve essere completo e indossabile: una parte sopra e una sotto (oppure un vestito o un completo), più scarpe se ce ne sono nell'armadio. Aggiungi giacca, borsa, cappello o accessori quando ha senso.
- Non mettere due capi della stessa categoria nello stesso outfit (tranne accessori).
- Gli outfit devono essere davvero diversi tra loro: cambia il capo principale, i colori e il mood da un outfit all'altro.
- La persona non vuole farsi vedere sempre con le stesse cose: evita i capi indossati negli ultimi ${recentItemDays} giorni (usali solo se non c'è alternativa o se li chiede lei) e dai precedenza ai capi mai indossati o messi da più tempo.
- Rispetta stagione, occasione e tono. Colori e fantasie devono stare bene insieme.
- items: i codici dei capi (es. "c3"), copiati dall'elenco.
- title: nome breve e accattivante in italiano (max 5 parole).
- why: 1 frase in italiano che spiega perché funziona.
- missing: se all'armadio manca qualcosa per questa occasione, suggeriscilo in 1 frase; altrimenti stringa vuota.
Rispondi solo con il JSON.` }],
    schema: OUTFIT_SCHEMA,
    temperature: 0.8,
  });
  const outfits = (Array.isArray(data.outfits) ? data.outfits : [])
    .map(o => ({
      title: str(o.title, 60) || 'Outfit',
      items: [...new Set((Array.isArray(o.items) ? o.items : [])
        .map(c => code.get(String(c).trim().toLowerCase())).filter(Boolean))],
      why: str(o.why, 240),
    }))
    .filter(o => o.items.length >= 2);
  return { outfits, missing: str(data.missing, 240) };
}

/* ---------- Negozi: novità che corrispondono al tuo stile ---------- */

const SHOP_SCHEMA = {
  type: 'OBJECT',
  properties: {
    products: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          i: { type: 'INTEGER' },
          is_product: { type: 'BOOLEAN' },
          name: { type: 'STRING' },
          category: { type: 'STRING', enum: keys(CATEGORIES) },
          aesthetic: { type: 'STRING' },
          match: { type: 'INTEGER' },
          why: { type: 'STRING' },
        },
        required: ['i', 'is_product', 'name', 'match', 'why'],
      },
    },
  },
  required: ['products'],
};

// images: [{ b64, brand, title }]. Dice quali prodotti piacerebbero alla persona.
export async function matchProducts({ images, profile, followed, wardrobe }) {
  const parts = [];
  images.forEach((im, i) => {
    parts.push({ text: `Foto ${i} · ${im.brand}${im.title ? ' · ' + im.title.slice(0, 120) : ''}` });
    parts.push(imagePart(im.b64));
  });
  const prof = profile && profile.summary ? `Profilo di stile: ${profile.summary} Stili: ${(profile.styles || []).join(', ')}. Colori: ${(profile.colors || []).join(', ')}.` : '';
  parts.push({ text: `Sei una personal shopper. Le foto sono novità pubblicate dai negozi.
${prof}
Stili/estetiche che la persona segue: ${followed.length ? followed.join(', ') : 'non indicati (usa il profilo)'}.
Cosa ha già nell'armadio (categoria: quanti): ${wardrobe || 'non noto'}.
Per OGNI foto (i = numero della foto) rispondi:
- is_product: true se mostra un capo o accessorio acquistabile (anche indossato da una modella); false per decorazioni, casa, cibo, immagini senza moda.
- name: nome breve in italiano del capo principale (max 5 parole, es. "Blazer doppiopetto beige").
- category: la categoria del capo principale.
- aesthetic: lo stile a cui appartiene (preferisci uno di quelli seguiti, se adatto).
- match: da 0 a 100, quanto piacerebbe alla persona e quanto si abbina al suo stile. Sii severa: sopra 70 solo se è proprio nel suo stile. Dai un punto in più se completa l'armadio (categoria che le manca).
- why: 1 frase breve in italiano, in seconda persona, sul perché le sta bene o cosa ci abbinerebbe.
Rispondi solo con il JSON.` });
  const { data } = await generate({ parts, schema: SHOP_SCHEMA, temperature: 0.3 });
  return (Array.isArray(data.products) ? data.products : []).map(p => ({
    i: parseInt(p.i, 10),
    isProduct: p.is_product !== false,
    name: str(p.name, 60),
    category: pick(p.category, keys(CATEGORIES), 'altro'),
    aesthetic: niceAesthetic(p.aesthetic),
    match: Math.max(0, Math.min(100, parseInt(p.match, 10) || 0)),
    why: str(p.why, 200),
  })).filter(p => Number.isFinite(p.i));
}

const PAIR_SCHEMA = {
  type: 'OBJECT',
  properties: { items: { type: 'ARRAY', items: { type: 'STRING' } }, tip: { type: 'STRING' } },
  required: ['items', 'tip'],
};

// Come abbinare un capo visto in negozio con quello che c'è già nell'armadio.
export async function pairWithWardrobe({ b64, name, wardrobe }) {
  const code = new Map(wardrobe.map((it, i) => [`c${i + 1}`, it.id]));
  const lines = wardrobe.map((it, i) => `c${i + 1} | ${it.name || it.category} | ${it.category} | colori: ${(it.colors || []).join(', ')}`).join('\n');
  const { data } = await generate({
    parts: [imagePart(b64), { text: `Sei una stylist. La persona sta pensando di comprare questo capo: ${name}.
Ecco il suo armadio (codice | nome | categoria | colori):
${lines}
Scegli 2-4 capi del SUO armadio con cui abbinarlo per un look completo (items = codici, es. "c3").
tip: 1-2 frasi in italiano, in seconda persona, su come indossarlo e per quale occasione.
Rispondi solo con il JSON.` }],
    schema: PAIR_SCHEMA,
    temperature: 0.6,
  });
  return {
    items: [...new Set((data.items || []).map(c => code.get(String(c).trim().toLowerCase())).filter(Boolean))],
    tip: str(data.tip, 300),
  };
}

const RECREATE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    pieces: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          piece: { type: 'STRING' },
          category: { type: 'STRING', enum: keys(CATEGORIES) },
          have: { type: 'ARRAY', items: { type: 'STRING' } },
          buy: { type: 'STRING' },
        },
        required: ['piece', 'category', 'have', 'buy'],
      },
    },
    tip: { type: 'STRING' },
  },
  required: ['pieces', 'tip'],
};

// Per un look di ispirazione: cosa c'è già nell'armadio e cosa manca da comprare.
export async function recreateLook({ b64, description, pieces, wardrobe }) {
  const code = new Map(wardrobe.map((it, i) => [`c${i + 1}`, it.id]));
  const lines = wardrobe.map((it, i) => `c${i + 1} | ${it.name || it.category} | ${it.category} | colori: ${(it.colors || []).join(', ')}`).join('\n');
  const { data } = await generate({
    parts: [imagePart(b64), { text: `Sei una stylist e personal shopper. La foto è un look di ispirazione che la persona vuole ricreare.
${description ? 'Descrizione del look: ' + description : ''}
${pieces && pieces.length ? 'Capi chiave: ' + pieces.join(', ') : ''}
Ecco il suo armadio (codice | nome | categoria | colori):
${lines || '(armadio vuoto)'}
Per OGNI capo o accessorio importante del look (da 3 a 6, nell'ordine: sopra, sotto, scarpe, poi il resto):
- piece: nome breve in italiano (es. "t-shirt cropped bianca").
- category: la categoria del capo.
- have: i codici dei capi del SUO armadio che lo sostituiscono bene (stesso tipo di capo e colore simile), al massimo 2; lista vuota se non ha niente di adatto. Sii onesta: non forzare abbinamenti sbagliati.
- buy: se have è vuoto, cosa cercare in negozio in 2-5 parole (es. "t-shirt cropped bianca"); altrimenti "".
tip: 1-2 frasi in italiano, in seconda persona, su come ricreare il look con quello che ha e cosa comprare per primo.
Rispondi solo con il JSON.` }],
    schema: RECREATE_SCHEMA,
    temperature: 0.3,
  });
  return {
    pieces: (Array.isArray(data.pieces) ? data.pieces : []).slice(0, 6).map(p => {
      const have = [...new Set((p.have || []).map(c => code.get(String(c).trim().toLowerCase())).filter(Boolean))].slice(0, 2);
      return {
        piece: str(p.piece, 60),
        category: pick(p.category, keys(CATEGORIES), 'altro'),
        have,
        buy: have.length ? '' : (str(p.buy, 60) || str(p.piece, 60)),
      };
    }).filter(p => p.piece),
    tip: str(data.tip, 300),
  };
}
