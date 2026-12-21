import { $, el, icon, notify, button, post } from './ui.js';
import {
  endpoint,
  loadSettings,
  preferences,
  saveProfile,
  forgetProfile,
  requestProfile,
} from './api-profile.js';

const manager = $('#manage'),
  config = $('#config'),
  provider = $('#provider'),
  secret = $('#secret'),
  remember = $('#remember'),
  apply = $('#applyConfig'),
  pick = $('#defaultModel'),
  agentPick = $('#codexModel');
let reuse, lookupController;
let book = { defaultId: 'local', profiles: [], codexModel: '', auto: false, scans: false },
  available,
  agentState = '正在检查安装状态…',
  agentModels = [],
  editing,
  quick,
  saving = false,
  hooks,
  temporary,
  temporaryDefault = false,
  checking = false;
export function profiles() {
  const codex = {
    kind: 'codex',
    id: 'codex',
    model: book.codexModel,
    name: 'Codex' + (book.codexModel ? ' · ' + book.codexModel : ''),
  };
  return [
    { kind: 'local', id: 'local', model: 'Qwen3', name: '本地 Qwen3' },
    codex,
    ...book.profiles,
    ...(temporary ? [temporary] : []),
  ];
}
export const byId = (id) => profiles().find((p) => p.id === id);
export const defaultProfile = () =>
  byId(temporaryDefault ? temporary?.id : book.defaultId) || byId('local');
