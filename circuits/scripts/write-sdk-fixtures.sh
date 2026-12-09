#!/usr/bin/env bash
# Regenerate the SDK's real-proof fixtures (sdk/fixtures/mdl_*) with the
# toolchain.env pair, from each circuit's local Prover.toml.
#
#   circuits/scripts/write-sdk-fixtures.sh            # all three circuits
#   circuits/scripts/write-sdk-fixtures.sh mdl/kr-age # one
#
# Needs the circuit built first (scripts/build.sh <dir>): its compiled .json
# and target/vk/vk. Prover.toml is gitignored (it holds test identity data);
# the age fixture's must be gen.mjs's default conditions (v7: one range on all
# eight digits, 19850101..19851231, group 0), whose condition_set the SDK's
# tests recompute and read back from the proof.
#
# Each proof is checked with `bb verify -t evm` against the same vk before it
# is copied, so a fixture that does not verify is never written. The files are
# exactly what bb writes: `proof` raw bytes, `public_inputs` 32-byte words.
set -euo pipefail

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
CIRCUITS_DIR=$(dirname "$SCRIPT_DIR")
SDK_FIXTURES="$CIRCUITS_DIR/../sdk/fixtures"

. "$SCRIPT_DIR/lib/toolchain.sh"

# circuit directory -> fixture directory; an unknown circuit is an error.
fixture_for() {
    case "$1" in
        mdl/kr-ownership) echo mdl_ownership ;;
        mdl/kr-age)       echo mdl_age ;;
        mdl/kr-region)    echo mdl_region ;;
        *) echo "Unknown circuit '$1'. Known: mdl/kr-ownership mdl/kr-age mdl/kr-region." >&2; return 1 ;;
    esac
}

if [ "$#" -eq 0 ]; then
    set -- mdl/kr-ownership mdl/kr-age mdl/kr-region
fi

for dir in "$@"; do
    fixture=$(fixture_for "$dir")
    cdir="$CIRCUITS_DIR/$dir"
    [ -f "$cdir/Prover.toml" ] || { echo "Error: $cdir/Prover.toml not found." >&2; exit 1; }
    [ -f "$cdir/target/vk/vk" ] || { echo "Error: $cdir is not built; run scripts/build.sh $dir" >&2; exit 1; }
    name=$(sed -n 's/^name *= *"\(.*\)"/\1/p' "$cdir/Nargo.toml" | head -1)
    json="$cdir/target/$name.json"
    [ -f "$json" ] || { echo "Error: $json not found." >&2; exit 1; }

    work=$(mktemp -d)
    trap 'rm -rf "$work"' EXIT
    (cd "$cdir" && "$NARGO_BIN" execute --package "$name" fixture_witness >/dev/null)
    mv "$cdir/target/fixture_witness.gz" "$work/witness.gz"
    "$BB_BIN" prove -b "$json" -w "$work/witness.gz" -k "$cdir/target/vk/vk" -o "$work" -t evm >/dev/null
    "$BB_BIN" verify -p "$work/proof" -i "$work/public_inputs" -k "$cdir/target/vk/vk" -t evm >/dev/null

    mkdir -p "$SDK_FIXTURES/$fixture"
    cp "$work/proof" "$work/public_inputs" "$SDK_FIXTURES/$fixture/"
    echo "$dir -> sdk/fixtures/$fixture: proof $(wc -c < "$work/proof" | tr -d ' ') bytes, $(( $(wc -c < "$work/public_inputs") / 32 )) public inputs, verified with bb $BB_VERSION"
    rm -rf "$work"
    trap - EXIT
done
