#!/bin/bash
# Build a release KProof APK signed with the upload key and install it on one
# Android device.
#
#   scripts/build-android-device.sh <adb-serial> <staging>
#
# Prerequisites:
#   - app/mopro_bindings built (../scripts/mopro_build.sh), `npm install` in
#     app/ and in the repository root (the SDK workspace)
#   - the Android SDK (build-tools with apksigner) under ANDROID_HOME, and the
#     NDK app/android/build.gradle names
#   - the upload key in $HOME/.kproof/android-signing: kproof-release.p12
#     (PKCS12, alias "kproof") and password.txt (store and key password).
#     A copy is kept in the team's secret store; see the app README.
#   - the device connected over adb and unlocked
#
# The passwords reach Gradle through the environment of that one command and
# are never printed. The APK's signature is checked with apksigner and the
# install is refused unless it is the upload key's certificate. A device that
# holds a KProof signed with another key refuses the update; removing that
# app deletes its data, so this script does not do it.
set -euo pipefail

SERIAL="${1:-}"
APP_ENV_NAME="${2:-}"
if [ -z "$SERIAL" ] || [ -z "$APP_ENV_NAME" ]; then
  echo "Usage: $0 <adb-serial> <staging>" >&2
  exit 2
fi
case "$APP_ENV_NAME" in
  staging) ;;
  *) echo "Unknown environment '$APP_ENV_NAME'. Known: staging." >&2; exit 2 ;;
esac

# SHA-256 of the upload key's certificate (public).
UPLOAD_CERT_SHA256=46490237dab89fa9e7247afc2bd2c29d3ed2637d2b9aeb5c7550d10f326f3613
SIGNING_DIR="$HOME/.kproof/android-signing"
STORE_FILE="$SIGNING_DIR/kproof-release.p12"
PASSWORD_FILE="$SIGNING_DIR/password.txt"
[ -f "$STORE_FILE" ] || { echo "No upload key at $STORE_FILE" >&2; exit 1; }
[ -s "$PASSWORD_FILE" ] || { echo "No password file at $PASSWORD_FILE" >&2; exit 1; }

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
if ! grep -q "BUILD_ENV: EnvName = '$APP_ENV_NAME';" "$APP_DIR/src/config/buildEnv.ts"; then
  echo "src/config/buildEnv.ts does not name '$APP_ENV_NAME':" >&2
  grep -n "BUILD_ENV" "$APP_DIR/src/config/buildEnv.ts" >&2
  exit 1
fi

[ -n "${ANDROID_HOME:-}" ] || { echo "ANDROID_HOME is not set" >&2; exit 1; }
APKSIGNER="$(ls -d "$ANDROID_HOME"/build-tools/*/apksigner 2>/dev/null | sort -V | tail -1)"
[ -x "$APKSIGNER" ] || { echo "No apksigner under $ANDROID_HOME/build-tools" >&2; exit 1; }

adb -s "$SERIAL" get-state > /dev/null 2>&1 || { echo "Device $SERIAL is not connected over adb" >&2; exit 1; }

LOG_DIR="${TMPDIR:-/tmp}/kproof-android-device-build"
mkdir -p "$LOG_DIR"

REPO="$(git -C "$APP_DIR" rev-parse --show-toplevel)"
(cd "$REPO" && env -u NODE_OPTIONS npm run build -w sdk > "$LOG_DIR/sdk-build.log" 2>&1) || { echo "SDK build failed:" >&2; cat "$LOG_DIR/sdk-build.log" >&2; exit 1; }
# Library patches (patches/). .npmrc sets ignore-scripts, so no install hook
# applies them; every build does, and stops if one no longer fits.
(cd "$APP_DIR" && env -u NODE_OPTIONS npm run patches > "$LOG_DIR/patches.log" 2>&1) || { echo "Applying patches/ failed:" >&2; cat "$LOG_DIR/patches.log" >&2; exit 1; }
[ -f "$REPO/sdk/dist/index.js" ] || { echo "SDK build left no sdk/dist/index.js" >&2; exit 1; }

APK="$APP_DIR/android/app/build/outputs/apk/release/app-release.apk"
rm -f "$APK"
echo "Building release APK; log: $LOG_DIR/gradle.log"
PASSWORD="$(cat "$PASSWORD_FILE")"
(cd "$APP_DIR/android" && env -u NODE_OPTIONS \
  KPROOF_UPLOAD_STORE_FILE="$STORE_FILE" \
  KPROOF_UPLOAD_STORE_PASSWORD="$PASSWORD" \
  KPROOF_UPLOAD_KEY_ALIAS=kproof \
  KPROOF_UPLOAD_KEY_PASSWORD="$PASSWORD" \
  ./gradlew assembleRelease > "$LOG_DIR/gradle.log" 2>&1) || { unset PASSWORD; echo "Gradle failed; tail of $LOG_DIR/gradle.log:" >&2; tail -40 "$LOG_DIR/gradle.log" >&2; exit 1; }
unset PASSWORD

# Never trust "BUILD SUCCESSFUL" alone: check the artifact, its bundle and its signature.
[ -f "$APK" ] || { echo "No APK at $APK" >&2; exit 1; }
unzip -l "$APK" assets/index.android.bundle > /dev/null 2>&1 || { echo "$APK has no embedded JS bundle" >&2; exit 1; }
"$APKSIGNER" verify --print-certs "$APK" > "$LOG_DIR/apksigner.log" 2>&1 || { echo "apksigner rejected $APK:" >&2; cat "$LOG_DIR/apksigner.log" >&2; exit 1; }
DIGESTS="$(sed -n 's/^Signer #[0-9]* certificate SHA-256 digest: //p' "$LOG_DIR/apksigner.log")"
if [ "$DIGESTS" != "$UPLOAD_CERT_SHA256" ]; then
  echo "$APK is not signed by the upload key alone. Signer digests:" >&2
  echo "$DIGESTS" >&2
  exit 1
fi
echo "Built $APK ($(du -h "$APK" | cut -f1)), signed by the upload key ($UPLOAD_CERT_SHA256)"

adb -s "$SERIAL" install -r "$APK" > "$LOG_DIR/install.log" 2>&1 || true
if ! grep -q "^Success" "$LOG_DIR/install.log"; then
  cat "$LOG_DIR/install.log" >&2
  if grep -q "INSTALL_FAILED_UPDATE_INCOMPATIBLE" "$LOG_DIR/install.log"; then
    echo "The device holds a KProof signed with another key. Removing it deletes its data: run 'adb -s $SERIAL uninstall com.masselabs.kproof' yourself if that is intended." >&2
  fi
  exit 1
fi
echo "Installed on $SERIAL"
