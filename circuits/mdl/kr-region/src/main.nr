// KProof: Korea Mobile ID - region predicate v7 (issuer-signed).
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
// v7: the address is the value of the ID's `address` entry, signed by an
// issuer key in the tree under `issuer_root`; the `name` and `birth` entries
// of the same holder are checked too, because the name-birth nullifier is
// computed from them. No entry may have expired on `valid_on`. The two
// nullifiers are computed from the signed values (mdl_kr_issuer_sig), not
// supplied. The circuit cannot tell an older address entry from a newer one:
// the app always proves with the newest (design document, attack 11).
// Status: the credential of the name and birth entries and the credential of
// the address entry (an address-update credential has its own VC id; when the
// address comes from the same credential the app sends the same statement
// twice) each carry a status statement the KProof server signed, whose
// window holds `valid_on`.
// Design: docs/issuer-signature-circuit-design.md in kproof-dev.

use mdl_kr_common::{
    address_prefix, detail_first_word, ends_with_eup_myeon, reference_first_item, reference_group,
    reference_last_item_compact, region_entry, region_set_hash,
};
use mdl_kr_issuer_sig::{
    ADDRESS_ENTRY_MAX, ADDRESS_MAX, assert_nullifiers, assert_same_holder, assert_status,
    assert_status_key, BIRTH_ENTRY_MAX, HOLDER_MAX, NAME_ENTRY_MAX, read_vc_id, signed_claim,
    signed_name_birth, SignedEntry, StatusStatement,
};

fn main(
    // ============ Public Inputs ============
    scope: pub [u8; 32],
    // keccak(keccak("kproof/nullifier/name-birth/v1" || name64 || birth8) || scope)
    nullifier_name_birth: pub [u8; 32],
    region_set: pub [u8; 32],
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
    address_entry: SignedEntry<ADDRESS_ENTRY_MAX>,
    // How many leading words the service's areas have (1..=4); every listed
    // area has this many, so a different value cannot match any of them.
    level: u32,
    // Which further parts the service's areas name; same reasoning.
    with_dong: bool,
    with_complex: bool,
    with_building: bool,
    // The service's entries, as the SDK orders them, unused slots all zero.
    regions: [[u8; 32]; 16],
    status_key_x: [u8; 32],
    status_key_y: [u8; 32],
    // The statement for the credential of the name and birth entries.
    status: StatusStatement,
    // The statement for the credential of the address entry.
    address_status: StatusStatement,
) {
    let (name, birth_date, holder, vc_id, vc_id_len) =
        signed_name_birth(name_entry, birth_entry, issuer_root, valid_on);
    assert_status_key(status_key_x, status_key_y, status_key);
    assert_status(vc_id, vc_id_len, status, status_key_x, status_key_y, valid_on);
    let (address, address_holder): ([u8; ADDRESS_MAX], [u8; HOLDER_MAX]) =
        signed_claim(address_entry, "address".as_bytes(), issuer_root, valid_on);
    assert_same_holder(holder, address_holder);
    let address_vc_id = read_vc_id(address_entry);
    assert_status(
        address_vc_id,
        address_entry.id_len,
        address_status,
        status_key_x,
        status_key_y,
        valid_on,
    );
    assert_nullifiers(name, birth_date, holder, scope, nullifier_name_birth, nullifier_holder);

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
