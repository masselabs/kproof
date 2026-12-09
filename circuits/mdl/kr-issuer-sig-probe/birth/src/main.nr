// Probe: one birth entry, signed by an accepted issuer key, carries exactly
// the birth date the age predicate would use, belongs to the holder named by
// holder_hash, and has not expired on valid_on.
use keccak256::keccak256;
use mdl_kr_issuer_sig::{expiry_date, HOLDER_MAX, read_claim, verify_entry_signature};

// The signed text's buffer (bytes). Gates grow with this, not with the text.
global MAX: u32 = 1024;
global DEPTH: u32 = 8;

fn main(
    // ============ Public Inputs ============
    issuer_root: pub [u8; 32],
    // YYYYMMDD; the entry must not have expired before it.
    valid_on: pub u32,
    // keccak256(holder DID): what binds several entries to one holder.
    holder_hash: pub [u8; 32],
    // ============ Private Inputs ============
    text: [u8; MAX],
    len: u32,
    signature: [u8; 64],
    key_x: [u8; 32],
    key_y: [u8; 32],
    key_index: u32,
    key_path: [[u8; 32]; DEPTH],
    subject_at: u32,
    holder_len: u32,
    expiry_at: u32,
    // What the age predicate reads.
    birth_date: [u8; 8],
) {
    verify_entry_signature(text, len, signature, key_x, key_y, key_index, key_path, issuer_root);
    let (value, holder): ([u8; 8], [u8; HOLDER_MAX]) =
        read_claim(text, len, subject_at, holder_len, "birth".as_bytes(), 8);
    assert(value == birth_date, "birth date is not the signed one");
    assert(keccak256(holder, holder_len) == holder_hash, "holder mismatch");
    assert(expiry_date(text, len, expiry_at) >= valid_on, "entry expired");
}
