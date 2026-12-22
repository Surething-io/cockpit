/**
 * Scrub credentials out of text Cockpit itself produces before it leaves the
 * process: error messages shown in the chat or returned by an API route, and
 * lines written to server.log / cockpit.log.
 *
 * Why: provider gateways echo the request back in their errors — the key in a
 * `?key=` query, an `Authorization: Bearer …` header, a database URL with its
 * password — and formatProviderError deliberately surfaces the provider's own
 * error body. Without this, a stored API key can end up in a chat bubble, a
 * toast or a log file that gets pasted into an issue.
 *
 * Two layers, both applied by `redactSecrets`:
 *   1. Known values: every secret Cockpit holds (credential files, secret-named
 *      environment variables, values answered through `cockpit secret`) is
 *      registered here by its owner and replaced wherever it appears, whatever
 *      the surrounding shape.
 *   2. Shapes: Authorization headers, secret-named query params and JSON
 *      fields, URL userinfo, and well-known token prefixes — for keys Cockpit
 *      never saw (a key in the user's own shell env, a CLI's own login).
 *
 * The registry lives on globalThis, not in module scope: server.mjs and every
 * Next route bundle load their own copy of this module, and a value registered
 * by one (a credential saved through a route) must be scrubbed by all (the
 * console wrapper installed by server.mjs).
 *
 * Plain .mjs so server.mjs (no TS loader in production) shares it. No node:
 * imports: effect-core's logger, which browser bundles also load, imports it.
 * The console wrapper (node:util) is in redactConsole.mjs.
 */
export const MARK = '[redacted]';

/** Shorter values are not keys and would scrub ordinary words. */
export const MIN_SECRET_LENGTH = 8;

const REGISTRY_KEY = Symbol.for('cockpit.redactSecrets.registry');

/** @returns {{ bySource: Map<string, string[]>, sorted: string[] | null }} */
function registry() {
  const g = /** @type {any} */ (globalThis);
  if (!g[REGISTRY_KEY]) g[REGISTRY_KEY] = { bySource: new Map(), sorted: null };
  return g[REGISTRY_KEY];
}

/**
 * Replace the values registered under `source` (a credential file path, 'env',
 * a secret-request id, …). An empty list clears the source.
 * @param {string} source
 * @param {Iterable<unknown>} values
 */
export function setSecretValues(source, values) {
  const reg = registry();
  const kept = [];
  for (const v of values) {
    if (typeof v !== 'string') continue;
    const s = v.trim();
    if (s.length >= MIN_SECRET_LENGTH) kept.push(s);
  }
  if (kept.length) reg.bySource.set(source, kept);
  else reg.bySource.delete(source);
  reg.sorted = null;
}

/** Every registered value, longest first, so a key that contains another is replaced whole. */
function knownValues() {
  const reg = registry();
  if (!reg.sorted) {
    const all = new Set();
    for (const list of reg.bySource.values()) for (const v of list) all.add(v);
    reg.sorted = [...all].sort((a, b) => b.length - a.length);
  }
  return reg.sorted;
}

/** Field / variable names whose value is a secret. */
export const SECRET_NAME = /(?:api[_-]?key|apikey|secret|token|passw(?:or)?d|passwd|private[_-]?key|credential|auth)/i;

/**
 * The secret leaves of a parsed credential file: string values whose key looks
 * secret (`apiKey`, `privateKey`, `token`, …). A whole-file walk would also
 * register public halves (a VAPID public key) and URLs; harmless, but noisy.
 * @param {unknown} data
 * @returns {string[]}
 */
export function secretLeaves(data) {
  const out = [];
  const walk = (node, depth) => {
    if (!node || typeof node !== 'object' || depth > 6) return;
    for (const [k, v] of Object.entries(node)) {
      if (typeof v === 'string') { if (SECRET_NAME.test(k)) out.push(v); }
      else walk(v, depth + 1);
    }
  };
  walk(data, 0);
  return out;
}

/**
 * Values of secret-named environment variables (`ANTHROPIC_API_KEY`,
 * `GITHUB_TOKEN`, `COCKPIT_BRIDGE_TOKEN`, …).
 * @param {Record<string, string | undefined>} env
 * @returns {string[]}
 */
export function secretEnvValues(env) {
  const out = [];
  for (const [name, value] of Object.entries(env)) {
    if (!value) continue;
    if (/(?:_KEY|_TOKEN|_SECRET|PASSWORD|PASSWD|_PAT)$/i.test(name) || /^(?:API_KEY|TOKEN|SECRET)$/i.test(name)) out.push(value);
  }
  return out;
}

