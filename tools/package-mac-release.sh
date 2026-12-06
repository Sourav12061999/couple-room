#!/usr/bin/env bash
# Package the universal Mac Release app for direct download without an Apple
# Developer account. The app is signed ad hoc and is not notarized, so the
# first launch needs System Settings → Privacy & Security → Open Anyway.
set -euo pipefail

if [[ $# -ne 3 ]]; then
  echo 'Usage: bash tools/package-mac-release.sh path/to/CoupleRoom.app path/to/WebRTC-LICENSE path/to/couple-room-mac.dmg' >&2
  exit 2
fi

app=$1
license=$2
archive=$3
framework="$app/Contents/Frameworks/LiveKitWebRTC.framework"
info="$app/Contents/Info.plist"
entitlements="$(cd "$(dirname "$0")/.." && pwd)/apple/Config/Mac.entitlements"

: "${COUPLE_API_URL:?Set the deployed Worker HTTPS URL}"

if [[ ! -f "$license" || ! -d "$framework" || ! -f "$info" || "$COUPLE_API_URL" != https://* ]]; then
  echo 'Supply a Mac Release app, the bundled WebRTC license, and its hosted HTTPS API URL.' >&2
  exit 1
fi
[[ $(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$info") == dev.coupleroom.app ]]
[[ $(/usr/libexec/PlistBuddy -c 'Print :CoupleAPIURL' "$info") == "$COUPLE_API_URL" ]]
/usr/bin/lipo "$app/Contents/MacOS/CoupleRoom" -verify_arch arm64 x86_64
/usr/bin/lipo "$framework/LiveKitWebRTC" -verify_arch arm64 x86_64

umask 077
scratch=$(mktemp -d "${TMPDIR:-/tmp}/coupleroom-package.XXXXXX")
mount="$scratch/mount"
cleanup() {
  if [[ -d "$mount/CoupleRoom.app" ]]; then hdiutil detach "$mount" -quiet || hdiutil detach "$mount" -force -quiet || true; fi
  rm -rf "$scratch"
}
trap cleanup EXIT

mkdir "$scratch/distribution"
ditto "$app" "$scratch/distribution/CoupleRoom.app"
bundle="$scratch/distribution/CoupleRoom.app"

# Ad hoc signatures need no certificate. Hardened runtime is left off because
# it only matters for notarization and would enforce library validation.
codesign --force --sign - --timestamp=none "$bundle/Contents/Frameworks/LiveKitWebRTC.framework"
codesign --force --sign - --timestamp=none --entitlements "$entitlements" "$bundle"
codesign --verify --deep --strict "$bundle"
details=$(codesign -dv "$bundle" 2>&1)
[[ $details == *$'\nSignature=adhoc\n'* ]]

cp "$license" "$scratch/distribution/WebRTC-LICENSE.txt"
cat > "$scratch/distribution/INSTALL.txt" <<'TEXT'
Couple Room for Mac

1. Drag Couple Room onto the Applications folder in this window.
2. Open it from Applications. macOS says it can't check the app for malicious software,
   because this build is not notarized by Apple.
3. Open System Settings → Privacy & Security, scroll to Security, and
   choose Open Anyway next to the Couple Room message. Confirm with your
   password or Touch ID.

You only need to do this once for each new version.
TEXT

# A compressed disk image whose window shows the app next to a link to
# Applications, the usual drag-to-install layout.
ln -s /Applications "$scratch/distribution/Applications"
mkdir -p "$(dirname "$archive")"
hdiutil create -quiet -volname 'Couple Room' -srcfolder "$scratch/distribution" \
  -fs HFS+ -format UDZO -imagekey zlib-level=9 -ov "$scratch/release.dmg"
hdiutil verify -quiet "$scratch/release.dmg"

# Check what a person gets: mount read-only and out of Finder's sight.
mkdir "$mount"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$mount" "$scratch/release.dmg"
codesign --verify --deep --strict "$mount/CoupleRoom.app"
[[ $(codesign -dv "$mount/CoupleRoom.app" 2>&1) == *$'\nSignature=adhoc\n'* ]]
[[ $(readlink "$mount/Applications") == /Applications ]]
[[ -f "$mount/INSTALL.txt" && -f "$mount/WebRTC-LICENSE.txt" ]]
hdiutil detach "$mount" -quiet

size=$(stat -f %z "$scratch/release.dmg")
if (( size > 25 * 1024 * 1024 )); then
  echo "The Mac disk image is $size bytes, over the 25 MiB download limit." >&2
  exit 1
fi
mv "$scratch/release.dmg" "$archive"
echo "$archive ($size bytes)"
