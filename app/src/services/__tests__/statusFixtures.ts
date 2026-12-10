/**
 * A stand-in for the server's status routes: POST /sp/v1/credential-status
 * signs real P-256 statements with an in-process key over the KST window the
 * server would use; GET /sp/v1/status-key publishes that key. Synthetic ids
 * only.
 */
import {p256} from '@noble/curves/nist';
import {sha256} from '@noble/hashes/sha2';
import {toHex} from '../../domain/bytes';
import {kstDate, statusKeyId, statusMessage, type CardStatusStatement} from '../../domain/statusStatement';

export const STATUS_SECRET = p256.utils.randomPrivateKey();
export const STATUS_PUBLIC = toHex(p256.getPublicKey(STATUS_SECRET, false));
export const STATUS_KEY_ID = statusKeyId(STATUS_PUBLIC);

const DAY_MS = 86_400_000;

/** r || s hex over sha256(status_msg); `highS` forces the high form of s (the same signature). */
export function signStatus(vcId: string, notBefore: string, notAfter: string, secret = STATUS_SECRET, highS = false): string {
  const sig = p256.sign(sha256(statusMessage(vcId, notBefore, notAfter)), secret, {prehash: false, lowS: true});
  const n = p256.Point.CURVE().n;
  const s = highS ? n - sig.s : sig.s;
  return `${sig.r.toString(16).padStart(64, '0')}${s.toString(16).padStart(64, '0')}`;
}

/** A statement for these ids valid from `fromMs`'s KST day for `days` days. */
export function statementFor(vcIds: readonly string[], fromMs: number, days = 7): CardStatusStatement {
  const notBefore = kstDate(fromMs);
  const notAfter = kstDate(fromMs + (days - 1) * DAY_MS);
  return {keyId: STATUS_KEY_ID, publicKey: STATUS_PUBLIC, notBefore, notAfter, signatures: vcIds.map((id) => signStatus(id, notBefore, notAfter))};
}

export interface FakeStatusServer {
  fetch: typeof fetch;
  /** Every request: method, path and parsed body. */
  sent: Array<{method: string; path: string; body: unknown}>;
  /** The status of each id; an id not listed is ACTIVE. */
  statuses: Map<string, string>;
  /** Makes every call throw like a dropped connection. */
  offline: boolean;
  /** Replaces the answer to credential-status. */
  override: ((ids: string[]) => {status: number; body: unknown}) | null;
  /** Replaces the published key. */
  keyOverride: {status: number; body: unknown} | null;
  /** Statement length in days. */
  days: number;
}

export function fakeStatusServer(origin: string, now: () => number): FakeStatusServer {
  const server: FakeStatusServer = {
    sent: [],
    statuses: new Map(),
    offline: false,
    override: null,
    keyOverride: null,
    days: 7,
    fetch: (async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      if (!url.startsWith(origin)) throw new Error(`the fake status server does not serve ${url}`);
      const path = url.slice(origin.length);
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      server.sent.push({method, path, body});
      if (server.offline) throw new TypeError('Network request failed');
      const reply = (status: number, json: unknown) => ({status, json: async () => json}) as Response;
      if (method === 'GET' && path === '/sp/v1/status-key') {
        if (server.keyOverride) return reply(server.keyOverride.status, server.keyOverride.body);
        return reply(200, {keyId: STATUS_KEY_ID, alg: 'ES256', publicKey: STATUS_PUBLIC});
      }
      if (method === 'POST' && path === '/sp/v1/credential-status') {
        const ids = (body as {vcIds: string[]}).vcIds;
        if (server.override) {
          const o = server.override(ids);
          return reply(o.status, o.body);
        }
        const vcs = ids.map((id) => {
          const status = server.statuses.get(id) ?? 'ACTIVE';
          return {status, accepted: status === 'ACTIVE'};
        });
        if (!vcs.every((v) => v.accepted)) return reply(200, {accepted: false, vcs});
        const {keyId, notBefore, notAfter, signatures} = statementFor(ids, now(), server.days);
        return reply(200, {accepted: true, vcs, statement: {keyId, notBefore, notAfter, signatures}});
      }
      return reply(404, {reason: 'not_found'});
    }) as unknown as typeof fetch,
  };
  return server;
}
