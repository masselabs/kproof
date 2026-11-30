/**
 * What the mobile ID app hands back after the person approves (or refuses),
 * turned into a card, entirely on the phone.
 *
 * 1. `parseIdAppAnswer`: the answer message (cmd 400, or 900 for a failure),
 *    which may arrive as JSON or as URL-safe base64 of JSON.
 * 2. `openAnswer`: checks it answers THIS import (transaction code, request
 *    nonce, the scheme asked for), decrypts it -- the key block opened through
 *    the server, the body here -- and
 *    checks the holder's signed nonce contains ours.
 * 3. `cardFromPresentation`: the credential(s) inside, reduced to the fields
 *    KProof keeps. One table maps credential type codes to card types; an
 *    unknown code is refused by name.
 *
 * Nothing here logs a value from the submission.
 */
import {AppError} from '../errors';
import type {CardTypeKey} from '../config/cardTypes';
import {decodeBase64UrlLoose, fromHex, utf8Decode, utf8Encode} from '../domain/bytes';
import {CiSlotError, isCiText, presentMaterial, selectCiSlot, type CiSlotSource} from '../domain/ciSlot';
import {ADDRESS_MAX, NAME_MAX} from '../domain/mdlInputs';
import {openSubmissionData, type OpenKeyBlock} from './submissionCipher';
import {CardMismatchError, isRealDate, type StoredCard} from './importCard';

/** Error codes the mobile ID app reports (its message spec, section 3.2), mapped to what the person sees. */
const ID_APP_ERRORS: Readonly<Record<number, {code: 'E6003' | 'E6004' | 'E6009' | 'E6001'; what: string}>> = {
  20901: {code: 'E6003', what: 'cancelled in the mobile ID app'},
  90001: {code: 'E6003', what: 'the person did not pass the mobile ID app\'s own check'},
  20301: {code: 'E6009', what: 'no mobile ID issued in that app'},
  20302: {code: 'E6009', what: 'no mobile ID from an allowed issuer'},
  90002: {code: 'E6004', what: 'the mobile ID app needs an update'},
};

export type IdAppAnswer =
  | {kind: 'submission'; message: Record<string, unknown>}
  | {kind: 'failure'; errcode: number | null; message: Record<string, unknown> | null};

/** Most characters accepted from the other app: a photo-sized submission as hex, as JSON, possibly base64. */
export const MAX_ANSWER_CHARS = 12 * 1024 * 1024;

function asObject(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** JSON, or URL-safe base64 of JSON (the two forms the integration guide shows). Null when it is neither. */
export function decodeAnswerText(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) return asObject(trimmed);
  const bytes = decodeBase64UrlLoose(trimmed);
  if (bytes === null) return null;
  const text = utf8Decode(bytes);
  return text === null ? null : asObject(text);
}

/** The code of a failure message: a number, or digits in a string. Null for anything else. */
function errorCodeOf(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  if (typeof value === 'string' && /^\d{1,6}$/.test(value)) return Number(value);
  return null;
}

export function parseIdAppAnswer(raw: unknown, success: boolean): IdAppAnswer {
  if (typeof raw !== 'string' || raw.length === 0) {
    if (!success) return {kind: 'failure', errcode: null, message: null};
    throw new AppError('E6001', 'the mobile ID app returned no data');
  }
  if (raw.length > MAX_ANSWER_CHARS) throw new AppError('E6001', `the mobile ID app returned more than ${MAX_ANSWER_CHARS} characters`);
  const m = decodeAnswerText(raw);
  if (m === null) throw new AppError('E6001', 'the mobile ID app returned something that is not a message');
  if (m.cmd === '900') {
    return {kind: 'failure', errcode: errorCodeOf(m.errcode), message: m};
  }
  if (!success) return {kind: 'failure', errcode: null, message: m};
  if (m.cmd !== '400') throw new AppError('E6001', `the mobile ID app answered message ${String(m.cmd)}, not 400`);
  return {kind: 'submission', message: m};
}

