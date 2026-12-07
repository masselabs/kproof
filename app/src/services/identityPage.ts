/**
 * What the verification page's WebView does with a navigation and with a
 * message the page posts. Pure functions; the screen
 * (screens/IdentityVerificationScreen.tsx) calls them.
 *
 * Navigations:
 *   http(s), about:           load in the WebView
 *   kproof:                   ignored: it is this app's own return link, and
 *                             the app is already in front
 *   javascript:, data:, blob:, file:, content:   refused, never opened
 *   intent: (Android)         `intent://REST#Intent;scheme=S;package=P;end`
 *                             -> open `S://REST`; P is the store fallback
 *   any other scheme          opened outside (a bank or certificate app); the
 *                             WebView stays where it is
 *
 * Messages: `{"type":"identity:done"}`, `identity:closed`, `identity:error`
 * with `code`. Other scripts on the page may post their own messages too;
 * those are ignored.
 */
import type {ErrorCode} from '../errors';

export type NavigationDecision =
  | {kind: 'load'}
  | {kind: 'ignore'; reason: string}
  | {kind: 'external'; url: string; storePackage: string | null};

const SCHEME_RE = /^([A-Za-z][A-Za-z0-9+.-]*):/;
const LOAD_SCHEMES = new Set(['http', 'https', 'about']);
const REFUSED_SCHEMES = new Set(['javascript', 'data', 'blob', 'file', 'content', 'vbscript']);
const PACKAGE_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/;

/** Android intent URL -> the app link it stands for. Throws on a malformed one. */
export function parseIntentUrl(url: string): {url: string; storePackage: string | null} {
  const hash = url.indexOf('#Intent;');
  if (hash === -1 || !url.endsWith(';end')) throw new Error('intent link without #Intent;...;end');
  const head = url.slice(0, hash).replace(/^intent:(\/\/)?/i, '');
  const params = new Map<string, string>();
  for (const part of url.slice(hash + '#Intent;'.length, url.length - ';end'.length).split(';')) {
    if (part === '') continue;
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    params.set(part.slice(0, eq), part.slice(eq + 1));
  }
  const scheme = params.get('scheme');
  const pkg = params.get('package');
  const storePackage = pkg !== undefined && PACKAGE_RE.test(pkg) ? pkg : null;
  if (pkg !== undefined && storePackage === null) throw new Error('intent link with a malformed package');
  if (scheme === undefined) {
    if (storePackage === null) throw new Error('intent link with neither scheme nor package');
    return {url: `market://details?id=${storePackage}`, storePackage: null};
  }
  if (!/^[A-Za-z][A-Za-z0-9+.-]*$/.test(scheme)) throw new Error('intent link with a malformed scheme');
  const lower = scheme.toLowerCase();
  if (LOAD_SCHEMES.has(lower) || REFUSED_SCHEMES.has(lower) || lower === 'intent') throw new Error(`intent link to scheme '${lower}'`);
  return {url: `${scheme}://${head}`, storePackage};
}

export function navigationDecision(url: string): NavigationDecision {
  const m = SCHEME_RE.exec(url);
  if (m === null) return {kind: 'ignore', reason: 'not a URL'};
  const scheme = m[1].toLowerCase();
  if (LOAD_SCHEMES.has(scheme)) return {kind: 'load'};
  if (REFUSED_SCHEMES.has(scheme)) return {kind: 'ignore', reason: `scheme ${scheme} is never opened`};
  if (scheme === 'kproof') return {kind: 'ignore', reason: 'this app\'s own link'};
  if (scheme === 'intent') {
    try {
      return {kind: 'external', ...parseIntentUrl(url)};
    } catch (err) {
      return {kind: 'ignore', reason: err instanceof Error ? err.message : String(err)};
    }
  }
  return {kind: 'external', url, storePackage: null};
}

export type PageMessage =
  | {kind: 'done'}
  | {kind: 'closed'}
  | {kind: 'error'; code: ErrorCode; pageCode: string}
  | {kind: 'other'};

/** The page's message types. Any other type is not ours. */
const PAGE_MESSAGE_TYPES = {
  'identity:done': 'done',
  'identity:closed': 'closed',
  'identity:error': 'error',
} as const;

/** Page error codes that mean something specific to the person; every other code is E7004. */
const PAGE_ERROR_CODES: Readonly<Record<string, ErrorCode>> = {
  identity_mismatch: 'E7005',
};

export const MAX_PAGE_MESSAGE = 4096;
const PAGE_CODE_RE = /^[a-z0-9_]{1,64}$/;

export function parsePageMessage(data: unknown): PageMessage {
  if (typeof data !== 'string' || data.length > MAX_PAGE_MESSAGE) return {kind: 'other'};
  let json: unknown;
  try {
    json = JSON.parse(data);
  } catch {
    return {kind: 'other'};
  }
  if (typeof json !== 'object' || json === null || Array.isArray(json) || !Object.prototype.hasOwnProperty.call(json, 'type')) return {kind: 'other'};
  const type = (json as {type: unknown}).type;
  if (typeof type !== 'string' || !Object.prototype.hasOwnProperty.call(PAGE_MESSAGE_TYPES, type)) return {kind: 'other'};
  const kind = PAGE_MESSAGE_TYPES[type as keyof typeof PAGE_MESSAGE_TYPES];
  if (kind !== 'error') return {kind};
  const raw = Object.prototype.hasOwnProperty.call(json, 'code') ? (json as {code: unknown}).code : undefined;
  const pageCode = typeof raw === 'string' && PAGE_CODE_RE.test(raw) ? raw : 'unknown';
  const code = Object.prototype.hasOwnProperty.call(PAGE_ERROR_CODES, pageCode) ? PAGE_ERROR_CODES[pageCode] : 'E7004';
  return {kind: 'error', code, pageCode};
}

/** The app's own return link from a bank or certificate app: brings the app forward, nothing else. */
export function isIdentityReturn(url: string): boolean {
  return /^kproof:\/\/identity(?:[/?#]|$)/i.test(url);
}
