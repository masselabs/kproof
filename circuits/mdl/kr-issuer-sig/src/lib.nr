// The issuer's signature on one claim entry of an imported ID, and the claim
// value read out of exactly the bytes that signature covers.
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
// text and its raw UTF-8 bytes are the same, and the circuit compares raw
// bytes with the predicate's input without unescaping anything. An ID whose
// value needs escaping cannot prove (the proof fails; nothing is accepted).

use keccak256::keccak256;
use sha256::sha256_var;

/// The longest holder DID read from a subject.
pub global HOLDER_MAX: u32 = 96;

global LEAF_TAG: u8 = 0x00;
global NODE_TAG: u8 = 0x01;

/// keccak256(0x00 || x || y): one accepted issuer key.
pub fn issuer_key_leaf(key_x: [u8; 32], key_y: [u8; 32]) -> [u8; 32] {
    let mut buf: [u8; 65] = [0; 65];
    buf[0] = LEAF_TAG;
    for i in 0..32 {
        buf[1 + i] = key_x[i];
        buf[33 + i] = key_y[i];
    }
    keccak256(buf, 65)
}

/// The root of a depth-D tree with `leaf` at `index`; node = keccak256(0x01 || left || right).
pub fn merkle_root<let D: u32>(leaf: [u8; 32], index: u32, path: [[u8; 32]; D]) -> [u8; 32] {
    // to_le_bits fails when index does not fit in D bits.
    let bits: [bool; D] = (index as Field).to_le_bits();
    let mut node = leaf;
    for level in 0..D {
        let mut buf: [u8; 65] = [0; 65];
        buf[0] = NODE_TAG;
        let right = bits[level];
        for i in 0..32 {
            let (l, r) = if right {
                (path[level][i], node[i])
            } else {
                (node[i], path[level][i])
            };
            buf[1 + i] = l;
            buf[33 + i] = r;
        }
        node = keccak256(buf, 65);
    }
    node
}

/// Asserts that an accepted issuer key signed text[0..len).
/// `signature` is r || s with s in low form (the black box refuses a high s;
/// the app replaces s by n - s, which is the same signature).
pub fn verify_entry_signature<let MAX: u32, let D: u32>(
    text: [u8; MAX],
    len: u32,
    signature: [u8; 64],
    key_x: [u8; 32],
    key_y: [u8; 32],
    key_index: u32,
    key_path: [[u8; 32]; D],
    key_root: [u8; 32],
) {
    assert(len <= MAX, "signed text longer than its buffer");
    let digest = sha256_var(text, len);
    assert(
        std::ecdsa_secp256r1::verify_signature(key_x, key_y, signature, digest),
        "issuer signature invalid",
    );
    assert(
        merkle_root(issuer_key_leaf(key_x, key_y), key_index, key_path) == key_root,
        "issuer key not in the accepted set",
    );
}

fn assert_pattern_at<let MAX: u32, let P: u32>(text: [u8; MAX], at: u32, pattern: [u8; P]) {
    for j in 0..P {
        assert(text[at + j] == pattern[j], "signed text has another structure here");
    }
}

/// Reads the one claim of an entry: its value (zero padded to V) and the
/// holder DID (zero padded to HOLDER_MAX), and asserts the claim's type is
/// `claim_type`. `subject_at` is the offset of `,"credentialSubject"`.
pub fn read_claim<let MAX: u32, let T: u32, let V: u32>(
    text: [u8; MAX],
    len: u32,
    subject_at: u32,
    holder_len: u32,
    claim_type: [u8; T],
    value_len: u32,
) -> ([u8; V], [u8; HOLDER_MAX]) {
    let subject = ",\"credentialSubject\":{\"id\":\"".as_bytes();
    let privacy = "\",\"privacy\":[{\"type\":\"".as_bytes();
    let value_key = "\",\"value\":\"".as_bytes();
    let tail = "\"}]}".as_bytes();

    assert((holder_len >= 1) & (holder_len <= HOLDER_MAX), "holder length out of range");
    assert((value_len >= 1) & (value_len <= V), "value length out of range");
    let holder_at = subject_at + subject.len();
    let privacy_at = holder_at + holder_len;
    let type_at = privacy_at + privacy.len();
    let value_key_at = type_at + T;
    let value_at = value_key_at + value_key.len();
    let tail_at = value_at + value_len;
    // Everything read below lies inside the signed bytes.
    assert(tail_at + tail.len() <= len, "claim reaches past the signed text");

    assert_pattern_at(text, subject_at, subject);

    let mut holder: [u8; HOLDER_MAX] = [0; HOLDER_MAX];
    for i in 0..HOLDER_MAX {
        if i < holder_len {
            let b = text[holder_at + i];
            assert((b > 0x20) & (b < 0x7f) & (b != 0x22) & (b != 0x5c), "holder is not a plain DID");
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
pub fn expiry_date<let MAX: u32>(text: [u8; MAX], len: u32, expiry_at: u32) -> u32 {
    let key = ",\"expirationDate\":\"".as_bytes();
    let date_at = expiry_at + key.len();
    assert(date_at + 10 <= len, "expiry reaches past the signed text");
    for j in 0..key.len() {
        assert(text[expiry_at + j] == key[j], "signed text has another structure here");
    }
    assert((text[date_at + 4] == 0x2d) & (text[date_at + 7] == 0x2d), "expiry is not YYYY-MM-DD");
    let digits: [u32; 8] = [0, 1, 2, 3, 5, 6, 8, 9];
    let mut v: u32 = 0;
    for k in 0..8 {
        v = v * 10 + digit(text[date_at + digits[k]]);
    }
    v
}
