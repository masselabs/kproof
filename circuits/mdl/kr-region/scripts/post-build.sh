#!/bin/bash
# mdl_kr_region — acceptance tests (v7: issuer-signed name, birth and address entries).
#
# Predicate under test: the address's first `level` words (1-4), with the
# legal dong (first item of the trailing "(dong, complex)" reference), the
# complex (its last item, spaces removed) and the building (first word of the
# detail address) when the service asks for them, hash to an entry of the
# service's list (up to 16), which the public region_set commits. Always
# anonymous. The address is the value of a signed address entry, never a free
# input; a tab in it is written \t in the signed JSON, which the circuit
# refuses (such an ID cannot prove), so the v6 tab cases now fail there.
#
# The holder is gen.mjs's made-up holder, whose address is
#   경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동, 가상마을아파트)
#
# Groups:
#   A — level 1..4 match / mismatch, and the list (one of several).
#   B — legal dong.
#   C — address normalisation and limits (spaces, 64-byte prefix).
#   D — tamper paths: the prover's claims, the committed set, the address
#       changed after signing.
#   F — apartment complex and building.
#   L — entries at the longest measured envelope (904 B) with the largest values.
#   S_NAME / S_BIRTH / S_ADDRESS — the issuer-signature matrix on each entry.
#   R / N — accepted keys, valid_on, and the two nullifiers.
#
# Every FAIL case names the assertion it must stop at (mdl/scripts/acceptance.sh).
set -u
GEN_CIRCUIT=region
# shellcheck disable=SC1091
. "$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)/scripts/acceptance.sh"

TAB=$(printf '\t')

echo ""
echo "mdl_kr_region — acceptance tests (v7, issuer-signed)"
echo ""

ADDR="경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동, 가상마을아파트)"

# ─────────────────────────────────────────────────────────────────────────
# Group A — levels and lists.
# ─────────────────────────────────────────────────────────────────────────
echo "  Group A — area by level, one of several"
run_case "A_level1_match"        PASS --regions "경기도"
run_case "A_level1_mismatch"     FAIL "Region mismatch" --regions "서울특별시"
run_case "A_level2_match"        PASS --regions "경기도 성남시"
run_case "A_level2_mismatch"     FAIL "Region mismatch" --regions "경기도 수원시"
run_case "A_level3_match"        PASS --regions "경기도 성남시 분당구"
run_case "A_level3_sibling"      FAIL "Region mismatch" --regions "경기도 성남시 수정구"
run_case "A_level4_road_word"    PASS --regions "경기도 성남시 분당구 가상로"
run_case "A_list_one_of_three"   PASS --regions "서울특별시 강남구;경기도 성남시;부산광역시 해운대구"
run_case "A_list_none_of_three"  FAIL "Region mismatch" --regions "서울특별시 강남구;경기도 수원시;부산광역시 해운대구"
run_case "A_list_sixteen_last"   PASS --regions "서울특별시 종로구;서울특별시 중구;서울특별시 용산구;서울특별시 성동구;서울특별시 광진구;서울특별시 동대문구;서울특별시 중랑구;서울특별시 성북구;서울특별시 강북구;서울특별시 도봉구;서울특별시 노원구;서울특별시 은평구;서울특별시 서대문구;서울특별시 마포구;서울특별시 양천구;경기도 성남시"
run_case "A_word_boundary"       FAIL "Region mismatch" --regions "경기도 성남" --address-override "경기도 성남시 분당구 가상로 100"
run_case "A_level_too_deep"      FAIL "address has fewer words than the region level" --regions "경기도 성남시 분당구 가상로" --address-override "경기도 성남시 분당구"
run_case "A_level5_refused"      FAIL "region level must be 1 to 4" --regions "경기도 성남시 분당구 가상로 100,"

