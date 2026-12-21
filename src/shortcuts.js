import { $, button, el, icon, notify } from './ui.js';

const storageKey = 'moye:quick-actions:1';
const contexts = { text: '选中文字', image: '框选截图', page: '当前页' };
const defaults = {
  summary: {
    text: '请用中文分点总结这段话，保留关键信息。',
    image: '请总结图片要点，保留公式和符号。',
    page: '请用中文总结本页的主要观点和关键信息。',
  },
  explain: {
    text: '请用通俗的中文解释这段话，并举一个简短的例子。',
    image: '请用中文解释图中的内容和符号。',
    page: '请用中文解释本页最重要的概念，说明它们之间的联系。',
  },
  translate: {
    text: '请把原文翻译成简体中文，保留公式与专业术语，只输出译文。',
    image: '请把图中文字翻译成简体中文，原样保留公式和符号。',
    page: '请把原文翻译成简体中文，保留公式与专业术语，只输出译文。',
  },
};
// null keeps the original, context-specific defaults. A string is shared by
// all contexts. An object stores one independent prompt per context.
const builtin = [
  { id: 'explain', name: '解释', prompt: null },
  { id: 'translate', name: '翻译', prompt: null },
];
const isCustom = (row) => row.id.startsWith('custom-');
const isSplit = (row) => row.prompt !== null && typeof row.prompt === 'object';
const nonblank = (value) => typeof value === 'string' && !!value.trim();
const sourceType = (source) => (source?.image ? 'image' : source ? 'text' : 'page');
const promptFor = (row, type) =>
  typeof row.prompt === 'string' ? row.prompt : (row.prompt ?? defaults[row.id])[type];

function readActions() {
  const list = structuredClone(builtin);
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey));
    if (!Array.isArray(stored)) return list;
    for (const row of stored) {
      if (!row || typeof row.id !== 'string') continue;
      const { id, name, prompt } = row;
      if (!nonblank(prompt) && !Object.keys(contexts).every((type) => nonblank(prompt?.[type]))) continue;
      const base = list.find((item) => item.id === id);
      if (base && !isCustom(base)) base.prompt = prompt;
      else if (!base && isCustom(row) && nonblank(name) && !list.some((item) => item.name === name))
        list.push({ id, name, prompt });
    }
  } catch {
    notify('无法读取快捷操作，已使用内置提示词。');
  }
  return list;
}

const dialog = $('#shortcutDialog'),
  nameField = $('#shortcutName'),
  promptField = $('#shortcutPrompt'),
  separate = $('#separatePrompts'),
  error = $('#shortcutError'),
  actionList = $('#shortcutList');
let actions, draft, editing, context, openedWith;
// Remember unsaved variants while previewing a shared prompt in this editor.
const splitDrafts = new WeakMap();
let currentType = 'page';

function showBar(open) {
  const bar = $('#imageActions');
  bar.hidden = !open;
  const toggle = $('#scope');
  toggle.title = open ? '收起快捷操作' : '展开快捷操作';
  toggle.setAttribute('aria-expanded', open);
  for (const b of document.querySelectorAll('#prompts [data-action]')) {
    b.hidden = (open || currentType !== 'page') && b.dataset.action !== 'summary';
  }
}

export function setShortcutSource(selection) {
  currentType = sourceType(selection);
  showBar(!!selection);
  $('#imageActions').scrollTop = 0;
  $('#prompts [data-action="summary"] span').textContent = selection?.image
    ? '总结图片内容'
    : selection
      ? '总结选中内容'
      : '总结本页要点';
}

export function setShortcutsBusy(busy) {
  if (busy && currentType === 'page') showBar(false);
  for (const b of document.querySelectorAll('button[data-action]')) {
    b.disabled = busy && !['ask', 'copy'].includes(b.dataset.action);
  }
}

function renderButtons() {
  for (const target of [$('#menu'), $('#imageActions'), $('#prompts')]) {
    target.querySelectorAll('[data-custom]').forEach((node) => node.remove());
    const before = target.querySelector('[data-action="copy"]');
    for (const row of actions.filter(isCustom)) {
      const b = button(row.name, 'Zap');
      b.dataset.action = row.id;
      b.dataset.custom = '';
      b.append(el('span', '', row.name));
      if (target.id === 'prompts') b.append(icon('ArrowUpRight'));
      target.insertBefore(b, before);
    }
  }
  showBar(!$('#imageActions').hidden);
  setShortcutsBusy($('#analyze').disabled);
}

function showError(message) {
  error.hidden = false;
  error.textContent = message;
}

