import assert from 'node:assert/strict';
import { balance, apiModels, remote } from './provider.mjs';
import { parseLimits } from './codex.mjs';
import { partition } from './src/partition.js';

const original = globalThis.fetch;
const api = { url: 'https://api.deepseek.com/v1', key: 'mock-only', model: 'example' };
const signal = new AbortController().signal;
const input = { system: 'sample', scope: 'test', question: 'question', history: [], text: 'material' };
const stream = (s) => new Response(s, { headers: { 'content-type': 'text/event-stream' } });
const received = [];
try {
  let called = 0;
  globalThis.fetch = async (url, options) => {
    called++;
    assert.equal(options.headers.authorization, 'Bearer mock-only');
    assert.equal(options.redirect, 'error');
    if (url.href === 'https://api.deepseek.com/user/balance')
      return Response.json({
        balance_infos: [
          { total_balance: '20.08', currency: 'CNY' },
          { total_balance: '0', currency: 'USD' },
        ],
      });
    if (url.href === 'https://openrouter.ai/api/v1/key')
      return Response.json({ data: { usage: 7.04, limit_remaining: 12.96 } });
    if (url.href === 'https://example.com/wallet') return Response.json({ data: [{ remaining: -0.5 }] });
    if (url.href === 'https://api.deepseek.com/v1/models')
      return Response.json({ data: [{ id: 'beta' }, { id: 'alpha' }, { id: 'alpha' }] });
    throw Error('unexpected route');
  };
  assert.deepEqual(
    (await balance(api, signal)).rows.map((r) => r.value),
    ['20.08', '0'],
  );
  assert.deepEqual(
    (await balance({ ...api, url: 'https://openrouter.ai/api/v1' }, signal)).rows.map((r) => r.value),
    ['7.04', '12.96'],
  );
  const config = {
    ...api,
    url: 'https://example.com/path/v1',
    balancePath: '/wallet',
    balanceField: 'data.0.remaining',
    balanceUnit: 'points',
  };
  assert.equal((await balance(config, signal)).rows[0].value, '-0.5');
  assert.deepEqual((await apiModels({ ...api, url: api.url + '/chat/completions' }, signal)).models, [
    'alpha',
    'beta',
  ]);
  for (const path of [
    'https://elsewhere.example/get',
    '//elsewhere.example/get',
    '/\\elsewhere',
    '/user?key=bad',
    '/wrong#query',
  ]) {
    await assert.rejects(() => balance({ ...config, balancePath: path }, signal));
  }
  await assert.rejects(() => balance({ ...api, url: 'http://api.deepseek.com/v1' }, signal));
  await assert.rejects(() => balance({ ...api, url: 'https://api.deepseek.com.example.org/v1' }, signal));
  assert.equal(called, 4);
  let attempts = 0;
  globalThis.fetch = async (url, opts) => {
    assert.equal(url.href, api.url + '/chat/completions');
    const body = JSON.parse(opts.body);
    if (!attempts++) {
      assert.equal(body.stream_options.include_usage, true);
      return Response.json({ error: 'unsupported stream_options' }, { status: 400 });
    }
    assert.equal(body.stream_options, undefined);
    return stream(
      'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: {"usage":{"prompt_tokens":15,"completion_tokens":3,"total_tokens":18}}\n\ndata: [DONE]',
    );
  };
  await remote(input, api, (v) => received.push(v), signal);
  assert.equal(attempts, 2);
  assert.deepEqual(received, [{ delta: 'ok' }, { usage: { input: 15, output: 3, total: 18 } }]);
  attempts = 0;
  globalThis.fetch = async () => {
    attempts++;
    return Response.json({ error: 'invalid model' }, { status: 400 });
  };
  await assert.rejects(() => remote(input, api, () => {}, signal), /400/);
  assert.equal(attempts, 1);
  globalThis.fetch = async () => stream('data: {"choices":[{"delta":{"content":"partial"}}]}\n');
  await assert.rejects(() => remote(input, api, () => {}, signal), /完整/);
  globalThis.fetch = async () =>
    Response.json(
      { choices: [{ message: { content: 'complete' } }], usage: { total_tokens: 5 } },
      { headers: { 'x-ratelimit-remaining-tokens': '0', 'x-ratelimit-remaining-requests': '19' } },
    );
  received.length = 0;
  await remote(input, api, (v) => received.push(v), signal);
  assert.equal(received[0].rate.tokens, 0);
  assert.equal(received[0].rate.requests, 19);
  assert.equal(received.at(-1).usage.total, 5);
  console.log(
    'Balance formats, same-site checks, no redirects, API discovery, fallback, stream and rate reporting OK',
  );
} finally {
  globalThis.fetch = original;
}
const limits = {
  limitName: 'codex',
  primary: { windowDurationMins: 300, usedPercent: 70, resetsAt: 99 },
  secondary: { windowDurationMins: 10080, usedPercent: 21 },
};
const rate = parseLimits({ rateLimits: limits, rateLimitsByLimitId: { codex: limits } });
assert.deepEqual(
  rate.limits.map((l) => l.window),
  [300, 10080],
);
assert.deepEqual(
  rate.limits.map((l) => 100 - l.used),
  [30, 79],
);
assert.throws(() => parseLimits({}), /额度/);
const tag = '【第 1 页】\n',
  source = 'ABCDEFGHIJKLMNOP😀公式 n + 1\n'.repeat(1500);
const parts = partition([{ tag, text: source }], 720, Buffer.byteLength);
assert.equal(parts.map((x) => x.text.slice(tag.length)).join(''), source);
assert.ok(parts.every((x) => Buffer.byteLength(x.text) <= 720 && x.text.isWellFormed()));
const imageMixed = partition(
  [{ text: 'first' }, { imagePage: 2 }, { text: 'third' }],
  100,
  Buffer.byteLength,
);
assert.equal(imageMixed[1].imagePage, 2);
assert.equal(imageMixed[2].text, 'third');
console.log('Codex limits and lossless Unicode document partitioning OK');
