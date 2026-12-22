import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { sample } from './sample-fixture.mjs';
const origin = 'http://127.0.0.1:' + (process.env.PDF_PORT || 17836);
const seen = [];
const mock = createServer(async (req, res) => {
  const raw = [];
  for await (const chunk of req) raw.push(chunk);
  const body = raw.length ? JSON.parse(Buffer.concat(raw)) : {};
  seen.push({ model: body.model, path: req.url, key: req.headers.authorization });
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify(
      req.method === 'GET'
        ? { data: [{ id: 'm2' }, { id: 'm1' }, { id: 'm2' }] }
        : { choices: [{ message: { content: 'reply OK' } }] },
    ),
  );
});
await new Promise((r) => mock.listen(0, '127.0.0.1', r));
const endpoint = 'http://127.0.0.1:' + mock.address().port + '/v1';
const file = sample('old version.pdf', 'LEGACY', 2);
const b = await chromium.launch({ channel: 'msedge', headless: true });
const ctx = await b.newContext(),
  p = await ctx.newPage(),
  errors = [];
p.on('pageerror', (e) => errors.push(e.message));
p.on('dialog', (d) => d.accept());
p.setDefaultTimeout(12000);
const ready = () => p.waitForSelector('body[data-ready="true"]');
const click = (s) => p.click(s);
const ask = async (n) => {
  await p.fill('#question', 'test migration');
  await p.press('#question', 'Enter');
  await p.locator('.replytools').nth(n).waitFor();
  assert.match(await p.locator('.reply').last().innerText(), /reply OK/);
};
try {
  await p.goto(origin);
  await ready();
  await p.evaluate(
    async ({ url, pdf }) => {
      const { getDocument } = await import('/pdf.mjs');
      const doc = await getDocument({ data: Uint8Array.from(pdf) }).promise;
      const old = Array.from({ length: 40 }, (_, i) => ({
        question: 'legacy ' + i,
        answer: 'legacy answer ' + i,
        text: 'LEGACY-PAGE-1',
        page: 1,
        scope: '第 1 页',
        model: 'm1',
        provider: url,
        selected: true,
      }));
      localStorage.setItem('moye:1:' + doc.fingerprints[0], JSON.stringify(old));
      await doc.destroy();
      const db = await new Promise((resolve) => {
        const o = indexedDB.open('moye-settings');
        o.onsuccess = () => resolve(o.result);
      });
      const enc = new TextEncoder();
      const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
        'encrypt',
        'decrypt',
      ]);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: enc.encode(url) },
        key,
        enc.encode('migration-test-only'),
      );
      await new Promise((resolve) => {
        const tx = db.transaction('profiles', 'readwrite'),
          s = tx.objectStore('profiles');
        s.clear();
        s.put({ id: crypto.randomUUID(), url, model: 'm1', sealed: { key, iv, data } }, 'api');
        s.put(true, 'active');
        tx.oncomplete = resolve;
      });
      db.close();
    },
    { url: endpoint, pdf: [...file.buffer] },
  );
  await p.reload();
  await ready();
  assert.match(await p.innerText('#defaultModel option:checked'), /m1/);
  await p.setInputFiles('#file', file);
  await p.locator('.replytools').nth(39).waitFor();
  assert.equal(await p.locator('.reply').first().innerText(), 'legacy answer 0');
  await ask(40);
  // Reply controls appear before the final IndexedDB transaction completes.
  await p.waitForFunction(() => !document.querySelector('#analyze').disabled);
  assert.equal(seen.at(-1).key, 'Bearer migration-test-only');
  await p.reload();
  await ready();
  assert.equal(await p.locator('.replytools').count(), 41);
  assert.equal(await p.locator('.reply').first().innerText(), 'legacy answer 0');
  assert.ok(!(await p.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith('moye:1:')))));
  console.log('Legacy credential, legacy 40-turn chat and uncapped re-open OK');
  await click('#goHome');
  await click('#manageBtn');
  await click('#addApi');
  await p.selectOption('#reuseProfile', { index: 1 });
  assert.equal(await p.inputValue('#secret'), '');
  assert.match(await p.getAttribute('#secret', 'placeholder'), /已保存/);
  await click('#lookup');
  await p.waitForSelector('#discovered');
  assert.equal(seen.at(-1).key, 'Bearer migration-test-only');
  assert.equal(seen.at(-1).path, '/v1/models');
  assert.equal(await p.locator('#discovered option').count(), 3);
  await p.fill('#endpoint', endpoint + '/other');
  await click('#lookup');
  await p.waitForSelector('#discovered');
  assert.equal(seen.at(-1).key, undefined);
  await p.fill('#endpoint', endpoint);
  await click('#lookup');
  await p.waitForSelector('#discovered');
  await p.selectOption('#discovered', 'm2');
  await p.check('#makeDefault');
  await click('#applyConfig');
  await p.locator('#config').waitFor({ state: 'hidden' });
  await click('#manage [data-close]');
  await p.locator('.tabClose').click();
  await p.reload();
  await ready();
  await click('.recentOpen');
  await ask(41);
  assert.equal(seen.at(-1).key, 'Bearer migration-test-only');
  assert.equal(seen.at(-1).model, 'm2');
  await click('#clear');
  await p.waitForSelector('#welcome');
  await p.reload();
  await ready();
  assert.equal(await p.locator('.reply').count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    'Model discovery, explicit key reuse, changed endpoint isolation and permanent chat clearing OK',
  );
} finally {
  await b.close();
  mock.closeAllConnections();
  mock.close();
}
