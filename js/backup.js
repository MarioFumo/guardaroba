// Backup in un unico file JSON (immagini incluse), da salvare in File, Drive, ecc.
import { blobToDataURL, dataURLToBlob } from './image.js';

const FIELDS = ['id', 'createdAt', 'updatedAt', 'name', 'category', 'colors', 'pattern', 'seasons',
  'formality', 'styles', 'notes', 'useCutout', 'needsReview', 'aiModel'];

function today() {
  const d = new Date();
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export async function exportBackup(items) {
  const out = [];
  for (const it of items) {
    const rec = {};
    for (const f of FIELDS) rec[f] = it[f];
    rec.photo = await blobToDataURL(it.photo);
    rec.cutout = it.cutout ? await blobToDataURL(it.cutout) : null;
    out.push(rec);
  }
  const json = JSON.stringify({ app: 'guardaroba', format: 1, exportedAt: new Date().toISOString(), items: out });
  const name = `guardaroba-backup-${today()}.json`;
  const file = new File([json], name, { type: 'application/json' });

  // Sul telefono il foglio "Condividi" permette di salvare in File / Drive.
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    await navigator.share({ files: [file], title: 'Backup Guardaroba' });
    return 'shared';
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return 'downloaded';
}

export async function importBackup(file, db) {
  const data = JSON.parse(await file.text());
  if (data.app !== 'guardaroba' || !Array.isArray(data.items)) throw new Error('non è un backup di Guardaroba');
  let n = 0;
  for (const rec of data.items) {
    if (!rec.id || !rec.photo) continue;
    const item = {};
    for (const f of FIELDS) item[f] = rec[f];
    item.colors = Array.isArray(item.colors) ? item.colors : [];
    item.seasons = Array.isArray(item.seasons) ? item.seasons : [];
    item.styles = Array.isArray(item.styles) ? item.styles : [];
    item.photo = await dataURLToBlob(rec.photo);
    item.cutout = rec.cutout ? await dataURLToBlob(rec.cutout) : null;
    item.useCutout = !!(item.useCutout && item.cutout);
    await db.put(item);
    n++;
  }
  return n;
}
