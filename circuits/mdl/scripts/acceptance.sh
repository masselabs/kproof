# Shared acceptance-test harness for mdl/kr-*/scripts/post-build.sh. Source it
# after setting GEN_CIRCUIT (age | ownership | region); do not run it.
#
#   run_case <name> PASS            [gen.mjs args...]
#   run_case <name> FAIL "<reason>" [gen.mjs args...]
#
# Each case writes Prover.toml with gen.mjs and runs the repository's build
# (compile, vk, witness, prove, verify, verifier, SRS). A FAIL case must fail,
# and its build log must name <reason>: the assertion message the case is
# about. A case that fails for another reason proves nothing about the check
# it names, so it counts as WRONG. Fixtures and logs: <circuit>/test-vectors/
# (gitignored).
#
#   issuer_signature_cases <entry> [extra gen args...]   the issuer-signature matrix for one entry
#   nullifier_cases                                      nullifier binding and determinism
#   finish_acceptance <canonical case>                   rebuild from a passing case, summary, exit code

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[1]}")" && pwd)"
CIRCUIT_DIR="$(dirname "$SCRIPT_DIR")"
CIRCUIT_NAME=$(basename "$CIRCUIT_DIR")
MDL_DIR="$(dirname "$CIRCUIT_DIR")"
CIRCUITS_ROOT="$(dirname "$MDL_DIR")"
TARGET_REL="$(basename "$MDL_DIR")/$CIRCUIT_NAME"
GEN="$MDL_DIR/scripts/gen.mjs"
BUILD="$CIRCUITS_ROOT/scripts/build.sh"
FIXTURE_DIR="$CIRCUIT_DIR/test-vectors"

: "${GEN_CIRCUIT:?set GEN_CIRCUIT (age | ownership | region) before sourcing acceptance.sh}"

mkdir -p "$FIXTURE_DIR"
cd "$CIRCUIT_DIR" || exit 1

FAILED=0
PASSED_COUNT=0
FAILED_COUNT=0
WRONG_CASES=()

wrong() {
  FAILED=1
  WRONG_CASES+=("$1")
}

run_case() {
  local name="$1"
  local expect="$2"
  shift 2
  local reason=""
  if [ "$expect" = "FAIL" ]; then
    reason="$1"
    shift
    [ -n "$reason" ] || { echo "  $name: a FAIL case needs the assertion it is about"; wrong "$name"; return; }
  fi

  echo ""
  echo "  ── CASE $name  (expect=$expect${reason:+ at \"$reason\"})"

  if ! node "$GEN" --circuit "$GEN_CIRCUIT" "$@" >"$FIXTURE_DIR/${name}.gen.log" 2>&1; then
    echo "     gen.mjs failed"
    sed 's/^/       /' "$FIXTURE_DIR/${name}.gen.log" | head -5
    wrong "$name"
    return
  fi
  cp Prover.toml "$FIXTURE_DIR/Prover.${name}.toml"

  local log="$FIXTURE_DIR/${name}.build.log"
  if SKIP_POST_BUILD=1 bash "$BUILD" "$TARGET_REL" >"$log" 2>&1; then
    if [ "$expect" = "PASS" ]; then
      echo "     PASS  proof generated + verified"
      PASSED_COUNT=$((PASSED_COUNT + 1))
    else
      echo "     UNEXPECTED PASS  (this case must have failed at \"$reason\")"
      wrong "$name"
    fi
  else
    local got
    got=$(grep -m1 -o "Assertion failed: .*\|Failed assertion.*\|Cannot satisfy.*\|Failed constraint.*" "$log" | head -1)
    if [ "$expect" = "FAIL" ]; then
      if grep -qF -- "$reason" "$log"; then
        echo "     EXPECTED FAIL  ${got}"
        FAILED_COUNT=$((FAILED_COUNT + 1))
      else
        echo "     FAILED AT ANOTHER CHECK  wanted \"$reason\", got: ${got:-$(tail -1 "$log")}"
        wrong "$name"
      fi
    else
      echo "     UNEXPECTED FAIL  ${got}"
      tail -3 "$log" | sed 's/^/       /'
      wrong "$name"
    fi
  fi
}

