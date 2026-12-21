import { postHeaders, notify } from './ui.js';
import { requestProfile } from './api-profile.js';
import { label } from './models.js';
import { recordUsage } from './library.js';

// Record only model identifiers and service-reported counters, never prompt or credentials.
export async function generate(profile, body, signal, onDelta, onAccepted) {
  signal.throwIfAborted();
  const api = profile.kind === 'api' ? await requestProfile(profile) : undefined;
  const agent = profile.kind === 'codex' ? { model: profile.model } : undefined;
  signal.throwIfAborted();
  const stats = {
    id: profile.id,
    kind: profile.kind,
    model: profile.model,
    name: label(profile),
    host: profile.url ? new URL(profile.url).host : undefined,
    time: Date.now(),
    ok: false,
  };
  let output = '',
    done = false;
  try {
    const response = await fetch('/ask', {
      method: 'POST',
      headers: postHeaders,
      signal,
      body: JSON.stringify({ ...body, api, agent }),
    });
    if (!response.ok) throw Error((await response.json()).error || '本地服务异常');
    onAccepted?.();
    let buf = '';
    const consume = (line) => {
      if (!line.trim()) return;
      const v = JSON.parse(line);
      if (v.usage) stats.usage = v.usage;
      if (v.rate) stats.rate = v.rate;
      if (v.error) throw Error(v.error);
      if (v.done) done = true;
      if (v.delta) {
        output += v.delta;
        onDelta?.(v.delta);
      }
    };
    for await (const block of response.body.pipeThrough(new TextDecoderStream())) {
      const lines = (buf + block).split('\n');
      buf = lines.pop();
      for (const line of lines) consume(line);
    }
    consume(buf);
    signal.throwIfAborted();
    if (!done) throw Error('连接中断，请重试。');
    if (!output.trim()) throw Error('模型没有返回文字，请检查模型设置。');
    stats.ok = true;
    return output;
  } finally {
    stats.cancelled = signal.aborted;
    recordUsage(stats)
      .then(() => document.dispatchEvent(new Event('usagerecorded')))
      .catch(() => notify('本机未能保存本次用量。'));
  }
}
