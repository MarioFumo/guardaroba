// Service worker: l'app si apre anche offline e il modello di scontorno
// si scarica una volta sola.
const VERSION = 'v1.1.0';
const APP_CACHE = `guardaroba-app-${VERSION}`;
const CDN_CACHE = 'guardaroba-cdn-v1';
const APP_FILES = [
  './', 'index.html', 'styles.css', 'manifest.webmanifest',
  'js/app.js', 'js/db.js', 'js/taxonomy.js', 'js/image.js', 'js/bg.js', 'js/ai.js', 'js/backup.js',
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

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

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
