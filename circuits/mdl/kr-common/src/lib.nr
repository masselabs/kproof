// ZKProofport: Korea Mobile ID (mDL) common helpers. v4 (age conditions v7).
//
// Shared by mdl_kr_ownership, mdl_kr_age, and mdl_kr_region.
//
// v4 change: nullifier formula simplified to OIDC-style keccak(keccak(ci) || scope).
// The previous formula used a coinbase_libs helper that required signal_hash
// (anti-replay) and a self_id_20 derived from ci || jti || pri || birth || address.
// Both of those require HS256 session anchoring (cx_integrity_root, cx_jti, cx_pri)
// which we cannot verify until the issuer HMAC secret is provisioned.
// The new formula is simpler and does not depend on HS256 at all.

use keccak256::keccak256;

// Fixed buffer sizes - inputs are UTF-8 / ASCII plaintext, zero-padded.
// All circuits and external provers (mobile mopro, gen_prover_toml.mjs)
// MUST follow these sizes exactly.
global CI_LEN: u32      = 88;
// TODO(HS256): Re-enable when the issuer HMAC secret is provisioned (RP shared
// secret. Currently disabled because no off-chain HS256 verifier exists,
// so cx_integrity_root cannot anchor anything meaningfully.
// global JTI_LEN: u32     = 40;
// global PRI_LEN: u32     = 44;
global NAME_MAX: u32    = 64;
global TELNO_MAX: u32   = 16;
global BIRTH_LEN: u32   = 8;
global ADDRESS_MAX: u32 = 256;

// TODO(HS256): Re-enable when the issuer HMAC secret is provisioned (RP shared
// secret. Currently disabled because no off-chain HS256 verifier exists,
// so cx_integrity_root cannot anchor anything meaningfully.
//
// keccak256(jti || pri) == public cx_integrity_root.
// The mobile ID answer carries jti+pri inside an HS256-signed envelope; this anchor
// links the proof to a specific CX session without exposing jti/pri.
//
// pub fn verify_cx_integrity(
//     jti: [u8; 40],
//     pri: [u8; 44],
//     cx_integrity_root: [u8; 32],
// ) {
//     let mut buf: [u8; 84] = [0u8; 84];
//     for i in 0..40 {
//         buf[i] = jti[i];
//     }
//     for i in 0..44 {
//         buf[40 + i] = pri[i];
//     }
//     let computed = keccak256(buf, 84);
//     assert(computed == cx_integrity_root, "CX integrity mismatch");
// }

// TODO(HS256): Re-enable when the issuer HMAC secret is provisioned (RP shared
// secret. Currently disabled because no off-chain HS256 verifier exists,
// so cx_integrity_root cannot anchor anything meaningfully.
//
// mdl_commit = keccak(ci || jti || pri || birth || address) - 436 bytes -
// then take the first 20 bytes as the self_id slot for the coinbase_libs
// nullifier helper. Birth and address are included so a prover cannot
// swap them after the mobile ID import.
//
// pub fn derive_self_id_20(
//     ci:      [u8; 88],
//     jti:     [u8; 40],
//     pri:     [u8; 44],
//     birth:   [u8; 8],
//     address: [u8; 256],
// ) -> [u8; 20] {
//     let mut buf: [u8; 436] = [0u8; 436];
//     for i in 0..88 {
//         buf[i] = ci[i];
//     }
//     for i in 0..40 {
//         buf[88 + i] = jti[i];
//     }
//     for i in 0..44 {
//         buf[128 + i] = pri[i];
//     }
//     for i in 0..8 {
//         buf[172 + i] = birth[i];
//     }
//     for i in 0..256 {
//         buf[180 + i] = address[i];
//     }
//     let commit = keccak256(buf, 436);
//     let mut id: [u8; 20] = [0u8; 20];
//     for i in 0..20 {
//         id[i] = commit[i];
//     }
//     id
// }

