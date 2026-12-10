/**
 * The government (issuer) signature on each credential entry of a mobile ID
 * submission: which bytes are signed, and whether the key that signed them is
 * one of the issuer's.
 *
 * What the verifier library does (Verifier 1.0.3.36, read from its bytecode;
 * pinned by sp-verifier IssuerSignatureVectorsIT):
 *
 *   1. the entry is read into its credential MODEL class; fields the model
 *      does not have are dropped, at every depth;
 *   2. `proof` is set to null;
 *   3. Gson writes it (HTML escaping OFF, nulls omitted), then every object's
 *      keys are sorted (Java String order = UTF-16 code units), compact;
 *   4. SHA-256 of the UTF-8 text; the signature recovers a P-256 key;
 *   5. that key must be one of the issuer DID document's keys, not revoked.
 *
 * The rule has never been seen on a real issuer signature, so the check tries
 * a few serialisations, the library's first, and records which one recovered
 * an issuer key. The record names claim TYPES and hashes only, never a value.
 */
import {sha256} from '@noble/hashes/sha2';
import {toHex, utf8Encode} from './bytes';
import {parseSigR1, recoverP256, SigR1Error} from './sigR1';
import {lowS} from './signedEntry';

// ------------------------------------------------------------ serialisation

type Json = null | boolean | number | string | Json[] | {[k: string]: Json};

/** Gson's string escaping with HTML escaping off: JSON.stringify's, plus U+2028 / U+2029, which Gson always escapes. */
function gsonString(s: string, htmlEscaped: boolean): string {
  let out = JSON.stringify(s).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  // Gson's HTML-safe set: < > & = '
  if (htmlEscaped) out = out.replace(/[<>&=']/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return out;
}

/** Compact JSON, object keys sorted at every depth (UTF-16 order, as Java's String.compareTo). */
function sortedJson(v: Json, htmlEscaped: boolean): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return `[${v.map((x) => sortedJson(x, htmlEscaped)).join(',')}]`;
  if (typeof v === 'object') {
    // Array.prototype.sort with no comparator orders by UTF-16 code units, like String.compareTo.
    const keys = Object.keys(v).sort();
    return `{${keys.map((k) => `${gsonString(k, htmlEscaped)}:${sortedJson(v[k], htmlEscaped)}`).join(',')}}`;
  }
  if (typeof v === 'string') return gsonString(v, htmlEscaped);
  return JSON.stringify(v);
}

/** A value the model class cannot hold: the library would fail on it, so this serialisation does not exist. */
class NotRepresentable extends Error {}

type Field = 'string' | 'integer' | 'boolean' | 'logoType' | 'strings' | {object: Model} | {objects: Model};
interface Model {
  [jsonName: string]: Field;
}

const ISSUER: Model = {
  id: 'string', did: 'string', name: 'string', desc: 'string', url: 'string',
  logo: {object: {type: 'logoType', data: 'string'}},
  nameEn: 'string', issuingCountry: 'string', issuingAuthority: 'string',
};
const ASSERTION: Model = {id: 'string', name: 'string', type: 'string', level: 'integer', version: 'integer', code: 'string', desc: 'string'};
const SUBJECT: Model = {id: 'string', privacy: {objects: {type: 'string', value: 'string'}}};
const EXTENSION: Model = {
  vcAttribute: {object: {encType: 'boolean', vcType: 'string', orgId: 'string', regCode: 'string', vcBiz: 'string', bizCode: 'string', expDate: 'string'}},
};
const EVIDENCE: Model = {
  id: 'string', type: 'string', verifier: 'string', subjectPresence: 'string', documentPresence: 'string', evidenceDocument: 'string', '2ndFactor': 'string',
};
/** The library's v2 credential model, by JSON name; `proof` is left out because the library nulls it before writing. */
const CREDENTIAL: Model = {
  '@context': 'strings', id: 'string', type: 'strings', version: 'string',
  issuer: {object: ISSUER}, issuanceDate: 'string', expirationDate: 'string',
  assertion: {object: ASSERTION}, credentialSubject: {object: SUBJECT},
  extension: {object: EXTENSION}, vcDef: 'string', language: 'string', encoding: 'string', timezone: 'string',
  parentId: 'string', signKeyId: 'string', evidence: {objects: EVIDENCE},
};
/** Logo.Type's serialized names (DATA_URL, URL); any other text reads as null and is omitted. */
const LOGO_TYPES = new Set(['dataURL', 'URL']);

/** Gson reads a number or boolean into a String field as its text. */
function asString(v: Json): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  throw new NotRepresentable();
}

