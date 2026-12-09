// Probe: one address entry (value up to 256 bytes, the region circuit's
// address buffer), signed by an accepted issuer key, carries exactly the
// address the region predicate would use.
use keccak256::keccak256;
use mdl_kr_issuer_sig::{expiry_date, HOLDER_MAX, read_claim, verify_entry_signature};

// The signed text's buffer: the birth probe's 1024 plus the address's 256.
global MAX: u32 = 1280;
global DEPTH: u32 = 8;

fn main(
    // ============ Public Inputs ============
    issuer_root: pub [u8; 32],
    valid_on: pub u32,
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
    address_len: u32,
    // What the region predicate reads: the address, zero padded.
    address: [u8; 256],
) {
    verify_entry_signature(text, len, signature, key_x, key_y, key_index, key_path, issuer_root);
    let (value, holder): ([u8; 256], [u8; HOLDER_MAX]) =
        read_claim(text, len, subject_at, holder_len, "address".as_bytes(), address_len);
    assert(value == address, "address is not the signed one");
    assert(keccak256(holder, holder_len) == holder_hash, "holder mismatch");
    assert(expiry_date(text, len, expiry_at) >= valid_on, "entry expired");
}
