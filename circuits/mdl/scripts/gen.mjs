#!/usr/bin/env node
// Generate Prover.toml for mdl_kr_ownership / mdl_kr_age / mdl_kr_region
// from an mobile ID answer. Writes Prover.toml directly into the
// matching circuit directory.
//
// Usage:
//   node scripts/gen.mjs --circuit ownership [options]
//   node scripts/gen.mjs --circuit age       [options]
//   node scripts/gen.mjs --circuit region    [options]
//
// Options:
//   --input <id-answer.json>  use a real mobile ID answer (else demo)
//   --scope <STR>                 default "openstoa:login:v1"
//   --signal-hash-hex <0x...>     INERT in v4 — accepted but value is dropped.
//                                 Used by D1 re-login determinism test to prove
//                                 that nullifier is independent of signal_hash.
//   --flags 0x0F                  ownership: disclose_flags
//   --conditions "<c>;<c>;..."    age (v7): the service's conditions, in order, each
//                                 range:<digits>:<from>:<to>:<group> or
//                                 set:<digits>:<d>.<d>...:<group>
//                                 <digits> is an 8-character pattern over YYYYMMDD
//                                 with '_' for a position not selected (`____MMDD`,
//                                 `___Y____`), or one of YYYYMMDD YYYY MMDD MM DD.
//                                 from/to are the digits as written ("0130").
//                                 Default "range:YYYYMMDD:19850101:19851231:0".
//   --conditions-raw "<kind>,<mask>,<group>,<reserved>,<from>,<to>;..."
//                                 age: slots as raw numbers, unchecked (malformed
//                                 cases); a slot "0,0,0,0,0,0" is an unused one
//   --corrupt-set                 age: randomize the public condition_set
//   --regions "<area>[:<dong>[:<complex>[:<building>]]];..."  region: the
//                                 service's list, e.g.
//                                 "경기도 성남시 분당구:가상동;서울특별시 강남구:역삼동",
//                                 "경기도;서울특별시" (default "경기도"),
//                                 "경기도 성남시 분당구:가상동:가상마을 아파트:101동",
//                                 or "경기도 가상군 가상읍::가상아파트" (no dong).
//                                 An empty part is a part the entry does not name.
//   --region "경기도"             region: one area (same as --regions with one entry)
//   --level N / --with-dong 0|1 / --with-complex 0|1 / --with-building 0|1
//                                 region: override what the prover claims
//                                 (default: derived from the list) — negative tests
//   --prover-regions "..."        region: a different list in the private input than
//                                 the one committed publicly — negative tests
//   --corrupt-set                 region / age: randomize the public set hash
//   --address-override <STR>      replace demo address (test leading space / empty)
//   --out-dir <DIR>               write Prover.toml there (default: the circuit's directory)
//
// Negative-test overrides (produce intentionally invalid Prover.toml):
//   --corrupt-nullifier           randomize nullifier_value
//   --corrupt-owner-commit        randomize owner_commit (ownership only)
//   --anon-with-nonzero           ownership flags=0 + nonzero owner_commit
//   --nonanon-with-zero           ownership flags!=0 + zero owner_commit
//   --corrupt-birth               mutate output birth_date after derivation
//   --corrupt-address             mutate output address after derivation
//   --birth-nondigit              age: put a non-digit in birth_date after derivation
//   --corrupt-scope               randomize public scope (mismatch)
//   --corrupt-ci                  mutate ci bytes (different user)
//
// NOTE (v4 — HS256 path dormant):
//   --corrupt-integrity and --corrupt-signal-hash are accepted as INERT flags
//   (parsed but not emitted into Prover.toml) because signal_hash and
//   cx_integrity_root have been commented out of the v4 circuits pending the issuer HMAC secret
//   RP registration. Keep the flags to avoid breaking existing invocations.
//
// TODO(HS256): Re-enable --corrupt-integrity / --corrupt-signal-hash emission
// when the issuer HMAC secret is provisioned (RP shared secret.

