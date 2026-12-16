// A TextDecoder that reads "windows-1252" (and the labels the web gives it, such as "iso-8859-1") the way browsers do.
// Node.js 18 and 20 decode those labels as plain Latin-1: bytes 0x80 to 0x9F come out as control characters instead of
// the euro sign, curly quotes, dashes and so on. Later versions are right, so they are used as they are.
const C1 = '\u20AC\u0081\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u008D\u017D\u008F' +
  '\u0090\u2018\u2019\u201C\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\u009D\u017E\u0178';

const NATIVE_IS_RIGHT = new TextDecoder('windows-1252').decode(Uint8Array.of(0x80)) === '\u20AC';

/** Same as `new TextDecoder(label, options)`; throws for an unknown label too. */
export function textDecoder(label, options) {
  const decoder = new TextDecoder(label, options);
  if (NATIVE_IS_RIGHT || decoder.encoding !== 'windows-1252') return decoder;
  return {
    encoding: decoder.encoding,
    decode: (bytes) => decoder.decode(bytes).replace(/[\u0080-\u009F]/g, (c) => C1[c.charCodeAt(0) - 0x80]),
  };
}
