/**
 * Mobile ID import, App2App, the submission returned to this app:
 *
 *   1. a fresh RSA-2048 key pair, made by the native module; the private half
 *      never leaves it;
 *   2. POST {server}/sp/v1/sessions with the chosen card type's service code,
 *      the PUBLIC half only and, when this device can make one, an app
 *      attestation bound to that key and code (appAttestation.ts) -> a signed
 *      request (M200) that carries that key; checked here to carry exactly it;
 *   3. the mobile ID app opens with that request; the person approves there;
 *   4. its answer comes back to this app. The mobile ID app wraps the body's
 *      key with the service's encryption key, which only the server holds, so
 *      POST {server}/sp/v1/key-blocks with ONLY the key block at the front of
 *      the answer -> the body's key and IV, encrypted to this import's public
 *      key; the native module unwraps them and the body is decrypted HERE;
 *   5. the card is built from the credentials, on the phone;
 *   6. POST {server}/sp/v1/revocation-checks with the credential ids only;
 *      the ids are kept with the card, and a signed status statement for
 *      them is fetched when the card has none valid today (statusRefresh.ts);
 *   7. GET {server}/sp/v1/issuer-keys with the issuer's DID only, and the
 *      government signature on each credential entry is checked HERE
 *      (issuerSignatureCheck.ts; whether a failure stops the import is
 *      REJECT_ON_SIGNATURE_FAILURE there); the name, birth and address
 *      entries the circuits read are kept with the card as signed
 *      (signedClaims.ts);
 *   8. the key pair is discarded, whatever happened.
 *
 * Nothing personal leaves the phone: the server sees a public key, a
 * transaction code, the key block, credential ids and the issuer's DID,
 * never the encrypted body. Nothing personal is logged.
 */
import {AppError} from '../errors';
import {serviceCodeFor, type IdImportRow} from '../config/env';
import type {CardTypeKey} from '../config/cardTypes';
import {decodeBase58, encodeBase58} from '../domain/base58';
import {decodeBase64, decodeBase64UrlLoose, encodeBase64, utf8Decode} from '../domain/bytes';
import type {AttestationPort, SessionAttestation, SpPost} from './appAttestation';
import type {StoredCard} from './importCard';
import {cardFromPresentation, failureError, openAnswer, parseIdAppAnswer} from './submission';
import {checkIssuerSignaturesWithEntries, describeSignatures, enforceSignaturePolicy, REJECT_ON_SIGNATURE_FAILURE, type CheckedEntry, type IssuerSignatureRecord} from './issuerSignatureCheck';
import {keptSignedClaims} from './signedClaims';

export interface SessionKeyPort {
  /** A new RSA-2048 key pair held by the native module; returns a handle and the public key's SubjectPublicKeyInfo. */
  generate(): Promise<{handle: string; publicKeySpki: Uint8Array}>;
  /** RSA-OAEP (SHA-256, MGF1-SHA-256) decryption of one block with the handle's private key: the key and IV the server wrapped. */
  unwrap(handle: string, rsaBlock: Uint8Array): Promise<Uint8Array>;
  discard(handle: string): Promise<void>;
}

export type IdAppOutcome =
  | {kind: 'returned'; success: boolean; data: string | null}
  | {kind: 'cancelled'}
  | {kind: 'unavailable'; detail: string};

export interface IdAppPort {
  /** Opens the mobile ID app with the request and resolves with what it hands back. */
  launch(m200: string, signal: AbortSignal): Promise<IdAppOutcome>;
}

export interface IdImportDeps {
  row: IdImportRow;
  fetch: typeof fetch;
  sessionKey: SessionKeyPort;
  idApp: IdAppPort;
  attestation: AttestationPort;
  now(): number;
  log(message: string): void;
  /** Resolves once the app is in the foreground. Right after the mobile ID app hands back, iOS may still be waking the app up. */
  whenActive(signal: AbortSignal): Promise<void>;
  sleep(ms: number): Promise<void>;
}

export interface IdImportOptions {
  expected: CardTypeKey;
  signal: AbortSignal;
  timeoutMs: number;
}

const TRXCODE_RE = /^\d{17}[0-9A-F]{8}$/;
const NONCE_RE = /^[0-9a-f]{64}$/;
export const SERVER_TIMEOUT_MS = 30_000;
/** Pauses before the 2nd and 3rd try of a request that never reached the server. */
export const NETWORK_RETRY_DELAYS_MS = [500, 1500] as const;

function checkCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new AppError('E6003', 'import cancelled by the person');
}

async function postJson(
  deps: IdImportDeps,
  path: string,
  body: object,
  signal: AbortSignal,
  networkCode: 'E6001' | 'E6010',
  retryDelaysMs: readonly number[] = [],
): Promise<{status: number; json: Record<string, unknown>}> {
  let res: Response | null = null;
  for (let attempt = 0; res === null; attempt++) {
    checkCancelled(signal);
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), SERVER_TIMEOUT_MS);
    const onAbort = () => timeout.abort();
    signal.addEventListener('abort', onAbort);
    try {
      res = await deps.fetch(`${deps.row.serverOrigin}${path}`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(body),
        signal: timeout.signal,
      });
    } catch (err) {
      checkCancelled(signal);
      const name = err instanceof Error ? err.name : 'unknown';
      // A request that failed before any answer (a dropped connection, the
      // timeout) is sent again, a limited number of times.
      if (attempt >= retryDelaysMs.length) {
        throw new AppError(networkCode, `${path}: network error (${name}, ${attempt + 1} tries)`);
      }
      deps.log(`${path}: network error (${name}), trying again`);
      await deps.sleep(retryDelaysMs[attempt]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  }
  let json: unknown;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return {status: res.status, json: json && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : {}};
}

interface ServerSession {
  trxcode: string;
  nonce: string;
  m200: string;
}

/** The server's answers when it requires app attestation and the session carried none, or one it refused. */
const ATTESTATION_REFUSALS = new Set(['attestation_required', 'attestation_failed']);

async function postSession(deps: IdImportDeps, svcCode: string, publicKeySpki: Uint8Array, signal: AbortSignal) {
  const post: SpPost = (path, body) => postJson(deps, path, body, signal, 'E6001');
  const attestation: SessionAttestation | null = await deps.attestation.forSession({publicKeySpki, svcCode, post, signal});
  const body: Record<string, unknown> = {svcCode, publicKey: encodeBase64(publicKeySpki)};
  if (attestation !== null) body.attestation = attestation;
  const res = await postJson(deps, '/sp/v1/sessions', body, signal, 'E6001');
  return {...res, attested: attestation !== null};
}

/** Starts the session and checks the signed request carries exactly our key and the nonce the server named. */
async function startSession(deps: IdImportDeps, svcCode: string, publicKeySpki: Uint8Array, signal: AbortSignal): Promise<ServerSession> {
  let {status, json, attested} = await postSession(deps, svcCode, publicKeySpki, signal);
  if (status === 403 && json.reason === 'attestation_failed' && attested) {
    // A registration the server no longer knows, or a challenge that lapsed: attested afresh, once.
    deps.log('sessions: the app attestation was refused; attesting once more');
    await deps.attestation.forgetRegistration();
    ({status, json, attested} = await postSession(deps, svcCode, publicKeySpki, signal));
  }
  if (status === 403 && typeof json.reason === 'string' && ATTESTATION_REFUSALS.has(json.reason)) {
    throw new AppError('E6011', `sessions: HTTP 403 (${json.reason}, attestation ${attested ? 'sent' : 'not sent'})`);
  }
  if (status === 400 || status === 404 || status === 429) {
    throw new AppError('E6008', `sessions: HTTP ${status} (${String(json.reason)})`);
  }
  if (status !== 201) throw new AppError('E6001', `sessions: HTTP ${status} (${String(json.reason)})`);
  const {trxcode, nonce, m200} = json;
  if (typeof trxcode !== 'string' || !TRXCODE_RE.test(trxcode)) throw new AppError('E6001', 'sessions: no transaction code');
  if (typeof nonce !== 'string' || !NONCE_RE.test(nonce)) throw new AppError('E6001', 'sessions: no nonce');
  if (typeof m200 !== 'string') throw new AppError('E6001', 'sessions: no request');

  const decoded = decodeBase64UrlLoose(m200);
  const text = decoded === null ? null : utf8Decode(decoded);
  let message: Record<string, unknown> | null = null;
  try {
    message = text === null ? null : (JSON.parse(text) as Record<string, unknown>);
  } catch {
    message = null;
  }
  if (!message || message.cmd !== '200' || message.mode !== 'indirect' || message.trxcode !== trxcode || typeof message.profile !== 'string') {
    throw new AppError('E6001', 'sessions: the request is not an indirect request for this transaction');
  }
  const profileBytes = decodeBase64UrlLoose(message.profile);
  const profileText = profileBytes === null ? null : utf8Decode(profileBytes);
  let profile: {profile?: {publicKey?: unknown; nonce?: unknown; svcCode?: unknown}} | null = null;
  try {
    profile = profileText === null ? null : JSON.parse(profileText);
  } catch {
    profile = null;
  }
  const signedKey = typeof profile?.profile?.publicKey === 'string' ? decodeBase58(profile.profile.publicKey) : null;
  if (signedKey === null || encodeBase58(signedKey) !== encodeBase58(publicKeySpki)) {
    throw new AppError('E6001', 'sessions: the signed request does not carry this phone\'s key');
  }
  if (profile?.profile?.nonce !== nonce) throw new AppError('E6001', 'sessions: the signed request carries another nonce');
  if (profile?.profile?.svcCode !== svcCode) {
    throw new AppError('E6001', `sessions: the signed request is for service '${String(profile?.profile?.svcCode)}', not '${svcCode}'`);
  }
  return {trxcode, nonce, m200};
}

