import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { sample } from './sample-fixture.mjs';
const origin = 'http://127.0.0.1:' + (process.env.PDF_PORT || 17836);
const calls = [],
  balances = [],
  errors = [];
const mock = createServer(async (req, res) => {
  const json = (body) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  if (req.url === '/wallet') {
    balances.push({ auth: req.headers.authorization, method: req.method });
    return json({ account: { balance: 37.24 } });
  }
  let s = '';
  for await (const chunk of req) s += chunk;
  const params = JSON.parse(s),
    content = params.messages.at(-1).content;
  calls.push({ content, params, auth: req.headers.authorization });
  const text = typeof content === 'string' ? content : content[0].text;
  const marker = /ALP|BET|GAM|NOV/.exec(text)?.[0] || 'VIS';
  const partial = text.includes('只写笔记');
  const answer = (partial ? '笔记 ' : '结论 ') + marker + '，见第 2 页。';
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'x-ratelimit-remaining-tokens': '505',
    'x-ratelimit-remaining-requests': '22',
  });
  res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: answer } }] }) + '\n\n');
  const delay = text.includes('hold response') ? 5000 : marker === 'ALP' ? 190 : 30;
  setTimeout(() => {
    res.end(
      'data: ' +
        JSON.stringify({
          choices: [],
          usage: { prompt_tokens: 24, completion_tokens: 6, total_tokens: 30 },
        }) +
        '\n\ndata: [DONE]',
    );
  }, delay);
});
await new Promise((r) => mock.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + mock.address().port;
const b = await chromium.launch({ channel: 'msedge', headless: true }),
  ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
const p = await ctx.newPage();
p.setDefaultTimeout(12000);
p.on('pageerror', (e) => errors.push(e.message));
p.on('dialog', (d) => d.accept());
const click = (s) => p.click(s),
  fill = (s, v) => p.fill(s, v),
  loc = (s) => p.locator(s);
const close = async (selector) => {
  await click(selector + ' [data-close]');
  await loc(selector).waitFor({ state: 'hidden' });
};
const ready = () => p.waitForSelector('body[data-ready="true"]');
let quotaRequests = 0;
await ctx.route('**/agent/quota', async (route) => {
  quotaRequests++;
  await route.fulfill({
    json: {
      at: Date.now(),
      limits: [
        { name: 'codex', window: 300, used: 25, reset: Math.round(Date.now() / 1000) + 3600 },
        { name: 'codex', window: 10080, used: 40, reset: null },
      ],
      credits: null,
    },
  });
});
await ctx.route('**/agent/info', (route) =>
  route.fulfill({
    json: { loggedIn: true, kind: 'chatgpt', models: [{ id: 'model-1', name: 'AgentModel', image: true }] },
  }),
);
const open = async (files) => {
  await p.setInputFiles('#file', files);
  await p.waitForSelector('#reader');
};
const reply = async (index) => loc('.replytools').nth(index).waitFor();
const alpha = sample('paper.pdf', 'ALP', 8, { dense: true }),
  beta = sample('notes.pdf', 'BET', 3);
async function ask(text) {
  await fill('#question', text);
  await p.press('#question', 'Enter');
}
async function add(model, key, def) {
  await click('#addApi');
  await fill('#modelName', model);
  await fill('#endpoint', base + '/v1');
  await fill('#secret', key);
  if (def) {
    await click('#balanceFields summary');
    await fill('#balancePath', '/wallet');
    await fill('#balanceField', 'account.balance');
    await fill('#balanceUnit', '元');
    await p.check('#makeDefault');
  }
  await click('#applyConfig');
  await loc('#config').waitFor({ state: 'hidden' });
}
try {
  await p.goto(origin);
  await ready();
  assert.ok(await loc('#home').isVisible());
  assert.ok(!(await p.isChecked('#autoAnalyze')));
  await click('#manageBtn');
  await click('.editProfile');
  await click('#checkAgent');
  await p.waitForFunction(() => document.querySelector('#codexModel').options.length === 2);
  await p.selectOption('#codexModel', 'model-1');
  await click('#applyConfig');
  await loc('#config').waitFor({ state: 'hidden' });
  await add('reader', 'alpha-key', true);
  await add('second', 'other-key', false);
  assert.equal(await loc('.providerRow').count(), 4);
  await close('#manage');
  assert.match(await loc('#defaultModel option:checked').innerText(), /reader/);
  await p.check('#autoAnalyze');
  await p.waitForTimeout(150);
  await p.reload();
  await ready();
  assert.ok(await p.isChecked('#autoAnalyze'));
  assert.equal(calls.length, 0);
  await open([alpha, beta]);
  await p.waitForFunction(() => document.querySelectorAll('.docTab').length === 2);
  await reply(0);
  assert.match(await loc('.reply').innerText(), /BET/);
  await p.waitForFunction(() => !document.querySelector('.docTab.running'));
  assert.equal(await loc('.replytools').count(), 1);
  await loc('.tabSelect').first().click();
  assert.match(await loc('.reply').innerText(), /ALP/);
  assert.match(await loc('.coverage').innerText(), /8 \/ 8/);
  assert.ok(calls.length >= 5);
  for (let i = 1; i <= 8; i++)
    assert.ok(
      calls.some((x) => x.content.includes('ALP-PAGE-' + i)),
      'missing page ' + i,
    );
  assert.ok(!calls.some((x) => x.content.includes('ALP') && x.content.includes('BET')));
  assert.ok(calls.every((x) => x.params.model === 'reader' && x.auth === 'Bearer alpha-key'));
  const analyzed = calls.length;
  await click('.pageRef');
  assert.equal(await p.inputValue('#page'), '2');
  await fill('#question', 'alpha draft');
  await loc('.tabSelect').last().click();
  assert.equal(await p.inputValue('#question'), '');
  await fill('#question', 'beta draft');
  await loc('.tabSelect').first().click();
  assert.equal(await p.inputValue('#page'), '2');
  assert.equal(await p.inputValue('#question'), 'alpha draft');
  assert.equal(await p.inputValue('#contextMode'), 'smart');
  await ask('第 8 页讲了什么？');
  await reply(1);
  assert.match(calls.at(-1).content, /结论 ALP/);
  assert.match(calls.at(-1).content, /ALP-PAGE-8/);
  assert.doesNotMatch(calls.at(-1).content, /BET-PAGE/);
  await p.screenshot({ path: 'previews/workspace.png' });
  await loc('.tabClose').first().click();
  assert.equal(await p.inputValue('#question'), 'beta draft');
  await open({ ...alpha, name: 'renamed.pdf' });
  await reply(1);
  assert.equal(calls.length, analyzed + 1);
  assert.equal(await p.inputValue('#page'), '2');
  await open(alpha);
  await p.waitForTimeout(300);
  assert.equal(await loc('.docTab').count(), 2);
  await p.reload();
  await ready();
  await reply(1);
  assert.equal(await loc('.docTab').count(), 2);
  assert.equal(calls.length, analyzed + 1);
  console.log(
    'Two profiles, agent selector, full page coverage, multi-tab generation, drafts, rename, deduplication and reload OK',
  );
  await click('#model');
  await loc('.providerMain').filter({ hasText: 'second' }).click();
  await ask('ask another model');
  await reply(2);
  assert.equal(calls.at(-1).auth, 'Bearer other-key');
  assert.equal(calls.at(-1).params.messages.length, 2);
  assert.match(calls.at(-1).content, /结论 ALP/);
  assert.doesNotMatch(calls.at(-1).content, /BET-PAGE/);
  await click('#goHome');
  await p.waitForFunction(() => document.querySelectorAll('.recentRow').length === 2);
  await p.screenshot({ path: 'previews/library.png' });
  await click('#usageBtn');
  await p.waitForFunction(() => document.querySelector('#quotas').innerText.includes('37.24'));
  const quota = await loc('#quotas').innerText();
  assert.match(quota, /75%/);
  assert.match(quota, /60%/);
  assert.match(quota, /505 Tokens/);
  assert.match(quota, /暂未配置/);
  assert.deepEqual(balances, [{ auth: 'Bearer alpha-key', method: 'GET' }]);
  assert.equal(await loc('#totals strong').last().innerText(), String(calls.length * 30));
  await p.screenshot({ path: 'previews/usage-full.png' });
  await click('#refreshQuota');
  await p.waitForFunction(() => !document.querySelector('#refreshQuota').disabled);
  assert.equal(quotaRequests, 2);
  assert.equal(balances.length, 2);
  await close('#usage');
  await p.selectOption('#defaultModel', 'local');
  await p.waitForFunction(() => !document.querySelector('#autoAnalyze').checked);
  await loc('.recentOpen').filter({ hasText: 'notes' }).click();
  assert.equal(await loc('#model strong').innerText(), 'reader');
  await ask('hold response');
  await p.waitForSelector('.docTab.running');
  await p.waitForTimeout(250);
  await click('#send');
  await reply(1);
  assert.match(await loc('.reply').last().innerText(), /已停止/);
  await click('#goHome');
  await p.uncheck('#cacheMode');
  await p.waitForFunction(() => document.querySelector('#cacheNote').textContent.includes('仅保存记录'));
  await p.reload();
  await ready();
  assert.equal(await loc('.docTab').count(), 0);
  const n = calls.length;
  await open(alpha);
  await reply(2);
  assert.equal(await loc('#model strong').innerText(), '本地 Qwen3');
  assert.equal(calls.length, n);
  await open(sample('paper.pdf', 'GAM', 1));
  await p.waitForFunction(() => document.querySelectorAll('.docTab').length === 2);
  assert.equal(await loc('.reply').count(), 0);
  assert.equal(calls.length, n);
  console.log(
    'Usage, budgets, API key separation, cancellation, history without cache and same-name files OK',
  );
  await click('#goHome');
  const id = await loc('#defaultModel option').filter({ hasText: 'reader' }).getAttribute('value');
  await p.selectOption('#defaultModel', id);
  await p.waitForSelector('#scanRow');
  await p.check('#scanMode');
  await p.waitForTimeout(150);
  await open(sample('scan.pdf', 'NOV', 3, { blank: 2 }));
  await p.waitForFunction(() => document.querySelector('#title').textContent === 'scan.pdf');
  await click('#analyze');
  await reply(0);
  assert.match(await loc('.coverage').innerText(), /图片 1 页/);
  assert.ok(
    calls.some((c) => Array.isArray(c.content) && c.content[1].image_url.url.startsWith('data:image/png')),
  );
  await click('#clear');
  await p.waitForSelector('#welcome');
  await click('#goHome');
  await p.waitForFunction(() => document.querySelectorAll('.recentRow').length === 4);
  await fill('#filter', 'scan');
  assert.equal(await loc('.recentRow').count(), 1);
  await click('.removeRecord');
  await p.waitForFunction(() => document.querySelector('#docCount').textContent === '3');
  const records = await p.evaluate(async () => {
    const db = await new Promise((r) => {
      const o = indexedDB.open('moye-library');
      o.onsuccess = () => r(o.result);
    });
    const get = (s) =>
      new Promise((r) => {
        const q = db.transaction(s).objectStore(s).getAll();
        q.onsuccess = () => r(q.result);
      });
    const chat = await get('chat'),
      usage = await get('usage'),
      files = await get('files');
    db.close();
    return { chat, usage, files };
  });
  assert.equal(records.files.length, 0);
  assert.ok(records.chat.length >= 4);
  assert.doesNotMatch(JSON.stringify(records), /alpha-key|other-key|data:image/);
  await fill('#filter', '');
  await p.check('#cacheMode');
  await p.waitForFunction(() => document.querySelector('#cacheNote').innerText.includes('256'));
  await open(sample('interrupted.pdf', 'NOV', 2));
  await p.waitForFunction(() => document.querySelector('#title').textContent === 'interrupted.pdf');
  await ask('hold response for reload');
  await p.waitForSelector('.docTab.running');
  await p.waitForTimeout(500);
  const interruptedCount = calls.length;
  await p.reload();
  await ready();
  await reply(0);
  assert.match(await loc('.reply .muted').innerText(), /上次生成未完成/);
  assert.ok((await loc('.user').innerText()).includes('hold response for reload'));
  assert.equal(calls.length, interruptedCount);
  assert.deepEqual(errors, []);
  console.log('Scanned pages, manual analysis, per-file deletion and history isolation OK');
} finally {
  await b.close();
  mock.closeAllConnections();
  mock.close();
}
