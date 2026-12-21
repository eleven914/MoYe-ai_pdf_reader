import { Unzip, UnzipInflate } from 'fflate';
import { viewer } from './viewer.js';
import { $, notify, button, el } from './ui.js';

const limit = 30000;
const tooLong = '附件超过 3 万字符，请截取部分内容，或将 PDF 打开后使用全文分析。';

async function picture(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
    const canvas = document.createElement('canvas');
    let scale = Math.min(1, 3200 / Math.max(bitmap.width, bitmap.height));
    for (let i = 0; i < 5; i++) {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const png = canvas.toDataURL('image/png');
      if (png.startsWith('data:image/png;') && png.length <= 9500000) return png;
      scale *= 0.75;
    }
  } catch {
    throw Error('图片无法读取，请换用 PNG、JPEG 或 WebP。');
  } finally {
    bitmap?.close();
  }
  throw Error('图片过大，请缩小后重试。');
}

async function pdfText(data) {
  const { doc } = await viewer.prepare(data);
  try {
    let text = '',
      skipped = 0;
    for (let num = 1; num <= doc.numPages; num++) {
      const part = await viewer.pageText({ doc, num });
      if (part) text += '第 ' + num + ' 页\n' + part + '\n\n';
      else skipped++;
      if (text.length > limit) throw Error(tooLong);
    }
    if (!text) throw Error('这份 PDF 没有可提取的文字，请打开后框选截图。');
    if (skipped) notify('已跳过 ' + skipped + ' 页无文字的页面，仅附上可提取的文字。');
    return text;
  } finally {
    await doc.destroy();
  }
}

// Read only the body XML, without extracting media or following external links.
function wordText(data) {
  let xml = '',
    complete = false;
  const decoder = new TextDecoder();
  const zip = new Unzip((entry) => {
    if (entry.name !== 'word/document.xml') return;
    entry.ondata = (err, chunk, last) => {
      if (err) throw err;
      xml += decoder.decode(chunk, { stream: !last });
      if (xml.length > 8000000) throw Error('文档过大');
      complete = last;
    };
    entry.start();
  });
  zip.register(UnzipInflate);
  for (let i = 0; i < data.length && !complete; i += 4096)
    zip.push(data.subarray(i, i + 4096), i + 4096 >= data.length);
  if (!complete || /<!DOCTYPE/i.test(xml)) throw Error('无效文档');
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) throw Error('无效文档');
  return Array.from(doc.getElementsByTagNameNS('*', 'p'), (p) =>
    Array.from(p.getElementsByTagNameNS('*', 't'), (t) => t.textContent).join(''),
  ).join('\n');
}

async function read(file) {
  if (file.size > 32 * 1024 * 1024) throw Error('请使用 32 MB 以内的文件。');
  const ext = file.name.split('.').pop().toLowerCase();
  const result = { attachment: true, selected: true, scope: file.name || '粘贴的图片', text: '' };
  if (
    /^(png|jpg|jpeg|bmp|webp|gif|avif)$/.test(ext) ||
    /^image\/(png|jpeg|webp|bmp|gif|avif)$/.test(file.type)
  ) {
    result.image = await picture(file);
    return result;
  }
  if (ext === 'pdf' || file.type === 'application/pdf') {
    result.text = await pdfText(new Uint8Array(await file.arrayBuffer()));
  } else if (ext === 'docx') {
    try {
      result.text = wordText(new Uint8Array(await file.arrayBuffer()));
    } catch {
      throw Error('无法提取 Word 正文，请检查 DOCX 文件或另存为文本。');
    }
  } else if (
    file.type.startsWith('text/') ||
    /^(txt|md|markdown|log|csv|tsv|json|xml|yaml|yml|tex|bib|py|js|ts|java|cpp|c|sql|html|css|rs|go|sh|r)$/.test(
      ext,
    )
  ) {
    if (file.size > limit * 4) throw Error(tooLong);
    const bytes = await file.arrayBuffer();
    try {
      result.text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      result.text = new TextDecoder('gb18030').decode(bytes);
    }
    if (result.text.includes('\0')) throw Error('请将文件另存为 UTF-8 文本后再试。');
  } else throw Error('支持常见图片、PDF、DOCX 和纯文本文件。');
  result.text = result.text.trim();
  if (!result.text) throw Error('文件没有可读取的文字。');
  if (result.text.length > limit) throw Error(tooLong);
  return result;
}

export const filesOf = (source) => source?.files ?? (source?.attachment ? [source] : []);
export const hasImage = (source) => !!source?.image || !!source?.files?.some((file) => file.image);

