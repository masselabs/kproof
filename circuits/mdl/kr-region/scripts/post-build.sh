#!/bin/bash
# mdl_kr_region — acceptance tests (v6).
#
# Predicate under test: the address's first `level` words (1-4), with the
# legal dong (first item of the trailing "(dong, complex)" reference), the
# complex (its last item, spaces removed) and the building (first word of the
# detail address) when the service asks for them, hash to an entry of the
# service's list (up to 16), which the public region_set commits. Always
# anonymous.
#
# The holder is gen.mjs DEMO_RESPONSE (made up), whose address is
#   경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동, 가상마을아파트)
#
# Groups:
#   A — level 1..4 match / mismatch, and the list (one of several).
#   B — legal dong: match, wrong dong, dong without si/gun/gu, the "101동"
#       inside the detail address, references that move or are missing.
#   C — address normalisation and limits (spaces, tabs, 64-byte prefix).
#   D — tamper paths: the prover's claims, the committed set, nullifier, scope.
#   F — apartment complex and building.
#   E — nullifier determinism regression guards.
#
# Fixtures + per-case logs are written to test-vectors/ (gitignored).
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CIRCUIT_DIR="$(dirname "$SCRIPT_DIR")"
CIRCUIT_NAME=$(basename "$CIRCUIT_DIR")
MDL_DIR="$(dirname "$CIRCUIT_DIR")"
CIRCUITS_ROOT="$(dirname "$MDL_DIR")"
TARGET_REL="$(basename "$MDL_DIR")/$CIRCUIT_NAME"
GEN="$MDL_DIR/scripts/gen.mjs"
BUILD="$CIRCUITS_ROOT/scripts/build.sh"
FIXTURE_DIR="$CIRCUIT_DIR/test-vectors"

mkdir -p "$FIXTURE_DIR"
cd "$CIRCUIT_DIR"

FAILED=0
PASSED_COUNT=0
FAILED_COUNT=0

run_case() {
  local name="$1"
  local expect="$2"
  shift 2

  echo ""
  echo "  ── CASE $name  (expect=$expect)"

  if ! node "$GEN" --circuit region "$@" >"$FIXTURE_DIR/${name}.gen.log" 2>&1; then
    echo "     gen.mjs failed"
    sed 's/^/       /' "$FIXTURE_DIR/${name}.gen.log" | head -5
    FAILED=1
    return
  fi
  cp Prover.toml "$FIXTURE_DIR/Prover.${name}.toml"

  if SKIP_POST_BUILD=1 bash "$BUILD" "$TARGET_REL" >"$FIXTURE_DIR/${name}.build.log" 2>&1; then
    if [ "$expect" = "PASS" ]; then
      echo "     PASS  proof generated + verified"
      PASSED_COUNT=$((PASSED_COUNT + 1))
    else
      echo "     UNEXPECTED PASS  (this case must have failed)"
      FAILED=1
    fi
  else
    if [ "$expect" = "FAIL" ]; then
      local rejected
      rejected=$(grep -E "Failed assertion|assert\(.*\"" "$FIXTURE_DIR/${name}.build.log" | head -1 | tr -s ' ')
      echo "     EXPECTED FAIL  ${rejected:-circuit rejected as designed}"
      FAILED_COUNT=$((FAILED_COUNT + 1))
    else
      echo "     UNEXPECTED FAIL"
      tail -3 "$FIXTURE_DIR/${name}.build.log" | sed 's/^/       /'
      FAILED=1
    fi
  fi
}

TAB=$(printf '\t')

echo ""
echo "mdl_kr_region — acceptance tests (v6)"
echo ""

ADDR="경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동, 가상마을아파트)"

