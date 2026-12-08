#!/usr/bin/env bash
# Package the universal Mac Release app as an installer disk image for direct
# download without an Apple Developer account. The window shows Couple Room
# next to Applications over a background that says what to do; the app is
# signed ad hoc and is not notarized, so the first launch needs System
# Settings → Privacy & Security → Open Anyway (the background says so too).
#
# Needs python3 to fetch dmgbuild, which writes the window layout without
# driving Finder. Set COUPLE_DMGBUILD to an installed dmgbuild to skip that.
set -euo pipefail

if [[ $# -ne 3 ]]; then
  echo 'Usage: bash tools/package-mac-release.sh path/to/CoupleRoom.app path/to/WebRTC-LICENSE path/to/couple-room-mac.dmg' >&2
  exit 2
fi

app=$1
license=$2
archive=$3
root="$(cd "$(dirname "$0")/.." && pwd)"
framework="$app/Contents/Frameworks/LiveKitWebRTC.framework"
info="$app/Contents/Info.plist"
entitlements="$root/apple/Config/Mac.entitlements"
packaging="$root/apple/Packaging"
dmgbuild_version=2.0.0

: "${COUPLE_API_URL:?Set the deployed Worker HTTPS URL}"

if [[ ! -f "$license" || ! -d "$framework" || ! -f "$info" || "$COUPLE_API_URL" != https://* ]]; then
  echo 'Supply a Mac Release app, the bundled WebRTC license, and its hosted HTTPS API URL.' >&2
  exit 1
fi
[[ $(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$info") == dev.coupleroom.app ]]
[[ $(/usr/libexec/PlistBuddy -c 'Print :CoupleAPIURL' "$info") == "$COUPLE_API_URL" ]]
if [[ $(/usr/libexec/PlistBuddy -c 'Print :CFBundleIconName' "$info" 2>/dev/null) != AppIcon ||
      ! -f "$app/Contents/Resources/AppIcon.icns" ]]; then
  echo 'The app has no icon. Build it from apple/project.yml, which compiles the AppIcon asset.' >&2
  exit 1
fi
/usr/bin/lipo "$app/Contents/MacOS/CoupleRoom" -verify_arch arm64 x86_64
/usr/bin/lipo "$framework/LiveKitWebRTC" -verify_arch arm64 x86_64

umask 077
scratch=$(mktemp -d "${TMPDIR:-/tmp}/coupleroom-package.XXXXXX")
mount="$scratch/mount"
cleanup() {
  if [[ -e "$mount/Applications" ]]; then hdiutil detach "$mount" -quiet || hdiutil detach "$mount" -force -quiet || true; fi
  rm -rf "$scratch"
}
trap cleanup EXIT

# The name people see in Finder and Applications. The executable inside keeps
# its build name, and a bundle's folder name is not part of its signature.
bundle="$scratch/Couple Room.app"
ditto "$app" "$bundle"

# The WebRTC license ships inside the app, so the window only shows the app.
cp "$license" "$bundle/Contents/Resources/WebRTC-LICENSE.txt"

# Ad hoc signatures need no certificate. Hardened runtime is left off because
# it only matters for notarization and would enforce library validation.
codesign --force --sign - --timestamp=none "$bundle/Contents/Frameworks/LiveKitWebRTC.framework"
codesign --force --sign - --timestamp=none --entitlements "$entitlements" "$bundle"
codesign --verify --deep --strict "$bundle"
details=$(codesign -dv "$bundle" 2>&1)
[[ $details == *$'\nSignature=adhoc\n'* ]]

dmgbuild=${COUPLE_DMGBUILD:-}
if [[ -z $dmgbuild ]]; then
  python3 -m venv "$scratch/venv"
  "$scratch/venv/bin/pip" install --quiet --disable-pip-version-check "dmgbuild==$dmgbuild_version"
  dmgbuild="$scratch/venv/bin/dmgbuild"
fi
mkdir -p "$(dirname "$archive")"
"$dmgbuild" -s "$packaging/dmg-settings.py" \
  -D app="$bundle" \
  -D background="$packaging/dmg-background.png" \
  -D volume_icon="$bundle/Contents/Resources/AppIcon.icns" \
  'Couple Room' "$scratch/release.dmg" >/dev/null
hdiutil verify -quiet "$scratch/release.dmg"

# Check what a person gets: mount read-only and out of Finder's sight.
mkdir "$mount"
hdiutil attach -quiet -nobrowse -readonly -mountpoint "$mount" "$scratch/release.dmg"
[[ $(cd "$mount" && ls -1 | tr '\n' '|') == 'Applications|Couple Room.app|' ]]
[[ $(readlink "$mount/Applications") == /Applications ]]
[[ -f "$mount/.background.tiff" && -f "$mount/.DS_Store" && -f "$mount/.VolumeIcon.icns" ]]
codesign --verify --deep --strict "$mount/Couple Room.app"
[[ $(codesign -dv "$mount/Couple Room.app" 2>&1) == *$'\nSignature=adhoc\n'* ]]
hdiutil detach "$mount" -quiet

size=$(stat -f %z "$scratch/release.dmg")
if (( size > 25 * 1024 * 1024 )); then
  echo "The Mac disk image is $size bytes, over the 25 MiB download limit." >&2
  exit 1
fi
mv "$scratch/release.dmg" "$archive"
echo "$archive ($size bytes)"