// Shapes. Every pattern is linear: no nested quantifiers over the same characters.
const TOKEN_CHARS = '[A-Za-z0-9._~+/=\\-]';
/** @type {Array<[RegExp, string]>} */
const PATTERNS = [
  // PEM private key blocks.
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, MARK],
  // Authorization: Bearer <t> / Basic <t> (also bare "Bearer <t>" in a message). The token
  // must look like one — a digit in it, or 20+ characters — so prose such as
  // "Basic authentication" or "Bearer token missing" is left alone.
  [new RegExp(`\\b(Bearer|Basic)\\s+(?:(?=[^\\s]*\\d)${TOKEN_CHARS}{6,}|${TOKEN_CHARS}{20,})`, 'gi'), `$1 ${MARK}`],
  // Header-style "x-api-key: <t>", "api-key=<t>", "authorization: <scheme-less t>".
  [/\b((?:x-)?(?:api[-_]?key|auth[-_]?token|access[-_]?token|authorization|x-goog-api-key)["']?\s*[:=]\s*["']?)(?!Bearer\b|Basic\b|\[redacted\])[^\s"',;&}]{6,}/gi, `$1${MARK}`],
  // Secret-named query params: ?key=…&api_key=…&access_token=…&password=…
  [/([?&](?:key|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|token|secret|client[_-]?secret|password|sig|signature)=)[^&#\s"']+/gi, `$1${MARK}`],
  // Secret-named JSON / config fields: "apiKey": "…", password='…'
  [/((?:["']?)(?:api[_-]?key|apikey|secret|client[_-]?secret|token|access[_-]?token|refresh[_-]?token|password|passwd|private[_-]?key)["']?\s*[:=]\s*["'])[^"'\s]{4,}(["'])/gi, `$1${MARK}$2`],
  // Well-known token prefixes.
  [/\bsk-(?:ant-|proj-|sp-)?[A-Za-z0-9_-]{16,}/g, MARK],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, MARK],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, MARK],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, MARK],
  [/\bAKIA[0-9A-Z]{16}\b/g, MARK],
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, MARK],
  // JWTs (three base64url segments, the first two JSON objects).
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, MARK],
];

/** user:password@ in a URL (a database or proxy URL in a connection error). */
function scrubUrlUserinfo(text) {
  // Linear: find each scheme, then the last "@" before the next whitespace.
  return text.replace(/\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s"'<>]+/gi, (url) => {
    const start = url.indexOf('://') + 3;
    const at = url.lastIndexOf('@');
    if (at < start) return url;
    const userinfo = url.slice(start, at);
    const colon = userinfo.indexOf(':');
    if (colon < 0) return url; // user@host only: no secret
    return `${url.slice(0, start)}${userinfo.slice(0, colon)}:${MARK}${url.slice(at)}`;
  });
}

/**
 * Scrub one string. Non-strings come back unchanged.
 * @template T
 * @param {T} text
 * @returns {T}
 */
export function redactSecrets(text) {
  if (typeof text !== 'string' || text.length < 6) return text;
  let out = text;
  for (const value of knownValues()) {
    if (out.includes(value)) out = out.split(value).join(MARK);
  }
  out = scrubUrlUserinfo(out);
  for (const [re, replacement] of PATTERNS) out = out.replace(re, replacement);
  return /** @type {T} */ (/** @type {unknown} */ (out));
}

/**
 * Scrub every string inside a JSON-like value (a run event, an error payload).
 * Returns the same object when nothing changed, so callers can compare by identity.
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function redactDeep(value) {
  const walk = (node, depth) => {
    if (typeof node === 'string') return redactSecrets(node);
    if (!node || typeof node !== 'object' || depth > 12) return node;
    if (Array.isArray(node)) {
      let changed = false;
      const next = node.map((item) => { const r = walk(item, depth + 1); if (r !== item) changed = true; return r; });
      return changed ? next : node;
    }
    if (Object.getPrototypeOf(node) !== Object.prototype && Object.getPrototypeOf(node) !== null) return node;
    let changed = false;
    const next = {};
    for (const [k, v] of Object.entries(node)) {
      const r = walk(v, depth + 1);
      if (r !== v) changed = true;
      next[k] = r;
    }
    return changed ? next : node;
  };
  return /** @type {T} */ (walk(value, 0));
}
