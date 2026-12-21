// Guardaroba · ponte (Cloudflare Worker gratuito)
// Legge per l'app le bacheche pubbliche di Pinterest e, se configurato, le pagine
// Instagram Business/Creator tramite l'API ufficiale. Risponde solo all'app.
//
// Come si installa: vedi ponte/LEGGIMI.md

// Siti da cui l'app può chiamare il ponte.
const ALLOWED_ORIGINS = [
  'https://mariofumo.github.io',
  'http://127.0.0.1:8765',
  'http://localhost:8765',
];

// Host da cui il ponte può scaricare immagini.
const IMAGE_HOSTS = [/^i\.pinimg\.com$/, /\.cdninstagram\.com$/, /\.fbcdn\.net$/];
const GRAPH = 'https://graph.facebook.com/v25.0';
const UA = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';

export default {
  async fetch(request) {
    const origin = request.headers.get('Origin') || '';
    const allowed = ALLOWED_ORIGINS.includes(origin);
    const cors = {
      'Access-Control-Allow-Origin': allowed ? origin : ALLOWED_ORIGINS[0],
      'Access-Control-Allow-Headers': 'x-ig-token, x-ig-user',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Vary': 'Origin',
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'GET') return json({ error: 'Metodo non permesso' }, 405, cors);

    const url = new URL(request.url);
    try {
      if (url.pathname === '/health') return json({ ok: true, app: 'guardaroba-ponte', version: 1 }, 200, cors);
      if (!allowed) return json({ error: 'Origine non autorizzata' }, 403, cors);
      if (url.pathname === '/pinterest') return await pinterest(url, cors);
      if (url.pathname === '/img') return await image(url, cors);
      if (url.pathname === '/instagram/account') return await igAccount(request, cors);
      if (url.pathname === '/instagram') return await igPage(request, url, cors);
      return json({ error: 'Percorso sconosciuto' }, 404, cors);
    } catch (err) {
      return json({ error: String(err && err.message || err) }, 502, cors);
    }
  },
};

