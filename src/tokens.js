// WECRAWL - a rough count of tokens, by script, with no tokenizer and no dependency. A language model reads
// about 3.7 characters of Latin text per token, but one character of Chinese, Japanese or Korean per token, and
// about 2.5 characters of Cyrillic, Greek, Arabic or Hebrew. These ratios are an estimate for budgeting, not a measure.

const CJK = /[\u2E80-\u303F\u3040-\u30FF\u3100-\u312F\u3130-\u318F\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uA960-\uA97F\uAC00-\uD7AF\uF900-\uFAFF\uFF66-\uFF9F]/g;
const DENSE = /[\u0370-\u03FF\u0400-\u052F\u0590-\u05FF\u0600-\u06FF\u0750-\u077F]/g;
const LATIN_PER_TOKEN = 3.7;
const DENSE_PER_TOKEN = 2.5;

/** How many characters of each kind a text holds: { cjk, dense, other }. */
function mix(text) {
  const s = String(text || '');
  const cjk = (s.match(CJK) || []).length;
  const dense = (s.match(DENSE) || []).length;
  return { cjk, dense, other: s.length - cjk - dense, length: s.length };
}

const tokensOf = (m) => m.cjk + m.dense / DENSE_PER_TOKEN + m.other / LATIN_PER_TOKEN;

/** Estimated tokens of a text. */
export function estimateTokens(text) {
  const m = mix(text);
  return m.length ? Math.ceil(tokensOf(m)) : 0;
}

/**
 * The inverse: about how many characters of a text like `sample` fit in n tokens. Without a sample, Latin text.
 * (The sample's script mix decides: a Chinese page gets one character per token.)
 */
export function charsForTokens(n, sample = '') {
  const m = mix(sample);
  const perChar = m.length ? tokensOf(m) / m.length : 1 / LATIN_PER_TOKEN;
  return Math.max(0, Math.floor(n / perChar));
}

/** Characters a Latin answer of n tokens takes: the default window that goes with max_tokens. */
export const latinChars = (n) => Math.ceil(n * LATIN_PER_TOKEN);
