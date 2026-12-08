// KProof: Korea Mobile ID - birth-date range predicate v5.
//
// The holder's birth date (YYYYMMDD) lies in [birth_from, birth_to]. A
// service turns any age question into that range itself: international age
// 19 or older on a date, ages 40 to 49, born in 1985, born between two dates.
// The circuit reads no clock, so the phone's time does not matter.
//
// The nullifier is keccak(keccak(ci) || scope), as in the other mdl circuits.
// No issuer signature is checked (none of the mdl circuits does).

use mdl_kr_common::{assert_birth_in_range, verify_nullifier};

fn main(
    // ============ Public Inputs ============
    scope: pub [u8; 32],
    nullifier_value: pub [u8; 32],
    // YYYYMMDD as a number; 0 for "no lower bound".
    birth_from: pub u32,
    // YYYYMMDD as a number; 99999999 for "no upper bound".
    birth_to: pub u32,
    // ============ Private Inputs ============
    ci: [u8; 88],
    birth_date: [u8; 8],
) {
    verify_nullifier(ci, scope, nullifier_value);
    assert_birth_in_range(birth_date, birth_from, birth_to);
}
