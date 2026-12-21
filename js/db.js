// Archivio locale (IndexedDB): i capi restano solo su questo telefono.
const DB_NAME = 'guardaroba';
const DB_VERSION = 2;
let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    // Stessa struttura anche in sw.js (condivisione da altre app): tenerle allineate.
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('items')) {
        const s = db.createObjectStore('items', { keyPath: 'id' });
        s.createIndex('createdAt', 'createdAt');
      }
      if (!db.objectStoreNames.contains('outfits')) db.createObjectStore('outfits', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('inspo')) db.createObjectStore('inspo', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx(name, mode, fn) {
  return open().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(name, mode);
    const store = t.objectStore(name);
    let result;
    Promise.resolve(fn(store)).then(r => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Transazione annullata'));
  }));
}

function reqP(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

// Le immagini si salvano come ArrayBuffer: Safari (soprattutto in navigazione
// privata) può rifiutare i Blob dentro IndexedDB.
const IMG_FIELDS = ['photo', 'cutout'];

async function pack(item) {
  const out = { ...item };
  for (const f of IMG_FIELDS) {
    const v = item[f];
    if (v instanceof Blob) out[f] = { buf: await v.arrayBuffer(), type: v.type || 'image/jpeg' };
  }
  return out;
}

function unpack(rec) {
  if (!rec) return rec;
  for (const f of IMG_FIELDS) {
    const v = rec[f];
    if (v && v.buf) rec[f] = new Blob([v.buf], { type: v.type });
  }
  return rec;
}

function makeStore(name) {
  return {
    all: () => tx(name, 'readonly', s => reqP(s.getAll())).then(list => list.map(unpack)),
    get: id => tx(name, 'readonly', s => reqP(s.get(id))).then(unpack),
    put: async item => {
      const rec = await pack(item);
      await tx(name, 'readwrite', s => { s.put(rec); });
      return item;
    },
    del: id => tx(name, 'readwrite', s => { s.delete(id); }),
    clear: () => tx(name, 'readwrite', s => { s.clear(); }),
  };
}

export const db = makeStore('items');        // capi
export const outfitsDb = makeStore('outfits'); // outfit salvati
export const inspoDb = makeStore('inspo');     // foto di ispirazione

// Piccoli valori (profilo di stile, note...).
export const meta = {
  get: key => tx('meta', 'readonly', s => reqP(s.get(key))).then(r => (r ? r.value : null)),
  set: (key, value) => tx('meta', 'readwrite', s => { s.put({ key, value }); }),
};

export function newId() {
  return (crypto.randomUUID && crypto.randomUUID()) ||
    Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

// Chiede al browser di non cancellare i dati quando manca spazio.
export async function askPersist() {
  try {
    if (navigator.storage && navigator.storage.persist) {
      if (await navigator.storage.persisted()) return true;
      return await navigator.storage.persist();
    }
  } catch (e) { /* non supportato */ }
  return false;
}

export async function storageInfo() {
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const { usage, quota } = await navigator.storage.estimate();
      return { usage, quota };
    }
  } catch (e) { /* non supportato */ }
  return null;
}