# ─────────────────────────────────────────────────────────────────────────
# Group B — legal dong.
# ─────────────────────────────────────────────────────────────────────────
echo ""
echo "  Group B — legal dong"
run_case "B_dong_match"          PASS --regions "경기도 성남시 분당구:가상동"
run_case "B_dong_level2"         PASS --regions "경기도 성남시:가상동"
run_case "B_dong_wrong"          FAIL "Region mismatch" --regions "경기도 성남시 분당구:역삼동"
run_case "B_dong_wrong_gu"       FAIL "Region mismatch" --regions "경기도 성남시 수정구:가상동"
run_case "B_dong_detail_not_it"  FAIL "Region mismatch" --regions "경기도 성남시 분당구:101동"
run_case "B_dong_level1_refused" FAIL "a dong is matched together with its si/gun/gu" --regions "경기도:가상동"
run_case "B_dong_in_list"        PASS --regions "서울특별시 강남구:역삼동;경기도 성남시:가상동"
# A list mixing word counts cannot all match one level (the SDK refuses it; the circuit cannot satisfy it either).
run_case "B_mixed_levels_list"   FAIL "Region mismatch" --regions "서울특별시 강남구:역삼동;경기도 성남시 분당구:가상동"
run_case "B_dong_only_ref"       PASS --regions "경기도 성남시 분당구:가상동" --address-override "경기도 성남시 분당구 가상로 100 (가상동)"
run_case "B_dong_ref_spaces"     PASS --regions "경기도 성남시 분당구:가상동" --address-override "경기도 성남시 분당구 가상로 100 (  가상동 ,  가상마을아파트 )   "
run_case "B_dong_complex_parens" PASS --regions "경기도 성남시 분당구:가상동" --address-override "경기도 성남시 분당구 가상로 100 (가상동, 가상마을(2단지))"
run_case "B_dong_no_reference"   FAIL "address does not end with a parenthesised reference" --regions "경기도 성남시 분당구:가상동" --address-override "경기도 성남시 분당구 가상로 100, 101동 1001호"
run_case "B_dong_not_at_end"     FAIL "address does not end with a parenthesised reference" --regions "경기도 성남시 분당구:가상동" --address-override "경기도 성남시 분당구 가상로 100 (가상동) 1001호"
run_case "B_dong_unbalanced"     FAIL "the trailing parentheses do not balance" --regions "경기도 성남시 분당구:가상동" --address-override "경기도 성남시 분당구 가상로 100 가상동)"
run_case "B_dong_empty_item"     FAIL "the reference item is empty" --regions "경기도 성남시 분당구:가상동" --address-override "경기도 성남시 분당구 가상로 100 (, 가상마을아파트)"
run_case "B_area_ignores_dong"   PASS --regions "경기도 성남시 분당구" --address-override "경기도 성남시 분당구 가상로 100, 101동 1001호"

# ─────────────────────────────────────────────────────────────────────────
# Group C — normalisation and limits.
# ─────────────────────────────────────────────────────────────────────────
echo ""
echo "  Group C — address normalisation and limits"
run_case "C_leading_space"       PASS --regions "경기도 성남시" --address-override " 경기도 성남시 분당구 가상로 100"
run_case "C_leading_tab"         FAIL "value needs JSON escaping" --regions "경기도 성남시" --address-override "${TAB}경기도 성남시 분당구 가상로 100"
run_case "C_double_space_tab"    FAIL "value needs JSON escaping" --regions "경기도 성남시" --address-override "경기도  ${TAB} 성남시 분당구 가상로 100"
run_case "C_empty_address"       FAIL "value length out of range" --regions "경기도" --address-override ""
run_case "C_no_whitespace"       FAIL "Region mismatch" --regions "경기도" --address-override "경기도성남시분당구가상로100"
# "경기도 " is 10 bytes, 18 Hangul are 54: exactly 64. One more byte overflows.
run_case "C_prefix_exactly_64"   PASS --regions "경기도 가나다라마바사아자차카타파하가나다시" --address-override "경기도 가나다라마바사아자차카타파하가나다시 가상로 1"
run_case "C_prefix_65_refused"   FAIL "region prefix is longer than 64 bytes" --regions "경기도 가나" --address-override "경기도 가나다라마바사아자차카타파하가나다시A 가상로 1"

# ─────────────────────────────────────────────────────────────────────────
# Group D — tamper paths.
# ─────────────────────────────────────────────────────────────────────────
echo ""
echo "  Group D — tamper"
run_case "D_level_lie"           FAIL "Region mismatch" --regions "경기도 성남시" --level 1
run_case "D_dong_flag_lie"       FAIL "Region mismatch" --regions "경기도 성남시 분당구:가상동" --with-dong 0
run_case "D_set_corrupt"         FAIL "region set mismatch" --regions "경기도 성남시" --corrupt-set
run_case "D_private_list_swap"   FAIL "region set mismatch" --regions "서울특별시 강남구" --prover-regions "경기도 성남시"
run_case "D_corrupt_nullifier"   FAIL "name-birth nullifier mismatch" --regions "경기도" --corrupt-nullifier
# The address changed after signing, deep in the detail or in its first word.
run_case "D_address_changed_deep" FAIL "issuer signature invalid" --regions "경기도" --tamper "address:value-byte-last"
run_case "D_address_changed_word" FAIL "issuer signature invalid" --regions "경기도" --tamper "address:value-byte"
run_case "D_corrupt_scope"       FAIL "name-birth nullifier mismatch" --regions "경기도" --corrupt-scope

