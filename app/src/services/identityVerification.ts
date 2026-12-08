/**
 * Phone identity verification, the app's half of the contract with the KProof
 * server (`/identity/v1/*`):
 *
 *   1. POST {origin}/identity/v1/sessions  {name?, birth?}  -> 201
 *      {sessionId, appToken, pageUrl, expiresAt}. name + birth are sent only
 *      when every stored card names the same person (prefillFor); the page
 *      then cannot change them.
 *   2. The page (pageUrl, on {origin} only) runs in a WebView
 *      (screens/IdentityVerificationScreen.tsx) and posts identity:done.
 *   3. GET {origin}/identity/v1/keys, then GET
 *      {origin}/identity/v1/sessions/:id/statement with X-Identity-App-Token
 *      (one read only) -> {statement, signature}. Keys first, so a key
 *      failure does not use up the one-time statement.
 *   4. The ES256 signature is checked against the key the statement names,
 *      the statement must be unexpired by the device clock and, when the page
 *      was prefilled, name the same person; then it is stored in the vault
 *      item (services/vault.ts withIdentity).
 *
 * Every response body is capped before it is parsed. Nothing personal is
 * logged: lines carry statuses, step names and counts.
 */
import {AppError} from '../errors';
import type {IdentityRow} from '../config/env';
import {Es256Error, publicKeyFromJwk, verifyEs256} from '../domain/es256';
import {
  canonicalStatementBytes,
  expiresAtMs,
  IdentityStatementError,
  parseSignature,
  samePerson,
  statementFromWire,
  type IdentityRecord,
} from '../domain/identityStatement';

export interface IdentityDeps {
  row: IdentityRow;
  fetch: typeof fetch;
  now(): number;
  /** Writes the record into the vault item (the same Keychain item as the cards). */
  save(record: IdentityRecord): Promise<void>;
  log(message: string): void;
}

export interface IdentitySession {
  sessionId: string;
  appToken: string;
  pageUrl: string;
}

export type Prefill = {name: string; birth: string} | null;

export const IDENTITY_SERVER_TIMEOUT_MS = 30_000;
/** Every response this flow reads is small; a body larger than this is refused unread. */
export const MAX_RESPONSE_CHARS = 16_384;

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const APP_TOKEN = /^[A-Za-z0-9_-]{43}$/;
const PAGE_QUERY = /^\?[A-Za-z0-9._~%&=+-]*$/;

type NetworkCode = 'E7001' | 'E7002';

async function request(
  deps: IdentityDeps,
  path: string,
  init: {method: 'GET' | 'POST'; headers?: Record<string, string>; body?: string},
  code: NetworkCode,
): Promise<{status: number; json: unknown}> {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), IDENTITY_SERVER_TIMEOUT_MS);
  let res: Response;
  try {
    res = await deps.fetch(`${deps.row.serverOrigin}${path}`, {...init, signal: timeout.signal});
  } catch (err) {
    throw new AppError(code, `${path}: network error (${err instanceof Error ? err.name : 'unknown'})`);
  } finally {
    clearTimeout(timer);
  }
  const declared = res.headers?.get?.('content-length');
  if (declared !== null && declared !== undefined && Number(declared) > MAX_RESPONSE_CHARS) {
    throw new AppError(code, `${path}: HTTP ${res.status}, body of ${declared} bytes refused`);
  }
  let text: string;
  try {
    text = await res.text();
  } catch (err) {
    throw new AppError(code, `${path}: HTTP ${res.status}, body unreadable (${err instanceof Error ? err.name : 'unknown'})`);
  }
  if (text.length > MAX_RESPONSE_CHARS) throw new AppError(code, `${path}: HTTP ${res.status}, body of ${text.length} characters refused`);
  let json: unknown = null;
  if (text !== '') {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  return {status: res.status, json};
}

