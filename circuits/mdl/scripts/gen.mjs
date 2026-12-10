#!/usr/bin/env node
// Generate Prover.toml for mdl_kr_ownership (v5) / mdl_kr_age (v8) /
// mdl_kr_region (v7): issuer-signed name, birth (and address) entries, the
// accepted-issuer-key tree, the two nullifiers, and each circuit's predicate
// inputs. Writes Prover.toml into the matching circuit directory.
//
// A made-up holder (홍길동, born 1985-06-15, 경기도 성남시 분당구 가상로 100,
// the holder DID of the library's vectors). The entries are signed with a
// throwaway test key (signed-entries.mjs); `--library-vectors` uses the
// verifier library's own signed name and birth vectors (born 1990-01-01)
// instead. Never put a real person's values here: this repository is public.
//
// Usage:
//   node scripts/gen.mjs --circuit ownership [options]
//   node scripts/gen.mjs --circuit age       [options]
//   node scripts/gen.mjs --circuit region    [options]
//
// The ID:
//   --name <STR>                  name entry value (default 홍길동)
//   --birth <STR>                 birth entry value (default 19850615; signed as given)
//   --address-override <STR>      address entry value (default the demo address)
//   --holder <DID>                holder DID of every entry
//   --entry-holder <type>=<DID>   one entry signed for another holder
//   --entry-expiration <type>=<ISO>  one entry's expirationDate
//   --expiration <ISO>            every entry's expirationDate (default 2030-12-31T23:59:59)
//   --library-vectors             name + birth entries are the library's signed vectors
//   --valid-on <YYYYMMDD>         public valid_on (default 20261210)
//   --entry-vc-id <type>=<ID>     one entry carries another credential (VC) id
//   --envelope <BYTES>            every entry's signed text without its value is exactly this
//                                 long (the issuer's desc is filled); default: the library
//                                 envelope (487). A real entry measured 866-874 (2026-12-10).
//
// Tampering with an entry after it was signed (';'-separated <type>:<kind>):
//   --tamper "birth:high-s;address:value-byte"
//     high-s           s replaced by n - s (the same signature in high form)
//     text-byte        one envelope byte (offset 10) flipped
//     value-byte       the value's first byte flipped (the predicate would read another value)
//     value-byte-last  the value's last byte flipped
//     wrong-index      key_index one lower, same path
//     index-too-large  key_index + 2^DEPTH (aliases the same leaf)
//     unaccepted-key   signed by a key that is not in the tree, with the test key's path
//     holder-len-short holder_len one shorter
//     read-past-len    a forged subject appended after len, subject_at pointing at it
//     len-extended     the same, with len stretched over it
//     value-len-short  value_len one shorter (drops the last byte)
//     value-len-over   value_len = the value buffer + 1
//     len-over-buffer  len = the text buffer + 1
//     expiry-offset    expiry_at one byte later
//     id-len-short     id_len one shorter (the id no longer ends at ","issuanceDate")
//     id-past-len      a forged ,"id":"…","issuanceDate":" appended after len, id_at pointing at it
//     as-name / as-birth / as-address   this slot holds that type's (genuinely signed) entry
//
// Credential status (the KProof server's statement per credential):
//   --status-window <nb>:<na>     the name/birth credential's window (default valid_on:valid_on)
//   --address-status-window <nb>:<na>   region: the address credential's window (default the same)
//   --status-tamper "<which>:<kind>[;...]"  which = main | address; kind =
//     other-key   signed by a key that is not the published status key
//     other-vc    a statement for another credential id
//     high-s      s replaced by n - s
//   --wrong-status-key            public status_key of another key
//
// Public inputs:
//   --scope <STR>                 default "openstoa:login:v1"
//   --corrupt-scope               randomize the public scope after deriving the nullifiers
//   --corrupt-nullifier           randomize nullifier_name_birth
//   --corrupt-holder-nullifier    randomize nullifier_holder
//   --nullifier-from <name>:<birth>  nullifier_name_birth from other values than the signed ones
//   --holder-nullifier-from <DID> nullifier_holder from another DID
//   --wrong-root                  issuer_root of a tree that does not hold the keys
//
// Predicates (unchanged from v7 age / v6 region / v4 ownership):
//   --flags 0x0F                  ownership: disclose_flags
//   --expected-name/-birth/-sex/-telno  ownership: values in the off-circuit owner_commit
//   --corrupt-owner-commit / --anon-with-nonzero / --nonanon-with-zero   ownership
//   --conditions "<c>;<c>;..."    age: range:<digits>:<from>:<to>:<group> or
//                                 set:<digits>:<d>.<d>...:<group>; <digits> is an
//                                 8-character pattern over YYYYMMDD with '_' for a
//                                 position not selected, or YYYYMMDD YYYY MMDD MM DD.
//                                 Default "range:YYYYMMDD:19850101:19851231:0".
//   --conditions-raw "<kind>,<mask>,<group>,<reserved>,<from>,<to>;..."  age, unchecked
//   --regions "<area>[:<dong>[:<complex>[:<building>]]];..."  region (default "경기도")
//   --region "경기도"             region: one area
//   --level N / --with-dong 0|1 / --with-complex 0|1 / --with-building 0|1   region overrides
//   --prover-regions "..."        region: another list in the private input
//   --corrupt-set                 age / region: randomize the public set hash
//   --out-dir <DIR>               write Prover.toml there (default: the circuit's directory)

import { writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { argv, exit } from 'node:process';
import { randomBytes } from 'node:crypto';
import {
  DEFAULT_HOLDER, DEPTH, LIBRARY_KEY, SIZES, TEST_KEY_SCALAR, VALUE_MAX, VECTORS,
  entryInputs, entryMax, entryText, entryToml, fieldHex, highS, holderNullifier, issuerTree, kec,
  lowS, nameBirthNullifier, pad, scopeHash, sigR1, signText, testKey, verifies,
  statusKeyHash, statusStatement, statusToml, TEST_STATUS_KEY_SCALAR,
} from './signed-entries.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MDL_DIR = dirname(__dirname);  // circuits/mdl

// ───────────────────────────────────────────────
// CLI args (boolean flags + `--key value` pairs)
// ───────────────────────────────────────────────
const args = {};
{
  const rest = argv.slice(2);
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = rest[i + 1];
    if (next === undefined || next.startsWith('--')) {
      args[key] = true;
    } else {
      args[key] = next;
      i++;
    }
  }
}
const str = (k, d) => (typeof args[k] === 'string' ? args[k] : d);
const flag = (k) => args[k] === true;

const CIRCUITS = { ownership: ['name', 'birth'], age: ['name', 'birth'], region: ['name', 'birth', 'address'] };
const CIRCUIT = str('circuit', null);
if (!(CIRCUIT in CIRCUITS)) {
  console.error(`--circuit must be one of: ${Object.keys(CIRCUITS).join(', ')}`);
  exit(2);
}
const ENTRIES = CIRCUITS[CIRCUIT];

// ───────────────────────────────────────────────
// The holder (made up)
// ───────────────────────────────────────────────
const DEMO = {
  name: '홍길동',
  birth: '19850615',
  telno: '01000000000',
  sex: '',
  address: '경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동, 가상마을아파트)',
};
const LIBRARY = flag('library-vectors');
if (LIBRARY && (args.name !== undefined || args.birth !== undefined || args.holder !== undefined)) {
  console.error('--library-vectors carries its own name, birth and holder; drop --name / --birth / --holder');
  exit(2);
}
const values = {
  name: str('name', DEMO.name),
  birth: str('birth', DEMO.birth),
  address: str('address-override', DEMO.address),
};
const HOLDER = str('holder', DEFAULT_HOLDER);
const EXPIRATION = str('expiration', '2030-12-31T23:59:59');
const VALID_ON = parseInt(str('valid-on', '20261210'), 10);
const SCOPE_STR = str('scope', 'openstoa:login:v1');
const ENVELOPE_BYTES = typeof args.envelope === 'string' ? parseInt(args.envelope, 10) : undefined;