/** base64 of one RSA-2048 block. */
const WRAPPED_RE = /^[A-Za-z0-9+/]{342}==$/;

/** Sends only the key block; returns what the server wrapped to this import's key, unwrapped by the native module. */
async function openKeyBlock(deps: IdImportDeps, trxcode: string, handle: string, keyBlock: Uint8Array, signal: AbortSignal): Promise<Uint8Array> {
  await deps.whenActive(signal);
  checkCancelled(signal);
  // Sent again after a dropped connection: the server answers the same key block with the same answer.
  const {status, json} = await postJson(deps, '/sp/v1/key-blocks', {trxcode, keyBlock: encodeBase64(keyBlock)}, signal, 'E6001', NETWORK_RETRY_DELAYS_MS);
  if (status !== 200) throw new AppError('E6001', `key-blocks: HTTP ${status} (${String(json.reason)})`);
  const wrapped = typeof json.wrapped === 'string' && WRAPPED_RE.test(json.wrapped) ? decodeBase64(json.wrapped) : null;
  if (wrapped === null) throw new AppError('E6001', 'key-blocks: malformed answer');
  try {
    return await deps.sessionKey.unwrap(handle, wrapped);
  } catch (err) {
    throw new AppError('E6001', `key-blocks: the answer did not open with this import's key (${err instanceof Error ? err.message : String(err)})`);
  }
}

async function checkCredentials(deps: IdImportDeps, trxcode: string, vcIds: string[], signal: AbortSignal): Promise<void> {
  const {status, json} = await postJson(deps, '/sp/v1/revocation-checks', {trxcode, vcIds}, signal, 'E6010');
  if (status !== 200) throw new AppError('E6010', `revocation-checks: HTTP ${status} (${String(json.reason)})`);
  const vcs = Array.isArray(json.vcs) ? json.vcs : [];
  if (typeof json.accepted !== 'boolean' || vcs.length !== vcIds.length) throw new AppError('E6010', 'revocation-checks: malformed answer');
  if (!json.accepted) {
    const statuses = vcs.map((v) => (v && typeof v === 'object' ? String((v as Record<string, unknown>).status) : '?'));
    throw new AppError('E6009', `credential status: ${statuses.join(', ')}`);
  }
}

/** Settles with the first of: the answer, the time limit, the person cancelling. Cleans up after whichever wins. */
function withTimeout<T>(p: Promise<T>, ms: number, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const finish = (settle: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      settle();
    };
    const timer = setTimeout(() => finish(() => reject(new AppError('E6002', `no answer from the mobile ID app within ${ms} ms`))), ms);
    const onAbort = () => finish(() => reject(new AppError('E6003', 'import cancelled by the person')));
    signal.addEventListener('abort', onAbort);
    p.then(
      (v) => finish(() => resolve(v)),
      (e) => finish(() => reject(e)),
    );
  });
}

/**
 * The government signature check, under the policy. A check that breaks (a
 * bug, not the network) is recorded as `error` and logged; in reject mode it
 * stops the import like keys that could not be fetched.
 */