# ─────────────────────────────────────────────────────────────────────────
# Group F — apartment complex and building.
# ─────────────────────────────────────────────────────────────────────────
EUP="경기도 가상군 가상읍 가상로 5, 101동 1001호 (가상아파트)"
echo "  Group F — complex and building"
run_case "F_complex_match"         PASS --regions "경기도 성남시 분당구:가상동:가상마을아파트"
# The address register may space a complex name the ID writes without spaces.
run_case "F_complex_request_spaced" PASS --regions "경기도 성남시 분당구:가상동:가상마을 아파트"
run_case "F_complex_address_spaced" PASS --regions "경기도 성남시 분당구:가상동:가상마을아파트" --address-override "경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동, 가상마을 아파트)"
run_case "F_complex_wrong"         FAIL "Region mismatch" --regions "경기도 성남시 분당구:가상동:다른마을아파트"
run_case "F_complex_wrong_dong"    FAIL "Region mismatch" --regions "경기도 성남시 분당구:역삼동:가상마을아파트"
# In a dong area a complex needs its dong (a building outside any complex has "(dong)" alone).
run_case "F_complex_without_dong_refused" FAIL "a complex without a dong needs an eup/myeon area" --regions "경기도 성남시 분당구::가상마을아파트"
run_case "F_complex_named_like_dong" FAIL "a complex without a dong needs an eup/myeon area" --regions "경기도 성남시 분당구::가상동" --address-override "경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동)"
run_case "F_complex_eupmyeon"      PASS --regions "경기도 가상군 가상읍::가상아파트" --address-override "$EUP"
run_case "F_complex_eupmyeon_building" PASS --regions "경기도 가상군 가상읍::가상아파트:101동" --address-override "$EUP"
run_case "F_complex_level1_refused" FAIL "a complex is matched together with its si/gun/gu" --regions "경기도::가상마을아파트"
# A building that is not a complex has only the dong in its reference.
run_case "F_complex_dong_only_ref" FAIL "the reference names no complex beside its dong" --regions "경기도 성남시 분당구:가상동:가상동" --address-override "경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동)"
run_case "F_complex_no_reference"  FAIL "address does not end with a parenthesised reference" --regions "경기도 성남시 분당구:가상동:가상마을아파트" --address-override "경기도 성남시 분당구 가상로 100, 101동 1001호"
run_case "F_complex_eupmyeon_no_reference" FAIL "address does not end with a parenthesised reference" --regions "경기도 가상군 가상읍::가상아파트" --address-override "경기도 가상군 가상읍 가상로 5, 101동 1001호"
run_case "F_complex_myeon"         PASS --regions "경기도 가상군 가상면::가상아파트" --address-override "경기도 가상군 가상면 가상로 5, 101동 1001호 (가상아파트)"
run_case "F_complex_with_parens"   PASS --regions "경기도 성남시 분당구:가상동:가상마을(2단지)" --address-override "경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동, 가상마을(2단지))"
# 22 Hangul = 66 bytes: the complex never gets truncated into a match.
run_case "F_complex_65_refused"    FAIL "complex name is longer than 64 bytes" --regions "경기도 성남시 분당구:가상동:가상마을아파트" --address-override "경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동, 가나다라마바사아자차카타파하가나다라마바사아)"
# The circuit reads a reference item within 96 bytes, spaces included: a dong
# pushed past it by spaces fails rather than being read short.
run_case "F_dong_window_95"        PASS --regions "경기도 성남시 분당구:가상동" --address-override "경기도 성남시 분당구 가상로 100 ($(printf '%86s' '')가상동, 가상마을아파트)"
run_case "F_dong_window_96_refused" FAIL "reference item is longer than the read window" --regions "경기도 성남시 분당구:가상동" --address-override "경기도 성남시 분당구 가상로 100 ($(printf '%87s' '')가상동, 가상마을아파트)"
run_case "F_complex_window_96"     PASS --regions "경기도 성남시 분당구:가상동:가상마을아파트" --address-override "경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동,$(printf '%75s' '')가상마을아파트)"
run_case "F_complex_window_97_refused" FAIL "complex name is longer than the read window" --regions "경기도 성남시 분당구:가상동:가상마을아파트" --address-override "경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동,$(printf '%76s' '')가상마을아파트)"
# 32 bytes is the most a building holds; a 33-byte word must not match its first 32.
run_case "F_building_32_exact"     PASS --regions "경기도 성남시 분당구:가상동:가상마을아파트:가나다라마바사아자차AB" --address-override "경기도 성남시 분당구 가상로 100, 가나다라마바사아자차AB 1001호 (가상동, 가상마을아파트)"
run_case "F_building_33_refused"   FAIL "building is longer than 32 bytes" --regions "경기도 성남시 분당구:가상동:가상마을아파트:가나다라마바사아자차AB" --address-override "경기도 성남시 분당구 가상로 100, 가나다라마바사아자차ABC 1001호 (가상동, 가상마을아파트)"
run_case "F_building_leading_spaces" PASS --regions "경기도 성남시 분당구:가상동:가상마을아파트:101동" --address-override "경기도 성남시 분당구 가상로 100,$(printf '%40s' '')101동 1001호 (가상동, 가상마을아파트)"
run_case "F_building_match"        PASS --regions "경기도 성남시 분당구:가상동:가상마을아파트:101동"
run_case "F_building_wrong"        FAIL "Region mismatch" --regions "경기도 성남시 분당구:가상동:가상마을아파트:102동"
run_case "F_building_unit_not_it"  FAIL "Region mismatch" --regions "경기도 성남시 분당구:가상동:가상마을아파트:1001호"
run_case "F_building_prefix_word"  FAIL "Region mismatch" --regions "경기도 성남시 분당구:가상동:가상마을아파트:101"
run_case "F_building_other_complex" FAIL "Region mismatch" --regions "경기도 성남시 분당구:가상동:다른마을아파트:101동"
run_case "F_building_tabs"         FAIL "value needs JSON escaping" --regions "경기도 성남시 분당구:가상동:가상마을아파트:101동" --address-override "경기도 성남시 분당구 가상로 100,${TAB}101동${TAB}1001호 (가상동, 가상마을아파트)"
# "101동1001호" with no space is one word: it fails closed rather than guess.
run_case "F_building_glued_unit"   FAIL "Region mismatch" --regions "경기도 성남시 분당구:가상동:가상마을아파트:101동" --address-override "경기도 성남시 분당구 가상로 100, 101동1001호 (가상동, 가상마을아파트)"
run_case "F_building_no_detail"    FAIL "the address has no detail before its reference" --regions "경기도 성남시 분당구:가상동:가상마을아파트:101동" --address-override "경기도 성남시 분당구 가상로 100 (가상동, 가상마을아파트)"
run_case "F_building_without_complex_refused" FAIL "a building is matched together with its complex" --regions "경기도 성남시 분당구:가상동::101동"
run_case "F_list_complex_one_of_two" PASS --regions "경기도 성남시 분당구:가상동:다른마을아파트:101동;경기도 성남시 분당구:가상동:가상마을아파트:101동"
run_case "F_complex_flag_lie"      FAIL "Region mismatch" --regions "경기도 성남시 분당구:가상동:가상마을아파트" --with-complex 0
run_case "F_building_flag_lie"     FAIL "Region mismatch" --regions "경기도 성남시 분당구:가상동:가상마을아파트:101동" --with-building 0

