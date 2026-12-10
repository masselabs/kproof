// The issuer's signature on the claim entries of an imported ID, the claim
// values read out of exactly the bytes those signatures cover, and the two
// per-scope nullifiers derived from those values.
// Design: docs/issuer-signature-circuit-design.md in kproof-dev.
//
// WHAT IS SIGNED
//
// Every claim of an imported ID arrives as its own credential entry (same
// credential id, one claim, its own issuer signature). The signed bytes are
// the entry without `proof`, keys sorted at every depth (UTF-16 order),
// compact JSON, no HTML escaping, UTF-8; the signature is ECDSA P-256 over
// SHA-256 of those bytes. Within an entry the subject is always
//
//   ,"credentialSubject":{"id":"<holder>","privacy":[{"type":"<t>","value":"<v>"}]}
//
// because keys are sorted (`id` < `privacy`, `type` < `value`) and an entry
// carries one claim. `credentialSubject` is a top-level key only and follows
// `@context` / `assertion`, so a comma always precedes it.
//
// WHY A PROVER-SUPPLIED OFFSET CANNOT POINT AT THE WRONG BYTES
//
// The serializer escapes every `"` and `\` inside a string value, so inside a
// string a quote is always preceded by a backslash. Each pattern below starts
// with `,"` (a comma, then an unescaped quote) and contains further unescaped
// quotes, so it can only match real JSON structure, never text inside a value.
// The key names it matches (`credentialSubject`, `expirationDate`) occur once,
// at the top level. The holder bytes may not contain `"` or `\`, so the holder
// string ends exactly where the next pattern starts; the type is compared
// together with its closing quote, so `birth` cannot match `birthplace`; the
// value is followed by `"}]}`, so the privacy array holds exactly this one
// element and the subject object ends there.
//
// Every byte read lies inside [0, len): sha256_var does not constrain the
// buffer past `len`, so a read there would read bytes the prover chose freely.
//
// The value may not contain `"`, `\` or a control character: then its JSON
// text and its raw UTF-8 bytes are the same, and the circuit uses the raw
// bytes without unescaping anything. An ID whose value needs escaping cannot
// prove (the proof fails; nothing is accepted).

use keccak256::keccak256;
use poseidon::poseidon2::Poseidon2;
use sha256::sha256_var;

// ---------------------------------------------------------------- sizes
//
// Every buffer size of the issuer-signature check, in one place. The fixture
// generator (mdl/scripts/signed-entries.mjs) reads these lines; the app must
// pad to exactly these lengths.

/// Signed-text buffer of a `name` entry (bytes). Gates grow with this, not with the text.
pub global NAME_ENTRY_MAX: u32 = 1088;
/// Signed-text buffer of a `birth` entry.
pub global BIRTH_ENTRY_MAX: u32 = 1088;
/// Signed-text buffer of an `address` entry.
pub global ADDRESS_ENTRY_MAX: u32 = 1280;
/// The longest holder DID read from a subject.
pub global HOLDER_MAX: u32 = 96;
/// A name value, zero padded (the predicates' 64-byte name).
pub global NAME_MAX: u32 = 64;
/// A birth value: exactly YYYYMMDD.
pub global BIRTH_LEN: u32 = 8;
/// An address value, zero padded (the region predicate's 256-byte address).
pub global ADDRESS_MAX: u32 = 256;
/// Depth of the accepted-issuer-key tree: 2^8 = 256 keys.
pub global ISSUER_TREE_DEPTH: u32 = 8;
/// The longest credential (VC) id read from an entry.
pub global VC_ID_MAX: u32 = 64;

// ---------------------------------------------------------------- one entry

/// One signed claim entry and where the prover says things are in it.
pub struct SignedEntry<let MAX: u32> {
    /// The signed text, zero padded to MAX.
    pub text: [u8; MAX],
    /// Its length in bytes.
    pub len: u32,
    /// r || s, s in low form (the black box refuses a high s; the app replaces
    /// s by n - s, which is the same signature).
    pub signature: [u8; 64],
    /// The issuer key, uncompressed coordinates, big-endian.
    pub key_x: [u8; 32],
    pub key_y: [u8; 32],
    /// The key's position and sibling path in the accepted-issuer-key tree.
    pub key_index: u32,
    pub key_path: [Field; ISSUER_TREE_DEPTH],
    /// Offset of `,"credentialSubject"`.
    pub subject_at: u32,
    /// Length of the holder DID.
    pub holder_len: u32,
    /// Length of the claim value.
    pub value_len: u32,
    /// Offset of `,"expirationDate"`.
    pub expiry_at: u32,
    /// Offset of the top-level `,"id":"` (the credential id) and its length.
    pub id_at: u32,
    pub id_len: u32,
}