/** The AppError for a failure answer, by the mobile ID app's code. */
export function failureError(answer: Extract<IdAppAnswer, {kind: 'failure'}>): AppError {
  if (answer.errcode === null) return new AppError('E6001', 'the mobile ID app reported a failure without a code');
  const row = Object.prototype.hasOwnProperty.call(ID_APP_ERRORS, answer.errcode) ? ID_APP_ERRORS[answer.errcode] : null;
  if (row === null) return new AppError('E6001', `the mobile ID app reported error ${answer.errcode}`);
  return new AppError(row.code, `${row.what} (${answer.errcode})`);
}

export interface ImportSession {
  trxcode: string;
  nonce: string;
}

/**
 * The holder signs the request's nonce, followed (when the request asked for
 * CI) by hex of UTF-8 "<ci>[&<phone>]" -- the layout the verifier library's
 * sample service reads (nonce = first 64 hex characters, the rest decoded and
 * split on '&'). Returns the CI text, or undefined when nothing follows.
 * Only the CI is kept; a phone number after '&' is dropped.
 */
export function ciFromSignedNonce(signedNonce: unknown, nonce: string): string | undefined {
  if (typeof signedNonce !== 'string' || !signedNonce.startsWith(nonce)) {
    throw new AppError('E6001', 'the holder\'s signature is not over this request\'s nonce');
  }
  const rest = signedNonce.slice(nonce.length);
  if (rest === '') return undefined;
  if (!/^([0-9a-fA-F]{2})+$/.test(rest)) throw new AppError('E6001', 'the signed nonce carries data that is not hex');
  const text = utf8Decode(fromHex(rest));
  if (text === null) throw new AppError('E6001', 'the signed nonce carries data that is not UTF-8');
  const ci = text.split('&')[0];
  return ci === '' ? undefined : ci;
}

export interface OpenedAnswer {
  presentation: Record<string, unknown>;
  /** CI from the holder's signed nonce, when the mobile ID app included it. */
  ci: string | undefined;
}

/** Checks the answer belongs to this import, decrypts it, and returns the presentation it carries. */
export async function openAnswer(m: Record<string, unknown>, session: ImportSession, openKeyBlock: OpenKeyBlock): Promise<OpenedAnswer> {
  if (m.type !== 'mip') throw new AppError('E6001', 'the answer is not a mobile ID message');
  if (m.request !== undefined && m.request !== 'presentation') throw new AppError('E6001', `the answer's request is '${String(m.request)}'`);
  if (m.trxcode !== session.trxcode) throw new AppError('E6001', 'the answer belongs to another transaction');
  const vp = m.vp;
  if (!vp || typeof vp !== 'object' || Array.isArray(vp)) throw new AppError('E6001', 'the answer has no submission');
  const v = vp as Record<string, unknown>;
  if (v.presentType !== 1) throw new AppError('E6001', `presentType ${String(v.presentType)} is not the plain submission this app asked for`);
  if (v.type !== 'VERIFY') throw new AppError('E6001', `submission type '${String(v.type)}'`);
  if (v.nonce !== session.nonce) throw new AppError('E6001', 'the submission answers another request (nonce)');

  const plain = await openSubmissionData(v.data, v.keyType, v.encryptType, openKeyBlock);
  const text = utf8Decode(plain);
  plain.fill(0);
  if (text === null) throw new AppError('E6001', 'the decrypted submission is not UTF-8');
  const presentation = asObject(text);
  if (presentation === null) throw new AppError('E6001', 'the decrypted submission is not a JSON object');

  // The holder signed a nonce that starts with the request's nonce (the
  // verifier library checks vpNonce.indexOf(profileNonce); its sample reads
  // what follows the first 64 characters, so the nonce must come first).
  const proof = presentation.proof ?? (Array.isArray(presentation.proofs) ? presentation.proofs[0] : undefined);
  const signedNonce = proof && typeof proof === 'object' ? (proof as Record<string, unknown>).nonce : undefined;
  const ci = ciFromSignedNonce(signedNonce, session.nonce);
  if (typeof v.did === 'string' && v.did.length > 0) {
    const vcs = presentation.verifiableCredential;
    if (Array.isArray(vcs)) {
      for (const c of vcs) {
        if ((c as {credentialSubject?: {id?: unknown}})?.credentialSubject?.id !== v.did) throw new AppError('E6001', 'a credential belongs to another holder');
      }
    }
  }
  return {presentation, ci};
}

