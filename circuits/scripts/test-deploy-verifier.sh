#!/usr/bin/env bash
#
# Runs scripts/deploy-verifier.py end to end against a throwaway anvil chain
# and checks what it deployed with scripts/verify-onchain.sh and
# scripts/check-deployed-code.py:
#
#   scripts/test-deploy-verifier.sh
#
# Nothing leaves this machine: anvil runs on a free local port and is killed
# on exit, the deploy key is the one anvil prints for its own first account,
# and every record goes to a temporary folder (DEPLOY_OUTPUT_DIR), never into
# deployments/. No public network is contacted.
#
# Cases:
#   1. Refused before anything is sent: production and unknown network names,
#      an unknown circuit, each missing anvil variable, an RPC answering
#      another chain id, and giwa-sepolia while its sources are uncommitted or
#      .env.development is absent (skipped when that file exists, so this test
#      can never reach GIWA Sepolia).
#   2. All three verifiers on a fresh chain: both libraries and three
#      verifiers deployed (5 transactions), recorded with transaction hash,
#      code hash, bb version and source commit; the library hashes the
#      deploy recorded equal scripts/lib/verifier-libraries.sh's on chain.
#   3. verify-onchain.sh <circuit> anvil with each SDK fixture proof and
#      TAMPER_FIELDS=default: honest accepted, a changed public input, a
#      changed proof byte and 7 changed proof fields rejected.
#   4. check-deployed-code.py anvil all: 3 of 3 match.
#   5. A rerun sends nothing.
#   6. A verifier record from another source: the verifier is redeployed on
#      the recorded libraries (1 transaction) and the old record is kept
#      under "replaces".
#   7. Stale library records refused, nothing sent: an address holding other
#      code, an address with no code, a codeHash that disagrees with the file
#      name.
#   8. A record pointing at another circuit's verifier: check-deployed-code.py
#      and verify-onchain.sh both fail.
#
# Needs: anvil, cast, forge (Foundry 1.4.3), the pinned bb
# (scripts/install-toolchain.sh), the circuits built (target/*.sol,
# target/vk) and the SDK fixtures (../sdk/fixtures/mdl_*).

set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CIRCUITS_DIR="$(dirname "$SCRIPT_DIR")"
cd "$CIRCUITS_DIR"
# shellcheck disable=SC1091
. "$SCRIPT_DIR/lib/verifier-libraries.sh"
# shellcheck disable=SC1091
. "$CIRCUITS_DIR/toolchain.env"

DEPLOY="$SCRIPT_DIR/deploy-verifier.py"
CHECK="$SCRIPT_DIR/check-deployed-code.py"
VERIFY="$SCRIPT_DIR/verify-onchain.sh"
CIRCUITS="mdl/kr-ownership mdl/kr-age mdl/kr-region"

fixture() {
    case "$1" in
        mdl/kr-ownership) echo ../sdk/fixtures/mdl_ownership ;;
        mdl/kr-age) echo ../sdk/fixtures/mdl_age ;;
        mdl/kr-region) echo ../sdk/fixtures/mdl_region ;;
        *) echo "no fixture for circuit '$1'" >&2; exit 1 ;;
    esac
}
circuit_id() {
    case "$1" in
        mdl/kr-ownership) echo mdl_kr_ownership ;;
        mdl/kr-age) echo mdl_kr_age ;;
        mdl/kr-region) echo mdl_kr_region ;;
        *) echo "no id for circuit '$1'" >&2; exit 1 ;;
    esac
}

PASS=0
FAIL=0
ok() { echo "  PASS  $*"; PASS=$((PASS + 1)); }
bad() { echo "  FAIL  $*"; FAIL=$((FAIL + 1)); }

WORK=$(mktemp -d)
PIDS=()
cleanup() {
    for p in ${PIDS[@]+"${PIDS[@]}"}; do kill "$p" 2>/dev/null || true; done
    rm -rf "$WORK"
}
trap cleanup EXIT

for c in $CIRCUITS; do
    f=$(fixture "$c")
    for need in "$f/proof" "$f/public_inputs" "$c/target/vk/vk"; do
        [ -f "$need" ] || { echo "Missing $need (see this script's header)." >&2; exit 1; }
    done
done

