# Couple Room

Couple Room gives two partners a private watch room on macOS 14 and later and Android 7 and later. Both apps download directly from the project site, with no app store account. Each person signs in with an email code. One partner chooses the video and can share their browsing view. The room waits for capture and the receiving view to stop before it opens two local players. A Cloudflare Durable Object coordinates the shared time, play, pause, seek, and recovery when a partner buffers or loses their connection.

The internal build uses an original 90-second timecoded video. The Worker exposes the fixture in local development and explicitly enabled staging builds. Netflix, Disney+, Prime Video, and Crunchyroll are required for release. Each needs approved catalog, entitlement, and player access, along with a mixed Mac–Android verification run. The app has no launch-country setting. Each provider determines title availability for each viewer. [Design and provider status](docs/superpowers/specs/2026-12-06-couple-watch-room-design.md) · [Fixture license](public/media/LICENSE.txt) · [Mac and Android clients](docs/superpowers/specs/2026-12-06-mac-android-clients-design.md)

## Run the local Worker

Use Node.js 24.22 or a later supported release, npm, and Bun for unit tests. For the Mac app, install Xcode and XcodeGen. For the Android app, install JDK 17 and the Android SDK command-line tools.

```sh
npm ci
cp -n .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
```

Mac Debug, Android debug builds and the iPad simulator use `http://localhost:8787`. An Android phone reaches it through `adb reverse` (see below). Release builds use the hosted API. The local Worker returns a debug sign-in code for loopback requests. Add the partner’s email from one account, then sign in as the other account and accept the in-app invitation.

## Downloads

