/**
 * GET {server}/sp/v1/issuer-tree: the accepted issuer keys and the root the
 * circuits check them under (domain/issuerTree.ts). Nothing is sent but the
 * request itself; the phone computes its key's index and path from the
 * answer, so the server does not learn which key a proof uses.
 *
 * Fetched before every proof (it is a few kilobytes), so a new root is used
 * as soon as the server publishes it. Every failure -- no network, an HTTP
 * error, a malformed answer, leaves that do not hash to the root -- is E2009:
 * nothing has been sent to the relay yet, and the person can try again.
 */
import {AppError} from '../errors';
import {IssuerTreeError, parseIssuerTree, type IssuerTree} from '../domain/issuerTree';

export interface IssuerTreeDeps {
  fetch: typeof fetch;
  serverOrigin: string;
  sleep(ms: number): Promise<void>;
}

export const ISSUER_TREE_TIMEOUT_MS = 20_000;
/** Pauses before the 2nd and 3rd try of a request that got no answer. */
export const ISSUER_TREE_RETRY_DELAYS_MS = [500, 1500] as const;

export async function fetchIssuerTree(deps: IssuerTreeDeps): Promise<IssuerTree> {
  let res: Response | null = null;
  for (let attempt = 0; res === null; attempt++) {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), ISSUER_TREE_TIMEOUT_MS);
    try {
      res = await deps.fetch(`${deps.serverOrigin}/sp/v1/issuer-tree`, {method: 'GET', signal: timeout.signal});
    } catch (err) {
      const name = err instanceof Error ? err.name : 'unknown';
      if (attempt >= ISSUER_TREE_RETRY_DELAYS_MS.length) throw new AppError('E2009', `issuer-tree: network error (${name}, ${attempt + 1} tries)`);
      await deps.sleep(ISSUER_TREE_RETRY_DELAYS_MS[attempt]);
    } finally {
      clearTimeout(timer);
    }
  }
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  if (res.status !== 200) {
    const reason = json && typeof json === 'object' ? (json as Record<string, unknown>).reason : undefined;
    throw new AppError('E2009', `issuer-tree: HTTP ${res.status} (${String(reason)})`);
  }
  try {
    return parseIssuerTree(json);
  } catch (err) {
    if (err instanceof IssuerTreeError) throw new AppError('E2009', `${err.message} (${err.kind})`);
    throw err;
  }
}
