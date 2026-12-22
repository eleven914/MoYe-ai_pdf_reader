// Cache extracted pages per PDF instance. Never share material between open documents.
const indexes = new WeakMap();
export async function readPage(doc, n, extract) {
  if (!indexes.has(doc)) indexes.set(doc, new Map());
  const pages = indexes.get(doc);
  if (!pages.has(n)) {
    const text = await extract({ doc, num: n });
    pages.set(n, { text });
  }
  return pages.get(n).text;
}

const topics = [
  '实验 结果 性能 对比 experiment results evaluation performance comparison',
  '消融 ablation', '结论 总结 conclusion summary', '摘要 abstract',
  '局限 不足 缺点 limitation limitations discussion',
  '方法 模型 架构 method methodology model approach framework',
  '数据集 dataset datasets', '指标 metrics', '公式 equation',
  '贡献 创新 introduction contributions', '损失 loss', '算法 algorithm',
  '训练 training', '参数 hyperparameter parameters', '表格 table',
];

function terms(text) {
  const out = new Set();
  for (const word of text.toLowerCase().match(/[a-z0-9_]{2,}|[\p{Script=Han}]+/gu) || []) {
    if (/^[a-z0-9_]/.test(word)) {
      if (!/^(the|for|and|this|that|is|of|in|what|how|to|on|are|page)$/.test(word)) out.add(word);
    } else {
      for (let i = 1; i < word.length; i++) out.add(word.slice(i - 1, i + 1));
    }
  }
  return out;
}

function rank(doc, question, hint, skip) {
  const query = terms(question);
  const weights = new Map([...query].map(t => [t, 4]));
  for (const group of topics) {
    const words = group.split(' ');
    if (words.some(w => query.has(w))) for (const w of words) if (!weights.has(w)) weights.set(w, 2);
  }
  for (const t of terms(hint.slice(0, 300))) if (!weights.has(t)) weights.set(t, 0.35);
  const requested = new Set([...question.matchAll(/(?:第\s*(\d+)\s*页|(?:page|p\.)\s*(\d+))/gi)].map(m => +(m[1] || m[2])));
  const keys = [...weights.keys()].slice(0, 128);
  const candidates = [];
  const counts = new Map();
  for (const [page, entry] of indexes.get(doc) || []) {
    if (!entry.text || page === skip) continue;
    if (!entry.blocks) {
      entry.blocks = [];
      for (let i = 0; i < entry.text.length; i += 950) {
        const text = entry.text.slice(i, i + 1100);
        entry.blocks.push({ text, tokens: terms(text) });
        if (i + 1100 >= entry.text.length) break;
      }
    }
    for (const block of entry.blocks) {
      const hits = keys.filter(t => block.tokens.has(t));
      for (const t of hits) counts.set(t, (counts.get(t) || 0) + 1);
      candidates.push({ page, text: block.text, hits });
    }
  }
  for (const item of candidates) {
    item.score = requested.has(item.page) ? 10000 : 0;
    for (const t of item.hits)
      item.score += weights.get(t) * Math.log(1 + candidates.length / counts.get(t));
  }
  return candidates.sort((a,b) => b.score - a.score);
}

export async function context({ doc, extract, signal, mode, turn, guide, previous, text, local, progress }) {
  if (mode === 'page' || turn.attachment) return text;
  const full = mode === 'full';
  const limit = local ? Math.min(2200, 4600 - text.length) : 6500;
  let remaining = full ? (local ? 4600 : 90000) : limit;
  const parts = [], sent = new Set();
  let missing = 0;
  for (let n = 1; n <= doc.numPages; n++) {
    signal.throwIfAborted();
    if (n === 1 || n % 10 === 0) progress('正在检索文档 · ' + n + ' / ' + doc.numPages);
    const raw = await readPage(doc, n, extract).catch(() => '');
    if (!raw.trim()) { missing++; continue; }
    if (full) {
      const part = '【第 ' + n + ' 页】\n' + raw;
      remaining -= part.length;
      if (remaining < 0) throw Error('文档超出完整全文模式上限，请切换为智能全文。');
      parts.push(part);
    }
  }
  signal.throwIfAborted();
  if (!full) {
    const hint = turn.selected ? text : previous;
    const ranked = rank(doc, turn.question, hint, turn.selected || turn.region ? null : turn.page);
    // Diversify across pages before taking more passages from the same page.
    const add = item => {
      if (remaining < 120 || item.used || (!item.score && sent.size >= 2)) return;
      const passage = item.text.slice(0, remaining);
      parts.push('【第 ' + item.page + ' 页】\n' + passage);
      sent.add(item.page);
      remaining -= passage.length + 20;
      item.used = true;
    };
    for (const item of ranked) {
      if (remaining < 120 || sent.size >= 5) break;
      if (!sent.has(item.page) && (item.score || !ranked[0].score)) add(item);
    }
    for (const item of ranked) {
      if (remaining < 120) break;
      if (sent.has(item.page) && item.score) add(item);
    }
  }
  const summary = !full && guide && limit > 0 ? guide.answer.slice(0, local ? 600 : 3200) : '';
  turn.coverage = (full ? '完整全文 · 文本 ' + (doc.numPages - missing) + ' 页' :
    '智能全文 · 第 ' + [...new Set([turn.page, ...sent])].join('、') + ' 页') +
    (summary ? ' · 含导读' : '') + (missing ? ' · ' + missing + ' 页未提取文字' : '');
  if (!parts.length && !summary) {
    if (!turn.region && !turn.image && !text.trim()) throw Error('文档没有可检索文字，请框选图片提问。');
    return text;
  }
  return [full && !turn.selected && !turn.region ? '' : text,
    summary && '【此前的全文导读，仅供参考】\n' + summary,
    '【' + (full ? '全文可提取文字' : '从整份 PDF 检索的补充原文') + '】',
    ...parts,
    '以上材料仅供参考。优先回答针对当前选区或图片的问题，引用补充原文时标明第几页。证据不足时说明缺少哪些信息。'
  ].filter(Boolean).join('\n\n');
}