export const label = (p) => p.name || p.model;
export const providerId = (p) => (p.kind === 'api' ? p.url : p.kind);
export const autoEnabled = () => !temporaryDefault && book.auto;
export const useScans = (p) => book.scans && p.kind !== 'local' && p.id === book.defaultId;
export function ensureAvailable(profile) {
  if (profile.kind === 'local' && !available) throw Error('未找到本地模型，可在设置中选择其他模型。');
}
export async function currentDefaults() {
  await savingPreference;
  // Before any unattended request, verify the preference and provider are still current.
  if (temporaryDefault) return { profile: temporary, auto: false };
  let current;
  try {
    current = await loadSettings();
  } catch {
    return { profile: defaultProfile(), auto: false };
  }
  if (book.revision !== current.revision) adopt(current);
  return { profile: defaultProfile(), auto: autoEnabled() };
}
function caption(p) {
  if (p.kind === 'local') return available ? '本机运行 · 无需密钥' : '未找到模型文件';
  if (p.kind === 'codex') return '本地 Agent · ' + agentState;
  return (
    (p.temporary ? '仅本次 · ' : '') +
    (p.name ? p.model + ' · ' : '') +
    new URL(p.url).host +
    (p.hasKey ? ' · 已保存密钥' : '')
  );
}
function selectText(p) {
  if (p.kind === 'local') return '本地 · Qwen3 1.7B';
  if (p.kind === 'codex') return 'Agent · ' + label(p) + '（在线）';
  return (p.temporary ? '临时' : 'API') + ' · ' + label(p) + ' · ' + new URL(p.url).host;
}
function draw() {
  const def = defaultProfile();
  pick.replaceChildren(...profiles().map((p) => new Option(selectText(p), p.id)));
  pick.value = def.id;
  $('#autoAnalyze').checked = autoEnabled();
  $('#autoAnalyze').disabled = !!def.temporary;
  $('#scanMode').checked = useScans(def);
  $('#scanRow').hidden = def.kind === 'local' || def.temporary;
  const dest =
    def.kind === 'local'
      ? '本机分段处理。'
      : def.kind === 'codex'
        ? '全文将通过 Codex 在线处理，消耗账号额度。'
        : '全文将发送至 ' + new URL(def.url).host + '，可能产生费用。';
  $('#autoNote').textContent = def.temporary ? '临时接口仅可手动分析。' : dest + '再次打开时不会重复分析。';
  if (manager.open) drawList();
}
function drawList() {
  const tab = hooks.current(),
    def = defaultProfile(),
    box = $('#modelList');
  $('#manageTitle').textContent = tab ? '选择阅读模型' : '模型与接口';
  $('#manageHelp').textContent = tab
    ? '点击模型切换当前文档。星标决定新文档的默认模型。'
    : '点击星标设为默认，修改默认模型后需重新开启自动分析。';
  box.replaceChildren();
  for (const p of profiles()) {
    const row = el('div', 'providerRow');
    const select = button((tab ? '使用 ' : '设为默认 ') + label(p), null, 'providerMain');
    const glyph = el('span', 'kind ' + p.kind);
    glyph.append(icon(p.kind === 'api' ? 'Cloud' : p.kind === 'codex' ? 'Terminal' : 'Cpu'));
    const text = el('span', 'providerText');
    text.append(el('b', '', label(p)), el('small', '', (def.id === p.id ? '默认 · ' : '') + caption(p)));
    select.append(glyph, text);
    if (tab?.profile?.id === p.id) {
      select.append(icon('Check'));
      row.classList.add('chosen');
    }
    select.onclick = async () => {
      if (tab) {
        hooks.select(tab, p);
        manager.close();
        notify('当前文档使用 ' + label(p));
      } else await setDefault(p.id);
    };
    const star = button(
      def.id === p.id ? '默认模型' : '设为默认模型',
      'Star',
      'setDefault' + (def.id === p.id ? ' isDefault' : ''),
    );
    star.setAttribute('aria-pressed', String(def.id === p.id));
    star.onclick = () => setDefault(p.id);
    row.append(select, star);
    if (p.kind !== 'local') {
      const edit = button('编辑 ' + label(p), 'Pencil', 'editProfile');
      edit.onclick = () => configure(p, false);
      row.append(edit);
    } else row.append(el('span', 'btnGap'));
    box.append(row);
  }
}
export function openManager() {
  drawList();
  manager.showModal();
}
function adopt(next) {
  book = next;
  draw();
  hooks.changed();
}
let savingPreference = Promise.resolve();
function prefer(options) {
  savingPreference = savingPreference.then(() => persist(options));
  return savingPreference;
}
async function persist(options) {
  try {
    const next = await preferences(book, options);
    temporaryDefault = false;
    adopt(next);
    return true;
  } catch (e) {
    notify(e instanceof DOMException ? '无法保存，请检查浏览器存储权限。' : e.message);
    draw();
    return false;
  }
}
async function setDefault(id) {
  if (defaultProfile().id === id) return;
  if (temporary?.id === id) {
    temporaryDefault = true;
    draw();
    return;
  }
  const before = autoEnabled();
  if (await prefer({ defaultId: id }))
    notify('默认模型已设为 ' + label(defaultProfile()) + (before ? '，自动分析已关闭' : ''));
}
function drawAgent(value) {
  agentPick.replaceChildren(new Option('跟随 Codex 默认模型', ''));
  for (const m of agentModels)
    agentPick.append(new Option((m.name || m.id) + (m.image ? ' · 支持图片' : ''), m.id));
  if (value && !agentModels.some((m) => m.id === value)) agentPick.append(new Option(value, value));
  agentPick.value = value;
  $('#agentStatus').textContent = agentState;
}
async function connect() {
  if (checking) return;
  checking = true;
  $('#checkAgent').disabled = true;
  $('#agentStatus').textContent = '正在检查本机 Codex…';
  try {
    const result = await post('/agent/info');
    agentState = result.loggedIn
      ? '已连接 · ' + (result.kind === 'chatgpt' ? 'ChatGPT 登录' : '已登录')
      : '未登录，请在 Codex 中先登录';
    agentModels = result.models || [];
  } catch (e) {
    agentState = e.message;
  } finally {
    drawAgent(agentPick.value);
    checking = false;
    $('#checkAgent').disabled = false;
    if (manager.open) drawList();
  }
}
function error(message = '') {
  $('#configError').textContent = message;
  $('#configError').hidden = !message;
}
function resetLookup() {
  lookupController?.abort();
  lookupController = null;
  $('#discovered').hidden = true;
  $('#lookupStatus').hidden = true;
  $('#lookup').disabled = false;
}
async function keyFor(url) {
  const source = editing || reuse;
  return secret.value.trim() || (source?.url === url ? (await requestProfile(source)).key : '');
}
async function lookup() {
  resetLookup();
  const ctrl = (lookupController = new AbortController());
  const status = $('#lookupStatus');
  status.hidden = false;
  status.textContent = '正在读取模型…';
  $('#lookup').disabled = true;
  try {
    const url = endpoint($('#endpoint').value);
    const key = await keyFor(url);
    const { models } = await post('/models', { url, key }, ctrl.signal);
    if (ctrl.signal.aborted) return;
    const pick = $('#discovered');
    pick.replaceChildren(
      new Option('请选择模型（' + models.length + ' 个）', ''),
      ...models.map((id) => new Option(id, id)),
    );
    pick.hidden = false;
    status.hidden = true;
    pick.onchange = () => {
      if (pick.value) $('#modelName').value = pick.value;
    };
    pick.focus();
  } catch (e) {
    if (!ctrl.signal.aborted) status.textContent = e.message;
  } finally {
    if (lookupController === ctrl) $('#lookup').disabled = false;
  }
}
function options() {
  const custom = provider.value === 'api';
  $('#remote').hidden = !custom;
  $('#localTip').hidden = provider.value !== 'local';
  $('#codexOptions').hidden = provider.value !== 'codex';
  $('#endpoint').required = $('#modelName').required = custom;
  $('#endpoint').disabled = !custom;
  $('#forget').hidden = !editing || !custom;
  $('#forget').textContent = editing?.temporary ? '移除临时接口' : '删除此接口、模型和密钥';
  let url;
  try {
    url = endpoint($('#endpoint').value);
  } catch {}
  const keySource = editing || reuse;
  secret.placeholder =
    keySource?.hasKey && keySource.url === url
      ? keySource.temporary
        ? '本次已填写，留空沿用'
        : '已保存，留空沿用，输入新密钥可替换'
      : '填写服务商提供的 API 密钥';
  $('#rememberTip').textContent = remember.checked
    ? '密钥加密保存在此浏览器，再次打开时自动恢复。'
    : '仅本次使用，刷新后恢复之前的设置。';
  $('#defaultRow').hidden = custom && !remember.checked;
  apply.textContent = quick
    ? custom && remember.checked
      ? '保存并应用'
      : '应用设置'
    : custom && !remember.checked
      ? '仅本次使用'
      : '保存设置';
  $('#checkAgent').disabled = checking;
}
export function configure(p = hooks.current()?.profile || defaultProfile(), direct = true, kind) {
  quick = direct;
  reuse = null;
  resetLookup();
  $('#reuseRow').hidden = !!p || !book.profiles.length;
  $('#reuseProfile').replaceChildren(
    new Option('手动填写', ''),
    ...book.profiles.map((a) => new Option(label(a) + ' · ' + new URL(a.url).host, a.id)),
  );
  editing = p?.kind === 'api' ? p : direct ? book.profiles.at(-1) : null;
  $('#configTitle').textContent = direct ? '模型设置' : p ? '编辑模型' : '添加 API 模型';
  provider.value = kind || p?.kind || 'api';
  $('#endpoint').value = editing?.url || '';
  $('#modelName').value = editing?.model || '';
  $('#nickname').value = editing?.name || '';
  for (const k of ['balancePath', 'balanceField', 'balanceUnit']) $('#' + k).value = editing?.[k] || '';
  $('#balanceFields').open = !!editing?.balancePath;
  secret.value = '';
  remember.checked = !editing?.temporary;
  $('#makeDefault').checked = p?.id === defaultProfile().id;
  drawAgent(book.codexModel);
  options();
  error();
  config.showModal();
}
function dropTemp() {
  if (!temporary) return;
  temporary = null;
  temporaryDefault = false;
}
async function changeSettings(operation) {
  if (saving) return;
  saving = true;
  error();
  const controls = [...config.querySelectorAll('button,input,select')];
  controls.forEach((c) => (c.disabled = true));
  try {
    const wasAuto = autoEnabled();
    const msg = await operation();
    config.close();
    if (quick && manager.open) manager.close();
    notify(msg + (wasAuto && !autoEnabled() ? '，自动分析已关闭' : ''));
  } catch (e) {
    error(e instanceof DOMException ? '无法访问本机设置，请允许网站保存数据或仅本次使用。' : e.message);
  } finally {
    saving = false;
    controls.forEach((c) => (c.disabled = false));
    options();
  }
}
async function save() {
  const set = $('#makeDefault').checked;
  let selected;
  if (provider.value !== 'api') {
    const id = provider.value;
    const updated = await preferences(book, {
      ...(set ? { defaultId: id } : {}),
      ...(id === 'codex' ? { codexModel: agentPick.value } : {}),
    });
    if (set) temporaryDefault = false;
    adopt(updated);
    selected = byId(id);
  } else {
    const url = endpoint($('#endpoint').value),
      model = $('#modelName').value.trim(),
      name = $('#nickname').value.trim();
    if (!model) throw Error('请填写模型名称。');
    const fields = { url, model, name };
    for (const k of ['balancePath', 'balanceField', 'balanceUnit']) fields[k] = $('#' + k).value.trim();
    if (
      (fields.balancePath || fields.balanceField) &&
      (!/^\/(?!\/)[a-zA-Z0-9._/-]+$/.test(fields.balancePath) ||
        !/^[\w-]+(\.[\w-]+)*$/.test(fields.balanceField))
    )
      throw Error('请输入同站点的余额路径及 JSON 数值字段。');
    let key = secret.value.trim();
    if (!key && (editing?.temporary || reuse)) key = await keyFor(url);
    if (remember.checked) {
      const result = await saveProfile(book, fields, key, editing?.temporary ? null : editing, set);
      if (editing?.temporary) dropTemp();
      if (set) temporaryDefault = false;
      adopt(result.book);
      selected = byId(result.id);
    } else {
      if (!key && editing?.url === url) key = (await requestProfile(editing)).key;
      temporary = { ...fields, id: crypto.randomUUID(), kind: 'api', temporary: true, hasKey: !!key, key };
      temporaryDefault = !hooks.current();
      selected = temporary;
      draw();
      hooks.changed();
    }
  }
  if ((quick || selected.temporary) && hooks.current()) hooks.select(hooks.current(), selected);
  return (selected.temporary ? '仅本次使用 ' : quick ? '已应用 ' : '已保存 ') + label(selected);
}
export async function initModels(callbacks, status) {
  hooks = callbacks;
  available = status.model;
  try {
    book = await loadSettings();
  } catch {
    notify('无法读取设置，请允许浏览器保存数据。');
  }
  if (!available) $('#localTip').textContent = '本机没有安装 Qwen3 模型。';
  draw();
  post('/agent')
    .then(({ installed }) => {
      if (agentState === '正在检查安装状态…') {
        agentState = installed ? '已在本机安装' : '未发现 Codex';
        $('#agentStatus').textContent = agentState;
        if (manager.open) drawList();
      }
    })
    .catch(() => {
      agentState = '未能检查安装状态';
    });
  pick.onchange = () => setDefault(pick.value);
  $('#autoAnalyze').onchange = (e) => prefer({ auto: e.target.checked });
  $('#scanMode').onchange = (e) => prefer({ scans: e.target.checked });
  $('#checkAgent').onclick = connect;
  $('#addApi').onclick = () => configure(null, false);
  $('#settings').onclick = () => (hooks.current() ? configure() : openManager());
  $('#manageBtn').onclick = $('#model').onclick = openManager;
  $('#visionTip').onclick = () => configure(undefined, true, 'api');
  provider.onchange = remember.onchange = options;
  $('#endpoint').oninput = () => {
    resetLookup();
    options();
  };
  secret.oninput = resetLookup;
  $('#lookup').onclick = lookup;
  $('#reuseProfile').onchange = (e) => {
    reuse = byId(e.target.value);
    $('#endpoint').value = reuse?.url || '';
    secret.value = '';
    for (const k of ['balancePath', 'balanceField', 'balanceUnit']) $('#' + k).value = reuse?.[k] || '';
    resetLookup();
    options();
  };
  config.onclose = () => {
    secret.value = '';
    resetLookup();
  };
  config.oncancel = (e) => {
    if (saving) e.preventDefault();
  };
  $('#forget').onclick = () => {
    if (!editing || !confirm('删除「' + label(editing) + '」的接口、模型和密钥？已保存的对话会保留。'))
      return;
    changeSettings(async () => {
      if (editing.temporary) {
        dropTemp();
        draw();
        hooks.changed();
      } else adopt(await forgetProfile(book, editing.id));
      return '已移除所选接口和密钥';
    });
  };
  config.querySelector('form').onsubmit = (e) => {
    e.preventDefault();
    changeSettings(save);
  };
}
