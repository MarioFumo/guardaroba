// Temi di colore: ogni tema cambia colori, sfumature, sfondo e le emoji dell'app.
// Il tema scelto resta salvato sul telefono; index.html lo applica subito all'avvio
// (così non si vede il rosa per un attimo prima del colore scelto).
import { el } from './ui.js';

const KEY = 'guardaroba.theme';
const CSS_KEY = 'guardaroba.themeCss';

// bg, bg2: sfondo · ink, muted: testo · tile, line, sheet: superfici
// accent, accent2: colore principale · alt, alt2, altInk: secondo colore
// grad, hero: sfumature (3 colori) · heart, spark: emoji del tema
export const THEMES = [
  { k: 'rosa', name: 'Rosa', heart: '💖', spark: '✨',
    bg: '#fff6fa', bg2: '#fdf1ff', ink: '#4a2141', muted: '#a3708f', tile: '#fff0f6', line: '#ffd9ea', sheet: '#fffafc',
    accent: '#ff4f9a', accent2: '#ffe3f0', alt: '#b97bff', alt2: '#f1e6ff', altInk: '#8a4ee0',
    grad: ['#ff86b8', '#ff4f9a', '#c278ff'], hero: ['#ffd6e8', '#f3ddff', '#ffe9d6'] },
  { k: 'lavanda', name: 'Lavanda', heart: '💜', spark: '🔮',
    bg: '#f9f6ff', bg2: '#f1f0ff', ink: '#3b2a5c', muted: '#8b7aa8', tile: '#f2ecff', line: '#e3d8ff', sheet: '#fcfaff',
    accent: '#8c5cf0', accent2: '#ece3ff', alt: '#ff7ab8', alt2: '#ffe6f2', altInk: '#c2407e',
    grad: ['#b48cff', '#8c5cf0', '#5b8cff'], hero: ['#e9ddff', '#dde8ff', '#ffe3f1'] },
  { k: 'menta', name: 'Menta', heart: '💚', spark: '🌿',
    bg: '#f3fbf7', bg2: '#eef8fb', ink: '#1f3d33', muted: '#6f978a', tile: '#e7f7f0', line: '#c9eedd', sheet: '#f8fdfb',
    accent: '#14a072', accent2: '#daf5ea', alt: '#3fa9d6', alt2: '#e2f4fb', altInk: '#1f7fa3',
    grad: ['#6fdcb0', '#14a072', '#3fa9d6'], hero: ['#d4f5e6', '#dff1fb', '#f6f7d8'] },
  { k: 'pesca', name: 'Pesca', heart: '🧡', spark: '🌸',
    bg: '#fff7f2', bg2: '#fff1f1', ink: '#4d2a1f', muted: '#b07c66', tile: '#ffefe5', line: '#ffd9c4', sheet: '#fffaf7',
    accent: '#f0662f', accent2: '#ffe5d8', alt: '#ff7f98', alt2: '#ffe6ea', altInk: '#d14a63',
    grad: ['#ffb27a', '#f0662f', '#ff7aa2'], hero: ['#ffe2cf', '#ffe0e8', '#fff1cc'] },
  { k: 'cielo', name: 'Cielo', heart: '💙', spark: '🦋',
    bg: '#f4f9ff', bg2: '#f2f1ff', ink: '#1e3350', muted: '#7390b3', tile: '#e9f2ff', line: '#cfe2ff', sheet: '#f9fbff',
    accent: '#2f7fe0', accent2: '#dfeaff', alt: '#7a8cff', alt2: '#e8eaff', altInk: '#4b5bd1',
    grad: ['#74c0ff', '#2f7fe0', '#7a6cff'], hero: ['#d9ecff', '#e4e2ff', '#dff7f5'] },
  { k: 'ciliegia', name: 'Ciliegia', heart: '❤️', spark: '🍒',
    bg: '#fff6f6', bg2: '#fff2ee', ink: '#4a1a22', muted: '#b06d78', tile: '#ffeef0', line: '#ffd3d9', sheet: '#fffafa',
    accent: '#e0284a', accent2: '#ffe0e5', alt: '#ff7a5c', alt2: '#ffe8e1', altInk: '#c4442a',
    grad: ['#ff6b81', '#e0284a', '#b31d5a'], hero: ['#ffd9de', '#ffe6dc', '#fff0e0'] },
  { k: 'nude', name: 'Nude', heart: '🤎', spark: '✨',
    bg: '#fbf7f3', bg2: '#f8f1ee', ink: '#3d2e25', muted: '#9b8577', tile: '#f5ede6', line: '#eadbcf', sheet: '#fdfbf9',
    accent: '#b07650', accent2: '#f3e6dc', alt: '#c48f8f', alt2: '#f5e8e8', altInk: '#9a6262',
    grad: ['#dcb393', '#b07650', '#a8746f'], hero: ['#f3e4d7', '#f1e3e3', '#f6efe0'] },
];

