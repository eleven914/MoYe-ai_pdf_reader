import { sample } from './sample-fixture.mjs';
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
const origin = 'http://127.0.0.1:' + (process.env.PDF_PORT || 17836);
const b = await chromium.launch({ channel: 'msedge', headless: true });
const p = await b.newPage({ viewport: { width: 1400, height: 885 } });
p.setDefaultTimeout(20000);
const requests = [],
  errors = [];
p.on('pageerror', (e) => errors.push(e.message));
p.on('request', (r) => {
  if (!r.url().endsWith('/ask')) return;
  const data = r.postDataJSON();
  requests.push(data);
});
try {
  await p.goto(origin);
  await p.waitForSelector('body[data-ready="true"]');
  assert.equal(await p.inputValue('#defaultModel'), 'local');
  assert.equal(await p.isChecked('#autoAnalyze'), false);
  await p.check('#autoAnalyze');
  await p.setInputFiles('#file', sample('analysis.pdf', 'ANALYSIS', 12, { dense: true }));
  await p.waitForSelector('.replytools', { timeout: 1200000 });
  assert.equal(await p.locator('.reply .muted').count(), 0);
  const count = Number(await p.innerText('#pages'));
  assert.equal(count, 12);
  assert.ok(requests.every((q) => !q.api && !q.agent));
  assert.ok(requests.length > 1);
  for (let n = 1; n <= count; n++)
    assert.ok(
      requests.some((q) => q.text.includes('【第 ' + n + ' 页】')),
      'page ' + n,
    );
  assert.match(await p.innerText('.coverage'), /12 \/ 12/);
  const result = await p.locator('.reply').innerText();
  assert.ok(result.length > 100);
  await p.screenshot({ path: 'previews/localGuide.png' });
  await p.click('#goHome');
  await p.waitForFunction(
    (n) => Number(document.querySelector('#monthCalls').innerText) === n,
    requests.length,
  );
  assert.ok(Number((await p.innerText('#monthTokens')).replaceAll(',', '')) > 0);
  console.log(
    'Local full guide:',
    count,
    'pages,',
    requests.length,
    'model calls,',
    await p.innerText('#monthTokens'),
    'tokens',
  );
  const before = requests.length;
  await p.locator('.tabClose').click();
  await p.reload();
  await p.waitForSelector('body[data-ready="true"]');
  await p.click('.recentOpen');
  await p.waitForSelector('.replytools');
  assert.equal(await p.innerText('.reply'), result);
  assert.equal(requests.length, before);
  assert.deepEqual(errors, []);
  console.log('All pages accounted for, local guide reopened without new inference.');
} finally {
  await b.close();
}
