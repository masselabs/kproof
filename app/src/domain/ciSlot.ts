/**
 * The value that goes into the circuits' private 88-byte `ci` input, from
 * which every mdl_kr_* circuit derives its one-per-person value:
 *
 *   nullifier = keccak(keccak(slot[88]) || keccak(utf8(scope)))
 *
 * Which material fills the slot is one rule, the same in every environment,
 * applied in this order:
 *
 *   1. the card carries a resident registration number -> `name_birth_rrn`
 *   2. otherwise the card carries CI                    -> `ci`
 *   3. neither                                          -> refused (CiSlotError)
 *
 * There is no name + birth date only material.
 *
 * Byte layout (88 bytes):
 *
 *   ci              the CI as 88 ASCII bytes (base64 of a 64-byte value:
 *                   86 characters of [A-Za-z0-9+/] then "=="). Every byte
 *                   is in 0x2B..0x7A.
 *   name_birth_rrn  [0]      0x01 (tag; never a byte a CI can hold)
 *                   [1..33)  keccak256(preimage)
 *                   [33..88) 0x00
 *                   preimage = ascii(label) || 0x00
 *                              || u8(len(name)) || utf8(NFC(name))
 *                              || ascii(birth YYYYMMDD) || ascii(rrn, 13 digits)
 *
 * Which material a card used is recorded on the card (`fields.ciSource`) at
 * import, and the proof path refuses a card whose fields now select another
 * material, so a nullifier never changes silently.
 *
 * No message thrown from here carries a field value.
 */
import {keccak_256} from '@noble/hashes/sha3';
import {concatBytes, utf8Encode} from './bytes';
import {CI_LEN, NAME_MAX} from './mdlInputs';
import {isRealDate} from '../services/importCard';

/** A card's fields cannot fill the slot. The caller decides the error code. */
export class CiSlotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CiSlotError';
  }
}

/** What the rule reads. `undefined` means absent; any other non-string is malformed. */
export interface SlotFields {
  name?: unknown;
  birth?: unknown;
  rrn?: unknown;
  ci?: unknown;
}

export interface CiSlot {
  source: CiSlotSource;
  bytes: Uint8Array;
}

const CI_RE = /^[A-Za-z0-9+/]{86}==$/;
const RRN_RE = /^\d{13}$/;
// C0 controls, DEL, C1 controls.
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;

function requireText(field: string, value: unknown): string {
  if (value === undefined) throw new CiSlotError(`${field} is missing`);
  if (typeof value !== 'string') throw new CiSlotError(`${field} is not text`);
  if (value === '') throw new CiSlotError(`${field} is empty`);
  if (value.trim() === '') throw new CiSlotError(`${field} is only whitespace`);
  return value;
}

let normalizeChecked = false;
/** An engine whose normalize() returns its input unchanged would make NFC and NFD names hash differently. */
function assertEngineNormalizes(): void {
  if (normalizeChecked) return;
  // U+1112 U+1161 U+11AB (decomposed) composes to U+D55C.
  if ('한'.normalize('NFC') !== '한') {
    throw new CiSlotError('this JavaScript engine does not apply Unicode NFC normalization');
  }
  normalizeChecked = true;
}

export function nameBytes(value: unknown): Uint8Array {
  const name = requireText('name', value);
  if (CONTROL_RE.test(name)) throw new CiSlotError('name contains a control character');
  for (const ch of name) {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0xd800 && cp <= 0xdfff) throw new CiSlotError('name contains a lone surrogate');
  }
  assertEngineNormalizes();
  const bytes = utf8Encode(name.normalize('NFC'));
  if (bytes.length > NAME_MAX) throw new CiSlotError(`name is ${bytes.length} bytes after NFC; at most ${NAME_MAX}`);
  return bytes;
}

function birthText(value: unknown): string {
  const birth = requireText('birth', value);
  if (!isRealDate(birth)) throw new CiSlotError('birth is not a YYYYMMDD date');
  return birth;
}

