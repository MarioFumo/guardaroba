// Scontorno "intelligente" fatto sul telefono, leggero e veloce anche su iPhone.
// Parte dal contorno approssimativo dell'AI (se c'è) e lo corregge guardando i colori:
// impara com'è fatto lo sfondo e com'è fatto il capo, poi decide pixel per pixel
// vicino al bordo. Senza AI usa i bordi della foto come sfondo e il centro come capo.

const WORK = 400;          // lato lungo su cui si calcola la maschera

function newCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}
const ctx2d = c => c.getContext('2d', { willReadFrequently: true });

/* ---------- Colori: da RGB a Lab (le distanze somigliano a quelle che vede l'occhio) ---------- */

const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const v = i / 255;
  LIN[i] = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}
const LW = 0.55;
const fLab = t => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);

function toLab(data, n) {
  const lab = new Float32Array(n * 3);
  for (let p = 0; p < n; p++) {
    const r = LIN[data[p * 4]], g = LIN[data[p * 4 + 1]], b = LIN[data[p * 4 + 2]];
    const x = fLab((0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047);
    const y = fLab(0.2126 * r + 0.7152 * g + 0.0722 * b);
    const z = fLab((0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883);
    lab[p * 3] = (116 * y - 16) * LW;   // la luce pesa meno del colore: le ombre non diventano sfondo
    lab[p * 3 + 1] = 500 * (x - y);
    lab[p * 3 + 2] = 200 * (y - z);
  }
  return lab;
}

/* ---------- Modelli di colore (k-means semplice) ---------- */

function kmeans(lab, idx, k) {
  if (!idx.length) return [];
  // Al massimo 3000 campioni, presi in modo uniforme.
  const step = Math.max(1, Math.floor(idx.length / 3000));
  const s = [];
  for (let i = 0; i < idx.length; i += step) s.push(idx[i]);
  k = Math.min(k, s.length);
  const C = [];
  // Partenza: punti lontani tra loro (k-means++ semplificato, deterministico).
  C.push([lab[s[0] * 3], lab[s[0] * 3 + 1], lab[s[0] * 3 + 2]]);
  const dmin = new Float32Array(s.length).fill(Infinity);
  while (C.length < k) {
    const c = C[C.length - 1];
    let best = 0, bi = 0;
    for (let i = 0; i < s.length; i++) {
      const p = s[i] * 3;
      const d = (lab[p] - c[0]) ** 2 + (lab[p + 1] - c[1]) ** 2 + (lab[p + 2] - c[2]) ** 2;
      if (d < dmin[i]) dmin[i] = d;
      if (dmin[i] > best) { best = dmin[i]; bi = i; }
    }
    if (best < 4) break;
    C.push([lab[s[bi] * 3], lab[s[bi] * 3 + 1], lab[s[bi] * 3 + 2]]);
  }
  for (let it = 0; it < 8; it++) {
    const acc = C.map(() => [0, 0, 0, 0]);
    for (const q of s) {
      const p = q * 3;
      let bd = Infinity, bj = 0;
      for (let j = 0; j < C.length; j++) {
        const d = (lab[p] - C[j][0]) ** 2 + (lab[p + 1] - C[j][1]) ** 2 + (lab[p + 2] - C[j][2]) ** 2;
        if (d < bd) { bd = d; bj = j; }
      }
      const a = acc[bj];
      a[0] += lab[p]; a[1] += lab[p + 1]; a[2] += lab[p + 2]; a[3]++;
    }
    for (let j = 0; j < C.length; j++) if (acc[j][3]) C[j] = [acc[j][0] / acc[j][3], acc[j][1] / acc[j][3], acc[j][2] / acc[j][3]];
  }
  return C;
}

function nearest(C, l, a, b) {
  let bd = Infinity;
  for (const c of C) {
    const d = (l - c[0]) ** 2 + (a - c[1]) ** 2 + (b - c[2]) ** 2;
    if (d < bd) bd = d;
  }
  return Math.sqrt(bd);
}

/* ---------- Distanza dal bordo del contorno (chamfer, due passate) ---------- */

function distance(inside, w, h, want) {
  const INF = 1e9;
  const d = new Float32Array(w * h);
  for (let p = 0; p < w * h; p++) d[p] = inside[p] === want ? INF : 0;
  const A = 1, B = 1.414;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = y * w + x;
    if (!d[p]) continue;
    let v = d[p];
    if (x > 0) v = Math.min(v, d[p - 1] + A);
    if (y > 0) {
      v = Math.min(v, d[p - w] + A);
      if (x > 0) v = Math.min(v, d[p - w - 1] + B);
      if (x < w - 1) v = Math.min(v, d[p - w + 1] + B);
    }
    d[p] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const p = y * w + x;
    if (!d[p]) continue;
    let v = d[p];
    if (x < w - 1) v = Math.min(v, d[p + 1] + A);
    if (y < h - 1) {
      v = Math.min(v, d[p + w] + A);
      if (x < w - 1) v = Math.min(v, d[p + w + 1] + B);
      if (x > 0) v = Math.min(v, d[p + w - 1] + B);
    }
    d[p] = v;
  }
  return d;
}

function boxBlur(src, w, h, r) {
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let acc = 0, n = 0;
    const row = y * w;
    for (let x = -r; x < w; x++) {
      const xa = x + r, xr = x - r - 1;
      if (xa < w) { acc += src[row + xa]; n++; }
      if (xr >= 0) { acc -= src[row + xr]; n--; }
      if (x >= 0) tmp[row + x] = acc / n;
    }
  }
  for (let x = 0; x < w; x++) {
    let acc = 0, n = 0;
    for (let y = -r; y < h; y++) {
      const ya = y + r, yr = y - r - 1;
      if (ya < h) { acc += tmp[ya * w + x]; n++; }
      if (yr >= 0) { acc -= tmp[yr * w + x]; n--; }
      if (y >= 0) out[y * w + x] = acc / n;
    }
  }
  return out;
}

