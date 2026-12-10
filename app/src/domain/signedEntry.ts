/**
 * The government-signed claim entries a card keeps for the circuits, and how
 * the circuits' inputs are read out of one (circuits/mdl/kr-issuer-sig/src/lib.nr
 * `SignedEntry`, `read_claim`, `expiry_date`, `read_vc_id`; the reference
 * implementation is circuits/mdl/scripts/signed-entries.mjs `entryInputs`).
 *
 * One entry is the exact text the issuer signed (keys sorted at every depth,
 * compact JSON, no HTML escaping) for ONE claim. The circuit hashes it,
 * checks the signature and the key, and reads the claim at offsets the app
 * supplies:
 *
 *   ,"credentialSubject":{"id":"<holder>","privacy":[{"type":"<t>","value":"<v>"}]}
 *   ,"expirationDate":"YYYY-MM-DD...
 *   ,"id":"<credential id>","issuanceDate":"
 *
 * Every pattern starts with `,"` and the serializer escapes every `"` inside a
 * string, so a pattern can only match real structure, never text inside a
 * value. This module finds the offsets exactly as the reference does and makes
 * every check the circuit makes, so an entry the circuit would refuse is
 * refused here, naming why, before a proof is attempted. Nothing is truncated.
 */
import {p256} from '@noble/curves/nist';
import {sha256} from '@noble/hashes/sha2';
import {fromHex, utf8Decode, utf8Encode} from './bytes';

/** The buffer sizes, the `pub global`s of kr-issuer-sig/src/lib.nr (a test reads that file and compares). */
export const ENTRY_MAX = {name: 1088, birth: 1088, address: 1280} as const;
export const VALUE_MAX = {name: 64, birth: 8, address: 256} as const;
export const HOLDER_MAX = 96;
export const VC_ID_MAX = 64;

export const CLAIM_TYPES = ['name', 'birth', 'address'] as const;
export type ClaimType = (typeof CLAIM_TYPES)[number];

export function isClaimType(v: unknown): v is ClaimType {
  return typeof v === 'string' && (CLAIM_TYPES as readonly string[]).includes(v);
}

/** What a card keeps per entry a circuit reads (inside the vault item). */
export interface SignedClaim {
  /** The exact signed text. */
  text: string;
  /** r || s with s in low form, lower-case hex (128 characters). */
  signature: string;
  /** The issuer key that signed it: uncompressed SEC1 point, lower-case hex (130 characters). */
  publicKey: string;
}

/** The entries kept on a card: name and birth always, address when the ID carries one. */
export interface SignedClaims {
  name: SignedClaim;
  birth: SignedClaim;
  address?: SignedClaim;
}

/**
 * Why an entry cannot go into a proof:
 * - `too_long`: the signed text is longer than the circuit's buffer;
 * - `value_length`: the value is empty or longer than the circuit reads (a birth not 8 bytes);
 * - `needs_escaping`: the value's JSON text differs from its bytes (a quote, a backslash, a control character);
 * - `structure`: a pattern the circuit reads is not where it must be;
 * - `claim_type`: the entry carries another claim;
 * - `signature`: the signature or the key is malformed, or does not verify over the text.
 */
export type SignedEntryFailure = 'too_long' | 'value_length' | 'needs_escaping' | 'structure' | 'claim_type' | 'signature';

export class SignedEntryError extends Error {
  constructor(
    readonly kind: SignedEntryFailure,
    message: string,
  ) {
    super(message);
    this.name = 'SignedEntryError';
  }
}

const SIGNATURE_RE = /^[0-9a-f]{128}$/;
const PUBLIC_KEY_RE = /^04[0-9a-f]{128}$/;
const N = p256.Point.CURVE().n;

/**
 * r || s with s in low form (the circuits' ECDSA black box refuses a high s;
 * n - s is the same signature). Throws on anything but 0 < r, s < n.
 */
export function lowS(r: Uint8Array, s: Uint8Array): Uint8Array {
  if (r.length !== 32 || s.length !== 32) throw new SignedEntryError('signature', 'r and s are 32 bytes each');
  const rn = BigInt(`0x${hexOf(r)}`);
  let sn = BigInt(`0x${hexOf(s)}`);
  if (rn === 0n || rn >= N || sn === 0n || sn >= N) throw new SignedEntryError('signature', 'r or s is out of range');
  if (sn > N >> 1n) sn = N - sn;
  return fromHex(`${hexOf(r)}${sn.toString(16).padStart(64, '0')}`);
}