# ─────────────────────────────────────────────────────────────────────────
# Group A — levels and lists.
# ─────────────────────────────────────────────────────────────────────────
echo "  Group A — area by level, one of several"
run_case "A_level1_match"        PASS --regions "경기도"
run_case "A_level1_mismatch"     FAIL --regions "서울특별시"
run_case "A_level2_match"        PASS --regions "경기도 성남시"
run_case "A_level2_mismatch"     FAIL --regions "경기도 수원시"
run_case "A_level3_match"        PASS --regions "경기도 성남시 분당구"
run_case "A_level3_sibling"      FAIL --regions "경기도 성남시 수정구"
run_case "A_level4_road_word"    PASS --regions "경기도 성남시 분당구 가상로"
run_case "A_list_one_of_three"   PASS --regions "서울특별시 강남구;경기도 성남시;부산광역시 해운대구"
run_case "A_list_none_of_three"  FAIL --regions "서울특별시 강남구;경기도 수원시;부산광역시 해운대구"
run_case "A_list_sixteen_last"   PASS --regions "서울특별시 종로구;서울특별시 중구;서울특별시 용산구;서울특별시 성동구;서울특별시 광진구;서울특별시 동대문구;서울특별시 중랑구;서울특별시 성북구;서울특별시 강북구;서울특별시 도봉구;서울특별시 노원구;서울특별시 은평구;서울특별시 서대문구;서울특별시 마포구;서울특별시 양천구;경기도 성남시"
run_case "A_word_boundary"       FAIL --regions "경기도 성남" --address-override "경기도 성남시 분당구 가상로 100"
run_case "A_level_too_deep"      FAIL --regions "경기도 성남시 분당구 가상로" --address-override "경기도 성남시 분당구"
run_case "A_level5_refused"      FAIL --regions "경기도 성남시 분당구 가상로 100,"

# ─────────────────────────────────────────────────────────────────────────
# Group B — legal dong.
# ─────────────────────────────────────────────────────────────────────────
echo ""
echo "  Group B — legal dong"
run_case "B_dong_match"          PASS --regions "경기도 성남시 분당구:가상동"
run_case "B_dong_level2"         PASS --regions "경기도 성남시:가상동"
run_case "B_dong_wrong"          FAIL --regions "경기도 성남시 분당구:역삼동"
run_case "B_dong_wrong_gu"       FAIL --regions "경기도 성남시 수정구:가상동"
run_case "B_dong_detail_not_it"  FAIL --regions "경기도 성남시 분당구:101동"
run_case "B_dong_level1_refused" FAIL --regions "경기도:가상동"
run_case "B_dong_in_list"        PASS --regions "서울특별시 강남구:역삼동;경기도 성남시:가상동"
# A list mixing word counts cannot all match one level (the SDK refuses it; the circuit cannot satisfy it either).
run_case "B_mixed_levels_list"   FAIL --regions "서울특별시 강남구:역삼동;경기도 성남시 분당구:가상동"
run_case "B_dong_only_ref"       PASS --regions "경기도 성남시 분당구:가상동" --address-override "경기도 성남시 분당구 가상로 100 (가상동)"
run_case "B_dong_ref_spaces"     PASS --regions "경기도 성남시 분당구:가상동" --address-override "경기도 성남시 분당구 가상로 100 (  가상동 ,  가상마을아파트 )   "
run_case "B_dong_complex_parens" PASS --regions "경기도 성남시 분당구:가상동" --address-override "경기도 성남시 분당구 가상로 100 (가상동, 가상마을(2단지))"
run_case "B_dong_no_reference"   FAIL --regions "경기도 성남시 분당구:가상동" --address-override "경기도 성남시 분당구 가상로 100, 101동 1001호"
run_case "B_dong_not_at_end"     FAIL --regions "경기도 성남시 분당구:가상동" --address-override "경기도 성남시 분당구 가상로 100 (가상동) 1001호"
run_case "B_dong_unbalanced"     FAIL --regions "경기도 성남시 분당구:가상동" --address-override "경기도 성남시 분당구 가상로 100 가상동)"
run_case "B_dong_empty_item"     FAIL --regions "경기도 성남시 분당구:가상동" --address-override "경기도 성남시 분당구 가상로 100 (, 가상마을아파트)"
run_case "B_area_ignores_dong"   PASS --regions "경기도 성남시 분당구" --address-override "경기도 성남시 분당구 가상로 100, 101동 1001호"