// ---------------------------------------------------------------- key tree (Poseidon2)
//
// leaf  = Poseidon2([0, x_hi, x_lo, y_hi, y_lo])  (x, y split into 128-bit big-endian halves)
// node  = Poseidon2([1, left, right])
// empty = 0
// Poseidon2 is noir-lang/poseidon v0.4.0's sponge (deps/poseidon), which is
// bb.js `poseidon2Hash`; the vectors at the end of this file are asserted on
// both sides (`node mdl/scripts/signed-entries.mjs --self-test`).

global LEAF_TAG: Field = 0;
global NODE_TAG: Field = 1;

fn halves(b: [u8; 32]) -> (Field, Field) {
    let mut hi: Field = 0;
    let mut lo: Field = 0;
    for i in 0..16 {
        hi = hi * 256 + b[i] as Field;
        lo = lo * 256 + b[16 + i] as Field;
    }
    (hi, lo)
}

/// One accepted issuer key.
pub fn issuer_key_leaf(key_x: [u8; 32], key_y: [u8; 32]) -> Field {
    let (x_hi, x_lo) = halves(key_x);
    let (y_hi, y_lo) = halves(key_y);
    Poseidon2::hash([LEAF_TAG, x_hi, x_lo, y_hi, y_lo], 5)
}

pub fn issuer_tree_node(left: Field, right: Field) -> Field {
    Poseidon2::hash([NODE_TAG, left, right], 3)
}

/// The root of a depth-D tree with `leaf` at `index`.
pub fn merkle_root<let D: u32>(leaf: Field, index: u32, path: [Field; D]) -> Field {
    // to_le_bits fails when index does not fit in D bits.
    let bits: [bool; D] = (index as Field).to_le_bits();
    let mut node = leaf;
    for level in 0..D {
        let (l, r) = if bits[level] {
            (path[level], node)
        } else {
            (node, path[level])
        };
        node = issuer_tree_node(l, r);
    }
    node
}

/// Asserts that an accepted issuer key signed text[0..len).
pub fn verify_entry_signature<let MAX: u32>(entry: SignedEntry<MAX>, issuer_root: Field) {
    assert(entry.len <= MAX, "signed text longer than its buffer");
    let digest = sha256_var(entry.text, entry.len);
    assert(
        std::ecdsa_secp256r1::verify_signature(entry.key_x, entry.key_y, entry.signature, digest),
        "issuer signature invalid",
    );
    assert(
        merkle_root(issuer_key_leaf(entry.key_x, entry.key_y), entry.key_index, entry.key_path)
            == issuer_root,
        "issuer key not in the accepted set",
    );
}

/// Reads the one claim of an entry: its value (zero padded to V) and the
/// holder DID (zero padded to HOLDER_MAX), and asserts the claim's type is
/// `claim_type`.
pub fn read_claim<let MAX: u32, let T: u32, let V: u32>(
    entry: SignedEntry<MAX>,
    claim_type: [u8; T],
) -> ([u8; V], [u8; HOLDER_MAX]) {
    let text = entry.text;
    let holder_len = entry.holder_len;
    let value_len = entry.value_len;
    let subject = ",\"credentialSubject\":{\"id\":\"".as_bytes();
    let privacy = "\",\"privacy\":[{\"type\":\"".as_bytes();
    let value_key = "\",\"value\":\"".as_bytes();
    let tail = "\"}]}".as_bytes();

    assert((holder_len >= 1) & (holder_len <= HOLDER_MAX), "holder length out of range");
    assert((value_len >= 1) & (value_len <= V), "value length out of range");
    let subject_at = entry.subject_at;
    let holder_at = subject_at + subject.len();
    let privacy_at = holder_at + holder_len;
    let type_at = privacy_at + privacy.len();
    let value_key_at = type_at + T;
    let value_at = value_key_at + value_key.len();
    let tail_at = value_at + value_len;
    // Everything read below lies inside the signed bytes.
    assert(tail_at + tail.len() <= entry.len, "claim reaches past the signed text");

    for j in 0..subject.len() {
        assert(text[subject_at + j] == subject[j], "signed text has another structure here");
    }

    let mut holder: [u8; HOLDER_MAX] = [0; HOLDER_MAX];
    for i in 0..HOLDER_MAX {
        if i < holder_len {
            let b = text[holder_at + i];
            assert(
                (b > 0x20) & (b < 0x7f) & (b != 0x22) & (b != 0x5c),
                "holder is not a plain DID",
            );
            holder[i] = b;
        }
    }

    // Dynamic offsets from here on (they move with holder_len).
    for j in 0..privacy.len() {
        assert(text[privacy_at + j] == privacy[j], "signed text has another structure here");
    }
    for j in 0..T {
        assert(text[type_at + j] == claim_type[j], "claim type differs");
    }
    for j in 0..value_key.len() {
        assert(text[value_key_at + j] == value_key[j], "signed text has another structure here");
    }

    let mut value: [u8; V] = [0; V];
    for i in 0..V {
        if i < value_len {
            let b = text[value_at + i];
            assert((b >= 0x20) & (b != 0x22) & (b != 0x5c), "value needs JSON escaping");
            value[i] = b;
        }
    }
    for j in 0..tail.len() {
        assert(text[tail_at + j] == tail[j], "claim is not the entry's only claim");
    }
    (value, holder)
}

