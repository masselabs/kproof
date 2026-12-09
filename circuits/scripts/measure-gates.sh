#!/bin/bash
# Gate count and proving size of one or more Noir packages, with the pinned
# toolchain. Deterministic (no timing), so it is safe on a loaded machine.
#
#   scripts/measure-gates.sh <dir> [<dir> ...]    e.g. mdl/kr-age mdl/kr-issuer-sig-probe/birth
#
# A <dir> is relative to circuits/ or absolute. Prints, per package:
#   circuit_size   `bb gates` circuit_size (gates incl. lookup tables)
#   acir_opcodes   `bb gates` acir_opcodes
#   dyadic         2^k, k = the first 32-byte word of `bb write_vk -t evm`'s vk
#                  (the proving size: the .srs the phone needs doubles per step)
# nargo writes <dir>/target/<name>.json; the key goes to a temporary folder.
# On a deployed circuit nargo left the committed JSON untouched when the source
# was unchanged (2026-12-10, mdl/kr-*); check `git status` anyway, and never
# commit a local build (its JSON embeds this machine's paths; CI's are committed).
set -eu

[ $# -ge 1 ] || { echo "usage: $0 <circuit-dir> [...]" >&2; exit 1; }
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
CIRCUITS_DIR="$(dirname "$SCRIPT_DIR")"
# shellcheck disable=SC1091
# nargo and bb from the versioned folders toolchain.env pins (never PATH).
. "$SCRIPT_DIR/lib/toolchain.sh"

for arg in "$@"; do
  d=$(cd "$CIRCUITS_DIR" && cd "$arg" && pwd)
  [ -f "$d/Nargo.toml" ] || { echo "$arg is not a Noir package" >&2; exit 1; }
  pkg=$(grep -m1 '^name' "$d/Nargo.toml" | sed 's/.*= *"\(.*\)"/\1/')
  log=$(mktemp)
  (cd "$d" && nargo compile --silence-warnings > "$log" 2>&1) \
    || { cat "$log" >&2; rm -f "$log"; echo "$arg: nargo compile failed" >&2; exit 1; }
  rm -f "$log"
  json="$d/target/$pkg.json"
  [ -s "$json" ] || { echo "$arg: no $json after compile" >&2; exit 1; }
  gates=$(bb gates -b "$json" 2>/dev/null)
  size=$(printf '%s' "$gates" | python3 -c 'import json,sys; d=json.load(sys.stdin)["functions"][0]; print(d["circuit_size"], d["acir_opcodes"])')
  vkdir=$(mktemp -d)
  bb write_vk -b "$json" -o "$vkdir" -t evm > /dev/null 2>&1 \
    || { rm -rf "$vkdir"; echo "$arg: bb write_vk failed" >&2; exit 1; }
  k=$(head -c 32 "$vkdir/vk" | xxd -p | tr -d '\n' | python3 -c 'import sys; print(int(sys.stdin.read(), 16))')
  rm -rf "$vkdir"
  read -r cs ops <<< "$size"
  echo "$arg: circuit_size $cs, acir_opcodes $ops, dyadic 2^$k"
done