const perEntry = (k) => {
  const out = {};
  if (typeof args[k] !== 'string') return out;
  const [type, ...rest] = args[k].split('=');
  if (!ENTRIES.includes(type)) throw new Error(`--${k}: '${type}' is not an entry of ${CIRCUIT} (${ENTRIES.join(', ')})`);
  out[type] = rest.join('=');
  return out;
};
const ENTRY_HOLDER = perEntry('entry-holder');
const ENTRY_EXPIRATION = perEntry('entry-expiration');
const ENTRY_VC_ID = perEntry('entry-vc-id');

const TAMPER = {};
for (const t of str('tamper', '').split(';').filter((x) => x.length > 0)) {
  const [type, kind] = t.split(':');
  if (!ENTRIES.includes(type)) throw new Error(`--tamper: '${type}' is not an entry of ${CIRCUIT} (${ENTRIES.join(', ')})`);
  (TAMPER[type] ??= []).push(kind);
}

// ───────────────────────────────────────────────
// Keys, tree, entries
// ───────────────────────────────────────────────
const TEST_KEY = testKey(TEST_KEY_SCALAR);
// Another throwaway scalar ("other-test-key-not-in-the-tree!!"): never in the tree.
const OTHER_KEY = testKey('6f746865722d746573742d6b65792d6e6f742d696e2d7468652d747265652121');
const TEST_INDEX = 9;
const LIBRARY_INDEX = 5;
const TREE = issuerTree({ [LIBRARY_INDEX]: LIBRARY_KEY, [TEST_INDEX]: TEST_KEY });

function libraryEntry(type) {
  const v = VECTORS.cases.find((c) => c.name === `${type} claim`);
  if (!v) throw new Error(`the library vectors have no '${type} claim'`);
  const { r, s } = sigR1(v.vc.proof.signatureValue);
  if (!verifies(LIBRARY_KEY, v.signedText, r, s)) throw new Error(`library vector '${v.name}' does not verify`);
  // The library's s may be high; the app proves with the low form (the same signature).
  return entryInputs(v.signedText, { key: LIBRARY_KEY, index: LIBRARY_INDEX, tree: TREE, r, s: lowS(s) });
}
function signedEntry(type, value = values[type]) {
  if (LIBRARY && (type === 'name' || type === 'birth') && value === values[type]) return libraryEntry(type);
  const text = entryText({
    type, value,
    holder: ENTRY_HOLDER[type] ?? HOLDER,
    expiration: ENTRY_EXPIRATION[type] ?? EXPIRATION,
    envelopeBytes: ENVELOPE_BYTES,
    ...(ENTRY_VC_ID[type] === undefined ? {} : { vcId: ENTRY_VC_ID[type] }),
  });
  const { r, s } = signText(TEST_KEY, text);
  return entryInputs(text, { key: TEST_KEY, index: TEST_INDEX, tree: TREE, r, s });
}

const entries = {};
for (const type of ENTRIES) entries[type] = signedEntry(type);

// The values the circuit reads, before any tampering: the nullifiers come from these.
const signedName = entries.name.value;
const signedBirth = entries.birth.value;
const signedHolder = entries.name.holder;

