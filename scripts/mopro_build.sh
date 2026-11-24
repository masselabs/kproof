#!/bin/bash

# mopro build script - React Native bindings (iOS + Android)
#
# Usage: ./scripts/mopro_build.sh [--with-x86_64-android]
#
#   --with-x86_64-android  also build x86_64-linux-android (emulators on x86
#                          hosts). Off by default: the app ships arm64-v8a
#                          only, and the sync below copies every ABI built.
#
# Environment:
#   MOPRO_TARGET_DIR  cargo target directory (default mopro/target). Point it
#                     elsewhere to build without touching libraries another
#                     build in mopro/target is using.
#   MOPRO_SKIP_SYNC=1 stop after checking the artifacts: do not copy them into
#                     app/mopro_bindings (which the app builds from).
#
# The prover is the vendored noir-rs in mopro/vendor/noir-rs (see its
# MANIFEST and PATCHES.md). This script refuses to build when that copy's
# Noir tag or the barretenberg-rs in mopro/Cargo.lock differs from
# circuits/toolchain.env: the phone would then produce proofs for circuits
# nothing else built.
#
# Prerequisites:
# 1. mopro CLI 0.3.7 (WITH --locked), Zig 0.16.0 (Android linking) and the
#    pinned uniffi-bindgen-react-native (TypeScript bindings):
#      ./scripts/install-mopro-toolchain.sh
#    Without --locked it resolves mopro-ffi to the newest 0.3.x, whose API
#    moved, and fails to compile (no ReactNativeBindingsParams / expected
#    AndroidBindingsParams). This is dependency drift, not a Rust problem.
# 2. cargo-ndk, or the Android leg dies with "no such command: ndk":
#      cargo install cargo-ndk
# 3. Rust targets (install-mopro-toolchain.sh adds them):
#      rustup target add aarch64-apple-ios aarch64-apple-ios-sim aarch64-linux-android x86_64-linux-android
# 4. Android NDK matching android/build.gradle (27.1.12297006). Taken from
#    ANDROID_NDK_HOME, else found as $ANDROID_HOME/ndk/<pinned version>.
# 5. circuit JSON + SRS + VK files in mopro/test-vectors/noir/
#    (./scripts/mopro-test-vectors.sh writes them)

set -e

# mopro and the bindings sync run Node. A terminal wrapper can leave a
# --require in NODE_OPTIONS that points at a file which no longer exists; every
# Node call then dies with MODULE_NOT_FOUND, and mopro reports "Failed to set
# files in package.json" while exiting 0 (2026-11-06). Nothing here needs it.
unset NODE_OPTIONS
WITH_X86_64_ANDROID=0
for arg in "$@"; do
    case "$arg" in
        --with-x86_64-android) WITH_X86_64_ANDROID=1 ;;
        *) echo "usage: $0 [--with-x86_64-android]" >&2; exit 1 ;;
    esac
done

# The Rust crate is still named `proofport` (it came from the ZKProofport
# monorepo), so its libraries are libproofport.* and the generated module is
# proofport.ts. Renaming it renames every generated file and the bindings
# template that loads them; do that in one change, not piecemeal.

# Pinned with scripts/install-mopro-toolchain.sh; this script refuses others.
MOPRO_CLI_VERSION=0.3.7
ZIG_VERSION=0.16.0
command -v mopro >/dev/null 2>&1 || PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH"
[ -x "$HOME/.zig/$ZIG_VERSION/zig" ] && PATH="$HOME/.zig/$ZIG_VERSION:$PATH"
got_mopro=$(mopro --version 2>/dev/null | awk '{print $2}')
got_zig=$(zig version 2>/dev/null || echo "not found")
if [ "$got_mopro" != "$MOPRO_CLI_VERSION" ] || [ "$got_zig" != "$ZIG_VERSION" ]; then
    echo "Error: need mopro-cli $MOPRO_CLI_VERSION and Zig $ZIG_VERSION, have mopro '${got_mopro:-not found}' and zig '$got_zig'." >&2
    echo "  Install them: ./scripts/install-mopro-toolchain.sh" >&2
    exit 1
fi
UBRN_REV=f110658c9dc5d8ee7481341fff1165e4532c2c27
if ! cargo install --list | grep -q "^uniffi-bindgen-react-native .*#${UBRN_REV:0:8}"; then
    echo "Error: uniffi-bindgen-react-native is not the pinned build ${UBRN_REV:0:8} (see install-mopro-toolchain.sh)." >&2
    echo "  Install it: ./scripts/install-mopro-toolchain.sh" >&2
    exit 1
fi