async function signatures(deps: IdImportDeps, entries: unknown, signal: AbortSignal): Promise<{record: IssuerSignatureRecord; matched: CheckedEntry[]}> {
  let record: IssuerSignatureRecord;
  let matched: CheckedEntry[] = [];
  try {
    ({record, matched} = await checkIssuerSignaturesWithEntries({fetch: deps.fetch, serverOrigin: deps.row.serverOrigin, sleep: deps.sleep}, entries, new Date(deps.now()), signal));
  } catch (err) {
    deps.log(`mobile ID import: the issuer signature check broke (${err instanceof Error ? `${err.name}: ${err.message}` : String(err)})`);
    record = {checkedAt: new Date(deps.now()).toISOString(), outcome: 'error', items: []};
  }
  checkCancelled(signal);
  deps.log(`mobile ID import: ${describeSignatures(record)}`);
  enforceSignaturePolicy(record, REJECT_ON_SIGNATURE_FAILURE);
  return {record, matched};
}

export async function runIdImport(deps: IdImportDeps, opts: IdImportOptions): Promise<StoredCard> {
  const {signal} = opts;
  // The service code decides which ID the mobile ID app submits; resolved
  // before anything is generated, so an unmapped card type sends nothing.
  const svcCode = serviceCodeFor(deps.row, opts.expected);
  checkCancelled(signal);
  const key = await deps.sessionKey.generate();
  try {
    deps.log('mobile ID import 1/5: signed request');
    const session = await startSession(deps, svcCode, key.publicKeySpki, signal);

    deps.log('mobile ID import 2/5: opening the mobile ID app');
    checkCancelled(signal);
    const outcome = await withTimeout(deps.idApp.launch(session.m200, signal), opts.timeoutMs, signal);
    if (outcome.kind === 'cancelled') throw new AppError('E6003', 'cancelled in the mobile ID app');
    if (outcome.kind === 'unavailable') throw new AppError('E6004', outcome.detail);

    deps.log('mobile ID import 3/5: opening the answer on this phone');
    const answer = parseIdAppAnswer(outcome.data, outcome.success);
    if (answer.kind === 'failure') throw failureError(answer);
    const {presentation, ci} = await openAnswer(answer.message, session, (keyBlock) => openKeyBlock(deps, session.trxcode, key.handle, keyBlock, signal));
    const {card, vcIds, claimNames} = cardFromPresentation(presentation, new Date(deps.now()), opts.expected, ci, deps.row.ciSlotPrecedence);
    // Claim names only, never values: which claim carries what on each ID.
    // and for a kept photo its first 8 base64 characters: the format's magic
    // bytes (JPEG /9j/, PNG iVBORw0K), not the picture.
    const photo = card.fields.photo;
    deps.log(`mobile ID import: received ${claimNames.join(' | ')}; photo ${photo !== undefined ? `kept (starts ${photo.slice(0, 8)}, ${photo.length} chars)` : 'none'}`);

    deps.log(`mobile ID import 4/5: status of ${vcIds.length} credential(s)`);
    await checkCredentials(deps, session.trxcode, vcIds, signal);

    deps.log('mobile ID import 5/5: government signatures');
    const {record: issuerSignature, matched} = await signatures(deps, presentation.verifiableCredential, signal);
    // The exact signed entries the circuits read, kept with the card. Only a
    // fully verified ID has them; with REJECT_ON_SIGNATURE_FAILURE off an
    // unverified one is stored without and must be imported again to prove.
    if (issuerSignature.outcome !== 'verified') {
      deps.log(`mobile ID import: signatures ${issuerSignature.outcome}; the card keeps no signed entries`);
      return {...card, importedFrom: deps.row.serverOrigin, issuerSignature, vcIds};
    }
    const signedClaims = keptSignedClaims(matched, card, deps.log);
    return {...card, importedFrom: deps.row.serverOrigin, issuerSignature, vcIds, signedClaims};
  } finally {
    try {
      await deps.sessionKey.discard(key.handle);
    } catch (err) {
      // The key is in memory only and dies with the process; a failed discard is logged, not shown.
      deps.log(`mobile ID import: discarding the session key failed (${err instanceof Error ? err.message : String(err)})`);
    }
  }
}
