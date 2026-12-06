#!/usr/bin/env bash
# Builds the signed Android release APK for direct download and checks it.
#
# Needs COUPLE_KEYSTORE_FILE, COUPLE_KEYSTORE_PASSWORD, COUPLE_KEY_ALIAS and
# COUPLE_KEY_PASSWORD, plus ANDROID_HOME and a JDK 17. The keystore lives
# outside the repository (see README).
#
# Usage: tools/package-android-release.sh [output.apk]
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
output=${1:-$root/artifacts/couple-room-android.apk}
limit=$((25 * 1024 * 1024))
hosted_api='couple-watch-room.sourav-das120699.workers.dev'

# Size check, 2026-12-06: with arm64-v8a and armeabi-v7a the APK was 53 MB
# (about 30 MB even with deflated native libraries), over the 25 MiB limit.
# The download ships arm64-v8a only, with deflated libraries (app/build.gradle).
architectures='arm64-v8a'

for name in COUPLE_KEYSTORE_FILE COUPLE_KEYSTORE_PASSWORD COUPLE_KEY_ALIAS COUPLE_KEY_PASSWORD; do
  if [[ -z ${!name:-} ]]; then
    echo "$name is not set." >&2
    exit 1
  fi
done
if [[ ! -f $COUPLE_KEYSTORE_FILE ]]; then
  echo "The keystore $COUPLE_KEYSTORE_FILE does not exist." >&2
  exit 1
fi

sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}
apksigner=$(find "$sdk/build-tools" -maxdepth 2 -name apksigner -type f 2>/dev/null | sort -V | tail -n 1)
if [[ -z $apksigner ]]; then
  echo 'apksigner was not found. Set ANDROID_HOME to an SDK with build-tools.' >&2
  exit 1
fi

(cd "$root/mobile/android" && ./gradlew assembleRelease --no-daemon "-PreactNativeArchitectures=$architectures")
apk="$root/mobile/android/app/build/outputs/apk/release/app-release.apk"

certificates=$("$apksigner" verify --print-certs "$apk")
expected=$(keytool -exportcert -keystore "$COUPLE_KEYSTORE_FILE" -storepass:env COUPLE_KEYSTORE_PASSWORD \
  -alias "$COUPLE_KEY_ALIAS" | shasum -a 256 | cut -d ' ' -f 1)
if [[ $certificates != *"certificate SHA-256 digest: $expected"* ]]; then
  echo 'The APK is not signed with the release key.' >&2
  exit 1
fi

# grep -c reads all of its input: grep -q would exit early, and under
# pipefail unzip's SIGPIPE would read as a failed match.
if [[ $(unzip -p "$apk" assets/index.android.bundle | grep -ac "$hosted_api" || true) == 0 ]]; then
  echo 'The release bundle does not point at the hosted API.' >&2
  exit 1
fi

contents=$(unzip -l "$apk")
for abi in ${architectures//,/ }; do
  if [[ $contents != *"lib/$abi/libjingle_peerconnection_so.so"* ]]; then
    echo "The APK is missing WebRTC for $abi." >&2
    exit 1
  fi
done

size=$(wc -c < "$apk" | tr -d ' ')
if (( size > limit )); then
  echo "The APK is $size bytes, over the 25 MiB download limit." >&2
  exit 1
fi

mkdir -p "$(dirname "$output")"
cp "$apk" "$output"
echo "Wrote $output ($size bytes, $architectures)."
