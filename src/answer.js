import { marked } from 'marked';
import DOMPurify from 'dompurify';
import katex from 'katex';

// Tokenize before Markdown consumes backslashes, underscores, row breaks or table pipes.
const patterns = [
  /^(?<fence> {0,3}(?<ticks>`{3,}|~{3,})(?<language>[^\n]*)\n(?<body>[\s\S]*?)(?:^ {0,3}\k<ticks>[ \t]*$|(?![\s\S])))/,
  /(?<code>(?<tick>`+)[^`\n]*?\k<tick>)/,
  /(?<escape>\\[$\\])/,
  /\\\((?<inline>[\s\S]*?)\\\)/,
  /\\\[(?<block>[\s\S]*?)\\\]/,
  /\$\$(?<display>(?:\\[\s\S]|[^\\$]|\$(?!\$))*?)\$\$/,
  /\$(?![\s$])(?<dollar>(?:\\[^\n]|[^\\$\n])+?)(?<!\s)\$(?!\d)/,
  /(?<env>\\begin\{(?<name>equation\*?|align\*?|gather\*?|alignat\*?)\}[\s\S]*?\\end\{\k<name>\})/,
  // Some answers use plain parentheses. Only consider mathematical notation, not arbitrary prose.
  /\((?<bare>(?:[^()\n\\$`]|\\(?![()[\]])[^\n]|\([^()\n$`]*\))+)\)/,
];
const tokens = new RegExp(patterns.map((re) => re.source).join('|'), 'gm');
const texSignal = /\\[a-zA-Z]+|[a-zA-Z][_^][a-zA-Z0-9{]/;
const tags = [
  'p',
  'b',
  'i',
  'strong',
  'em',
  'ul',
  'ol',
  'li',
  'h1',
  'h2',
  'h3',
  'h4',
  'blockquote',
  'table',
  'thead',
  'tr',
  'tbody',
  'td',
  'th',
  'br',
  'hr',
  'code',
  'pre',
  'del',
  'sub',
  'sup',
];

function typeset({ raw, formula, displayMode }) {
  const holder = document.createElement('span');
  try {
    katex.render(formula, holder, {
      displayMode,
      trust: false,
      strict: 'ignore',
      throwOnError: true,
      maxExpand: 250,
      maxSize: 20,
    });
    holder.className = displayMode ? 'math-block' : 'math-inline';
  } catch {
    // A malformed or incomplete formula must not hide the surrounding answer.
    holder.textContent = raw;
  }
  return holder;
}

export function markdown(node, text) {
  const formulas = [];
  const implicit = texSignal.test(text);
  const prefix = '\uE000' + crypto.randomUUID() + ':';
  const source = text.replace(tokens, (raw, ...rest) => {
    const part = rest.at(-1);
    if (part.code || part.escape) return raw;
    if (part.fence && !/^(math|latex|tex)$/i.test(part.language.trim())) return raw;
    if (
      part.bare &&
      (!implicit ||
        /[\u3400-\u9fff]/.test(part.bare) ||
        !(texSignal.test(part.bare) || /^[a-zA-Z](?:\s*=\s*\d+)?$/.test(part.bare)))
    )
      return raw;
    const formula =
      part.inline ?? part.block ?? part.display ?? part.dollar ?? part.env ?? part.body ?? part.bare;
    if (!formula?.trim()) return raw;
    const displayMode = !!(part.block || part.display || part.env || part.fence);
    const id = formulas.push({ raw, formula: formula.trim(), displayMode }) - 1;
    return prefix + id + '\uE001';
  });
  const fragment = DOMPurify.sanitize(marked.parse(source, { breaks: true }), {
    ALLOWED_TAGS: tags,
    ALLOWED_ATTR: [],
    RETURN_DOM_FRAGMENT: true,
  });
  if (formulas.length) {
    const slots = new RegExp(prefix + '(\\d+)\\uE001', 'g');
    const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) {
      if (walker.currentNode.data.includes(prefix)) nodes.push(walker.currentNode);
    }
    for (const leaf of nodes) {
      const literal = leaf.parentElement?.closest('code,pre');
      const chunks = leaf.data.split(slots);
      leaf.replaceWith(
        ...chunks.map((s, i) => {
          if (i % 2 === 0) return s;
          const item = formulas[Number(s)];
          return literal ? item.raw : typeset(item);
        }),
      );
    }
  }
  node.replaceChildren(fragment);
}
