/**
 * GET {server}/sp/v1/issuer-keys?did=<issuer DID>: the issuer's public signing
 * keys from its DID document on the mobile ID chain. Only the issuer's DID is
 * sent -- an issuer (a government body) is the same for everyone who holds
 * that kind of ID, so this says nothing about the person.
 */
import {p256} from '@noble/curves/nist';
import type {IssuerKey} from '../domain/issuerSignature';

export type IssuerKeysFailure = 'network' | 'unknown_did' | 'malformed' | 'http';

export class IssuerKeysError extends Error {
  constructor(
    readonly kind: IssuerKeysFailure,
    message: string,
  ) {
    super(message);
    this.name = 'IssuerKeysError';
  }
}

export interface IssuerKeysDeps {
  fetch: typeof fetch;
  serverOrigin: string;
  sleep(ms: number): Promise<void>;
}

export const ISSUER_KEYS_TIMEOUT_MS = 20_000;
/** Pauses before the 2nd and 3rd try of a request that got no answer. */
export const ISSUER_KEYS_RETRY_DELAYS_MS = [500, 1500] as const;
const MAX_KEYS = 32;
const DID_RE = /^(?=.{8,200}$)did:[a-z0-9]+(?::[A-Za-z0-9._-]+)+$/;
const POINT_RE = /^04[0-9a-f]{128}$/;

function parseKeys(json: unknown, did: string): IssuerKey[] {
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new IssuerKeysError('malformed', 'issuer-keys: the answer is not an object');
  const o = json as Record<string, unknown>;
  if (o.did !== did) throw new IssuerKeysError('malformed', 'issuer-keys: the answer is for another DID');
  if (!Array.isArray(o.keys) || o.keys.length > MAX_KEYS) throw new IssuerKeysError('malformed', 'issuer-keys: the answer has no key list');
  return o.keys.map((k, i) => {
    if (!k || typeof k !== 'object' || Array.isArray(k)) throw new IssuerKeysError('malformed', `issuer-keys: key ${i} is not an object`);
    const x = k as Record<string, unknown>;
    if (typeof x.id !== 'string' || x.id === '') throw new IssuerKeysError('malformed', `issuer-keys: key ${i} has no id`);
    if (x.curve !== 'P-256' && x.curve !== 'secp256k1') throw new IssuerKeysError('malformed', `issuer-keys: key ${i} has an unknown curve`);
    if (x.status !== null && typeof x.status !== 'string') throw new IssuerKeysError('malformed', `issuer-keys: key ${i} has a malformed status`);
    if (typeof x.publicKey !== 'string' || !POINT_RE.test(x.publicKey)) throw new IssuerKeysError('malformed', `issuer-keys: key ${i} is not an uncompressed point`);
    if (x.curve === 'P-256') {
      try {
        p256.Point.fromHex(x.publicKey).assertValidity();
      } catch {
        throw new IssuerKeysError('malformed', `issuer-keys: key ${i} is not a point on P-256`);
      }
    }
    return {id: x.id, curve: x.curve, status: x.status as string | null, publicKey: x.publicKey};
  });
}

/** The issuer's keys. Throws IssuerKeysError; never a default set of keys. */
export async function fetchIssuerKeys(deps: IssuerKeysDeps, did: string, signal?: AbortSignal): Promise<IssuerKey[]> {
  if (!DID_RE.test(did)) throw new IssuerKeysError('malformed', 'issuer-keys: the issuer DID is not a mobile ID DID');
  let res: Response | null = null;
  for (let attempt = 0; res === null; attempt++) {
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), ISSUER_KEYS_TIMEOUT_MS);
    const onAbort = () => timeout.abort();
    signal?.addEventListener('abort', onAbort);
    try {
      res = await deps.fetch(`${deps.serverOrigin}/sp/v1/issuer-keys?did=${encodeURIComponent(did)}`, {method: 'GET', signal: timeout.signal});
    } catch (err) {
      const name = err instanceof Error ? err.name : 'unknown';
      if (signal?.aborted || attempt >= ISSUER_KEYS_RETRY_DELAYS_MS.length) {
        throw new IssuerKeysError('network', `issuer-keys: network error (${name}, ${attempt + 1} tries)`);
      }
      await deps.sleep(ISSUER_KEYS_RETRY_DELAYS_MS[attempt]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  const reason = json && typeof json === 'object' ? (json as Record<string, unknown>).reason : undefined;
  if (res.status === 404 && reason === 'unknown_did') throw new IssuerKeysError('unknown_did', 'issuer-keys: the chain has no DID document for the issuer');
  // A slow or unreachable chain behind the server is the same to the person as no network.
  if (res.status === 502 || res.status === 504) throw new IssuerKeysError('network', `issuer-keys: HTTP ${res.status} (${String(reason)})`);
  if (res.status !== 200) throw new IssuerKeysError('http', `issuer-keys: HTTP ${res.status} (${String(reason)})`);
  return parseKeys(json, did);
}