function tamper(type, e, kind) {
  const max = entryMax(type);
  const valueAt = e.subject_at + ',"credentialSubject":{"id":"'.length + e.holder_len
    + '","privacy":[{"type":"'.length + Buffer.byteLength(type) + '","value":"'.length;
  switch (kind) {
    case 'high-s': return { ...e, signature: Buffer.concat([e.signature.subarray(0, 32), highS(e.signature.subarray(32))]) };
    case 'text-byte': { const t = Buffer.from(e.text); t[10] ^= 1; return { ...e, text: t }; }
    case 'value-byte': { const t = Buffer.from(e.text); t[valueAt] ^= 1; return { ...e, text: t }; }
    case 'value-byte-last': { const t = Buffer.from(e.text); t[valueAt + e.value_len - 1] ^= 1; return { ...e, text: t }; }
    case 'wrong-index': return { ...e, key_index: e.key_index - 1 };
    case 'index-too-large': return { ...e, key_index: e.key_index + 2 ** DEPTH };
    case 'unaccepted-key': {
      const { r, s } = signText(OTHER_KEY, e.text.toString('utf8'));
      return { ...e, signature: Buffer.concat([r, s]), key_x: OTHER_KEY.x, key_y: OTHER_KEY.y };
    }
    case 'holder-len-short': return { ...e, holder_len: e.holder_len - 1 };
    case 'read-past-len':
    case 'len-extended': {
      const forged = Buffer.from(`,"credentialSubject":{"id":"${e.holder.toString()}","privacy":[{"type":"${type}","value":"${e.value.toString()}"}]},"expirationDate":"2099-12-31`, 'utf8');
      const text = Buffer.concat([e.text, forged]);
      if (text.length > max) throw new Error(`${kind}: ${text.length} bytes do not fit ${max}`);
      return { ...e, text, subject_at: e.len, len: kind === 'len-extended' ? text.length : e.len };
    }
    case 'value-len-short': return { ...e, value_len: e.value_len - 1 };
    case 'value-len-over': return { ...e, value_len: VALUE_MAX[type] + 1 };
    case 'len-over-buffer': return { ...e, len: max + 1 };
    case 'expiry-offset': return { ...e, expiry_at: e.expiry_at + 1 };
    case 'id-len-short': return { ...e, id_len: e.id_len - 1 };
    case 'id-past-len': {
      const forged = Buffer.from(`,"id":"forged-credential-id","issuanceDate":"`, 'utf8');
      const text = Buffer.concat([e.text, forged]);
      if (text.length > max) throw new Error(`${kind}: ${text.length} bytes do not fit ${max}`);
      return { ...e, text, id_at: e.len, id_len: 'forged-credential-id'.length };
    }
    case 'as-name': case 'as-birth': case 'as-address': {
      const other = kind.slice(3);
      const swapped = signedEntry(other, values[other]);
      if (swapped.text.length > max) throw new Error(`${kind}: ${swapped.text.length} bytes do not fit ${max}`);
      return swapped;
    }
    default: throw new Error(`Unknown tamper kind '${kind}'.`);
  }
}
for (const [type, kinds] of Object.entries(TAMPER)) {
  for (const kind of kinds) entries[type] = tamper(type, entries[type], kind);
}

// ───────────────────────────────────────────────
// Public inputs: scope, nullifiers, root, valid_on
// ───────────────────────────────────────────────
let scope = scopeHash(SCOPE_STR);
// A name or birth longer than the circuit takes has no nullifier (the circuit
// refuses the entry first); a random value stands in so the file can be written.
const fits = signedName.length <= VALUE_MAX.name && signedBirth.length <= VALUE_MAX.birth;
if (!fits) console.log('  (name or birth longer than the circuit takes: nullifier_name_birth is random)');
let nullifierNameBirth = fits ? nameBirthNullifier(signedName, signedBirth, scope) : randomBytes(32);
let nullifierHolder = holderNullifier(signedHolder, scope);
if (typeof args['nullifier-from'] === 'string') {
  const [n, b] = args['nullifier-from'].split(':');
  nullifierNameBirth = nameBirthNullifier(Buffer.from(n, 'utf8'), Buffer.from(b, 'utf8'), scope);
}
if (typeof args['holder-nullifier-from'] === 'string') {
  nullifierHolder = holderNullifier(Buffer.from(args['holder-nullifier-from'], 'utf8'), scope);
}
if (flag('corrupt-nullifier')) nullifierNameBirth = randomBytes(32);
if (flag('corrupt-holder-nullifier')) nullifierHolder = randomBytes(32);
if (flag('corrupt-scope')) scope = randomBytes(32);
const issuerRoot = flag('wrong-root') ? issuerTree({ [TEST_INDEX]: OTHER_KEY }).root : TREE.root;

// ───────────────────────────────────────────────
// Predicates
// ───────────────────────────────────────────────
const k256 = kec;
const padZero = (input, totalLen) => pad(Buffer.from(input, 'utf8'), totalLen);
const tomlArray = (bytes) => '[' + Array.from(bytes).join(', ') + ']';

