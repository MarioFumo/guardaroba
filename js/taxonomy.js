// Vocabolario dei capi. Le chiavi (a sinistra) sono quelle salvate e usate dall'AI:
// non cambiarle, o i capi già salvati perderebbero l'etichetta.

export const CATEGORIES = [
  ['top', 'Top e t-shirt'],
  ['camicia', 'Camicie'],
  ['maglione', 'Maglioni e felpe'],
  ['giacca', 'Giacche e cappotti'],
  ['pantaloni', 'Pantaloni'],
  ['jeans', 'Jeans'],
  ['shorts', 'Shorts'],
  ['gonna', 'Gonne'],
  ['vestito', 'Vestiti'],
  ['completo', 'Tute e completi'],
  ['scarpe', 'Scarpe'],
  ['borsa', 'Borse'],
  ['cappello', 'Cappelli'],
  ['costume', 'Costumi e intimo'],
  ['accessorio', 'Accessori'],
  ['altro', 'Altro'],
];

export const COLORS = [
  ['nero', 'Nero', '#111111'],
  ['bianco', 'Bianco', '#ffffff'],
  ['grigio', 'Grigio', '#9a9a9a'],
  ['beige', 'Beige', '#d8c3a5'],
  ['marrone', 'Marrone', '#7a4e2d'],
  ['blu_navy', 'Blu navy', '#1f2a44'],
  ['blu', 'Blu', '#2456c8'],
  ['azzurro', 'Azzurro', '#8ec5f0'],
  ['denim', 'Denim', '#4a6f97'],
  ['verde', 'Verde', '#2e8b57'],
  ['verde_oliva', 'Verde oliva', '#6b6b2a'],
  ['rosso', 'Rosso', '#d32f2f'],
  ['bordeaux', 'Bordeaux', '#6d1a2b'],
  ['rosa', 'Rosa', '#f4a6c0'],
  ['viola', 'Viola', '#7b4fa3'],
  ['giallo', 'Giallo', '#f2c230'],
  ['arancione', 'Arancione', '#f07b22'],
  ['oro', 'Oro', '#c9a44c'],
  ['argento', 'Argento', '#c0c4c8'],
  ['multicolore', 'Multicolore', 'conic-gradient(#e53935,#fbc02d,#43a047,#1e88e5,#8e24aa,#e53935)'],
];

export const PATTERNS = [
  ['tinta_unita', 'Tinta unita'],
  ['righe', 'Righe'],
  ['quadri', 'Quadri'],
  ['pois', 'Pois'],
  ['fiori', 'Fiori'],
  ['stampa', 'Stampa / grafica'],
  ['animalier', 'Animalier'],
  ['altro', 'Altra fantasia'],
];

export const SEASONS = [
  ['primavera', 'Primavera'],
  ['estate', 'Estate'],
  ['autunno', 'Autunno'],
  ['inverno', 'Inverno'],
];

export const STYLES = [
  ['casual', 'Casual'],
  ['elegante', 'Elegante'],
  ['sportivo', 'Sportivo'],
  ['streetwear', 'Streetwear'],
  ['classico', 'Classico'],
  ['minimal', 'Minimal'],
  ['business', 'Business'],
  ['boho', 'Boho'],
  ['vintage', 'Vintage'],
  ['romantico', 'Romantico'],
];

// Quanto l'AI deve "osare" nel riconoscere i capi.
export const AI_LEVELS = [
  ['prudente', 'Prudente', 'Se ha dubbi lascia "Altro" e segna il capo da rivedere.', 80],
  ['equilibrata', 'Equilibrata', 'Sceglie la risposta più probabile; segna da rivedere solo i casi incerti.', 55],
  ['decisa', 'Decisa', 'Indovina sempre tutto, anche quando la foto non è chiarissima.', 0],
];

// Occasioni per il generatore di outfit.
export const OCCASIONS = [
  ['casual', 'Tutti i giorni'],
  ['lavoro', 'Lavoro / ufficio'],
  ['cena', 'Cena fuori'],
  ['aperitivo', 'Aperitivo'],
  ['appuntamento', 'Appuntamento'],
  ['festa', 'Festa / serata'],
  ['cerimonia', 'Cerimonia'],
  ['sport', 'Sport / palestra'],
  ['viaggio', 'Viaggio'],
  ['casa', 'Relax a casa'],
];

export const TONES = [
  ['casual', 'Più casual'],
  ['normale', 'Normale'],
  ['elegante', 'Più elegante'],
];

export function currentSeason(d = new Date()) {
  const m = d.getMonth() + 1;
  if (m === 12 || m <= 2) return 'inverno';
  if (m <= 5) return 'primavera';
  if (m <= 8) return 'estate';
  return 'autunno';
}

export const FORMALITY = ['', 'Molto casual', 'Casual', 'Smart casual', 'Elegante', 'Molto elegante'];

export const keys = list => list.map(x => x[0]);
export const label = (list, key) => (list.find(x => x[0] === key) || [key, key])[1];
