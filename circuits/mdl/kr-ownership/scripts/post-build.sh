#!/bin/bash
# mdl_kr_ownership — acceptance tests (v5: issuer-signed name + birth entries).
#
# Predicate under test: selective disclosure (disclose_flags + owner_commit)
# over the SIGNED name and birth (telno and sex are on no signed entry and
# stay free private inputs; see the design document's open items), plus the
# issuer signature on both entries and the two nullifiers computed from them.
#
# Groups:
#   A — every disclose_flags value 0x00..0x0F passes with a correctly
#       recomputed owner_commit (zero when flags == 0).
#   B — owner_commit tamper paths; a birth changed after signing.
#   C — off-circuit owner_commit matching against the signed values.
#   L — entries at the longest measured envelope (904 B) with the largest name.
#   S_NAME / S_BIRTH — the issuer-signature matrix on each entry.
#   R / N — accepted keys, valid_on, and the two nullifiers.
#
# Every FAIL case names the assertion it must stop at (mdl/scripts/acceptance.sh).
set -u
GEN_CIRCUIT=ownership
# shellcheck disable=SC1091
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/scripts/acceptance.sh"

echo ""
echo "mdl_kr_ownership — acceptance tests (v5, issuer-signed)"
echo ""

echo "  Group A — disclose_flags coverage"
for hex in 00 01 02 03 04 05 06 07 08 09 0A 0B 0C 0D 0E 0F; do
  run_case "A_flags_0x${hex}" PASS --flags "0x${hex}"
done

echo ""
echo "  Group B — owner_commit tamper"
run_case "B_corrupt_owner_commit" FAIL "Owner commit mismatch" --flags 0x0F --corrupt-owner-commit
run_case "B_anon_with_nonzero"    FAIL "Anonymous mode requires zero owner_commit" --flags 0x00 --anon-with-nonzero
run_case "B_nonanon_with_zero"    FAIL "Owner commit mismatch" --flags 0x0F --nonanon-with-zero
run_case "B_birth_changed"        FAIL "issuer signature invalid" --flags 0x0F --tamper "birth:value-byte-last"
run_case "B_name_changed"         FAIL "issuer signature invalid" --flags 0x0F --tamper "name:value-byte"

echo ""
echo "  Group C — owner_commit against the signed values"
run_case "C_wrong_name_flag_set"     FAIL "Owner commit mismatch" --flags 0x01 --expected-name "다른사람"
run_case "C_wrong_birth_flag_set"    FAIL "Owner commit mismatch" --flags 0x02 --expected-birth "20000101"
run_case "C_wrong_sex_flag_set"      FAIL "Owner commit mismatch" --flags 0x04 --expected-sex "X"
run_case "C_wrong_telno_flag_set"    FAIL "Owner commit mismatch" --flags 0x08 --expected-telno "01099999999"
run_case "C_wrong_name_but_flag_off" PASS --flags 0x02 --expected-name "다른사람"
run_case "C_all_match_flags_full"    PASS --flags 0x0F
# The verifier library's own signed vectors (홍길동, 1990-01-01), disclosed.
run_case "C_library_vectors"         PASS --library-vectors --flags 0x03
run_case "C_library_vectors_wrong"   FAIL "Owner commit mismatch" --library-vectors --flags 0x02 --expected-birth "19850615"

echo ""
echo "  Group L — real envelope length"
NAME64="$(printf '가%.0s' $(seq 1 21))A"
run_case "L_envelope_904_name_64"  PASS --flags 0x01 --envelope 904 --name "$NAME64"
run_case "L_name_65_refused"       FAIL "value length out of range" --flags 0x00 --envelope 904 --name "${NAME64}B"

issuer_signature_cases name --flags 0x00
issuer_signature_cases birth --flags 0x00
nullifier_cases --flags 0x00
status_cases --flags 0x00

finish_acceptance A_flags_0x00