/**
 * 13 ASCII digits whose first six equal the birth date's YYMMDD. The check
 * digit is NOT validated: numbers assigned since October 2020 end in random
 * digits, and the format of the test environment's virtual numbers is unknown.
 */
function rrnText(value: unknown, birth: string): string {
  const rrn = requireText('rrn', value);
  if (!RRN_RE.test(rrn)) throw new CiSlotError('rrn is not 13 digits');
  if (rrn.slice(0, 6) !== birth.slice(2, 8)) throw new CiSlotError('rrn does not start with the birth date (YYMMDD)');
  return rrn;
}

function ascii(text: string): Uint8Array {
  return utf8Encode(text);
}

function encodeNameBirthRrn(fields: SlotFields): Uint8Array {
  const name = nameBytes(fields.name);
  const birth = birthText(fields.birth);
  const rrn = rrnText(fields.rrn, birth);
  const m = CI_SLOT_MATERIALS.name_birth_rrn;
  const preimage = concatBytes([ascii(m.label), Uint8Array.of(0, name.length), name, ascii(birth), ascii(rrn)]);
  const out = new Uint8Array(CI_LEN);
  out[0] = m.tag;
  out.set(keccak_256(preimage), 1);
  return out;
}

/** The shape of a CI: 86 base64 characters then "==" (88 bytes). */
export function isCiText(value: unknown): value is string {
  return typeof value === 'string' && CI_RE.test(value);
}

function encodeCi(fields: SlotFields): Uint8Array {
  const ci = requireText('ci', fields.ci);
  if (!CI_RE.test(ci)) throw new CiSlotError(`ci is not ${CI_LEN} base64 characters ending in "=="`);
  return ascii(ci);
}

/** One row per material. `present` decides precedence; `encode` throws on a malformed value. */
export const CI_SLOT_MATERIALS = {
  name_birth_rrn: {
    tag: 0x01,
    label: 'kproof:ci-slot:name-birth-rrn:v1',
    present: (f: SlotFields) => f.rrn !== undefined,
    encode: encodeNameBirthRrn,
  },
  ci: {
    tag: null,
    label: null,
    present: (f: SlotFields) => f.ci !== undefined,
    encode: encodeCi,
  },
} as const;

export type CiSlotSource = keyof typeof CI_SLOT_MATERIALS;

/** First present material wins. A present but malformed value is an error, never a step to the next row. */
export const CI_SLOT_PRECEDENCE: readonly CiSlotSource[] = ['name_birth_rrn', 'ci'];

export function isCiSlotSource(value: unknown): value is CiSlotSource {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(CI_SLOT_MATERIALS, value);
}

/** Applies the rule to fields from an import. */
export function selectCiSlot(fields: SlotFields): CiSlot {
  for (const source of CI_SLOT_PRECEDENCE) {
    const material = CI_SLOT_MATERIALS[source];
    if (material.present(fields)) return {source, bytes: material.encode(fields)};
  }
  throw new CiSlotError('the card carries neither a resident registration number nor CI');
}

/** The slot for a stored card: the recorded material must be known and must be what the fields select now. */
export function ciSlotOfCard(fields: Record<string, string>): CiSlot {
  const recorded = Object.prototype.hasOwnProperty.call(fields, 'ciSource') ? fields.ciSource : undefined;
  if (!isCiSlotSource(recorded)) {
    throw new CiSlotError(`the card records ci source '${String(recorded)}'. Known: ${Object.keys(CI_SLOT_MATERIALS).join(', ')}.`);
  }
  const slot = selectCiSlot(fields);
  if (slot.source !== recorded) throw new CiSlotError(`the card records ${recorded} but its fields select ${slot.source}`);
  return slot;
}

/**
 * For the Request screen's "can this card answer?" check only: undefined when
 * the card cannot fill the slot, so the screen explains it before the person
 * approves. Approving goes through ciSlotOfCard and reports the reason (E2005).
 */
export function ciSlotForCheck(fields: Record<string, string>): Uint8Array | undefined {
  try {
    return ciSlotOfCard(fields).bytes;
  } catch (err) {
    if (err instanceof CiSlotError) return undefined;
    throw err;
  }
}