import sha3 from 'js-sha3';
const { keccak256 } = sha3;
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { argv, exit } from 'node:process';
import { randomBytes } from 'node:crypto';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MDL_DIR = dirname(__dirname);  // circuits/mdl
const CIRCUITS_ROOT = dirname(MDL_DIR);  // circuits/

// ───────────────────────────────────────────────
// CLI args (supports boolean flags + `--key value` pairs)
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

const CIRCUIT = typeof args['circuit'] === 'string' ? args['circuit'] : null;
if (!['ownership', 'age', 'region'].includes(CIRCUIT)) {
  console.error('--circuit must be one of: ownership, age, region');
  exit(2);
}

const FLAGS_HEX   = typeof args['flags'] === 'string' ? args['flags'] : '0x0F';
const SCOPE_STR   = typeof args['scope'] === 'string' ? args['scope'] : 'openstoa:login:v1';
const REGIONS_ARG = typeof args['regions'] === 'string' ? args['regions']
  : (typeof args['region'] === 'string' ? args['region'] : '경기도');
const PROVER_REGIONS_ARG = typeof args['prover-regions'] === 'string' ? args['prover-regions'] : null;
const LEVEL_OVERRIDE = typeof args['level'] === 'string' ? parseInt(args['level'], 10) : null;
const WITH_DONG_OVERRIDE = typeof args['with-dong'] === 'string' ? args['with-dong'] === '1' : null;
const WITH_COMPLEX_OVERRIDE = typeof args['with-complex'] === 'string' ? args['with-complex'] === '1' : null;
const WITH_BUILDING_OVERRIDE = typeof args['with-building'] === 'string' ? args['with-building'] === '1' : null;
const CORRUPT_SET = args['corrupt-set'] === true;
const CONDITIONS_ARG = typeof args['conditions'] === 'string' ? args['conditions'] : 'range:YYYYMMDD:19850101:19851231:0';
const CONDITIONS_RAW = typeof args['conditions-raw'] === 'string' ? args['conditions-raw'] : null;

// INERT in v4 — accepted for CLI compatibility + D1 regression guard.
// TODO(HS256): Re-enable when the issuer HMAC secret is provisioned (RP shared
// secret. Currently disabled because no off-chain HS256 verifier exists,
// so cx_integrity_root cannot anchor anything meaningfully.
// const CORRUPT_INTEGRITY   = args['corrupt-integrity']   === true;  // INERT
const SIGNAL_HASH_OVERRIDE  = typeof args['signal-hash-hex'] === 'string'
  ? args['signal-hash-hex']
  : null;
// INERT — accepted but has no effect on the generated Prover.toml in v4.
// const CORRUPT_SIGNAL_HASH = args['corrupt-signal-hash'] === true;  // INERT

const CORRUPT_NULLIFIER     = args['corrupt-nullifier']     === true;
const CORRUPT_OWNER_COMMIT  = args['corrupt-owner-commit']  === true;
const ANON_WITH_NONZERO     = args['anon-with-nonzero']     === true;
const NONANON_WITH_ZERO     = args['nonanon-with-zero']     === true;
const BIRTH_NONDIGIT        = args['birth-nondigit']        === true;
const CORRUPT_BIRTH         = args['corrupt-birth']         === true;
// Corrupt the first year digit (byte 0) of birth_date so a year condition fails.
// --corrupt-birth only mutates byte 7 (the last day digit).
const CORRUPT_BIRTH_YEAR    = args['corrupt-birth-year']    === true;
const CORRUPT_ADDRESS       = args['corrupt-address']       === true;
// Corrupt bytes in the FIRST token of address (bytes 0-8) so address_prefix no longer matches.
const CORRUPT_ADDRESS_TOKEN = args['corrupt-address-token'] === true;
const CORRUPT_SCOPE         = args['corrupt-scope']         === true;
const CORRUPT_CI            = args['corrupt-ci']            === true;
const ADDRESS_OVERRIDE      = typeof args['address-override'] === 'string'
  ? args['address-override']
  : null;
