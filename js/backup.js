// Backup in un unico file JSON (immagini incluse), da salvare in File, Drive, ecc.
import { blobToDataURL, dataURLToBlob } from './image.js';
import { outfitsDb, inspoDb, meta } from './db.js';
import * as worn from './worn.js';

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
  // Outfit salvati, ispirazioni e profilo di stile (dalla versione 2).
  const outfits = await outfitsDb.all().catch(() => []);
  const inspo = [];
  for (const it of await inspoDb.all().catch(() => [])) {
    if (it.pending) continue;
    const { photo, ...rest } = it;
    inspo.push({ ...rest, photo: await blobToDataURL(photo) });
  }
  const profile = await meta.get('styleProfile').catch(() => null);
  const notes = await meta.get('styleNotes').catch(() => null);
  const wornLog = await worn.load().catch(() => []);
  const json = JSON.stringify({ app: 'guardaroba', format: 2, exportedAt: new Date().toISOString(), items: out, outfits, inspo, profile, notes, wornLog });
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
  for (const o of Array.isArray(data.outfits) ? data.outfits : []) {
    if (o && o.id && Array.isArray(o.items)) await outfitsDb.put(o);
  }
  for (const it of Array.isArray(data.inspo) ? data.inspo : []) {
    if (it && it.id && it.photo) await inspoDb.put({ ...it, photo: await dataURLToBlob(it.photo) });
  }
  if (data.profile) await meta.set('styleProfile', data.profile);
  if (data.notes) await meta.set('styleNotes', data.notes);
  if (Array.isArray(data.wornLog)) {
    const mine = await worn.load();
    const have = new Set(mine.map(r => r.id));
    await worn.replaceAll([...mine, ...data.wornLog.filter(r => r && !have.has(r.id))]);
  }
  return n;
}
