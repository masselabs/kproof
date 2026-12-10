// KProof: Korea Mobile ID - birth-date conditions v8 (issuer-signed).
//
// The holder's birth date (YYYYMMDD) meets the service's conditions: up to 16
// conditions on chosen digits of the date -- a range (wrapping when from > to,
// e.g. month-day 1225..0105) or, for one digit, a set of allowed digits --
// in groups, AND inside a group and OR across groups. International age, an
// age band, a birth year, "born in January", "birthday on 30 January", "born
// in an even year" and their combinations are all such conditions. The list is
// committed by `condition_set`; the layout and the rules are in
// mdl_kr_common::assert_birth_conditions. The circuit reads no clock, so the
// phone's time does not matter: a service turns an age into dates itself.
//
// v8: the birth date is the value of the ID's `birth` entry, signed by an
// issuer key in the tree under `issuer_root`; the `name` entry of the same
// holder is checked too, because the name-birth nullifier is computed from
// both. Neither entry may have expired on `valid_on`. The two nullifiers are
// computed from the signed values (mdl_kr_issuer_sig), not supplied. The
// credential the two entries share (one VC id) carries a status statement
// the KProof server signed, whose window holds `valid_on`.
// Design: docs/issuer-signature-circuit-design.md in kproof-dev.

use mdl_kr_common::{assert_birth_conditions, condition_set_hash};
use mdl_kr_issuer_sig::{
    assert_nullifiers, assert_status, assert_status_key, BIRTH_ENTRY_MAX, NAME_ENTRY_MAX,
    signed_name_birth, SignedEntry, StatusStatement,
};

fn main(
    // ============ Public Inputs ============
    scope: pub [u8; 32],
    // keccak(keccak("kproof/nullifier/name-birth/v1" || name64 || birth8) || scope)
    nullifier_name_birth: pub [u8; 32],
    // keccak256 of the 16 condition slots (12 bytes each, 192 bytes).
    condition_set: pub [u8; 32],
    // keccak(keccak("kproof/nullifier/holder-did/v1" || holder96) || scope)
    nullifier_holder: pub [u8; 32],
    // Root of the accepted-issuer-key tree (Poseidon2).
    issuer_root: pub Field,
    // YYYYMMDD; no entry may have expired before it. The service checks it is today.
    valid_on: pub u32,
    // Poseidon2([2, x_hi, x_lo, y_hi, y_lo]) of the server's status key; the SDK
    // checks it against the key the environment publishes.
    status_key: pub Field,
    // ============ Private Inputs ============
    name_entry: SignedEntry<NAME_ENTRY_MAX>,
    birth_entry: SignedEntry<BIRTH_ENTRY_MAX>,
    conditions: [[u8; 12]; 16],
    status_key_x: [u8; 32],
    status_key_y: [u8; 32],
    // The statement for the credential the name and birth entries come from.
    status: StatusStatement,
) {
    let (name, birth_date, holder, vc_id, vc_id_len) =
        signed_name_birth(name_entry, birth_entry, issuer_root, valid_on);
    assert_status_key(status_key_x, status_key_y, status_key);
    assert_status(vc_id, vc_id_len, status, status_key_x, status_key_y, valid_on);
    assert_nullifiers(name, birth_date, holder, scope, nullifier_name_birth, nullifier_holder);
    assert(condition_set_hash(conditions) == condition_set, "condition set mismatch");
    assert_birth_conditions(birth_date, conditions);
}
