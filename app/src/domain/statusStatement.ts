/**
 * Credential status statements: the server's signed "these credentials were
 * accepted, valid from not_before to not_after" that the circuits check, so a
 * proof shows the ID was not revoked or suspended as of a recent check.
 *
 *   status_msg = utf8("kproof-status-v1")              16 bytes
 *             || sha256(utf8(vc_id))                   32 bytes
 *             || not_before  the integer YYYYMMDD (KST), u32 big-endian, 4 bytes
 *             || not_after   the integer YYYYMMDD (KST), u32 big-endian, 4 bytes
 *                                                      (56 bytes)
 *
 *   signature = ECDSA P-256 over sha256(status_msg), r || s (64 bytes).
 *
 * The layout is the circuits' (`status_message` in
 * circuits/mdl/kr-issuer-sig/src/lib.nr) and the server's. One statement is
 * kept per card: one window, one signature per credential id, in the order of
 * the card's ids. A statement kept under an earlier layout does not verify
 * under this one, so the card counts as having none and gets a new one
 * (services/statusRefresh.ts cardStatusState).
 */
import {p256} from '@noble/curves/nist';
import {sha256} from '@noble/hashes/sha2';
import {concatBytes, encodeBase64Url, fromHex, utf8Encode} from './bytes';

export const STATUS_DOMAIN = 'kproof-status-v1';
export const STATUS_MSG_BYTES = 56;

/** A statement this build cannot use; the caller decides the error code. */
export class StatusStatementError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StatusStatementError';
  }
}

/** What a card keeps. */
export interface CardStatusStatement {
  /** RFC 7638 thumbprint of the signing key's JWK (base64url SHA-256). */
  keyId: string;
  /** The signing key, uncompressed SEC1 point, lower-case hex (130 characters). */
  publicKey: string;
  notBefore: string;
  notAfter: string;
  /** r || s, lower-case hex (128 characters), one per card credential id, in the same order. */
  signatures: string[];
}

const DATE_RE = /^\d{8}$/;
const KEY_ID_RE = /^[A-Za-z0-9_-]{43}$/;
const PUBLIC_KEY_RE = /^04[0-9a-f]{128}$/;
const SIGNATURE_RE = /^[0-9a-f]{128}$/;
const KST_OFFSET_MS = 9 * 3600_000;

/** YYYYMMDD of the Korea Standard Time day `ms` falls in (UTC+9, no daylight saving). */
export function kstDate(ms: number): string {
  const d = new Date(ms + KST_OFFSET_MS);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
}