# The public nullifier recorded for a case that already ran: "<name-birth> <holder>".
nullifiers_of() {
  local f="$FIXTURE_DIR/Prover.$1.toml"
  [ -f "$f" ] || { echo "missing $f"; return 1; }
  echo "$(grep '^nullifier_name_birth' "$f" | cut -d= -f2) $(grep '^nullifier_holder' "$f" | cut -d= -f2)"
}

# compare_nullifiers <label> <case a> <case b> <name-birth same|differ> <holder same|differ>
# Both cases must have PASSED (the circuit accepted each value).
compare_nullifiers() {
  local label="$1" a="$2" b="$3" want_nb="$4" want_h="$5"
  echo ""
  echo "  ── CHECK $label  (name-birth $want_nb, holder $want_h: $a vs $b)"
  local na nb ha hb
  read -r na ha <<< "$(nullifiers_of "$a" | tr -d ' []' | sed 's/,//g; s/^\(.*\)$/\1/' ; true)"
  na=$(grep '^nullifier_name_birth' "$FIXTURE_DIR/Prover.$a.toml" | cut -d= -f2 | tr -d ' ')
  nb=$(grep '^nullifier_name_birth' "$FIXTURE_DIR/Prover.$b.toml" | cut -d= -f2 | tr -d ' ')
  ha=$(grep '^nullifier_holder' "$FIXTURE_DIR/Prover.$a.toml" | cut -d= -f2 | tr -d ' ')
  hb=$(grep '^nullifier_holder' "$FIXTURE_DIR/Prover.$b.toml" | cut -d= -f2 | tr -d ' ')
  if [ -z "$na" ] || [ -z "$nb" ] || [ -z "$ha" ] || [ -z "$hb" ]; then
    echo "     a nullifier is missing from a fixture"
    wrong "$label"
    return
  fi
  local got_nb=differ got_h=differ
  [ "$na" = "$nb" ] && got_nb=same
  [ "$ha" = "$hb" ] && got_h=same
  if [ "$got_nb" = "$want_nb" ] && [ "$got_h" = "$want_h" ]; then
    echo "     PASS  name-birth $got_nb, holder $got_h"
    PASSED_COUNT=$((PASSED_COUNT + 1))
  else
    echo "     WRONG  name-birth $got_nb (want $want_nb), holder $got_h (want $want_h)"
    wrong "$label"
  fi
}

