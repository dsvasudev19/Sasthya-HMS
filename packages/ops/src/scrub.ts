/**
 * Takes personal data and anything that opens a door out of text before it is written to a log. Used on error messages, which often repeat what was
 * sent, and on addresses, which can carry a search for a patient's name or a signed download link.
 */
const RULES: [RegExp, string][] = [
  [/\beyJ[\w-]+\.[\w-]+\.[\w-]*/g, "[token]"],
  [/\b(Bearer|Basic)\s+[\w.~+/=-]+/gi, "$1 [token]"],
  [/((?:password|passwd|pwd|secret|token|authkey|api[_-]?key|authorization|otp)["']?\s*[:=]\s*["']?)(?!\[token\]|\[hidden\])[^\s"'&,;}]+/gi, "$1[hidden]"],
  [/(\bcode["']?\s*[:=]\s*["'`]?)\d{6}(?!\d)/gi, "$1[hidden]"],
  [/(\w+:\/\/[^\s:/@]+:)[^\s@]+@/g, "$1[hidden]@"], // a connection address with its password
  [/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[email]"],
  [/ExponentPushToken\[[^\]]+\]/g, "[push token]"],
  [/(?<![\w-])\d{2}-\d{4}-\d{4}-\d{4}(?![\w-])/g, "[abha]"],
  [/(?<![\w.-])(?:\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?![\w-])/g, "[phone]"],
  [/(?<![\w.-])\d{12,16}(?![\w-])/g, "[number]"],
];
export function scrub(text: string): string {
  let s = text;
  for (const [re, to] of RULES) s = s.replace(re, to);
  return s.replace(/((?:https?:\/\/[^\s"'?]+|\/[\w\-./]+))\?[^\s"']+/g, "$1?[hidden]");
}

const PUBLIC_ID = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+)$/i;
/**
 * An address nobody has matched to a route: no query, and every part that is not a plain word is hidden. Known routes are logged by their pattern
 * instead (/dl/:token), so the value never gets this far.
 */
export function scrubPath(url: string): string {
  const path = url.split(/[?#]/)[0]!;
  return path.split("/").slice(0, 8).map((p) => (p === "" || /^[a-z][a-z-]{0,24}$/.test(p) ? p : PUBLIC_ID.test(p) ? ":id" : "[hidden]")).join("/");
}