function own(obj: unknown, key: string): unknown {
  return typeof obj === 'object' && obj !== null && Object.prototype.hasOwnProperty.call(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

function reasonOf(json: unknown): string {
  const r = own(json, 'reason') ?? own(json, 'error');
  return typeof r === 'string' && /^[a-z0-9_]{1,64}$/.test(r) ? r : 'none';
}

/** Opens a session. The page URL must be this session's page on the configured origin. */
export async function createIdentitySession(deps: IdentityDeps, prefill: Prefill): Promise<IdentitySession> {
  const body = prefill === null ? {} : {name: prefill.name, birth: prefill.birth};
  const {status, json} = await request(
    deps,
    '/identity/v1/sessions',
    {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)},
    'E7001',
  );
  if (status !== 201) throw new AppError('E7001', `sessions: HTTP ${status} (${reasonOf(json)})`);
  const sessionId = own(json, 'sessionId');
  const appToken = own(json, 'appToken');
  const pageUrl = own(json, 'pageUrl');
  if (typeof sessionId !== 'string' || !UUID_V4.test(sessionId)) throw new AppError('E7001', 'sessions: no session id');
  if (typeof appToken !== 'string' || !APP_TOKEN.test(appToken)) throw new AppError('E7001', 'sessions: no app token');
  const prefix = `${deps.row.serverOrigin}/identity/v1/page/${sessionId}`;
  if (typeof pageUrl !== 'string' || !pageUrl.startsWith(prefix)) {
    throw new AppError('E7001', 'sessions: the page is not this session\'s page on the identity origin');
  }
  const rest = pageUrl.slice(prefix.length);
  if (rest !== '' && !PAGE_QUERY.test(rest)) throw new AppError('E7001', 'sessions: the page address carries more than a query');
  deps.log(`[identity] session opened (${prefill === null ? 'no prefill' : 'prefilled'})`);
  return {sessionId, appToken, pageUrl};
}

/** keyId -> public key. Duplicate ids, other algorithms and malformed keys are refused. */
async function fetchKeys(deps: IdentityDeps): Promise<Map<string, Uint8Array>> {
  const {status, json} = await request(deps, '/identity/v1/keys', {method: 'GET'}, 'E7002');
  if (status !== 200) throw new AppError('E7002', `keys: HTTP ${status} (${reasonOf(json)})`);
  const list = own(json, 'keys');
  if (!Array.isArray(list) || list.length === 0) throw new AppError('E7003', 'keys: no key list');
  const keys = new Map<string, Uint8Array>();
  for (const entry of list) {
    const keyId = own(entry, 'keyId');
    if (typeof keyId !== 'string' || keyId === '') throw new AppError('E7003', 'keys: an entry has no keyId');
    if (keys.has(keyId)) throw new AppError('E7003', 'keys: a keyId appears twice');
    if (own(entry, 'alg') !== 'ES256') throw new AppError('E7003', `keys: algorithm '${String(own(entry, 'alg'))}' is not ES256`);
    try {
      keys.set(keyId, publicKeyFromJwk(own(entry, 'jwk')));
    } catch (err) {
      if (err instanceof Es256Error) throw new AppError('E7003', `keys: ${err.message}`);
      throw err;
    }
  }
  return keys;
}

/**
 * Reads the statement once, checks it and returns the record to store. Does
 * not store it.
 */
export async function fetchVerifiedStatement(deps: IdentityDeps, session: IdentitySession, prefill: Prefill): Promise<IdentityRecord> {
  const keys = await fetchKeys(deps);
  const {status, json} = await request(
    deps,
    `/identity/v1/sessions/${session.sessionId}/statement`,
    {method: 'GET', headers: {'X-Identity-App-Token': session.appToken}},
    'E7002',
  );
  if (status === 403) throw new AppError('E7002', 'statement: HTTP 403, the app token was refused');
  if (status === 404) throw new AppError('E7002', 'statement: HTTP 404, no statement for this session (expired or already read)');
  if (status !== 200) throw new AppError('E7002', `statement: HTTP ${status} (${reasonOf(json)})`);

  let record: IdentityRecord;
  try {
    record = {statement: statementFromWire(own(json, 'statement')), signature: parseSignature(own(json, 'signature'))};
  } catch (err) {
    if (err instanceof IdentityStatementError) throw new AppError('E7003', `statement: ${err.message}`);
    throw err;
  }
  const key = keys.get(record.statement.keyId);
  if (key === undefined) throw new AppError('E7003', `statement: signed by a key the server does not list (${keys.size} listed)`);
  let valid: boolean;
  try {
    valid = verifyEs256(key, canonicalStatementBytes(record.statement), record.signature);
  } catch (err) {
    if (err instanceof Es256Error) throw new AppError('E7003', `statement: ${err.message}`);
    throw err;
  }
  if (!valid) throw new AppError('E7003', 'statement: the signature does not verify');
  if (!(deps.now() < expiresAtMs(record.statement))) throw new AppError('E7003', 'statement: already expired by this phone\'s clock');
  if (prefill !== null && !samePerson(record.statement, prefill)) {
    throw new AppError('E7005', 'statement: the verified person differs from the prefilled ID holder');
  }
  return {...record, origin: deps.row.serverOrigin};
}

/**
 * The completion of one session: fetch, check, store. Calling the returned
 * function again (a second done message) returns the same promise and reads
 * nothing more.
 */
export function identityCompletion(deps: IdentityDeps, session: IdentitySession, prefill: Prefill): () => Promise<IdentityRecord> {
  let running: Promise<IdentityRecord> | null = null;
  return () => {
    if (running === null) {
      running = (async () => {
        const record = await fetchVerifiedStatement(deps, session, prefill);
        await deps.save(record);
        deps.log('[identity] statement verified and stored');
        return record;
      })();
    }
    return running;
  };
}