fn digit(b: u8) -> u32 {
    assert((b >= 0x30) & (b <= 0x39), "not a digit");
    (b - 0x30) as u32
}

/// The entry's expiration date as YYYYMMDD, read from `,"expirationDate":"YYYY-MM-DD`
/// at `expiry_at`.
pub fn expiry_date<let MAX: u32>(entry: SignedEntry<MAX>) -> u32 {
    let text = entry.text;
    let key = ",\"expirationDate\":\"".as_bytes();
    let date_at = entry.expiry_at + key.len();
    assert(date_at + 10 <= entry.len, "expiry reaches past the signed text");
    for j in 0..key.len() {
        assert(text[entry.expiry_at + j] == key[j], "signed text has another structure here");
    }
    assert((text[date_at + 4] == 0x2d) & (text[date_at + 7] == 0x2d), "expiry is not YYYY-MM-DD");
    let digits: [u32; 8] = [0, 1, 2, 3, 5, 6, 8, 9];
    let mut v: u32 = 0;
    for k in 0..8 {
        v = v * 10 + digit(text[date_at + digits[k]]);
    }
    v
}

/// The credential (VC) id of an entry, zero padded to VC_ID_MAX, read from
/// `,"id":"<id>","issuanceDate":"` at `id_at`.
///
/// `"id"` is also a key inside `credentialSubject`, `issuer` and `evidence`
/// items, and inside `evidence` it follows a comma, so `,"id":"` alone could
/// match a nested id. The key after it pins it to the top level: keys are
/// sorted, `issuanceDate` is a top-level key only, and nowhere else does a
/// key sort directly after `id` AND equal `issuanceDate` (issuer: `id` is
/// followed by `issuingAuthority` / `name`; evidence: by `subjectPresence` /
/// `type`). The id bytes may not contain `"` or `\`, so the id ends exactly
/// where `","issuanceDate":"` starts, and every byte read lies below `len`.
pub fn read_vc_id<let MAX: u32>(entry: SignedEntry<MAX>) -> [u8; VC_ID_MAX] {
    let text = entry.text;
    let head = ",\"id\":\"".as_bytes();
    let tail = "\",\"issuanceDate\":\"".as_bytes();
    let id_len = entry.id_len;
    assert((id_len >= 1) & (id_len <= VC_ID_MAX), "VC id length out of range");
    let id_value_at = entry.id_at + head.len();
    let tail_at = id_value_at + id_len;
    assert(tail_at + tail.len() <= entry.len, "VC id reaches past the signed text");
    for j in 0..head.len() {
        assert(text[entry.id_at + j] == head[j], "signed text has another structure here");
    }
    let mut id: [u8; VC_ID_MAX] = [0; VC_ID_MAX];
    for i in 0..VC_ID_MAX {
        if i < id_len {
            let b = text[id_value_at + i];
            assert((b > 0x20) & (b < 0x7f) & (b != 0x22) & (b != 0x5c), "VC id is not plain");
            id[i] = b;
        }
    }
    for j in 0..tail.len() {
        assert(text[tail_at + j] == tail[j], "VC id is not the credential's top-level id");
    }
    id
}

