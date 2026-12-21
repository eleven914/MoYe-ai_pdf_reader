// Keep whole pages together when possible. Only split a page when it cannot
// fit on its own. Repeat its page label after each cut.
export function partition(pieces, limit, measure) {
  const out = [];
  let size = 0;
  function append(text) {
    const weight = measure(text),
      prev = out.at(-1);
    if (!prev || prev.imagePage || size + weight + 2 > limit) {
      out.push({ text });
      size = weight;
    } else {
      prev.text += '\n\n' + text;
      size += weight + 2;
    }
  }
  for (const part of pieces) {
    if (part.imagePage) {
      out.push({ imagePage: part.imagePage, text: '' });
      size = 0;
      continue;
    }
    const tag = part.tag || '';
    let text = part.text;
    if (!text) continue;
    if (measure(tag) > limit / 4) throw Error('页码标签过长。');
    while (text) {
      // Bound the amount tokenized at once, even for very long single pages.
      let hi = Math.min(text.length, limit * 10);
      if (hi === text.length && measure(tag + text) <= limit) {
        append(tag + text);
        break;
      }
      let lo = 0;
      while (lo + 1 < hi) {
        const mid = Math.floor((lo + hi) / 2);
        if (measure(tag + text.slice(0, mid)) <= limit - 8) lo = mid;
        else hi = mid;
      }
      const end = text.slice(0, lo);
      const boundary = Math.max(end.lastIndexOf('\n'), end.lastIndexOf('。'), end.lastIndexOf(' '));
      if (boundary > lo * 0.66) lo = boundary + 1;
      if (/[\uD800-\uDBFF]/.test(text[lo - 1])) lo--;
      if (!lo) throw Error('内容过长，无法按页拆分。');
      append(tag + text.slice(0, lo));
      text = text.slice(lo);
    }
  }
  return out;
}
