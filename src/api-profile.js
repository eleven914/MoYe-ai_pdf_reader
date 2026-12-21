const name = 'moye-settings';
const storeName = 'profiles';
const encoder = new TextEncoder();

// Use a single transaction for the selected mode and its associated profile.
// Only encrypted credentials and a non-extractable CryptoKey go into IndexedDB.
async function access(mode, operation) {
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open(name, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(storeName);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => resolve(open.result);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      tx.onabort = () => reject(tx.error);
      const requests = operation(tx.objectStore(storeName));
      tx.oncomplete = () => resolve(requests.map((request) => request.result));
    });
  } finally {
    db.close();
  }
}

export function endpoint(value) {
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw Error('请填写完整的接口地址。');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) {
    throw Error('远程接口需要 HTTPS，本机接口可使用 HTTP。');
  }
  if (url.username || url.password || url.search || url.hash) {
    throw Error('接口地址不能包含账号、密钥或查询参数。请在密钥框中单独填写密钥。');
  }
  return url.href.replace(/\/+$/, '');
}

async function seal(secret, url) {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: encoder.encode(url) },
    key,
    encoder.encode(secret),
  );
  return { key, iv, data };
}

function visible(book) {
  return {
    ...book,
    profiles: book.profiles.map(({ sealed, ...profile }) => ({
      ...profile,
      kind: 'api',
      hasKey: !!sealed,
    })),
  };
}
function initial(profile, active) {
  return {
    revision: null,
    defaultId: profile && active ? profile.id : 'local',
    auto: false,
    scans: false,
    codexModel: '',
    profiles: profile ? [{ ...profile, revision: profile.id }] : [],
  };
}
async function readBook() {
  const [catalog, api, active] = await access('readonly', (s) => [
    s.get('catalog'),
    s.get('api'),
    s.get('active'),
  ]);
  return catalog || initial(api, active);
}
export const loadSettings = async () => visible(await readBook());
async function change(book, modify) {
  const current = await readBook();
  const revision = book.revision;
  if (current.revision !== revision) throw Error('另一窗口更改了设置，请刷新后重试。');
  modify(current);
  current.revision = crypto.randomUUID();
  let conflict = false;
  // Check the revision and replace the catalog in a single write transaction.
  await access('readwrite', (s) => {
    const r = s.get('catalog');
    r.onsuccess = () => {
      if ((r.result?.revision ?? null) !== revision) {
        conflict = true;
        return;
      }
      s.put(current, 'catalog');
      s.delete('api');
      s.delete('active');
    };
    return [r];
  });
  if (conflict) throw Error('另一窗口更改了设置，请刷新后重试。');
  return visible(current);
}
function choose(book, id) {
  if (book.defaultId !== id) {
    book.auto = false;
    book.scans = false;
  }
  book.defaultId = id;
}
export function preferences(book, options) {
  return change(book, (b) => {
    if (options.defaultId) choose(b, options.defaultId);
    if (options.auto !== undefined) b.auto = !!options.auto;
    if (options.scans !== undefined) b.scans = !!options.scans;
    if (options.codexModel !== undefined && options.codexModel !== b.codexModel) {
      b.codexModel = options.codexModel;
      if (b.defaultId === 'codex') b.auto = false;
    }
  });
}
export async function saveProfile(book, fields, key, previous, makeDefault) {
  const id = previous?.id || crypto.randomUUID();
  const sealed = key ? await seal(key, fields.url) : null;
  const updated = await change(book, (b) => {
    const old = b.profiles.find((p) => p.id === id);
    const record = {
      ...fields,
      id,
      revision: crypto.randomUUID(),
      sealed: sealed || (old?.url === fields.url ? old.sealed : null),
    };
    if (old) {
      if ((old.model !== fields.model || old.url !== fields.url || key) && b.defaultId === id) {
        b.auto = false;
        b.scans = false;
      }
      Object.assign(old, record);
    } else b.profiles.push(record);
    if (makeDefault) choose(b, id);
  });
  return { book: updated, id };
}
export function forgetProfile(book, id) {
  return change(book, (b) => {
    b.profiles = b.profiles.filter((p) => p.id !== id);
    if (b.defaultId === id) choose(b, 'local');
  });
}
export async function requestProfile(profile) {
  const { url, model, balancePath, balanceField, balanceUnit } = profile;
  const config = { url, model, balancePath, balanceField, balanceUnit };
  if (profile.temporary) return { ...config, key: profile.key || '' };
  const book = await readBook();
  const record = book.profiles.find(
    (p) => p.id === profile.id && p.revision === profile.revision && p.url === url && p.model === model,
  );
  if (!record) throw Error('接口已更改或删除，请刷新后重新选择。');
  if (!record.sealed) return { ...config, key: '' };
  const { sealed } = record;
  try {
    const bytes = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: sealed.iv, additionalData: encoder.encode(url) },
      sealed.key,
      sealed.data,
    );
    return { ...config, key: new TextDecoder().decode(bytes) };
  } catch {
    throw Error('未能读取已保存的密钥，请在模型设置中重新填写并保存。');
  }
}