// Gruppi di pixel collegati (4 vicini) con lo stesso valore di m.
function components(m, w, h, val) {
  const label = new Int32Array(w * h);
  const sizes = [0], touchBorder = [false];
  const stack = new Int32Array(w * h);
  let next = 1;
  for (let s = 0; s < w * h; s++) {
    if (label[s] || m[s] !== val) continue;
    let top = 0, size = 0, border = false;
    stack[top++] = s; label[s] = next;
    while (top) {
      const p = stack[--top];
      size++;
      const x = p % w, y = (p - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
      if (x > 0 && !label[p - 1] && m[p - 1] === val) { label[p - 1] = next; stack[top++] = p - 1; }
      if (x < w - 1 && !label[p + 1] && m[p + 1] === val) { label[p + 1] = next; stack[top++] = p + 1; }
      if (y > 0 && !label[p - w] && m[p - w] === val) { label[p - w] = next; stack[top++] = p - w; }
      if (y < h - 1 && !label[p + w] && m[p + w] === val) { label[p + w] = next; stack[top++] = p + w; }
    }
    sizes.push(size); touchBorder.push(border);
    next++;
  }
  return { label, sizes, touchBorder };
}

/* ---------- Maschera ---------- */

// src: canvas della foto. poly: punti [x, y] in pixel di src (o null).
// box: [x0, y0, x1, y1] in pixel di src (o null). Restituisce un canvas
// grande come src: bianco dove c'è il capo, trasparente dove c'è lo sfondo.
export function smartMask(src, poly = null, box = null) {
  const SW = src.width, SH = src.height;
  const k = Math.min(1, WORK / Math.max(SW, SH));
  const w = Math.max(8, Math.round(SW * k)), h = Math.max(8, Math.round(SH * k));
  const work = newCanvas(w, h);
  const wg = ctx2d(work);
  wg.drawImage(src, 0, 0, w, h);
  const n = w * h;
  const px = wg.getImageData(0, 0, w, h).data;
  const lab = toLab(px, n);
  const guide = rgbPlanes(px, n);
  const P = poly && poly.length >= 3 ? poly.map(([x, y]) => [x * k, y * k]) : null;
  const Bx = box ? box.map(v => v * k) : null;
  let r = solve(lab, guide, w, h, P, Bx);
  // Il contorno dell'AI a volte è sbagliato (soprattutto con i modelli "lite"):
  // seconda opinione col solo riquadro; dove le due versioni non sono d'accordo
  // decidono i colori imparati dalle zone su cui invece concordano.
  if (P && Bx) {
    const r2 = solve(lab, guide, w, h, null, Bx);
    if (!r) r = r2;
    else if (r2) r = solve(lab, guide, w, h, null, null, consensus(r.m, r2.m, w, h)) || r;
  }
  if (!r) return null;
  const { m } = r;

  // Bordo finale a risoluzione alta: la maschera viene "agganciata" ai bordi veri
  // della foto con il filtro guidato (niente scalini, niente bordo bucherellato).
  const HS = Math.min(1, 900 / Math.max(SW, SH));
  const HW = Math.max(8, Math.round(SW * HS)), HH = Math.max(8, Math.round(SH * HS));
  const mc = newCanvas(w, h);
  const mg = ctx2d(mc);
  const md = mg.createImageData(w, h);
  for (let p = 0; p < n; p++) { md.data[p * 4] = md.data[p * 4 + 1] = md.data[p * 4 + 2] = m[p] ? 255 : 0; md.data[p * 4 + 3] = 255; }
  mg.putImageData(md, 0, 0);
  const hc = newCanvas(HW, HH);
  const hg = ctx2d(hc);
  hg.imageSmoothingEnabled = true;
  hg.imageSmoothingQuality = 'high';
  hg.drawImage(mc, 0, 0, HW, HH);
  const hm = hg.getImageData(0, 0, HW, HH).data;
  hg.drawImage(src, 0, 0, HW, HH);
  const hn = HW * HH;
  const hguide = rgbPlanes(hg.getImageData(0, 0, HW, HH).data, hn);
  const hp = new Float32Array(hn);
  for (let p = 0; p < hn; p++) hp[p] = hm[p * 4] / 255;
  const alpha = guided(hguide, hp, HW, HH, Math.max(2, Math.round(Math.min(HW, HH) * 0.006)), 2e-4);
  const out1 = hg.createImageData(HW, HH);
  for (let p = 0; p < hn; p++) {
    const a = Math.max(0, Math.min(1, (alpha[p] - 0.25) / 0.5));
    out1.data[p * 4] = out1.data[p * 4 + 1] = out1.data[p * 4 + 2] = 255;
    out1.data[p * 4 + 3] = Math.round(a * 255);
  }
  hg.clearRect(0, 0, HW, HH);
  hg.putImageData(out1, 0, 0);
  if (HW === SW && HH === SH) return hc;
  const out = newCanvas(SW, SH);
  const og = ctx2d(out);
  og.imageSmoothingEnabled = true;
  og.imageSmoothingQuality = 'high';
  og.drawImage(hc, 0, 0, SW, SH);
  return out;
}

// Zone "sicure" dove due maschere concordano (un po' ristrette), il resto da decidere.
function consensus(A, B, w, h) {
  const n = w * h;
  const fg = new Float32Array(n), bg = new Float32Array(n);
  for (let p = 0; p < n; p++) { fg[p] = A[p] && B[p] ? 1 : 0; bg[p] = !A[p] && !B[p] ? 1 : 0; }
  const r = Math.max(1, Math.round(Math.min(w, h) * 0.006));
  const fe = boxBlur(fg, w, h, r), be = boxBlur(bg, w, h, r);
  const state = new Uint8Array(n), prior = new Float32Array(n);
  for (let p = 0; p < n; p++) {
    if (fe[p] > 0.999) { state[p] = 1; prior[p] = 1; }
    else if (be[p] > 0.999) { state[p] = 2; prior[p] = 0.001; }
    else prior[p] = A[p] || B[p] ? 0.5 : 0.3;
  }
  return { state, prior };
}

// Calcola la maschera sulla versione piccola (poly e box già in quella scala).
function solve(lab, guide, w, h, poly, box, preset = null) {
  const n = w * h;
  const minSide = Math.min(w, h);

  // Mappa a priori: 1 = sicuramente capo, 0 = sicuramente sfondo, 0.5 = da decidere.
  const prior = new Float32Array(n).fill(0.5);
  const state = new Uint8Array(n);        // 0 = da decidere, 1 = capo sicuro, 2 = sfondo sicuro
  const usePoly = !!poly || !!preset;
  let band = 0;
  if (preset) {
    state.set(preset.state);
    prior.set(preset.prior);
  } else if (poly) {
    const pc = newCanvas(w, h);
    const pg = ctx2d(pc);
    pg.fillStyle = '#fff';
    pg.beginPath();
    poly.forEach(([x, y], i) => (i ? pg.lineTo(x, y) : pg.moveTo(x, y)));
    pg.closePath();
    pg.fill();
    const pd = pg.getImageData(0, 0, w, h).data;
    const inside = new Uint8Array(n);
    for (let p = 0; p < n; p++) inside[p] = pd[p * 4 + 3] > 127 ? 1 : 0;
    const dIn = distance(inside, w, h, 1);   // dentro: distanza dal bordo
    const dOut = distance(inside, w, h, 0);  // fuori: distanza dal bordo
    band = Math.max(6, minSide * 0.07);
    // Il contorno dell'AI è solo un suggerimento: può tagliare una manica o
    // includere un pezzo di muro. Il riquadro invece è affidabile: fuori è sfondo.
    const edge = Math.max(3, Math.round(minSide * 0.03));
    const [bx0, by0, bx1, by1] = box || [-1e9, -1e9, 1e9, 1e9];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const p = y * w + x;
      if (x < bx0 - edge || x > bx1 + edge || y < by0 - edge || y > by1 + edge) { state[p] = 2; prior[p] = 0; continue; }
      const sd = inside[p] ? dIn[p] : -dOut[p];
      prior[p] = box ? 0.3 + 0.55 / (1 + Math.exp(-sd / (band * 0.5))) : 1 / (1 + Math.exp(-sd / (band * 0.35)));
      if (sd > band * (box ? 2 : 1)) state[p] = 1;
      else if (!box && sd < -band * 1.4) state[p] = 2;
    }
  } else {
    const [bx0, by0, bx1, by1] = box || [0, 0, w, h];
    const bw = bx1 - bx0, bh = by1 - by0;
    const cx = (bx0 + bx1) / 2, cy = (by0 + by1) / 2;
    const edge = Math.max(3, Math.round(minSide * 0.03));
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const p = y * w + x;
      const outBox = box && (x < bx0 - edge || x > bx1 + edge || y < by0 - edge || y > by1 + edge);
      if (outBox || x < edge || y < edge || x >= w - edge || y >= h - edge) { state[p] = 2; prior[p] = 0; continue; }
      const ex = (x - cx) / (bw / 2), ey = (y - cy) / (bh / 2);
      const r = ex * ex + ey * ey;
      if (r < 0.06) state[p] = 1;
      prior[p] = box ? Math.max(0.15, Math.min(0.85, 0.85 - 0.5 * r)) : Math.max(0.2, Math.min(0.7, 0.7 - 0.4 * r));
    }
  }

  // Campioni per i modelli di colore.
  const fgIdx = [], bgIdx = [], bgNear = [];
  for (let p = 0; p < n; p++) {
    if (state[p] === 1) fgIdx.push(p);
    else if (state[p] === 2) { bgIdx.push(p); if (prior[p] > 0.002) bgNear.push(p); }
  }
  if (!fgIdx.length) for (let p = 0; p < n; p++) if (prior[p] >= 0.5) fgIdx.push(p);
  let Bm = kmeans(lab, bgNear.length > 200 ? bgNear.concat(bgIdx.filter((_, i) => i % 4 === 0)) : bgIdx, 7);
  let F;
  if (usePoly) {
    // Dentro il contorno dell'AI possono esserci pezzi di sfondo: se un pixel ha
    // proprio il colore dello sfondo non lo si considera "sicuramente capo".
    const clean = [];
    for (const p of fgIdx) {
      if (nearest(Bm, lab[p * 3], lab[p * 3 + 1], lab[p * 3 + 2]) < 7) state[p] = 0;
      else clean.push(p);
    }
    F = kmeans(lab, clean.length > 100 ? clean : fgIdx, 6);
    // Piccoli dettagli dello sfondo con i colori del capo (es. la scritta sulla gruccia)
    // non devono far sparire le stesse tinte dal capo.
    const sh = shares(lab, bgIdx, Bm);
    const kept = Bm.filter((c, j) => sh[j] >= 0.03 || nearest(F, c[0], c[1], c[2]) > 12);
    if (kept.length) Bm = kept;
  } else {
    // Senza contorno dell'AI il centro può contenere sfondo (es. tra le gambe dei pantaloni)
    // e i bordi possono contenere il capo (una manica che esce dalla foto): si separano.
    const sh = shares(lab, bgIdx, Bm);
    const main = Bm.filter((c, j) => sh[j] >= 0.12);
    const B0 = main.length ? main : Bm;
    const seeds = fgIdx.filter(p => nearest(B0, lab[p * 3], lab[p * 3 + 1], lab[p * 3 + 2]) > 14);
    F = kmeans(lab, seeds.length > 100 ? seeds : fgIdx, 6);
    const kept = Bm.filter((c, j) => sh[j] >= 0.12 || nearest(F, c[0], c[1], c[2]) > 12);
    if (kept.length) Bm = kept;
    for (const p of fgIdx) if (nearest(Bm, lab[p * 3], lab[p * 3 + 1], lab[p * 3 + 2]) < 8) state[p] = 0;
  }
  if (!F.length || !Bm.length) return null;

  // Probabilità "è capo" per ogni pixel; due giri: il secondo impara dai risultati del primo.
  let prob = new Float32Array(n);
  const rounds = usePoly ? 2 : 3;
  const gr = Math.max(2, Math.round(minSide * 0.015));
  for (let round = 0; round < rounds; round++) {
    const logit = new Float32Array(n);
    for (let p = 0; p < n; p++) {
      if (state[p] === 1) { logit[p] = 6; continue; }
      if (state[p] === 2) { logit[p] = -6; continue; }
      const l = lab[p * 3], a = lab[p * 3 + 1], b = lab[p * 3 + 2];
      const dF = nearest(F, l, a, b), dB = nearest(Bm, l, a, b);
      const color = (dB - dF) / (dB + dF + 1e-3);            // da -1 (sfondo) a +1 (capo)
      const pr = Math.min(0.98, Math.max(0.02, prior[p]));
      logit[p] = 5 * color + (usePoly ? 1.2 : 0.8) * Math.log(pr / (1 - pr));
    }
    // I pixel vicini dello stesso colore stanno dalla stessa parte; ci si ferma ai bordi
    // veri della foto (filtro guidato), non alle ombre o alle pieghe del tessuto.
    for (let p = 0; p < n; p++) prob[p] = state[p] ? (state[p] === 1 ? 1 : 0) : 1 / (1 + Math.exp(-logit[p]));
    for (let it = 0; it < 3; it++) {
      const sm = guided(guide, prob, w, h, gr, 0.004);
      for (let p = 0; p < n; p++) {
        if (state[p]) continue;
        prob[p] = 1 / (1 + Math.exp(-(0.6 * logit[p] + 9 * (sm[p] - 0.5))));
      }
    }
    if (round < rounds - 1) {
      const f2 = [], b2 = [];
      for (let p = 0; p < n; p++) {
        if (prob[p] > 0.85) f2.push(p);
        else if (prob[p] < 0.15 && (state[p] === 0 || p % 3 === 0)) b2.push(p);
      }
      if (f2.length > 50) F = kmeans(lab, f2, 6);
      if (b2.length > 50) Bm = kmeans(lab, b2, 7);
    }
  }

  // Pulizia: solo le parti grandi del capo, buchi piccoli riempiti.
  let m = new Uint8Array(n);
  for (let p = 0; p < n; p++) m[p] = prob[p] >= 0.5 ? 1 : 0;
  // Toglie i fili sottili (gruccia, ombre) e arrotonda i bordi seghettati.
  m = open(m, w, h, Math.max(1, Math.round(minSide * 0.008)));
  const fgc = components(m, w, h, 1);
  const biggest = Math.max(0, ...fgc.sizes);
  if (!biggest || biggest < n * 0.02) return null;
  const keep = fgc.sizes.map(s => s >= biggest * 0.08);
  if (usePoly) {
    // Con l'AI: tieni solo le parti che toccano la zona "sicuramente capo".
    const touches = new Uint8Array(fgc.sizes.length);
    for (let p = 0; p < n; p++) if (state[p] === 1 && fgc.label[p]) touches[fgc.label[p]] = 1;
    if (touches.some(Boolean)) for (let i = 1; i < keep.length; i++) keep[i] = keep[i] && touches[i] === 1;
  }
  for (let p = 0; p < n; p++) if (m[p] && !keep[fgc.label[p]]) { m[p] = 0; prob[p] = Math.min(prob[p], 0.2); }
  const bgc = components(m, w, h, 0);
  for (let p = 0; p < n; p++) {
    const L = bgc.label[p];
    if (L && !bgc.touchBorder[L] && bgc.sizes[L] < n * 0.012) { m[p] = 1; prob[p] = Math.max(prob[p], 0.8); }
  }

  return { m, prob, F, Bm, lab };
}