# ─────────────────────────────────────────────────────────────────────────
# Group L — the longest measured envelope (904 B, a dev driver licence entry measured
# 2026-12-10) with the largest values the circuit takes: a 256-byte address
# (1,130-byte signed text in the 1,280-byte buffer) and a 64-byte name.
# ─────────────────────────────────────────────────────────────────────────
echo ""
echo "  Group L — real envelope length"
NAME64="$(printf '가%.0s' $(seq 1 21))A"
ADDR256="경기도 성남시 분당구 가상로 100, 101동 1001호$(printf '0%.0s' $(seq 1 162)) (가상동, 가상마을아파트)"
run_case "L_envelope_904_address_256" PASS --regions "경기도 성남시 분당구:가상동" --envelope 904 --name "$NAME64" --address-override "$ADDR256"
run_case "L_address_257_refused"      FAIL "value length out of range" --regions "경기도 성남시 분당구:가상동" --envelope 904 --address-override "${ADDR256/1001호/1001호0}"

issuer_signature_cases name --regions "경기도"
issuer_signature_cases birth --regions "경기도"
issuer_signature_cases address --regions "경기도"
nullifier_cases --regions "경기도 성남시 분당구:가상동"
status_cases --regions "경기도 성남시 분당구:가상동"

finish_acceptance A_level1_match
