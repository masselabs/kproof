// KProof: Korea Mobile ID - region predicate v5.
//
// The holder's address lies in one of the areas a service lists. An area is
// the address's first `level` words (si/do, si/gun/gu, administrative gu,
// eup/myeon: 1 to 4 words), optionally together with the legal dong from the
// address's trailing parenthesised reference. Up to 16 areas; the service's
// list is committed by `region_set` and the proof does not say which one
// matched.
//
//   entry      = keccak256(prefix64 || dong64)   dong64 all zero without a dong
//   region_set = keccak256(entry_1 || ... || entry_16)   sorted, unused all zero
//
// The nullifier is keccak(keccak(ci) || scope), as in the other mdl circuits.
// No issuer signature is checked (none of the mdl circuits does).

use mdl_kr_common::{address_prefix, reference_first_item, region_entry, region_set_hash, verify_nullifier};

fn main(
    // ============ Public Inputs ============
    scope: pub [u8; 32],
    nullifier_value: pub [u8; 32],
    region_set: pub [u8; 32],
    // ============ Private Inputs ============
    ci: [u8; 88],
    address: [u8; 256],
    // How many leading words the service's areas have (1..=4); every listed
    // area has this many, so a different value cannot match any of them.
    level: u32,
    // Whether the service's areas name a legal dong; same reasoning.
    with_dong: bool,
    // The service's entries, as the SDK orders them, unused slots all zero.
    regions: [[u8; 32]; 16],
) {
    verify_nullifier(ci, scope, nullifier_value);

    assert(region_set_hash(regions) == region_set, "region set mismatch");

    let prefix = address_prefix(address, level);
    let mut dong: [u8; 64] = [0u8; 64];
    if with_dong {
        // A dong name repeats across si/gun/gu; it means something only with one.
        assert(level >= 2, "a dong is matched together with its si/gun/gu");
        dong = reference_first_item(address);
    }
    let entry = region_entry(prefix, dong);

    let mut member: bool = false;
    for k in 0..16 {
        if regions[k] == entry {
            member = true;
        }
    }
    assert(member, "Region mismatch");
}
