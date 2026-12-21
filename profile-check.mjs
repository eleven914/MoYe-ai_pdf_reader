import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';

const origin = 'http://127.0.0.1:' + (process.env.PDF_PORT || 17836);
const temp = await realpath(tmpdir());
const profileDir = await mkdtemp(join(temp, 'moye-profile-test-'));
const sent = [];
const mock = createServer(async (req, res) => {
  let json = '';
  for await (const chunk of req) json += chunk;
  sent.push({ path: req.url, model: JSON.parse(json).model, auth: req.headers.authorization });
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { content: '收到' } }] }));
});
await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
const endpoint = 'http://127.0.0.1:' + mock.address().port + '/v1';
let context, page;
const errors = [];
async function launch() {
  await context?.close();
  context = await chromium.launchPersistentContext(profileDir, {
    channel: 'msedge',
    headless: true,
    viewport: { width: 1280, height: 800 },
  });
  page = context.pages()[0] || (await context.newPage());
  page.setDefaultTimeout(12000);
  page.on('pageerror', (err) => errors.push(err.message));
  page.on('dialog', (d) => d.accept());
  await page.goto(origin);
  await page.click('#demo');
  await page.waitForSelector('.textLayer span');
}
async function apply() {
  await page.click('#applyConfig');
  await page.locator('#config').waitFor({ state: 'hidden' });
}
async function ask(model, key, path = '/v1') {
  const count = sent.length;
  const replies = await page.locator('.replytools').count();
  await page.fill('#question', '本机设置测试');
  await page.press('#question', 'Enter');
  await page.locator('.replytools').nth(replies).waitFor();
  assert.equal(sent.length, count + 1);
  assert.deepEqual(sent.at(-1), {
    path: path + '/chat/completions',
    model,
    auth: key ? 'Bearer ' + key : undefined,
  });
}
async function checkStorage() {
  return page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('moye-settings');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const record = await new Promise((resolve) => {
      const req = db.transaction('profiles').objectStore('profiles').get('catalog');
      req.onsuccess = () => resolve(req.result?.profiles[0]);
    });
    db.close();
    return {
      present: !!record,
      plaintext: JSON.stringify([localStorage, sessionStorage, record]).includes('test-only-key'),
      encrypted: record?.sealed?.data instanceof ArrayBuffer && record.sealed.key.extractable === false,
    };
  });
}
try {
  await launch();
  await page.click('#settings');
  await page.selectOption('#provider', 'api');
  assert.equal(await page.isChecked('#remember'), true);
  await page.fill('#endpoint', endpoint);
  await page.fill('#modelName', 'alpha');
  await page.fill('#secret', 'test-only-key-1');
  await apply();
  await ask('alpha', 'test-only-key-1');
  assert.deepEqual(await checkStorage(), { present: true, plaintext: false, encrypted: true });
  await launch();
  assert.equal(await page.innerText('#model strong'), 'alpha');
  await ask('alpha', 'test-only-key-1');
  console.log('Full Edge restart, encrypted storage and authorization OK');
  await page.click('#settings');
  assert.equal(await page.inputValue('#secret'), '');
  assert.match(await page.getAttribute('#secret', 'placeholder'), /已保存/);
  await page.locator('#config').screenshot({ path: 'previews/profile.png' });
  await page.fill('#modelName', 'beta');
  await apply();
  await ask('beta', 'test-only-key-1');
  await page.click('#settings');
  await page.fill('#secret', 'test-only-key-2');
  await apply();
  await page.reload();
  await page.waitForSelector('.textLayer span');
  await ask('beta', 'test-only-key-2');
  await page.click('#settings');
  await page.selectOption('#provider', 'local');
  await apply();
  await page.reload();
  await page.waitForSelector('.textLayer span');
  assert.equal(await page.innerText('#model strong'), '本地 Qwen3');
  await page.click('#settings');
  await page.selectOption('#provider', 'api');
  assert.equal(await page.inputValue('#endpoint'), endpoint);
  await apply();
  await ask('beta', 'test-only-key-2');
  console.log('Model edits, key replacement and local mode OK');
  await page.click('#settings');
  await page.fill('#endpoint', endpoint + '/other');
  assert.doesNotMatch(await page.getAttribute('#secret', 'placeholder'), /已保存/);
  await page.uncheck('#remember');
  await apply();
  await ask('beta', undefined, '/v1/other');
  await page.reload();
  await page.waitForSelector('.textLayer span');
  await ask('beta', 'test-only-key-2');
  await page.click('#settings');
  await page.click('#forget');
  await page.locator('#config').waitFor({ state: 'hidden' });
  assert.equal((await checkStorage()).present, false);
  await page.click('#settings');
  await page.selectOption('#provider', 'api');
  await page.fill('#endpoint', endpoint);
  await page.fill('#modelName', 'temp');
  await page.fill('#secret', 'test-only-key-3');
  await page.uncheck('#remember');
  await apply();
  await ask('temp', 'test-only-key-3');
  await launch();
  assert.equal(await page.innerText('#model strong'), '本地 Qwen3');
  assert.equal((await checkStorage()).present, false);
  assert.deepEqual(errors, []);
  console.log('Endpoint isolation, deletion and session-only settings OK');
} finally {
  await context?.close();
  mock.closeAllConnections();
  mock.close();
  const path = await realpath(profileDir);
  if (dirname(path) === temp && basename(path).startsWith('moye-profile-test-') && path === profileDir)
    await rm(path, { recursive: true, maxRetries: 5, retryDelay: 250 });
}