/// The whole check for one entry: signed by an accepted key, one claim of
/// `claim_type`, not expired on `valid_on` (YYYYMMDD). Returns the value
/// (zero padded to V) and the holder DID.
pub fn signed_claim<let MAX: u32, let T: u32, let V: u32>(
    entry: SignedEntry<MAX>,
    claim_type: [u8; T],
    issuer_root: Field,
    valid_on: u32,
) -> ([u8; V], [u8; HOLDER_MAX]) {
    verify_entry_signature(entry, issuer_root);
    let (value, holder): ([u8; V], [u8; HOLDER_MAX]) = read_claim(entry, claim_type);
    assert(expiry_date(entry) >= valid_on, "entry expired");
    (value, holder)
}

/// The `name` and `birth` entries of one holder: (name zero padded to 64,
/// birth YYYYMMDD, holder DID zero padded to 96).
/// Also returns the credential id the two entries share (zero padded) and its length.
pub fn signed_name_birth(
    name_entry: SignedEntry<NAME_ENTRY_MAX>,
    birth_entry: SignedEntry<BIRTH_ENTRY_MAX>,
    issuer_root: Field,
    valid_on: u32,
) -> ([u8; NAME_MAX], [u8; BIRTH_LEN], [u8; HOLDER_MAX], [u8; VC_ID_MAX], u32) {
    let (name, holder): ([u8; NAME_MAX], [u8; HOLDER_MAX]) =
        signed_claim(name_entry, "name".as_bytes(), issuer_root, valid_on);
    assert(birth_entry.value_len == BIRTH_LEN, "birth is not eight characters");
    let (birth, birth_holder): ([u8; BIRTH_LEN], [u8; HOLDER_MAX]) =
        signed_claim(birth_entry, "birth".as_bytes(), issuer_root, valid_on);
    assert_same_holder(holder, birth_holder);
    // Both claims come from one credential, so one status statement covers them.
    let vc_id = read_vc_id(name_entry);
    assert(read_vc_id(birth_entry) == vc_id, "entries come from different credentials");
    (name, birth, holder, vc_id, name_entry.id_len)
}

/// Two entries carry the same holder DID. Both are zero padded and a DID byte
/// is never zero, so equal arrays mean equal DIDs of equal length.
pub fn assert_same_holder(a: [u8; HOLDER_MAX], b: [u8; HOLDER_MAX]) {
    assert(a == b, "entries belong to different holders");
}

// ---------------------------------------------------------------- credential status
//
// The KProof server signs, per credential and validity window, after checking
// the credential's status on the mobile ID chain:
//
//   status_msg = "kproof-status-v1"            16 ASCII bytes
//              ‖ sha256(utf8(vc id))            32 bytes, the id exactly as in the entry's top-level "id"
//              ‖ not_before                     u32 big-endian, the integer YYYYMMDD
//              ‖ not_after                      u32 big-endian, the integer YYYYMMDD
//   (56 bytes)  signature = ECDSA P-256 over sha256(status_msg), r ‖ s with s low
//
// The status key is not a free choice of the prover: the public `status_key`
// is Poseidon2([2, x_hi, x_lo, y_hi, y_lo]) of it (tag 2: never an issuer-key
// leaf, tag 0, or a node, tag 1), and the SDK compares it with the key the
// environment publishes. `valid_on` (public, the date the service checks is
// today) must lie in [not_before, not_after].

/// The server's statement about one credential.
pub struct StatusStatement {
    pub not_before: u32,
    pub not_after: u32,
    /// r || s, s in low form.
    pub signature: [u8; 64],
}

global STATUS_KEY_TAG: Field = 2;

/// The public value that names a status key.
pub fn status_key_hash(key_x: [u8; 32], key_y: [u8; 32]) -> Field {
    let (x_hi, x_lo) = halves(key_x);
    let (y_hi, y_lo) = halves(key_y);
    Poseidon2::hash([STATUS_KEY_TAG, x_hi, x_lo, y_hi, y_lo], 5)
}

pub fn assert_status_key(key_x: [u8; 32], key_y: [u8; 32], status_key: Field) {
    assert(status_key_hash(key_x, key_y) == status_key, "status key is not the published one");
}

/// The 56-byte message the server signs for `vc_id` (zero padded, `id_len` bytes used).
pub fn status_message(vc_id: [u8; VC_ID_MAX], id_len: u32, not_before: u32, not_after: u32) -> [u8; 56] {
    let tag = "kproof-status-v1".as_bytes();
    let id_hash = sha256_var(vc_id, id_len);
    let mut msg: [u8; 56] = [0; 56];
    for i in 0..16 {
        msg[i] = tag[i];
    }
    for i in 0..32 {
        msg[16 + i] = id_hash[i];
    }
    let nb: [u8; 4] = (not_before as Field).to_be_bytes();
    let na: [u8; 4] = (not_after as Field).to_be_bytes();
    for i in 0..4 {
        msg[48 + i] = nb[i];
        msg[52 + i] = na[i];
    }
    msg
}