/**
 * Credential type codes (the SP server development guide's credential list).
 * `identity` credentials make a card; `address` credentials carry a newer
 * address for it. Anything else is refused by name.
 */
export const CREDENTIAL_TYPES: Readonly<Record<string, {role: 'identity'; card: CardTypeKey} | {role: 'address'}>> = {
  identitycard: {role: 'identity', card: 'comrc_v1_5'},
  mdriverlic: {role: 'identity', card: 'comdl_v1_5'},
  devtestmdl2: {role: 'identity', card: 'comdl_v1_5'},
  nmidentity: {role: 'identity', card: 'comnh_v1_5'},
  mdccard: {role: 'identity', card: 'comdc_v1_5'},
  rsdcdid: {role: 'identity', card: 'coresidence_v1_5'},
  idaddrstk: {role: 'address'},
  renewaddr: {role: 'address'},
  adrsticker: {role: 'address'},
  honaddrstk: {role: 'address'},
  rsdaddrstk: {role: 'address'},
  mdcaddrstk: {role: 'address'},
};

export const MAX_CREDENTIALS = 8;
/**
 * The mobile ID app sends one entry per claim, each with the credential's id
 * and its own signature (measured 2026-11-10 on the test bed): a card of a
 * dozen claims is a dozen entries.
 */
export const MAX_CREDENTIAL_ENTRIES = 64;
/** A photo is base64 in the submission; 1.5 MB of text is a large photo. */
export const PHOTO_MAX_CHARS = 1_500_000;
const RRN_RE = /^\d{13}$/;

export interface Extracted {
  card: StoredCard;
  /** Every credential id, for the status check. Not stored. */
  vcIds: string[];
  /**
   * Per credential, its type code and the NAMES of the claims it carried
   * (`comrc_v1_5: name+birth+...`). Never a value. Logged on import, so which
   * claim holds what (the photo, on each ID) is read from a real submission
   * instead of guessed. Not stored.
   */
  claimNames: string[];
}

/** JSON with object keys sorted at every depth: two credentials compare equal when their contents are. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

/** The parts of an entry that every entry of one credential shares: all but its claims and its signature. */
function frameOf(vc: Record<string, unknown>): Record<string, unknown> {
  const {proof: _proof, credentialSubject, ...rest} = vc;
  const subject = credentialSubject && typeof credentialSubject === 'object' ? (credentialSubject as Record<string, unknown>) : {};
  const {privacy: _privacy, ...subjectRest} = subject;
  return {...rest, credentialSubject: subjectRest};
}

/** Where two entries with one id disagree, by field and claim names only: never a value. */
function differences(entryA: Record<string, unknown>, entryB: Record<string, unknown>): string {
  const a = frameOf(entryA);
  const b = frameOf(entryB);
  const fields = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort().filter((k) => canonical(a[k]) !== canonical(b[k]));
  const claimTypes = (vc: Record<string, unknown>) => {
    const privacy = (vc.credentialSubject as Record<string, unknown> | undefined)?.privacy;
    return Array.isArray(privacy) ? privacy.map((x) => String((x as Record<string, unknown> | null)?.type)).join('+') : 'none';
  };
  return `fields ${fields.join(', ') || 'none'}; claims ${claimTypes(entryA)} / ${claimTypes(entryB)}`;
}

/**
 * Entries that share an id are one credential sent claim by claim: they must
 * agree on everything but their claims and their signatures (issuer, type,
 * dates, holder), and their claims are put together. Anything else under one
 * id is refused, naming where the entries differ.
 */
