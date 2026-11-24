#!/bin/bash
# Rebuild mopro's test vectors (mopro/test-vectors/noir/) with the circuit
# toolchain the phone proves with.
#
#   ./scripts/mopro-test-vectors.sh              # every vector
#   ./scripts/mopro-test-vectors.sh multiplier   # only noir_multiplier2
#   ./scripts/mopro-test-vectors.sh mdl          # only the mobile ID circuits
#
# Run it after every toolchain change (circuits/toolchain.env) and after the
# mobile ID circuits are rebuilt: a vector compiled by another nargo, or a key
# written by another bb, makes mopro's tests measure the wrong prover.
#
# What it writes, and from where:
#   noir_multiplier2.{json,vk,_poseidon.vk,srs}          (committed)
#       compiled here from mopro/test-vectors/noir/noir_multiplier2/ (a Nargo
#       project) with the pinned nargo; keys from the pinned bb (`-t evm` =
#       Keccak + ZK, what the app proves with; `-t noir-recursive` = Poseidon2
#       + ZK); the .srs by the vendored noir-rs's srs_downloader
#       (mopro/vendor/noir-rs), the sizing the phone's prover uses.
#   mdl_kr_{ownership,age,region}.{json,vk,srs}, *_inputs.json  (git-ignored)
#       json, vk and srs copied from circuits/mdl/<dir>/target, which
#       circuits/scripts/build.sh writes and the app downloads. Refused unless
#       the JSON was compiled by the pinned nargo and the key is what the
#       pinned bb computes for it -- build the circuit first. The .srs is the
#       published one, checked to hold max(2^k, 512) + 1 points for the key's
#       k. The inputs are the circuit's local Prover.toml (personal data, never
#       committed; circuits/mdl/scripts/gen.mjs writes one, demo data without
#       --input) flattened in ABI order, as the app passes them to the prover.
#
# Prerequisites: circuits/scripts/install-toolchain.sh (the pinned nargo and
# bb in their versioned folders; circuits/scripts/lib/toolchain.sh resolves
# them, never PATH), Rust (cargo), python3 (3.11+, for tomllib), and network
# access for the multiplier's reference string (crs.aztec.network).
set -euo pipefail

PROJECT_HOME="$(cd "$(dirname "$0")/.." && pwd)"
CIRCUITS="$PROJECT_HOME/circuits"
MOPRO="$PROJECT_HOME/mopro"
TV="$MOPRO/test-vectors/noir"
WHAT=${1:-all}
case "$WHAT" in
    all|multiplier|mdl) ;;
    *) echo "usage: $0 [all|multiplier|mdl]" >&2; exit 1 ;;
esac

# shellcheck disable=SC1091
. "$CIRCUITS/scripts/lib/toolchain.sh"
echo "nargo $NARGO_VERSION ($NARGO_BIN), bb $BB_VERSION ($BB_BIN)"

# noir_version in a compiled circuit reads "<version>+<commit>".
compiled_by() {
    python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["noir_version"].split("+")[0])' "$1"
}

# Keep what the prover reads: nargo writes the source of every file into
# file_map, with absolute paths of the machine that compiled it.
copy_circuit() {  # <compiled json> <out json>
    python3 -I -c '
import json, sys
d = json.load(open(sys.argv[1]))
json.dump({k: d[k] for k in ("noir_version", "hash", "abi", "bytecode")}, open(sys.argv[2], "w"), separators=(",", ":"))
' "$1" "$2"
}

if [ "$WHAT" != mdl ]; then
    command -v cargo >/dev/null 2>&1 || PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"
    # Its own target directory: mopro/target is also used by builds that must
    # not see a half-built tree of this one.
    SRS_TARGET="$MOPRO/target/vendor-noir-rs"
    (cd "$MOPRO/vendor/noir-rs" && CARGO_TARGET_DIR="$SRS_TARGET" \
        cargo build --release --locked --features srs-downloader --bin srs_downloader >&2)
    SRS_DOWNLOADER="$SRS_TARGET/release/srs_downloader"

    SRC="$TV/noir_multiplier2"
    (cd "$SRC" && "$NARGO_BIN" compile --force)
    OUT="$SRC/target"
    [ "$(compiled_by "$OUT/noir_multiplier2.json")" = "$NARGO_VERSION" ] || {
        echo "noir_multiplier2.json was not compiled by nargo $NARGO_VERSION" >&2; exit 1; }
    rm -rf "$OUT/vk-evm" "$OUT/vk-poseidon"
    "$BB_BIN" write_vk -b "$OUT/noir_multiplier2.json" -o "$OUT/vk-evm" -t evm
    "$BB_BIN" write_vk -b "$OUT/noir_multiplier2.json" -o "$OUT/vk-poseidon" -t noir-recursive
    copy_circuit "$OUT/noir_multiplier2.json" "$TV/noir_multiplier2.json"
    cp "$OUT/vk-evm/vk" "$TV/noir_multiplier2.vk"
    cp "$OUT/vk-poseidon/vk" "$TV/noir_multiplier2_poseidon.vk"
    "$SRS_DOWNLOADER" -c "$TV/noir_multiplier2.json" -o "$TV/noir_multiplier2.srs" >&2
    [ -s "$TV/noir_multiplier2.srs" ] || { echo "no reference string written for noir_multiplier2" >&2; exit 1; }
