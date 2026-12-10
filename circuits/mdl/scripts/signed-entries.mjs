// Signed ID entries for the mdl circuits' fixtures, the accepted-issuer-key
// tree, and the two nullifiers, computed the way mdl_kr_issuer_sig checks them.
//
//   node signed-entries.mjs --self-test     asserts the Poseidon2 vectors that
//                                           kr-issuer-sig/src/vectors.nr asserts
//
// Entries are serialized the way the ID's verifier library serializes them
// (keys sorted at every depth, compact JSON), on the envelope of the library's
// own vectors (app/src/domain/__tests__/fixtures/issuer-signature-vectors.json:
// invented issuer, invented holder), and signed with a throwaway P-256 key
// derived from a fixed test scalar. The serializer is checked against the
// library's vectors on load. All values are invented.
//
// Buffer sizes are read from kr-issuer-sig/src/lib.nr, the one place they live.
//
// Poseidon2 is bb.js `poseidon2Hash` (@aztec-foundation/bb.js, the version
// toolchain.env pins for bb), which equals noir-lang/poseidon's sponge that
// the circuit uses; --self-test and the library's #[test] assert the same numbers.

import {createRequire} from 'node:module';
import {createHash, createECDH, createPrivateKey, createPublicKey, sign as nodeSign, verify as nodeVerify} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const MDL_DIR = dirname(HERE);
const REPO = dirname(dirname(MDL_DIR));
const require = createRequire(join(HERE, 'package.json'));
const {keccak256} = require('js-sha3');
const {BackendType, BarretenbergSync} = await import(require.resolve('@aztec-foundation/bb.js'));

// ------------------------------------------------------------ sizes (from lib.nr)
const LIB = readFileSync(join(MDL_DIR, 'kr-issuer-sig/src/lib.nr'), 'utf8');
function libGlobal(name) {
  const m = LIB.match(new RegExp(`^pub global ${name}: u32 = (\\d+);`, 'm'));
  if (!m) throw new Error(`kr-issuer-sig/src/lib.nr has no 'pub global ${name}: u32'`);
  return Number(m[1]);
}
export const SIZES = Object.freeze({
  name: libGlobal('NAME_ENTRY_MAX'),
  birth: libGlobal('BIRTH_ENTRY_MAX'),
  address: libGlobal('ADDRESS_ENTRY_MAX'),
});
export const VALUE_MAX = Object.freeze({
  name: libGlobal('NAME_MAX'),
  birth: libGlobal('BIRTH_LEN'),
  address: libGlobal('ADDRESS_MAX'),
});
export const HOLDER_MAX = libGlobal('HOLDER_MAX');
export const DEPTH = libGlobal('ISSUER_TREE_DEPTH');
export const VC_ID_MAX = libGlobal('VC_ID_MAX');

export function entryMax(type) {
  const max = SIZES[type];
  if (max === undefined) throw new Error(`Unknown entry type '${type}'. Known: ${Object.keys(SIZES).join(', ')}.`);
  return max;
}

// ------------------------------------------------------------ helpers
export const kec = (b) => Buffer.from(keccak256.arrayBuffer(b));
const sha256 = (b) => createHash('sha256').update(b).digest();
const hex = (b) => Buffer.from(b).toString('hex');
const big = (b) => BigInt('0x' + hex(b));
const be32 = (n) => Buffer.from(n.toString(16).padStart(64, '0'), 'hex');
export const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