const EXPECTED_NAME_OVERRIDE  = typeof args['expected-name']  === 'string' ? args['expected-name']  : null;
const EXPECTED_BIRTH_OVERRIDE = typeof args['expected-birth'] === 'string' ? args['expected-birth'] : null;
const EXPECTED_SEX_OVERRIDE   = typeof args['expected-sex']   === 'string' ? args['expected-sex']   : null;
const EXPECTED_TELNO_OVERRIDE = typeof args['expected-telno'] === 'string' ? args['expected-telno'] : null;

// A made-up person. Never put a real person's values here: this repository is
// public. The address follows the road-name address order (Enforcement Decree
// of the Road Name Address Act, Article 6) with a fictional road, dong and
// complex, in the shape real mobile IDs carry. The birth year stays 1985: the
// age acceptance cases count from it.
const DEMO_RESPONSE = {
  ci: 'S1Byb29mIHN5bnRoZXRpYyB0ZXN0IENJIC0gbm90IGEgcmVhbCBwZXJzb24gLSAwMTIzNDU2Nzg5Li4uLi4uLg==',
  name: '홍길동',
  birth: '19850615',
  telno: '01000000000',
  sex: '',
  jti: '00000000000000000000000000000000synthetic',
  pri: 'U3ludGhldGljIHRlc3Qgb25seSAwMDAwMDAwMDAwMDA=',
  address: '경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동, 가상마을아파트)',
};

const inputPath = typeof args['input'] === 'string' ? args['input'] : null;
const answer = inputPath ? JSON.parse(readFileSync(inputPath, 'utf8')).data : { ...DEMO_RESPONSE };
if (ADDRESS_OVERRIDE !== null) {
  answer.address = ADDRESS_OVERRIDE;
}

// ───────────────────────────────────────────────
// Helpers
// ───────────────────────────────────────────────
const k256 = (bytes) => Buffer.from(keccak256.arrayBuffer(new Uint8Array(bytes)));
const padZero = (input, totalLen, encoding = 'utf8') => {
  const buf = Buffer.from(input, encoding);
  if (buf.length > totalLen) {
    throw new Error(`Input "${input}" exceeds ${totalLen} bytes (got ${buf.length})`);
  }
  return Buffer.concat([buf, Buffer.alloc(totalLen - buf.length)]);
};
const tomlArray = (bytes) => '[' + Array.from(bytes).join(', ') + ']';

// ───────────────────────────────────────────────
// Buffers (must match mdl_kr_common globals)
// ───────────────────────────────────────────────
let ci     = padZero(answer.ci,    88, 'utf8');
// TODO(HS256): Re-enable when the issuer HMAC secret is provisioned (RP shared
// secret. Currently disabled because no off-chain HS256 verifier exists,
// so cx_integrity_root cannot anchor anything meaningfully.
// const jti  = padZero(answer.jti,   40, 'utf8');
// const pri  = padZero(answer.pri,   44, 'utf8');
const name    = padZero(answer.name,  64, 'utf8');
const telno   = padZero(answer.telno, 16, 'utf8');
const sex     = answer.sex && answer.sex.length > 0 ? answer.sex.charCodeAt(0) : 0;
const birth   = padZero(answer.birth, 8,  'utf8');
const address = padZero(answer.address || '', 256, 'utf8');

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
const publicRegions = parseRegions(REGIONS_ARG);
const regionEntries = regionList(publicRegions);
const proverEntries = PROVER_REGIONS_ARG === null ? regionEntries : regionList(parseRegions(PROVER_REGIONS_ARG));
const regionLevel = LEVEL_OVERRIDE ?? publicRegions[0].area.split(' ').length;
const regionWithDong = WITH_DONG_OVERRIDE ?? (publicRegions[0].dong !== null);
const regionWithComplex = WITH_COMPLEX_OVERRIDE ?? (publicRegions[0].complex !== null);
const regionWithBuilding = WITH_BUILDING_OVERRIDE ?? (publicRegions[0].building !== null);