function mergeEntries(vcs: unknown[]): Array<{index: number; vc: Record<string, unknown>}> {
  const byId = new Map<string, {index: number; vc: Record<string, unknown>; frame: string; privacy: unknown[]}>();
  for (const [i, raw] of vcs.entries()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new AppError('E6006', `credential ${i} is not an object`);
    const vc = raw as Record<string, unknown>;
    if (typeof vc.id !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(vc.id)) throw new AppError('E6006', `credential ${i} has no usable id`);
    const privacy = (vc.credentialSubject as Record<string, unknown> | undefined)?.privacy;
    if (!Array.isArray(privacy)) throw new AppError('E6006', `credential ${i} has no claims`);
    const earlier = byId.get(vc.id);
    if (!earlier) {
      byId.set(vc.id, {index: i, vc, frame: canonical(frameOf(vc)), privacy: [...privacy]});
      continue;
    }
    if (earlier.frame !== canonical(frameOf(vc))) {
      throw new AppError('E6006', `credential ${i} repeats the id of credential ${earlier.index} with other contents (${differences(earlier.vc, vc)})`);
    }
    earlier.privacy.push(...privacy);
  }
  return [...byId.values()].map(({index, vc, privacy}) => ({
    index,
    vc: {...vc, credentialSubject: {...(vc.credentialSubject as Record<string, unknown>), privacy}},
  }));
}

function claimsOf(vc: Record<string, unknown>, i: number): Map<string, string> {
  const subject = vc.credentialSubject;
  const privacy = subject && typeof subject === 'object' ? (subject as Record<string, unknown>).privacy : undefined;
  if (!Array.isArray(privacy)) throw new AppError('E6006', `credential ${i} has no claims`);
  const out = new Map<string, string>();
  for (const [j, item] of privacy.entries()) {
    const t = item && typeof item === 'object' ? (item as Record<string, unknown>).type : undefined;
    const value = item && typeof item === 'object' ? (item as Record<string, unknown>).value : undefined;
    if (typeof t !== 'string' || typeof value !== 'string') throw new AppError('E6006', `credential ${i} claim ${j} is malformed`);
    if (out.has(t) && out.get(t) !== value) throw new AppError('E6006', `credential ${i} repeats '${t}' with another value`);
    out.set(t, value);
  }
  return out;
}

