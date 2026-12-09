/**
 * Where the KProof app hands the person back once it has answered a request.
 *
 * `returnScheme` is a bare custom scheme (`mydapp://`): RFC 3986 scheme plus
 * exactly "://", nothing after it. The server refuses anything else
 * (kproof-server src/relay/returnScheme.ts, the authority) and the app checks
 * it again (app/src/domain/request.ts); this copy fails fast for the caller.
 * A path or query is refused so a hostile requester can at most open an app's
 * front door, never drive it to an action.
 */

export const MAX_RETURN_SCHEME_LENGTH = 128;

const BARE_SCHEME_RE = /^[a-z][a-z0-9+.-]*:\/\/$/;

const DENIED_SCHEMES = new Set([
  'about', 'blob', 'content', 'data', 'facetime', 'facetime-audio', 'file', 'ftp', 'http', 'https',
  'intent', 'javascript', 'jar', 'mailto', 'sms', 'tel', 'vbscript',
]);

/** The scheme lowercased, or an error naming what is wrong with it. */
export function checkReturnScheme(value: unknown): {ok: true; normalized: string} | {ok: false; error: string} {
  if (typeof value !== 'string') return { ok: false, error: 'returnScheme must be a string' };
  if (value.length === 0) return { ok: false, error: 'returnScheme must not be empty' };
  if (value.length > MAX_RETURN_SCHEME_LENGTH) return { ok: false, error: `returnScheme must be at most ${MAX_RETURN_SCHEME_LENGTH} characters` };
  if (/\s/.test(value)) return { ok: false, error: 'returnScheme must not contain whitespace' };
  const normalized = value.toLowerCase();
  if (!BARE_SCHEME_RE.test(normalized)) {
    return { ok: false, error: 'returnScheme must be a bare custom scheme such as "mydapp://"; hosts, paths, queries and https URLs are not return targets' };
  }
  const name = normalized.slice(0, normalized.indexOf(':'));
  if (DENIED_SCHEMES.has(name)) return { ok: false, error: `returnScheme "${name}" is not allowed` };
  return { ok: true, normalized };
}

/**
 * The return target for a page that named none, from the browser it runs in.
 *
 * Only two browsers are detected, each from a positive token on an iOS device:
 *   Chrome for iOS  (`CriOS/`) -> `googlechrome://`
 *   Firefox for iOS (`FxiOS/`) -> `firefox://`
 * Bare, each brings that browser forward on the tab the person was reading,
 * without opening anything (both checked in the browsers' own source for
 * ZKProofport, whose SDK sends the same values).
 *
 * Everything else sends nothing, on purpose:
 *   - Safari has no scheme that only comes forward (`https://...` opens a new
 *     tab); the app tells the person to use the "◀" link at the top left.
 *   - Brave and Arc for iOS look exactly like Safari; guessing would throw
 *     their users into a browser they were not using.
 *   - In-app web views (messengers) are not tabs; any scheme loses the page.
 *   - Android needs nothing: the app moves itself to the back and the browser
 *     resumes as it was.
 *
 * @param userAgent - for tests; defaults to `navigator.userAgent`, and nothing
 *   is sent where there is no navigator (Node, React Native).
 */
export function detectReturnScheme(userAgent?: string): string | undefined {
  const ua = userAgent ?? (typeof navigator === 'undefined' ? undefined : navigator.userAgent);
  if (typeof ua !== 'string' || ua.length === 0) return undefined;
  if (!/(iPhone|iPad|iPod)/.test(ua)) return undefined;
  if (/CriOS\//.test(ua)) return 'googlechrome://';
  if (/FxiOS\//.test(ua)) return 'firefox://';
  return undefined;
}