// "Expected" overrides only affect the off-circuit owner_commit hash.
const expectedNameStr  = EXPECTED_NAME_OVERRIDE  ?? answer.name;
const expectedBirthStr = EXPECTED_BIRTH_OVERRIDE ?? answer.birth;
const expectedSexStr   = EXPECTED_SEX_OVERRIDE   ?? (answer.sex ?? '');
const expectedTelnoStr = EXPECTED_TELNO_OVERRIDE ?? answer.telno;
const expected_name_buf  = padZero(expectedNameStr,  64, 'utf8');
const expected_birth_buf = padZero(expectedBirthStr, 8,  'utf8');
const expected_telno_buf = padZero(expectedTelnoStr, 16, 'utf8');
const expected_sex_byte  = expectedSexStr && expectedSexStr.length > 0
  ? expectedSexStr.charCodeAt(0)
  : 0;

// ───────────────────────────────────────────────
// v4 nullifier: keccak(keccak(ci) || scope)
// Matches mdl_kr_common::verify_nullifier and the OIDC circuit formula.
// ───────────────────────────────────────────────

// --corrupt-ci: mutate a ci byte BEFORE nullifier derivation so the
// circuit's recomputed keccak(ci) disagrees with nullifier_value.
if (CORRUPT_CI) {
  ci = Buffer.from(ci);
  ci[0] = ci[0] === 0x41 ? 0x42 : 0x41;
}

const ci_hash = k256(ci);
let scope = k256(Buffer.from(SCOPE_STR, 'utf8'));

// --signal-hash-hex is INERT in v4 (accepted for D1 regression guard,
// not emitted). Log it so callers can see it was received.
if (SIGNAL_HASH_OVERRIDE !== null) {
  const shBuf = Buffer.from(SIGNAL_HASH_OVERRIDE.replace(/^0x/, ''), 'hex');
  if (shBuf.length !== 32) {
    throw new Error(`signal_hash must be 32 bytes, got ${shBuf.length}`);
  }
  // NOTE: value intentionally unused — v4 nullifier does not use signal_hash.
}

let nullifier_value = k256(Buffer.concat([ci_hash, scope]));
if (CORRUPT_NULLIFIER) nullifier_value = randomBytes(32);

// --corrupt-scope: mutate the *published* scope after nullifier derivation.
if (CORRUPT_SCOPE) scope = randomBytes(32);

let region_set = k256(Buffer.concat(regionEntries));
if (CORRUPT_SET) region_set = randomBytes(32);

// Age conditions (v7), exactly as the SDK encodes them: 16 slots of 12 bytes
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
const conditionSlots = CONDITIONS_RAW !== null ? parseRawConditions(CONDITIONS_RAW) : parseConditions(CONDITIONS_ARG);
if (conditionSlots.length > 16) throw new Error(`at most 16 conditions, got ${conditionSlots.length}`);
while (conditionSlots.length < 16) conditionSlots.push(Buffer.alloc(12));
let condition_set = k256(Buffer.concat(conditionSlots));
if (CORRUPT_SET) condition_set = randomBytes(32);

const disclose_flags = parseInt(FLAGS_HEX, 16);
// owner_commit computed OFF-CIRCUIT from expected values.
// Buffer layout (89 bytes): name(64) || telno(16) || birth(8) || sex(1).
const owner_buf = Buffer.alloc(89);
if (disclose_flags & 0x01) expected_name_buf.copy(owner_buf, 0);
if (disclose_flags & 0x08) expected_telno_buf.copy(owner_buf, 64);
if (disclose_flags & 0x02) expected_birth_buf.copy(owner_buf, 80);
if (disclose_flags & 0x04) owner_buf[88] = expected_sex_byte;

