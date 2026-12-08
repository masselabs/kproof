/**
 * The phone identity verification statement the KProof server signs, and what
 * the app decides from it. No network and no storage here
 * (services/identityVerification.ts does those).
 *
 * Statement (JSON; the server signs its canonical form: keys sorted, compact):
 *
 *   { v: 1, keyId, material, name, birth, nationality, issuedAt, expiresAt }
 *
 *   material   64 hex characters (32 bytes), the person's one-per-person value
 *   name       the verified name (at most 64 bytes after NFC, no controls)
 *   birth      YYYYMMDD
 *   issuedAt / expiresAt   both an ISO 8601 UTC time as Date#toISOString
 *              writes it, or both whole Unix seconds; nothing else
 *
 * Status is read against the device clock: valid while now < expiresAt, so a
 * statement whose expiresAt is exactly now is expired.
 *
 * No message thrown from here carries a field value.
 */
import {isRealDate} from '../services/importCard';
import {nameBytes} from './ciSlot';
import {utf8Encode} from './bytes';

export class IdentityStatementError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IdentityStatementError';
  }
}

export interface IdentityStatement {
  v: 1;
  keyId: string;
  material: string;
  name: string;
  birth: string;
  nationality: string;
  issuedAt: string | number;
  expiresAt: string | number;
}

/**
 * What the app keeps: the statement as signed, the signature (base64url r ||
 * s), and `origin`, the KProof server whose key verified it (config/env.ts
 * identity.serverOrigin). A record from another environment's server, or one
 * stored before origins were kept (no `origin`), is no verification here.
 */
export interface IdentityRecord {
  statement: IdentityStatement;
  signature: string;
  origin?: string;
}

/** A bare https origin, as config/env.ts writes them. */
export const ORIGIN_RE = /^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?$/;

export type IdentityStatus = {kind: 'none'} | {kind: 'valid'; expiresAtMs: number} | {kind: 'expired'; expiresAtMs: number};

/** Exactly these keys, nothing more. */
export const STATEMENT_KEYS = ['birth', 'expiresAt', 'issuedAt', 'keyId', 'material', 'name', 'nationality', 'v'] as const;

const KEY_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const MATERIAL_RE = /^[0-9a-fA-F]{64}$/;
const NATIONALITY_RE = /^[A-Za-z_]{1,32}$/;
const SIGNATURE_RE = /^[A-Za-z0-9_-]{86}$/;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** 2100-01-01T00:00:00Z. A larger "seconds" value is a millisecond count sent by mistake. */
const MAX_UNIX_SECONDS = 4_102_444_800;
/** A statement response is a few hundred bytes; anything this size is not one. */
export const MAX_STATEMENT_TEXT = 16_384;

function own(obj: object, key: string): unknown {
  return Object.prototype.hasOwnProperty.call(obj, key) ? (obj as Record<string, unknown>)[key] : undefined;
}

type TimeShape = 'iso' | 'seconds';

function timeOf(field: string, value: unknown): {ms: number; shape: TimeShape} {
  if (typeof value === 'string') {
    if (!ISO_RE.test(value)) throw new IdentityStatementError(`${field} is not an ISO 8601 UTC time`);
    const ms = Date.parse(value);
    if (!Number.isFinite(ms) || new Date(ms).toISOString() !== value) throw new IdentityStatementError(`${field} is not a real time`);
    return {ms, shape: 'iso'};
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0 || value > MAX_UNIX_SECONDS) {
      throw new IdentityStatementError(`${field} is not whole Unix seconds before 2100`);
    }
    return {ms: value * 1000, shape: 'seconds'};
  }
  throw new IdentityStatementError(`${field} is neither a time string nor a number`);
}

/** Strict parse. A statement with any other key, type or shape is refused. */
export function parseStatement(value: unknown): IdentityStatement {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new IdentityStatementError('the statement is not an object');
  const keys = Object.keys(value).sort();
  const extra = keys.filter((k) => !(STATEMENT_KEYS as readonly string[]).includes(k));
  if (extra.length > 0) throw new IdentityStatementError(`the statement has unknown keys: ${extra.length}`);
  for (const k of STATEMENT_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(value, k)) throw new IdentityStatementError(`the statement has no ${k}`);
  }
  if (own(value, 'v') !== 1) throw new IdentityStatementError('the statement version is not 1');
  const keyId = own(value, 'keyId');
  if (typeof keyId !== 'string' || !KEY_ID_RE.test(keyId)) throw new IdentityStatementError('keyId is malformed');
  const material = own(value, 'material');
  if (typeof material !== 'string' || !MATERIAL_RE.test(material)) throw new IdentityStatementError('material is not 64 hex characters');
  const name = own(value, 'name');
  try {
    nameBytes(name);
  } catch (err) {
    throw new IdentityStatementError(`name: ${err instanceof Error ? err.message : String(err)}`);
  }
  const birth = own(value, 'birth');
  if (typeof birth !== 'string' || !isRealDate(birth)) throw new IdentityStatementError('birth is not a YYYYMMDD date');
  const nationality = own(value, 'nationality');
  if (typeof nationality !== 'string' || !NATIONALITY_RE.test(nationality)) throw new IdentityStatementError('nationality is malformed');
  const issued = timeOf('issuedAt', own(value, 'issuedAt'));
  const expires = timeOf('expiresAt', own(value, 'expiresAt'));
  if (issued.shape !== expires.shape) throw new IdentityStatementError('issuedAt and expiresAt are written differently');
  if (!(issued.ms < expires.ms)) throw new IdentityStatementError('expiresAt is not after issuedAt');
  return {
    v: 1,
    keyId,
    material,
    name: name as string,
    birth,
    nationality,
    issuedAt: own(value, 'issuedAt') as string | number,
    expiresAt: own(value, 'expiresAt') as string | number,
  };
}

