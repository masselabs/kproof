/**
 * The server calls behind a card's status statement
 * (domain/statusStatement.ts):
 *
 *   POST {server}/sp/v1/credential-status  {vcIds}  -> each credential's status
 *        and, when every one is accepted, a signed statement per id;
 *   GET  {server}/sp/v1/status-key                   -> the key it is signed with.
 *
 * Only the credential ids kept with the card are sent: no session, no
 * personal value. The app asks only when a card's statement is missing or
 * expired (services/statusRefresh.ts), never before every proof.
 */
import {AppError} from '../errors';
import {statusKeyId} from '../domain/statusStatement';

/** The server's limits on one call (kproof-server src/sp/index.ts MAX_VC_IDS, VC_ID_RE). */
export const MAX_VC_IDS = 8;
export const VC_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

export const CREDENTIAL_STATUS_TIMEOUT_MS = 35_000;
/** Pauses before the 2nd and 3rd try of a request that got no answer. */
export const CREDENTIAL_STATUS_RETRY_DELAYS_MS = [500, 1500] as const;

export interface CredentialStatusDeps {
  fetch: typeof fetch;
  serverOrigin: string;
  sleep(ms: number): Promise<void>;
}

/** What the server signed when every credential was accepted. */
export interface SignedStatus {
  keyId: string;
  notBefore: string;
  notAfter: string;
  /** r || s hex, one per id sent, in that order. */
  signatures: string[];
}

export type CredentialStatusAnswer =
  | {accepted: true; statuses: string[]; statement: SignedStatus}
  | {accepted: false; statuses: string[]};

export interface StatusKey {
  keyId: string;
  /** Uncompressed P-256 point, lower-case hex. */
  publicKey: string;
}

/** 1..MAX_VC_IDS distinct ids of the server's shape. */
export function isVcIdList(value: unknown): value is string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_VC_IDS) return false;
  const seen = new Set<string>();
  for (const id of value) {
    if (typeof id !== 'string' || !VC_ID_RE.test(id) || seen.has(id)) return false;
    seen.add(id);
  }
  return true;
}

function asObject(json: unknown): Record<string, unknown> | null {
  return json && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
}

/** One call with a timeout, retried on a network failure; any answer (even 5xx) ends the tries. */
async function call(deps: CredentialStatusDeps, what: string, path: string, init: RequestInit): Promise<{status: number; body: Record<string, unknown> | null}> {
  let res: Response | null = null;
  for (let attempt = 0; res === null; attempt++) {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), CREDENTIAL_STATUS_TIMEOUT_MS);
    try {
      res = await deps.fetch(`${deps.serverOrigin}${path}`, {...init, signal: timeout.signal});
    } catch (err) {
      const name = err instanceof Error ? err.name : 'unknown';
      if (attempt >= CREDENTIAL_STATUS_RETRY_DELAYS_MS.length) {
        throw new AppError('E2007', `${what}: network error (${name}, ${attempt + 1} tries)`);
      }
      await deps.sleep(CREDENTIAL_STATUS_RETRY_DELAYS_MS[attempt]);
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
  return {status: res.status, body: asObject(json)};
}

const DATE_RE = /^\d{8}$/;
const SIGNATURE_RE = /^[0-9a-f]{128}$/;

/**
 * The credentials' status, and the signed statement when all are accepted.
 * Every failure to get a well-formed answer (no network, the chain or the
 * signer unreachable behind the server, a refusal, a malformed or
 * self-contradicting answer) is E2007.
 */
export async function requestCredentialStatus(deps: CredentialStatusDeps, vcIds: string[]): Promise<CredentialStatusAnswer> {
  if (!isVcIdList(vcIds)) throw new AppError('E2007', 'credential-status: the stored credential ids are not a valid list');
  const {status, body: o} = await call(deps, 'credential-status', '/sp/v1/credential-status', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({vcIds}),
  });
  if (status !== 200) throw new AppError('E2007', `credential-status: HTTP ${status} (${String(o?.reason)})`);
  if (!o || typeof o.accepted !== 'boolean' || !Array.isArray(o.vcs) || o.vcs.length !== vcIds.length) {
    throw new AppError('E2007', 'credential-status: malformed answer');
  }
  const vcs = o.vcs.map(asObject);
  if (vcs.some((v) => v === null || typeof v.status !== 'string' || typeof v.accepted !== 'boolean')) {
    throw new AppError('E2007', 'credential-status: malformed answer');
  }
  // `accepted` must agree with the items: a server answer that says yes while one credential says no is not a yes.
  const every = vcs.every((v) => v!.accepted === true);
  if (o.accepted !== every) throw new AppError('E2007', 'credential-status: the answer contradicts itself');
  const statuses = vcs.map((v) => v!.status as string);
  if (!every) return {accepted: false, statuses};
  const st = asObject(o.statement);
  if (
    !st ||
    typeof st.keyId !== 'string' ||
    typeof st.notBefore !== 'string' ||
    !DATE_RE.test(st.notBefore) ||
    typeof st.notAfter !== 'string' ||
    !DATE_RE.test(st.notAfter) ||
    !Array.isArray(st.signatures) ||
    st.signatures.length !== vcIds.length ||
    st.signatures.some((s) => typeof s !== 'string' || !SIGNATURE_RE.test(s))
  ) {
    throw new AppError('E2007', 'credential-status: accepted without a well-formed statement');
  }
  return {accepted: true, statuses, statement: {keyId: st.keyId, notBefore: st.notBefore, notAfter: st.notAfter, signatures: [...(st.signatures as string[])]}};
}

/** The key statements are signed with; its id must be its own thumbprint. Failures are E2007. */
export async function fetchStatusKey(deps: CredentialStatusDeps): Promise<StatusKey> {
  const {status, body: o} = await call(deps, 'status-key', '/sp/v1/status-key', {method: 'GET'});
  if (status !== 200) throw new AppError('E2007', `status-key: HTTP ${status} (${String(o?.reason)})`);
  if (!o || typeof o.keyId !== 'string' || typeof o.publicKey !== 'string' || !/^04[0-9a-f]{128}$/.test(o.publicKey) || o.alg !== 'ES256') {
    throw new AppError('E2007', 'status-key: malformed answer');
  }
  if (statusKeyId(o.publicKey) !== o.keyId) throw new AppError('E2007', 'status-key: the key id does not name the key');
  return {keyId: o.keyId, publicKey: o.publicKey};
}
