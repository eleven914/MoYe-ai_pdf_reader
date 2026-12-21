import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
const requests = [];
const mock = createServer(async (req, res) => {
  let data = '';
  for await (const block of req) data += block;
  requests.push(JSON.parse(data).messages.at(-1).content);
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { content: '图片已接收' } }] }));
});
await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
const b = await chromium.launch({ channel: 'msedge', headless: true });
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
p.setDefaultTimeout(12000);
let ocr = 0;
p.on('request', (r) => {
  if (r.url().endsWith('/ocr')) ocr++;
});
const errors = [];
p.on('pageerror', (e) => errors.push(e.message));
const quick = (action) => p.locator('#imageActions [data-action="' + action + '"]');
async function cleared() {
  await p.locator('#preview').waitFor({ state: 'hidden' });
  assert.ok(await p.locator('#quote').isHidden());
  assert.ok(await p.locator('#imageActions').isHidden());
  assert.equal(await p.getAttribute('#preview img', 'src'), null);
  assert.match(await p.innerText('#scope'), /当前页/);
}
async function restore() {
  await p.locator('.source').first().click();
  await p.waitForSelector('#imageActions');
  assert.equal(await p.getAttribute('#preview img', 'src'), image);
}
async function sent(n) {
  await p
    .locator('.replytools')
    .nth(n - 1)
    .waitFor();
  await p.waitForFunction(() => !document.querySelector('#analyze').disabled);
  assert.equal(requests.length, n);
}
let image;
try {
  await p.goto('http://127.0.0.1:' + (process.env.PDF_PORT || 17836));
  await p.click('#demo');
  await p.waitForSelector('.textLayer span');
  await p.fill('#page', '3');
  await p.press('#page', 'Enter');
  await p.waitForSelector('.sheet[data-page="3"] .textLayer span');
  await p.waitForTimeout(500);
  await p.click('#ocr');
  const rect = await p.locator('.sheet[data-page="3"] canvas').boundingBox();
  await p.mouse.move(rect.x + 0.513 * rect.width, rect.y + 0.106 * rect.height);
  await p.mouse.down();
  await p.mouse.move(rect.x + 0.922 * rect.width, rect.y + 0.232 * rect.height, { steps: 12 });
  await p.mouse.up();
  await p.waitForSelector('#preview img');
  image = await p.getAttribute('#preview img', 'src');
  assert.ok(image.startsWith('data:image/png;base64,iVBORw0KGgo'));
  assert.ok(await p.isVisible('#visionTip'));
  const actions = p.locator('#imageActions');
  assert.deepEqual(await actions.locator('button').allTextContents(), ['提问', '解释', '翻译']);
  const [preview, buttons, input] = await Promise.all(
    ['#preview', '#imageActions', '#question'].map((s) => p.locator(s).boundingBox()),
  );
  assert.ok(buttons.y >= preview.y + preview.height && input.y >= buttons.y + buttons.height);
  await quick('ask').click();
  assert.ok(await p.evaluate(() => document.activeElement === document.querySelector('#question')));
  assert.equal(requests.length, 0);
  await p.click('#send'); // An empty question does not consume the image.
  assert.ok(await p.isVisible('#preview'));
  await p.click('#preview');
  await p.waitForSelector('#largeImage img');
  await p.click('#largeImage button');
  await p.fill('#question', '请解释截图中的公式');
  await quick('explain').click();
  await p.waitForSelector('#config[open]');
  assert.equal(await p.inputValue('#provider'), 'api');
  assert.equal(requests.length, 0);
  assert.equal(await p.getAttribute('#preview img', 'src'), image);
  await p.fill('#endpoint', 'http://127.0.0.1:' + mock.address().port + '/v1');
  await p.fill('#modelName', 'vision-test');
  await p.click('#applyConfig');
  await p.locator('#config').waitFor({ state: 'hidden' });
  await p.waitForTimeout(3400);
  await p.screenshot({ path: 'previews/image-question.png' });
  await p.click('#send');
  await cleared();
  await sent(1);
  assert.match(requests[0][0].text, /请解释截图中的公式/);

  await p.fill('#question', '继续');
  await p.press('#question', 'Enter');
  await sent(2);
  assert.equal(typeof requests[1], 'string', 'follow-up must not re-upload the image');

  await restore();
  await p.fill('#question', '保留这个草稿');
  await quick('translate').click();
  await sent(3);
  await cleared();
  assert.match(requests[2][0].text, /翻译/);
  assert.equal(await p.inputValue('#question'), '保留这个草稿');
  await restore();
  await quick('explain').click();
  await sent(4);
  await cleared();
  assert.match(requests[3][0].text, /解释图中/);
  await restore();
  await quick('ask').click();
  await p.fill('#question', '键盘发送');
  await p.press('#question', 'Enter');
  await sent(5);
  await cleared();
  assert.ok(!(await p.evaluate(() => JSON.stringify(localStorage).includes('data:image/'))));

  await p.reload();
  await p.locator('.replytools').nth(4).waitFor();
  await cleared();
  await p.locator('.replytools button[title="重新回答"]').first().click();
  await sent(6);
  await cleared();
  for (const i of [0, 2, 3, 4, 5]) {
    assert.equal(requests[i][1].type, 'image_url');
    assert.equal(requests[i][1].image_url.url, image);
    assert.ok(requests[i][0].text.includes('第 3 页'));
  }
  await restore();
  await p.locator('#composer').screenshot({ path: 'previews/screenshot-actions.png' });
  let release;
  const gate = new Promise((r) => {
    release = r;
  });
  await p.route(
    '**/ask',
    async (route) => {
      await gate;
      await route.continue();
    },
    { times: 1 },
  );
  await quick('translate').click();
  await p.waitForSelector('.docTab.running');
  await p.click('#ocr');
  const box = await p.locator('.sheet[data-page="3"] canvas').boundingBox();
  await p.mouse.move(box.x + box.width * 0.12, box.y + box.height * 0.13);
  await p.mouse.down();
  await p.mouse.move(box.x + box.width * 0.43, box.y + box.height * 0.24, { steps: 10 });
  await p.mouse.up();
  await p.waitForFunction(
    (old) => document.querySelector('#preview img').getAttribute('src') !== old,
    image,
  );
  const nextImage = await p.getAttribute('#preview img', 'src');
  assert.ok(nextImage?.startsWith('data:image/png'));
  release();
  await sent(7);
  assert.equal(requests[6][1].image_url.url, image);
  assert.equal(
    await p.getAttribute('#preview img', 'src'),
    nextImage,
    'an earlier submission must not clear a newer screenshot',
  );
  await p.click('#unquote');
  await cleared();
  assert.equal(ocr, 0);
  assert.deepEqual(errors, []);
  console.log(
    'Screenshot buttons, one-shot click/Enter, draft, history retry, attachment isolation and no OCR OK',
  );
} finally {
  await b.close();
  mock.closeAllConnections();
  mock.close();
}
