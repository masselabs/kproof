#!/bin/bash
# Compiles ios/SessionKeyCore.swift for this Mac and checks it against node's
# RSA-OAEP-SHA256. The same Security calls run on iOS; this checks the
# parameters and the SubjectPublicKeyInfo framing without a device.
# Prerequisites: Xcode command line tools (swiftc), Node 24.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
swiftc -O -o "$out/session-key-core" "$here/../ios/SessionKeyCore.swift" "$here/main.swift"
NODE_OPTIONS= node "$here/drive.mjs" "$out/session-key-core"