// Nullifier derivation (v4 - OIDC-style, no HS256 dependency).
//
// nullifier = keccak( keccak(ci) || scope )
//
// This mirrors the oidc-domain-attestation formula exactly
// (replacing `email` with `ci`). Properties:
//   - Same user (ci) + same scope  -> same nullifier (sybil resistance)
//   - Same user (ci) + diff scope  -> different nullifier
//   - Different user (ci) + same scope -> different nullifier
//
// `ci` is the Connecting Information issued for the person --
// a pseudonymous identifier stable across provider types for the same
// natural person.
pub fn verify_nullifier(ci: [u8; 88], scope: [u8; 32], nullifier: [u8; 32]) {
    let ci_hash: [u8; 32] = keccak256(ci, 88);

    let mut preimage: [u8; 64] = [0; 64];
    for i in 0..32 {
        preimage[i] = ci_hash[i];
    }
    for i in 0..32 {
        preimage[32 + i] = scope[i];
    }
    let expected: [u8; 32] = keccak256(preimage, 64);
    assert(nullifier == expected, "nullifier mismatch");
}

// Birth-date conditions (mdl_kr_age v7; design docs/age-conditions-design.md
// in kproof-dev).
//
// The holder's birth date is the ID's eight ASCII digits YYYYMMDD, positions
// 0..7 (0-3 year, 4-5 month, 6-7 day). Every byte must be a digit: a non-digit
// would make the value meaningless and could land inside any condition.
//
// A request is up to 16 conditions, each 12 bytes:
//   [0] kind   0 unused (all 12 bytes zero), 1 range, 2 digit set
//   [1] mask   bit i selects digit position i; the selected digits, in
//              position order, read as one number v
//   [2] group  0..15
//   [3] 0      reserved
//   [4..8]  from, u32 big-endian
//   [8..12] to,   u32 big-endian
// range:     from, to < 10^(selected digits); from <= to holds when
//            from <= v <= to, from > to (wrapping, e.g. month-day 1225..0105)
//            when v >= from or v <= to.
// digit set: one digit selected; from is a bitmap of the allowed digits
//            (1 <= from < 1024), to = 0; holds when bit v of from is set.
// Used conditions come first; an unused slot is all zero and no used slot
// follows one. The birth date passes when some group has at least one used
// condition and every used condition in it holds (AND inside a group, OR
// across groups). Any other value of any field fails the proof. The circuit
// reads no clock: an age is a date range the service computes itself.
global CONDITION_SLOTS: u32 = 16;
global CONDITION_BYTES: u32 = 12;
global GROUPS: u32 = 16;

fn birth_digits(birth: [u8; 8]) -> [u32; 8] {
    let mut digits: [u32; 8] = [0; 8];
    for i in 0..8 {
        let ch = birth[i];
        assert((ch >= 0x30) & (ch <= 0x39), "birth date is not eight digits");
        digits[i] = (ch as u32) - 0x30;
    }
    digits
}

fn be_u32(slot: [u8; 12], at: u32) -> u32 {
    let mut v: u32 = 0;
    for i in 0..4 {
        v = v * 256 + (slot[at + i] as u32);
    }
    v
}

// Whether one used condition holds for the birth digits; a malformed field
// fails the proof here.
fn condition_holds(slot: [u8; 12], digits: [u32; 8]) -> bool {
    let kind = slot[0];
    let mask = slot[1];
    let from = be_u32(slot, 4);
    let to = be_u32(slot, 8);
    assert((kind == 1) | (kind == 2), "malformed condition: kind");
    assert(mask != 0, "malformed condition: no digit selected");
    assert(slot[2] < (GROUPS as u8), "malformed condition: group");
    assert(slot[3] == 0, "malformed condition: reserved byte");

    let mut v: u32 = 0;
    let mut count: u32 = 0;
    // 10^count, kept as u64 so 10^8 fits beside every u32 bound.
    let mut limit: u64 = 1;
    for i in 0..8 {
        if ((mask >> (i as u8)) & 1) == 1 {
            v = v * 10 + digits[i];
            count += 1;
            limit *= 10;
        }
    }

    let mut holds = false;
    if kind == 1 {
        assert((from as u64) < limit, "malformed condition: from has more digits than selected");
        assert((to as u64) < limit, "malformed condition: to has more digits than selected");
        if from <= to {
            holds = (v >= from) & (v <= to);
        } else {
            holds = (v >= from) | (v <= to);
        }
    } else {
        assert(count == 1, "malformed condition: a digit set selects one digit");
        assert((from >= 1) & (from < 1024), "malformed condition: digit set bitmap");
        assert(to == 0, "malformed condition: digit set has a to");
        let mut bit: u32 = from;
        for d in 0..10 {
            if v == d {
                holds = (bit % 2) == 1;
            }
            bit = bit / 2;
        }
    }
    holds
}