export function bundle(files) {
  if (files.length < 2) return files[0] || null;
  return { files, text: '', scope: files.length + ' 个附件', attachment: true, selected: true };
}

export function packFiles(files) {
  if (files.reduce((n, f) => n + f.text.length, 0) > limit) throw Error('附件正文合计超过 3 万字符。');
  const images = [];
  const text = files
    .map((file, index) => {
      const header = '【附件 ' + (index + 1) + ' · ' + file.scope + '】';
      if (file.image) {
        images.push(file.image);
        return header + ' 见图片 ' + images.length;
      }
      if (!file.text.trim()) throw Error(file.scope + ' 内容为空，请补充文字或移除。');
      return header + '\n' + file.text;
    })
    .join('\n\n');
  return { text, image: images.length ? images : undefined };
}

export function drawFiles(source, index, select, remove) {
  const list = $('#fileList');
  list.replaceChildren();
  list.hidden = !source?.files;
  if (!source?.files) return;
  source.files.forEach((file, i) => {
    const row = el('div', i === index ? 'fileRow current' : 'fileRow');
    const open = button(file.scope, file.image ? null : 'FileText', 'fileOpen');
    if (file.image) {
      const thumb = el('img', '');
      thumb.alt = '';
      thumb.src = file.image;
      open.append(thumb);
    }
    open.append(el('span', '', i + 1 + '. ' + file.scope));
    open.setAttribute('aria-pressed', i === index);
    open.onclick = () => select(i);
    const cancel = button('移除 ' + file.scope, 'X', 'fileRemove');
    cancel.onclick = () => remove(i);
    row.append(open, cancel);
    list.append(row);
  });
  const row = list.children[index];
  if (
    row.offsetTop < list.scrollTop ||
    row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight
  )
    list.scrollTop = row.offsetTop;
}

export function initAttachments(current, apply) {
  const composer = $('#composer'),
    input = $('#attachmentInput'),
    question = $('#question');
  function attach(files) {
    const tab = current();
    if (!tab || !files.length) return;
    // Queue overlapping drops and pastes in input order, independently per tab.
    const readBatch = async () => {
      const original = tab.quote;
      const added = [],
        failures = [];
      for (const file of files) {
        if (tab.closing) return;
        if (filesOf(tab.quote).length + added.length >= 10) {
          failures.push('最多添加 10 个附件，已跳过其余文件。');
          break;
        }
        try {
          const item = await read(file);
          const items = [...filesOf(tab.quote), ...added, item];
          if (items.length > 10) throw Error('最多添加 10 个附件。');
          if (items.reduce((n, f) => n + (f.image?.length || 0), 0) > 38000000)
            throw Error('图片合计过大，请缩小后重试。');
          if (items.reduce((n, f) => n + f.text.length, 0) > limit)
            throw Error('附件正文合计超过 3 万字符。');
          added.push(item);
        } catch (e) {
          failures.push(file.name + '：' + e.message);
        }
      }
      if (tab.closing) return;
      if (tab.quote !== original && tab.quote && !tab.quote.attachment)
        return notify('引用已变更，请重新添加附件。');
      if (added.length) {
        const source = bundle([...filesOf(tab.quote), ...added]);
        if (tab === current()) {
          viewer.clearQuote();
          apply(source, filesOf(source).length - 1);
          question.focus();
        } else tab.quote = source;
      }
      if (failures.length)
        notify(
          failures.slice(0, 2).join(' / ') + (failures.length > 2 ? ' 等 ' + failures.length + ' 项' : ''),
          5000,
        );
    };
    $('#attach').classList.add('active');
    const job = (tab.readingFile || Promise.resolve())
      .then(readBatch)
      .catch((e) => notify(e.message || '无法读取附件。'))
      .finally(() => {
        if (tab.readingFile === job) tab.readingFile = null;
        $('#attach').classList.toggle('active', !!current()?.readingFile);
      });
    tab.readingFile = job;
  }
  $('#attach').onclick = () => input.click();
  input.onchange = () => {
    attach([...input.files]);
    input.value = '';
  };
  composer.addEventListener('paste', (e) => {
    if (!e.clipboardData?.files.length) return;
    e.preventDefault();
    attach([...e.clipboardData.files]);
  });
  composer.ondragover = (e) => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.stopPropagation();
    $('#drop').hidden = true;
    composer.classList.add('dropHere');
  };
  composer.ondragleave = (e) => {
    if (!composer.contains(e.relatedTarget)) composer.classList.remove('dropHere');
  };
  composer.ondrop = (e) => {
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    e.stopPropagation();
    composer.classList.remove('dropHere');
    $('#drop').hidden = true;
    attach([...e.dataTransfer.files]);
  };
}
