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
export async function getEntry(id) { return req((await store("entries")).get(Number(id))); }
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
  return list.sort((a, b) => a.createdAt - b.createdAt);
}
export async function all() { return req((await store("entries")).getAll()); }
export async function recent(limit = 10) { return (await all()).sort((a, b) => b.createdAt - a.createdAt).slice(0, limit); }
/** date -> {count, preview, types} for all dates with entries */
export async function dateSummary() {
  const map = new Map();
  for (const e of await all()) {
    const s = map.get(e.date) || { date: e.date, count: 0, preview: "", types: new Set(), last: 0 };
    s.count++; s.types.add(e.type);
    const txt = e.content || e.transcript || e.fileName || e.address || "";
    if (txt && !s.preview) s.preview = txt;
    s.last = Math.max(s.last, e.createdAt);
    map.set(e.date, s);
  }
  return map;
}
export async function search(q) {
  const n = q.trim().toLowerCase();
  if (!n) return [];
  const terms = n.split(/\s+/);
  return (await all())
    .filter((e) => { const hay = [e.content, e.transcript, e.fileName, e.address, e.label, e.date, e.type].filter(Boolean).join(" ").toLowerCase(); return terms.every((t) => hay.includes(t)); })
    .sort((a, b) => (b.date.localeCompare(a.date)) || b.createdAt - a.createdAt);
}
export async function clearAll() {
  const db = await open();
  await Promise.all(["entries", "kv"].map((n) => req(db.transaction(n, "readwrite").objectStore(n).clear())));
}
