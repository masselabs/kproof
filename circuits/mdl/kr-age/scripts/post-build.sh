#!/bin/bash
# mdl_kr_age — acceptance tests (v7, birth-date conditions).
#
# Predicate under test (mdl_kr_common::assert_birth_conditions): up to 16
# conditions on chosen digits of the birth date YYYYMMDD -- a range, wrapping
# when from > to, or a set of allowed digits for one digit -- AND inside a
# group, OR across groups, committed by condition_set; always anonymous. The
# holder (gen.mjs DEMO_RESPONSE, made up) was born 1985-06-15.
#
# Groups:
#   A — the design's examples on this holder: age ranges, birthday, months,
#       a wrapping month-day range, an even/odd year digit set, AND and OR.
#   B — boundaries: v == from, v == to, one outside each, from == to, a
#       wrapping range's two edges and one outside, 16 conditions.
#   M — every malformed field (each must fail).
#   C — tamper: condition_set, nullifier, scope, birth digits.
#   D — nullifier determinism regression guards.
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

  if ! node "$GEN" --circuit age "$@" >"$FIXTURE_DIR/${name}.gen.log" 2>&1; then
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

echo ""
echo "mdl_kr_age — acceptance tests (v7, birth-date conditions)"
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
run_case "A_under_40"              FAIL --conditions "range:YYYYMMDD:19861210:99999999:0"
run_case "A_birthday_0615"         PASS --conditions "range:MMDD:0615:0615:0"
run_case "A_birthday_0130"         FAIL --conditions "range:MMDD:0130:0130:0"
run_case "A_months_04_to_06"       PASS --conditions "range:MM:04:06:0"
run_case "A_months_01_to_03"       FAIL --conditions "range:MM:01:03:0"
run_case "A_wrap_1225_0105"        FAIL --conditions "range:MMDD:1225:0105:0"
run_case "A_wrap_0601_0105"        PASS --conditions "range:MMDD:0601:0105:0"
run_case "A_even_year"             FAIL --conditions "set:___Y____:0.2.4.6.8:0"
run_case "A_odd_year"              PASS --conditions "set:___Y____:1.3.5.7.9:0"
run_case "A_1980s_decade"          PASS --conditions "range:YYY_____:198:198:0"
run_case "A_1980s_and_june"        PASS --conditions "range:YYYYMMDD:19800101:19891231:0;range:MM:06:06:0"
run_case "A_1980s_and_january"     FAIL --conditions "range:YYYYMMDD:19800101:19891231:0;range:MM:01:01:0"
run_case "A_january_or_december"   FAIL --conditions "range:MM:01:01:0;range:MM:12:12:1"
run_case "A_second_group_holds"    PASS --conditions "range:MM:12:12:0;range:MM:06:06:1"
# Groups need not be contiguous; a group with one failing condition fails
# even when another of its conditions holds.
run_case "A_groups_3_and_9"        PASS --conditions "range:MM:06:06:3;range:MM:01:01:9;range:DD:15:15:3"
run_case "A_group_half_fails"      FAIL --conditions "range:MM:06:06:3;range:DD:16:16:3"
run_case "A_even_year_or_june"     PASS --conditions "set:___Y____:0.2.4.6.8:0;range:MM:06:06:1"

# ─────────────────────────────────────────────────────────────────────────
# Group B — boundaries.
# ─────────────────────────────────────────────────────────────────────────
echo ""
echo "  Group B — boundaries"
run_case "B_v_equals_from"         PASS --conditions "range:YYYYMMDD:19850615:99999999:0"
run_case "B_from_day_after"        FAIL --conditions "range:YYYYMMDD:19850616:99999999:0"
run_case "B_v_equals_to"           PASS --conditions "range:YYYYMMDD:0:19850615:0"
run_case "B_to_day_before"         FAIL --conditions "range:YYYYMMDD:0:19850614:0"
run_case "B_from_equals_to"        PASS --conditions "range:YYYYMMDD:19850615:19850615:0"
run_case "B_open_both"             PASS --conditions "$OPEN:0"
run_case "B_wrap_edge_to"          PASS --conditions "range:MMDD:1225:0615:0"
run_case "B_wrap_edge_from"        PASS --conditions "range:MMDD:0615:0105:0"
run_case "B_wrap_one_outside"      FAIL --conditions "range:MMDD:0616:0614:0"
run_case "B_largest_values"        PASS --conditions "range:YYYYMMDD:0:99999999:15;range:MMDD:0:9999:15;range:___Y____:0:9:15"
SIXTEEN=""; for i in $(seq 1 16); do SIXTEEN="$SIXTEEN$OPEN:0;"; done
run_case "B_sixteen_conditions"    PASS --conditions "$SIXTEEN"
run_case "B_sixteen_last_fails"    FAIL --conditions "${SIXTEEN%$OPEN:0;}range:MM:01:01:0;"
run_case "B_raw_digit_set_5"       PASS --conditions-raw "2,8,0,0,32,0"