/**
 * The bytes the server signed: the statement's keys in sorted order, compact
 * JSON, UTF-8. Written by hand rather than through an object, so a key never
 * passes through property assignment (`__proto__`).
 */
export function canonicalStatement(statement: IdentityStatement): string {
  return `{${STATEMENT_KEYS.map((k) => `${JSON.stringify(k)}:${JSON.stringify(statement[k])}`).join(',')}}`;
}

export function canonicalStatementBytes(statement: IdentityStatement): Uint8Array {
  return utf8Encode(canonicalStatement(statement));
}

/**
 * The statement as the server sent it: the object itself, or its canonical
 * JSON text. Text that is not already canonical is refused, since the
 * signature is over the canonical bytes.
 */
export function statementFromWire(wire: unknown): IdentityStatement {
  if (typeof wire === 'string') {
    if (wire.length > MAX_STATEMENT_TEXT) throw new IdentityStatementError('the statement text is too large');
    let parsed: unknown;
    try {
      parsed = JSON.parse(wire);
    } catch {
      throw new IdentityStatementError('the statement text is not JSON');
    }
    const statement = parseStatement(parsed);
    if (canonicalStatement(statement) !== wire) throw new IdentityStatementError('the statement text is not in canonical form');
    return statement;
  }
  return parseStatement(wire);
}

export function parseSignature(value: unknown): string {
  if (typeof value !== 'string' || !SIGNATURE_RE.test(value)) throw new IdentityStatementError('the signature is not 64 bytes of base64url');
  return value;
}

/** A stored record (from the vault). Its signature was checked before it was stored. */
export function parseIdentityRecord(value: unknown): IdentityRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new IdentityStatementError('the record is not an object');
  const extra = Object.keys(value).filter((k) => k !== 'statement' && k !== 'signature' && k !== 'origin');
  if (extra.length > 0) throw new IdentityStatementError('the record has unknown keys');
  const record: IdentityRecord = {statement: parseStatement(own(value, 'statement')), signature: parseSignature(own(value, 'signature'))};
  if (!Object.prototype.hasOwnProperty.call(value, 'origin')) return record;
  const origin = own(value, 'origin');
  if (typeof origin !== 'string' || !ORIGIN_RE.test(origin)) throw new IdentityStatementError('the record\'s origin is not an https origin');
  return {...record, origin};
}

export function expiresAtMs(statement: IdentityStatement): number {
  return timeOf('expiresAt', statement.expiresAt).ms;
}

/**
 * `origin` is this build's identity server (config/env.ts). A record verified
 * by another server, or with no origin, counts as none: it has to be done again.
 */
export function identityStatus(record: IdentityRecord | undefined, nowMs: number, origin: string): IdentityStatus {
  if (record === undefined || record.origin !== origin) return {kind: 'none'};
  const expires = expiresAtMs(record.statement);
  return nowMs < expires ? {kind: 'valid', expiresAtMs: expires} : {kind: 'expired', expiresAtMs: expires};
}

/** The same person: name equal after NFC (spaces and everything else kept), birth equal. */
export function samePerson(a: {name: string; birth: string}, b: {name: string; birth: string}): boolean {
  return a.name.normalize('NFC') === b.name.normalize('NFC') && a.birth === b.birth;
}

export type IdentityGate =
  | {kind: 'ok'; material: string; expiresAtMs: number}
  | {kind: 'needed'; status: 'none' | 'expired'}
  | {kind: 'mismatch'};

/**
 * Whether a card may prove now: a valid verification of the card's holder.
 * None or expired: verify first. Another person's: refused.
 */
export function identityGate(record: IdentityRecord | undefined, cardFields: Readonly<Record<string, string>>, nowMs: number, origin: string): IdentityGate {
  const status = identityStatus(record, nowMs, origin);
  if (status.kind !== 'valid') return {kind: 'needed', status: status.kind};
  const statement = record!.statement;
  const name = own(cardFields, 'name');
  const birth = own(cardFields, 'birth');
  // A card without a name or birth date names nobody, so it is nobody's verification.
  if (typeof name !== 'string' || typeof birth !== 'string' || !samePerson(statement, {name, birth})) return {kind: 'mismatch'};
  return {kind: 'ok', material: statement.material, expiresAtMs: status.expiresAtMs};
}

/**
 * What to prefill the verification page with: the stored cards' name and
 * birth date when every stored card names the same person; nothing when there
 * is no card or the cards disagree.
 */
export function prefillFor(cards: ReadonlyArray<{fields: Record<string, string>}>): {name: string; birth: string} | null {
  if (cards.length === 0) return null;
  const first = {name: cards[0].fields.name, birth: cards[0].fields.birth};
  if (typeof first.name !== 'string' || typeof first.birth !== 'string') return null;
  for (const c of cards) {
    if (typeof c.fields.name !== 'string' || typeof c.fields.birth !== 'string' || !samePerson(first, {name: c.fields.name, birth: c.fields.birth})) return null;
  }
  return {name: first.name.normalize('NFC'), birth: first.birth};
}
