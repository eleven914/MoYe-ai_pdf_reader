import { sample } from './sample-fixture.mjs';
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: ['--disable-gpu', '--disable-extensions'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.setDefaultTimeout(15000);
page.on('pageerror', (err) => console.log('ERROR', err.message));
page.on('console', (m) => {
  if (['warning', 'error'].includes(m.type())) console.log(m.type(), m.text().slice(0, 320));
});
page.on('response', (r) => {
  if (!r.ok()) console.log('response', r.url(), r.status());
});
async function snap(name) {
  await page.screenshot({ path: 'previews/' + name + '.png' });
}
try {
  await page.goto('http://127.0.0.1:' + (process.env.PDF_PORT || 17836));
  await page.click('#demo');
  await page.waitForTimeout(2000);
  await snap('initial');
  await page.waitForSelector('.textLayer span');
  const target = page
    .locator('.sheet')
    .first()
    .locator('.textLayer span')
    .filter({ hasText: /recommendation/i })
    .first();
  const b = await target.boundingBox();
  console.log('target', await target.innerText(), b);
  await page.mouse.move(b.x + 1, b.y + b.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(Math.min(b.x + b.width - 1, b.x + 335), b.y + b.height * 0.5, { steps: 15 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  await snap('selection');
  console.log('source', await page.inputValue('#quote textarea'));
  await page.click('#menu [data-action=ask]');
  await page.fill('#question', '用一句话解释这段文字。');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.replytools', { timeout: 100000 });
  console.log('response', (await page.innerText('.reply')).slice(0, 500));
  await snap('response');
  assert.ok((await page.innerText('.reply')).length > 6);
  await page.click('#unquote');
  await page.click('#ocr');
  const canvas = await page.locator('.sheet canvas').first().boundingBox();
  await page.mouse.move(canvas.x + canvas.width * 0.06, canvas.y + canvas.height * 0.062);
  await page.mouse.down();
  await page.mouse.move(canvas.x + canvas.width * 0.96, canvas.y + canvas.height * 0.155, { steps: 8 });
  await page.mouse.up();
  await page.waitForSelector('#preview img');
  assert.ok(await page.locator('#preview img').evaluate((img) => img.naturalWidth > 100));
  assert.ok(await page.isVisible('#visionTip'));
  await snap('region');
  await page.click('#next');
  await page.waitForTimeout(380);
  assert.equal(await page.inputValue('#page'), '2');
  await page.click('#find');
  await page.fill('#finder input', 'orthogonal');
  await page.waitForTimeout(1200);
  console.log(
    'find',
    await page.innerText('#finder span'),
    await page.evaluate(() => CSS.highlights.get('focusHit')?.size),
  );
  await snap('search');
  await page.keyboard.press('Escape');
  await page.setInputFiles('#file', sample('second.pdf', 'SECOND'));
  await page.waitForTimeout(1500);
  assert.equal(await page.innerText('#title'), 'second.pdf');
  assert.equal(await page.locator('.reply').count(), 0);
  await page.click('#plus');
  await page.waitForTimeout(600);
  await snap('other');
  console.log('opened', await page.innerText('#title'), await page.innerText('#pages'));
  await page.setViewportSize({ width: 390, height: 780 });
  await page.reload();
  await page.waitForTimeout(1500);
  await snap('phone');
} finally {
  await browser.close();
}