let owner_commit;
if (disclose_flags === 0) {
  owner_commit = Buffer.alloc(32);
} else {
  owner_commit = k256(Buffer.concat([Buffer.from([disclose_flags]), owner_buf]));
}
if (CORRUPT_OWNER_COMMIT)   owner_commit = randomBytes(32);
if (ANON_WITH_NONZERO && disclose_flags === 0) owner_commit = randomBytes(32);
if (NONANON_WITH_ZERO && disclose_flags !== 0) owner_commit = Buffer.alloc(32);

// Mutate private inputs *after* derivation.
let outBirth   = birth;
let outAddress = address;
if (CORRUPT_BIRTH) {
  // Flips the last day digit (byte 7): 19850615 -> 19850619, still inside a
  // 1985 range, so it passes there; a range ending on the 15th refuses it.
  outBirth = Buffer.from(birth);
  outBirth[7] = outBirth[7] === 0x39 ? 0x30 : 0x39;
}
if (CORRUPT_BIRTH_YEAR) {
  // Flips the first year digit (byte 0: '1' -> '2'), so birth_year becomes
  // 2985 and a condition on the year no longer holds.
  outBirth = Buffer.from(birth);
  outBirth[0] = outBirth[0] === 0x31 ? 0x32 : 0x31; // '1' <-> '2'
}
if (CORRUPT_ADDRESS) {
  // Flips a byte deep in the address buffer (byte 200). NOTE: address_prefix
  // reads only the first whitespace-separated token (bytes 0-~15 for Korean
  // si/do), so this does NOT cause a region mismatch in v4. This flag is kept
  // for compatibility; use --corrupt-address-token for a real FAIL.
  outAddress = Buffer.from(address);
  outAddress[200] = outAddress[200] ^ 0xff;
}
if (CORRUPT_ADDRESS_TOKEN) {
  // Flips byte 0 of the address, corrupting the first character of the first
  // word that address_prefix reads. This reliably fails the region
  // assertion even after the v4 nullifier change.
  outAddress = Buffer.from(address);
  outAddress[0] = outAddress[0] ^ 0x01;
}

if (BIRTH_NONDIGIT) {
  // ':' is 0x3a, one past '9': the circuit must refuse it rather than read 10.
  outBirth = Buffer.from(outBirth);
  outBirth[6] = 0x3a;
}

// ───────────────────────────────────────────────
// Emit Prover.toml
// ───────────────────────────────────────────────
const lines = [
  `# Auto-generated by scripts/gen.mjs --circuit ${CIRCUIT} (v4)`,
  `# A made-up mobile ID holder (gen.mjs DEMO_RESPONSE), not a real person.`,
  `# v4 nullifier: keccak(keccak(ci) || scope) — signal_hash and cx_integrity_root`,
  `# are commented out (HS256 path dormant).`,
  '',
  '# ============ Public Inputs ============',
  // TODO(HS256): Re-enable signal_hash emission when the issuer HMAC secret is provisioned:
  // the RP shared secret.
  // `signal_hash       = ${tomlArray(signal_hash)}`,
  `scope             = ${tomlArray(scope)}`,
  `nullifier_value   = ${tomlArray(nullifier_value)}`,
  // TODO(HS256): Re-enable cx_integrity_root emission when the issuer registration
  // provides the RP shared secret.
  // `cx_integrity_root = ${tomlArray(cx_integrity_root)}`,
];

if (CIRCUIT === 'ownership') {
  lines.push(`disclose_flags    = ${disclose_flags}`);
  lines.push(`owner_commit      = ${tomlArray(owner_commit)}`);
} else if (CIRCUIT === 'age') {
  lines.push(`condition_set     = ${tomlArray(condition_set)}`);
} else if (CIRCUIT === 'region') {
  lines.push(`region_set        = ${tomlArray(region_set)}`);
}

