import { getDocument, GlobalWorkerOptions, TextLayer } from './pdf.mjs';
GlobalWorkerOptions.workerSrc = '/pdf.worker.mjs';
const $ = (s) => document.querySelector(s);
const scroll = $('#scroll'),
  paper = $('#paper'),
  rail = $('#thumbs'),
  menu = $('#menu'),
  finder = $('#finder');
const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const compact = (t) =>
  t
    .replace(/([a-z])-\s*\n\s*([a-z])/gi, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
const label = (p, q = p) => '第 ' + p + (p === q ? '' : '–' + q) + ' 页';
let doc,
  current = 1,
  records = [],
  fit = true,
  zoom = 1,
  observer,
  thumbObserver,
  renderId = 0;
let cropped = false,
  drag,
  activeRange,
  searchId = 0,
  matches = [],
  result = 0,
  notify,
  quote,
  showAI;
let count = 0;
const waiting = [];
function enqueue(run) {
  waiting.push(run);
  pump();
}
function pump() {
  while (count < 3 && waiting.length) {
    count++;
    waiting
      .shift()()
      .catch((e) => {
        if (e?.name !== 'RenderingCancelledException' && e?.name !== 'AbortException') console.warn(e);
      })
      .finally(() => {
        count--;
        pump();
      });
  }
}
function mark(name, ranges = []) {
  if (!CSS.highlights) return;
  if (ranges.length) CSS.highlights.set(name, new Highlight(...ranges));
  else CSS.highlights.delete(name);
}
function password(update, reason, cancel) {
  const box = $('#password'),
    form = box.querySelector('form'),
    field = form.querySelector('input');
  field.value = '';
  box.querySelector('p').textContent = reason === 2 ? '密码不正确，请重试' : '';
  form.onsubmit = (e) => {
    e.preventDefault();
    box.close();
    update(field.value);
    field.value = '';
  };
  box.oncancel = () => {
    field.value = '';
    cancel();
  };
  box.showModal();
  field.focus();
}
async function prepare(data) {
  const task = getDocument({
    data,
    cMapUrl: '/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/standard_fonts/',
    wasmUrl: '/wasm/',
    iccUrl: '/iccs/',
    isEvalSupported: false,
  });
  let cancel,
    encrypted = false;
  const cancelled = new Promise((resolve, reject) => {
    cancel = () => reject(new Error('已取消打开'));
  });
  task.onPassword = (update, reason) => {
    encrypted = true;
    password(update, reason, cancel);
  };
  try {
    const pdf = await Promise.race([task.promise, cancelled]);
    const first = await pdf.getPage(1);
    return { doc: pdf, first, encrypted };
  } catch (error) {
    await task.destroy().catch(() => {});
    throw Error(error?.message === '已取消打开' ? error.message : '无法打开此 PDF，请检查文件或密码');
  }
}
function position() {
  if (!doc) return;
  const r = records[current - 1].sheet;
  return {
    page: current,
    fit,
    zoom,
    width: scroll.clientWidth,
    offset: (scroll.scrollTop - r.offsetTop) / Math.max(1, r.offsetHeight),
    left: scroll.scrollLeft,
    rail: rail.scrollTop,
  };
}
function unmount() {
  renderId++;
  observer?.disconnect();
  thumbObserver?.disconnect();
  clearSearch();
  finder.querySelector('input').value = '';
  setCrop(false);
  clearQuote();
  for (const rec of records) {
    cleanup(rec);
    rec.thumbJob?.cancel();
  }
  doc = null;
  waiting.length = 0;
  records = [];
  paper.replaceChildren();
  rail.replaceChildren();
}
function mount(tab) {
  const { first, filename, view = {} } = tab;
  doc = tab.doc;
  fit = (view.fit ?? true) || !!(view.width && scroll.clientWidth < view.width * 0.65);
  zoom = view.zoom || 1;
  current = clamp(view.page || 1, 1, doc.numPages);
  $('#empty').hidden = true;
  $('#title').textContent = filename;
  $('#title').title = filename;
  document.title = filename + ' · 墨页';
  $('#pages').textContent = doc.numPages;
  const { width, height } = first.getViewport({ scale: 1 });
  for (let num = 1; num <= doc.numPages; num++) {
    const sheet = document.createElement('div');
    sheet.className = 'sheet';
    sheet.dataset.page = num;
    sheet.setAttribute('aria-label', label(num));
    const thumb = document.createElement('button'),
      preview = document.createElement('canvas');
    thumb.className = 'thumb';
    thumb.dataset.page = num;
    thumb.title = label(num);
    preview.width = 168;
    preview.height = Math.round((168 * height) / width);
    thumb.append(preview, String(num));
    thumb.onclick = () => jump(num);
    records.push({ num, sheet, thumb, preview, width, height, doc });
    paper.append(sheet);
    rail.append(thumb);
  }
  layout(false);
  const target = records[current - 1].sheet;
  scroll.scrollTo(
    fit ? 0 : view.left || 0,
    view.offset == null
      ? current === 1
        ? 0
        : target.offsetTop - 12
      : target.offsetTop + view.offset * target.offsetHeight,
  );
  rail.scrollTop = view.rail || 0;
  updatePage(current);
  const mounted = records;
  thumbObserver = new IntersectionObserver(
    (entries) => {
      if (mounted !== records) return;
      for (const { target, isIntersecting } of entries) {
        if (!isIntersecting) continue;
        thumbObserver.unobserve(target);
        const rec = records[target.dataset.page - 1];
        if (!rec || rec.thumb !== target) continue;
        enqueue(async () => {
          const pdf = await rec.doc.getPage(rec.num);
          if (mounted !== records) return;
          const v = pdf.getViewport({ scale: 1 });
          if (rec.width !== v.width || rec.height !== v.height) {
            rec.width = v.width;
            rec.height = v.height;
            size(rec);
          }
          const viewport = pdf.getViewport({ scale: 168 / v.width });
          rec.preview.height = Math.ceil(viewport.height);
          rec.thumbJob = pdf.render({ canvas: rec.preview, viewport });
          await rec.thumbJob.promise;
        });
      }
    },
    { root: rail, rootMargin: '180px' },
  );
  for (const r of records) thumbObserver.observe(r.thumb);
}
function updatePage(n) {
  records[current - 1]?.thumb.classList.remove('current');
  current = n;
  $('#page').value = n;
  $('#prev').disabled = n <= 1;
  $('#next').disabled = n >= records.length;
  const thumb = records[n - 1]?.thumb;
  if (thumb) {
    thumb.classList.add('current');
    if (
      thumb.offsetTop < rail.scrollTop ||
      thumb.offsetTop + thumb.offsetHeight > rail.scrollTop + rail.clientHeight
    )
      rail.scrollTop = thumb.offsetTop - rail.clientHeight / 2 + thumb.offsetHeight / 2;
  }
  document.dispatchEvent(new CustomEvent('pagechange', { detail: n }));
}
function jump(n) {
  if (!doc) return;
  n = clamp(Math.round(Number(n)) || current, 1, records.length);
  scroll.scrollTop = records[n - 1].sheet.offsetTop - 12;
  updatePage(n);
}
function size(r) {
  r.sheet.style.width = Math.floor(r.width * zoom) + 'px';
  r.sheet.style.height = Math.floor(r.height * zoom) + 'px';
}
function cleanup(r) {
  r.job?.cancel();
  r.layer?.cancel();
  r.layer = null;
  r.job = null;
  r.sheet.replaceChildren();
  r.rendering = false;
  r.ready = false;
  r.charMap = null;
}
async function render(r, id) {
  if (id !== renderId || !r.visible || r.ready || r.rendering) return;
  r.rendering = true;
  const page = await r.doc.getPage(r.num);
  const content = await page.getTextContent();
  if (id !== renderId) return;
  const v = page.getViewport({ scale: 1 });
  r.width = v.width;
  r.height = v.height;
  size(r);
  const viewport = page.getViewport({ scale: zoom });
  const ratio = Math.min(
    2.1,
    Math.max(1.6, devicePixelRatio),
    Math.sqrt(13500000 / (viewport.width * viewport.height)),
  );
  const canvas = document.createElement('canvas'),
    layer = document.createElement('div');
  canvas.width = Math.floor(viewport.width * ratio);
  canvas.height = Math.floor(viewport.height * ratio);
  r.sheet.style.setProperty('--total-scale-factor', zoom * page.userUnit);
  r.sheet.style.setProperty('--scale-factor', zoom);
  // Match the language used by PDF.js to measure each text run. In a zh-CN
  // interface a different browser fallback font shifts Latin selections.
  layer.lang = content.lang || 'en';
  layer.className = 'textLayer';
  r.sheet.append(canvas, layer);
  r.job = page.render({ canvas, viewport, transform: [ratio, 0, 0, ratio, 0, 0] });
  r.layer = new TextLayer({ textContentSource: content, container: layer, viewport });
  await Promise.all([r.job.promise, r.layer.render()]);
  if (id !== renderId) return;
  if (!r.visible) {
    cleanup(r);
    return;
  }
  r.ready = true;
  r.rendering = false;
  if (matches.length) drawMatches();
  if (!layer.textContent.trim() && r.num === current)
    notify('此页可能是扫描件，可用工具栏的「框选」截取图片');
}
function layout(preserve = true) {
  if (!doc) return;
  const r = records[current - 1],
    progress = (scroll.scrollTop - r.sheet.offsetTop) / Math.max(1, r.sheet.offsetHeight);
  const center = (scroll.scrollLeft + scroll.clientWidth / 2) / Math.max(1, scroll.scrollWidth);
  if (fit) zoom = Math.max(0.12, (scroll.clientWidth - (innerWidth <= 610 ? 16 : 48)) / records[0].width);
  $('#zoom').textContent = Math.round(zoom * 75) + '%';
  $('#fit').classList.toggle('active', fit);
  observer?.disconnect();
  const id = ++renderId;
  for (const rec of records) {
    cleanup(rec);
    size(rec);
  }
  if (preserve) {
    scroll.scrollTop = r.sheet.offsetTop + progress * r.sheet.offsetHeight;
    scroll.scrollLeft = scroll.scrollWidth * center - scroll.clientWidth / 2;
  }
  observer = new IntersectionObserver(
    (entries) => {
      if (id !== renderId) return;
      for (const { target, isIntersecting } of entries) {
        const rec = records[target.dataset.page - 1];
        rec.visible = isIntersecting;
        if (isIntersecting) enqueue(() => render(rec, id));
        else if (
          rec.ready &&
          !activeRange?.intersectsNode(rec.sheet) &&
          !getSelection()?.containsNode(rec.sheet, true)
        )
          cleanup(rec);
      }
    },
    { root: scroll, rootMargin: '480px 0px' },
  );
  for (const rec of records) observer.observe(rec.sheet);
  menu.hidden = true;
  mark('quote');
  activeRange = null;
}
function rescale(mult) {
  fit = false;
  zoom = clamp(zoom * mult, 0.28, 4.5);
  layout();
}
async function source(allowEmpty = false) {
  if (!doc) throw Error('请先打开 PDF');
  const num = current;
  const text = await pageText(records[num - 1]);
  if (!allowEmpty && !text.trim()) throw Error('此页没有可提取的文字，请使用「框选」截图提问。');
  return { text, scope: label(num), page: num, selected: false };
}
async function pageText(r) {
  if (r.text !== undefined) return r.text;
  const content = await (await r.doc.getPage(r.num)).getTextContent();
  return (r.text = content.items
    .map((i) => (i.str || '') + (i.hasEOL ? '\n' : ''))
    .join('')
    .replace(/([a-z])-\n([a-z])/gi, '$1$2')
    .trim());
}
function clearQuote() {
  menu.hidden = true;
  mark('quote');
  activeRange = null;
  getSelection()?.removeAllRanges();
}
function selected() {
  const sel = getSelection();
  if (!sel?.rangeCount || sel.isCollapsed || cropped) return;
  const range = sel.getRangeAt(0);
  const recFor = (n) => (n.nodeType === 1 ? n : n.parentElement)?.closest('.sheet');
  const a = recFor(range.startContainer),
    b = recFor(range.endContainer);
  if (!a || !b) return;
  const text = compact(sel.toString());
  if (!text) return;
  const p = Number(a.dataset.page),
    q = Number(b.dataset.page);
  const bounds = range.getBoundingClientRect();
  const end = range.getClientRects();
  const pos = end[end.length - 1] || bounds;
  activeRange = range.cloneRange();
  mark('quote', [activeRange]);
  quote({ text, scope: label(p, q), page: p, selected: true });
  menu.hidden = false;
  // A multi-row toolbar may extend over the thumbnails on narrow screens.
  const limit = $('.book').getBoundingClientRect();
  menu.scrollTop = 0;
  menu.style.maxWidth = Math.max(0, limit.width - 12) + 'px';
  menu.style.left =
    clamp(
      pos.left + pos.width / 2 - menu.offsetWidth / 2,
      limit.left + 6,
      limit.right - menu.offsetWidth - 6,
    ) + 'px';
  menu.style.top =
    clamp(
      pos.bottom + menu.offsetHeight + 10 < limit.bottom
        ? pos.bottom + 9
        : bounds.top - menu.offsetHeight - 8,
      limit.top + 2,
      limit.bottom - menu.offsetHeight,
    ) + 'px';
}
function setCrop(active) {
  cropped = active;
  $('#ocr').classList.toggle('active', active);
  paper.classList.toggle('cropping', active);
  drag?.box.remove();
  drag = null;
  if (active) {
    menu.hidden = true;
    notify('在页面上拖动截取图片，按 Esc 取消');
  }
}
function point(e, sheet) {
  const b = sheet.getBoundingClientRect();
  return [clamp(e.clientX - b.left, 0, b.width), clamp(e.clientY - b.top, 0, b.height)];
}

async function capture(num, region, original = doc, maxSize = 2560) {
  const page = await original.getPage(num);
  const { width, height } = page.getViewport({ scale: 1 });
  const [x, y, w, h] = region;
  const scale = Math.min(4, maxSize / (w * width), maxSize / (h * height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * w * scale));
  canvas.height = Math.max(1, Math.round(height * h * scale));
  await page.render({
    canvas,
    viewport: page.getViewport({ scale }),
    transform: [1, 0, 0, 1, -x * width * scale, -y * height * scale],
  }).promise;
  const image = canvas.toDataURL('image/png');
  if (image.length > 11500000) throw Error('图片过大，请缩小选区');
  return image;
}
async function readRegion() {
  const { sheet, box } = drag;
  const rec = records[sheet.dataset.page - 1];
  const [x, y, w, h] = [box.offsetLeft, box.offsetTop, box.offsetWidth, box.offsetHeight];
  const region = [
    x / sheet.clientWidth,
    y / sheet.clientHeight,
    w / sheet.clientWidth,
    h / sheet.clientHeight,
  ];
  setCrop(false);
  if (w < 10 || h < 8) return notify('请拖动选择一块区域');
  const image = await capture(rec.num, region);
  if (rec.doc !== doc) return;
  clearQuote();
  quote({ text: '', image, region, scope: label(rec.num) + ' · 框选图片', page: rec.num, selected: true });
  showAI(true);
  $('#question').focus();
}
function clearSearch() {
  searchId++;
  matches = [];
  result = 0;
  drawMatches();
  finder.hidden = true;
}
async function search() {
  const n = ++searchId;
  const query = finder.querySelector('input').value.toLowerCase().replace(/\s/g, '');
  matches = [];
  result = 0;
  drawMatches();
  if (!query || !doc) return;
  for (const rec of records) {
    let text;
    try {
      text = await pageText(rec);
    } catch {
      if (n !== searchId) return;
      continue;
    }
    const s = text.toLowerCase().replace(/\s/g, '');
    if (n !== searchId) return;
    let at = -1;
    while ((at = s.indexOf(query, at + 1)) >= 0 && matches.length < 5000)
      matches.push({ page: rec.num, at, len: query.length });
    if (matches.length >= 5000) break;
    if (rec.num % 12 === 0) await pause(0);
  }
  if (n === searchId) showMatch(0);
}
function drawMatches() {
  const highlights = [],
    focus = [];
  finder.querySelector('span').textContent = (matches.length ? result + 1 : 0) + ' / ' + matches.length;
  const byPage = new Map();
  for (const m of matches) {
    const r = records[m.page - 1];
    if (!r?.ready) continue;
    if (!byPage.has(m.page)) {
      if (!r.charMap) {
        const map = [];
        for (const span of r.sheet.querySelectorAll('.textLayer span')) {
          const node = span.firstChild;
          if (node?.nodeType !== 3) continue;
          for (let i = 0; i < node.length; i++) {
            if (/\s/.test(node.data[i])) continue;
            if (
              node.data[i] === '-' &&
              i === node.length - 1 &&
              span.nextElementSibling?.tagName === 'BR' &&
              /[a-z]/i.test(node.data[i - 1] || '') &&
              /^[a-z]/i.test(span.nextElementSibling.nextElementSibling?.textContent || '')
            )
              continue;
            map.push([node, i]);
          }
        }
        r.charMap = map;
      }
      byPage.set(m.page, r.charMap);
    }
    const chars = byPage.get(m.page),
      a = chars[m.at],
      b = chars[m.at + m.len - 1];
    if (!a || !b) continue;
    const range = new Range();
    range.setStart(...a);
    range.setEnd(b[0], b[1] + 1);
    if (m === matches[result]) focus.push(range);
    else highlights.push(range);
  }
  mark('hit', highlights);
  mark('focusHit', focus);
  return focus[0];
}
async function showMatch(step) {
  if (!matches.length) return;
  result = (result + step + matches.length) % matches.length;
  const m = matches[result],
    rec = records[m.page - 1];
  if (!rec.ready) jump(m.page);
  for (let i = 0; i < 100 && !rec.ready; i++) await pause(30);
  if (matches[result] !== m) return;
  const range = drawMatches();
  if (range) {
    const rect = range.getBoundingClientRect(),
      frame = scroll.getBoundingClientRect();
    scroll.scrollBy(
      rect.left + rect.width / 2 - frame.left - frame.width / 2,
      rect.top - frame.top - frame.height / 3,
    );
  }
}
function init(callbacks) {
  ({ notify, quote, showAI } = callbacks);
  const file = $('#file');
  document.querySelectorAll('.open').forEach((b) => (b.onclick = () => file.click()));
  file.onchange = () => {
    callbacks.onFiles([...file.files]);
    file.value = '';
  };
  document.ondragover = (e) => {
    if (e.dataTransfer.types.includes('Files')) {
      e.preventDefault();
      $('#drop').hidden = false;
    }
  };
  document.ondragleave = (e) => {
    if (!e.relatedTarget) $('#drop').hidden = true;
  };
  document.ondrop = (e) => {
    e.preventDefault();
    $('#drop').hidden = true;
    if (!document.querySelector('dialog[open]')) callbacks.onFiles([...e.dataTransfer.files]);
  };
  $('#prev').onclick = () => jump(current - 1);
  $('#next').onclick = () => jump(current + 1);
  $('#page').onchange = (e) => jump(e.target.value);
  $('#page').onfocus = (e) => e.target.select();
  $('#page').onkeydown = (e) => {
    if (e.key === 'Enter') e.target.blur();
  };
  $('#plus').onclick = () => rescale(1.15);
  $('#minus').onclick = () => rescale(1 / 1.15);
  $('#fit').onclick = () => {
    fit = true;
    layout();
  };
  $('#zoom').onclick = () => {
    fit = !fit;
    if (!fit) zoom = 4 / 3;
    layout();
  };
  $('#toggleThumbs').onclick = () => {
    $('#toggleThumbs').classList.toggle('active', rail.hidden);
    rail.hidden = !rail.hidden;
  };
  if (innerWidth < 1050) $('#toggleThumbs').click();
  $('#full').onclick = () =>
    document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen();
  $('#ocr').onclick = () => setCrop(!cropped);
  let lastWidth, resizeTimer, raf, selectionTimer;
  new ResizeObserver(() => {
    if (!scroll.clientWidth || lastWidth === scroll.clientWidth) return;
    if (lastWidth && scroll.clientWidth < lastWidth * 0.65) fit = true;
    lastWidth = scroll.clientWidth;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (fit && doc) layout();
    }, 110);
  }).observe(scroll);
  scroll.onscroll = () => {
    menu.hidden = true;
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (!doc) return;
      const offset = scroll.scrollTop + scroll.clientHeight * 0.35;
      let low = 0,
        high = records.length - 1;
      while (low < high) {
        const mid = (low + high + 1) >> 1;
        if (records[mid].sheet.offsetTop <= offset) low = mid;
        else high = mid - 1;
      }
      if (current !== low + 1) updatePage(low + 1);
    });
  };
  paper.onpointerdown = (e) => {
    const sheet = e.target.closest('.sheet');
    if (!cropped || !sheet) return;
    const box = document.createElement('div');
    box.className = 'crop';
    sheet.append(box);
    drag = { sheet, box, start: point(e, sheet) };
    paper.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  paper.onpointermove = (e) => {
    if (!drag) return;
    const [x, y] = point(e, drag.sheet),
      [a, b] = drag.start;
    Object.assign(drag.box.style, {
      left: Math.min(x, a) + 'px',
      top: Math.min(y, b) + 'px',
      width: Math.abs(x - a) + 'px',
      height: Math.abs(y - b) + 'px',
    });
  };
  paper.onpointercancel = () => setCrop(false);
  document.addEventListener('pointerup', (e) => {
    if (drag) return readRegion().catch(() => notify('截图失败，请尝试缩小选区'));
    if (paper.contains(e.target)) setTimeout(selected, 15);
  });
  document.addEventListener('selectionchange', () => {
    clearTimeout(selectionTimer);
    if (!getSelection()?.isCollapsed && matchMedia('(pointer:coarse)').matches)
      selectionTimer = setTimeout(selected, 300);
  });
  document.addEventListener('pointerdown', (e) => {
    if (!menu.contains(e.target)) menu.hidden = true;
  });
  menu.onmousedown = (e) => e.preventDefault();
  $('#find').onclick = () => {
    if (!finder.hidden) return clearSearch();
    finder.hidden = false;
    finder.querySelector('input').select();
    search();
  };
  const [up, down, close] = finder.querySelectorAll('button');
  up.onclick = () => showMatch(-1);
  down.onclick = () => showMatch(1);
  close.onclick = clearSearch;
  let debounce;
  finder.querySelector('input').oninput = () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      if (!finder.hidden) search();
    }, 180);
  };
  finder.onkeydown = (e) => {
    if (e.key === 'Enter') showMatch(e.shiftKey ? -1 : 1);
  };
  document.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape') {
      menu.hidden = true;
      setCrop(false);
      clearSearch();
    }
    if (!(e.ctrlKey || e.metaKey)) return;
    if (e.key === 'o') {
      e.preventDefault();
      file.click();
    }
    if (doc && e.key === 'f') {
      e.preventDefault();
      $('#find').click();
    }
  });
}
export const viewer = {
  init,
  prepare,
  mount,
  unmount,
  position,
  pageText,
  source,
  clearQuote,
  capture,
  jump,
  get page() {
    return current;
  },
};