pub fn assert_birth_conditions(birth: [u8; 8], conditions: [[u8; 12]; 16]) {
    let digits = birth_digits(birth);
    let mut unused_seen = false;
    let mut used: u32 = 0;
    let mut group_used: [bool; 16] = [false; 16];
    let mut group_holds: [bool; 16] = [true; 16];
    for k in 0..CONDITION_SLOTS {
        let slot = conditions[k];
        if slot[0] == 0 {
            for b in 0..CONDITION_BYTES {
                assert(slot[b] == 0, "malformed condition: an unused slot is not all zero");
            }
            unused_seen = true;
        } else {
            assert(!unused_seen, "malformed condition: a used slot after an unused one");
            let holds = condition_holds(slot, digits);
            let g = slot[2] as u32;
            group_used[g] = true;
            group_holds[g] = group_holds[g] & holds;
            used += 1;
        }
    }
    assert(used > 0, "no condition");
    let mut any = false;
    for g in 0..GROUPS {
        any = any | (group_used[g] & group_holds[g]);
    }
    assert(any, "the birth date meets no group of conditions");
}

// condition_set = keccak256(slot_1 || ... || slot_16), 192 bytes, in the
// order the service gave the conditions, unused slots last and all zero.
pub fn condition_set_hash(conditions: [[u8; 12]; 16]) -> [u8; 32] {
    let mut flat: [u8; 192] = [0u8; 192];
    for k in 0..16 {
        for b in 0..12 {
            flat[k * 12 + b] = conditions[k][b];
        }
    }
    keccak256(flat, 192)
}

// ---------------------------------------------------------------------------
// Region (mdl_kr_region). Korean road-name addresses are written in a fixed
// order (Enforcement Decree of the Road Name Address Act, Article 6 (1)):
// si/do, si/gun/gu, administrative gu / eup / myeon, road name, building
// number, detail, then an optional reference in parentheses at the end:
// "(legal dong)", "(legal dong, apartment complex)" or, in an eup/myeon,
// "(apartment complex)". The administrative levels are therefore the
// address's leading words, the legal dong is the first item of the trailing
// parenthesised group, the complex its last item, and the building the first
// word of the detail.
// ---------------------------------------------------------------------------

global REGION_LEVEL_MAX: u32 = 4;
global REGION_SET_MAX: u32 = 16;

fn is_space(ch: u8) -> bool {
    (ch == 0x20) | (ch == 0x09)
}

// The first `level` (1..=4) whitespace-separated words of `address`, joined by
// one space, zero-padded to 64 bytes. Runs of spaces or tabs count as one
// separator and leading ones are skipped; the first zero byte ends the
// address. Fails when the address has fewer than `level` words or the joined
// words exceed 64 bytes (never truncated: a truncated prefix could match
// another place).
pub fn address_prefix(address: [u8; 256], level: u32) -> [u8; 64] {
    assert((level >= 1) & (level <= REGION_LEVEL_MAX), "region level must be 1 to 4");
    let mut out: [u8; 64] = [0u8; 64];
    let mut out_len: u32 = 0;
    let mut words: u32 = 0;
    let mut in_word: bool = false;
    let mut ended: bool = false;
    for i in 0..256 {
        let ch = address[i];
        if ch == 0 {
            ended = true;
        }
        if !ended {
            if is_space(ch) {
                in_word = false;
            } else {
                if !in_word {
                    in_word = true;
                    words = words + 1;
                    if (words > 1) & (words <= level) {
                        assert(out_len < 64, "region prefix is longer than 64 bytes");
                        out[out_len] = 0x20;
                        out_len = out_len + 1;
                    }
                }
                if words <= level {
                    assert(out_len < 64, "region prefix is longer than 64 bytes");
                    out[out_len] = ch;
                    out_len = out_len + 1;
                }
            }
        }
    }
    assert(words >= level, "address has fewer words than the region level");
    out
}

