/**
 * Circuit inputs for the three Korea Mobile ID circuits, flattened in the
 * order of each circuit's `main()` (circuits/mdl/kr-{age,ownership,region}/src/main.nr; a struct
 * is its fields in declaration order, an array its elements):
 *
 *   mdl_kr_age v8       (scope, nullifier_name_birth, condition_set, nullifier_holder,
 *                        issuer_root, valid_on, status_key,
 *                        name_entry, birth_entry, conditions[16][12],
 *                        status_key_x, status_key_y, status)
 *   mdl_kr_ownership v5 (scope, nullifier_name_birth, disclose_flags, owner_commit,
 *                        nullifier_holder, issuer_root, valid_on, status_key,
 *                        name_entry, birth_entry, telno[16], sex,
 *                        status_key_x, status_key_y, status)
 *   mdl_kr_region v7    (scope, nullifier_name_birth, region_set, nullifier_holder,
 *                        issuer_root, valid_on, status_key,
 *                        name_entry, birth_entry, address_entry,
 *                        level, with_dong, with_complex, with_building, regions[16][32],
 *                        status_key_x, status_key_y, status, address_status)
 *
 *   SignedEntry<MAX> = text[MAX], len, signature[64], key_x[32], key_y[32],
 *                      key_index, key_path[8], subject_at, holder_len, value_len,
 *                      expiry_at, id_at, id_len
 *   StatusStatement  = not_before, not_after, signature[64]
 *
 * The nullifiers (kr-issuer-sig/src/lib.nr; the reference is
 * circuits/mdl/scripts/signed-entries.mjs):
 *   scope      = keccak256(utf8(request scope))
 *   name_birth = keccak256(keccak256("kproof/nullifier/name-birth/v1" || name64 || birth8) || scope)
 *   holder     = keccak256(keccak256("kproof/nullifier/holder-did/v1" || holder96) || scope)
 * name64 / holder96 are the signed bytes zero padded. Both are public inputs
 * the circuit recomputes from the signed entries and asserts.
 *
 * KProof answers ownership requests anonymously: disclose_flags = 0,
 * owner_commit = 32 zero bytes, telno and sex zero (no signed entry carries
 * them, and nothing is disclosed).
 */
import {keccak_256} from '@noble/hashes/sha3';
import {concatBytes, utf8Encode} from './bytes';
import {MAX_REGIONS, conditionSetBytes, conditionSetHash, regionSetBytes, regionSetHash} from '@kproof/sdk';
import type {RequestInputs} from './request';
import {ENTRY_MAX, HOLDER_MAX, VALUE_MAX, type EntryInputs} from './signedEntry';
import {ISSUER_TREE_DEPTH, type KeyPath} from './issuerTree';

export const TELNO_MAX = 16;
/** The circuit's region list: the SDK's MAX_REGIONS slots of 32 bytes. */
export const REGION_SET_MAX = MAX_REGIONS;
/** The predicates' value sizes (the same numbers as the signed-entry library's). */
export const NAME_MAX = VALUE_MAX.name;
export const BIRTH_LEN = VALUE_MAX.birth;
export const ADDRESS_MAX = VALUE_MAX.address;

const NAME_BIRTH_LABEL = utf8Encode('kproof/nullifier/name-birth/v1');
const HOLDER_LABEL = utf8Encode('kproof/nullifier/holder-did/v1');

/** One entry ready for the circuit: what the text holds and where its key sits in the issuer tree. */
export interface ProvingEntry {
  entry: EntryInputs;
  key: KeyPath;
}

/** One credential's status statement, as the circuit takes it. */
export interface ProvingStatus {
  notBefore: number;
  notAfter: number;
  /** r || s, s low. */
  signature: Uint8Array;
}

/** Everything a proof needs besides the request. */
export interface ProofMaterial {
  name: ProvingEntry;
  birth: ProvingEntry;
  /** The newest address entry; region only. */
  address?: ProvingEntry;
  issuerRoot: bigint;
  /** YYYYMMDD (KST) as an integer: the day the proof claims to be made on. */
  validOn: number;
  statusKeyX: Uint8Array;
  statusKeyY: Uint8Array;
  /** Poseidon2([2, x_hi, x_lo, y_hi, y_lo]) of the status key. */
  statusKey: bigint;
  /** The statement for the credential of the name and birth entries. */
  status: ProvingStatus;
  /** The statement for the address entry's credential (the same one when the ids are equal); region only. */
  addressStatus?: ProvingStatus;
}

function pad(what: string, bytes: Uint8Array, total: number): Uint8Array {
  if (bytes.length > total) throw new Error(`${what} is ${bytes.length} bytes; the circuit takes at most ${total}`);
  const out = new Uint8Array(total);
  out.set(bytes, 0);
  return out;
}

function dec(bytes: Uint8Array): string[] {
  return Array.from(bytes, (b) => b.toString());
}

function u32(n: number, what: string): string {
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) throw new Error(`${what} is not a u32`);
  return String(n);
}

export function scopeHash(scope: string): Uint8Array {
  return keccak_256(utf8Encode(scope));
}

export function nameBirthNullifier(name: Uint8Array, birth: Uint8Array, scope: Uint8Array): Uint8Array {
  if (birth.length !== BIRTH_LEN) throw new Error(`birth is ${birth.length} bytes, not ${BIRTH_LEN}`);
  const material = keccak_256(concatBytes([NAME_BIRTH_LABEL, pad('name', name, NAME_MAX), birth]));
  return keccak_256(concatBytes([material, scope]));
}

export function holderNullifier(holder: Uint8Array, scope: Uint8Array): Uint8Array {
  const material = keccak_256(concatBytes([HOLDER_LABEL, pad('holder', holder, HOLDER_MAX)]));
  return keccak_256(concatBytes([material, scope]));
}