# mopro copies the React Native template from the mopro-ffi source cargo
# extracted when it built the CLI (the path is compiled into the binary).
# Cargo deletes extracted sources unused for a month, and then mopro fails
# halfway with "Failed to copy react_native folder" (2026-11-24).
MOPRO_FFI_SRC=$(grep -ao '/[A-Za-z0-9._/-]*/mopro-ffi-[0-9][0-9.]*/src/app_config/constants\.rs' "$(command -v mopro)" | head -1)
MOPRO_TEMPLATE="${MOPRO_FFI_SRC%/src/app_config/constants.rs}/src/app_config/template/react_native"
if [ -z "$MOPRO_FFI_SRC" ] || [ ! -d "$MOPRO_TEMPLATE" ]; then
    echo "Error: mopro's react_native template is missing: '$MOPRO_TEMPLATE'." >&2
    echo "  Cargo removed the extracted mopro-ffi source. Restore it: ./scripts/install-mopro-toolchain.sh" >&2
    exit 1
fi

PROJECT_HOME="$(cd "$(dirname "$0")/.." && pwd)"
MOPRO_DIR="${PROJECT_HOME}/mopro"
MOPRO_TARGET_DIR="${MOPRO_TARGET_DIR:-${MOPRO_DIR}/target}"
mkdir -p "$MOPRO_TARGET_DIR"
MOPRO_TARGET_DIR="$(cd "$MOPRO_TARGET_DIR" && pwd)"
# mopro hands the build to uniffi-bindgen-react-native, which asks cargo
# metadata for the target directory, so CARGO_BUILD_TARGET_DIR moves it.
# NOT CARGO_TARGET_DIR: that outranks the CARGO_BUILD_TARGET_DIR mopro gives
# its own throwaway NDK-linked build (made only to read UniFFI metadata, into
# mopro/build/rn-bindgen), and in ZKProofport on 2026-11-17 it sent that
# build over the Zig-linked arm64 library -- one that cannot load on a phone
# (see the libc++ check below). Unset in case the caller's shell exports it.
unset CARGO_TARGET_DIR
export CARGO_BUILD_TARGET_DIR="$MOPRO_TARGET_DIR"

# The phone's prover and the circuit toolchain are one set. The vendored
# noir-rs names the Noir tag it builds against; Cargo.lock names the
# barretenberg-rs it links; circuits/toolchain.env names what compiled the
# circuits and wrote their keys. Any disagreement: stop.
# shellcheck disable=SC1091
. "${PROJECT_HOME}/circuits/toolchain.env"
VENDORED_NOIR_TAG=$(sed -n 's/^acvm = .*tag = "\([^"]*\)".*/\1/p' "${MOPRO_DIR}/vendor/noir-rs/noir/Cargo.toml")
LOCKED_BB=$(awk '/^name = "barretenberg-rs"$/{getline; gsub(/"/,"",$3); print $3}' "${MOPRO_DIR}/Cargo.lock")
if [ "$VENDORED_NOIR_TAG" != "v${NARGO_VERSION}" ] || [ "$LOCKED_BB" != "$BB_VERSION" ]; then
    echo "Error: prover and circuit toolchain disagree." >&2
    echo "  mopro/vendor/noir-rs builds against Noir '${VENDORED_NOIR_TAG:-?}', mopro/Cargo.lock links barretenberg-rs '${LOCKED_BB:-?}'." >&2
    echo "  circuits/toolchain.env pins nargo '${NARGO_VERSION}', bb '${BB_VERSION}'." >&2
    exit 1
fi
echo "Prover: noir-rs (vendored) on Noir ${VENDORED_NOIR_TAG}, barretenberg-rs ${LOCKED_BB}"
echo "Target dir: $MOPRO_TARGET_DIR"

# The NDK is the one the app pins (ndkVersion in android/build.gradle), found
# under ANDROID_HOME when ANDROID_NDK_HOME is not set. No other version is
# substituted: a different NDK links a different libc++.
if [ -z "${ANDROID_NDK_HOME:-}" ]; then
    NDK_VERSION=$(sed -n 's/.*ndkVersion *= *"\([^"]*\)".*/\1/p' "${PROJECT_HOME}/app/android/build.gradle" | head -1)
    if [ -n "${ANDROID_HOME:-}" ] && [ -n "$NDK_VERSION" ] && [ -d "${ANDROID_HOME}/ndk/${NDK_VERSION}" ]; then
        export ANDROID_NDK_HOME="${ANDROID_HOME}/ndk/${NDK_VERSION}"
    else
        echo "Error: ANDROID_NDK_HOME unset and NDK ${NDK_VERSION:-?} not under \$ANDROID_HOME/ndk." >&2
        exit 1
    fi