function json(data, status, cors) {
  return new Response(JSON.stringify(data), { status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' } });
}

/* ---------- Pinterest: bacheca pubblica via feed RSS ---------- */

// Accetta "utente/bacheca", un link completo della bacheca o un link breve pin.it.
async function resolveBoard(input) {
  let s = String(input || '').trim();
  if (!s) throw new Error('Manca il link della bacheca');
  if (/^https?:\/\/(www\.)?pin\.it\//i.test(s)) {
    const r = await fetch(s, { redirect: 'follow', headers: { 'User-Agent': UA } });
    s = r.url;
  }
  let path = s;
  if (/^https?:\/\//i.test(s)) {
    const u = new URL(s);
    if (!/(^|\.)pinterest\.[a-z.]+$/i.test(u.hostname)) throw new Error('Non è un link di Pinterest');
    path = u.pathname;
  }
  const parts = path.replace(/\.rss$/, '').split('/').filter(Boolean);
  if (parts.length < 2) throw new Error('Serve il link di una bacheca (utente/nome-bacheca)');
  const [user, board] = parts;
  if (!/^[\w.-]{1,60}$/.test(user) || !/^[\w%.-]{1,120}$/.test(board)) throw new Error('Link della bacheca non valido');
  return { user, board };
}

const decode = s => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const tag = (xml, name) => {
  const m = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  return m ? decode(m[1].replace(/^<!\[CDATA\[|\]\]>$/g, '').trim()) : '';
};

async function pinterest(url, cors) {
  const { user, board } = await resolveBoard(url.searchParams.get('board'));
  const feed = `https://www.pinterest.com/${user}/${board}.rss`;
  const r = await fetch(feed, { headers: { 'User-Agent': UA, 'Accept': 'application/rss+xml, text/xml' }, cf: { cacheTtl: 1800 } });
  if (!r.ok) throw new Error(`Pinterest ha risposto ${r.status}: la bacheca è pubblica?`);
  const xml = await r.text();
  const title = tag(xml.split('<item>')[0], 'title');
  const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(m => {
    const it = m[1];
    const desc = tag(it, 'description');
    const img = (desc.match(/<img[^>]+src="([^"]+)"/) || [])[1] || '';
    return {
      id: tag(it, 'guid') || tag(it, 'link'),
      title: tag(it, 'title').slice(0, 200),
      link: tag(it, 'link'),
      date: tag(it, 'pubDate'),
      // Versione più grande dell'immagine (736 px di larghezza).
      image: img.replace(/\/\d+x\//, '/736x/'),
    };
  }).filter(i => i.image);
  return json({ board: `${user}/${board}`, title: title || board, items }, 200, cors);
}

/* ---------- Immagini (Pinterest, Instagram) ---------- */

async function image(url, cors) {
  const target = new URL(url.searchParams.get('url') || '');
  if (target.protocol !== 'https:' || !IMAGE_HOSTS.some(re => re.test(target.hostname))) {
    return json({ error: 'Immagine non consentita' }, 400, cors);
  }
  const r = await fetch(target.href, { headers: { 'User-Agent': UA }, cf: { cacheTtl: 86400 } });
  if (!r.ok) return json({ error: `Immagine non disponibile (${r.status})` }, 502, cors);
  return new Response(r.body, {
    status: 200,
    headers: { ...cors, 'Content-Type': r.headers.get('Content-Type') || 'image/jpeg', 'Cache-Control': 'public, max-age=86400' },
  });
}

/* ---------- Instagram: pagine Business/Creator (API ufficiale) ---------- */

async function graph(path, token) {
  const r = await fetch(`${GRAPH}/${path}${path.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`);
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.error) throw new Error((data.error && data.error.message) || `Instagram ha risposto ${r.status}`);
  return data;
}

// Trova l'account Instagram professionale collegato al token.
async function igAccount(request, cors) {
  const token = request.headers.get('x-ig-token');
  if (!token) return json({ error: 'Manca il token di Instagram' }, 400, cors);
  const data = await graph('me/accounts?fields=name,instagram_business_account{id,username}', token);
  const acc = (data.data || []).map(p => p.instagram_business_account).find(Boolean);
  if (!acc) throw new Error('Nessun account Instagram professionale collegato a una tua Pagina Facebook');
  return json({ id: acc.id, username: acc.username }, 200, cors);
}

// Ultimi post (immagini) di una pagina Instagram Business o Creator.
async function igPage(request, url, cors) {
  const token = request.headers.get('x-ig-token');
  const me = request.headers.get('x-ig-user');
  const username = (url.searchParams.get('username') || '').replace(/^@/, '').trim();
  if (!token || !me) return json({ error: 'Instagram non è configurato' }, 400, cors);
  if (!/^[\w.]{1,30}$/.test(username)) return json({ error: 'Nome della pagina non valido' }, 400, cors);
  const fields = `business_discovery.username(${username}){username,name,media.limit(24){id,media_type,media_url,thumbnail_url,permalink,caption,timestamp,children{media_type,media_url}}}`;
  const data = await graph(`${me}?fields=${encodeURIComponent(fields)}`, token);
  const bd = data.business_discovery || {};
  const items = [];
  for (const m of (bd.media && bd.media.data) || []) {
    const first = m.media_type === 'CAROUSEL_ALBUM' ? ((m.children && m.children.data) || []).find(c => c.media_type === 'IMAGE') : m;
    const img = first && (first.media_type === 'VIDEO' ? m.thumbnail_url : first.media_url);
    if (img) items.push({ id: m.id, title: (m.caption || '').slice(0, 200), link: m.permalink, date: m.timestamp, image: img });
  }
  return json({ page: bd.username || username, title: bd.name || username, items }, 200, cors);
}