function project(v: Json, field: Field): Json | undefined {
  if (v === null) return undefined;
  if (field === 'string') return asString(v);
  if (field === 'integer') {
    if (typeof v !== 'number' || !Number.isInteger(v)) throw new NotRepresentable();
    return v;
  }
  if (field === 'boolean') {
    if (typeof v !== 'boolean') throw new NotRepresentable();
    return v;
  }
  if (field === 'logoType') return typeof v === 'string' && LOGO_TYPES.has(v) ? v : undefined;
  if (field === 'strings') {
    if (!Array.isArray(v)) throw new NotRepresentable();
    // The library's key sort cannot hold a null inside an array; it fails there.
    return v.map((x) => {
      if (x === null) throw new NotRepresentable();
      return asString(x);
    });
  }
  if ('object' in field) return projectObject(v, field.object);
  if (!Array.isArray(v)) throw new NotRepresentable();
  return v.map((x) => {
    if (x === null) throw new NotRepresentable();
    return projectObject(x, field.objects);
  });
}

function projectObject(v: Json, model: Model): Json {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new NotRepresentable();
  const out: {[k: string]: Json} = {};
  for (const [name, field] of Object.entries(model)) {
    if (!Object.prototype.hasOwnProperty.call(v, name)) continue;
    const p = project(v[name], field);
    if (p !== undefined) out[name] = p;
  }
  return out;
}

function withoutProof(entry: Record<string, unknown>): {[k: string]: Json} {
  const {proof: _proof, ...rest} = entry;
  return rest as {[k: string]: Json};
}

/** The serialisations tried, in order. The first is the rule read from the library. */
export const CANDIDATES = {
  /** The library's: model fields only, nulls dropped, keys sorted, no HTML escaping. */
  sdk: (e: Record<string, unknown>) => sortedJson(projectObject(withoutProof(e), CREDENTIAL), false),
  /** The same with Gson's default HTML escaping (< > & = ' as \u00xx). */
  sdkHtmlEscaped: (e: Record<string, unknown>) => sortedJson(projectObject(withoutProof(e), CREDENTIAL), true),
  /** Every field received, keys sorted: an issuer whose model keeps fields the verifier's drops. */
  fullSorted: (e: Record<string, unknown>) => sortedJson(withoutProof(e), false),
  fullSortedHtmlEscaped: (e: Record<string, unknown>) => sortedJson(withoutProof(e), true),
  /** Every field received, in the order received. */
  receivedOrder: (e: Record<string, unknown>) => JSON.stringify(withoutProof(e)),
} as const;

export type CandidateName = keyof typeof CANDIDATES;
export const CANDIDATE_NAMES = Object.keys(CANDIDATES) as CandidateName[];

/** The candidate's text, or null when the entry cannot be read into the model (the library would fail on it). */
export function signedText(entry: Record<string, unknown>, candidate: CandidateName): string | null {
  try {
    return CANDIDATES[candidate](entry);
  } catch (e) {
    if (e instanceof NotRepresentable) return null;
    throw e;
  }
}

// ------------------------------------------------------------ the check

/** One issuer key, as the server's /sp/v1/issuer-keys answers it. */
export interface IssuerKey {
  id: string;
  curve: string;
  status: string | null;
  /** Uncompressed SEC1 point, lower-case hex. */
  publicKey: string;
}

/**
 * Why an entry did not verify:
 * - `no_signature`: no proof.signatureValue;
 * - `bad_signature`: not a well-formed SIG_R1 signature;
 * - `no_candidate`: no serialisation recovers an issuer key;
 * - `revoked_key`: the recovered key is the issuer's, and revoked;
 * - `no_issuer`: the entry names no issuer DID;
 * - `unknown_issuer`: the chain has no DID document for it;
 * - `network`: the issuer's keys could not be fetched (no answer);
 * - `keys_unavailable`: the server answered, but not with keys.
 */
export const ITEM_FAILURES = ['no_signature', 'bad_signature', 'no_candidate', 'revoked_key', 'no_issuer', 'unknown_issuer', 'network', 'keys_unavailable'] as const;
export type ItemFailure = (typeof ITEM_FAILURES)[number];

/** Per credential entry. Claim TYPE names and hashes only: no claim value, no holder. */
export interface ItemSignatureResult {
  /** The claim types the entry carries (`name`, `birth`, `address`), joined with `+`. */
  item: string;
  /** The credential's type code (`assertion.code`). */
  credential: string;
  issuerDid: string | null;
  /** The serialisation whose signature recovered an issuer key, or `none`. */
  candidate: CandidateName | 'none';
  /** Whether the recovered key is one of the issuer's keys and not revoked. */
  keyMatches: boolean;
  /** SHA-256 (hex) of the matched serialisation's bytes; absent when none matched. */
  signedSha256?: string;
  /** UTF-8 length of the matched signed text, and of that text without the claim values (sizes the circuit buffers; no value). */
  signedBytes?: number;
  envelopeBytes?: number;
  failure?: ItemFailure;
}