# ─────────────────────────────────────────────────────────────────────────
# Group C — normalisation and limits.
# ─────────────────────────────────────────────────────────────────────────
echo ""
echo "  Group C — address normalisation and limits"
run_case "C_leading_space"       PASS --regions "경기도 성남시" --address-override " 경기도 성남시 분당구 가상로 100"
run_case "C_leading_tab"         PASS --regions "경기도 성남시" --address-override "${TAB}경기도 성남시 분당구 가상로 100"
run_case "C_double_space_tab"    PASS --regions "경기도 성남시" --address-override "경기도  ${TAB} 성남시 분당구 가상로 100"
run_case "C_empty_address"       FAIL --regions "경기도" --address-override ""
run_case "C_no_whitespace"       FAIL --regions "경기도" --address-override "경기도성남시분당구가상로100"
# "경기도 " is 10 bytes, 18 Hangul are 54: exactly 64. One more byte overflows.
run_case "C_prefix_exactly_64"   PASS --regions "경기도 가나다라마바사아자차카타파하가나다시" --address-override "경기도 가나다라마바사아자차카타파하가나다시 가상로 1"
run_case "C_prefix_65_refused"   FAIL --regions "경기도 가나" --address-override "경기도 가나다라마바사아자차카타파하가나다시A 가상로 1"

# ─────────────────────────────────────────────────────────────────────────
# Group D — tamper paths.
# ─────────────────────────────────────────────────────────────────────────
echo ""
echo "  Group D — tamper"
run_case "D_level_lie"           FAIL --regions "경기도 성남시" --level 1
run_case "D_dong_flag_lie"       FAIL --regions "경기도 성남시 분당구:가상동" --with-dong 0
run_case "D_set_corrupt"         FAIL --regions "경기도 성남시" --corrupt-set
run_case "D_private_list_swap"   FAIL --regions "서울특별시 강남구" --prover-regions "경기도 성남시"
run_case "D_corrupt_nullifier"   FAIL --regions "경기도" --corrupt-nullifier
run_case "D_corrupt_address_deep_noop" PASS --regions "경기도" --corrupt-address
run_case "D_corrupt_address_word" FAIL --regions "경기도" --corrupt-address-token
run_case "D_corrupt_scope"       FAIL --regions "경기도" --corrupt-scope