// The trailing parenthesised reference: the group whose ")" is the last
// character that is not a space, and whose "(" is found by matching depth, so
// a complex name holding parentheses does not move it. Returns the indexes of
// that "(" and ")". Fails when the address does not end with ")" or the
// parentheses do not balance.
pub fn reference_group(address: [u8; 256]) -> (u32, u32) {
    let mut len: u32 = 256;
    let mut seen_zero: bool = false;
    for i in 0..256 {
        if !seen_zero & (address[i] == 0) {
            seen_zero = true;
            len = i;
        }
    }
    let mut last: u32 = 0;
    let mut has_last: bool = false;
    for i in 0..256 {
        if (i < len) & !is_space(address[i]) {
            last = i;
            has_last = true;
        }
    }
    assert(has_last, "address is empty");
    assert(address[last] == 0x29, "address does not end with a parenthesised reference");

    let mut depth: u32 = 0;
    let mut open: u32 = 0;
    let mut found: bool = false;
    for k in 0..256 {
        let i = 255 - k;
        if (i <= last) & !found {
            let ch = address[i];
            if ch == 0x29 {
                depth = depth + 1;
            } else if (ch == 0x28) & (depth > 0) {
                depth = depth - 1;
                if depth == 0 {
                    found = true;
                    open = i;
                }
            }
        }
    }
    assert(found, "the trailing parentheses do not balance");
    (open, last)
}

// The longest reference item read, spaces included: 64 bytes of name plus room
// for spacing. An item that runs past it fails rather than being cut short.
global ITEM_WINDOW: u32 = 96;

// The byte at `i`, or 0 past the end of the buffer.
fn byte_at(address: [u8; 256], i: u32) -> u8 {
    let mut ch: u8 = 0;
    if i < 256 {
        ch = address[i];
    }
    ch
}

// The first item of the trailing reference (between `open` and `last`) --
// the legal dong in "(legal dong)" or "(legal dong, complex)" -- trimmed of
// surrounding spaces, zero-padded to 64 bytes. The item ends at the first ","
// at the group's own depth or at its ")". Fails when the item is empty,
// exceeds 64 bytes, or does not end within the read window.
pub fn reference_first_item(address: [u8; 256], open: u32, last: u32) -> [u8; 64] {
    let mut out: [u8; 64] = [0u8; 64];
    let mut out_len: u32 = 0;
    let mut kept: u32 = 0;
    let mut inner: u32 = 0;
    let mut started: bool = false;
    let mut done: bool = false;
    for k in 0..ITEM_WINDOW {
        let i = open + 1 + k;
        if i >= last {
            done = true;
        }
        if !done {
            let ch = byte_at(address, i);
            if (ch == 0x2c) & (inner == 0) {
                done = true;
            } else {
                if ch == 0x28 {
                    inner = inner + 1;
                } else if (ch == 0x29) & (inner > 0) {
                    inner = inner - 1;
                }
                if started | !is_space(ch) {
                    started = true;
                    assert(out_len < 64, "reference item is longer than 64 bytes");
                    out[out_len] = ch;
                    out_len = out_len + 1;
                    if !is_space(ch) {
                        kept = out_len;
                    }
                }
            }
        }
    }
    assert(done, "reference item is longer than the read window");
    assert(kept > 0, "the reference item is empty");
    for j in 0..64 {
        if j >= kept {
            out[j] = 0;
        }
    }
    out
}