// Region entries, exactly as the SDK builds them:
//   entry = keccak256(pad64(area) || pad64(dong) || pad64(complex, spaces
//   removed) || pad32(building)), a part not named all zero, sorted
//   ascending, padded with zero entries to 16; region_set = keccak256 of the 16.
const part = (v) => (v === undefined || v === '' ? null : v.normalize('NFC'));
const parseRegions = (s) => s.split(';').filter((e) => e.length > 0).map((e) => {
  const [area, dong, complex, building] = e.split(':');
  return { area: area.normalize('NFC'), dong: part(dong), complex: part(complex), building: part(building) };
});
const entryHash = (r) => k256(Buffer.concat([
  padZero(r.area, 64),
  r.dong === null ? Buffer.alloc(64) : padZero(r.dong, 64),
  r.complex === null ? Buffer.alloc(64) : padZero(r.complex.replace(/[ \t]/g, ''), 64),
  r.building === null ? Buffer.alloc(32) : padZero(r.building, 32),
]));
const regionList = (list) => {
  if (list.length < 1 || list.length > 16) throw new Error(`1 to 16 regions, got ${list.length}`);
  const hashes = list.map(entryHash).sort(Buffer.compare);
  while (hashes.length < 16) hashes.push(Buffer.alloc(32));
  return hashes;
};
const REGIONS_ARG = str('regions', str('region', '경기도'));
const PROVER_REGIONS_ARG = str('prover-regions', null);
const publicRegions = parseRegions(REGIONS_ARG);
const regionEntries = regionList(publicRegions);
const proverEntries = PROVER_REGIONS_ARG === null ? regionEntries : regionList(parseRegions(PROVER_REGIONS_ARG));
const ovr = (k) => (typeof args[k] === 'string' ? args[k] === '1' : null);
const regionLevel = typeof args.level === 'string' ? parseInt(args.level, 10) : publicRegions[0].area.split(' ').length;
const regionWithDong = ovr('with-dong') ?? (publicRegions[0].dong !== null);
const regionWithComplex = ovr('with-complex') ?? (publicRegions[0].complex !== null);
const regionWithBuilding = ovr('with-building') ?? (publicRegions[0].building !== null);
let region_set = k256(Buffer.concat(regionEntries));
if (flag('corrupt-set')) region_set = randomBytes(32);

// Age conditions, exactly as the SDK encodes them: 16 slots of 12 bytes
// [kind, mask, group, 0, from u32 BE, to u32 BE], used ones first in the
// order given, the rest zero; condition_set = keccak256 of the 192 bytes.
const DIGIT_PATTERNS = { YYYYMMDD: 'YYYYMMDD', YYYY: 'YYYY____', MMDD: '____MMDD', MM: '____MM__', DD: '______DD' };
const maskOf = (pattern) => {
  const p = pattern.length === 8 ? pattern : DIGIT_PATTERNS[pattern];
  if (p === undefined) throw new Error(`Unknown digits '${pattern}'. Known: ${Object.keys(DIGIT_PATTERNS).join(', ')} or an 8-character pattern with '_'.`);
  let mask = 0;
  for (let i = 0; i < 8; i++) if (p[i] !== '_') mask |= 1 << i;
  return mask;
};
const slotOf = (kind, mask, group, reserved, from, to) => {
  const s = Buffer.alloc(12);
  s[0] = kind; s[1] = mask; s[2] = group; s[3] = reserved;
  s.writeUInt32BE(from >>> 0, 4); s.writeUInt32BE(to >>> 0, 8);
  return s;
};
const parseConditions = (spec) => spec.split(';').filter((c) => c.length > 0).map((c) => {
  const [kind, digits, a, b, g] = c.split(':');
  if (kind === 'range') return slotOf(1, maskOf(digits), parseInt(g, 10), 0, parseInt(a, 10), parseInt(b, 10));
  if (kind === 'set') {
    const bitmap = a.split('.').reduce((m, d) => m | (1 << parseInt(d, 10)), 0);
    return slotOf(2, maskOf(digits), parseInt(b, 10), 0, bitmap, 0);
  }
  throw new Error(`Unknown condition kind '${kind}'. Known: range, set.`);
});
const parseRawConditions = (spec) => spec.split(';').filter((c) => c.length > 0).map((c) => {
  const n = c.split(',').map((x) => Number(x));
  if (n.length !== 6 || n.some((x) => !Number.isInteger(x) || x < 0)) throw new Error(`raw condition '${c}' is not six whole numbers`);
  return slotOf(n[0], n[1], n[2], n[3], n[4], n[5]);
});
const conditionSlots = typeof args['conditions-raw'] === 'string'
  ? parseRawConditions(args['conditions-raw'])
  : parseConditions(str('conditions', 'range:YYYYMMDD:19850101:19851231:0'));