const byKey = k => THEMES.find(t => t.k === k) || THEMES[0];
let current = byKey((() => { try { return localStorage.getItem(KEY); } catch { return null; } })());

export const theme = () => current;
// Emoji del tema, per testi e avvisi: emo('heart') → 💖 / 💜 / …
export const emo = kind => (kind === 'heart' ? current.heart : current.spark);

const hexRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)).join(', ');

// Cuoricini e stelline dello sfondo, nei colori del tema.
function sprinkles(t) {
  const a = t.accent.replace('#', '%23'), b = t.alt.replace('#', '%23');
  return `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cg fill='${a}' fill-opacity='.10'%3E%3Cpath d='M30 38c-6-4-10-8-10-13a5 5 0 0 1 10-2 5 5 0 0 1 10 2c0 5-4 9-10 13z'/%3E%3Cpath d='M118 112c-5-3-8-6-8-10a4 4 0 0 1 8-2 4 4 0 0 1 8 2c0 4-3 7-8 10z'/%3E%3C/g%3E%3Cg fill='${b}' fill-opacity='.16'%3E%3Cpath d='M120 22l3 8 8 3-8 3-3 8-3-8-8-3 8-3z'/%3E%3Cpath d='M40 120l2 5 5 2-5 2-2 5-2-5-5-2 5-2z'/%3E%3Cpath d='M86 70l1.5 4 4 1.5-4 1.5-1.5 4-1.5-4-4-1.5 4-1.5z'/%3E%3C/g%3E%3C/svg%3E")`;
}

function cssFor(t) {
  const v = {
    '--bg': t.bg, '--bg-2': t.bg2, '--ink': t.ink, '--muted': t.muted, '--tile': t.tile, '--line': t.line, '--sheet': t.sheet,
    '--accent': t.accent, '--accent-2': t.accent2, '--lilac': t.alt, '--lilac-2': t.alt2, '--lilac-ink': t.altInk,
    '--accent-rgb': hexRgb(t.accent),
    '--grad': `linear-gradient(135deg, ${t.grad[0]} 0%, ${t.grad[1]} 45%, ${t.grad[2]} 100%)`,
    '--hero': `linear-gradient(140deg, ${t.hero[0]} 0%, ${t.hero[1]} 50%, ${t.hero[2]} 100%)`,
    '--sprinkles': sprinkles(t),
    '--emo-h': `"${t.heart}"`, '--emo-s': `"${t.spark}"`,
  };
  return Object.entries(v).map(([k, x]) => `${k}:${x}`).join(';');
}

function apply(t) {
  const css = cssFor(t);
  document.documentElement.style.cssText = css;
  document.documentElement.dataset.theme = t.k;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = t.bg;
  try {
    localStorage.setItem(KEY, t.k);
    localStorage.setItem(CSS_KEY, css);
  } catch { /* ignora */ }
}

export function setTheme(k) {
  current = byKey(k);
  apply(current);
  document.dispatchEvent(new CustomEvent('themechange', { detail: current }));
}

// All'avvio: riapplica (aggiorna anche il CSS salvato se i colori sono cambiati).
export function initTheme() { apply(current); }
initTheme();

// Piccola emoji che cambia da sola con il tema (per bottoni e titoli).
export const spark = () => el('span', { class: 'emo-s', 'aria-hidden': 'true' });
export const heart = () => el('span', { class: 'emo-h', 'aria-hidden': 'true' });

// Selettore nelle Impostazioni.
export function renderThemePicker(box) {
  const draw = () => box.replaceChildren(...THEMES.map(t => el('button', {
    class: 'theme-sw', type: 'button', 'aria-pressed': String(t.k === current.k), 'aria-label': `Tema ${t.name}`,
    onclick: () => { setTheme(t.k); draw(); },
  }, [
    el('span', { class: 'theme-dot', style: `background:linear-gradient(135deg, ${t.grad[0]}, ${t.grad[1]} 55%, ${t.grad[2]})`, text: t.heart }),
    el('span', { class: 'theme-name', text: `${t.name} ${t.spark}` }),
  ])));
  draw();
}

// Il selettore si ridisegna ogni volta che si aprono le Impostazioni.
const box = document.getElementById('s-theme');
if (box) {
  renderThemePicker(box);
  document.getElementById('btn-settings')?.addEventListener('click', () => renderThemePicker(box));
}
