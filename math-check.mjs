import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';

const sample = String.raw`**问题定义。** 我们研究社交推荐，其中用户集合为 \(U\)，物品集合为 \(V\)，交互集合为 \(E_I \subseteq U \times V\)，有向社交关系集合为 \(E_S \subseteq U \times U\)，构成交互图 \(G_I = (U \cup V, E_I)\) 和社交图 \(G_S = (U, E_S)\)。有向关系 \((u,v) \in E_S\) 写作 \(u \leftarrow v\)，表示邻居 \(v\) 向目标用户 \(u\) 注入一条社交消息。图推荐器通过逐层消息传递学习嵌入；我们将第 \(l\) 层用户/物品嵌入记为 \(h_u^{(l)}, h_i^{(l)} \in \mathbb{R}^D\)，其中 \(D\) 表示嵌入维度，\(l=0\) 表示可训练的 ID 嵌入。排序目标是使用点积评分 \(\hat{y}_{ui}=h_u^\top h_i\) 进行 top-\(K\) 检索。以下所有分析均在训练划分上进行，以避免测试泄漏。`;
const other =
  String.raw`**行内** $x_i^2$，普通括号 (PDF)。
\[
\begin{aligned}
a_1 &= \frac{x_1}{y_2} \\
b_2 &= \sqrt{x_1^2+y_2^2}
\end{aligned}
\]
$$\sum_{i=1}^n x_i + \sum_{i=1}^n y_i = \sum_{i=1}^n (x_i+y_i) + \underbrace{0+0+0+0+0+0+0+0}_{0}$$
` +
  '\n行内代码 `\\(x\\)`\n\n```js\nconst expr = "$x$";\n```\n\n' +
  String.raw`行内旧格式 (E_I \subseteq U \times V) 和 ((u,v) \in E_S)。
无法解析的 \(\notARealCommand{X}\)，其后 \(v^2\)。
<img src=x onerror=alert(1)>`;
const send = (res, content) =>
  res.write('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n');
let finish;
const mock = createServer((req, res) => {
  req.resume();
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  send(res, sample.slice(0, sample.indexOf('G_I')));
  finish = () => {
    send(res, sample.slice(sample.indexOf('G_I')) + '\n\n' + other);
    res.end('data: [DONE]\n\n');
  };
});
await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ channel: 'msedge', headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 940 }, deviceScaleFactor: 1.5 });
page.setDefaultTimeout(10000);
const errors = [];
page.on('pageerror', (err) => errors.push(err.message));
page.on('console', (msg) => {
  if (msg.type() === 'error') errors.push(msg.text());
});
async function verify() {
  await page.waitForSelector('.replytools');
  await page.evaluate(() => document.fonts.ready);
  const reply = page.locator('.reply');
  assert.equal(await reply.locator('.katex').count(), 22);
  assert.equal(await reply.locator('.katex-display').count(), 2);
  assert.equal(await reply.locator('.katex-error,img').count(), 0);
  assert.deepEqual(await reply.locator('code').allTextContents(), ['\\(x\\)', 'const expr = "$x$";\n']);
  assert.ok((await reply.innerText()).includes('普通括号 (PDF)'));
  assert.ok((await reply.innerText()).includes('\\notARealCommand'));
  assert.ok(await page.evaluate(() => document.fonts.check('16px KaTeX_Main')));
  assert.ok(await page.locator('#thread').evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
  assert.ok(
    await reply
      .locator('.math-block')
      .last()
      .evaluate((n) => n.scrollWidth > n.clientWidth),
  );
  assert.deepEqual(errors, []);
}
try {
  await page.goto('http://127.0.0.1:' + (process.env.PDF_PORT || 17836));
  await page.click('#demo');
  await page.waitForSelector('.textLayer span');
  await page.click('#settings');
  await page.selectOption('#provider', 'api');
  await page.fill('#endpoint', 'http://127.0.0.1:' + mock.address().port + '/v1');
  await page.fill('#modelName', 'deepseek-flash');
  await page.click('#config .primary');
  await page.locator('#config').waitFor({ state: 'hidden' });
  assert.equal(await page.innerText('#model strong'), 'deepseek-flash');
  await page.fill('#question', '请解释问题定义');
  await page.press('#question', 'Enter');
  await page.waitForSelector('.reply .katex');
  console.log('streamed math', await page.locator('.reply .katex').count());
  finish();
  await verify();
  await page.reload();
  await verify();
  await page
    .locator('.answer')
    .first()
    .evaluate((el) => el.scrollIntoView({ block: 'start' }));
  const header = await page.locator('.answer .by').boundingBox();
  const first = await page.locator('.reply p').first().boundingBox();
  await page.screenshot({
    path: 'previews/math.png',
    clip: {
      x: first.x - 14,
      y: header.y - 3,
      width: first.width + 28,
      height: first.y + first.height - header.y + 15,
    },
  });
  console.log('Rendered 22 formulas, preserved code and recovered from invalid TeX. Reload passed.');
} finally {
  await browser.close();
  mock.closeAllConnections();
  mock.close();
}