if (conditionSlots.length > 16) throw new Error(`at most 16 conditions, got ${conditionSlots.length}`);
while (conditionSlots.length < 16) conditionSlots.push(Buffer.alloc(12));
let condition_set = k256(Buffer.concat(conditionSlots));
if (flag('corrupt-set')) condition_set = randomBytes(32);

// Ownership: owner_commit computed OFF-CIRCUIT from the expected values.
// Buffer layout (89 bytes): name(64) || telno(16) || birth(8) || sex(1).
const disclose_flags = parseInt(str('flags', '0x0F'), 16);
const expectedName = str('expected-name', signedName.toString('utf8'));
const expectedBirth = str('expected-birth', signedBirth.toString('utf8'));
const expectedSex = str('expected-sex', DEMO.sex);
const expectedTelno = str('expected-telno', DEMO.telno);
const owner_buf = Buffer.alloc(89);
const OWNERSHIP = CIRCUIT === 'ownership';
if (OWNERSHIP && disclose_flags & 0x01) padZero(expectedName, 64).copy(owner_buf, 0);
if (disclose_flags & 0x08) padZero(expectedTelno, 16).copy(owner_buf, 64);
if (disclose_flags & 0x02) padZero(expectedBirth, 8).copy(owner_buf, 80);
if (disclose_flags & 0x04) owner_buf[88] = expectedSex.length > 0 ? expectedSex.charCodeAt(0) : 0;
let owner_commit = disclose_flags === 0
  ? Buffer.alloc(32)
  : k256(Buffer.concat([Buffer.from([disclose_flags]), owner_buf]));
if (flag('corrupt-owner-commit')) owner_commit = randomBytes(32);
if (flag('anon-with-nonzero') && disclose_flags === 0) owner_commit = randomBytes(32);
if (flag('nonanon-with-zero') && disclose_flags !== 0) owner_commit = Buffer.alloc(32);
const telno = padZero(DEMO.telno, 16);
const sex = DEMO.sex.length > 0 ? DEMO.sex.charCodeAt(0) : 0;

// ───────────────────────────────────────────────
// Credential status statements
// ───────────────────────────────────────────────
const STATUS_KEY = testKey(TEST_STATUS_KEY_SCALAR);
const window = (k) => {
  const w = str(k, null);
  if (w === null) return [VALID_ON, VALID_ON];
  const [a, b] = w.split(':').map((x) => parseInt(x, 10));
  return [a, b];
};
const STATUS_TAMPER = {};
for (const t of str('status-tamper', '').split(';').filter((x) => x.length > 0)) {
  const [which, kind] = t.split(':');
  if (!['main', 'address'].includes(which)) throw new Error(`--status-tamper: unknown statement '${which}'. Known: main, address.`);
  (STATUS_TAMPER[which] ??= []).push(kind);
}
function statement(which, vcId, [nb, na]) {
  let st = statusStatement(STATUS_KEY, vcId, nb, na);
  for (const kind of STATUS_TAMPER[which] ?? []) {
    if (kind === 'other-key') st = statusStatement(OTHER_KEY, vcId, nb, na);
    else if (kind === 'other-vc') st = statusStatement(STATUS_KEY, Buffer.from('a1b2c3d4-0000-4000-8000-00000000ffff'), nb, na);
    else if (kind === 'high-s') st = { ...st, signature: Buffer.concat([st.signature.subarray(0, 32), highS(st.signature.subarray(32))]) };
    else throw new Error(`Unknown status tamper kind '${kind}'. Known: other-key, other-vc, high-s.`);
  }
  return st;
}
const statusMain = statement('main', entries.name.vc_id, window('status-window'));
const statusAddress = CIRCUIT === 'region'
  ? statement('address', entries.address.vc_id, typeof args['address-status-window'] === 'string' ? window('address-status-window') : window('status-window'))
  : null;
const statusKey = flag('wrong-status-key') ? statusKeyHash(OTHER_KEY) : statusKeyHash(STATUS_KEY);
const hex32 = (b) => Array.from(b).join(', ');