# ─────────────────────────────────────────────────────────────────────────
# Group F — apartment complex and building.
# ─────────────────────────────────────────────────────────────────────────
EUP="경기도 가상군 가상읍 가상로 5, 101동 1001호 (가상아파트)"
echo "  Group F — complex and building"
run_case "F_complex_match"         PASS --regions "경기도 성남시 분당구:가상동:가상마을아파트"
# The address register may space a complex name the ID writes without spaces.
run_case "F_complex_request_spaced" PASS --regions "경기도 성남시 분당구:가상동:가상마을 아파트"
run_case "F_complex_address_spaced" PASS --regions "경기도 성남시 분당구:가상동:가상마을아파트" --address-override "경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동, 가상마을 아파트)"
run_case "F_complex_wrong"         FAIL --regions "경기도 성남시 분당구:가상동:다른마을아파트"
run_case "F_complex_wrong_dong"    FAIL --regions "경기도 성남시 분당구:역삼동:가상마을아파트"
# In a dong area a complex needs its dong (a building outside any complex has "(dong)" alone).
run_case "F_complex_without_dong_refused" FAIL --regions "경기도 성남시 분당구::가상마을아파트"
run_case "F_complex_named_like_dong" FAIL --regions "경기도 성남시 분당구::가상동" --address-override "경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동)"
run_case "F_complex_eupmyeon"      PASS --regions "경기도 가상군 가상읍::가상아파트" --address-override "$EUP"
run_case "F_complex_eupmyeon_building" PASS --regions "경기도 가상군 가상읍::가상아파트:101동" --address-override "$EUP"
run_case "F_complex_level1_refused" FAIL --regions "경기도::가상마을아파트"
# A building that is not a complex has only the dong in its reference.
run_case "F_complex_dong_only_ref" FAIL --regions "경기도 성남시 분당구:가상동:가상동" --address-override "경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동)"
run_case "F_complex_no_reference"  FAIL --regions "경기도 성남시 분당구:가상동:가상마을아파트" --address-override "경기도 성남시 분당구 가상로 100, 101동 1001호"
run_case "F_complex_eupmyeon_no_reference" FAIL --regions "경기도 가상군 가상읍::가상아파트" --address-override "경기도 가상군 가상읍 가상로 5, 101동 1001호"
run_case "F_complex_myeon"         PASS --regions "경기도 가상군 가상면::가상아파트" --address-override "경기도 가상군 가상면 가상로 5, 101동 1001호 (가상아파트)"
run_case "F_complex_with_parens"   PASS --regions "경기도 성남시 분당구:가상동:가상마을(2단지)" --address-override "경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동, 가상마을(2단지))"
# 22 Hangul = 66 bytes: the complex never gets truncated into a match.
run_case "F_complex_65_refused"    FAIL --regions "경기도 성남시 분당구:가상동:가상마을아파트" --address-override "경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동, 가나다라마바사아자차카타파하가나다라마바사아)"
# The circuit reads a reference item within 96 bytes, spaces included: a dong
# pushed past it by spaces fails rather than being read short.
run_case "F_dong_window_95"        PASS --regions "경기도 성남시 분당구:가상동" --address-override "경기도 성남시 분당구 가상로 100 ($(printf '%86s' '')가상동, 가상마을아파트)"
run_case "F_dong_window_96_refused" FAIL --regions "경기도 성남시 분당구:가상동" --address-override "경기도 성남시 분당구 가상로 100 ($(printf '%87s' '')가상동, 가상마을아파트)"
run_case "F_complex_window_96"     PASS --regions "경기도 성남시 분당구:가상동:가상마을아파트" --address-override "경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동,$(printf '%75s' '')가상마을아파트)"
run_case "F_complex_window_97_refused" FAIL --regions "경기도 성남시 분당구:가상동:가상마을아파트" --address-override "경기도 성남시 분당구 가상로 100, 101동 1001호 (가상동,$(printf '%76s' '')가상마을아파트)"
# 32 bytes is the most a building holds; a 33-byte word must not match its first 32.
run_case "F_building_32_exact"     PASS --regions "경기도 성남시 분당구:가상동:가상마을아파트:가나다라마바사아자차AB" --address-override "경기도 성남시 분당구 가상로 100, 가나다라마바사아자차AB 1001호 (가상동, 가상마을아파트)"
run_case "F_building_33_refused"   FAIL --regions "경기도 성남시 분당구:가상동:가상마을아파트:가나다라마바사아자차AB" --address-override "경기도 성남시 분당구 가상로 100, 가나다라마바사아자차ABC 1001호 (가상동, 가상마을아파트)"
run_case "F_building_leading_spaces" PASS --regions "경기도 성남시 분당구:가상동:가상마을아파트:101동" --address-override "경기도 성남시 분당구 가상로 100,$(printf '%40s' '')101동 1001호 (가상동, 가상마을아파트)"
run_case "F_building_match"        PASS --regions "경기도 성남시 분당구:가상동:가상마을아파트:101동"
run_case "F_building_wrong"        FAIL --regions "경기도 성남시 분당구:가상동:가상마을아파트:102동"
run_case "F_building_unit_not_it"  FAIL --regions "경기도 성남시 분당구:가상동:가상마을아파트:1001호"
run_case "F_building_prefix_word"  FAIL --regions "경기도 성남시 분당구:가상동:가상마을아파트:101"
run_case "F_building_other_complex" FAIL --regions "경기도 성남시 분당구:가상동:다른마을아파트:101동"
run_case "F_building_tabs"         PASS --regions "경기도 성남시 분당구:가상동:가상마을아파트:101동" --address-override "경기도 성남시 분당구 가상로 100,${TAB}101동${TAB}1001호 (가상동, 가상마을아파트)"
# "101동1001호" with no space is one word: it fails closed rather than guess.
run_case "F_building_glued_unit"   FAIL --regions "경기도 성남시 분당구:가상동:가상마을아파트:101동" --address-override "경기도 성남시 분당구 가상로 100, 101동1001호 (가상동, 가상마을아파트)"
run_case "F_building_no_detail"    FAIL --regions "경기도 성남시 분당구:가상동:가상마을아파트:101동" --address-override "경기도 성남시 분당구 가상로 100 (가상동, 가상마을아파트)"
run_case "F_building_without_complex_refused" FAIL --regions "경기도 성남시 분당구:가상동::101동"
run_case "F_list_complex_one_of_two" PASS --regions "경기도 성남시 분당구:가상동:다른마을아파트:101동;경기도 성남시 분당구:가상동:가상마을아파트:101동"
run_case "F_complex_flag_lie"      FAIL --regions "경기도 성남시 분당구:가상동:가상마을아파트" --with-complex 0
run_case "F_building_flag_lie"     FAIL --regions "경기도 성남시 분당구:가상동:가상마을아파트:101동" --with-building 0

