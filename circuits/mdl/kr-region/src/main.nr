// KProof: Korea Mobile ID - region predicate v6.
//
// The holder's address lies in one of the areas a service lists. An area is
// the address's first `level` words (si/do, si/gun/gu, administrative gu,
// eup/myeon: 1 to 4 words), optionally together with
//   - the legal dong: the first item of the trailing "(dong, complex)",
//   - the apartment complex: that reference's last item, spaces removed,
//   - the building: the first word of the detail address ("910동").
// Up to 16 areas; the service's list is committed by `region_set` and the
// proof does not say which one matched. Every area in a list names the same
// parts; the unit number is never one of them.
//
//   entry      = keccak256(prefix64 || dong64 || complex64 || building32)
//                a part the entry does not name is all zero
//   region_set = keccak256(entry_1 || ... || entry_16)   sorted, unused all zero
//
// The nullifier is keccak(keccak(ci) || scope), as in the other mdl circuits.
// No issuer signature is checked (none of the mdl circuits does).

use mdl_kr_common::{
    address_prefix, detail_first_word, ends_with_eup_myeon, reference_first_item, reference_group,
    reference_last_item_compact,
    region_entry, region_set_hash, verify_nullifier,
};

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
    // Which further parts the service's areas name; same reasoning.
    with_dong: bool,
    with_complex: bool,
    with_building: bool,
    // The service's entries, as the SDK orders them, unused slots all zero.
    regions: [[u8; 32]; 16],
) {
    verify_nullifier(ci, scope, nullifier_value);

    assert(region_set_hash(regions) == region_set, "region set mismatch");

    let prefix = address_prefix(address, level);
    // The trailing reference, found once; an address without one fails only
    // when a part that lives in or before it is asked for.
    let mut open: u32 = 0;
    let mut last: u32 = 0;
    if with_dong | with_complex | with_building {
        let (o, l) = reference_group(address);
        open = o;
        last = l;
    }
    let mut dong: [u8; 64] = [0u8; 64];
    if with_dong {
        // A dong name repeats across si/gun/gu; it means something only with one.
        assert(level >= 2, "a dong is matched together with its si/gun/gu");
        dong = reference_first_item(address, open, last);
    }
    let mut complex: [u8; 64] = [0u8; 64];
    if with_complex {
        // Complex names repeat across the country, too.
        assert(level >= 2, "a complex is matched together with its si/gun/gu");
        // Without a dong, only an eup/myeon area: in a dong area the reference
        // of a building outside any complex is "(dong)", one item, and that
        // dong must never stand in for a complex of the same name.
        assert(with_dong | ends_with_eup_myeon(prefix), "a complex without a dong needs an eup/myeon area");
        // Beside a dong the complex is the reference's second item, never its only one.
        complex = reference_last_item_compact(address, open, last, with_dong);
    }
    let mut building: [u8; 32] = [0u8; 32];
    if with_building {
        // "101동" exists in almost every complex.
        assert(with_complex, "a building is matched together with its complex");
        building = detail_first_word(address, open);
    }
    let entry = region_entry(prefix, dong, complex, building);

    let mut member: bool = false;
    for k in 0..16 {
        if regions[k] == entry {
            member = true;
        }
    }
    assert(member, "Region mismatch");
}