const NAME_RE = /^[A-Za-z0-9_.-]{1,48}$/;
const DID_RE = /^(?=.{8,200}$)did:[a-z0-9]+(?::[A-Za-z0-9._-]+)+$/;

/** A claim type or code as it is recorded: the name itself when it is name-shaped, otherwise `?`, so a value can never be recorded in its place. */
function safeName(v: unknown): string {
  return typeof v === 'string' && NAME_RE.test(v) ? v : '?';
}

export function itemOf(entry: Record<string, unknown>): {item: string; credential: string; issuerDid: string | null} {
  const subject = entry.credentialSubject as Record<string, unknown> | undefined;
  const privacy = subject && typeof subject === 'object' ? subject.privacy : undefined;
  const types = Array.isArray(privacy) ? privacy.map((p) => safeName(p && typeof p === 'object' ? (p as Record<string, unknown>).type : undefined)) : [];
  const assertion = entry.assertion as Record<string, unknown> | undefined;
  const issuer = entry.issuer as Record<string, unknown> | undefined;
  const did = issuer && typeof issuer === 'object' ? issuer.id : undefined;
  return {
    item: types.length > 0 ? types.join('+') : '?',
    credential: safeName(assertion && typeof assertion === 'object' ? assertion.code : undefined),
    issuerDid: typeof did === 'string' && DID_RE.test(did) ? did : null,
  };
}

/** UTF-8 length of the entry's claim values as they appear in its JSON (string values; others as JSON). */
function claimValueBytes(entry: Record<string, unknown>): number {
  const subject = entry.credentialSubject as Record<string, unknown> | undefined;
  const privacy = subject && typeof subject === 'object' ? subject.privacy : undefined;
  if (!Array.isArray(privacy)) return 0;
  let n = 0;
  for (const p of privacy) {
    const v = p && typeof p === 'object' ? (p as Record<string, unknown>).value : undefined;
    if (v === undefined) continue;
    n += utf8Encode(JSON.stringify(v)).length - (typeof v === 'string' ? 2 : 0);
  }
  return n;
}

/** What a verified entry gives the circuits: the exact signed text, r || low s, and the issuer key. Never stored in the record. */
export interface SignedMatch {
  text: string;
  /** r || s with s in low form, lower-case hex. */
  signature: string;
  /** Uncompressed SEC1 point, lower-case hex. */
  publicKey: string;
}

/** Checks one entry against its issuer's keys (already fetched). Never throws on the entry's contents. */
export function checkEntry(entry: Record<string, unknown>, keys: readonly IssuerKey[]): ItemSignatureResult {
  return matchEntry(entry, keys).result;
}

/** checkEntry, plus the signed text, signature and key when the entry verified. */
export function matchEntry(entry: Record<string, unknown>, keys: readonly IssuerKey[]): {result: ItemSignatureResult; match: SignedMatch | null} {
  const base = itemOf(entry);
  const fail = (failure: ItemFailure) => ({result: {...base, candidate: 'none' as const, keyMatches: false, failure}, match: null});
  const proof = entry.proof as Record<string, unknown> | undefined;
  const value = proof && typeof proof === 'object' ? proof.signatureValue : undefined;
  if (value === undefined || value === null || value === '') return fail('no_signature');
  let sig;
  try {
    sig = parseSigR1(value);
  } catch (e) {
    if (e instanceof SigR1Error) return fail('bad_signature');
    throw e;
  }
  const p256Keys = keys.filter((k) => k.curve === 'P-256');
  let revoked = false;
  for (const name of CANDIDATE_NAMES) {
    const text = signedText(entry, name);
    if (text === null) continue;
    const digest = sha256(utf8Encode(text));
    let recovered: string;
    try {
      recovered = toHex(recoverP256(sig, digest));
    } catch (e) {
      if (e instanceof SigR1Error) continue;
      throw e;
    }
    const key = p256Keys.find((k) => k.publicKey === recovered);
    if (!key) continue;
    // The library refuses a signature by a revoked key (ERROR_SIGNED_WITH_A_REVOKED_KEY).
    if (key.status === 'revoked') {
      revoked = true;
      continue;
    }
    const signedBytes = utf8Encode(text).length;
    return {
      result: {...base, candidate: name, keyMatches: true, signedSha256: toHex(digest), signedBytes, envelopeBytes: signedBytes - claimValueBytes(entry)},
      match: {text, signature: toHex(lowS(sig.r, sig.s)), publicKey: key.publicKey},
    };
  }
  return fail(revoked ? 'revoked_key' : 'no_candidate');
}