// ───────────────────────────────────────────────
// Emit Prover.toml (top-level keys first, then one table per entry)
// ───────────────────────────────────────────────
const lines = [
  `# Auto-generated by scripts/gen.mjs --circuit ${CIRCUIT}`,
  `# A made-up mobile ID holder; entries signed by a throwaway test key${LIBRARY ? ' (name and birth: the library vectors)' : ''}.`,
  '',
  '# ============ Public Inputs ============',
  `scope                = ${tomlArray(scope)}`,
  `nullifier_name_birth = ${tomlArray(nullifierNameBirth)}`,
];
if (CIRCUIT === 'ownership') {
  lines.push(`disclose_flags       = ${disclose_flags}`);
  lines.push(`owner_commit         = ${tomlArray(owner_commit)}`);
} else if (CIRCUIT === 'age') {
  lines.push(`condition_set        = ${tomlArray(condition_set)}`);
} else if (CIRCUIT === 'region') {
  lines.push(`region_set           = ${tomlArray(region_set)}`);
}
lines.push(`nullifier_holder     = ${tomlArray(nullifierHolder)}`);
lines.push(`issuer_root          = ${fieldHex(issuerRoot)}`);
lines.push(`valid_on             = ${VALID_ON}`);
lines.push(`status_key           = ${fieldHex(statusKey)}`);
lines.push('');
lines.push('# ============ Private Inputs ============');
if (CIRCUIT === 'ownership') {
  lines.push(`telno       = ${tomlArray(telno)}`);
  lines.push(`sex         = ${sex}`);
} else if (CIRCUIT === 'age') {
  lines.push(`conditions  = [${conditionSlots.map(tomlArray).join(', ')}]`);
} else if (CIRCUIT === 'region') {
  lines.push(`level       = ${regionLevel}`);
  lines.push(`with_dong   = ${regionWithDong}`);
  lines.push(`with_complex = ${regionWithComplex}`);
  lines.push(`with_building = ${regionWithBuilding}`);
  lines.push(`regions     = [${proverEntries.map(tomlArray).join(', ')}]`);
}
lines.push(`status_key_x = [${hex32(STATUS_KEY.x)}]`);
lines.push(`status_key_y = [${hex32(STATUS_KEY.y)}]`);
lines.push('');
lines.push(statusToml('status', statusMain));
lines.push('');
if (statusAddress !== null) {
  lines.push(statusToml('address_status', statusAddress));
  lines.push('');
}
for (const type of ENTRIES) {
  lines.push(entryToml(`${type}_entry`, entries[type], SIZES[type]));
  lines.push('');
}

// --out-dir writes Prover.toml elsewhere: computing a value must never touch
// the circuit's own Prover.toml while an acceptance run is using it.
const outDir = str('out-dir', join(MDL_DIR, `kr-${CIRCUIT}`));
if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
const outPath = join(outDir, 'Prover.toml');
writeFileSync(outPath, lines.join('\n'));

console.log('Wrote:', outPath);
console.log('  circuit              =', CIRCUIT);
console.log('  nullifier_name_birth = 0x' + nullifierNameBirth.toString('hex'));
console.log('  nullifier_holder     = 0x' + nullifierHolder.toString('hex'));
console.log('  issuer_root          = ' + fieldHex(issuerRoot));
console.log('  scope                = 0x' + scope.toString('hex'));
for (const type of ENTRIES) console.log(`  ${type}_entry: ${entries[type].len} bytes signed text (buffer ${SIZES[type]})`);
if (CIRCUIT === 'ownership') {
  console.log('  disclose_flags       = 0x' + disclose_flags.toString(16).padStart(2, '0'));
  console.log('  owner_commit         = 0x' + owner_commit.toString('hex'));
} else if (CIRCUIT === 'age') {
  console.log('  condition_set        = 0x' + condition_set.toString('hex'));
} else if (CIRCUIT === 'region') {
  console.log('  region_set           = 0x' + region_set.toString('hex'));
  console.log('  level                =', regionLevel, ' with_dong =', regionWithDong,
    ' with_complex =', regionWithComplex, ' with_building =', regionWithBuilding);
}