# The issuer-signature matrix (design attacks 1-10, 12, 17) for one entry of
# this circuit. Extra args (the predicate's own arguments) go to every case.
issuer_signature_cases() {
  local e="$1"
  shift
  local E
  E=$(printf '%s' "$e" | tr '[:lower:]' '[:upper:]')
  echo ""
  echo "  Group S_$E — issuer signature on the $e entry"
  local short_reason="claim is not the entry's only claim"
  local over_reason="value length out of range"
  if [ "$e" = birth ]; then
    short_reason="birth is not eight characters"
    over_reason="birth is not eight characters"
  fi
  run_case "S_${E}_high_s"            FAIL "issuer signature invalid" "$@" --tamper "$e:high-s"
  run_case "S_${E}_text_byte"         FAIL "issuer signature invalid" "$@" --tamper "$e:text-byte"
  run_case "S_${E}_other_value"       FAIL "issuer signature invalid" "$@" --tamper "$e:value-byte"
  run_case "S_${E}_len_extended"      FAIL "issuer signature invalid" "$@" --tamper "$e:len-extended"
  run_case "S_${E}_unaccepted_key"    FAIL "issuer key not in the accepted set" "$@" --tamper "$e:unaccepted-key"
  run_case "S_${E}_wrong_index"       FAIL "issuer key not in the accepted set" "$@" --tamper "$e:wrong-index"
  run_case "S_${E}_index_too_large"   FAIL "Field failed to decompose into specified 8 limbs" "$@" --tamper "$e:index-too-large"
  run_case "S_${E}_len_over_buffer"   FAIL "signed text longer than its buffer" "$@" --tamper "$e:len-over-buffer"
  run_case "S_${E}_read_past_len"     FAIL "claim reaches past the signed text" "$@" --tamper "$e:read-past-len"
  run_case "S_${E}_holder_len_short"  FAIL "signed text has another structure here" "$@" --tamper "$e:holder-len-short"
  run_case "S_${E}_value_len_short"   FAIL "$short_reason" "$@" --tamper "$e:value-len-short"
  run_case "S_${E}_value_len_over"    FAIL "$over_reason" "$@" --tamper "$e:value-len-over"
  run_case "S_${E}_expiry_offset"     FAIL "signed text has another structure here" "$@" --tamper "$e:expiry-offset"
  run_case "S_${E}_id_past_len"       FAIL "VC id reaches past the signed text" "$@" --tamper "$e:id-past-len"
  run_case "S_${E}_id_len_short"      FAIL "VC id is not the credential's top-level id" "$@" --tamper "$e:id-len-short"
  run_case "S_${E}_other_holder"      FAIL "entries belong to different holders" "$@" --entry-holder "$e=did:kr:mobileid:SomeoneElse0000"
  run_case "S_${E}_expired"           FAIL "entry expired" "$@" --entry-expiration "$e=2026-12-09T23:59:59"
  run_case "S_${E}_expires_on_valid_on" PASS "$@" --entry-expiration "$e=2026-12-10T00:00:00"
  run_case "S_${E}_expiry_not_dashed" FAIL "expiry is not YYYY-MM-DD" "$@" --entry-expiration "$e=2030/12/31T23:59:59"
  case "$e" in
    name)    run_case "S_NAME_birth_entry_offered"    FAIL "claim type differs" "$@" --tamper "name:as-birth"
             run_case "S_NAME_needs_escaping"         FAIL "value needs JSON escaping" "$@" --name '홍"길동' ;;
    # An 8-byte name, so the type check (not the length check) is what refuses it.
    birth)   run_case "S_BIRTH_name_entry_offered"    FAIL "claim type differs" "$@" --name "HONGGILD" --tamper "birth:as-name" ;;
    address) run_case "S_ADDRESS_name_entry_offered"  FAIL "claim type differs" "$@" --tamper "address:as-name"
             run_case "S_ADDRESS_needs_escaping"      FAIL "value needs JSON escaping" "$@" --address-override '경기도 성남시 분당구 가상로 100, 101동 "1001호" (가상동, 가상마을아파트)' ;;
    *) echo "  unknown entry '$e'. Known: name, birth, address."; wrong "issuer_signature_cases $e" ;;
  esac
}

# Whole-proof issuer checks and the two nullifiers. Extra args go to every case.
nullifier_cases() {
  echo ""
  echo "  Group R — accepted keys, validity date"
  run_case "R_wrong_root"            FAIL "issuer key not in the accepted set" "$@" --wrong-root
  run_case "R_valid_on_expiry_day"   PASS "$@" --valid-on 20301231
  run_case "R_valid_on_after_expiry" FAIL "entry expired" "$@" --valid-on 20310101

  echo ""
  echo "  Group N — nullifiers are bound to the signed values"
  run_case "N_base"                    PASS "$@"
  run_case "N_corrupt_name_birth"      FAIL "name-birth nullifier mismatch" "$@" --corrupt-nullifier
  run_case "N_corrupt_holder"          FAIL "holder nullifier mismatch" "$@" --corrupt-holder-nullifier
  # A value computed the right way from values the entries do not carry.
  run_case "N_free_name_birth"         FAIL "name-birth nullifier mismatch" "$@" --nullifier-from "김철수:19850615"
  run_case "N_free_holder"             FAIL "holder nullifier mismatch" "$@" --holder-nullifier-from "did:kr:mobileid:SomeoneElse0000"
  run_case "N_corrupt_scope"           FAIL "name-birth nullifier mismatch" "$@" --corrupt-scope
  run_case "N_other_name"              PASS "$@" --name "홍길순"
  run_case "N_other_birth"             PASS "$@" --birth "19850616"
  run_case "N_other_holder"            PASS "$@" --holder "did:kr:mobileid:SomeoneElse0000"
  run_case "N_other_scope"             PASS "$@" --scope "scope:beta"
  compare_nullifiers "N_name_changes_name_birth"   N_base N_other_name   differ same
  compare_nullifiers "N_birth_changes_name_birth"  N_base N_other_birth  differ same
  compare_nullifiers "N_did_changes_holder"        N_base N_other_holder same   differ
  compare_nullifiers "N_scope_changes_both"        N_base N_other_scope  differ differ
}