/** The scope hash and the two nullifiers a proof for `scope` carries. */
export function publicParts(material: ProofMaterial, scope: string): {scope: Uint8Array; nullifierNameBirth: Uint8Array; nullifierHolder: Uint8Array} {
  const s = scopeHash(scope);
  return {
    scope: s,
    nullifierNameBirth: nameBirthNullifier(material.name.entry.value, material.birth.entry.value, s),
    nullifierHolder: holderNullifier(material.name.entry.holder, s),
  };
}

function entryFlat(p: ProvingEntry, max: number, what: string): string[] {
  const e = p.entry;
  if (e.signature.length !== 64 || e.keyX.length !== 32 || e.keyY.length !== 32) throw new Error(`${what}: signature or key has the wrong length`);
  if (p.key.path.length !== ISSUER_TREE_DEPTH) throw new Error(`${what}: the key path has ${p.key.path.length} siblings, not ${ISSUER_TREE_DEPTH}`);
  return [
    ...dec(pad(`${what} text`, e.text, max)),
    u32(e.len, `${what} len`),
    ...dec(e.signature),
    ...dec(e.keyX),
    ...dec(e.keyY),
    u32(p.key.index, `${what} key index`),
    ...p.key.path.map((f) => f.toString()),
    u32(e.subjectAt, `${what} subject offset`),
    u32(e.holderLen, `${what} holder length`),
    u32(e.valueLen, `${what} value length`),
    u32(e.expiryAt, `${what} expiry offset`),
    u32(e.idAt, `${what} id offset`),
    u32(e.idLen, `${what} id length`),
  ];
}

function statusFlat(s: ProvingStatus, what: string): string[] {
  if (s.signature.length !== 64) throw new Error(`${what}: the signature is not 64 bytes`);
  return [u32(s.notBefore, `${what} not_before`), u32(s.notAfter, `${what} not_after`), ...dec(s.signature)];
}

/** The flat input array for `generateNoirProof`. */
export function buildCircuitInputs(material: ProofMaterial, request: RequestInputs): string[] {
  if (material.name.entry.type !== 'name' || material.birth.entry.type !== 'birth') throw new Error('the name and birth entries are not a name and a birth claim');
  const pub = publicParts(material, request.scope);
  const tail = [material.issuerRoot.toString(), u32(material.validOn, 'valid_on'), material.statusKey.toString()];
  const entries = [...entryFlat(material.name, ENTRY_MAX.name, 'name entry'), ...entryFlat(material.birth, ENTRY_MAX.birth, 'birth entry')];
  const statusKey = [...dec(pad('status key x', material.statusKeyX, 32)), ...dec(pad('status key y', material.statusKeyY, 32))];
  switch (request.circuitId) {
    case 'mdl_kr_ownership':
      return [
        ...dec(pub.scope),
        ...dec(pub.nullifierNameBirth),
        '0',
        ...dec(new Uint8Array(32)),
        ...dec(pub.nullifierHolder),
        ...tail,
        ...entries,
        ...dec(new Uint8Array(TELNO_MAX)),
        '0',
        ...statusKey,
        ...statusFlat(material.status, 'status'),
      ];
    case 'mdl_kr_age':
      return [
        ...dec(pub.scope),
        ...dec(pub.nullifierNameBirth),
        ...dec(conditionSetHash(request.conditions)),
        ...dec(pub.nullifierHolder),
        ...tail,
        ...entries,
        ...dec(conditionSetBytes(request.conditions)),
        ...statusKey,
        ...statusFlat(material.status, 'status'),
      ];
    case 'mdl_kr_region': {
      if (material.address === undefined || material.addressStatus === undefined) throw new Error('the card has no address entry');
      if (material.address.entry.type !== 'address') throw new Error('the address entry is not an address claim');
      const head = request.regions[0];
      return [
        ...dec(pub.scope),
        ...dec(pub.nullifierNameBirth),
        ...dec(regionSetHash(request.regions)),
        ...dec(pub.nullifierHolder),
        ...tail,
        ...entries,
        ...entryFlat(material.address, ENTRY_MAX.address, 'address entry'),
        String(head.area.split(' ').length),
        head.dong === undefined ? '0' : '1',
        head.complex === undefined ? '0' : '1',
        head.building === undefined ? '0' : '1',
        ...dec(regionSetBytes(request.regions)),
        ...statusKey,
        ...statusFlat(material.status, 'status'),
        ...statusFlat(material.addressStatus, 'address status'),
      ];
    }
  }
}

const entryWords = (max: number) => max + 1 + 64 + 32 + 32 + 1 + ISSUER_TREE_DEPTH + 6;
const STATUS_WORDS = 2 + 64;
const PUBLIC_HEAD = 32 + 32 + 32 + 32 + 1 + 1 + 1;

/** Expected flat lengths, from the `main()` signatures above (a test compares them with each circuit's ABI). */
export const FLAT_LENGTH = {
  mdl_kr_ownership: 32 + 32 + 1 + 32 + 32 + 3 + 2 * entryWords(ENTRY_MAX.name) + TELNO_MAX + 1 + 64 + STATUS_WORDS,
  mdl_kr_age: PUBLIC_HEAD + 2 * entryWords(ENTRY_MAX.name) + 16 * 12 + 64 + STATUS_WORDS,
  mdl_kr_region: PUBLIC_HEAD + 2 * entryWords(ENTRY_MAX.name) + entryWords(ENTRY_MAX.address) + 4 + REGION_SET_MAX * 32 + 64 + 2 * STATUS_WORDS,
} as const;
