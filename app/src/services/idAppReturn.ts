/**
 * iOS: the mobile ID app returns by opening `kproof://verify?success=…&data=…`.
 * deepLinks.ts hands such a link here; the import that is waiting gets it.
 * One import waits at a time; a return nobody waits for is dropped (and says so).
 */
export interface IdAppReturn {
  success: boolean;
  data: string | null;
}

interface Waiter {
  resolve(r: IdAppReturn): void;
  reject(e: Error): void;
}
let waiter: Waiter | null = null;

export const RETURN_HOST = 'verify';

/** True for a link this module handles. */
export function isIdAppReturn(url: string): boolean {
  return /^kproof:\/\/verify(\?|$)/i.test(url);
}

/** Parses the return link: `success` must be "true" or "false"; `data` is optional. */
/** Query parameters by hand: React Native's URLSearchParams has no `get`. A repeated name is refused. */
function queryParams(url: string): Map<string, string> {
  const q = url.indexOf('?');
  const out = new Map<string, string>();
  if (q === -1) return out;
  for (const part of url.slice(q + 1).split('&')) {
    if (part === '') continue;
    const eq = part.indexOf('=');
    const name = decodeURIComponent((eq === -1 ? part : part.slice(0, eq)).replace(/\+/g, ' '));
    const value = eq === -1 ? '' : decodeURIComponent(part.slice(eq + 1).replace(/\+/g, '%2B'));
    if (out.has(name)) throw new Error(`the return link repeats '${name}'`);
    out.set(name, value);
  }
  return out;
}

export function parseIdAppReturn(url: string): IdAppReturn {
  let params: Map<string, string>;
  try {
    params = queryParams(url);
  } catch (err) {
    throw new Error(err instanceof URIError ? 'the return link is not well-formed' : (err as Error).message);
  }
  // The iOS sample sends `success`; its other return path sends `result` and `success` both.
  const success = params.has('success') ? params.get('success') : params.get('result');
  if (success !== 'true' && success !== 'false') throw new Error(`the return link has success='${String(success)}'`);
  const data = params.get('data');
  return {success: success === 'true', data: data === undefined || data === '' ? null : data};
}

/** Delivers a return link to the waiting import. False when nothing waits. */
export function deliverIdAppReturn(url: string): boolean {
  const w = waiter;
  if (w === null) return false;
  waiter = null;
  try {
    w.resolve(parseIdAppReturn(url));
  } catch (err) {
    w.reject(err instanceof Error ? err : new Error(String(err)));
  }
  return true;
}

/**
 * Waits for the next return link. A newer wait replaces an older one (an
 * import that timed out or was left), which is rejected.
 */
export function waitForIdAppReturn(signal: AbortSignal): Promise<IdAppReturn> {
  if (waiter !== null) {
    const old = waiter;
    waiter = null;
    old.reject(new Error('superseded by a newer import'));
  }
  return new Promise<IdAppReturn>((resolve, reject) => {
    const onAbort = () => {
      if (waiter === mine) waiter = null;
      reject(new Error('aborted'));
    };
    const mine: Waiter = {
      resolve: (r) => {
        signal.removeEventListener('abort', onAbort);
        resolve(r);
      },
      reject: (e) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    };
    waiter = mine;
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort);
  });
}
