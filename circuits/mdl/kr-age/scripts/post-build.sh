#!/bin/bash
# mdl_kr_age — acceptance tests (v8: issuer-signed name + birth entries,
# birth-date conditions).
#
# Predicate under test (mdl_kr_common::assert_birth_conditions): up to 16
# conditions on chosen digits of the birth date YYYYMMDD -- a range, wrapping
# when from > to, or a set of allowed digits for one digit -- AND inside a
# group, OR across groups, committed by condition_set; always anonymous. The
# holder (gen.mjs, made up) was born 1985-06-15; the birth date is the value
# of a signed birth entry, never a free input.
#
# Groups:
#   A — the design's examples on this holder.
#   B — boundaries of the conditions.
#   M — every malformed condition field (each must fail at its own check).
#   C — tamper: condition_set, a birth digit changed after signing, an
#       issuer-signed birth that is not eight digits; the library's vectors.
#   L — entries at the longest measured envelope (904 B) with the largest values.
#   S_NAME / S_BIRTH — the issuer-signature matrix on each entry.
#   R / N — accepted keys, valid_on, and the two nullifiers.
#
# Every FAIL case names the assertion it must stop at (mdl/scripts/acceptance.sh).
set -u
GEN_CIRCUIT=age
# shellcheck disable=SC1091
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/scripts/acceptance.sh"

echo ""
echo "mdl_kr_age — acceptance tests (v8, issuer-signed, birth-date conditions)"
echo ""

# The holder (gen.mjs DEMO_RESPONSE, made up) was born 1985-06-15.
OPEN="range:YYYYMMDD:0:99999999"

# ─────────────────────────────────────────────────────────────────────────
# Group A — the design's examples (docs/age-conditions-design.md).
# ─────────────────────────────────────────────────────────────────────────
echo "  Group A — examples (born 19850615)"
run_case "A_born_in_1985"          PASS --conditions "range:YYYYMMDD:19850101:19851231:0"
# International age 19 or older on 2026-12-09: born on or before 2007-12-09.
run_case "A_intl_19_or_older"      PASS --conditions "range:YYYYMMDD:0:20071209:0"
# In their 40s on 2026-12-09: born 1976-12-10 .. 1986-12-09.
run_case "A_forties"               PASS --conditions "range:YYYYMMDD:19761210:19861209:0"
run_case "A_under_40"              FAIL "the birth date meets no group of conditions" --conditions "range:YYYYMMDD:19861210:99999999:0"
run_case "A_birthday_0615"         PASS --conditions "range:MMDD:0615:0615:0"
run_case "A_birthday_0130"         FAIL "the birth date meets no group of conditions" --conditions "range:MMDD:0130:0130:0"
run_case "A_months_04_to_06"       PASS --conditions "range:MM:04:06:0"
run_case "A_months_01_to_03"       FAIL "the birth date meets no group of conditions" --conditions "range:MM:01:03:0"
run_case "A_wrap_1225_0105"        FAIL "the birth date meets no group of conditions" --conditions "range:MMDD:1225:0105:0"
run_case "A_wrap_0601_0105"        PASS --conditions "range:MMDD:0601:0105:0"
run_case "A_even_year"             FAIL "the birth date meets no group of conditions" --conditions "set:___Y____:0.2.4.6.8:0"
run_case "A_odd_year"              PASS --conditions "set:___Y____:1.3.5.7.9:0"
run_case "A_1980s_decade"          PASS --conditions "range:YYY_____:198:198:0"
run_case "A_1980s_and_june"        PASS --conditions "range:YYYYMMDD:19800101:19891231:0;range:MM:06:06:0"
run_case "A_1980s_and_january"     FAIL "the birth date meets no group of conditions" --conditions "range:YYYYMMDD:19800101:19891231:0;range:MM:01:01:0"
run_case "A_january_or_december"   FAIL "the birth date meets no group of conditions" --conditions "range:MM:01:01:0;range:MM:12:12:1"
run_case "A_second_group_holds"    PASS --conditions "range:MM:12:12:0;range:MM:06:06:1"
# Groups need not be contiguous; a group with one failing condition fails
# even when another of its conditions holds.
run_case "A_groups_3_and_9"        PASS --conditions "range:MM:06:06:3;range:MM:01:01:9;range:DD:15:15:3"
run_case "A_group_half_fails"      FAIL "the birth date meets no group of conditions" --conditions "range:MM:06:06:3;range:DD:16:16:3"
run_case "A_even_year_or_june"     PASS --conditions "set:___Y____:0.2.4.6.8:0;range:MM:06:06:1"

