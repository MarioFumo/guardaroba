// Tasto indietro anche tra le "pillole" (Crea look / Componi / Salvati / Diario,
// Per te / Desideri): ogni cambio aggiunge un passo alla cronologia.
export function pushPill(key, value) {
  try {
    const s = history.state || {};
    history.pushState({ ...s, [key]: value, pillDepth: (s.pillDepth || 0) + 1 }, '');
  } catch { /* ignora */ }
}

// Al tasto indietro richiama fn con la pillola da mostrare (def se non ce n'è).
export function onPillBack(key, def, fn) {
  window.addEventListener('popstate', e => fn((e.state && e.state[key]) || def));
}

// Tocco su "Armadio": torna indietro di tutti i passi fatti nella schermata
// (pillole comprese), così poi il tasto indietro esce dall'app come prima.
document.querySelector('.tab[data-view="closet"]')?.addEventListener('click', e => {
  const s = history.state;
  if (s && s.pushed && !s.sheet && s.pillDepth) {
    e.stopImmediatePropagation();
    history.go(-1 - s.pillDepth);
  }
}, true);