fi
export NDK_HOME="${NDK_HOME:-$ANDROID_NDK_HOME}"
echo "Android NDK: $ANDROID_NDK_HOME"

echo "=================================================="
echo "mopro build - KProof"
echo "=================================================="
echo ""
echo "Project: $PROJECT_HOME"
echo "mopro dir: $MOPRO_DIR"
echo ""

if [ ! -d "$MOPRO_DIR" ]; then
    echo "Error: mopro directory not found: $MOPRO_DIR"
    exit 1
fi

if [ ! -d "${MOPRO_DIR}/test-vectors/noir" ] || [ -z "$(ls -A ${MOPRO_DIR}/test-vectors/noir/*.json 2>/dev/null)" ]; then
    echo "Error: test-vectors not found."
    echo "Run ./scripts/mopro-test-vectors.sh first."
    exit 1
fi

cd "$MOPRO_DIR"

echo "Starting build..."
echo ""
echo "Target architectures:"
echo "  - aarch64-apple-ios (iPhone device)"
echo "  - aarch64-apple-ios-sim (iPhone simulator)"
echo "  - aarch64-linux-android (Android ARM64)"
ARCH_ARGS=(--architectures aarch64-apple-ios --architectures aarch64-apple-ios-sim --architectures aarch64-linux-android)
if [ "$WITH_X86_64_ANDROID" = 1 ]; then
    echo "  - x86_64-linux-android (Android x86_64)"
    ARCH_ARGS+=(--architectures x86_64-linux-android)
fi
echo ""

# Every artifact checked below must be NEWER than this marker. Existence is
# not enough: on 2026-10-22 the Android leg failed (no Zig), mopro exited 0,
# and the September artifacts still on disk passed the old existence check.
BUILD_MARKER=$(mktemp)
MOPRO_LOG=$(mktemp)
trap 'rm -f "$BUILD_MARKER" "$MOPRO_LOG"' EXIT
sleep 1

MOPRO_LOG=$(mktemp)
# mopro writes the architectures it was given into Config.toml; keep the
# committed file as it is (it lists the default set).
CONFIG_KEEP=$(mktemp)
cp "${MOPRO_DIR}/Config.toml" "$CONFIG_KEEP"
trap 'cp "$CONFIG_KEEP" "${MOPRO_DIR}/Config.toml"; rm -f "$BUILD_MARKER" "$MOPRO_LOG" "$CONFIG_KEEP"' EXIT
mopro build --mode release \
  --platforms react-native \
  "${ARCH_ARGS[@]}" \
  --no-auto-update 2>&1 | tee "$MOPRO_LOG"

# ubrn reports a failed binding step only as text, and the artifacts it did
# write before failing pass the freshness check below.
if grep -q "Failed to build project" "$MOPRO_LOG"; then
  echo "" >&2
  echo "mopro build failed: $(grep -m1 'Failed to build project' "$MOPRO_LOG")" >&2
  exit 1
fi

# `mopro build` prints its failures and still exits 0, so `set -e` never fires.
# On 2026-09-04 the Android leg died with "no such command: ndk" and this script
# went on to print "Build complete!" and exit 0 — a clean green over a failed
# build. Check the artifacts instead of trusting the exit status.
BINDINGS_DIR="${MOPRO_DIR}/MoproReactNativeBindings"
missing=0
EXPECTED=(
  "${MOPRO_TARGET_DIR}/aarch64-apple-ios/release/libproofport.a"
  "${MOPRO_TARGET_DIR}/aarch64-apple-ios-sim/release/libproofport.a"
  "${MOPRO_TARGET_DIR}/aarch64-linux-android/release/libproofport.so"
  "${BINDINGS_DIR}/src/generated/proofport.ts"
)
if [ "$WITH_X86_64_ANDROID" = 1 ]; then
  EXPECTED+=("${MOPRO_TARGET_DIR}/x86_64-linux-android/release/libproofport.so")
fi
for f in "${EXPECTED[@]}"
do
  if [ ! -s "$f" ]; then
    echo "MISSING: $f" >&2
    missing=$((missing + 1))
  elif [ ! "$f" -nt "$BUILD_MARKER" ]; then
    echo "STALE (not rebuilt by this run): $f" >&2
    missing=$((missing + 1))
  fi
done
if [ "$missing" -ne 0 ]; then
  echo "" >&2
  echo "mopro build did not produce $missing expected artifact(s)." >&2
  echo "Read the log above for the real error — mopro reports failures on" >&2
  echo "stdout while exiting 0, so the message is there even though nothing" >&2
  echo "propagated. Common cause: cargo-ndk not installed" >&2
  echo "(cargo install cargo-ndk)." >&2
  exit 1
