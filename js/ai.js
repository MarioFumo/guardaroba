// Riconoscimento dei capi con Gemini (piano gratuito di Google AI Studio).
import { CATEGORIES, COLORS, PATTERNS, SEASONS, STYLES, keys } from './taxonomy.js';

const API = 'https://generativelanguage.googleapis.com/v1beta';
const KEY_STORE = 'guardaroba.geminiKey';
const MODELS_STORE = 'guardaroba.geminiModels';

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

const SCHEMA = {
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
  },
  required: ['is_clothing', 'name', 'category', 'colors', 'pattern', 'seasons', 'formality', 'styles'],
};

// Senza contorno: si usa quando lo sfondo è già stato tolto (o non serve).
const SCHEMA_TAGS = { ...SCHEMA, properties: { ...SCHEMA.properties } };
delete SCHEMA_TAGS.properties.box_2d;
delete SCHEMA_TAGS.properties.mask;

const PROMPT = `Sei un esperto di moda. Nella foto c'è un capo d'abbigliamento, delle scarpe, una borsa o un accessorio.
Descrivilo in JSON:
- is_clothing: false se nella foto non c'è un capo o un accessorio.
- name: nome breve in italiano, max 5 parole, con tipo, colore e un dettaglio utile (es. "Camicia oxford azzurra", "Sneakers bianche in pelle").
- category: una tra ${keys(CATEGORIES).join(', ')}.
- colors: 1-3 colori principali, dal più presente, tra ${keys(COLORS).join(', ')}. Usa "denim" per il jeans classico.
- pattern: una tra ${keys(PATTERNS).join(', ')}.
- seasons: stagioni in cui si indossa, tra ${keys(SEASONS).join(', ')}.
- formality: da 1 (molto casual) a 5 (molto elegante).
- styles: 1-3 stili tra ${keys(STYLES).join(', ')}.
Rispondi solo con il JSON.`;

const PROMPT_SEGMENT = PROMPT.replace('Rispondi solo con il JSON.', `- box_2d: il riquadro del capo principale, [ymin, xmin, ymax, xmax] normalizzato da 0 a 1000.
- mask: il contorno preciso del capo principale come poligono di punti [x, y] normalizzati da 0 a 1000 rispetto all'intera immagine. Segui bene i bordi (maniche, colletto, lacci, spalline); usa almeno 40 punti. Se ci sono due scarpe, includile entrambe nel riquadro e fai il contorno della coppia. Non includere grucce, mani, letto o pavimento.
Rispondi solo con il JSON.`);

const pick = (v, allowed, fallback) => (allowed.includes(v) ? v : fallback);
const pickMany = (arr, allowed, max) =>
  [...new Set((Array.isArray(arr) ? arr : []).filter(v => allowed.includes(v)))].slice(0, max);

function clean(raw) {
  const f = parseInt(raw.formality, 10);
  return {
    isClothing: raw.is_clothing !== false,
    name: String(raw.name || '').trim().slice(0, 80),
    category: pick(raw.category, keys(CATEGORIES), 'altro'),
    colors: pickMany(raw.colors, keys(COLORS), 3),
    pattern: pick(raw.pattern, keys(PATTERNS), 'tinta_unita'),
    seasons: pickMany(raw.seasons, keys(SEASONS), 4),
    formality: Number.isFinite(f) ? Math.min(5, Math.max(1, f)) : 2,
    styles: pickMany(raw.styles, keys(STYLES), 3),
    box: validBox(raw.box_2d),
    mask: validMask(raw.mask),
  };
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

function parseJSON(text) {
  const m = String(text || '').match(/\{[\s\S]*\}/);
  if (!m) throw new AIError("L'AI non ha risposto in modo leggibile.", 'parse');
  return JSON.parse(m[0]);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Analizza un capo. imageB64 è un JPEG in base64.
// Con segment = true chiede anche il contorno del capo (per togliere lo sfondo).
export async function analyze(imageB64, { segment = false } = {}) {
  const key = settings.getKey();
  if (!key) throw new AIError('Manca la chiave API di Gemini.', 'nokey');
  let list = await models(key);
  let lastErr = null;

  for (let i = 0; i < list.length; i++) {
    const model = list[i];
    let waits = 0;
    for (let attempt = 0; attempt < 2; attempt++) {
      const body = {
        contents: [{ role: 'user', parts: [
          { inline_data: { mime_type: 'image/jpeg', data: imageB64 } },
          { text: segment ? PROMPT_SEGMENT : PROMPT },
        ] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json',
          // Primo tentativo: schema rigido e ragionamento minimo (più veloce).
          // Se il modello non li accetta, il secondo tentativo li toglie.
          ...(attempt === 0 ? {
            responseSchema: segment ? SCHEMA : SCHEMA_TAGS,
            thinkingConfig: { thinkingLevel: 'minimal' },
          } : {}),
        },
      };
      try {
        const json = await call(`models/${model}:generateContent`, key, body);
        const text = (json.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
        return { ...clean(parseJSON(text)), model };
      } catch (err) {
        lastErr = err;
        if (err.kind === 'key' || err.kind === 'network' || err.kind === 'nokey') throw err;
        if (err.kind === 'quota') {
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
  throw lastErr || new AIError('Analisi non riuscita.', 'unknown');
}
