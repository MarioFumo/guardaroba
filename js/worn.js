// Diario "Indossato": cosa hai messo e quando. Serve per non ripetere i look.
import { meta, newId } from './db.js';

const KEY = 'wornLog';
const DAY = 86400e3;
let log = null;                     // [{ id, date, items, title }], dal più recente

export const sig = ids => [...ids].sort().join('+');

export async function load() {
  if (log) return log;
  try { log = (await meta.get(KEY)) || []; } catch { log = []; }
  if (!Array.isArray(log)) log = [];
  log.sort((a, b) => b.date - a.date);
  return log;
}

export function all() { return log || []; }

async function save() { await meta.set(KEY, log); }

export async function add({ items, title }) {
  await load();
  const rec = { id: newId(), date: Date.now(), items: [...items], title: title || '' };
  log.unshift(rec);
  await save();
  return rec;
}

export async function remove(id) {
  await load();
  log = log.filter(r => r.id !== id);
  await save();
}

export async function replaceAll(list) {
  log = (Array.isArray(list) ? list : []).filter(r => r && r.id && Array.isArray(r.items) && r.date);
  log.sort((a, b) => b.date - a.date);
  await save();
}

// Quando è stato indossato l'ultima volta questo completo esatto (o null).
export function outfitLast(ids) {
  const s = sig(ids);
  const hit = all().find(r => sig(r.items) === s);
  return hit ? hit.date : null;
}

export function wornToday(ids) {
  const d = outfitLast(ids);
  return d != null && sameDay(d, Date.now());
}

// Ultima volta e numero di volte per ogni capo.
export function itemStats() {
  const m = new Map();
  for (const r of all()) {
    for (const id of r.items) {
      const s = m.get(id);
      if (s) s.count++;
      else m.set(id, { last: r.date, count: 1 });
    }
  }
  return m;
}

export function daysSince(ts) {
  const start = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); };
  return Math.round((start(Date.now()) - start(ts)) / DAY);
}

function sameDay(a, b) { return daysSince(a) === daysSince(b); }

// "oggi", "ieri", "6g", "1m", "2a"
export function ago(ts) {
  const d = daysSince(ts);
  if (d <= 0) return 'oggi';
  if (d === 1) return 'ieri';
  if (d < 30) return `${d}g fa`;
  if (d < 365) return `${Math.floor(d / 30)}m fa`;
  return `${Math.floor(d / 365)}a fa`;
}

// Versione corta per le etichette sulle foto.
export function short(ts) {
  const d = daysSince(ts);
  if (d <= 0) return 'oggi';
  if (d < 30) return `${d}g`;
  if (d < 365) return `${Math.floor(d / 30)}m`;
  return `${Math.floor(d / 365)}a`;
}

export function dayLabel(ts) {
  const d = daysSince(ts);
  if (d === 0) return 'Oggi';
  if (d === 1) return 'Ieri';
  const s = new Date(ts).toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long', year: d > 300 ? 'numeric' : undefined });
  return s.charAt(0).toUpperCase() + s.slice(1);
}