function renderList() {
  actionList.replaceChildren();
  for (const row of draft) {
    const label = row.name.trim() || '新操作';
    const symbol = isCustom(row) ? 'Zap' : row.id === 'explain' ? 'Lightbulb' : 'Languages';
    const b = button(label, symbol, row === editing ? 'active' : '');
    b.append(el('span', '', label));
    b.setAttribute('aria-pressed', row === editing);
    b.onclick = () => {
      edit(row);
      actionList.querySelector('.active').focus();
    };
    actionList.append(b);
  }
  actionList.querySelector('.active').scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function hint() {
  $('#shortcutHint').textContent =
    editing.prompt === null
      ? '当前显示「' + contexts[context] + '」的内置提示词。直接修改将应用到三种内容。'
      : isSplit(editing)
        ? '此提示词只用于「' + contexts[context] + '」。取消勾选可将它用于所有内容。'
        : '选中文字、框选截图和当前页都将使用这条提示词。';
  $('#exampleShortcut').hidden = !!(
    (editing.name.trim() && editing.name.trim() !== '举例') ||
    promptField.value ||
    separate.checked
  );
}

function renderPrompt() {
  separate.checked = isSplit(editing);
  $('#promptContexts').hidden = !separate.checked;
  for (const b of document.querySelectorAll('#promptContexts button')) {
    const active = b.dataset.context === context;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', active);
  }
  promptField.value = promptFor(editing, context);
  hint();
}

function edit(row) {
  editing = row;
  error.hidden = true;
  const custom = isCustom(row);
  $('#shortcutNameTitle').textContent = custom ? '按钮名称' : row.name;
  $('#shortcutCustom').hidden = $('#removeShortcut').hidden = !custom;
  $('#restoreShortcut').hidden = custom;
  nameField.value = row.name;
  renderList();
  renderPrompt();
}

function openEditor() {
  $('#menu').hidden = true;
  openedWith = actions;
  draft = structuredClone(actions);
  context = $('main').hidden ? 'text' : currentType;
  dialog.showModal();
  edit(draft[0]);
  dialog.scrollTop = 0;
}

function save() {
  const names = new Set(['提问', '复制', '总结']);
  for (const row of draft) {
    const name = row.name.trim();
    if (!name || names.has(name)) {
      edit(row);
      nameField.focus();
      return showError(name ? '按钮名称已存在，请换一个名称。' : '请输入按钮名称。');
    }
    names.add(name);
    for (const type of Object.keys(contexts)) {
      if (!promptFor(row, type).trim()) {
        if (isSplit(row)) context = type;
        edit(row);
        promptField.focus();
        return showError('请填写「' + name + '」的提示词。');
      }
    }
    row.name = name;
    if (isSplit(row)) {
      for (const type of Object.keys(contexts)) row.prompt[type] = row.prompt[type].trim();
    } else if (row.prompt !== null) row.prompt = row.prompt.trim();
  }
  if (openedWith !== actions && !confirm('其他窗口已更新快捷操作。确定用本次编辑覆盖其他窗口的修改吗？'))
    return;
  try {
    localStorage.setItem(storageKey, JSON.stringify(draft));
  } catch {
    return showError('保存失败，请检查浏览器的本地存储权限和可用空间。');
  }
  actions = draft;
  renderButtons();
  dialog.close();
  notify('快捷操作已保存');
}

export function initShortcuts(invoke) {
  actions = readActions();
  renderButtons();
  $('#scope').onclick = () => showBar($('#imageActions').hidden);
  for (const b of document.querySelectorAll('[data-quick-settings]')) b.onclick = openEditor;
  for (const target of [$('#menu'), $('#imageActions'), $('#prompts')]) {
    target.addEventListener('click', (event) => {
      const b = event.target.closest('button[data-action]');
      if (!b || b.disabled) return;
      const id = b.dataset.action;
      const row = actions.find((item) => item.id === id);
      invoke(id, row ? promptFor(row, currentType) : defaults[id]?.[currentType]);
    });
  }
  nameField.oninput = () => {
    editing.name = nameField.value;
    error.hidden = true;
    const b = actionList.querySelector('.active');
    const label = editing.name.trim() || '新操作';
    b.title = b.querySelector('span').textContent = label;
    b.setAttribute('aria-label', label);
    hint();
  };
  promptField.oninput = () => {
    if (isSplit(editing)) editing.prompt[context] = promptField.value;
    else editing.prompt = promptField.value;
    error.hidden = true;
    hint();
  };
  separate.onchange = () => {
    if (separate.checked) {
      const previous = splitDrafts.get(editing);
      editing.prompt =
        previous && previous.shared === editing.prompt
          ? previous.variants
          : Object.fromEntries(Object.keys(contexts).map((type) => [type, promptFor(editing, type)]));
    } else {
      const variants = editing.prompt;
      const original =
        !isCustom(editing) &&
        Object.keys(contexts).every((type) => variants[type] === defaults[editing.id][type]);
      editing.prompt = original ? null : promptField.value;
      splitDrafts.set(editing, { variants, shared: editing.prompt });
    }
    error.hidden = true;
    renderPrompt();
  };
  for (const b of document.querySelectorAll('#promptContexts button')) {
    b.onclick = () => {
      context = b.dataset.context;
      error.hidden = true;
      renderPrompt();
    };
  }
  $('#restoreShortcut').onclick = () => {
    splitDrafts.delete(editing);
    editing.prompt = null;
    edit(editing);
  };
  $('#addShortcut').onclick = () => {
    const row = { id: 'custom-' + crypto.randomUUID(), name: '', prompt: '' };
    draft.push(row);
    edit(row);
    nameField.focus();
  };
  $('#exampleShortcut').onclick = () => {
    editing.name = '举例';
    editing.prompt = '为这段选取的文段举一个例子便于我理解';
    edit(editing);
    promptField.focus();
  };
  $('#removeShortcut').onclick = () => {
    const i = draft.indexOf(editing);
    draft.splice(i, 1);
    edit(draft[i] ?? draft[i - 1]);
  };
  $('#saveShortcuts').onclick = save;
  window.addEventListener('storage', (event) => {
    if (event.key !== storageKey && event.key !== null) return;
    actions = readActions();
    renderButtons();
    if (dialog.open) showError('其他窗口已修改快捷操作。保存会覆盖那些修改，取消后重新打开可查看新设置。');
  });
}