/** A real calendar day as 8 digits. */
export function isStatusDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const y = Number(value.slice(0, 4));
  const m = Number(value.slice(4, 6));
  const d = Number(value.slice(6, 8));
  if (y < 2000 || m < 1 || m > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** A YYYYMMDD day as the u32 the circuits compare. */
export function dateNumber(yyyymmdd: string): number {
  if (!DATE_RE.test(yyyymmdd)) throw new StatusStatementError('a status date is not 8 ASCII digits');
  return Number(yyyymmdd);
}

function u32be(n: number): Uint8Array {
  const out = new Uint8Array(4);
  out[0] = (n >>> 24) & 0xff;
  out[1] = (n >>> 16) & 0xff;
  out[2] = (n >>> 8) & 0xff;
  out[3] = n & 0xff;
  return out;
}

export function statusMessage(vcId: string, notBefore: string, notAfter: string): Uint8Array {
  const msg = concatBytes([utf8Encode(STATUS_DOMAIN), sha256(utf8Encode(vcId)), u32be(dateNumber(notBefore)), u32be(dateNumber(notAfter))]);
  if (msg.length !== STATUS_MSG_BYTES) throw new StatusStatementError(`a status message is ${msg.length} bytes, not ${STATUS_MSG_BYTES}`);
  return msg;
}

/** The RFC 7638 thumbprint the server names its key by. */
export function statusKeyId(publicKeyHex: string): string {
  const point = fromHex(publicKeyHex);
  const jwk = `{"crv":"P-256","kty":"EC","x":"${encodeBase64Url(point.subarray(1, 33))}","y":"${encodeBase64Url(point.subarray(33, 65))}"}`;
  return encodeBase64Url(sha256(utf8Encode(jwk)));
}

/** True when the statement's window contains `today` (YYYYMMDD, KST). */
export function statementValidOn(statement: CardStatusStatement | undefined, today: string): boolean {
  return statement !== undefined && statement.notBefore <= today && today <= statement.notAfter;
}

function own(obj: object, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

/**
 * A stored statement for a card with these credential ids, checked for shape
 * only (the signatures were verified when it was stored). Throws
 * StatusStatementError naming what is wrong.
 */
export function parseCardStatusStatement(value: unknown, vcIds: readonly string[]): CardStatusStatement {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new StatusStatementError('the status statement is not an object');
  const keys = Object.keys(value).sort().join(',');
  if (keys !== 'keyId,notAfter,notBefore,publicKey,signatures') throw new StatusStatementError(`the status statement has fields ${keys}`);
  const keyId = own(value, 'keyId');
  const publicKey = own(value, 'publicKey');
  const notBefore = own(value, 'notBefore');
  const notAfter = own(value, 'notAfter');
  const signatures = own(value, 'signatures');
  if (typeof keyId !== 'string' || !KEY_ID_RE.test(keyId)) throw new StatusStatementError('the status statement key id is malformed');
  if (typeof publicKey !== 'string' || !PUBLIC_KEY_RE.test(publicKey)) throw new StatusStatementError('the status statement key is not an uncompressed P-256 point');
  if (statusKeyId(publicKey) !== keyId) throw new StatusStatementError('the status statement key id does not name its key');
  if (!isStatusDate(notBefore) || !isStatusDate(notAfter)) throw new StatusStatementError('the status statement dates are not YYYYMMDD days');
  if (notBefore > notAfter) throw new StatusStatementError('the status statement ends before it starts');
  if (!Array.isArray(signatures) || signatures.length !== vcIds.length) throw new StatusStatementError(`the status statement has ${Array.isArray(signatures) ? signatures.length : 'no'} signatures for ${vcIds.length} credentials`);
  if (signatures.some((s) => typeof s !== 'string' || !SIGNATURE_RE.test(s))) throw new StatusStatementError('a status signature is not 64 bytes of hex');
  return {keyId, publicKey, notBefore, notAfter, signatures: [...(signatures as string[])]};
}

/** True when every signature verifies for its credential id with the statement's key (high or low s). */
export function verifyStatusStatement(statement: CardStatusStatement, vcIds: readonly string[]): boolean {
  if (statement.signatures.length !== vcIds.length) return false;
  let key: Uint8Array;
  try {
    key = fromHex(statement.publicKey);
    p256.Point.fromHex(key).assertValidity();
  } catch {
    return false;
  }
  return vcIds.every((id, i) => {
    try {
      const digest = sha256(statusMessage(id, statement.notBefore, statement.notAfter));
      return p256.verify(fromHex(statement.signatures[i]), digest, key, {prehash: false, lowS: false, format: 'compact'});
    } catch {
      return false;
    }
  });
}

const N = p256.Point.CURVE().n;

/**
 * r || s with s in low form (s <= n/2), as the circuit's ECDSA check requires:
 * n - s is the same signature. Throws on anything but 64 bytes with 0 < r, s < n.
 */
export function lowSSignature(signatureHex: string): Uint8Array {
  if (!SIGNATURE_RE.test(signatureHex)) throw new StatusStatementError('a status signature is not 64 bytes of hex');
  const r = BigInt(`0x${signatureHex.slice(0, 64)}`);
  let s = BigInt(`0x${signatureHex.slice(64)}`);
  if (r === 0n || r >= N || s === 0n || s >= N) throw new StatusStatementError('a status signature is out of range');
  if (s > N >> 1n) s = N - s;
  return fromHex(`${signatureHex.slice(0, 64)}${s.toString(16).padStart(64, '0')}`);
}

/** What a circuit is given for one credential: the window as integers, the key's x and y, and r || s with low s. */
export interface StatusProofParts {
  message: Uint8Array;
  notBefore: number;
  notAfter: number;
  keyX: Uint8Array;
  keyY: Uint8Array;
  signature: Uint8Array;
}

/** The parts for the credential `vcId`, which must be one of the card's ids. Throws StatusStatementError. */
export function statusProofParts(statement: CardStatusStatement, vcIds: readonly string[], vcId: string): StatusProofParts {
  const index = vcIds.indexOf(vcId);
  if (index < 0) throw new StatusStatementError('the status statement covers no credential with this id');
  const key = fromHex(statement.publicKey);
  return {
    message: statusMessage(vcIds[index], statement.notBefore, statement.notAfter),
    notBefore: dateNumber(statement.notBefore),
    notAfter: dateNumber(statement.notAfter),
    keyX: key.subarray(1, 33),
    keyY: key.subarray(33, 65),
    signature: lowSSignature(statement.signatures[index]),
  };
}