function hexOf(b: Uint8Array): string {
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/** The first index of `needle` in `hay` at or after `from`, or -1. */
export function indexOfBytes(hay: Uint8Array, needle: Uint8Array, from = 0): number {
  outer: for (let i = Math.max(0, from); i + needle.length <= hay.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

function bytesAt(hay: Uint8Array, at: number, needle: Uint8Array): boolean {
  if (at < 0 || at + needle.length > hay.length) return false;
  for (let j = 0; j < needle.length; j++) if (hay[at + j] !== needle[j]) return false;
  return true;
}

const SUBJECT = utf8Encode(',"credentialSubject":{"id":"');
const PRIVACY = utf8Encode('","privacy":[{"type":"');
const VALUE_KEY = utf8Encode('","value":"');
const TAIL = utf8Encode('"}]}');
const EXPIRY = utf8Encode(',"expirationDate":"');
const ID_HEAD = utf8Encode(',"id":"');
const ID_TAIL = utf8Encode('","issuanceDate":"');
const QUOTE = 0x22;
const BACKSLASH = 0x5c;

/** A holder or credential-id byte the circuit accepts: printable ASCII without `"` and `\`. */
function plain(b: number): boolean {
  return b > 0x20 && b < 0x7f && b !== QUOTE && b !== BACKSLASH;
}

/** Everything the circuit's `SignedEntry` holds for one entry, plus what it reads out of it. */
export interface EntryInputs {
  type: ClaimType;
  /** The signed text's bytes, not padded. */
  text: Uint8Array;
  len: number;
  /** r || s, s low. */
  signature: Uint8Array;
  keyX: Uint8Array;
  keyY: Uint8Array;
  subjectAt: number;
  holderLen: number;
  valueLen: number;
  expiryAt: number;
  idAt: number;
  idLen: number;
  /** The holder DID bytes and the claim value bytes, as the circuit reads them. */
  holder: Uint8Array;
  value: Uint8Array;
  /** The credential id (top-level `id`). */
  vcId: string;
  /** The expiration day, YYYYMMDD as an integer. */
  expiry: number;
}

/**
 * Reads one kept entry the way the circuit will, for a claim of `type`.
 * Verifies the signature over the text with the kept key. Throws
 * SignedEntryError naming the first check that fails.
 */
export function readSignedEntry(claim: SignedClaim, type: ClaimType): EntryInputs {
  if (!isClaimType(type)) throw new Error(`Unknown claim type '${String(type)}'. Known: ${CLAIM_TYPES.join(', ')}.`);
  const t = utf8Encode(claim.text);
  const max = ENTRY_MAX[type];
  if (t.length > max) throw new SignedEntryError('too_long', `the ${type} entry is ${t.length} bytes; the circuit's buffer is ${max}`);

  if (typeof claim.signature !== 'string' || !SIGNATURE_RE.test(claim.signature)) throw new SignedEntryError('signature', `the ${type} signature is not 64 bytes of hex`);
  if (typeof claim.publicKey !== 'string' || !PUBLIC_KEY_RE.test(claim.publicKey)) throw new SignedEntryError('signature', `the ${type} key is not an uncompressed point`);
  const key = fromHex(claim.publicKey);
  const rs = fromHex(claim.signature);
  const signature = lowS(rs.subarray(0, 32), rs.subarray(32, 64));
  let verified = false;
  try {
    p256.Point.fromHex(key).assertValidity();
    verified = p256.verify(signature, sha256(t), key, {prehash: false, lowS: true, format: 'compact'});
  } catch {
    verified = false;
  }
  if (!verified) throw new SignedEntryError('signature', `the ${type} signature does not verify over its text`);

  // The subject: holder, then the one claim.
  const subjectAt = indexOfBytes(t, SUBJECT);
  if (subjectAt < 0) throw new SignedEntryError('structure', `the ${type} entry has no credentialSubject`);
  const holderAt = subjectAt + SUBJECT.length;
  const holderEnd = t.indexOf(QUOTE, holderAt);
  if (holderEnd < 0) throw new SignedEntryError('structure', `the ${type} entry's holder does not end`);
  const holderLen = holderEnd - holderAt;
  if (holderLen < 1 || holderLen > HOLDER_MAX) throw new SignedEntryError('structure', `the ${type} entry's holder is ${holderLen} bytes, not 1..${HOLDER_MAX}`);
  for (let i = holderAt; i < holderEnd; i++) if (!plain(t[i])) throw new SignedEntryError('structure', `the ${type} entry's holder is not a plain DID`);
  if (!bytesAt(t, holderEnd, PRIVACY)) throw new SignedEntryError('structure', `the ${type} entry's subject has other fields after the holder`);
  const typeAt = holderEnd + PRIVACY.length;
  const typeBytes = utf8Encode(type);
  if (!bytesAt(t, typeAt, typeBytes) || !bytesAt(t, typeAt + typeBytes.length, VALUE_KEY)) {
    throw new SignedEntryError('claim_type', `the entry does not carry a '${type}' claim`);
  }
  const valueAt = typeAt + typeBytes.length + VALUE_KEY.length;
  const valueEnd = indexOfBytes(t, TAIL, valueAt);
  if (valueEnd < 0) throw new SignedEntryError('structure', `the ${type} entry is not one claim`);
  for (let i = valueAt; i < valueEnd; i++) {
    const b = t[i];
    if (b < 0x20 || b === QUOTE || b === BACKSLASH) throw new SignedEntryError('needs_escaping', `the ${type} value needs JSON escaping`);
  }
  const valueLen = valueEnd - valueAt;
  if (valueLen < 1 || valueLen > VALUE_MAX[type]) throw new SignedEntryError('value_length', `the ${type} value is ${valueLen} bytes, not 1..${VALUE_MAX[type]}`);
  if (type === 'birth' && valueLen !== 8) throw new SignedEntryError('value_length', `the birth value is ${valueLen} bytes, not 8`);

  // Expiry: YYYY-MM-DD after the key, inside the text.
  const expiryAt = indexOfBytes(t, EXPIRY);
  if (expiryAt < 0) throw new SignedEntryError('structure', `the ${type} entry has no expirationDate`);
  const dateAt = expiryAt + EXPIRY.length;
  if (dateAt + 10 > t.length || t[dateAt + 4] !== 0x2d || t[dateAt + 7] !== 0x2d) throw new SignedEntryError('structure', `the ${type} entry's expiry is not YYYY-MM-DD`);
  let expiry = 0;
  for (const k of [0, 1, 2, 3, 5, 6, 8, 9]) {
    const b = t[dateAt + k];
    if (b < 0x30 || b > 0x39) throw new SignedEntryError('structure', `the ${type} entry's expiry is not YYYY-MM-DD`);
    expiry = expiry * 10 + (b - 0x30);
  }

  // The credential id: the `,"id":"` whose value is followed by `","issuanceDate":"` (top level only).
  let idAt = -1;
  let idLen = 0;
  for (let at = indexOfBytes(t, ID_HEAD); at >= 0; at = indexOfBytes(t, ID_HEAD, at + 1)) {
    const v = at + ID_HEAD.length;
    const end = t.indexOf(QUOTE, v);
    if (end >= 0 && bytesAt(t, end, ID_TAIL)) {
      idAt = at;
      idLen = end - v;
      break;
    }
  }
  if (idAt < 0) throw new SignedEntryError('structure', `the ${type} entry has no top-level credential id`);
  if (idLen < 1 || idLen > VC_ID_MAX) throw new SignedEntryError('structure', `the ${type} entry's credential id is ${idLen} bytes, not 1..${VC_ID_MAX}`);
  const idBytes = t.subarray(idAt + ID_HEAD.length, idAt + ID_HEAD.length + idLen);
  if (!idBytes.every(plain)) throw new SignedEntryError('structure', `the ${type} entry's credential id is not plain`);

  return {
    type,
    text: t,
    len: t.length,
    signature,
    keyX: key.subarray(1, 33),
    keyY: key.subarray(33, 65),
    subjectAt,
    holderLen,
    valueLen,
    expiryAt,
    idAt,
    idLen,
    holder: t.slice(holderAt, holderEnd),
    value: t.slice(valueAt, valueEnd),
    vcId: utf8Decode(idBytes) as string,
    expiry,
  };
}

const MAX_TEXT_CHARS = 8192;

function parseClaim(v: unknown): SignedClaim | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (Object.keys(o).sort().join(',') !== 'publicKey,signature,text') return null;
  if (typeof o.text !== 'string' || o.text.length === 0 || o.text.length > MAX_TEXT_CHARS) return null;
  if (typeof o.signature !== 'string' || !SIGNATURE_RE.test(o.signature)) return null;
  if (typeof o.publicKey !== 'string' || !PUBLIC_KEY_RE.test(o.publicKey)) return null;
  return {text: o.text, signature: o.signature, publicKey: o.publicKey};
}

/**
 * Kept entries as read back from the vault, checked for shape only (the
 * signatures are verified when a proof reads them). Null when they are not
 * what this build writes: the card is kept and must be imported again to
 * prove.
 */
export function parseSignedClaims(v: unknown): SignedClaims | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o);
  if (keys.some((k) => !isClaimType(k))) return null;
  const name = parseClaim(o.name);
  const birth = parseClaim(o.birth);
  if (name === null || birth === null) return null;
  if (!Object.prototype.hasOwnProperty.call(o, 'address')) return {name, birth};
  const address = parseClaim(o.address);
  return address === null ? null : {name, birth, address};
}