# The KProof server's credential status statement. Extra args go to every case.
status_cases() {
  echo ""
  echo "  Group T — credential status statement"
  run_case "T_base"                 PASS "$@"
  run_case "T_other_key"            FAIL "status signature invalid" "$@" --status-tamper "main:other-key"
  run_case "T_other_credential"     FAIL "status signature invalid" "$@" --status-tamper "main:other-vc"
  run_case "T_high_s"               FAIL "status signature invalid" "$@" --status-tamper "main:high-s"
  run_case "T_unpublished_key"      FAIL "status key is not the published one" "$@" --wrong-status-key
  run_case "T_before_window"        FAIL "status not yet valid on valid_on" "$@" --status-window 20261211:20261231
  run_case "T_after_window"         FAIL "status expired before valid_on" "$@" --status-window 20261101:20261209
  run_case "T_first_day_of_window"  PASS "$@" --status-window 20261210:20261231
  run_case "T_last_day_of_window"   PASS "$@" --status-window 20261201:20261210
  run_case "T_entries_two_credentials" FAIL "entries come from different credentials" "$@" --entry-vc-id "birth=a1b2c3d4-0000-4000-8000-0000000000b7"
  if [ "$GEN_CIRCUIT" = region ]; then
    # An address-update credential has its own id and its own statement.
    local upd="address=a1b2c3d4-0000-4000-8000-0000000000a2"
    run_case "T_address_update_credential" PASS "$@" --entry-vc-id "$upd"
    run_case "T_address_status_other_credential" FAIL "status signature invalid" "$@" --entry-vc-id "$upd" --status-tamper "address:other-vc"
    run_case "T_address_status_other_key" FAIL "status signature invalid" "$@" --entry-vc-id "$upd" --status-tamper "address:other-key"
    run_case "T_address_status_high_s"    FAIL "status signature invalid" "$@" --entry-vc-id "$upd" --status-tamper "address:high-s"
    run_case "T_address_status_expired"   FAIL "status expired before valid_on" "$@" --entry-vc-id "$upd" --address-status-window 20261101:20261209
    run_case "T_address_status_not_yet"   FAIL "status not yet valid on valid_on" "$@" --entry-vc-id "$upd" --address-status-window 20261211:20261231
  fi
}

finish_acceptance() {
  local canonical="$1"
  cp "$FIXTURE_DIR/Prover.${canonical}.toml" Prover.toml
  echo ""
  echo "  Re-running build with canonical Prover.toml ($canonical) to regenerate verifier..."
  if ! SKIP_POST_BUILD=1 bash "$BUILD" "$TARGET_REL" >"$FIXTURE_DIR/final_rebuild.log" 2>&1; then
    echo "  ✗ Final rebuild failed"
    tail -8 "$FIXTURE_DIR/final_rebuild.log" | sed 's/^/    /'
    exit 1
  fi
  echo ""
  echo "  Fixtures saved: $FIXTURE_DIR/"
  echo "  Summary: PASS=$PASSED_COUNT, FAIL (as intended)=$FAILED_COUNT, wrong=${#WRONG_CASES[@]}"
  echo ""
  if [ "$FAILED" -ne 0 ]; then
    echo "  ✗ Acceptance tests FAILED: ${WRONG_CASES[*]}"
    exit 1
  fi
  echo "  ✓ All $((PASSED_COUNT + FAILED_COUNT)) acceptance cases as intended + Solidity verifier regenerated"
}
