import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { sample } from './sample-fixture.mjs';

const calls = [],
  errors = [];
const mock = createServer(async (req, res) => {
  let data = '';
  req.setEncoding('utf8');
  for await (const chunk of req) data += chunk;
  calls.push(JSON.parse(data).messages.at(-1).content);
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { content: '测试回答' } }] }));
});
const origin = 'http://127.0.0.1:' + (process.env.PDF_PORT || 17836);
const example = '为这段选取的文段举一个例子便于我理解';
const explain = '请先用一句话说明主旨。\n再用通俗的比喻解释。';
const translation = {
  text: '逐句中英对照，术语加粗。',
  image: '翻译图中文字并保留公式。',
  page: '整页翻译成法语。',
};
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const p = await ctx.newPage();
  p.setDefaultTimeout(9000);
  p.on('pageerror', (e) => errors.push(e.message));
  const loc = (s) => p.locator(s);
  const click = (s) => loc(s).click();
  const selectAction = (name) => loc('#shortcutList').getByRole('button', { name, exact: true }).click();
  const ready = () => p.waitForSelector('body[data-ready=true]');
  const prompt = loc('#shortcutPrompt');
  const firstSpan = loc('.sheet[data-page="1"] .textLayer span').first();
  const save = async () => {
    await click('#saveShortcuts');
    await loc('#shortcutDialog').waitFor({ state: 'hidden' });
  };
  async function selectText() {
    await firstSpan.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    });
    await loc('#menu').waitFor();
    assert.equal(await p.inputValue('#quote textarea'), 'ALPHA-PAGE-1');
  }
  async function crop() {
    await click('#ocr');
    const box = await loc('.sheet[data-page="1"] canvas').boundingBox();
    await p.mouse.move(box.x + box.width * 0.044, box.y + box.height * 0.035);
    await p.mouse.down();
    await p.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.15, { steps: 12 });
    await p.mouse.up();
    await loc('#preview img').waitFor();
    const png = await p.getAttribute('#preview img', 'src');
    assert.match(png, /^data:image\/png;base64,/);
    return png;
  }
  async function send(target, expected, source) {
    const n = calls.length;
    await target.click();
    await loc('.replytools').nth(n).waitFor();
    await p.waitForFunction(() => !document.querySelector('#analyze').disabled);
    assert.equal(calls.length, n + 1);
    const content = calls[n];
    if (source.startsWith('data:')) {
      assert.equal(content[1].image_url.url, source);
      assert.ok(content[0].text.endsWith('问题：' + expected));
      assert.ok(await loc('#preview').isHidden());
      assert.ok(await loc('#imageActions').isHidden());
    } else {
      assert.equal(typeof content, 'string');
      assert.ok(content.includes(source));
      assert.ok(content.endsWith('问题：' + expected));
    }
  }
  await p.goto(origin);
  await ready();
  await click('#quickSettings');
  assert.match(await prompt.inputValue(), /通俗的中文/);
  await prompt.fill(explain);
  await selectAction('翻译');
  await click('#separatePrompts');
  for (const [key, value] of Object.entries(translation)) {
    await click('[data-context="' + key + '"]');
    assert.match(await prompt.inputValue(), /翻译成简体中文/);
    await prompt.fill(value);
  }
  await click('#addShortcut');
  await click('#saveShortcuts');
  assert.match(await p.innerText('#shortcutError'), /名称/);
  await click('#exampleShortcut');
  assert.equal(await p.inputValue('#shortcutName'), '举例');
  assert.equal(await prompt.inputValue(), example);
  await loc('#shortcutDialog').screenshot({ path: 'previews/shortcuts.png' });
  await save();
  await click('#quickSettings');
  await click('#addShortcut');
  await p.fill('#shortcutName', '解释');
  await click('#saveShortcuts');
  assert.match(await p.innerText('#shortcutError'), /已存在/);
  await p.fill('#shortcutName', '对比');
  await click('#saveShortcuts');
  assert.match(await p.innerText('#shortcutError'), /提示词/);
  await click('#removeShortcut');
  await selectAction('解释');
  await click('#restoreShortcut');
  assert.match(await prompt.inputValue(), /通俗的中文/);
  await click('#shortcutDialog .shortcutFooter [data-close]');
  await p.reload();
  await ready();
  await p.setInputFiles('#file', sample('示例论文.pdf', 'ALPHA', 2, { dense: true }));
  await firstSpan.waitFor();
  await click('#settings');
  await p.selectOption('#provider', 'api');
  await p.fill('#endpoint', 'http://127.0.0.1:' + mock.address().port + '/v1');
  await p.fill('#modelName', 'vision-test');
  await click('#applyConfig');
  await loc('#config').waitFor({ state: 'hidden' });
  assert.equal(calls.length, 0);
  assert.equal(await loc('#prompts [data-custom]').innerText(), '举例');
  await send(loc('#prompts [data-action="translate"]'), translation.page, 'ALPHA-PAGE-1');
  await selectText();
  await loc('#menu').screenshot({ path: 'previews/shortcuts-text.png' });
  await send(loc('#menu [data-custom]'), example, 'ALPHA-PAGE-1');
  assert.equal(await p.inputValue('#quote textarea'), 'ALPHA-PAGE-1');
  await p.fill('#quote textarea', 'Edited selection');
  await send(loc('#imageActions [data-action="translate"]'), translation.text, 'Edited selection');
  await p.fill('#question', explain);
  await send(loc('#imageActions [data-action="explain"]'), explain, 'Edited selection');
  assert.equal(await p.inputValue('#question'), explain, 'A matching draft is independent of the shortcut');
  await p.fill('#question', '');
  const png = await crop();
  await loc('#composer').screenshot({ path: 'previews/shortcuts-image.png' });
  await click('#editShortcuts');
  await selectAction('翻译');
  assert.ok(await p.isChecked('#separatePrompts'));
  assert.equal(await prompt.inputValue(), translation.image);
  await loc('#shortcutDialog').screenshot({ path: 'previews/shortcuts-context.png' });
  await click('#separatePrompts');
  assert.equal(await prompt.inputValue(), translation.image);
  await click('#separatePrompts');
  await click('[data-context="page"]');
  assert.equal(await prompt.inputValue(), translation.page);
  await click('[data-context="text"]');
  assert.equal(await prompt.inputValue(), translation.text);
  await p.keyboard.press('Escape');
  assert.equal(await p.getAttribute('#preview img', 'src'), png);
  await send(loc('#imageActions [data-custom]'), example, png);
  await loc('.source').nth(4).click();
  await send(loc('#imageActions [data-action="translate"]'), translation.image, png);
  await loc('.source').nth(4).click();
  await send(loc('#imageActions [data-action="explain"]'), explain, png);
  await click('#quickSettings');
  await selectAction('举例');
  await p.fill('#shortcutName', '找反例');
  await prompt.fill('请给出一个反例 / counterexample');
  await save();
  await p.reload();
  await ready();
  await loc('.replytools').nth(6).waitFor();
  await send(loc('.replytools button[title="重新回答"]').nth(4), example, png);
  await selectText();
  assert.equal(await loc('#menu [data-custom]').innerText(), '找反例');
  await send(loc('#menu [data-custom]'), '请给出一个反例 / counterexample', 'ALPHA-PAGE-1');
  await selectText();
  await click('#menu [data-quick-settings]');
  await selectAction('找反例');
  await click('#removeShortcut');
  await selectAction('解释');
  await click('#restoreShortcut');
  await save();
  assert.equal(await loc('[data-custom]').count(), 0);
  await send(
    loc('#imageActions [data-action="explain"]'),
    '请用通俗的中文解释这段话，并举一个简短的例子。',
    'ALPHA-PAGE-1',
  );
  assert.ok(
    !(await p.evaluate(() => localStorage.getItem('moye:quick-actions:1').includes('ALPHA-PAGE-1'))),
  );
  await click('#unquote');
  await click('#scope');
  await send(loc('#imageActions [data-action="translate"]'), translation.page, 'ALPHA-PAGE-1');
  assert.ok(await loc('#imageActions').isHidden());

  // Another open window receives saved actions without touching either PDF.
  await click('#quickSettings');
  await prompt.fill('临时草稿');
  const other = await ctx.newPage();
  other.on('pageerror', (e) => errors.push(e.message));
  other.setDefaultTimeout(7000);
  await other.goto(origin);
  await other.waitForSelector('body[data-ready=true]');
  await other.click('#quickSettings');
  await other.click('#addShortcut');
  await other.click('#exampleShortcut');
  await other.click('#saveShortcuts');
  await loc('#menu [data-custom]').waitFor({ state: 'attached' });
  assert.equal(await loc('#menu [data-custom]').textContent(), '举例');
  await other.close();
  assert.match(await p.innerText('#shortcutError'), /其他窗口/);
  let conflict = false;
  p.once('dialog', async (dialog) => {
    conflict = /覆盖其他窗口/.test(dialog.message());
    await dialog.dismiss();
  });
  await click('#saveShortcuts');
  assert.ok(conflict);
  assert.equal(await prompt.inputValue(), '临时草稿');
  await p.keyboard.press('Escape');

  await p.setViewportSize({ width: 360, height: 740 });
  await click('#quickSettings');
  await selectAction('举例');
  await loc('#shortcutDialog').screenshot({ path: 'previews/shortcuts-mobile.png' });
  await click('#separatePrompts');
  await click('[data-context="image"]');
  await prompt.fill('   ');
  await click('[data-context="text"]');
  await click('#saveShortcuts');
  assert.ok(await loc('#shortcutError').isVisible());
  assert.equal(await loc('#promptContexts .active').getAttribute('data-context'), 'image');
  await prompt.fill('请用一张表格举例。');
  for (let n = 0; n < 10; n++) {
    await click('#addShortcut');
    await p.fill('#shortcutName', n === 0 ? '<b>特别长的快捷操作按钮名称</b>' : '操作 ' + n);
    await prompt.fill('第 ' + n + ' 号操作');
  }
  await save();
  assert.equal(await loc('#imageActions [data-custom] b').count(), 0);
  assert.equal(await loc('#imageActions [data-custom]').count(), 11);
  if (await loc('#ai').isVisible()) await click('#closeAI');
  await selectText();
  const bounds = await loc('#menu').boundingBox();
  assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 360);
  await send(loc('#menu [data-custom]').last(), '第 9 号操作', 'ALPHA-PAGE-1');
  const [bar, input, composer] = await Promise.all(
    ['#imageActions', '#question', '#composer'].map((selector) => loc(selector).boundingBox()),
  );
  assert.ok(bar.y + bar.height <= input.y && composer.x + composer.width <= 360);
  await send(loc('#imageActions [data-custom]').last(), '第 9 号操作', 'ALPHA-PAGE-1');
  await click('#scope');
  assert.ok(await loc('#imageActions').isHidden());
  await click('#scope');
  assert.ok(await loc('#imageActions').isVisible());
  assert.deepEqual(errors, []);
  console.log(
    'Shortcut defaults, custom actions, split prompts, text, image, page, persistence and retry OK',
  );
} finally {
  await browser.close();
  mock.closeAllConnections();
  mock.close();
}