/// The status key (checked against `status_key` by the caller, once per proof)
/// signed a statement for this credential whose window holds `valid_on`.
pub fn assert_status(
    vc_id: [u8; VC_ID_MAX],
    id_len: u32,
    statement: StatusStatement,
    key_x: [u8; 32],
    key_y: [u8; 32],
    valid_on: u32,
) {
    let msg = status_message(vc_id, id_len, statement.not_before, statement.not_after);
    let digest = sha256_var(msg, 56);
    assert(
        std::ecdsa_secp256r1::verify_signature(key_x, key_y, statement.signature, digest),
        "status signature invalid",
    );
    assert(statement.not_before <= valid_on, "status not yet valid on valid_on");
    assert(valid_on <= statement.not_after, "status expired before valid_on");
}

// ---------------------------------------------------------------- nullifiers
//
// Two per proof, each scoped by the request's `scope` (keccak256 of its UTF-8
// text), both computed here from signed bytes; neither is a free input:
//
//   name_birth = keccak256( keccak256("kproof/nullifier/name-birth/v1" || name64 || birth8) || scope )
//   holder     = keccak256( keccak256("kproof/nullifier/holder-did/v1" || holder96) || scope )
//
// name64 / holder96 are the signed bytes zero padded (no signed byte of a
// name or a DID is zero, so the padding is unambiguous). The labels are 30
// ASCII bytes each and differ, and both preimages differ in length from the
// 88-byte ci slot the v4..v7 circuits hashed, so no material of one kind can
// equal a material of another.

global NAME_BIRTH_LABEL_LEN: u32 = 30;
global HOLDER_LABEL_LEN: u32 = 30;

pub fn name_birth_nullifier(
    name: [u8; NAME_MAX],
    birth: [u8; BIRTH_LEN],
    scope: [u8; 32],
) -> [u8; 32] {
    let label = "kproof/nullifier/name-birth/v1".as_bytes();
    let mut buf: [u8; NAME_BIRTH_LABEL_LEN + NAME_MAX + BIRTH_LEN] =
        [0; NAME_BIRTH_LABEL_LEN + NAME_MAX + BIRTH_LEN];
    for i in 0..NAME_BIRTH_LABEL_LEN {
        buf[i] = label[i];
    }
    for i in 0..NAME_MAX {
        buf[NAME_BIRTH_LABEL_LEN + i] = name[i];
    }
    for i in 0..BIRTH_LEN {
        buf[NAME_BIRTH_LABEL_LEN + NAME_MAX + i] = birth[i];
    }
    scoped(keccak256(buf, NAME_BIRTH_LABEL_LEN + NAME_MAX + BIRTH_LEN), scope)
}

pub fn holder_nullifier(holder: [u8; HOLDER_MAX], scope: [u8; 32]) -> [u8; 32] {
    let label = "kproof/nullifier/holder-did/v1".as_bytes();
    let mut buf: [u8; HOLDER_LABEL_LEN + HOLDER_MAX] = [0; HOLDER_LABEL_LEN + HOLDER_MAX];
    for i in 0..HOLDER_LABEL_LEN {
        buf[i] = label[i];
    }
    for i in 0..HOLDER_MAX {
        buf[HOLDER_LABEL_LEN + i] = holder[i];
    }
    scoped(keccak256(buf, HOLDER_LABEL_LEN + HOLDER_MAX), scope)
}

fn scoped(material: [u8; 32], scope: [u8; 32]) -> [u8; 32] {
    let mut buf: [u8; 64] = [0; 64];
    for i in 0..32 {
        buf[i] = material[i];
        buf[32 + i] = scope[i];
    }
    keccak256(buf, 64)
}

/// Both public nullifiers equal the ones the signed values give.
pub fn assert_nullifiers(
    name: [u8; NAME_MAX],
    birth: [u8; BIRTH_LEN],
    holder: [u8; HOLDER_MAX],
    scope: [u8; 32],
    nullifier_name_birth: [u8; 32],
    nullifier_holder: [u8; 32],
) {
    assert(
        name_birth_nullifier(name, birth, scope) == nullifier_name_birth,
        "name-birth nullifier mismatch",
    );
    assert(holder_nullifier(holder, scope) == nullifier_holder, "holder nullifier mismatch");
}
mod vectors;
