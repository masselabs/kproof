#!/bin/bash
# Issuer-signature probes: regenerate the fixtures, then execute every case in
# ../birth and ../address with the pinned nargo and compare each outcome with
# the expectation gen.mjs recorded. Per-case logs: ../test-vectors/<probe>-<case>.log.
#
#   circuits/mdl/kr-issuer-sig-probe/scripts/run.sh
#
# Needs node (gen.mjs) and the pinned toolchain (scripts/install-toolchain.sh).
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROBE_DIR="$(dirname "$SCRIPT_DIR")"
CIRCUITS_DIR="$(cd "$PROBE_DIR/../.." && pwd)"
# shellcheck disable=SC1091
. "$CIRCUITS_DIR/scripts/lib/toolchain.sh"

node "$SCRIPT_DIR/gen.mjs" || { echo "gen.mjs failed" >&2; exit 1; }
LOGS="$PROBE_DIR/test-vectors"
mkdir -p "$LOGS"

failures=0
total=0
for probe in birth address; do
  (cd "$PROBE_DIR/$probe" && nargo compile --silence-warnings > "$LOGS/$probe-compile.log" 2>&1) \
    || { cat "$LOGS/$probe-compile.log" >&2; echo "$probe: compile failed" >&2; exit 1; }
  while IFS=$'\t' read -r name expect why want; do
    total=$((total + 1))
    log="$LOGS/$probe-$name.log"
    file="case_${name//-/_}"
    # No Prover.toml may exist: a -p name nargo misreads falls back to it silently.
    rm -f "$PROBE_DIR/$probe/Prover.toml"
    [ -f "$PROBE_DIR/$probe/$file.toml" ] || { echo "missing $probe/$file.toml" >&2; exit 1; }
    if (cd "$PROBE_DIR/$probe" && nargo execute --silence-warnings -p "$file" > "$log" 2>&1); then got=pass; else got=fail; fi
    reason=$(grep -m1 -o "Failed assertion.*\|Assertion failed.*\|Failed constraint.*\|Cannot satisfy.*" "$log" | head -c 120 || true)
    mark=ok
    if [ "$got" != "$expect" ]; then mark=WRONG; fi
    # A failing case must fail at the assertion it is about.
    if [ "$got" = fail ] && [ -n "$want" ] && ! grep -qF "$want" "$log"; then mark=WRONG; fi
    [ "$mark" = ok ] || failures=$((failures + 1))
    printf '%-6s %-8s %-22s expect %-4s got %-4s %s | %s\n' "$mark" "$probe" "$name" "$expect" "$got" "$reason" "$why"
  done < <(node -e '
    const c = require(process.argv[1])[process.argv[2]];
    for (const x of c) console.log([x.name, x.expect, x.why, x.reason].join("\t"));
  ' "$LOGS/cases.json" "$probe")
done
echo "$((total - failures))/$total cases as expected"
[ "$failures" -eq 0 ]
