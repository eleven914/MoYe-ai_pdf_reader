import { $, el, icon, button, initUI, notify, stamp } from './ui.js';
import { viewer } from './viewer.js';
import { byId, initModels, currentDefaults } from './models.js';
import { showChat, leaveChat, initChat, updateProfile, readAll } from './chat.js';
import { initUsage } from './usage.js';
import {
  openRecord,
  identify,
  cacheFile,
  updateRecord,
  clearFiles,
  eraseHistory,
  recent,
  getFile,
} from './library.js';

const tabs = new Map(),
  home = $('#home'),
  main = $('main'),
  bar = $('#tabs'),
  keep = $('#cacheMode');
const cacheKey = 'moye:cacheFiles',
  sessionKey = 'moye:tabs2';
let active = null,
  records = [],
  reading = Promise.resolve(),
  positionTimer,
  scan = 0;

function rememberSession() {
  try {
    sessionStorage.setItem(sessionKey, JSON.stringify({ tabs: [...tabs.keys()], active: active?.id }));
  } catch {}
}
function updateTab(tab) {
  const { tabEl: node } = tab;
  node.classList.toggle('activeTab', active === tab);
  node.classList.toggle('running', !!tab.job);
  const select = node.querySelector('.tabSelect');
  select.setAttribute('aria-pressed', String(active === tab));
  select.title =
    tab.filename + ' · ' + tab.doc.numPages + ' 页' + (tab.job ? ' · ' + (tab.status || '正在回答') : '');
  if (!tab.job && active !== tab && tab.turns.length > tab.seen) node.classList.add('unread');
  if (tab === active) {
    node.classList.remove('unread');
    if (!tab.job) tab.seen = tab.turns.length;
  }
}
function checkOverflow() {
  $('#tabPicker').hidden = bar.scrollWidth <= bar.clientWidth + 1;
  if (!$('#tabPicker').hidden) {
    const select = $('#tabPicker select');
    select.replaceChildren(
      new Option('切换文档…', ''),
      ...[...tabs.values()].map(
        (tab) => new Option(tab.displayTitle + ' · ' + tab.doc.numPages + ' 页', tab.id),
      ),
    );
    select.value = active?.id || '';
  }
}
function addTab(tab) {
  const node = el('div', 'docTab');
  const select = button(tab.filename, null, 'tabSelect');
  const base = tab.filename.replace(/\.pdf$/i, '');
  let title = base,
    n = 1;
  const used = new Set([...tabs.values()].map((t) => t.displayTitle));
  while (used.has(title)) title = base + ' (' + ++n + ')';
  tab.displayTitle = title;
  select.append(icon('FileText'), el('span', '', title), el('i', 'activity'));
  select.onclick = () => activate(tab);
  const close = button('关闭 ' + tab.filename, 'X', 'tabClose');
  close.onclick = () => closeTab(tab);
  node.onauxclick = (e) => {
    if (e.button === 1) closeTab(tab);
  };
  node.append(select, close);
  tab.tabEl = node;
  tab.seen = tab.turns.length;
  bar.append(node);
  tabs.set(tab.id, tab);
  updateTab(tab);
  checkOverflow();
}
function updatePosition(tab) {
  if (!tab || tab !== active) return;
  tab.view = viewer.position();
  if (tab.generation && tab.view) updateRecord(tab, { view: tab.view }).catch(() => {});
}
function activate(tab) {
  if (active === tab || tab?.closing || (!tab && active === null)) return;
  const prev = active;
  if (prev) {
    updatePosition(prev);
    leaveChat();
    viewer.unmount();
  }
  active = tab;
  $('#tabPicker select').value = tab?.id || '';
  home.hidden = !!tab;
  main.hidden = !tab;
  $('#goHome').classList.toggle('active', !tab);
  $('#toggleAI').hidden = !tab;
  document.body.classList.toggle('reading', !!tab);
  $('#settings span').textContent = tab ? '模型设置' : '模型管理';
  if (prev) updateTab(prev);
  if (tab) {
    updateTab(tab);
    tab.tabEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    viewer.mount(tab);
    showChat(tab);
    if (tab.generation) updateRecord(tab, { last: Date.now() }).catch(() => {});
  } else {
    document.title = '墨页 · AI PDF 阅读器';
    $('#title').textContent = '';
    refreshHome();
  }
  rememberSession();
}
async function closeTab(tab, confirmed = false) {
  if (!tab || tab.closing) return;
  if (tab.job && !confirmed && !confirm('关闭「' + tab.filename + '」会停止本次回答，确定关闭吗？')) return;
  tab.closing = true;
  const list = [...tabs.values()],
    index = list.indexOf(tab);
  tab.job?.abort();
  if (active === tab) activate(list[index + 1] || list[index - 1] || null);
  tab.tabEl.remove();
  tabs.delete(tab.id);
  rememberSession();
  checkOverflow();
  try {
    await tab.done;
    await tab.coverJob;
  } finally {
    await tab.doc.destroy().catch(() => {});
  }
  if (!active) refreshHome();
}
function taskChanged(tab) {
  updateTab(tab);
  if (!active && !tab.job) refreshHome();
}
function profileChanged() {
  for (const tab of tabs.values()) {
    const next = byId(tab.profile.id);
    if (!next || next.url !== tab.profile.url) {
      tab.job?.abort();
      tab.profile = byId('local');
    } else {
      if (next.model !== tab.profile.model || next.revision !== tab.profile.revision) tab.job?.abort();
      tab.profile = next;
    }
  }
  updateProfile();
}
function cacheNote() {
  $('#cacheNote').textContent = keep.checked
    ? '最多 12 份，共 256 MB。加密 PDF 不缓存。'
    : '仅保存记录。下次阅读请重新选择同一文件。';
}
async function cache(tab, file) {
  if (!keep.checked || tab.encrypted || !tab.generation) return;
  let cover;
  try {
    const rect = tab.first.getViewport({ scale: 1 });
    const canvas = document.createElement('canvas');
    const viewport = tab.first.getViewport({ scale: Math.min(135 / rect.width, 185 / rect.height) });
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await tab.first.render({ canvas, viewport }).promise;
    cover = canvas.toDataURL('image/jpeg', 0.83);
  } catch {}
  if (!keep.checked) return;
  try {
    await cacheFile(tab, file, cover);
    if (!active) refreshHome();
  } catch {
    notify('PDF 未能缓存，下次请选择原文件。');
  }
}
async function openFile(file, restoring = false) {
  if (!/\.pdf$/i.test(file.name)) throw Error('请选择 PDF 文件。');
  const buffer = await file.arrayBuffer(),
    id = await identify(buffer);
  if (tabs.has(id)) {
    activate(tabs.get(id));
    return;
  }
  const tab = { id, filename: file.name, ...(await viewer.prepare(buffer)) };
  try {
    Object.assign(tab, await openRecord(tab));
  } catch {
    tab.turns = [];
    notify('无法访问本机存储，本次对话仅在该标签内保留。', 6000);
  }
  const { profile, auto } = await currentDefaults();
  tab.profile = profile;
  addTab(tab);
  activate(tab);
  tab.coverJob = cache(tab, file);
  if (auto && tab.fresh && !restoring) readAll(tab, true);
}
function schedule(run) {
  reading = reading.then(async () => {
    const loading = setTimeout(() => document.body.classList.add('opening'), 450);
    try {
      await run();
    } catch (e) {
      notify(e.message || '未能打开文档。');
    } finally {
      clearTimeout(loading);
      document.body.classList.remove('opening');
    }
  });
  return reading;
}
function openFiles(files) {
  for (const file of files) schedule(() => openFile(file));
}
async function openRecent(doc) {
  const tab = tabs.get(doc.id);
  if (tab) return activate(tab);
  if (doc.size) {
    try {
      const file = await getFile(doc.id);
      if (file) return schedule(() => openFile(file));
    } catch {}
  }
  notify('请选择原 PDF，墨页会按文件内容匹配历史记录。', 5000);
  $('#file').click();
}
function renderShelf() {
  const box = $('#recent'),
    query = $('#filter').value.toLocaleLowerCase().trim();
  box.replaceChildren();
  $('#docCount').textContent = records.length;
  $('.searchbox').hidden = !records.length;
  if (!records.length) {
    $('#filter').value = '';
    const empty = el('div', 'emptyShelf');
    const glyph = el('div', 'emptyGlyph');
    glyph.append(icon('BookMarked'));
    empty.append(
      glyph,
      el('b', '', '还没有阅读记录'),
      el('p', '', '打开 PDF 后，可以在这里继续上次的阅读和对话。'),
    );
    box.append(empty);
    return;
  }
  const shown = records.filter((r) => r.filename.toLocaleLowerCase().includes(query));
  if (!shown.length) {
    box.append(el('p', 'noResults', '没有找到匹配的文档。'));
    return;
  }
  for (const doc of shown) {
    const row = el('div', 'recentRow');
    const tab = tabs.get(doc.id);
    const title = tab?.displayTitle || doc.filename.replace(/\.pdf$/i, '');
    const open = button(doc.filename, null, 'recentOpen');
    const cover = el('span', 'recentCover');
    if (doc.cover) {
      const img = el('img', '');
      img.src = doc.cover;
      img.alt = '';
      img.loading = 'lazy';
      cover.append(img);
    } else cover.append(icon(doc.encrypted ? 'FileLock2' : 'FileText'));
    const text = el('span', 'recentText'),
      meta = el('span', 'recentMeta');
    const page = tab?.view?.page || doc.view?.page || 1;
    meta.append(
      el('span', '', '第 ' + page + ' / ' + doc.pages + ' 页'),
      el('span', '', doc.count + ' 条对话'),
      el('span', '', stamp(doc.last)),
    );
    text.append(el('b', '', title), meta);
    open.append(cover, text);
    if (tab || !doc.size || doc.analyzed)
      open.append(
        el('small', 'tag', tab ? (tab.job ? '回答中' : '已打开') : !doc.size ? '重选文件' : '已分析'),
      );
    open.onclick = () => openRecent(doc);
    const remove = button('删除「' + title + '」的本机记录', 'Trash2', 'removeRecord');
    remove.onclick = async () => {
      if (
        !confirm(
          '删除「' +
            doc.filename +
            '」的本机对话、阅读记录和缓存？' +
            (tab ? '此文档标签也将关闭。' : '') +
            '原始文件不受影响。',
        )
      )
        return;
      try {
        if (tab) await closeTab(tab, true);
        await eraseHistory(doc.id, true);
        refreshHome();
      } catch {
        notify('无法删除记录，请稍后重试。');
      }
    };
    row.append(open, remove);
    box.append(row);
  }
}
async function refreshHome() {
  const id = ++scan;
  try {
    const data = await recent();
    if (id !== scan) return;
    records = data;
    renderShelf();
  } catch {
    $('#recent').replaceChildren(el('p', 'noResults', '无法访问本地记录。请允许浏览器保存数据。'));
  }
}
async function restoreSession() {
  try {
    if (performance.getEntriesByType('navigation')[0]?.type !== 'reload') return;
    const session = JSON.parse(sessionStorage.getItem(sessionKey) || 'null');
    if (!session || !keep.checked) return;
    await schedule(async () => {
      for (const id of session.tabs) {
        const file = await getFile(id);
        if (file) await openFile(file, true);
      }
      activate(tabs.get(session.active) || null);
    });
  } catch {}
}
function controls() {
  $('#goHome').onclick = $('#brand').onclick = () => activate(null);
  $('#filter').oninput = renderShelf;
  $('#tabPicker select').onchange = (e) => {
    if (tabs.has(e.target.value)) activate(tabs.get(e.target.value));
  };
  new ResizeObserver(checkOverflow).observe(bar);
  $('#demo').onclick = () =>
    schedule(async () => {
      const response = await fetch('/sample.pdf');
      if (!response.ok) throw Error('示例论文不可用。');
      const file = new File([await response.blob()], 'MoYe Reading Guide.pdf', { type: 'application/pdf' });
      await openFile(file);
    });
  bar.onwheel = (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      bar.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  };
  try {
    keep.checked = localStorage.getItem(cacheKey) !== 'off';
  } catch {
    keep.checked = false;
  }
  cacheNote();
  keep.onchange = async () => {
    if (!keep.checked && !confirm('清空本浏览器缓存的 PDF 和缩略图？对话和页码会保留。')) {
      keep.checked = true;
      return;
    }
    try {
      localStorage.setItem(cacheKey, keep.checked ? 'on' : 'off');
      if (!keep.checked) await clearFiles();
      cacheNote();
      refreshHome();
    } catch {
      notify('无法更改缓存设置。');
    }
  };
  $('#scroll').addEventListener('scroll', () => {
    clearTimeout(positionTimer);
    positionTimer = setTimeout(() => updatePosition(active), 350);
  });
  addEventListener('pagehide', () => {
    updatePosition(active);
    rememberSession();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) updatePosition(active);
    else if (!active) refreshHome();
  });
  addEventListener('storage', (e) => {
    if (e.key === cacheKey) {
      keep.checked = e.newValue !== 'off';
      cacheNote();
    }
  });
}
initUI();
try {
  const status = await (await fetch('/status')).json();
  await initModels(
    {
      current: () => active,
      select: (tab, p) => {
        if (tab.profile.id !== p.id) tab.job?.abort();
        tab.profile = p;
        updateProfile();
      },
      changed: profileChanged,
    },
    status,
  );
  controls();
  viewer.init({ ...initChat(taskChanged, status.multiImages), onFiles: openFiles });
  $('#demo').hidden = !status.demo;
  await Promise.all([initUsage(), refreshHome()]);
  await restoreSession();
  document.body.dataset.ready = 'true';
} catch (e) {
  console.error(e);
  notify('墨页初始化失败，请重新启动本地服务。', 8000);
}
