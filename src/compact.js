// WECRAWL - how links are written in the text sent to a model (never in the data): inline as they are, as numbered
// references that say each address once, or not at all. Code is left alone: a fenced block, or a span between backticks.

export const LINK_STYLES = ['inline', 'refs', 'none'];
export const MAX_REFS = 300;

// ![alt](url "title") or [text](url "title"); the text of a link may hold one level of brackets (an image, a note).
const LINK = /(!?)\[((?:[^\[\]\\]|\\.|\[[^\[\]]*\])*)\]\(\s*(<[^>]*>|(?:[^()\s]|\([^()\s]*\))*)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
const CODE_SPAN = /(`+)(?:(?!\1)[\s\S])*?\1(?!`)/g;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * Rewrite the links of Markdown text.
 * @param {string} md
 * @param {'inline'|'refs'|'none'} style
 * @returns {string}
 */
export function linkStyle(md, style = 'inline') {
  if (typeof md !== 'string' || !md || (style !== 'refs' && style !== 'none')) return md;
  const numbers = new Map(); // address -> number
  let unlisted = 0; // links past the cap: kept as text
  const refOf = (url) => {
    if (numbers.has(url)) return numbers.get(url);
    if (numbers.size >= MAX_REFS) return 0;
    numbers.set(url, numbers.size + 1);
    return numbers.size;
  };
  const rewrite = (piece) => piece.replace(LINK, (whole, bang, label, rawUrl) => {
    const inner = label.includes('[') ? rewrite(label) : label;
    const url = rawUrl.replace(/^<|>$/g, '');
    if (style === 'none') return bang ? (label.trim() ? `[Image: ${label.trim()}]` : '') : inner;
    const k = url && (bang || label.trim()) ? refOf(url) : 0; // no number spent on a link with no label
    if (!k) { if (url && (bang || label.trim())) unlisted++; return bang ? (label.trim() ? `[Image: ${label.trim()}]` : '') : inner; }
    return `${bang}[${inner}][${k}]`;
  });
  const lines = md.split('\n');
  let fence = null; // the opening mark of the fenced block we are in
  const out = lines.map((line) => {
    const f = FENCE.exec(line);
    if (fence) { if (f && f[1][0] === fence[0] && f[1].length >= fence.length && !line.slice(f[0].length).trim()) fence = null; return line; }
    if (f) { fence = f[1]; return line; }
    if (!line.includes('](')) return line;
    let last = 0;
    let text = '';
    for (const m of line.matchAll(CODE_SPAN)) { text += rewrite(line.slice(last, m.index)) + m[0]; last = m.index + m[0].length; }
    return text + rewrite(line.slice(last));
  });
  let result = out.join('\n');
  if (style === 'refs' && numbers.size) {
    result += `\n\n${[...numbers].map(([url, k]) => `[${k}]: ${url}`).join('\n')}`;
    if (unlisted) result += `\n\n(${unlisted} more ${unlisted === 1 ? 'link' : 'links'} past the first ${MAX_REFS} kept as text only; ask with links: "inline" to see their addresses.)`;
  } else if (style === 'refs' && unlisted) result += `\n\n(${unlisted} links kept as text only.)`;
  return result;
}
