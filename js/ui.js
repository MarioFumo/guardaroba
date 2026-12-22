// Pezzi d'interfaccia condivisi tra le schermate.
export const $ = id => document.getElementById(id);

/* ---------- Utilità interfaccia ---------- */

let toastTimer;
export function toast(msg, ms = 3200) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

export function el(tag, attrs = {}, children = []) {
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

export function swatch(hex) {
  const d = el('span', { class: 'dot' });
  d.style.background = hex;
  return d;
}

// Dialog di conferma (alert/confirm non sono affidabili nelle app installate).
export function ask(title, text, yesLabel = 'Conferma', danger = true, noLabel = 'Annulla') {
  return new Promise(resolve => {
    const d = $('dialog');
    $('dlg-title').textContent = title;
    $('dlg-text').textContent = text;
    const yes = $('dlg-yes'), no = $('dlg-no');
    yes.textContent = yesLabel;
    no.textContent = noLabel;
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

export const stack = [];
let skipGuard = false;
export const guards = new Map(); // foglio -> funzione che può bloccare la chiusura

export function openSheet(sheet) {
  sheet.hidden = false;
  stack.push(sheet);
  document.body.classList.add('locked');
  // Tiene anche la schermata attuale, così il tasto indietro sa dove tornare.
  history.pushState({ ...(history.state || {}), sheet: stack.length }, '');
}

export function hideTop() {
  const s = stack.pop();
  if (s) s.hidden = true;
  if (!stack.length) document.body.classList.remove('locked');
}

export async function requestClose() {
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
    history.pushState({ ...(history.state || {}), sheet: stack.length }, '');
    return;
  }
  hideTop();
});

document.addEventListener('click', e => {
  if (e.target.closest('[data-close]')) { e.preventDefault(); requestClose(); return; }
  // Tocco sullo sfondo scuro di un foglio piccolo: chiude.
  if (e.target.classList?.contains('sheet-wrap') && e.target.id !== 'dialog') requestClose();
});

export function chip(text, pressed, onclick, dotHex) {
  return el('button', { class: 'chip', 'aria-pressed': pressed ? 'true' : 'false', onclick, type: 'button' },
    [dotHex ? swatch(dotHex) : null, document.createTextNode(text)]);
}