The Astro download page and application API use separate Cloudflare Workers. The page offers two files, each 25 MiB or smaller for Workers Static Assets. [Download page](https://couple-room-downloads.sourav-das120699.workers.dev/) · [Hosted API health](https://couple-watch-room.sourav-das120699.workers.dev/health) · [Cloudflare Static Assets limits](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)

- **Mac:** a universal disk image (DMG) for Apple silicon and Intel, signed ad hoc and not notarized. Double-click it and drag Couple Room to Applications. The first launch is blocked: open **System Settings › Privacy & Security** and choose **Open Anyway**.
- **Android:** an APK for 64-bit ARM phones (`arm64-v8a`), signed with the project's release key. Both ABIs together pass the 25 MiB limit, so 32-bit-only phones aren't supported. Opening it asks the person to allow their browser to install unknown apps. Google's developer verification for sideloaded apps reaches every country in 2027. Until then, direct installs work on certified devices. After that, register the signing key under a free limited-distribution account, which covers up to 50 devices. Installs through `adb` stay exempt. [Android developer verification](https://developer.android.com/developer-verification)

### Release from your Mac

GitHub Actions runs the Cloudflare and mobile checks first. A hosted macOS runner builds the universal Mac app and signs it ad hoc. An Ubuntu runner builds and signs the Android APK. The remaining jobs migrate D1, deploy the app API, publish Astro with both files, and compare each public download with the packaged app. Trigger the workflow from the repository or your Mac terminal. [GitHub Actions](https://github.com/Sourav12061999/couple-room/actions)

```sh
gh workflow run release.yml --repo Sourav12061999/couple-room --ref main
gh run list --repo Sourav12061999/couple-room --workflow release.yml --limit 1
```

Pass `-f publish=false` to run the checks and verify the universal Mac build without packaging or deploying.

Set these repository variables under **Settings → Secrets and variables → Actions**.

| Variable | Value |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account that owns both Workers |
| `COUPLE_D1_DATABASE_ID` | UUID of `couple-accounts` |
| `COUPLE_API_URL` | `https://couple-watch-room.sourav-das120699.workers.dev` |
| `EMAIL_FROM` | Email address on an onboarded Cloudflare Email Sending domain |

Add the release credentials under **Repository secrets**.

| Secret | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Account-scoped token with Workers Scripts Edit and D1 Edit |
| `OTP_SECRET` | Stable random secret of at least 32 characters |
| `TURN_KEY_ID`, `TURN_API_TOKEN` | Cloudflare Realtime TURN key ID and key secret |
| `ANDROID_KEYSTORE_BASE64` | Base64 of the release keystore, `~/.couple-room/android-release.jks` |
| `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` | Keystore password, key alias (`couple-room`), and key password |

Set secrets through GitHub or stream them directly from your Mac. This repository already has the hosted Worker's `OTP_SECRET`. Generate a fresh one only when setting up a separate deployment.

```sh
openssl rand -hex 32 | gh secret set OTP_SECRET --repo Sourav12061999/couple-room
```

The Android release key lives outside the repository, in `~/.couple-room/android-release.jks`, with its passwords in `~/.couple-room/android-release.env`. Back up both files somewhere safe. An APK signed with a different key can't update an installed app. Stream them to GitHub without printing them:

```sh
set -a; source ~/.couple-room/android-release.env; set +a
base64 < "$COUPLE_KEYSTORE_FILE" | gh secret set ANDROID_KEYSTORE_BASE64 --repo Sourav12061999/couple-room
printf '%s' "$COUPLE_KEYSTORE_PASSWORD" | gh secret set ANDROID_KEYSTORE_PASSWORD --repo Sourav12061999/couple-room
printf '%s' "$COUPLE_KEY_ALIAS" | gh secret set ANDROID_KEY_ALIAS --repo Sourav12061999/couple-room
printf '%s' "$COUPLE_KEY_PASSWORD" | gh secret set ANDROID_KEY_PASSWORD --repo Sourav12061999/couple-room
```

Cloudflare Email Sending requires an onboarded sender domain. The free plan can deliver codes to verified recipients. Enable Workers Paid for public email sign-in. Verify a code arrives in a test inbox you control before sharing the beta, and verify browsing share between two networks with the TURN key configured. [Cloudflare Email Sending](https://developers.cloudflare.com/email-service/get-started/send-emails/) · [TURN credentials](https://developers.cloudflare.com/realtime/turn/generate-credentials/)

Deploy the shared backend independently of app packaging and downloads. This applies the account migrations and configures sign-in and the media relay for both apps.

```sh
gh workflow run backend.yml --repo Sourav12061999/couple-room --ref main
```

## Cloudflare staging for two devices

Create a D1 database for the staging Worker. Use a distinct `COUPLE_WORKER_NAME` and `COUPLE_D1_DATABASE_ID` per environment. Apply the D1 migrations to that database before testing sign-in. Set `COUPLE_TEST_MEDIA_ENABLED=true` when building and deploying an internal staging Worker. The default build disables the fixture. [Cloudflare D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/) · [Cloudflare deployment](https://developers.cloudflare.com/cf/projects/)

```sh
npx cf d1 migrations apply "$COUPLE_D1_DATABASE_ID" --dir migrations
npx cf deploy
```

In the staging Worker, set `OTP_SECRET` to a random secret of at least 32 characters. Set `EMAIL_FROM` to a sender on a Cloudflare Email Sending domain and configure `TURN_KEY_ID` and `TURN_API_TOKEN` from a Cloudflare Realtime TURN key. Use Workers Paid to send OTPs to arbitrary recipients. The local fixture uses Cloudflare STUN when TURN credentials are absent and can be tested on a suitable network. [Email Sending setup](https://developers.cloudflare.com/email-service/get-started/send-emails/) · [TURN setup](https://developers.cloudflare.com/realtime/turn/generate-credentials/)

## Build and run the Android app

The Android app lives in `mobile/`. It is a React Native app that ports the Mac client's room logic to TypeScript in `mobile/src/core`, with the same timings and protocol. A debug build loads its JavaScript from Metro and talks to the local Worker. Connect a phone with USB debugging, then forward the Worker's port so the phone can reach your Mac:

```sh
export JAVA_HOME=/opt/homebrew/opt/openjdk@17 ANDROID_HOME="$HOME/Library/Android/sdk"
cd mobile
npm ci
adb reverse tcp:8787 tcp:8787
npx react-native run-android
```

`run-android` installs the debug APK, forwards Metro's port 8081 and starts Metro. Sign in with the local test code the app shows. To build the signed release APK locally, load the key and run the package script. It checks the signature, the hosted API in the bundle and the 25 MiB limit, then writes `artifacts/couple-room-android.apk`.

```sh
set -a; source ~/.couple-room/android-release.env; set +a
bash tools/package-android-release.sh
```

## Build and run the Mac app

Generate the project, then open it to run the Mac app on your own machine.

```sh
xcodegen generate --spec apple/project.yml
open apple/CoupleRoom.xcodeproj
```

Use the `CoupleRoom-Mac` scheme. Override `COUPLE_API_URL` in the build settings when testing a separate staging Worker. In the room, allow screen sharing and microphone access only when using those controls. To package a Release build the way the workflow does, run `tools/package-mac-release.sh` with the built app, the LiveKit WebRTC license file and an output path.

The `CoupleRoom-iPad` target and the iPad workflow still build. The iPad app isn't distributed until an Apple Developer account is available for TestFlight.

```sh
gh workflow run ipad.yml --repo Sourav12061999/couple-room --ref main
```

To check the handoff, sign in on a Mac and an Android phone with different emails and pair them. Share the browsing screen from the lead device and choose **Sync test**. Confirm the remote view ends before either player starts. Compare the timecodes, seek, pause, disconnect one device's network, then reconnect. Confirm both wait for each other and restart at the same position. Repeat with the Mac and the phone taking turns as the browsing partner, and send the Android app to the background while it shares to confirm the share stops.

## Headless checks

```sh
bun test
npm run check
npm run test:cloudflare
swift test --package-path apple
xcodegen generate --spec apple/project.yml
xcodebuild build -project apple/CoupleRoom.xcodeproj -scheme CoupleRoom-Mac -destination 'generic/platform=macOS' CODE_SIGNING_ALLOWED=NO
xcodebuild build -project apple/CoupleRoom.xcodeproj -scheme CoupleRoom-iPad -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO
(cd mobile && npx tsc --noEmit && npx jest)
(cd mobile/android && ./gradlew assembleDebug)
(cd website && npm run test:cloudflare)
```

The Worker integration suite uses a local Cloudflare runtime, D1, and two room WebSockets. It also verifies that the fixture supports byte ranges and that the production build disables the fixture and debug codes by default. The Apple tests cover clock estimation and capture stop ordering with synthetic inputs. The mobile Jest suite covers the TypeScript room core with fake sockets, media and players, and renders the Android screens. `npm run test:cloudflare` also runs two mobile cores against the real Worker through sign-in, pairing, the share handoff and synchronized playback.
