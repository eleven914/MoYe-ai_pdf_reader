import { context } from './retrieval.js';
import { initAttachments, bundle, filesOf, hasImage, packFiles, drawFiles } from './attachment.js';
import { markdown } from './answer.js';
import { viewer } from './viewer.js';
import { $, el, icon, notify, button } from './ui.js';
import { label, providerId, ensureAvailable } from './models.js';
import { eraseHistory, saveTurn } from './library.js';
import { generate } from './generate.js';
import { analyze } from './analysis.js';
import { initShortcuts, setShortcutSource, setShortcutsBusy } from './shortcuts.js';

const thread = $('#thread'),
  chat = $('#chat'),
  question = $('#question'),
  quoted = $('#quote textarea'),
  send = $('#send');
let active, changed, selected, previewed, multiImages;
function showAI(on) {
  $('main').classList.toggle('folded', !on);
  $('#toggleAI').classList.toggle('active', on);
}
showAI(innerWidth > 980);
$('#toggleAI').onclick = () => showAI($('main').classList.contains('folded'));
$('#closeAI').onclick = () => showAI(false);
const divider = $('#resize');
divider.onpointerdown = (e) => {
  e.preventDefault();
  divider.setPointerCapture(e.pointerId);
  divider.onpointermove = (event) =>
    document.documentElement.style.setProperty(
      '--assistant',
      Math.min(innerWidth * 0.5, Math.max(330, innerWidth - event.clientX)) + 'px',
    );
  divider.onlostpointercapture = () => (divider.onpointermove = null);
};
$('#preview').onclick = () => {
  $('#largeImage img').src = previewed.image;
  $('#largeImage').showModal();
};
$('#largeImage button').onclick = () => $('#largeImage').close();
$('#largeImage').onclose = () => $('#largeImage img').removeAttribute('src');
const modePicker = $('#contextMode');
const storedMode = localStorage.getItem('moye-context');
// Full-document sharing is opt-in for each session.
modePicker.value = storedMode === 'page' ? 'page' : 'smart';
modePicker.onchange = () => {
  localStorage.setItem('moye-context', modePicker.value === 'page' ? 'page' : 'smart');
  scope();
};
function scope() {
  $('#visionTip').hidden = !hasImage(selected) || active?.profile.kind !== 'local';
  if (selected?.files) {
    $('#scope span').textContent = selected.scope;
    question.placeholder = '针对全部 ' + selected.files.length + ' 个附件提问…';
    return;
  }
  if (selected?.attachment) {
    $('#scope span').textContent = selected.image ? '已附图片' : '附件 · ' + selected.text.length + ' 字符';
    question.placeholder = selected.image ? '针对图片提问…' : '针对附件提问…';
    return;
  }
  if (selected?.image) {
    $('#scope span').textContent = '图片 · 第 ' + selected.page + ' 页';
    question.placeholder = '针对框选图片提问…';
    return;
  }
  $('#scope span').textContent = selected
    ? '选中原文 · ' + selected.text.length + ' 字符'
    : '当前页 · 第 ' + viewer.page + ' 页';
  question.placeholder = selected ? '针对选中内容提问…' : modePicker.value === 'page' ? '针对当前页提问，或粘贴图片…' : '向整份 PDF 提问，或粘贴图片…';
}
document.addEventListener('pagechange', scope);
function quote(source, index = 0) {
  $('#quote').hidden = !source;
  previewed = source?.files?.[index] || source;
  drawFiles(
    source,
    index,
    (i) => quote(source, i),
    (i) => {
      const next = source.files.filter((_, j) => j !== i);
      quote(bundle(next), Math.min(next.length - 1, index - (i < index ? 1 : 0)));
    },
  );
  $('#unquote').title = source?.files ? '移除全部附件' : '移除引用';
  $('#unquote').setAttribute('aria-label', $('#unquote').title);
  selected = source;
  if (active) active.quote = source;
  $('#quote').classList.toggle('attachment', !!source?.attachment);
  $('#jump').disabled = !!source?.attachment;
  $('#jump').title = source?.attachment ? source.scope : '返回引用页';
  $('#attach').classList.toggle('active', !!active?.readingFile);
  quoted.hidden = !!previewed?.image;
  $('#preview').hidden = !previewed?.image;
  setShortcutSource(source?.files ? { image: hasImage(source) } : source);
  $('#welcome h2').textContent = source?.image ? '截图已就绪' : '选中原文，随时提问';
  $('#welcome p').textContent = source?.image
    ? '点击截图放大查看，或在下方选择操作。'
    : '在 PDF 中划选文字，让 AI 帮你读懂细节';
  if (source?.attachment) {
    $('#welcome h2').textContent = source.image ? '图片已就绪' : '附件已就绪';
    $('#welcome p').textContent = source.image
      ? '点击图片放大查看，或在下方选择操作。'
      : '发送前可在下方校对提取的文字。';
    $('#prompts [data-action="summary"] span').textContent = source.image ? '总结图片内容' : '总结附件内容';
  }
  if (source?.files) {
    $('#welcome h2').textContent = source.scope + '已就绪';
    $('#welcome p').textContent = '点击文件切换预览，提问时将一起发送。';
  }
  if (previewed?.image) $('#preview img').src = previewed.image;
  else $('#preview img').removeAttribute('src');
  if (source) {
    $('#jump span').textContent =
      source.image || source.attachment ? source.scope : source.scope + ' · 引用原文';
    quoted.value = previewed.text;
    quoted.scrollTop = 0;
  } else {
    quoted.value = '';
    viewer.clearQuote();
  }
  scope();
}
quoted.oninput = () => {
  if (previewed) previewed.text = quoted.value;
  scope();
};
$('#jump').onclick = () => {
  viewer.jump(selected.page);
  if (innerWidth <= 980) showAI(false);
};
$('#unquote').onclick = () => quote(null);
function loading(on) {
  send.replaceChildren(icon(on ? 'Square' : 'ArrowUp'));
  send.title = on ? '停止回答' : '发送 (Enter)';
  send.setAttribute('aria-label', send.title);
  $('#clear').disabled = on;
  $('#analyze').disabled = on;
  setShortcutsBusy(on);
}
function bottom() {
  thread.scrollTop = thread.scrollHeight;
}
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    notify('已复制');
  } catch {
    notify('未获得剪贴板权限，请手动复制');
  }
}
function citation(t) {
  return {
    files: t.files?.map((file) => ({ ...file })),
    attachment: t.attachment,
    image: t.attachment ? t.image : undefined,
    text: t.text,
    region: t.region,
    page: t.page,
    scope: t.scope,
    selected: t.selected,
  };
}