// The apartment complex: the last item of the trailing reference -- after its
// last "," at the group's own depth, or the whole group when it has none, as
// in an eup/myeon address "(complex)" -- with every space and tab removed,
// zero-padded to 64 bytes. Spaces are dropped because the same complex is
// written "가상마을아파트" on an ID and "가상마을 아파트" in the address
// register. With `after_comma` the reference must hold more than one item --
// "(dong, complex)" -- so a building outside any complex, whose reference is
// the dong alone, never offers its dong as a complex. Fails when the item is
// empty, exceeds 64 bytes or the read window, or `after_comma` is set and
// there is no comma.
pub fn reference_last_item_compact(address: [u8; 256], open: u32, last: u32, after_comma: bool) -> [u8; 64] {
    let mut start: u32 = open + 1;
    let mut has_comma: bool = false;
    let mut inner: u32 = 0;
    for i in 0..256 {
        if (i > open) & (i < last) {
            let ch = address[i];
            if ch == 0x28 {
                inner = inner + 1;
            } else if (ch == 0x29) & (inner > 0) {
                inner = inner - 1;
            } else if (ch == 0x2c) & (inner == 0) {
                start = i + 1;
                has_comma = true;
            }
        }
    }
    assert(has_comma | !after_comma, "the reference names no complex beside its dong");
    assert(last - start <= ITEM_WINDOW, "complex name is longer than the read window");
    let mut out: [u8; 64] = [0u8; 64];
    let mut out_len: u32 = 0;
    for k in 0..ITEM_WINDOW {
        let i = start + k;
        if i < last {
            let ch = byte_at(address, i);
            if !is_space(ch) {
                assert(out_len < 64, "complex name is longer than 64 bytes");
                out[out_len] = ch;
                out_len = out_len + 1;
            }
        }
    }
    assert(out_len > 0, "the complex name is empty");
    out
}

// Whether the prefix's last word ends in "읍" (EC 9D 8D) or "면" (EB A9 B4):
// an eup/myeon area, where the reference holds the complex alone.
pub fn ends_with_eup_myeon(prefix: [u8; 64]) -> bool {
    let mut len: u32 = 0;
    for i in 0..64 {
        if prefix[i] != 0 {
            len = i + 1;
        }
    }
    let mut eup = false;
    let mut myeon = false;
    if len >= 3 {
        let a = prefix[len - 3];
        let b = prefix[len - 2];
        let c = prefix[len - 1];
        eup = (a == 0xEC) & (b == 0x9D) & (c == 0x8D);
        myeon = (a == 0xEB) & (b == 0xA9) & (c == 0xB4);
    }
    eup | myeon
}

// The building: the first word of the detail address, which follows the first
// "," before the trailing reference (whose "(" is at `open`) -- "101동" in
// "경기도 가상시 가상로 100, 101동 1001호 (가상동, 가상마을아파트)" -- ending at a
// space, a tab or the reference, zero-padded to 32 bytes. Fails when the
// address has no detail before its reference, or the word exceeds 32 bytes.
pub fn detail_first_word(address: [u8; 256], open: u32) -> [u8; 32] {
    let mut comma: u32 = 0;
    let mut has_comma: bool = false;
    for i in 0..256 {
        if (i < open) & !has_comma & (address[i] == 0x2c) {
            comma = i;
            has_comma = true;
        }
    }
    assert(has_comma, "the address has no detail before its reference");
    // The word starts at the first byte after the comma that is not a space.
    let mut begin: u32 = open;
    let mut found: bool = false;
    for i in 0..256 {
        if (i > comma) & (i < open) & !found & !is_space(address[i]) {
            begin = i;
            found = true;
        }
    }
    assert(found, "the detail address is empty");
    let mut out: [u8; 32] = [0u8; 32];
    let mut done: bool = false;
    for k in 0..32 {
        let i = begin + k;
        if i >= open {
            done = true;
        }
        if !done {
            let ch = byte_at(address, i);
            if is_space(ch) {
                done = true;
            } else {
                out[k] = ch;
            }
        }
    }
    let i = begin + 32;
    assert(done | (i >= open) | is_space(byte_at(address, i)), "building is longer than 32 bytes");
    out
}

