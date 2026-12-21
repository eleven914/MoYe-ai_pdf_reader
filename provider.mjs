function baseUrl(config) {
  const url = new URL(config.url);
  if (
    url.protocol !== 'https:' &&
    !(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
  )
    throw Error('远程接口需使用 HTTPS，本机可使用 HTTP。');
  if (url.username || url.password || url.search || url.hash)
    throw Error('请检查接口地址，密钥需单独填写。');
  return url;
}
function headers(config) {
  return config.key ? { authorization: 'Bearer ' + config.key } : {};
}

function serviceUrl(config, route) {
  const url = baseUrl(config);
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '') + route;
  return url;
}
export async function apiModels(config, signal) {
  const url = serviceUrl(config, '/models');
  const res = await fetch(url, {
    headers: headers(config),
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
  });
  if (!res.ok) throw Error('读取模型返回 ' + res.status + '，请检查地址和密钥，或手动填写模型 ID。');
  const body = await res.json();
  const ids = Array.isArray(body?.data)
    ? body.data
        .map((o) => o?.id)
        .filter((id) => typeof id === 'string' && id.length > 0 && id.length <= 180)
    : [];
  if (!ids.length) throw Error('服务商未返回模型列表，请手动填写模型 ID。');
  return { models: [...new Set(ids)].slice(0, 3000).sort() };
}
function amount(v) {
  if (!['number', 'string'].includes(typeof v) || String(v).trim() === '' || !Number.isFinite(Number(v)))
    throw Error('余额字段为空或不是数值，请检查服务商和字段路径。');
  return String(v).trim().slice(0, 40);
}
export async function balance(config, signal) {
  const base = baseUrl(config);
  let path, mode;
  if (config.balancePath) {
    mode = 'custom';
    path = config.balancePath;
    if (!/^\/(?!\/)[a-zA-Z0-9._/-]+$/.test(path) || !/^[\w-]+(\.[\w-]+)*$/.test(config.balanceField))
      throw Error('余额接口需为本站路径，字段请用点分隔。');
  } else if (base.origin === 'https://api.deepseek.com') {
    mode = 'deepseek';
    path = '/user/balance';
  } else if (base.origin === 'https://openrouter.ai') {
    mode = 'openrouter';
    path = '/api/v1/key';
  } else throw Error('此接口没有配置余额查询，可在模型设置中填写余额路径和字段。');
  const url = new URL(path, base);
  if (url.origin !== base.origin) throw Error('余额只允许在原接口站点查询。');
  const response = await fetch(url, {
    headers: headers(config),
    signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    redirect: 'error',
  });
  if (!response.ok) throw Error('余额查询返回 ' + response.status + '，请检查账户权限和余额路径。');
  const body = await response.json();
  const rows = [];
  if (mode === 'deepseek') {
    for (const entry of body.balance_infos || [])
      rows.push({
        label: '账户余额',
        value: amount(entry.total_balance),
        unit: String(entry.currency).slice(0, 10),
      });
  } else if (mode === 'openrouter') {
    const data = body.data;
    if (data?.usage != null) rows.push({ label: '此密钥已用', value: amount(data.usage), unit: 'USD' });
    if (data?.limit_remaining != null)
      rows.push({ label: '此密钥剩余', value: amount(data.limit_remaining), unit: 'USD' });
    else if (data?.limit === null) rows.push({ label: '密钥预算', value: '未设上限', unit: '' });
  } else {
    let v = body;
    for (const k of config.balanceField.split('.')) {
      if (!v || !Object.hasOwn(v, k)) throw Error('未找到指定的余额字段。');
      v = v[k];
    }
    rows.push({ label: '余额', value: amount(v), unit: String(config.balanceUnit || '').slice(0, 10) });
  }
  if (!rows.length) throw Error('服务商没有返回余额信息。');
  return { rows, at: Date.now() };
}
function reported(u) {
  if (!u) return;
  const input = u.prompt_tokens ?? u.input_tokens,
    output = u.completion_tokens ?? u.output_tokens;
  const total = u.total_tokens ?? input + output;
  const valid = (n) => Number.isSafeInteger(n) && n >= 0;
  if (valid(total))
    return { input: valid(input) ? input : null, output: valid(output) ? output : null, total };
}
function rateLimits(h) {
  const rate = {};
  for (const key of ['tokens', 'requests']) {
    const v = h.get('x-ratelimit-remaining-' + key);
    if (v && /^\d+$/.test(v)) rate[key] = Number(v);
  }
  if (Object.keys(rate).length) return { ...rate, at: Date.now() };
}
export async function remote(input, config, send, signal) {
  const url = serviceUrl(config, '/chat/completions');
  const messages = [{ role: 'system', content: input.system }];
  for (const t of input.history)
    messages.push({ role: 'user', content: t.question }, { role: 'assistant', content: t.answer });
  messages.push({
    role: 'user',
    content: input.image
      ? [
          {
            type: 'text',
            text:
              input.scope +
              (input.text ? '\n' + input.text + '\n' : '') +
              '。请直接阅读所附图片，保留公式、上下标和符号。看不清时请明确指出。问题：' +
              input.question,
          },
          ...[input.image].flat().map((url) => ({ type: 'image_url', image_url: { url } })),
        ]
      : input.scope + '原文：\n' + input.text + '\n\n问题：' + input.question,
  });
  const params = { model: config.model, messages, stream: true, stream_options: { include_usage: true } };
  const submit = () =>
    fetch(url, {
      method: 'POST',
      headers: { ...headers(config), 'content-type': 'application/json' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(240000)]),
      redirect: 'error',
      body: JSON.stringify(params),
    });
  let response = await submit();
  if ([400, 422].includes(response.status) && /stream_options|include_usage/i.test(await response.text())) {
    delete params.stream_options;
    response = await submit();
  }
  const rate = rateLimits(response.headers);
  if (rate) send({ rate });
  if (input.image && [400, 415, 422].includes(response.status))
    throw Error('接口拒绝了图片（' + response.status + '）。请确认模型支持 image_url，或缩小选区重试。');
  if (!response.ok) throw Error('接口返回 ' + response.status + '，请检查地址、模型、密钥和额度。');
  function emit(event) {
    if (event.error) throw Error('服务商中断了本次回答。');
    const first = event.choices?.[0];
    const delta = first?.delta?.content ?? first?.message?.content;
    if (delta && typeof delta === 'string') send({ delta });
    const usage = reported(event.usage);
    if (usage) send({ usage });
    if (first?.finish_reason === 'length') throw Error('回答达到模型长度上限，请缩小范围或调整模型。');
    if (first?.finish_reason === 'content_filter') throw Error('服务商未能完成这次回答。');
    return !!first?.finish_reason;
  }
  if (response.headers.get('content-type')?.includes('application/json')) {
    emit(await response.json());
    return;
  }
  function consume(line) {
    if (!line.startsWith('data:')) return false;
    const part = line.slice(5).trim();
    if (part === '[DONE]') return true;
    if (part && emit(JSON.parse(part))) finished = true;
    return false;
  }
  let buffer = '',
    finished = false;
  for await (const block of response.body.pipeThrough(new TextDecoderStream())) {
    const lines = (buffer + block).split('\n');
    buffer = lines.pop();
    for (const line of lines) if (consume(line)) return;
  }
  if (!consume(buffer) && !finished) throw Error('服务商未返回完整回答，请重试。');
}