// Apertura morfologica (erosione poi dilatazione) con un quadrato di lato 2r+1.
function open(m, w, h, r) {
  const f = new Float32Array(m.length);
  for (let p = 0; p < m.length; p++) f[p] = m[p];
  const er = boxBlur(f, w, h, r);
  const e = new Float32Array(m.length);
  for (let p = 0; p < m.length; p++) e[p] = er[p] > 0.999 ? 1 : 0;
  const di = boxBlur(e, w, h, r);
  const out = new Uint8Array(m.length);
  for (let p = 0; p < m.length; p++) out[p] = di[p] > 0.001 ? 1 : 0;
  return out;
}

/* ---------- Filtro guidato a colori (He et al.): liscia seguendo i bordi della foto ---------- */

// I: [R, G, B] Float32Array 0-1, p: Float32Array. r: raggio, eps: regolarizzazione.
function guided(I, p, w, h, r, eps) {
  const n = w * h;
  const [R, G, B] = I;
  const bx = a => boxBlur(a, w, h, r);
  const mul = (a, b) => { const o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = a[i] * b[i]; return o; };
  const mR = bx(R), mG = bx(G), mB = bx(B), mP = bx(p);
  const mRp = bx(mul(R, p)), mGp = bx(mul(G, p)), mBp = bx(mul(B, p));
  const vRR = bx(mul(R, R)), vRG = bx(mul(R, G)), vRB = bx(mul(R, B));
  const vGG = bx(mul(G, G)), vGB = bx(mul(G, B)), vBB = bx(mul(B, B));
  const aR = new Float32Array(n), aG = new Float32Array(n), aB = new Float32Array(n), bb = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const cr = mRp[i] - mR[i] * mP[i], cg = mGp[i] - mG[i] * mP[i], cb = mBp[i] - mB[i] * mP[i];
    const rr = vRR[i] - mR[i] * mR[i] + eps, rg = vRG[i] - mR[i] * mG[i], rb = vRB[i] - mR[i] * mB[i];
    const gg = vGG[i] - mG[i] * mG[i] + eps, gb = vGB[i] - mG[i] * mB[i], b2 = vBB[i] - mB[i] * mB[i] + eps;
    // Inversa della matrice 3x3 simmetrica.
    const i00 = gg * b2 - gb * gb, i01 = gb * rb - rg * b2, i02 = rg * gb - gg * rb;
    const i11 = rr * b2 - rb * rb, i12 = rb * rg - rr * gb, i22 = rr * gg - rg * rg;
    const det = rr * i00 + rg * i01 + rb * i02;
    const ar = (i00 * cr + i01 * cg + i02 * cb) / det;
    const ag = (i01 * cr + i11 * cg + i12 * cb) / det;
    const ab = (i02 * cr + i12 * cg + i22 * cb) / det;
    aR[i] = ar; aG[i] = ag; aB[i] = ab;
    bb[i] = mP[i] - ar * mR[i] - ag * mG[i] - ab * mB[i];
  }
  const qR = bx(aR), qG = bx(aG), qB = bx(aB), qb = bx(bb);
  const q = new Float32Array(n);
  for (let i = 0; i < n; i++) q[i] = qR[i] * R[i] + qG[i] * G[i] + qB[i] * B[i] + qb[i];
  return q;
}

function rgbPlanes(data, n) {
  const R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n);
  for (let p = 0; p < n; p++) { R[p] = data[p * 4] / 255; G[p] = data[p * 4 + 1] / 255; B[p] = data[p * 4 + 2] / 255; }
  return [R, G, B];
}

// Quota di campioni che cade in ciascun gruppo di colori.
function shares(lab, idx, C) {
  const counts = new Array(C.length).fill(0);
  let tot = 0;
  for (let i = 0; i < idx.length; i += 3) {
    const p = idx[i];
    let bd = Infinity, bj = 0;
    for (let j = 0; j < C.length; j++) {
      const c = C[j];
      const d = (lab[p * 3] - c[0]) ** 2 + (lab[p * 3 + 1] - c[1]) ** 2 + (lab[p * 3 + 2] - c[2]) ** 2;
      if (d < bd) { bd = d; bj = j; }
    }
    counts[bj]++; tot++;
  }
  return counts.map(c => c / (tot || 1));
}
