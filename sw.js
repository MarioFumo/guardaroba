// Service worker: l'app si apre anche offline e il modello di scontorno
// si scarica una volta sola.
const VERSION = 'v3.7.0';
const APP_CACHE = `guardaroba-app-${VERSION}`;
const CDN_CACHE = 'guardaroba-cdn-v1';
const APP_FILES = [
  './', 'index.html', 'styles.css', 'extra.css', 'manifest.webmanifest',
  'js/app.js', 'js/db.js', 'js/taxonomy.js', 'js/image.js', 'js/bg.js', 'js/ai.js', 'js/backup.js',
  'js/ui.js', 'js/outfit.js', 'js/inspo.js', 'js/sources.js', 'js/worn.js', 'js/editor.js', 'js/shop.js', 'js/cutout.js', 'js/compose.js', 'js/theme.js', 'js/pills.js',
  'icon-192.png', 'icon-512.png', 'apple-touch-icon.png',
];
const CDN_HOSTS = ['cdn.jsdelivr.net', 'staticimgly.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];

self.addEventListener('install', e => {
  // Ogni file in cache per conto suo: se ne manca uno, gli altri si salvano lo stesso.
  e.waitUntil((async () => {
    const c = await caches.open(APP_CACHE);
    await Promise.allSettled(APP_FILES.map(f => c.add(f)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) {
      if (k.startsWith('guardaroba-app-') && k !== APP_CACHE) await caches.delete(k);
    }
    await self.clients.claim();
  })());
});

// Tocco su un avviso: apre (o riporta in primo piano) Musa sullo Shop.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const w of wins) { if ('focus' in w) { await w.focus(); if ('navigate' in w) w.navigate(url).catch(() => {}); return; } }
    await self.clients.openWindow(url);
  })());
});

self.addEventListener('fetch', e => {
  const req = e.request;
  const url = new URL(req.url);

  // Foto condivise da altre app (Android: Condividi → Musa).
  if (req.method === 'POST' && url.origin === self.location.origin && url.pathname.endsWith('/share-target')) {
    e.respondWith(receiveShare(req));
    return;
  }
  if (req.method !== 'GET') return;

  // Librerie, font e modello: prima la cache (non cambiano mai a parità di versione).
  if (CDN_HOSTS.includes(url.hostname)) {
    e.respondWith((async () => {
      const cache = await caches.open(CDN_CACHE);
      const hit = await cache.match(req);
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(req, res.clone()).catch(() => {});
      return res;
    })());
    return;
  }

  // File dell'app: prima la rete (così arrivano gli aggiornamenti), poi la cache.
  if (url.origin === self.location.origin) {
    e.respondWith((async () => {
      try {
        const res = await fetch(req);
        if (res.ok) (await caches.open(APP_CACHE)).put(req, res.clone()).catch(() => {});
        return isolate(res);
      } catch {
        const hit = (await caches.match(req, { ignoreSearch: true })) || (await caches.match('index.html'));
        return hit ? isolate(hit) : Response.error();
      }
    })());
  }
});

// Aggiunge gli header di "isolamento" (GitHub Pages non permette di impostarli):
// così lo scontorno può usare tutti i core del processore invece di uno solo.
function isolate(res) {
  if (!res || res.status === 0 || res.type === 'opaqueredirect') return res;
  const headers = new Headers(res.headers);
  headers.set('Cross-Origin-Opener-Policy', 'same-origin');
  headers.set('Cross-Origin-Embedder-Policy', 'credentialless');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

// ---------- Condivisione da altre app ----------
// Stessa struttura del database di js/db.js: tenerle allineate.
function openDB() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open('guardaroba', 2);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('items')) {
        const s = db.createObjectStore('items', { keyPath: 'id' });
        s.createIndex('createdAt', 'createdAt');
      }
      if (!db.objectStoreNames.contains('outfits')) db.createObjectStore('outfits', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('inspo')) db.createObjectStore('inspo', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function receiveShare(req) {
  const back = shared => Response.redirect(new URL(`./?shared=${shared}#inspo`, self.registration.scope).href, 303);
  try {
    const form = await req.formData();
    const files = form.getAll('images').filter(f => f && typeof f !== 'string' && f.size);
    if (!files.length) return back('link');
    const recs = [];
    const base = Date.now();
    for (let i = 0; i < files.length; i++) {
      recs.push({
        id: (self.crypto.randomUUID && self.crypto.randomUUID()) || base.toString(36) + Math.random().toString(36).slice(2),
        createdAt: base + i,
        photo: { buf: await files[i].arrayBuffer(), type: files[i].type || 'image/jpeg' },
        pending: true,
        raw: true,
      });
    }
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const t = db.transaction('inspo', 'readwrite');
      for (const r of recs) t.objectStore('inspo').put(r);
      t.oncomplete = resolve;
      t.onerror = () => reject(t.error);
    });
    return back('images');
  } catch (err) {
    return back('error');
  }
}
