#!/bin/bash
# mdl_kr_age — acceptance tests (v5, birth-date range).
#
# Predicate under test: birth_from <= birth_date (YYYYMMDD) <= birth_to,
# always anonymous. The holder (gen.mjs DEMO_RESPONSE, made up) was born
# 1985-06-15.
#
# Groups:
#   A — range boundaries: the birthday itself, a day either side, open ends,
#       an empty range, and the ranges an age question turns into.
#   B — birth digits: a non-digit, a flipped day or year digit.
#   C — tamper paths: nullifier, scope (a different ci is a different holder: group D).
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
echo "mdl_kr_age — acceptance tests (v5, birth-date range)"
echo ""

# The holder (gen.mjs DEMO_RESPONSE, made up) was born 1985-06-15.

# ─────────────────────────────────────────────────────────────────────────
# Group A — range boundaries around the birth date.
# ─────────────────────────────────────────────────────────────────────────
echo "  Group A — birth-date range boundaries (born 19850615)"
run_case "A_born_in_1985"          PASS --birth-from 19850101 --birth-to 19851231
run_case "A_exact_day"             PASS --birth-from 19850615 --birth-to 19850615
run_case "A_from_is_birthday"      PASS --birth-from 19850615 --birth-to 99999999
run_case "A_to_is_birthday"        PASS --birth-from 0        --birth-to 19850615
run_case "A_from_day_after"        FAIL --birth-from 19850616 --birth-to 99999999
run_case "A_to_day_before"         FAIL --birth-from 0        --birth-to 19850614
run_case "A_open_both"             PASS --birth-from 0        --birth-to 99999999
run_case "A_empty_range"           FAIL --birth-from 19860101 --birth-to 19851231
run_case "A_born_1986_only"        FAIL --birth-from 19860101 --birth-to 19861231
# International age 41 on 2026-12-08: born 1984-12-09 .. 1985-12-08.
run_case "A_intl_age_41"           PASS --birth-from 19841209 --birth-to 19851208
# International age 19 or older on 2026-12-08: born on or before 2007-12-08.
run_case "A_intl_19_or_older"      PASS --birth-from 0        --birth-to 20071208
# In their 40s (40..49) on 2026-12-08: born 1976-12-09 .. 1986-12-08.
run_case "A_forties"               PASS --birth-from 19761209 --birth-to 19861208
# Under 40 on 2026-12-08: born after 1986-12-08.
run_case "A_under_40"              FAIL --birth-from 19861209 --birth-to 99999999

# ─────────────────────────────────────────────────────────────────────────
# Group B — birth digits.
# ─────────────────────────────────────────────────────────────────────────
echo ""
echo "  Group B — birth digits"
run_case "B_nondigit_birth"        FAIL --birth-from 0 --birth-to 99999999 --birth-nondigit
run_case "B_day_digit_flip_inside" PASS --birth-from 19850101 --birth-to 19851231 --corrupt-birth
run_case "B_day_digit_flip_out"    FAIL --birth-from 19850101 --birth-to 19850615 --corrupt-birth
run_case "B_year_digit_flip"       FAIL --birth-from 19850101 --birth-to 19851231 --corrupt-birth-year

# ─────────────────────────────────────────────────────────────────────────
# Group C — tamper paths.
# ─────────────────────────────────────────────────────────────────────────
echo ""
echo "  Group C — tamper"
run_case "C_corrupt_nullifier"     FAIL --corrupt-nullifier
run_case "C_corrupt_scope"         FAIL --corrupt-scope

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