fi

# Put every Android library back into jniLibs. uniffi-bindgen-react-native
# builds one ABI per call and each call starts with `rm -Rf jniLibs`, so with
# more than one ABI only the last survives (ZKProofport, 2026-11-17: x86_64
# only, no arm64-v8a) -- the same overwrite-per-architecture fault as the
# xcframework below.
JNI_DIR="${BINDINGS_DIR}/android/src/main/jniLibs"
ANDROID_LIBS=("arm64-v8a:aarch64-linux-android")
[ "$WITH_X86_64_ANDROID" = 1 ] && ANDROID_LIBS+=("x86_64:x86_64-linux-android")
NDK_NM=$(ls "$ANDROID_NDK_HOME"/toolchains/llvm/prebuilt/*/bin/llvm-nm 2>/dev/null | head -1)
[ -x "$NDK_NM" ] || { echo "Error: llvm-nm not found under $ANDROID_NDK_HOME" >&2; exit 1; }
rm -rf "$JNI_DIR"
for pair in "${ANDROID_LIBS[@]}"; do
  abi=${pair%%:*}; triple=${pair##*:}
  so="${MOPRO_TARGET_DIR}/${triple}/release/libproofport.so"
  # barretenberg's prebuilt uses Zig's libc++ (std::__1), linked in
  # statically by the Zig linker. A library that still IMPORTS std::__1
  # symbols was linked by the NDK and fails to load on a device.
  imported=$("$NDK_NM" -D --undefined-only "$so" | grep -c '_ZNSt3__1' || true)
  if [ "$imported" != 0 ]; then
    echo "ERROR: $so imports $imported std::__1 symbols: it was linked by the NDK, not Zig, and will not load on a phone." >&2
    exit 1
  fi
  mkdir -p "$JNI_DIR/$abi"
  cp "$so" "$JNI_DIR/$abi/libproofport.so"
  echo "  jniLibs/$abi: $(du -h "$JNI_DIR/$abi/libproofport.so" | awk '{print $1}')"
done

# Rebuild the xcframework with BOTH iOS slices.
#
# mopro CLI 0.3.2 runs `xcodebuild -create-xcframework` once per architecture,
# each time with a single -library and the SAME output path, so the simulator
# pass overwrites the device pass and the framework ends up holding whichever
# architecture ran last. The committed
# app/mopro_bindings/MoproFfiFramework.xcframework carries both
# ios-arm64 and ios-arm64-simulator, so that shape was previously produced by
# some step outside this script; this puts it back in the script.
XCFRAMEWORK="${BINDINGS_DIR}/MoproFfiFramework.xcframework"
echo "Rebuilding xcframework with both iOS slices..."
rm -rf "$XCFRAMEWORK"
xcodebuild -create-xcframework \
  -library "${MOPRO_TARGET_DIR}/aarch64-apple-ios/release/libproofport.a" \
  -library "${MOPRO_TARGET_DIR}/aarch64-apple-ios-sim/release/libproofport.a" \
  -output "$XCFRAMEWORK" >/dev/null

for slice in ios-arm64 ios-arm64-simulator; do
  if [ ! -s "${XCFRAMEWORK}/${slice}/libproofport.a" ]; then
    echo "ERROR: xcframework is missing the ${slice} slice" >&2
    exit 1
  fi
  echo "  ${slice}: $(du -h "${XCFRAMEWORK}/${slice}/libproofport.a" | awk '{print $1}')"
done

echo ""
echo "=================================================="
echo "mopro build complete!"
echo "=================================================="
echo ""
echo "Generated bindings: ${BINDINGS_DIR}/"
echo ""

if [ "${MOPRO_SKIP_SYNC:-0}" = "1" ]; then
    echo "MOPRO_SKIP_SYNC=1: bindings left in ${BINDINGS_DIR}; app/mopro_bindings not touched."
    exit 0
fi

# Since mopro 0.3.7 the Android library is the shared libproofport.so
# (ubrn's useSharedLibrary), so the old step here that swapped a 2.5 GB static
# archive for the .so and patched CMakeLists.txt is gone; the sync below
# refuses a static archive if one ever comes back.
"${PROJECT_HOME}/scripts/sync-mopro-bindings.sh"

echo ""
echo "=================================================="
echo "Build complete!"
echo "=================================================="
echo "Bindings: ${PROJECT_HOME}/app/mopro_bindings/ (mopro-ffi)"
echo "Next: npm install && (cd ios && pod install) in app/."