# ─────────────────────────────────────────────────────────────────────────
# Group B — boundaries.
# ─────────────────────────────────────────────────────────────────────────
echo ""
echo "  Group B — boundaries"
run_case "B_v_equals_from"         PASS --conditions "range:YYYYMMDD:19850615:99999999:0"
run_case "B_from_day_after"        FAIL "the birth date meets no group of conditions" --conditions "range:YYYYMMDD:19850616:99999999:0"
run_case "B_v_equals_to"           PASS --conditions "range:YYYYMMDD:0:19850615:0"
run_case "B_to_day_before"         FAIL "the birth date meets no group of conditions" --conditions "range:YYYYMMDD:0:19850614:0"
run_case "B_from_equals_to"        PASS --conditions "range:YYYYMMDD:19850615:19850615:0"
run_case "B_open_both"             PASS --conditions "$OPEN:0"
run_case "B_wrap_edge_to"          PASS --conditions "range:MMDD:1225:0615:0"
run_case "B_wrap_edge_from"        PASS --conditions "range:MMDD:0615:0105:0"
run_case "B_wrap_one_outside"      FAIL "the birth date meets no group of conditions" --conditions "range:MMDD:0616:0614:0"
run_case "B_largest_values"        PASS --conditions "range:YYYYMMDD:0:99999999:15;range:MMDD:0:9999:15;range:___Y____:0:9:15"
SIXTEEN=""; for i in $(seq 1 16); do SIXTEEN="$SIXTEEN$OPEN:0;"; done
run_case "B_sixteen_conditions"    PASS --conditions "$SIXTEEN"
run_case "B_sixteen_last_fails"    FAIL "the birth date meets no group of conditions" --conditions "${SIXTEEN%$OPEN:0;}range:MM:01:01:0;"
run_case "B_raw_digit_set_5"       PASS --conditions-raw "2,8,0,0,32,0"

# ─────────────────────────────────────────────────────────────────────────
# Group M — malformed conditions (every one must fail).
# ─────────────────────────────────────────────────────────────────────────
echo ""
echo "  Group M — malformed conditions"
run_case "M_kind_3"                FAIL "malformed condition: kind" --conditions-raw "3,255,0,0,0,99999999"
run_case "M_mask_0"                FAIL "malformed condition: no digit selected" --conditions-raw "1,0,0,0,0,0"
run_case "M_group_16"              FAIL "malformed condition: group" --conditions-raw "1,255,16,0,0,99999999"
run_case "M_reserved_byte"         FAIL "malformed condition: reserved byte" --conditions-raw "1,255,0,1,0,99999999"
run_case "M_from_over_digits"      FAIL "malformed condition: from has more digits than selected" --conditions "range:MM:100:100:0"
run_case "M_to_over_digits"        FAIL "malformed condition: to has more digits than selected" --conditions "range:MM:01:100:0"
run_case "M_to_over_eight_digits"  FAIL "malformed condition: to has more digits than selected" --conditions-raw "1,255,0,0,0,100000000"
run_case "M_set_two_digits"        FAIL "malformed condition: a digit set selects one digit" --conditions "set:MM:0.6:0"
run_case "M_set_bitmap_0"          FAIL "malformed condition: digit set bitmap" --conditions-raw "2,8,0,0,0,0"
run_case "M_set_bitmap_1024"       FAIL "malformed condition: digit set bitmap" --conditions-raw "2,8,0,0,1024,0"
run_case "M_set_with_to"           FAIL "malformed condition: digit set has a to" --conditions-raw "2,8,0,0,32,1"
run_case "M_used_after_unused"     FAIL "malformed condition: a used slot after an unused one" --conditions-raw "0,0,0,0,0,0;1,255,0,0,0,99999999"
run_case "M_all_unused"            FAIL "no condition" --conditions-raw "0,0,0,0,0,0"
run_case "M_unused_not_zero"       FAIL "malformed condition: an unused slot is not all zero" --conditions-raw "1,255,0,0,0,99999999;0,255,0,0,0,0"

# ─────────────────────────────────────────────────────────────────────────
# Group C — tamper paths.
# ─────────────────────────────────────────────────────────────────────────
echo ""
echo "  Group C — tamper"
run_case "C_condition_set_mismatch" FAIL "condition set mismatch" --conditions "$OPEN:0" --corrupt-set
# A birth digit changed after the issuer signed it.
run_case "C_birth_day_changed"     FAIL "issuer signature invalid" --conditions "range:YYYYMMDD:19850101:19851231:0" --tamper "birth:value-byte-last"
run_case "C_birth_year_changed"    FAIL "issuer signature invalid" --conditions "range:YYYYMMDD:19850101:19851231:0" --tamper "birth:value-byte"
# Signed as given: an issuer-signed birth that is not eight digits never meets a condition.
run_case "C_signed_nondigit_birth" FAIL "birth date is not eight digits" --conditions "$OPEN:0" --birth "198506:5"
# The verifier library's own signed vectors (born 1990-01-01), its key at index 5.
run_case "C_library_vectors"       PASS --library-vectors --conditions "range:YYYYMMDD:19900101:19901231:0"
run_case "C_library_vectors_out"   FAIL "the birth date meets no group of conditions" --library-vectors --conditions "range:YYYYMMDD:19850101:19851231:0"

# ─────────────────────────────────────────────────────────────────────────
# Group L — the longest measured envelope (904 B, a dev driver licence entry measured
# 2026-12-10) with the largest name the circuit takes (64 B).
# ─────────────────────────────────────────────────────────────────────────
echo ""
echo "  Group L — real envelope length"
NAME64="$(printf '가%.0s' $(seq 1 21))A"
run_case "L_envelope_904_name_64"  PASS --envelope 904 --name "$NAME64"
run_case "L_name_65_refused"       FAIL "value length out of range" --envelope 904 --name "${NAME64}B"

issuer_signature_cases name
issuer_signature_cases birth
nullifier_cases
status_cases

finish_acceptance A_born_in_1985
