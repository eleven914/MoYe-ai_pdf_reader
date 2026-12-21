import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { sample } from './sample-fixture.mjs';

const calls = [],
  errors = [];
const mock = createServer(async (req, res) => {
  let data = '';
  req.setEncoding('utf8');
  for await (const part of req) data += part;
  calls.push(JSON.parse(data).messages.at(-1).content);
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ choices: [{ message: { content: '附件已接收' } }] }));
});
const browser = await chromium.launch({ channel: 'msedge', headless: true });
try {
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  const p = await browser.newPage({
    permissions: ['clipboard-read', 'clipboard-write'],
    viewport: { width: 1440, height: 900 },
  });
  p.setDefaultTimeout(10000);
  p.on('pageerror', (e) => errors.push(e.message));
  const click = (s) => p.click(s);
  const upload = (name, buffer, mimeType = 'application/octet-stream') =>
    p.setInputFiles('#attachmentInput', { name, buffer, mimeType });
  const send = async (q) => {
    const n = calls.length;
    await p.fill('#question', q);
    await click('#send');
    await p.locator('.replytools').nth(n).waitFor();
    await p.waitForFunction(() => !document.querySelector('#analyze').disabled);
    assert.equal(calls.length, n + 1);
    assert.ok(await p.isHidden('#quote'));
    return calls[n];
  };
  await p.goto('http://127.0.0.1:' + process.env.PDF_PORT);
  await p.waitForSelector('body[data-ready=true]');
  await p.setInputFiles('#file', sample('paper.pdf', 'PRIMARY'));
  await p.waitForSelector('.textLayer span');
  await p.fill('#question', '我的草稿');
  await p.evaluate(async () => {
    const c = document.createElement('canvas');
    c.width = 560;
    c.height = 130;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#f4f2ff';
    ctx.fillRect(0, 0, 560, 130);
    ctx.fillStyle = '#43369b';
    ctx.font = '30px sans-serif';
    ctx.fillText('Social graph   G = (U, E)', 105, 78);
    const blob = await new Promise((r) => c.toBlob(r));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  });
  await p.press('#question', 'Control+v');
  await p.waitForSelector('#preview img');
  const png = await p.getAttribute('#preview img', 'src');
  assert.match(png, /^data:image\/png;base64,/);
  assert.equal(await p.inputValue('#question'), '我的草稿');
  await click('#send');
  await p.waitForSelector('#config[open]');
  assert.equal(calls.length, 0);
  await p.fill('#endpoint', 'http://127.0.0.1:' + mock.address().port + '/v1');
  await p.fill('#modelName', 'vision-test');
  await click('#applyConfig');
  await p.locator('#config').waitFor({ state: 'hidden' });
  await p.locator('#composer').screenshot({ path: 'previews/attachment.png' });
  assert.equal((await send('解读图片'))[1].image_url.url, png);
  await p.reload();
  await p.waitForSelector('.replytools');
  await click('.replytools [title="重新回答"]');
  await p.locator('.replytools').nth(1).waitFor();
  assert.equal(calls[1][1].image_url.url, png);
  await click('.source');
  assert.equal(await p.getAttribute('#preview img', 'src'), png);
  await click('#unquote');
  const chooser = p.waitForEvent('filechooser');
  await click('#attach');
  await (
    await chooser
  ).setFiles({ name: '笔记.md', mimeType: 'text/plain', buffer: Buffer.from('原始文件内容') });
  await p.waitForSelector('#quote textarea');
  assert.equal(await p.inputValue('#quote textarea'), '原始文件内容');
  await upload('bad.exe', Buffer.from([1, 2]));
  await p.waitForFunction(() => document.querySelector('#toast').textContent.includes('支持常见'));
  assert.equal(await p.inputValue('#quote textarea'), '原始文件内容');
  await p.fill('#quote textarea', '校对后的内容');
  const text = await send('总结这段');
  assert.ok(text.includes('校对后的内容') && !text.includes('PRIMARY'));
  const zip = zipSync({
    'word/document.xml': strToU8(
      '<w:document xmlns:w="urn:w"><w:body><w:p><w:r><w:t>文档正文</w:t></w:r></w:p></w:body></w:document>',
    ),
  });
  await upload('资料.docx', Buffer.from(zip));
  await p.waitForSelector('#quote textarea');
  assert.ok((await send('解释文档')).includes('文档正文'));
  await p.evaluate(
    (bytes) => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File([new Uint8Array(bytes)], '参考.pdf', { type: 'application/pdf' }));
      for (const type of ['dragover', 'drop'])
        document
          .querySelector('#question')
          .dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
    },
    [...sample('ref.pdf', 'REFERENCE').buffer],
  );
  await p.waitForSelector('#quote textarea');
  assert.equal(await p.locator('.docTab').count(), 1);
  assert.ok((await send('翻译两页')).includes('REFERENCE-PAGE-2'));
  await p.evaluate(() => navigator.clipboard.writeText('普通文字'));
  await p.press('#question', 'Control+v');
  assert.equal(await p.inputValue('#question'), '普通文字');
  const txt = (name, content) => ({ name, buffer: Buffer.from(content), mimeType: 'text/plain' });
  const imageFile = {
    name: '社交关系图.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png.split(',')[1], 'base64'),
  };
  const rows = p.locator('.fileRow');
  await p.setInputFiles('#attachmentInput', [
    sample('参考论文.pdf', 'REF'),
    txt('读书笔记.md', '笔记内容'),
    imageFile,
  ]);
  await rows.nth(2).waitFor();
  assert.equal(await p.inputValue('#question'), '普通文字');
  await p.fill('#question', '结合笔记和图，解释论文里的社交关系。');
  await p.locator('#composer').screenshot({ path: 'previews/multi-attachments.png' });
  await rows.nth(1).locator('.fileOpen').click();
  await p.fill('#quote textarea', '修改后的笔记');
  await rows.first().locator('.fileRemove').click();
  await p.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const blob = await new Promise((r) => canvas.toBlob(r));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
  });
  await p.press('#question', 'Control+v');
  await rows.nth(2).waitFor();
  const second = await p.getAttribute('#preview img', 'src');
  assert.notEqual(second, png);
  const mixed = await send('比较两张图和笔记');
  assert.equal(mixed.length, 3);
  assert.ok(mixed[0].text.includes('修改后的笔记') && !mixed[0].text.includes('参考论文.pdf'));
  assert.deepEqual(
    mixed.slice(1).map((x) => x.image_url.url),
    [png, second],
  );
  await p.reload();
  await p.locator('.replytools').nth(5).waitFor();
  await p.locator('.source').last().click();
  await rows.nth(2).waitFor();
  assert.equal(await p.inputValue('#quote textarea'), '修改后的笔记');
  await p.fill('#quote textarea', '不应影响历史');
  await click('#unquote');
  await p.locator('.replytools [title="重新回答"]').last().click();
  await p.locator('.replytools').nth(6).waitFor();
  assert.deepEqual(calls[6], mixed);
  await p.setInputFiles('#attachmentInput', [
    txt('A.txt', '第一份'),
    { name: '坏文件.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('bad') },
    txt('B.txt', '第二份'),
  ]);
  await rows.nth(1).waitFor();
  const group = await send('比较附件');
  assert.ok(group.includes('第一份') && group.includes('第二份') && !group.includes('坏文件'));
  await p.setInputFiles(
    '#attachmentInput',
    Array.from({ length: 11 }, (_, i) => txt(i + '.txt', '内容' + i)),
  );
  await rows.nth(9).waitFor();
  assert.equal(await rows.count(), 10);
  await rows.nth(9).locator('.fileOpen').click();
  assert.equal(await p.inputValue('#quote textarea'), '内容9');
  await click('#unquote');
  // An accepted send removes only the submitted files even if another is added in flight.
  await p.setInputFiles('#attachmentInput', [txt('first.txt', 'one'), txt('second.txt', 'two')]);
  await rows.nth(1).waitFor();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  await p.route(
    '**/ask',
    async (route) => {
      await gate;
      await route.continue();
    },
    { times: 1 },
  );
  await p.fill('#question', '提交两个文件');
  await click('#send');
  await p.waitForSelector('.docTab.running');
  try {
    await upload('next.txt', Buffer.from('next'));
    await rows.nth(2).waitFor();
  } finally {
    release();
  }
  await p.locator('.replytools').nth(8).waitFor();
  assert.equal(await p.inputValue('#quote textarea'), 'next');
  assert.ok(!calls[8].includes('next'));
  assert.deepEqual(errors, []);
  console.log(
    'Clipboard PNG, text paste, history retry, file picker, DOCX, PDF drop, mixed multi-file requests, removal, limits and in-flight cleanup OK',
  );
} finally {
  await browser.close();
  mock.closeAllConnections();
  mock.close();
}
