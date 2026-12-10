// KProof: Korea Mobile ID - Ownership predicate v5 (issuer-signed).
//
// The prover holds a mobile ID whose `name` and `birth` entries an accepted
// issuer key signed (tree under `issuer_root`), for one holder, not expired
// on `valid_on`. The two nullifiers are computed from those signed values
// (mdl_kr_issuer_sig), not supplied. The credential the two entries share (one
// VC id) carries a status statement the KProof server signed, whose window
// holds `valid_on`.
//
// Disclosure: the user (or dApp) decides which attributes to disclose via
// disclose_flags (NAME / BIRTH / SEX / TELNO bits) and PRE-COMPUTES
// owner_commit OFF-CIRCUIT as
//   keccak(flag || masked(name) || masked(telno) || masked(birth) || masked(sex))
// over the expected attribute values. The circuit reproduces the same hash
// from the values it holds and asserts equality. name and birth are the
// signed values; telno and sex are NOT on any signed entry, so they are free
// private inputs and a commitment that discloses them proves nothing about
// the ID (open item in the design document). KProof answers anonymously
// (disclose_flags == 0 forces owner_commit = zero).
// Design: docs/issuer-signature-circuit-design.md in kproof-dev.

use mdl_kr_common::assert_owner_commit;
use mdl_kr_issuer_sig::{
    assert_nullifiers, assert_status, assert_status_key, BIRTH_ENTRY_MAX, NAME_ENTRY_MAX,
    signed_name_birth, SignedEntry, StatusStatement,
};

fn main(
    // ============ Public Inputs ============
    scope:                pub [u8; 32],
    // keccak(keccak("kproof/nullifier/name-birth/v1" || name64 || birth8) || scope)
    nullifier_name_birth: pub [u8; 32],
    disclose_flags:       pub u8,
    owner_commit:         pub [u8; 32],
    // keccak(keccak("kproof/nullifier/holder-did/v1" || holder96) || scope)
    nullifier_holder:     pub [u8; 32],
    // Root of the accepted-issuer-key tree (Poseidon2).
    issuer_root:          pub Field,
    // YYYYMMDD; no entry may have expired before it. The service checks it is today.
    valid_on:             pub u32,
    // Poseidon2([2, x_hi, x_lo, y_hi, y_lo]) of the server's status key; the SDK
    // checks it against the key the environment publishes.
    status_key:           pub Field,
    // ============ Private Inputs ============
    name_entry:           SignedEntry<NAME_ENTRY_MAX>,
    birth_entry:          SignedEntry<BIRTH_ENTRY_MAX>,
    telno:                [u8; 16],
    sex:                  u8,
    status_key_x:         [u8; 32],
    status_key_y:         [u8; 32],
    // The statement for the credential the name and birth entries come from.
    status:               StatusStatement,
) {
    let (name, birth_date, holder, vc_id, vc_id_len) =
        signed_name_birth(name_entry, birth_entry, issuer_root, valid_on);
    assert_status_key(status_key_x, status_key_y, status_key);
    assert_status(vc_id, vc_id_len, status, status_key_x, status_key_y, valid_on);
    assert_nullifiers(name, birth_date, holder, scope, nullifier_name_birth, nullifier_holder);
    assert_owner_commit(disclose_flags, name, birth_date, sex, telno, owner_commit);
}
