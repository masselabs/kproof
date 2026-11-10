#!/bin/bash
# Compiles SessionKeyStore.swift (the Objective-C-facing wrapper) for this Mac
# and checks the selectors the React Native bridge calls exist with the names
# KProofSessionKey.m uses. React itself is not needed for this check.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
out="$(mktemp -d)"
trap 'rm -rf "$out"' EXIT
swiftc -parse-as-library -emit-library -module-name KProofNative -emit-objc-header -emit-objc-header-path "$out/KProofNative-Swift.h" \
  -o "$out/libKProofNative.dylib" "$here/../ios/SessionKeyCore.swift" "$here/../ios/SessionKeyStore.swift"
for sel in 'generateAndReturnError:' 'unwrap:(NSString \* _Nonnull)handle block:(NSString \* _Nonnull)block error:' 'discard:'; do
  if ! grep -q -- "$sel" "$out/KProofNative-Swift.h"; then
    echo "[ERROR] the generated header has no selector matching '$sel'" >&2
    grep -n "KProofSessionKeyStore" -A12 "$out/KProofNative-Swift.h" >&2 || true
    exit 1
  fi
done
echo "[OK] KProofSessionKeyStore exposes generate/unwrap/discard with the selectors the bridge calls"
