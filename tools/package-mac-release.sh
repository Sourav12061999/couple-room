#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 3 ]]; then
  echo 'Usage: bash tools/package-mac-release.sh path/to/CoupleRoom.app path/to/WebRTC-LICENSE path/to/couple-room-mac.zip' >&2
  exit 2
fi

app=$1
license=$2
archive=$3
framework="$app/Contents/Frameworks/LiveKitWebRTC.framework"
info="$app/Contents/Info.plist"

: "${COUPLE_API_URL:?Set the deployed Worker HTTPS URL}"
: "${MAC_CERTIFICATE_BASE64:?Set the Developer ID Application PKCS#12 secret}"
: "${MAC_CERTIFICATE_PASSWORD:?Set the PKCS#12 password}"
: "${APPLE_NOTARY_KEY_BASE64:?Set the App Store Connect team API key secret}"
: "${APPLE_NOTARY_KEY_ID:?Set the App Store Connect key ID}"
: "${APPLE_NOTARY_ISSUER_ID:?Set the App Store Connect issuer ID}"

if [[ ! -f "$license" || ! -d "$framework" || ! -f "$info" || "$COUPLE_API_URL" != https://* ]]; then
  echo 'Supply a Mac Release app, the bundled WebRTC license, and its hosted HTTPS API URL.' >&2
  exit 1
fi
[[ $(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$info") == dev.coupleroom.app ]]
[[ $(/usr/libexec/PlistBuddy -c 'Print :CoupleAPIURL' "$info") == "$COUPLE_API_URL" ]]
/usr/bin/lipo -verify_arch arm64 x86_64 "$app/Contents/MacOS/CoupleRoom"
/usr/bin/lipo -verify_arch arm64 x86_64 "$framework/LiveKitWebRTC"

umask 077
scratch=$(mktemp -d "${TMPDIR:-/tmp}/coupleroom-notary.XXXXXX")
keychain="$scratch/release.keychain-db"
cleanup() {
  if [[ -f "$keychain" ]]; then security delete-keychain "$keychain" || true; fi
  rm -rf "$scratch"
}
trap cleanup EXIT

keychain_password=$(openssl rand -hex 24)
printf '%s' "$MAC_CERTIFICATE_BASE64" | /usr/bin/base64 -D > "$scratch/cert.p12"
printf '%s' "$APPLE_NOTARY_KEY_BASE64" | /usr/bin/base64 -D > "$scratch/notary.p8"
security create-keychain -p "$keychain_password" "$keychain"
security set-keychain-settings -lut 3600 "$keychain"
security unlock-keychain -p "$keychain_password" "$keychain"
security import "$scratch/cert.p12" -k "$keychain" -P "$MAC_CERTIFICATE_PASSWORD" -T /usr/bin/codesign
security set-key-partition-list -S apple-tool:,apple: -s -k "$keychain_password" "$keychain" >/dev/null

identities=$(security find-identity -v -p codesigning "$keychain" | awk '/"Developer ID Application:/ {print $2}')
if [[ ! "$identities" =~ ^[A-Fa-f0-9]{40}$ ]]; then
  echo 'The PKCS#12 must contain exactly one valid Developer ID Application identity.' >&2
  exit 1
fi
codesign --force --sign "$identities" --keychain "$keychain" --options runtime --timestamp "$framework"
codesign --force --sign "$identities" --keychain "$keychain" --options runtime --timestamp \
  --entitlements apple/Config/Mac.entitlements "$app"
codesign --verify --deep --strict "$app"

mkdir "$scratch/distribution"
ditto "$app" "$scratch/distribution/CoupleRoom.app"
cp "$license" "$scratch/distribution/WebRTC-LICENSE.txt"
ditto -c -k --sequesterRsrc "$scratch/distribution" "$scratch/notarization.zip"
xcrun notarytool submit "$scratch/notarization.zip" --key "$scratch/notary.p8" \
  --key-id "$APPLE_NOTARY_KEY_ID" --issuer "$APPLE_NOTARY_ISSUER_ID" \
  --wait --timeout 30m --output-format json > "$scratch/notary.json"
if [[ $(/usr/bin/plutil -extract status raw -o - "$scratch/notary.json") != Accepted ]]; then
  echo 'Apple did not accept the Mac app for notarization.' >&2
  exit 1
fi
xcrun stapler staple "$scratch/distribution/CoupleRoom.app"
xcrun stapler validate "$scratch/distribution/CoupleRoom.app"
codesign --verify --deep --strict "$scratch/distribution/CoupleRoom.app"

mkdir -p "$(dirname "$archive")"
ditto -c -k --sequesterRsrc "$scratch/distribution" "$scratch/release.zip"
unzip -tq "$scratch/release.zip"
mv "$scratch/release.zip" "$archive"