// ------------------------------------------------------------ serializer
export function sortedJson(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return `[${v.map(sortedJson).join(',')}]`;
  if (typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${sortedJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v);
}
const withoutProof = ({proof: _p, ...rest}) => rest;

export const VECTORS = JSON.parse(readFileSync(join(REPO, 'app/src/domain/__tests__/fixtures/issuer-signature-vectors.json'), 'utf8'));
for (const c of VECTORS.cases.slice(0, 2)) {
  if (sortedJson(withoutProof(c.vc)) !== c.signedText) throw new Error(`serializer does not reproduce vector '${c.name}'`);
}
const ENVELOPE = withoutProof(VECTORS.cases.find((c) => c.name === 'name claim').vc);
export const DEFAULT_HOLDER = ENVELOPE.credentialSubject.id;
export const DEFAULT_VC_ID = ENVELOPE.id;

/**
 * The signed text of one claim entry. `envelopeBytes`, when given, is the
 * length of the text without the value's bytes: the issuer's `desc` field is
 * filled to reach it (a real government entry measured 866-874 bytes on
 * 2026-12-10; the library vectors' envelope is 487).
 */
export function entryText({type, value, holder = DEFAULT_HOLDER, expiration = ENVELOPE.expirationDate, envelopeBytes, vcId = ENVELOPE.id}) {
  const make = (desc) => sortedJson({
    ...ENVELOPE,
    id: vcId,
    ...(desc === undefined ? {} : {issuer: {...ENVELOPE.issuer, desc}}),
    expirationDate: expiration,
    credentialSubject: {id: holder, privacy: [{type, value}]},
  });
  if (envelopeBytes === undefined) return make(undefined);
  const valueBytes = Buffer.byteLength(JSON.stringify(value)) - 2;
  const fill = envelopeBytes - (Buffer.byteLength(make('')) - valueBytes);
  if (fill < 0) throw new Error(`the envelope is already ${envelopeBytes - fill} bytes, over ${envelopeBytes}`);
  const text = make('x'.repeat(fill));
  if (Buffer.byteLength(text) - valueBytes !== envelopeBytes) throw new Error('envelope fill missed its length');
  return text;
}

// ------------------------------------------------------------ keys and signatures
/** A P-256 key from a fixed scalar (test keys only). */
export function testKey(scalarHex) {
  const ecdh = createECDH('prime256v1');
  const d = Buffer.from(scalarHex.padStart(64, '0'), 'hex');
  ecdh.setPrivateKey(d);
  const pub = ecdh.getPublicKey();
  const x = pub.subarray(1, 33);
  const y = pub.subarray(33, 65);
  const jwk = {kty: 'EC', crv: 'P-256', d: d.toString('base64url'), x: x.toString('base64url'), y: y.toString('base64url')};
  return {x, y, privateKey: createPrivateKey({key: jwk, format: 'jwk'})};
}
// A fixed throwaway scalar (ASCII "kproof-test-issuer-key-not-real!"): deterministic fixtures, never a real key.
export const TEST_KEY_SCALAR = '6b70726f6f662d746573742d6973737565722d6b65792d6e6f742d7265616c21';
/** The key of the library's vectors (public only: its signatures come ready-made). */
export const LIBRARY_KEY = (() => {
  const p = Buffer.from(VECTORS.publicKeyUncompressedHex, 'hex');
  return {x: p.subarray(1, 33), y: p.subarray(33, 65), privateKey: null};
})();

export const lowS = (s) => (big(s) > P256_N / 2n ? be32(P256_N - big(s)) : Buffer.from(s));
export const highS = (s) => (big(s) > P256_N / 2n ? Buffer.from(s) : be32(P256_N - big(s)));

function keyObject(x, y) {
  return createPublicKey({key: {kty: 'EC', crv: 'P-256', x: x.toString('base64url'), y: y.toString('base64url')}, format: 'jwk'});
}
export function verifies(key, text, r, s) {
  return nodeVerify('sha256', Buffer.from(text, 'utf8'), {key: keyObject(key.x, key.y), dsaEncoding: 'ieee-p1363'}, Buffer.concat([r, s]));
}
/** r, s (low form) over the UTF-8 text. */
export function signText(key, text) {
  const sig = nodeSign('sha256', Buffer.from(text, 'utf8'), {key: key.privateKey, dsaEncoding: 'ieee-p1363'});
  const r = sig.subarray(0, 32);
  const s = lowS(sig.subarray(32));
  if (!verifies(key, text, r, s)) throw new Error('signature does not verify off-circuit');
  return {r, s};
}

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** r, s of a library SIG_R1_ signature string. */
export function sigR1(text) {
  if (!text.startsWith('SIG_R1_')) throw new Error('not SIG_R1_');
  let n = 0n;
  for (const ch of text.slice(7)) {
    const d = ALPHABET.indexOf(ch);
    if (d < 0) throw new Error('not base58');
    n = n * 58n + BigInt(d);
  }
  let h = n.toString(16);
  if (h.length % 2) h = '0' + h;
  const raw = Buffer.from(h.padStart(138, '0'), 'hex');
  if (raw.length !== 69) throw new Error(`SIG_R1 is ${raw.length} bytes`);
  return {r: raw.subarray(1, 33), s: raw.subarray(33, 65)};
}

// ------------------------------------------------------------ Poseidon2 tree
// In-process Wasm, not the default native shared-memory backend: on
// 2026-12-10 that backend deadlocked once in ~250 runs (node and its bb child
// both parked in __ulock_wait2 for 45 minutes), which hangs the acceptance run.
const bb = await BarretenbergSync.initSingleton({backend: BackendType.Wasm});
const fr = (n) => be32(BigInt(n));
export function poseidon2(fields) {
  return big(bb.poseidon2Hash({inputs: fields.map(fr)}).hash);
}
const halves = (b) => [big(b.subarray(0, 16)), big(b.subarray(16, 32))];
export function keyLeaf(key) {
  return poseidon2([0n, ...halves(key.x), ...halves(key.y)]);
}
export const treeNode = (l, r) => poseidon2([1n, l, r]);

/** A depth-DEPTH tree with `keys` at their indices (an object index -> key); every other leaf 0. */
export function issuerTree(keysAt) {
  const leaves = Array(2 ** DEPTH).fill(0n);
  for (const [i, k] of Object.entries(keysAt)) leaves[Number(i)] = keyLeaf(k);
  const levels = [leaves];
  for (let d = 0; d < DEPTH; d++) {
    const prev = levels[d];
    levels.push(Array.from({length: prev.length / 2}, (_, i) => treeNode(prev[2 * i], prev[2 * i + 1])));
  }
  return {
    root: levels[DEPTH][0],
    path: (index) => levels.slice(0, DEPTH).map((lv, d) => lv[((index % 2 ** DEPTH) >> d) ^ 1]),
  };
}

// ------------------------------------------------------------ nullifiers
const NB_LABEL = Buffer.from('kproof/nullifier/name-birth/v1', 'ascii');
const HOLDER_LABEL = Buffer.from('kproof/nullifier/holder-did/v1', 'ascii');
export function pad(b, n) {
  if (b.length > n) throw new Error(`${b.length} bytes do not fit ${n}`);
  return Buffer.concat([b, Buffer.alloc(n - b.length)]);
}
/** scope = keccak256(utf8(scope text)). */
export const scopeHash = (scopeText) => kec(Buffer.from(scopeText, 'utf8'));
export function nameBirthNullifier(nameBytes, birthBytes, scope) {
  const material = kec(Buffer.concat([NB_LABEL, pad(nameBytes, VALUE_MAX.name), pad(birthBytes, VALUE_MAX.birth)]));
  return kec(Buffer.concat([material, scope]));
}
export function holderNullifier(holderBytes, scope) {
  const material = kec(Buffer.concat([HOLDER_LABEL, pad(holderBytes, HOLDER_MAX)]));
  return kec(Buffer.concat([material, scope]));
}

// ------------------------------------------------------------ circuit inputs of one entry
const SUBJECT = ',"credentialSubject":{"id":"';
const VALUE_KEY = '"value":"';
/**
 * The SignedEntry fields for `text` (offsets found the way the app finds them),
 * plus the holder and the value bytes as the circuit reads them.
 */
export function entryInputs(text, {key, index, tree, r, s}) {
  const t = Buffer.from(text, 'utf8');
  const subjectAt = t.indexOf(SUBJECT);
  const holderAt = subjectAt + SUBJECT.length;
  const holderEnd = t.indexOf('"', holderAt);
  const valueAt = t.indexOf(VALUE_KEY, holderEnd) + VALUE_KEY.length;
  const valueEnd = t.indexOf('"}]}', valueAt);
  return {
    text: t,
    len: t.length,
    signature: Buffer.concat([r, s]),
    key_x: key.x,
    key_y: key.y,
    key_index: index,
    key_path: tree.path(index),
    subject_at: subjectAt,
    holder_len: holderEnd - holderAt,
    value_len: valueEnd - valueAt,
    expiry_at: t.indexOf(',"expirationDate":"'),
    ...vcIdOffsets(t),
    holder: t.subarray(holderAt, holderEnd),
    value: t.subarray(valueAt, valueEnd),
  };
}

const ID_HEAD = ',"id":"';
const ID_TAIL = '","issuanceDate":"';
/** The top-level credential id: the `,"id":"` whose value is followed by `","issuanceDate":"`. */
function vcIdOffsets(t) {
  for (let at = t.indexOf(ID_HEAD); at >= 0; at = t.indexOf(ID_HEAD, at + 1)) {
    const valueAt = at + ID_HEAD.length;
    const end = t.indexOf('"', valueAt);
    if (t.subarray(end, end + ID_TAIL.length).toString() === ID_TAIL) {
      return {id_at: at, id_len: end - valueAt, vc_id: t.subarray(valueAt, end)};
    }
  }
  throw new Error('no top-level credential id in the entry');
}

const arr = (b) => `[${[...b].join(', ')}]`;
export const fieldHex = (n) => `"0x${n.toString(16).padStart(64, '0')}"`;
/** A [table] for Prover.toml. */
export function entryToml(tableName, e, max) {
  return [
    `[${tableName}]`,
    `text = ${arr(pad(e.text, max))}`,
    `len = ${e.len}`,
    `signature = ${arr(e.signature)}`,
    `key_x = ${arr(e.key_x)}`,
    `key_y = ${arr(e.key_y)}`,
    `key_index = ${e.key_index}`,
    `key_path = [${e.key_path.map(fieldHex).join(', ')}]`,
    `subject_at = ${e.subject_at}`,
    `holder_len = ${e.holder_len}`,
    `value_len = ${e.value_len}`,
    `expiry_at = ${e.expiry_at}`,
    `id_at = ${e.id_at}`,
    `id_len = ${e.id_len}`,
  ].join('\n');
}

// ------------------------------------------------------------ credential status
// status_msg = "kproof-status-v1" || sha256(vc id) || not_before u32 BE || not_after u32 BE
export function statusMessage(vcId, notBefore, notAfter) {
  const b = Buffer.alloc(8);
  b.writeUInt32BE(notBefore, 0);
  b.writeUInt32BE(notAfter, 4);
  return Buffer.concat([Buffer.from('kproof-status-v1', 'ascii'), sha256(Buffer.from(vcId)), b]);
}
export const statusKeyHash = (key) => poseidon2([2n, ...halves(key.x), ...halves(key.y)]);
/** {not_before, not_after, signature (r || low s)} signed by `key`. */
export function statusStatement(key, vcId, notBefore, notAfter) {
  const msg = statusMessage(vcId, notBefore, notAfter);
  const sig = nodeSign('sha256', msg, {key: key.privateKey, dsaEncoding: 'ieee-p1363'});
  const r = sig.subarray(0, 32);
  const s = lowS(sig.subarray(32));
  if (!nodeVerify('sha256', msg, {key: keyObject(key.x, key.y), dsaEncoding: 'ieee-p1363'}, Buffer.concat([r, s]))) throw new Error('status signature does not verify off-circuit');
  return {not_before: notBefore, not_after: notAfter, signature: Buffer.concat([r, s])};
}
export function statusToml(tableName, st) {
  return [`[${tableName}]`, `not_before = ${st.not_before}`, `not_after = ${st.not_after}`, `signature = ${arr(st.signature)}`].join('\n');
}
// A fixed throwaway scalar (ASCII "kproof-test-status-key-not-real!").
export const TEST_STATUS_KEY_SCALAR = '6b70726f6f662d746573742d7374617475732d6b65792d6e6f742d7265616c21';

// ------------------------------------------------------------ self-test
// The same numbers are asserted in kr-issuer-sig/src/vectors.nr (`nargo test`).
const VECTORS_NR = {
  'poseidon2Hash([4, 8])': [() => poseidon2([4n, 8n]), 0x2bcaeb6d58bb38baf753d58c3c96618fea82163345295eb40e88344eeb0ce2a1n],
  'leaf(test key)': [() => keyLeaf(testKey(TEST_KEY_SCALAR)), 0x07b8c22de1c5bf84d136c986c0dacfa9f44e18ba8355edaafaf632fbaebb3a9fn],
  'root(test key alone at 9)': [() => issuerTree({9: testKey(TEST_KEY_SCALAR)}).root, 0x1435c1af4ed6b3e09e2a6c5af4254b27ba09a01a7b1304dd5a26d3937c6b526dn],
  'name-birth nullifier(홍길동, 19900101, "kproof:vector")': [
    () => big(nameBirthNullifier(Buffer.from('홍길동'), Buffer.from('19900101'), scopeHash('kproof:vector'))),
    0x9c4bc19330da3481425e663ae0be3b1bb75f9f3f6297e83284138ca0c975c5b0n,
  ],
  'status key hash(test status key)': [() => statusKeyHash(testKey(TEST_STATUS_KEY_SCALAR)), 0x152941e93ddbb4116f3489c4e531ee12bf138e310412db5fce71d1d36370d457n],
  'sha256(status message(library VC id, 20261201, 20261231))': [
    () => big(sha256(statusMessage(DEFAULT_VC_ID, 20261201, 20261231))),
    0x665b7f20801b78a3ece0756755736682bfaaf23b26dba5425aa2c558aa18b8f7n,
  ],
  'holder nullifier(library holder, "kproof:vector")': [
    () => big(holderNullifier(Buffer.from(DEFAULT_HOLDER), scopeHash('kproof:vector'))),
    0x46b5bd78e83d6a97471f78735c3b592945827bed9c1b6c7c0ee25d8773023680n,
  ],
};

if (process.argv.includes('--self-test')) {
  const check = (label, got, want) => {
    if (got !== want) throw new Error(`${label}: bb.js gives 0x${got.toString(16)}, expected 0x${want.toString(16)}`);
    console.log(`ok  ${label} = 0x${got.toString(16).padStart(64, '0')}`);
  };
  for (const [label, [compute, want]] of Object.entries(VECTORS_NR)) check(label, compute(), want);
  const k = testKey(TEST_KEY_SCALAR);
  console.log(`    test key x = 0x${hex(k.x)}\n    test key y = 0x${hex(k.y)}`);
  console.log(`    leaf(test key) = 0x${keyLeaf(k).toString(16).padStart(64, '0')}`);
  console.log(`    leaf(library key) = 0x${keyLeaf(LIBRARY_KEY).toString(16).padStart(64, '0')}`);
  const t = issuerTree({5: LIBRARY_KEY, 9: k});
  console.log(`    root({5: library key, 9: test key}) = 0x${t.root.toString(16).padStart(64, '0')}`);
}