// keccak256(prefix64 || dong64 || complex64 || building32): one region entry.
// A part the entry does not name is all zero.
pub fn region_entry(prefix: [u8; 64], dong: [u8; 64], complex: [u8; 64], building: [u8; 32]) -> [u8; 32] {
    let mut pre: [u8; 224] = [0u8; 224];
    for i in 0..64 {
        pre[i] = prefix[i];
        pre[64 + i] = dong[i];
        pre[128 + i] = complex[i];
    }
    for i in 0..32 {
        pre[192 + i] = building[i];
    }
    keccak256(pre, 224)
}

// keccak256 of the 16 entries, in the order given (the SDK sorts them),
// unused slots all zero.
pub fn region_set_hash(entries: [[u8; 32]; 16]) -> [u8; 32] {
    let mut flat: [u8; 512] = [0u8; 512];
    for k in 0..16 {
        for b in 0..32 {
            flat[k * 32 + b] = entries[k][b];
        }
    }
    keccak256(flat, 512)
}

// Selective disclosure commitment.
//
// The user or dApp pre-computes
//   owner_commit = keccak(flag || masked(name) || masked(telno) ||
//                         masked(birth) || masked(sex))
// off-circuit and supplies it as a PUBLIC input. The circuit recomputes
// the same hash from the mDL values (private, bound into mdl_commit)
// and asserts equality. Expected plaintext values are NEVER fed into
// the circuit, so the proof and witness never contain user PII.
//
//   Buffer layout (89 bytes): name(64) || telno(16) || birth(8) || sex(1).
//   A bit not set in disclose_flags forces the corresponding slot to
//   zero. The flag byte is prepended to the hash input so distinct
//   (flag, value) combinations produce distinct commits.
//
//   disclose_flags == 0 -> owner_commit MUST be the 32-byte zero hash
//   (anonymous mode). Otherwise the recomputed hash must match.
pub fn assert_owner_commit(
    disclose_flags: u8,
    // mDL values (private, bound into mdl_commit)
    name:           [u8; 64],
    birth:          [u8; 8],
    sex:            u8,
    telno:          [u8; 16],
    owner_commit:   [u8; 32],
) {
    let mask_name  = ((disclose_flags & 0x01) as u32 != 0) as u32;
    let mask_birth = ((disclose_flags & 0x02) as u32 != 0) as u32;
    let mask_sex   = ((disclose_flags & 0x04) as u32 != 0) as u32;
    let mask_telno = ((disclose_flags & 0x08) as u32 != 0) as u32;

    // owner_commit = keccak(flag || masked(name) || masked(telno) ||
    //                       masked(birth) || masked(sex))
    // Order is name -> telno -> birth -> sex (89 bytes total).
    let mut owner_buf: [u8; 89] = [0u8; 89];
    for i in 0..64 {
        owner_buf[i] = (name[i] as u32 * mask_name) as u8;
    }
    for i in 0..16 {
        owner_buf[64 + i] = (telno[i] as u32 * mask_telno) as u8;
    }
    for i in 0..8 {
        owner_buf[80 + i] = (birth[i] as u32 * mask_birth) as u8;
    }
    owner_buf[88] = (sex as u32 * mask_sex) as u8;

    if disclose_flags == 0 {
        let zero: [u8; 32] = [0u8; 32];
        assert(owner_commit == zero, "Anonymous mode requires zero owner_commit");
    } else {
        let mut commit_buf: [u8; 90] = [0u8; 90];
        commit_buf[0] = disclose_flags;
        for i in 0..89 {
            commit_buf[1 + i] = owner_buf[i];
        }
        let computed = keccak256(commit_buf, 90);
        assert(computed == owner_commit, "Owner commit mismatch");
    }
}