# start_anvil <log> [anvil args...]: starts a fresh node and sets NODE_URL.
# Not called in $(...): the pid must reach PIDS in this shell, or cleanup
# cannot kill the node.
start_anvil() {
    local log="$1" port url
    shift
    port=$(python3 -c 'import socket; s = socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
    url="http://127.0.0.1:$port"
    anvil --host 127.0.0.1 --port "$port" "$@" > "$log" 2>&1 &
    PIDS+=($!)
    for _ in $(seq 1 100); do
        cast chain-id --rpc-url "$url" > /dev/null 2>&1 && { NODE_URL="$url"; return 0; }
        sleep 0.1
    done
    echo "anvil did not start:" >&2; cat "$log" >&2; return 1
}

start_anvil "$WORK/anvil.log" || exit 1
export ANVIL_RPC_URL="$NODE_URL"
# anvil's own first account, read from what anvil printed: a development key
# that holds nothing anywhere else.
PRIVATE_KEY=$(python3 -c '
import re, sys
m = re.search(r"Private Keys.*?\(0\) (0x[0-9a-fA-F]{64})", open(sys.argv[1]).read(), re.S)
sys.exit("no private key in the anvil output") if not m else print(m.group(1))
' "$WORK/anvil.log") || exit 1
export PRIVATE_KEY
FROM=$(python3 -c '
import re, sys
m = re.search(r"Available Accounts.*?\(0\) (0x[0-9a-fA-F]{40})", open(sys.argv[1]).read(), re.S)
sys.exit("no account in the anvil output") if not m else print(m.group(1))
' "$WORK/anvil.log") || exit 1
CHAIN=$(cast chain-id --rpc-url "$ANVIL_RPC_URL")
echo "anvil on $ANVIL_RPC_URL (chain $CHAIN), deployer $FROM"
echo ""

nonce() { cast nonce "$FROM" --rpc-url "${1:-$ANVIL_RPC_URL}"; }
rec() { python3 -c 'import json, sys; d = json.load(open(sys.argv[1])); print(eval(sys.argv[2], {}, {"d": d}))' "$1" "$2"; }
lc() { echo "$1" | tr '[:upper:]' '[:lower:]'; }

# refused <label> <expected text> <command...>: must fail, print the text,
# and send nothing.
refused() {
    local label="$1" want="$2" before after
    shift 2
    before=$(nonce)
    if "$@" > "$WORK/refused.log" 2>&1; then
        bad "$label: accepted"; cat "$WORK/refused.log"; return
    fi
    after=$(nonce)
    if grep -qF -- "$want" "$WORK/refused.log" && [ "$before" = "$after" ]; then
        ok "$label: refused, nothing sent -- $(grep -m1 -F -- "$want" "$WORK/refused.log")"
    else
        bad "$label: expected '$want', nonce $before -> $after"; cat "$WORK/refused.log"
    fi
}

OUT="$WORK/out"
DEP="$OUT/deployments/anvil"
export DEPLOY_OUTPUT_DIR="$OUT"

echo "1. Refused before anything is sent"
refused "network giwa" "production network" "$DEPLOY" giwa all
refused "network mainnet" "production network" "$DEPLOY" mainnet mdl/kr-age
refused "unknown network" "Unknown network 'giwa-testnet'" "$DEPLOY" giwa-testnet all
refused "unknown circuit" "Unknown circuit directory 'mdl/kr-name'" "$DEPLOY" anvil mdl/kr-name
refused "no circuit" "usage: scripts/deploy-verifier.py" "$DEPLOY" anvil
refused "ANVIL_RPC_URL unset" "ANVIL_RPC_URL must be set" env -u ANVIL_RPC_URL "$DEPLOY" anvil all
refused "PRIVATE_KEY unset" "PRIVATE_KEY must be set" env -u PRIVATE_KEY "$DEPLOY" anvil all
refused "DEPLOY_OUTPUT_DIR unset" "DEPLOY_OUTPUT_DIR must be set" env -u DEPLOY_OUTPUT_DIR "$DEPLOY" anvil all
refused "malformed PRIVATE_KEY" "is not 32 bytes of hex" env PRIVATE_KEY=0x1234 "$DEPLOY" anvil all
start_anvil "$WORK/anvil-other.log" --chain-id 91342 || exit 1
OTHER_URL="$NODE_URL"
refused "RPC on chain 91342 named as anvil" "answers chain id 91342, not 31337" \
    env ANVIL_RPC_URL="$OTHER_URL" "$DEPLOY" anvil all
[ "$(nonce "$OTHER_URL")" = 0 ] && ok "nothing sent to the chain-91342 node" || bad "a transaction reached the chain-91342 node"
if [ -f .env.development ]; then
    echo "  SKIP  giwa-sepolia refusal: .env.development exists, and this test never runs against GIWA Sepolia"
else
    DIRTY=$(git status --porcelain -- mdl/*/target/*.sol mdl/*/target/vk/vk)
    if [ -n "$DIRTY" ]; then
        refused "giwa-sepolia with uncommitted verifier sources" "has uncommitted changes" "$DEPLOY" giwa-sepolia all
    else
        refused "giwa-sepolia without .env.development" ".env.development not found" "$DEPLOY" giwa-sepolia all
    fi
fi
[ ! -e "$OUT/deployments" ] && ok "no record written by any refused run" || bad "a refused run wrote $(find "$OUT" -type f)"
echo ""

echo "2. All three verifiers on a fresh chain"
before=$(nonce)
if "$DEPLOY" anvil all > "$WORK/d1.log" 2>&1; then
    ok "deploy-verifier.py anvil all exited 0"
else
    bad "deploy-verifier.py anvil all exited non-zero"; cat "$WORK/d1.log"
fi
after=$(nonce)
[ $((after - before)) -eq 5 ] && ok "5 transactions (2 libraries, 3 verifiers)" || bad "$((after - before)) transactions, expected 5"
T_REC=$(find "$DEP/libraries/ZKTranscriptLib" -name '*.json' 2>/dev/null)
R_REC=$(find "$DEP/libraries/RelationsLib" -name '*.json' 2>/dev/null)
if [ "$(echo "$T_REC" | grep -c .)" = 1 ] && [ "$(echo "$R_REC" | grep -c .)" = 1 ]; then
    ok "one record each under libraries/ZKTranscriptLib and libraries/RelationsLib"
else
    bad "library records: [$T_REC] [$R_REC]"; find "$OUT" -type f
fi
T_ADDR=$(rec "$T_REC" 'd["address"]'); R_ADDR=$(rec "$R_REC" 'd["address"]')
T_HASH=$(rec "$T_REC" 'd["codeHash"]'); R_HASH=$(rec "$R_REC" 'd["codeHash"]')
[ "$(basename "$T_REC" .json)" = "$T_HASH" ] && [ "$(basename "$R_REC" .json)" = "$R_HASH" ] \
    && ok "library records are filed under their own codeHash" || bad "library record name/codeHash mismatch"
[ "$(library_onchain_hash "$T_ADDR" "$ANVIL_RPC_URL")" = "$T_HASH" ] \
    && [ "$(library_onchain_hash "$R_ADDR" "$ANVIL_RPC_URL")" = "$R_HASH" ] \
    && ok "verifier-libraries.sh hashes the code at both library addresses to the recorded hashes" \
    || bad "library code on chain does not hash (verifier-libraries.sh) to the recorded hash"
HEAD_COMMIT=$(git rev-parse HEAD)
for c in $CIRCUITS; do
    id=$(circuit_id "$c")
    r="$DEP/$id.json"
    [ -f "$r" ] || { bad "$id: no record $r"; continue; }
    addr=$(rec "$r" 'd["address"]')
    tx=$(rec "$r" 'd["txHash"]')
    receipt_addr=$(cast receipt "$tx" contractAddress --rpc-url "$ANVIL_RPC_URL")
    modified=$(git status --porcelain -- "$c/target" | grep -E '\.sol$|/vk/vk$' | grep -c . || true)
    want_mod=False; [ "$modified" -gt 0 ] && want_mod=True
    if [ "$(lc "$receipt_addr")" = "$(lc "$addr")" ] \
        && [ "$(rec "$r" 'd["bbVersion"]')" = "$BB_VERSION" ] \
        && [ "$(rec "$r" 'd["nargoVersion"]')" = "$NARGO_VERSION" ] \
        && [ "$(rec "$r" 'd["sourceCommit"]')" = "$HEAD_COMMIT" ] \
        && [ "$(rec "$r" 'd["sourceModified"]')" = "$want_mod" ] \
        && [ "$(rec "$r" 'd["circuit"]')" = "$id" ] \
        && [ "$(rec "$r" 'd["libraries"]["ZKTranscriptLib"]["address"]')" = "$T_ADDR" ] \
        && [ "$(rec "$r" 'd["libraries"]["RelationsLib"]["address"]')" = "$R_ADDR" ]; then
        ok "$id: $addr, tx $tx; bb $BB_VERSION, nargo $NARGO_VERSION, kproof $HEAD_COMMIT (sourceModified $want_mod); linked to both recorded libraries"
    else
        bad "$id: record does not match the chain / toolchain / commit"; cat "$r"
    fi
    code=$(lc "$(cast code "$addr" --rpc-url "$ANVIL_RPC_URL")")
    [[ "$code" == *"$(lc "${T_ADDR#0x}")"* && "$code" == *"$(lc "${R_ADDR#0x}")"* ]] \
        && ok "$id: verifier code calls both library addresses" || bad "$id: verifier code lacks a library address"
done
echo ""

echo "3. verify-onchain.sh <circuit> anvil <SDK fixture>, TAMPER_FIELDS=default"
for c in $CIRCUITS; do
    f=$(fixture "$c")
    log="$WORK/v-$(circuit_id "$c").log"
    if TAMPER_FIELDS=default "$VERIFY" "$c" anvil "$f" > "$log" 2>&1; then
        n=$(grep -c '^   rejected' "$log")
        if grep -q 'accepted: the contract returned true' "$log" && [ "$n" -eq 9 ]; then
            ok "$c: $f accepted; $n changes rejected (public input, proof byte, 7 proof fields)"
        else
            bad "$c: exit 0 but $n rejections (expected 9)"; cat "$log"
        fi
    else
        bad "verify-onchain.sh $c anvil $f"; cat "$log"
    fi
done
echo ""

echo "4. check-deployed-code.py anvil all"
if "$CHECK" anvil all > "$WORK/check.log" 2>&1 && grep -q '^3 of 3 match' "$WORK/check.log"; then
    ok "3 of 3 match"; sed 's/^/        /' "$WORK/check.log"
else
    bad "check-deployed-code.py anvil all"; cat "$WORK/check.log"
fi
echo ""

echo "5. A rerun sends nothing"
before=$(nonce)
if "$DEPLOY" anvil all > "$WORK/d2.log" 2>&1; then
    after=$(nonce)
    if [ "$before" = "$after" ] && [ "$(grep -c 'already deployed at' "$WORK/d2.log")" -eq 3 ] \
        && [ "$(grep -c 'reusing' "$WORK/d2.log")" -eq 2 ]; then
        ok "no transaction; 2 libraries reused, 3 verifiers already deployed"
    else
        bad "rerun: nonce $before -> $after"; cat "$WORK/d2.log"
    fi
else
    bad "rerun exited non-zero"; cat "$WORK/d2.log"
fi
echo ""

echo "6. A verifier recorded from another source is redeployed on the recorded libraries"
OUT6="$WORK/out6"
cp -R "$OUT" "$OUT6"
OLD_AGE=$(rec "$DEP/mdl_kr_age.json" 'd["address"]')
python3 -c '
import json, sys
p = sys.argv[1]; d = json.load(open(p)); d["sourceSha256"] = "0" * 64
json.dump(d, open(p, "w"), indent=2)
' "$OUT6/deployments/anvil/mdl_kr_age.json"
before=$(nonce)
if DEPLOY_OUTPUT_DIR="$OUT6" "$DEPLOY" anvil mdl/kr-age > "$WORK/d6.log" 2>&1; then
    after=$(nonce)
    R6="$OUT6/deployments/anvil/mdl_kr_age.json"
    NEW_AGE=$(rec "$R6" 'd["address"]')
    if [ $((after - before)) -eq 1 ] && [ "$(lc "$NEW_AGE")" != "$(lc "$OLD_AGE")" ] \
        && [ "$(rec "$R6" 'd["replaces"]["address"]')" = "$OLD_AGE" ] \
        && [ "$(rec "$R6" 'd["libraries"]["ZKTranscriptLib"]["address"]')" = "$T_ADDR" ]; then
        ok "1 transaction; new verifier $NEW_AGE on the same libraries; replaces $OLD_AGE"
    else
        bad "redeploy: nonce $before -> $after"; cat "$WORK/d6.log" "$R6"
    fi
    DEPLOY_OUTPUT_DIR="$OUT6" "$VERIFY" mdl/kr-age anvil "$(fixture mdl/kr-age)" > "$WORK/v6.log" 2>&1 \
        && ok "verify-onchain.sh accepts the fixture on the redeployed verifier" \
        || { bad "verify-onchain.sh on the redeployed verifier"; cat "$WORK/v6.log"; }
else
    bad "redeploy exited non-zero"; cat "$WORK/d6.log"
fi
echo ""

echo "7. Stale library records are refused"
# plant <dir> <address> <codeHash field>: only a ZKTranscriptLib record, filed
# under the hash the verifiers need.
plant() {
    mkdir -p "$1/deployments/anvil/libraries/ZKTranscriptLib"
    python3 -c '
import json, sys
json.dump({"contract": "ZKTranscriptLib", "address": sys.argv[1], "network": "anvil", "chainId": 31337,
           "codeHash": sys.argv[2]}, open(sys.argv[3], "w"), indent=2)
' "$2" "$3" "$1/deployments/anvil/libraries/ZKTranscriptLib/$T_HASH.json"
}
plant "$WORK/stale-a" "$R_ADDR" "$T_HASH"
refused "ZKTranscriptLib record naming RelationsLib's address" "has code hash $R_HASH, but the verifiers need code hash $T_HASH" \
    env DEPLOY_OUTPUT_DIR="$WORK/stale-a" "$DEPLOY" anvil mdl/kr-age
plant "$WORK/stale-b" 0x000000000000000000000000000000000000dEaD "$T_HASH"
refused "record naming an address with no code" "no code at 0x000000000000000000000000000000000000dEaD" \
    env DEPLOY_OUTPUT_DIR="$WORK/stale-b" "$DEPLOY" anvil mdl/kr-age
plant "$WORK/stale-c" "$T_ADDR" "$R_HASH"
refused "record whose codeHash disagrees with its file name" "but says codeHash '$R_HASH'" \
    env DEPLOY_OUTPUT_DIR="$WORK/stale-c" "$DEPLOY" anvil mdl/kr-age
for d in stale-a stale-b stale-c; do
    [ -f "$WORK/$d/deployments/anvil/mdl_kr_age.json" ] && bad "$d: a verifier was recorded"
done
echo ""

echo "8. A record pointing at another circuit's verifier"
OUT8="$WORK/out8"
cp -R "$OUT" "$OUT8"
REGION=$(rec "$DEP/mdl_kr_region.json" 'd["address"]')
python3 -c '
import json, sys
p = sys.argv[1]; d = json.load(open(p)); d["address"] = sys.argv[2]
json.dump(d, open(p, "w"), indent=2)
' "$OUT8/deployments/anvil/mdl_kr_age.json" "$REGION"
if DEPLOY_OUTPUT_DIR="$OUT8" "$CHECK" anvil mdl/kr-age > "$WORK/c8.log" 2>&1; then
    bad "check-deployed-code.py accepted it"; cat "$WORK/c8.log"
else
    grep -q 'DIFFERS FROM' "$WORK/c8.log" && ok "check-deployed-code.py: DIFFERS, exit 1" \
        || { bad "check-deployed-code.py failed for another reason"; cat "$WORK/c8.log"; }
fi
if DEPLOY_OUTPUT_DIR="$OUT8" "$VERIFY" mdl/kr-age anvil "$(fixture mdl/kr-age)" > "$WORK/v8.log" 2>&1; then
    bad "verify-onchain.sh accepted the age proof on the region verifier"; cat "$WORK/v8.log"
else
    grep -q 'the contract rejects it' "$WORK/v8.log" && ok "verify-onchain.sh: the region verifier rejects the age proof" \
        || { bad "verify-onchain.sh failed for another reason"; cat "$WORK/v8.log"; }
fi
echo ""

echo "passed $PASS, failed $FAIL"
[ "$FAIL" -eq 0 ]