# ─────────────────────────────────────────────────────────────────────────
# Group E — nullifier determinism regression guards (v4 addition).
# ─────────────────────────────────────────────────────────────────────────
echo ""
echo "  Group E — nullifier determinism (regression guards)"

# D1: Re-login determinism — same ci, different --signal-hash-hex (INERT).
echo ""
echo "  ── CASE D1_relogin_determinism"
node "$GEN" --circuit region --region "경기도" \
  --signal-hash-hex "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" \
  >"$FIXTURE_DIR/D1_run1.gen.log" 2>&1
NF1=$(grep '^nullifier_value' Prover.toml || true)

node "$GEN" --circuit region --region "경기도" \
  --signal-hash-hex "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" \
  >"$FIXTURE_DIR/D1_run2.gen.log" 2>&1
NF2=$(grep '^nullifier_value' Prover.toml || true)

if [ "$NF1" = "$NF2" ]; then
  echo "     PASS  nullifier identical across different signal_hash (INERT as designed)"
  PASSED_COUNT=$((PASSED_COUNT + 1))
else
  echo "     UNEXPECTED FAIL  nullifier_value differed between runs:"
  echo "       run1: $NF1"
  echo "       run2: $NF2"
  FAILED=1
fi

# D2: Scope isolation — same ci, different scope → nullifiers differ.
echo ""
echo "  ── CASE D2_scope_isolation"
node "$GEN" --circuit region --region "경기도" --scope "scope:alpha" \
  >"$FIXTURE_DIR/D2_alpha.gen.log" 2>&1
NF_ALPHA=$(grep '^nullifier_value' Prover.toml || true)
node "$GEN" --circuit region --region "경기도" --scope "scope:beta" \
  >"$FIXTURE_DIR/D2_beta.gen.log" 2>&1
NF_BETA=$(grep '^nullifier_value' Prover.toml || true)

if [ "$NF_ALPHA" != "$NF_BETA" ]; then
  echo "     PASS  nullifiers differ across scopes as expected"
  PASSED_COUNT=$((PASSED_COUNT + 1))
else
  echo "     UNEXPECTED FAIL  nullifiers are identical across different scopes"
  FAILED=1
fi

# D3: Different user (ci mutated) — same scope → nullifiers differ.
echo ""
echo "  ── CASE D3_different_user"
node "$GEN" --circuit region --region "경기도" \
  >"$FIXTURE_DIR/D3_user1.gen.log" 2>&1
NF_USER1=$(grep '^nullifier_value' Prover.toml || true)
node "$GEN" --circuit region --region "경기도" --corrupt-ci \
  >"$FIXTURE_DIR/D3_user2.gen.log" 2>&1
NF_USER2=$(grep '^nullifier_value' Prover.toml || true)

if [ "$NF_USER1" != "$NF_USER2" ]; then
  echo "     PASS  nullifiers differ across different users (ci) as expected"
  PASSED_COUNT=$((PASSED_COUNT + 1))
else
  echo "     UNEXPECTED FAIL  nullifiers are identical for different users"
  FAILED=1
fi

# ─────────────────────────────────────────────────────────────────────────
# Restore canonical PASS case + rebuild so target/*.sol survives.
# ─────────────────────────────────────────────────────────────────────────
cp "$FIXTURE_DIR/Prover.A_level1_match.toml" Prover.toml
echo ""
echo "  Re-running build with canonical Prover.toml to regenerate verifier..."
if ! SKIP_POST_BUILD=1 bash "$BUILD" "$TARGET_REL" >"$FIXTURE_DIR/final_rebuild.log" 2>&1; then
  echo "  ✗ Final rebuild failed"
  tail -8 "$FIXTURE_DIR/final_rebuild.log" | sed 's/^/    /'
  exit 1
fi

echo ""
echo "  Fixtures saved: $FIXTURE_DIR/"
echo "  Summary: PASS=$PASSED_COUNT, FAIL=$FAILED_COUNT"
echo ""

if [ "$FAILED" -ne 0 ]; then
  echo "  ✗ Acceptance tests FAILED — see logs above"
  exit 1
fi

echo "  ✓ All acceptance cases passed + Solidity verifier regenerated"
