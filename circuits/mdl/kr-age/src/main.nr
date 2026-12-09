// KProof: Korea Mobile ID - birth-date conditions v7.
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
// The nullifier is keccak(keccak(ci) || scope), as in the other mdl circuits
// and in v5, so a person's value for a scope does not change with the version.
// No issuer signature is checked (none of the mdl circuits does).

use mdl_kr_common::{assert_birth_conditions, condition_set_hash, verify_nullifier};

fn main(
    // ============ Public Inputs ============
    scope: pub [u8; 32],
    nullifier_value: pub [u8; 32],
    // keccak256 of the 16 condition slots (12 bytes each, 192 bytes).
    condition_set: pub [u8; 32],
    // ============ Private Inputs ============
    ci: [u8; 88],
    birth_date: [u8; 8],
    conditions: [[u8; 12]; 16],
) {
    verify_nullifier(ci, scope, nullifier_value);
    assert(condition_set_hash(conditions) == condition_set, "condition set mismatch");
    assert_birth_conditions(birth_date, conditions);
}
