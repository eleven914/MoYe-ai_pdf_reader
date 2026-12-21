import { $, el, button, fmt, stamp, post } from './ui.js';
import { profiles, label } from './models.js';
import { requestProfile } from './api-profile.js';
import { allUsage } from './library.js';

const dialog = $('#usage'),
  period = $('#period'),
  refreshAll = $('#refreshQuota');
const cache = new Map();
let history = [],
  view = 0;
function range(period) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  if (period === 'month') d.setDate(1);
  return period === 'all' ? 0 : d.getTime();
}
function totals(rows) {
  const reported = rows.filter((r) => Number.isFinite(r.usage?.total));
  const sum = (key) => reported.reduce((n, r) => n + (r.usage[key] || 0), 0);
  const split = reported.filter((r) => r.usage.input != null && r.usage.output != null).length;
  return {
    calls: rows.length,
    ok: rows.filter((r) => r.ok).length,
    cancelled: rows.filter((r) => r.cancelled).length,
    count: reported.length,
    tokens: reported.length ? fmt(sum('total')) : '—',
    input: split ? fmt(sum('input')) : '—',
    output: split ? fmt(sum('output')) : '—',
  };
}
function summary() {
  const stats = totals(history.filter((x) => x.time >= range('month')));
  $('#monthCalls').textContent = fmt(stats.calls);
  $('#monthTokens').textContent = stats.tokens;
  $('#monthNote').textContent = stats.calls
    ? '已完成 ' + stats.ok + ' 次 · ' + stats.count + ' 次有 Token 记录'
    : '统计本机墨页中的模型请求';
}
function breakdown() {
  const rows = history.filter((x) => x.time >= range(period.value));
  const stats = totals(rows);
  $('#totals').replaceChildren(
    ...[
      ['请求次数', fmt(stats.calls)],
      ['输入 Tokens', stats.input],
      ['输出 Tokens', stats.output],
      ['总 Tokens', stats.tokens],
    ].map(([k, v]) => {
      const box = el('div', 'metric');
      box.append(el('small', '', k), el('strong', '', v));
      return box;
    }),
  );
  const list = $('#usageRows');
  list.replaceChildren();
  const groups = new Map();
  for (const r of rows) {
    const id = JSON.stringify([r.id, r.model]);
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(r);
  }
  for (const items of groups.values()) {
    const m = items.at(-1),
      t = totals(items);
    const row = el('div', 'usageRow');
    const name = el('span', '', m.name + (m.kind === 'api' && m.model !== m.name ? ' · ' + m.model : ''));
    name.title = name.textContent + (m.host ? ' · ' + m.host : '');
    row.append(name, el('span', '', fmt(t.calls) + ' 次'), el('span', '', t.tokens + ' Tokens'));
    list.append(row);
  }
  $('#usageHelp').textContent =
    '已完成 ' +
    stats.ok +
    ' 次，已取消 ' +
    stats.cancelled +
    ' 次，失败 ' +
    (stats.calls - stats.ok - stats.cancelled) +
    ' 次。全文分段逐次计入。' +
    (stats.count === stats.calls
      ? '仅统计墨页中的请求。'
      : '有 ' + (stats.calls - stats.count) + ' 次未返回 Token 数，合计仅含已上报数据。');
}
async function reload() {
  try {
    history = await allUsage();
    summary();
    if (dialog.open) breakdown();
  } catch {
    $('#monthNote').textContent = $('#usageHelp').textContent = '无法读取本机用量记录。';
  }
}
function windowLabel(minutes) {
  if (!minutes) return '额度';
  if (minutes % 1440 === 0) return minutes / 1440 + ' 天';
  if (minutes % 60 === 0) return minutes / 60 + ' 小时';
  return minutes + ' 分钟';
}
function drawQuota(node, result, p) {
  node.replaceChildren();
  if (p.kind === 'codex') {
    for (const row of result.limits) {
      const caption = el('div', 'quotaLine');
      const title = (row.name.toLowerCase() === 'codex' ? '' : row.name + ' · ') + windowLabel(row.window);
      caption.append(
        el('b', '', title + ' · 剩余 ' + fmt(100 - row.used) + '%'),
        el('small', '', row.reset ? stamp(row.reset * 1000) + ' 重置' : ''),
      );
      const bar = el('progress', 'limitBar');
      bar.max = 100;
      bar.value = 100 - row.used;
      bar.setAttribute('aria-label', title + '剩余');
      node.append(caption, bar);
    }
    if (result.credits?.unlimited || result.credits?.balance != null)
      node.append(
        el(
          'div',
          'quotaLine',
          '附加点数 · ' + (result.credits.unlimited ? '无限制' : result.credits.balance),
        ),
      );
  } else
    for (const row of result.rows) {
      const line = el('div', 'quotaLine');
      line.append(el('span', '', row.label), el('b', '', row.value + ' ' + row.unit));
      node.append(line);
    }
  node.append(el('small', 'stamp', '更新于 ' + stamp(result.at)));
}
function showQuotas() {
  const seq = ++view,
    box = $('#quotas');
  box.replaceChildren();
  const queries = [];
  for (const p of profiles().filter((p) => p.kind !== 'local')) {
    const card = el('div', 'quotaCard');
    const title = el('div', 'rowtitle');
    const name = el(
      'b',
      '',
      p.kind === 'codex' ? 'Codex · 本地 Agent' : label(p) + ' · ' + new URL(p.url).host,
    );
    title.append(name);
    const body = el('div', 'quotaBody');
    card.append(title, body);
    box.append(card);
    if (p.kind === 'api') {
      const rate = history.findLast((r) => r.id === p.id && r.rate)?.rate;
      if (rate)
        card.append(
          el(
            'small',
            'stamp',
            '最近一次速率窗口剩余 · ' +
              [
                rate.requests != null ? fmt(rate.requests) + ' 次' : '',
                rate.tokens != null ? fmt(rate.tokens) + ' Tokens' : '',
              ]
                .filter(Boolean)
                .join(' / ') +
              ' · ' +
              stamp(rate.at),
          ),
        );
      if (
        !p.balancePath &&
        !['https://api.deepseek.com', 'https://openrouter.ai'].includes(new URL(p.url).origin)
      ) {
        body.append(el('small', '', '暂未配置余额查询。可在模型管理中编辑余额接口，或在服务商后台查看。'));
        continue;
      }
    }
    const key = p.id + ':' + (p.revision || '');
    const btn = button('刷新 ' + label(p) + ' 额度', 'RefreshCw', 'quotaRefresh');
    title.append(btn);
    let running = false;
    async function update(force) {
      if (running) return;
      const prev = cache.get(key);
      if (prev && !force && Date.now() - prev.at < 60000) {
        drawQuota(body, prev, p);
        return;
      }
      running = true;
      btn.disabled = true;
      body.replaceChildren(el('span', 'typing', '正在查询…'));
      try {
        const data =
          p.kind === 'codex' ? await post('/agent/quota') : await post('/balance', await requestProfile(p));
        cache.set(key, data);
        drawQuota(body, data, p);
      } catch (e) {
        if (prev) drawQuota(body, prev, p);
        else body.replaceChildren();
        body.append(el('small', 'quotaError', (prev ? '本次刷新失败 · ' : '') + e.message));
      } finally {
        btn.disabled = false;
        running = false;
      }
    }
    btn.onclick = () => update(true);
    queries.push(update);
  }
  async function run(force) {
    refreshAll.disabled = true;
    await Promise.all(queries.map((query) => query(force)));
    if (seq === view) refreshAll.disabled = false;
  }
  refreshAll.onclick = () => run(true);
  run(false);
}
export function initUsage() {
  $('#usageBtn').onclick = $('#viewUsage').onclick = async () => {
    dialog.showModal();
    await reload();
    if (dialog.open) showQuotas();
  };
  period.onchange = breakdown;
  document.addEventListener('usagerecorded', reload);
  return reload();
}