# ─────────────────────────────────────────────────────────────────────────
# Group M — malformed conditions (every one must fail).
# ─────────────────────────────────────────────────────────────────────────
echo ""
echo "  Group M — malformed conditions"
run_case "M_kind_3"                FAIL --conditions-raw "3,255,0,0,0,99999999"
run_case "M_mask_0"                FAIL --conditions-raw "1,0,0,0,0,0"
run_case "M_group_16"              FAIL --conditions-raw "1,255,16,0,0,99999999"
run_case "M_reserved_byte"         FAIL --conditions-raw "1,255,0,1,0,99999999"
run_case "M_from_over_digits"      FAIL --conditions "range:MM:100:100:0"
run_case "M_to_over_digits"        FAIL --conditions "range:MM:01:100:0"
run_case "M_to_over_eight_digits"  FAIL --conditions-raw "1,255,0,0,0,100000000"
run_case "M_set_two_digits"        FAIL --conditions "set:MM:0.6:0"
run_case "M_set_bitmap_0"          FAIL --conditions-raw "2,8,0,0,0,0"
run_case "M_set_bitmap_1024"       FAIL --conditions-raw "2,8,0,0,1024,0"
run_case "M_set_with_to"           FAIL --conditions-raw "2,8,0,0,32,1"
run_case "M_used_after_unused"     FAIL --conditions-raw "0,0,0,0,0,0;1,255,0,0,0,99999999"
run_case "M_all_unused"            FAIL --conditions-raw "0,0,0,0,0,0"
run_case "M_unused_not_zero"       FAIL --conditions-raw "1,255,0,0,0,99999999;0,255,0,0,0,0"

# ─────────────────────────────────────────────────────────────────────────
# Group C — tamper paths.
# ─────────────────────────────────────────────────────────────────────────
echo ""
echo "  Group C — tamper"
run_case "C_condition_set_mismatch" FAIL --conditions "$OPEN:0" --corrupt-set
run_case "C_corrupt_nullifier"     FAIL --corrupt-nullifier
run_case "C_corrupt_scope"         FAIL --corrupt-scope
run_case "C_nondigit_birth"        FAIL --conditions "$OPEN:0" --birth-nondigit
run_case "C_day_digit_flip_inside" PASS --conditions "range:YYYYMMDD:19850101:19851231:0" --corrupt-birth
run_case "C_day_digit_flip_out"    FAIL --conditions "range:YYYYMMDD:19850101:19850615:0" --corrupt-birth
run_case "C_year_digit_flip"       FAIL --conditions "range:YYYYMMDD:19850101:19851231:0" --corrupt-birth-year

# ─────────────────────────────────────────────────────────────────────────
# Group D — nullifier determinism regression guards.
# ─────────────────────────────────────────────────────────────────────────
echo ""
echo "  Group D — nullifier determinism (regression guards)"

# D1: Re-login determinism — same ci, different --signal-hash-hex (INERT).
echo ""
echo "  ── CASE D1_relogin_determinism"
node "$GEN" --circuit age \
  --signal-hash-hex "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" \
  >"$FIXTURE_DIR/D1_run1.gen.log" 2>&1
NF1=$(grep '^nullifier_value' Prover.toml || true)

node "$GEN" --circuit age \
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
node "$GEN" --circuit age --scope "scope:alpha" \
  >"$FIXTURE_DIR/D2_alpha.gen.log" 2>&1
NF_ALPHA=$(grep '^nullifier_value' Prover.toml || true)
node "$GEN" --circuit age --scope "scope:beta" \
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
node "$GEN" --circuit age \
  >"$FIXTURE_DIR/D3_user1.gen.log" 2>&1
NF_USER1=$(grep '^nullifier_value' Prover.toml || true)
node "$GEN" --circuit age --corrupt-ci \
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
# Restore the canonical PASS case and rebuild so target/*.sol survives.
# ─────────────────────────────────────────────────────────────────────────
cp "$FIXTURE_DIR/Prover.A_born_in_1985.toml" Prover.toml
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