export function cardFromPresentation(
  presentation: Record<string, unknown>,
  now: Date,
  expected: CardTypeKey,
  ci: string | undefined,
  ciSlotPrecedence: readonly CiSlotSource[],
): Extracted {
  const vcs = presentation.verifiableCredential;
  if (!Array.isArray(vcs) || vcs.length === 0) throw new AppError('E6006', 'the submission holds no credential');
  if (vcs.length > MAX_CREDENTIAL_ENTRIES) throw new AppError('E6006', `the submission holds more than ${MAX_CREDENTIAL_ENTRIES} credential entries`);
  const merged = mergeEntries(vcs);
  if (merged.length > MAX_CREDENTIALS) throw new AppError('E6006', `the submission holds more than ${MAX_CREDENTIALS} credentials`);

  let identity: {card: CardTypeKey; code: string; claims: Map<string, string>; vc: Record<string, unknown>} | null = null;
  const addresses: string[] = [];
  const vcIds: string[] = [];
  const claimNames: string[] = [];
  const holders = new Set<string>();

  for (const {index: i, vc} of merged) {
    vcIds.push(vc.id as string);
    const assertion = vc.assertion;
    const code = assertion && typeof assertion === 'object' ? (assertion as Record<string, unknown>).code : undefined;
    if (typeof code !== 'string' || !Object.prototype.hasOwnProperty.call(CREDENTIAL_TYPES, code)) {
      throw new AppError('E6005', `unknown credential type '${String(code)}'. Known: ${Object.keys(CREDENTIAL_TYPES).join(', ')}.`);
    }
    const subject = vc.credentialSubject as Record<string, unknown> | undefined;
    if (typeof subject?.id === 'string') holders.add(subject.id);
    const claims = claimsOf(vc, i);
    claimNames.push(`${code}: ${[...claims.keys()].sort().join('+')}`);
    const row = CREDENTIAL_TYPES[code];
    if (row.role === 'identity') {
      if (identity !== null) throw new AppError('E6006', `two identity credentials (${identity.code}, ${code})`);
      identity = {card: row.card, code, claims, vc};
    } else {
      const a = claims.get('address');
      if (a !== undefined) addresses.push(a);
    }
  }
  if (identity === null) throw new AppError('E6006', 'the submission holds no identity credential');
  if (holders.size > 1) throw new AppError('E6006', 'the credentials name more than one holder');
  if (identity.card !== expected) throw new CardMismatchError(expected, identity.card, identity.code);

  const name = identity.claims.get('name');
  const birth = identity.claims.get('birth');
  const spec = {provider: identity.code};
  if (name === undefined || name.trim() === '') throw new AppError('E6006', `${spec.provider}: required field 'name' is missing`);
  if (birth === undefined || birth.trim() === '') throw new AppError('E6006', `${spec.provider}: required field 'birth' is missing`);
  if (!isRealDate(birth)) throw new AppError('E6006', `${spec.provider}: 'birth' is not a YYYYMMDD date`);
  if (utf8Encode(name).length > NAME_MAX) throw new AppError('E6006', `${spec.provider}: 'name' is longer than the circuit's ${NAME_MAX} bytes`);

  // An address-update credential is newer than the address printed on the card.
  const distinct = Array.from(new Set(addresses));
  if (distinct.length > 1) throw new AppError('E6006', 'two address updates disagree');
  let address = identity.claims.get('address');
  if (distinct.length === 1) address = distinct[0];
  if (address !== undefined && utf8Encode(address).length > ADDRESS_MAX) {
    throw new AppError('E6006', `${spec.provider}: 'address' is longer than the circuit's ${ADDRESS_MAX} bytes`);
  }
  const rrn = identity.claims.get('ihidnum');
  if (rrn !== undefined && !RRN_RE.test(rrn)) throw new AppError('E6006', `${spec.provider}: the registration number is not 13 digits`);
  if (ci !== undefined && !isCiText(ci)) throw new AppError('E6006', `${spec.provider}: the CI is not 88 base64 characters`);
  // The circuits' ci input, from the first material this environment accepts
  // that the ID carries (domain/ciSlot.ts). An ID that carries none of them is
  // still stored, without a ci source: it can be shown, and it cannot prove
  // until it is imported again with one (the proof screen says so). A value
  // that is there but does not fit is refused.
  const slotFields = {name, birth, ...(rrn !== undefined && {rrn}), ...(ci !== undefined && {ci})};
  let slotSource: string | undefined;
  if (presentMaterial(ciSlotPrecedence, slotFields) !== undefined) {
    try {
      slotSource = selectCiSlot(ciSlotPrecedence, slotFields).source;
    } catch (err) {
      if (err instanceof CiSlotError) throw new AppError('E6006', `${spec.provider}: ${err.message}`);
      throw err;
    }
  }
  const photo = identity.claims.get('dlphotoimage');
  if (photo !== undefined && photo.length > PHOTO_MAX_CHARS) throw new AppError('E6006', `${spec.provider}: the photo is larger than ${PHOTO_MAX_CHARS} characters`);

  const fields: Record<string, string> = {name, birth};
  if (address !== undefined && address.trim() !== '') fields.address = address;
  if (rrn !== undefined) fields.rrn = rrn;
  if (slotSource !== undefined) fields.ciSource = slotSource;
  // CI is kept only when it is the material; otherwise the phone does not need it.
  if (slotSource === 'ci' && ci !== undefined) fields.ci = ci;
  if (photo !== undefined && photo !== '') fields.photo = photo;
  const holder = [...holders][0];
  if (holder !== undefined) fields.holderDid = holder;
  const issuer = identity.vc.issuer;
  const issuerId = issuer && typeof issuer === 'object' ? (issuer as Record<string, unknown>).id : undefined;
  if (typeof issuerId === 'string') fields.issuerDid = issuerId;
  fields.credentialType = identity.code;
  if (typeof identity.vc.issuanceDate === 'string') fields.issuanceDate = identity.vc.issuanceDate;
  if (typeof identity.vc.expirationDate === 'string') fields.expirationDate = identity.vc.expirationDate;

  return {card: {type: identity.card, importedAt: now.toISOString(), fields}, vcIds, claimNames};
}
