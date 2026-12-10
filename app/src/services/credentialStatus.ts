/**
 * POST {server}/sp/v1/credential-status: the stored credentials' status on
 * the mobile ID chain, asked again before every proof, so an ID revoked or
 * suspended after the import (reported lost, for instance) stops the proof.
 *
 * Only the credential ids kept with the card are sent: no session, no
 * personal value. The server needs no session for this route.
 */
import {AppError} from '../errors';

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

export interface CredentialStatus {
  accepted: boolean;
  /** Each credential's status word, in the order of the ids sent. */
  statuses: string[];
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

/**
 * The credentials' status. Every failure to get a well-formed answer (no
 * network, the chain slow or unreachable behind the server, a refusal, a
 * malformed answer) is E2007: the proof does not go ahead unchecked.
 */
export async function checkCredentialStatus(deps: CredentialStatusDeps, vcIds: string[]): Promise<CredentialStatus> {
  if (!isVcIdList(vcIds)) throw new AppError('E2007', 'credential-status: the stored credential ids are not a valid list');
  let res: Response | null = null;
  for (let attempt = 0; res === null; attempt++) {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), CREDENTIAL_STATUS_TIMEOUT_MS);
    try {
      res = await deps.fetch(`${deps.serverOrigin}/sp/v1/credential-status`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({vcIds}),
        signal: timeout.signal,
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : 'unknown';
      if (attempt >= CREDENTIAL_STATUS_RETRY_DELAYS_MS.length) {
        throw new AppError('E2007', `credential-status: network error (${name}, ${attempt + 1} tries)`);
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
  const o = json && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
  if (res.status !== 200) throw new AppError('E2007', `credential-status: HTTP ${res.status} (${String(o?.reason)})`);
  if (!o || typeof o.accepted !== 'boolean' || !Array.isArray(o.vcs) || o.vcs.length !== vcIds.length) {
    throw new AppError('E2007', 'credential-status: malformed answer');
  }
  const vcs = o.vcs.map((v) => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null));
  if (vcs.some((v) => v === null || typeof v.status !== 'string' || typeof v.accepted !== 'boolean')) {
    throw new AppError('E2007', 'credential-status: malformed answer');
  }
  // `accepted` must agree with the items: a server answer that says yes while one credential says no is not a yes.
  const every = vcs.every((v) => v!.accepted === true);
  if (o.accepted !== every) throw new AppError('E2007', 'credential-status: the answer contradicts itself');
  return {accepted: every, statuses: vcs.map((v) => v!.status as string)};
}