lines.push('');
lines.push('# ============ Private Inputs ============');
lines.push(`ci          = ${tomlArray(ci)}`);
// TODO(HS256): Re-enable cx_jti / cx_pri emission when the issuer registration
// provides the RP shared secret.
// lines.push(`cx_jti      = ${tomlArray(jti)}`);
// lines.push(`cx_pri      = ${tomlArray(pri)}`);

if (CIRCUIT === 'ownership') {
  lines.push(`name        = ${tomlArray(name)}`);
  lines.push(`birth_date  = ${tomlArray(outBirth)}`);
  lines.push(`telno       = ${tomlArray(telno)}`);
  lines.push(`sex         = ${sex}`);
  // address not needed in v4 ownership
  // TODO(HS256): Re-enable address when derive_self_id_20 is re-enabled.
  // lines.push(`address     = ${tomlArray(outAddress)}`);
} else if (CIRCUIT === 'age') {
  lines.push(`birth_date  = ${tomlArray(outBirth)}`);
  lines.push(`conditions  = [${conditionSlots.map(tomlArray).join(', ')}]`);
  // address not needed in v4 age
  // TODO(HS256): Re-enable address when derive_self_id_20 is re-enabled.
  // lines.push(`address     = ${tomlArray(outAddress)}`);
} else if (CIRCUIT === 'region') {
  // birth_date not needed in v4 region
  // TODO(HS256): Re-enable birth_date when derive_self_id_20 is re-enabled.
  // lines.push(`birth_date  = ${tomlArray(outBirth)}`);
  lines.push(`address     = ${tomlArray(outAddress)}`);
  lines.push(`level       = ${regionLevel}`);
  lines.push(`with_dong   = ${regionWithDong}`);
  lines.push(`with_complex = ${regionWithComplex}`);
  lines.push(`with_building = ${regionWithBuilding}`);
  lines.push(`regions     = [${proverEntries.map(tomlArray).join(', ')}]`);
}

lines.push('');

// --out-dir writes Prover.toml elsewhere: computing a value must never touch
// the circuit's own Prover.toml while an acceptance run is using it.
const outDir = typeof args['out-dir'] === 'string' ? args['out-dir'] : join(MDL_DIR, `kr-${CIRCUIT}`);
if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
const outPath = join(outDir, 'Prover.toml');
writeFileSync(outPath, lines.join('\n'));

console.log('Wrote:', outPath);
console.log('  circuit          =', CIRCUIT);
console.log('  nullifier_value  = 0x' + nullifier_value.toString('hex'));
console.log('  ci_hash          = 0x' + ci_hash.toString('hex'));
console.log('  scope            = 0x' + scope.toString('hex'));
// NOTE: signal_hash is INERT in v4 — not emitted to Prover.toml.
if (SIGNAL_HASH_OVERRIDE !== null) {
  console.log('  signal_hash_hex  = (INERT in v4 — accepted but not used for nullifier)');
}
if (CIRCUIT === 'ownership') {
  console.log('  disclose_flags   = 0x' + disclose_flags.toString(16).padStart(2, '0'));
  console.log('  owner_commit     = 0x' + owner_commit.toString('hex'));
} else if (CIRCUIT === 'age') {
  console.log('  condition_set    = 0x' + condition_set.toString('hex'));
  console.log('  conditions       =', conditionSlots.filter((s) => s[0] !== 0 || s.some((b) => b !== 0)).map((s) => s.toString('hex')).join(' '));
} else if (CIRCUIT === 'region') {
  console.log('  region_set       = 0x' + region_set.toString('hex'));
  console.log('  level            =', regionLevel, ' with_dong =', regionWithDong,
    ' with_complex =', regionWithComplex, ' with_building =', regionWithBuilding);
}
