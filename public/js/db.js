// IndexedDB storage: entries (with attachment blobs) and a small key/value store.
const DB_NAME = "voice-diary";
let dbp;
function open() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      const s = db.createObjectStore("entries", { keyPath: "id", autoIncrement: true });
      s.createIndex("date", "date");
      s.createIndex("createdAt", "createdAt");
      db.createObjectStore("kv");
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
const LEGACY = { text: "TEXT", photo: "PHOTO", audio: "AUDIO", video: "VIDEO", document: "DOCUMENT", location: "LOCATION" };
/** Map early web-MVP records onto the Android data model (EntryType constants, content/fileSize/mimeType). */
export function norm(e) {
  if (!e) return e;
  if (LEGACY[e.type]) {
    e.type = e.via === "assistant" && e.type === "text" ? "VOICE" : LEGACY[e.type];
    if (e.type === "LOCATION" && !e.content) e.content = e.label || "Location";
  }
  if (e.fileSize == null && e.size != null) e.fileSize = e.size;
  if (!e.mimeType && e.mime) e.mimeType = e.mime;
  return e;
}
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
async function store(name, mode = "readonly") { return (await open()).transaction(name, mode).objectStore(name); }

export const kv = {
  get: async (k) => req((await store("kv")).get(k)),
  set: async (k, v) => req((await store("kv", "readwrite")).put(v, k)),
  del: async (k) => req((await store("kv", "readwrite")).delete(k)),
};

export async function addEntry(e) {
  const now = Date.now();
  const rec = { content: "", ...e, createdAt: e.createdAt || now, updatedAt: now };
  delete rec.id;
  return req((await store("entries", "readwrite")).add(rec));
}
export async function getEntry(id) { return norm(await req((await store("entries")).get(Number(id)))); }
export async function updateEntry(id, patch) {
  const s = await store("entries", "readwrite");
  const cur = await req(s.get(Number(id)));
  if (!cur) return false;
  await req(s.put({ ...cur, ...patch, id: cur.id, updatedAt: Date.now() }));
  return true;
}
export async function deleteEntry(id) {
  const s = await store("entries", "readwrite");
  const cur = await req(s.get(Number(id)));
  if (!cur) return false;
  await req(s.delete(Number(id)));
  return true;
}
export async function byDate(date) {
  const list = await req((await store("entries")).index("date").getAll(date));
  return list.map(norm).sort((a, b) => a.createdAt - b.createdAt);
}
export async function all() { return (await req((await store("entries")).getAll())).map(norm); }
export async function recent(limit = 10) { return (await all()).sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt).slice(0, limit); }
/** Same shape as the Android DaySummary query: newest date first. */
export async function summaries() {
  const map = new Map();
  for (const e of (await all()).sort((x, y) => x.createdAt - y.createdAt)) {
    const s = map.get(e.date) || { date: e.date, count: 0, photos: 0, locations: 0, files: 0, preview: null };
    s.count++;
    if (e.type === "PHOTO") s.photos++;
    if (e.type === "LOCATION") s.locations++;
    if (["AUDIO", "VIDEO", "DOCUMENT"].includes(e.type)) s.files++;
    if (!s.preview && e.content) s.preview = e.content;
    map.set(e.date, s);
  }
  return [...map.values()].sort((a, b) => b.date.localeCompare(a.date));
}
/** Substring match on content, address, date, fileName, transcript (like the Android LIKE query). */
export async function search(q, limit = 200) {
  const n = q.trim().toLowerCase();
  if (!n) return [];
  return (await all())
    .filter((e) => [e.content, e.address, e.date, e.fileName, e.transcript].some((f) => f && String(f).toLowerCase().includes(n)))
    .sort((a, b) => b.date.localeCompare(a.date) || b.createdAt - a.createdAt)
    .slice(0, limit);
}
export async function clearAll() {
  const db = await open();
  await Promise.all(["entries", "kv"].map((n) => req(db.transaction(n, "readwrite").objectStore(n).clear())));
}