export function updateProfile() {
  if (!active) return;
  const p = active.profile;
  $('#model strong').textContent = label(p);
  $('#model').classList.toggle('remote', p.kind !== 'local');
  $('#privacy span').textContent =
    p.kind === 'api'
      ? '原文、导读与近期对话发送至所选接口'
      : p.kind === 'codex'
        ? 'Codex · 通过本地 Agent 在线处理，消耗账号额度'
        : '本地 AI · 文档和对话留在这台电脑';
  $('#analyze').title =
    p.kind === 'local'
      ? '在本机分段分析整份 PDF'
      : '发送全文至 ' +
        (p.kind === 'codex' ? 'Codex' : new URL(p.url).host) +
        ' 分析，长文档可能产生多次调用';
  scope();
}
function nearBottom() {
  return thread.scrollHeight - thread.scrollTop - thread.clientHeight < 95;
}
export function leaveChat() {
  if (!active) return;
  active.draft = question.value;
  active.scrollChat = nearBottom() ? null : thread.scrollTop;
  chat.replaceChildren();
  active = null;
  selected = previewed = null;
}
export function showChat(tab) {
  active = tab;
  if (!tab.messages) {
    tab.messages = el('div', 'conversation');
    for (const turn of tab.turns) render(tab, turn);
  }
  chat.replaceChildren(tab.messages);
  $('#welcome').hidden = !!tab.turns.length;
  question.value = tab.draft || '';
  if (tab.draft) question.oninput();
  else question.style.height = '';
  quote(tab.quote || null);
  loading(!!tab.job);
  updateProfile();
  if (tab.scrollChat != null) thread.scrollTop = tab.scrollChat;
  else bottom();
}
function jumpLinks(tab, reply) {
  const walker = document.createTreeWalker(reply, NodeFilter.SHOW_TEXT);
  const textNodes = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.parentElement.closest('.katex, a,code,pre,button')) textNodes.push(node);
  }
  for (const node of textNodes) {
    const re = /第\s*(\d{1,6})(?:\s*[-~–—至]\s*\d{1,6})?\s*页/g;
    let at = 0;
    const fragment = document.createDocumentFragment();
    for (const match of node.data.matchAll(re)) {
      const page = Number(match[1]);
      if (page < 1 || page > tab.doc.numPages) continue;
      const jump = button('跳转到' + match[0], null, 'pageRef', match[0]);
      jump.onclick = () => {
        viewer.jump(page);
        if (innerWidth <= 980) showAI(false);
      };
      fragment.append(node.data.slice(at, match.index), jump);
      at = match.index + match[0].length;
    }
    if (at) {
      fragment.append(node.data.slice(at));
      node.replaceWith(fragment);
    }
  }
}
function render(tab, t, pending = false) {
  const user = el('article', 'user');
  const desc =
    t.attachment || t.region || t.analysis
      ? t.scope
      : t.scope +
        (t.selected ? ' · ' + t.text.slice(0, 65) + (t.text.length > 65 ? '…' : '') : ' · 当前页');
  const ref = button(
    t.attachment ? '重新引用附件 ' + t.scope : t.analysis ? '前往文档开头' : '返回原文并引用这段内容',
    null,
    'source',
    desc,
  );
  ref.onclick = async () => {
    if (!t.attachment) viewer.jump(t.page);
    viewer.clearQuote();
    const source = citation(t);
    if (t.region) {
      try {
        source.image = await viewer.capture(t.page, t.region, tab.doc);
      } catch {
        return notify('无法恢复图片，请重新框选');
      }
      if (tab !== active) return;
    }
    if (!t.analysis) quote(t.selected ? source : null);
    if (!t.attachment && innerWidth <= 980) showAI(false);
  };
  user.append(ref, t.question);
  const answer = el('article', 'answer'),
    by = el('div', 'by'),
    reply = el('div', 'reply');
  by.append(icon('Sparkles'), '墨页 · ' + t.model);
  answer.append(by, reply);
  tab.messages.append(user, answer);
  const status = el(
    'span',
    'typing',
    t.analysis ? '正在读取文档…' : t.provider === 'local' ? '本地模型正在阅读…' : '正在请求模型…',
  );
  if (pending) reply.append(status);
  function finish() {
    if (t.answer) {
      markdown(reply, t.answer);
      if (t.analysis || t.coverage) jumpLinks(tab, reply);
    } else reply.textContent = '';
    if (t.coverage) (t.analysis ? reply : answer).append(el('div', 'coverage', t.coverage));
    if (t.analysis && t.answer)
      reply.append(el('div', 'guideTip', '导读由 AI 生成，关键结论和页码请对照原文核实。'));
    if (t.error) reply.append(el('p', 'muted', t.error));
    const tools = el('div', 'replytools');
    if (t.answer) {
      const copyBtn = button('复制回答', 'Copy');
      copyBtn.onclick = () => copy(t.answer);
      tools.append(copyBtn);
    }
    const text = t.analysis ? '重新分析' : '重新回答';
    const retry = button(text, 'RotateCcw', '', text);
    retry.onclick = () => (t.analysis ? readAll(tab) : ask(t.question, citation(t), t));
    tools.append(retry);
    answer.append(tools);
  }
  if (!pending) finish();
  return { reply, status, finish };
}
function historyFor(tab, p, repeat) {
  const list = (repeat ? tab.turns.slice(0, tab.turns.indexOf(repeat)) : tab.turns).filter(
    (t) =>
      !t.error &&
      (t.modelId ? t.modelId === p.id && t.modelKey === p.model : t.model === p.model) &&
      t.provider === providerId(p),
  );
  return list.filter(t => !t.analysis).slice(-3).map((t) => ({
    question: t.question.slice(0, 500),
    answer: t.answer.slice(0, 1050),
  }));
}
function task(tab, options) {
  if (!tab || tab.closing) return;
  if (tab.job) return notify('请先停止当前回答');
  if (!options.analysis && !options.repeat && tab.readingFile) return notify('正在读取附件，请稍候。');
  if (hasImage(options.source) && tab.profile.kind === 'local') return $('#visionTip').click();
  if (options.source?.files && hasImage(options.source) && !multiImages)
    return notify('请先关闭原墨页服务窗口，再双击启动墨页.cmd 并刷新，以启用多附件图片发送。', 6500);
  const ctrl = new AbortController();
  tab.job = ctrl;
  if (tab === active) loading(true);
  changed(tab);
  tab.done = perform(tab, ctrl, options);
  return tab.done;
}
async function perform(
  tab,
  ctrl,
  { q, source, repeat, quick = false, analysis = false, automatic = false },
) {
  const mode = modePicker.value;
  const prior = repeat ? tab.turns.slice(0, tab.turns.indexOf(repeat)) : tab.turns;
  const guide = prior.findLast(t => t.analysis && !t.error && t.answer);
  const p = tab.profile,
    signal = ctrl.signal;
  let turn,
    ui,
    paintTimer,
    nextSave = 0;
  // A reply may start after the user changes tabs or selects another image.
  // Consume only the attachment that was actually submitted by this composer.
  const attachment =
    !analysis && !repeat && (source?.image || source?.attachment) && source === tab.quote ? source : null;
  function consumeAttachment() {
    if (!attachment) return;
    let next = null;
    if (tab.quote !== attachment) {
      const sent = filesOf(attachment);
      const remaining = filesOf(tab.quote).filter((item) => !sent.includes(item));
      if (remaining.length === filesOf(tab.quote).length) return;
      next = bundle(remaining);
    }
    if (tab === active) quote(next);
    else tab.quote = next;
  }
  let lastWrite = Promise.resolve();
  // Record a recoverable question before sending, and periodically checkpoint
  // longer answers. The completed turn replaces the same row.
  function checkpoint() {
    if (!tab.generation || !turn || Date.now() < nextSave) return;
    nextSave = Date.now() + 4000;
    const pending = { ...turn, error: '上次生成未完成，可重新' + (analysis ? '分析' : '回答') + '。' };
    lastWrite = lastWrite.then(() => saveTurn(tab, pending)).catch(() => {});
  }
  const progress = (text) => {
    if (ui) ui.status.textContent = text;
    tab.status = text;
    changed(tab);
  };
  function delta(chunk) {
    turn.answer += chunk;
    checkpoint();
    if (!paintTimer)
      paintTimer = setTimeout(() => {
        paintTimer = null;
        const pin = tab === active && nearBottom();
        markdown(ui.reply, turn.answer);
        if (pin) bottom();
      }, 120);
  }
  try {
    ensureAvailable(p);
    let image, history, text;
    if (analysis) {
      source = { page: 1, text: '', scope: '全文 · ' + tab.doc.numPages + ' 页', selected: false };
    } else {
      source = source ? { ...source } : await viewer.source(mode !== 'page');
      signal.throwIfAborted();
      if ((source.image || source.region) && p.kind === 'local')
        throw Error('本地 Qwen3 仅支持文字，请先选择支持图片的模型。');
      image =
        source.image ||
        (source.region ? await viewer.capture(source.page, source.region, tab.doc) : undefined);
      text = source.text;
      if (source.files) ({ image, text } = packFiles(source.files));
      if (!image && !text.trim() && (mode === 'page' || source.attachment)) throw Error('引用为空，请重新划选或移除引用');
      if (!source.files && source.text.length > 30000)
        throw Error('内容较长，请划选其中一段或使用全文分析。');
      history = historyFor(tab, p, repeat);
    }
    signal.throwIfAborted();
    turn = {
      ...citation(source),
      id: crypto.randomUUID(),
      time: Date.now(),
      question: q,
      model: p.kind === 'local' ? 'Qwen3' : label(p),
      modelId: p.id,
      modelKey: p.model,
      provider: providerId(p),
      answer: '',
      analysis,
      automatic,
    };
    tab.turns.push(turn);
    checkpoint();
    ui = render(tab, turn, true);
    if (active === tab) {
      $('#welcome').hidden = true;
      if (!analysis && !repeat && !quick && question.value.trim() === q) {
        question.value = '';
        question.style.height = '';
      }
      bottom();
    } else if (!analysis && !repeat && !quick && tab.draft?.trim() === q) tab.draft = '';
    if (analysis) await analyze(tab, p, signal, turn, progress, delta);
    else {
      text = await context({
        doc: tab.doc, extract: viewer.pageText, signal, mode, turn, guide,
        previous: history.at(-1)?.question || '', text, local: p.kind === 'local', progress,
      });
      signal.throwIfAborted();
      progress('正在请求模型…');
      await generate(
        p,
        { question: q, text, image, scope: turn.scope, history },
        signal,
        delta,
        consumeAttachment,
      );
    }
  } catch (e) {
    const message = signal.aborted
      ? analysis
        ? '已停止全文分析'
        : '已停止回答'
      : e.message === 'Failed to fetch'
        ? '无法连接本地服务，请重新启动墨页。'
        : e.message;
    if (turn) turn.error = message;
    else if (!signal.aborted) notify(message);
  } finally {
    clearTimeout(paintTimer);
    try {
      if (ui) {
        const pin = tab === active && nearBottom();
        ui.finish();
        if (pin) bottom();
        if (tab.generation) {
          try {
            await lastWrite;
            if (!(await saveTurn(tab, turn))) notify('此文档的记录已在其他窗口清理，请重新打开。');
          } catch {
            notify('本机存储失败，本次回答仅在此标签保留。');
          }
        }
      }
    } finally {
      tab.job = null;
      tab.status = '';
      if (tab === active) loading(false);
      changed(tab);
    }
  }
}
function ask(q, source, repeat) {
  q = q.trim();
  if (!q) {
    question.focus();
    return notify('请输入你的问题');
  }
  return task(active, { q, source: source || selected, repeat });
}
export function readAll(tab, automatic = false) {
  if (
    !automatic &&
    tab.turns.some((t) => t.analysis && !t.error) &&
    !confirm('已保存全文导读，确定要使用当前模型重新分析吗？')
  )
    return;
  if (tab === active && (!automatic || innerWidth > 980)) showAI(true);
  return task(tab, { q: '分析全文，梳理主要内容和关键结论。', analysis: true, automatic });
}
$('#analyze').onclick = () => readAll(active);
send.onclick = () => (active?.job ? active.job.abort() : ask(question.value));
question.onkeydown = (e) => {
  if (e.key === 'Enter' && !e.isComposing && !e.shiftKey) {
    e.preventDefault();
    if (!active?.job) ask(question.value);
  }
};
question.oninput = () => {
  question.style.height = 'auto';
  question.style.height = Math.min(135, question.scrollHeight + 2) + 'px';
};
function runShortcut(action, prompt) {
  $('#menu').hidden = true;
  if (action === 'copy') return copy(selected?.text || '');
  showAI(true);
  if (action === 'ask') return question.focus();
  if (prompt) return task(active, { q: prompt, source: selected, quick: true });
}

$('#clear').onclick = async () => {
  const tab = active;
  if (!tab.turns.length) return notify('当前文档还没有对话');
  if (!confirm('清空这份 PDF 的全部本机对话和全文导读？')) return;
  try {
    if (tab.generation) tab.generation = await eraseHistory(tab.id);
  } catch {
    return notify('无法清空本机记录，请检查浏览器存储权限。');
  }
  tab.messages.replaceChildren();
  tab.turns = [];
  tab.quote = null;
  if (tab === active) {
    $('#welcome').hidden = false;
    quote(null);
  }
  changed(tab);
};
export function initChat(handler, canSendImages) {
  multiImages = canSendImages;
  changed = handler;
  initShortcuts(runShortcut);
  initAttachments(() => active, quote);
  return { notify, showAI, quote };
}
