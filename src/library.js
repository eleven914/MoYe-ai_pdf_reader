// Files are disposable. Reading history, responses and usage have separate lifetimes.
let connection;
async function database() {
  if (!connection)
    connection = new Promise((resolve, reject) => {
      const open = indexedDB.open('moye-library', 1);
      open.onupgradeneeded = () => {
        const db = open.result;
        db.createObjectStore('docs', { keyPath: 'id' });
        db.createObjectStore('files', { keyPath: 'id' });
        const chat = db.createObjectStore('chat', { keyPath: 'id' });
        chat.createIndex('doc', 'doc');
        db.createObjectStore('usage', { autoIncrement: true });
        db.createObjectStore('migrations');
      };
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        db.onversionchange = () => {
          db.close();
          connection = null;
        };
        resolve(db);
      };
    });
  return connection;
}
async function transaction(names, write, run) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(names, write ? 'readwrite' : 'readonly');
    tx.onabort = () => reject(tx.error || Error('无法保存本机数据'));
    const [a, b, c] = names.map((n) => tx.objectStore(n));
    const result = run(a, b, c);
    tx.oncomplete = () => resolve(result?.());
  });
}
function read(store, key) {
  return transaction([store], false, (s) => {
    const r = key === undefined ? s.getAll() : s.get(key);
    return () => r.result;
  });
}
export async function identify(buffer) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}
function legacy(doc) {
  const key = 'moye:1:' + doc.fingerprints[0];
  let list = [];
  try {
    const data = JSON.parse(localStorage.getItem(key) || '[]');
    if (Array.isArray(data))
      list = data.filter((t) => t && typeof t.question === 'string' && typeof t.answer === 'string');
  } catch {}
  return { key, list };
}
export async function openRecord({ id, filename, doc, encrypted }) {
  const { key, list } = legacy(doc);
  const result = await transaction(['docs', 'chat', 'migrations'], true, (docs, chat, migrations) => {
    const existing = docs.get(id),
      migrated = migrations.get(key),
      rows = chat.index('doc').getAll(id);
    let value;
    rows.onsuccess = () => {
      const turns = rows.result.sort((a, b) => a.time - b.time);
      const migrate = !existing.result && !migrated.result && list.length > 0;
      if (migrate) {
        for (const [i, t] of list.entries()) {
          const entry = { ...t, id: crypto.randomUUID(), doc: id, time: Date.now() - list.length + i };
          delete entry.image;
          turns.push(entry);
          chat.put(entry);
        }
        migrations.put(id, key);
      }
      const meta = {
        generation: crypto.randomUUID(),
        ...existing.result,
        id,
        filename,
        encrypted,
        pages: doc.numPages,
        last: Date.now(),
        count: turns.length,
      };
      docs.put(meta);
      value = {
        turns,
        view: meta.view,
        generation: meta.generation,
        fresh: !existing.result && !turns.length,
        migrate,
      };
    };
    return () => value;
  });
  if (result.migrate)
    try {
      localStorage.removeItem(key);
    } catch {}
  return result;
}
export async function recent() {
  const items = await read('docs');
  return items.sort((a, b) => b.last - a.last);
}
export function updateRecord(tab, changes) {
  return transaction(['docs'], true, (docs) => {
    const r = docs.get(tab.id);
    r.onsuccess = () => {
      const meta = r.result;
      if (meta && meta.generation === tab.generation) docs.put({ ...meta, ...changes });
    };
  });
}
export function saveTurn(tab, turn) {
  return transaction(['docs', 'chat'], true, (docs, chat) => {
    let saved = false;
    const r = docs.get(tab.id);
    r.onsuccess = () => {
      const meta = r.result;
      if (!meta || meta.generation !== tab.generation) return;
      chat.put({ ...turn, doc: tab.id });
      const count = chat.index('doc').count(tab.id);
      count.onsuccess = () => {
        docs.put({
          ...meta,
          count: count.result,
          analyzed: !!meta.analyzed || !!(turn.analysis && !turn.error),
        });
        saved = true;
      };
    };
    return () => saved;
  });
}
export function eraseHistory(id, remove = false) {
  return transaction(['docs', 'chat', 'files'], true, (docs, chat, files) => {
    const generation = crypto.randomUUID();
    const keys = chat.index('doc').getAllKeys(id);
    keys.onsuccess = () => keys.result.forEach((key) => chat.delete(key));
    if (remove) {
      files.delete(id);
      docs.delete(id);
    } else {
      const old = docs.get(id);
      old.onsuccess = () => {
        if (old.result) docs.put({ ...old.result, count: 0, analyzed: false, generation });
      };
    }
    return () => generation;
  });
}
const cacheLimit = 256 * 1024 * 1024;
export async function cacheFile(tab, file, cover) {
  if (tab.encrypted) return;
  const allowed = file.size <= cacheLimit;
  return transaction(['docs', 'files'], true, (docs, files) => {
    const r = docs.getAll();
    r.onsuccess = () => {
      const meta = r.result.find((d) => d.id === tab.id);
      if (!meta || meta.generation !== tab.generation) return;
      if (allowed) {
        files.put({ id: tab.id, file });
        meta.size = file.size;
      }
      if (cover) meta.cover = cover;
      docs.put(meta);
      let bytes = 0,
        count = 0;
      for (const d of r.result.filter((d) => d.size).sort((a, b) => b.last - a.last)) {
        if (count >= 12 || bytes + d.size > cacheLimit) {
          files.delete(d.id);
          delete d.size;
          delete d.cover;
          docs.put(d);
        } else {
          count++;
          bytes += d.size;
        }
      }
    };
  });
}
export const getFile = async (id) => (await read('files', id))?.file;
export function clearFiles() {
  return transaction(['docs', 'files'], true, (docs, files) => {
    files.clear();
    const r = docs.getAll();
    r.onsuccess = () => {
      for (const d of r.result) {
        delete d.size;
        delete d.cover;
        docs.put(d);
      }
    };
  });
}
export const recordUsage = (row) =>
  transaction(['usage'], true, (s) => {
    s.add(row);
  });
export const allUsage = () => read('usage');