fi

if [ "$WHAT" != multiplier ]; then
    for pair in kr-ownership:mdl_kr_ownership kr-age:mdl_kr_age kr-region:mdl_kr_region; do
        dir=${pair%%:*}; name=${pair##*:}
        src="$CIRCUITS/mdl/$dir"
        built="$src/target"
        json="$built/$name.json"
        for f in "$json" "$built/vk/vk" "$built/$name.srs"; do
            [ -f "$f" ] || { echo "$f is missing. Build it: circuits/scripts/build.sh mdl/$dir" >&2; exit 1; }
        done
        [ -f "$src/Prover.toml" ] || {
            echo "$src/Prover.toml is missing (never committed). Write one: (cd circuits/mdl && node scripts/gen.mjs --circuit ${dir#kr-})" >&2
            exit 1; }
        got=$(compiled_by "$json")
        [ "$got" = "$NARGO_VERSION" ] || {
            echo "$json was compiled by nargo $got, toolchain.env pins $NARGO_VERSION." >&2
            echo "  Build it: circuits/scripts/build.sh mdl/$dir" >&2; exit 1; }
        # The key must be the one this bb computes for that bytecode, not a
        # leftover from an earlier build in the same folder.
        check=$(mktemp -d)
        "$BB_BIN" write_vk -b "$json" -o "$check" -t evm >/dev/null
        if ! cmp -s "$check/vk" "$built/vk/vk"; then
            rm -rf "$check"
            echo "$built/vk/vk is not what bb $BB_VERSION computes for $json. Rebuild: circuits/scripts/build.sh mdl/$dir" >&2
            exit 1
        fi
        rm -rf "$check"
        copy_circuit "$json" "$TV/$name.json"
        cp "$built/vk/vk" "$TV/$name.vk"
        cp "$built/$name.srs" "$TV/$name.srs"
        python3 -I - "$TV/$name.json" "$TV/$name.vk" "$TV/$name.srs" "$src/Prover.toml" "$TV/${name}_inputs.json" <<'PY'
import json, struct, sys, tomllib

circuit_path, vk_path, srs_path, prover_path, out_path = sys.argv[1:]

# The .srs must hold exactly what the prover loads for this circuit:
# max(2^k, 512) + 1 points, k = log2 of the proving size (the key's first field).
k = int.from_bytes(open(vk_path, 'rb').read()[:32], 'big')
srs = open(srs_path, 'rb').read()
n = struct.unpack('<I', srs[-4:])[0]
if len(srs) != 8 + n * 64 + 8 + 128 + 4:
    sys.exit(f'{srs_path}: {len(srs)} bytes is not a {n}-point .srs')
if n != max(1 << k, 512) + 1:
    sys.exit(f'{srs_path}: {n} points, the key (k = {k}) needs {max(1 << k, 512) + 1}')

# Flatten Prover.toml in ABI order: witness i is the i-th scalar.
def flat(t, v, where):
    kind = t['kind']
    if kind in ('field', 'integer'):
        if kind == 'integer' and t['sign'] != 'unsigned':
            sys.exit(f'{where}: signed integers are not handled here')
        x = int(v, 0) if isinstance(v, str) else int(v)
        if x < 0:
            sys.exit(f'{where}: negative value {x}')
        return [str(x)]
    if kind == 'boolean':
        return ['1' if v else '0']
    if kind == 'array':
        if len(v) != t['length']:
            sys.exit(f'{where}: {len(v)} values, the ABI says {t["length"]}')
        return [s for i, x in enumerate(v) for s in flat(t['type'], x, f'{where}[{i}]')]
    if kind == 'string':
        if len(v) != t['length']:
            sys.exit(f'{where}: string of {len(v)}, the ABI says {t["length"]}')
        return [str(b) for b in v.encode()]
    if kind == 'struct':
        return [s for f in t['fields'] for s in flat(f['type'], v[f['name']], f'{where}.{f["name"]}')]
    sys.exit(f'{where}: ABI kind {kind!r} is not handled here')

abi = json.load(open(circuit_path))['abi']
values = tomllib.load(open(prover_path, 'rb'))
names = [p['name'] for p in abi['parameters']]
extra = sorted(set(values) - set(names))
if extra:
    sys.exit(f'{prover_path}: values the circuit does not take: {", ".join(extra)}')
inputs = []
for p in abi['parameters']:
    if p['name'] not in values:
        sys.exit(f'{prover_path}: no value for {p["name"]}')
    inputs += flat(p['type'], values[p['name']], p['name'])
json.dump(inputs, open(out_path, 'w'))
print(f'{out_path}: {len(inputs)} inputs; {srs_path}: {n} points (k = {k})')
PY
    done
fi

echo "Test vectors in mopro/test-vectors/noir (nargo $NARGO_VERSION, bb $BB_VERSION):"
ls -l "$TV" | awk 'NR > 1 {print "  " $5 "\t" $9}'
