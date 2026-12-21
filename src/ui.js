import {
  createElement,
  FolderOpen,
  FileText,
  PanelLeft,
  PanelRight,
  Search,
  Settings2,
  ChevronUp,
  ChevronDown,
  Minus,
  Plus,
  Scan,
  ScanText,
  Maximize,
  FilePlus2,
  Sparkles,
  Lightbulb,
  Languages,
  Copy,
  Trash2,
  X,
  ArrowUpRight,
  ArrowUp,
  ListChecks,
  ShieldCheck,
  Quote,
  Square,
  RotateCcw,
  House,
  ChartNoAxesColumn,
  BookOpen,
  ChevronRight,
  BookOpenText,
  RefreshCw,
  Plug,
  Pencil,
  Check,
  Star,
  Cpu,
  Terminal,
  Cloud,
  FileLock2,
  BookMarked,
  Zap,
  Paperclip,
  SlidersHorizontal,
} from 'lucide';
const icons = {
  FolderOpen,
  FileText,
  PanelLeft,
  PanelRight,
  Search,
  Settings2,
  ChevronUp,
  ChevronDown,
  Minus,
  Plus,
  Scan,
  ScanText,
  Maximize,
  FilePlus2,
  Sparkles,
  Lightbulb,
  Languages,
  Copy,
  Trash2,
  X,
  ArrowUpRight,
  ArrowUp,
  ListChecks,
  ShieldCheck,
  Quote,
  Square,
  RotateCcw,
  House,
  ChartNoAxesColumn,
  BookOpen,
  ChevronRight,
  BookOpenText,
  RefreshCw,
  Plug,
  Pencil,
  Check,
  Star,
  Cpu,
  Terminal,
  Cloud,
  FileLock2,
  BookMarked,
  Zap,
  Paperclip,
  SlidersHorizontal,
};
const icon = (name) => createElement(icons[name], { 'aria-hidden': 'true' });
const $ = (s) => document.querySelector(s);
export function initUI() {
  document.querySelectorAll('[data-i]').forEach((i) => i.replaceWith(icon(i.dataset.i)));
  document.querySelectorAll('button[title]').forEach((b) => b.setAttribute('aria-label', b.title));
  document.querySelectorAll('[data-close]').forEach((b) => (b.onclick = () => b.closest('dialog').close()));
}
let toastTimer;
function notify(text, delay = 3200) {
  const el = $('#toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), delay);
}
function el(tag, cls, text) {
  const node = document.createElement(tag);
  node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

export { $, el, icon, notify };
export function button(label, symbol, cls = '', text = '') {
  const b = el('button', cls);
  b.title = label;
  b.type = 'button';
  b.setAttribute('aria-label', label);
  if (symbol) b.append(icon(symbol));
  if (text) b.append(text);
  return b;
}
export const fmt = (n) => Number(n).toLocaleString('zh-CN', { maximumFractionDigits: 2 });
export const stamp = (time) =>
  new Date(time).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
export const postHeaders = { 'Content-Type': 'application/json', 'x-moye': '1' };
export async function post(path, body, signal) {
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: postHeaders,
      signal,
      body: JSON.stringify(body || {}),
    });
    if (res.status === 404) throw Error('请重启墨页服务以使用新功能。');
    const message = await res.json();
    if (!res.ok || message.error) throw Error(message.error || '本地服务异常');
    return message;
  } catch (e) {
    if (e instanceof TypeError) throw Error('无法连接墨页服务，请检查本机服务是否启动。');
    throw e;
  }
}
