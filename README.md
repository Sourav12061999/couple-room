# Couple Room

Couple Room gives two partners a private watch room on macOS 14 and later and iPadOS 17 and later. Each person signs in with an email code. One partner chooses the video and can share their browsing view. The room waits for capture and the receiving view to stop before it opens two local players. A Cloudflare Durable Object coordinates the shared time, play, pause, seek, and recovery when a partner buffers or loses their connection.

The internal build uses an original 90-second timecoded video. The Worker exposes the fixture in local development and explicitly enabled staging builds. Netflix, Disney+, Prime Video, and Crunchyroll are required for release. Each needs approved catalog, entitlement, and player access, along with a mixed Mac–iPad verification run. The app has no launch-country setting. Each provider determines title availability for each viewer. [Design and provider status](docs/superpowers/specs/2026-12-06-couple-watch-room-design.md) · [Fixture license](public/media/LICENSE.txt)

## Run the local Worker

Use Node.js 24.22 or a later supported release, npm, and Bun for unit tests. For the Apple project, install Xcode and XcodeGen.

```sh
npm ci
cp -n .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
```

The debug Apple targets use `http://localhost:8787`. The local Worker returns a debug sign-in code for loopback requests. Add the partner’s email from one account, then sign in as the other account and accept the in-app invitation.

## Hosted Mac beta

The Astro download page and application API use separate Cloudflare Workers. Release builds use the hosted HTTPS API. The download page offers the local test ZIP until the signed archive and backend checks pass for the first notarized Mac beta. [Download page](https://couple-room-downloads.sourav-das120699.workers.dev/) · [Hosted API health](https://couple-watch-room.sourav-das120699.workers.dev/health)

The workflow publishes through Workers Static Assets with a 25 MiB limit per download. The local test site can also use R2 when enabled. `PUBLIC_IPAD_TESTFLIGHT_URL` can point the iPad button to an existing TestFlight invite. [Cloudflare Static Assets limits](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) · [TestFlight invites](https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers/)

### Release from your Mac

GitHub Actions runs the Cloudflare tests first. A hosted macOS runner builds and signs a universal Apple silicon and Intel archive, submits it to Apple, and staples the notarization ticket. The remaining jobs migrate D1, deploy the app API, publish Astro, and compare the download with the signed ZIP. Trigger the workflow from the repository or your Mac terminal. [GitHub Actions](https://github.com/Sourav12061999/couple-room/actions) · [Apple Developer ID](https://developer.apple.com/developer-id/)

```sh
gh workflow run release.yml --repo Sourav12061999/couple-room --ref main
gh run list --repo Sourav12061999/couple-room --workflow release.yml --limit 1
```

Pass `-f publish=false` to run the tests and verify the universal Mac build before configuring release credentials.

Set these repository variables under **Settings → Secrets and variables → Actions**.

| Variable | Value |
| --- | --- |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account that owns both Workers |
| `COUPLE_D1_DATABASE_ID` | UUID of `couple-accounts` |
| `COUPLE_API_URL` | `https://couple-watch-room.sourav-das120699.workers.dev` |
| `EMAIL_FROM` | Email address on an onboarded Cloudflare Email Sending domain |
| `PUBLIC_IPAD_TESTFLIGHT_URL` | Optional public TestFlight invite URL |

Add the release credentials under **Repository secrets**.

| Secret | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Account-scoped token with Workers Scripts Edit and D1 Edit |
| `OTP_SECRET` | Stable random secret of at least 32 characters |
| `TURN_KEY_ID`, `TURN_API_TOKEN` | Cloudflare Realtime TURN key ID and key secret |
| `MAC_CERTIFICATE_BASE64`, `MAC_CERTIFICATE_PASSWORD` | Base64 of the Developer ID Application `.p12` and its export password |
| `APPLE_NOTARY_KEY_BASE64`, `APPLE_NOTARY_KEY_ID`, `APPLE_NOTARY_ISSUER_ID` | Base64 of the App Store Connect team `.p8`, key ID, and issuer ID |

Set secrets through GitHub or stream them directly from your Mac. This repository already has the hosted Worker's `OTP_SECRET`. Generate a fresh one only when setting up a separate deployment.

```sh
openssl rand -hex 32 | gh secret set OTP_SECRET --repo Sourav12061999/couple-room
base64 < /path/to/developer-id.p12 | gh secret set MAC_CERTIFICATE_BASE64 --repo Sourav12061999/couple-room
base64 < /path/to/AuthKey.p8 | gh secret set APPLE_NOTARY_KEY_BASE64 --repo Sourav12061999/couple-room
```

Cloudflare Email Sending requires an onboarded sender domain. The free plan can deliver codes to verified recipients. Enable Workers Paid for public email sign-in. Verify a code arrives in a test inbox you control before sharing the beta, and verify browsing share between two networks with the TURN key configured. [Cloudflare Email Sending](https://developers.cloudflare.com/email-service/get-started/send-emails/) · [TURN credentials](https://developers.cloudflare.com/realtime/turn/generate-credentials/) · [Apple notarization](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow/)

## Cloudflare staging for two devices

Create a D1 database for the staging Worker. Use a distinct `COUPLE_WORKER_NAME` and `COUPLE_D1_DATABASE_ID` per environment. Apply the D1 migrations to that database before testing sign-in. Set `COUPLE_TEST_MEDIA_ENABLED=true` when building and deploying an internal staging Worker. The default build disables the fixture. [Cloudflare D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/) · [Cloudflare deployment](https://developers.cloudflare.com/cf/projects/)

```sh
npx cf d1 migrations apply "$COUPLE_D1_DATABASE_ID" --dir migrations
npx cf deploy
```

In the staging Worker, set `OTP_SECRET` to a random secret of at least 32 characters. Set `EMAIL_FROM` to a sender on a Cloudflare Email Sending domain and configure `TURN_KEY_ID` and `TURN_API_TOKEN` from a Cloudflare Realtime TURN key. Use Workers Paid to send OTPs to arbitrary recipients. The local fixture uses Cloudflare STUN when TURN credentials are absent and can be tested on a suitable network. [Email Sending setup](https://developers.cloudflare.com/email-service/get-started/send-emails/) · [TURN setup](https://developers.cloudflare.com/realtime/turn/generate-credentials/)

## Build and run Apple clients

Generate the project, then open it to configure signing and run on your own devices.

```sh
xcodegen generate --spec apple/project.yml
open apple/CoupleRoom.xcodeproj
```

For the physical iPad and Mac, use the `CoupleRoom-iPad` and `CoupleRoom-Mac` schemes and target the same HTTPS API. Override `COUPLE_API_URL` in the build settings when testing a separate staging Worker. Sign each app with an Apple development identity. In the room, allow screen sharing and microphone access only when using those controls.

To check the handoff, sign in on both devices with different emails and pair them. Share the browsing screen from the lead device and choose **Sync test**. Confirm the remote view ends before either player starts. Compare the timecodes, seek, pause, disconnect one device’s network, then reconnect. Confirm both wait for each other and restart at the same position. Repeat with Mac and iPad taking turns as the browsing partner.

## Headless checks

```sh
bun test
npm run check
npm run test:cloudflare
swift test --package-path apple
xcodegen generate --spec apple/project.yml
xcodebuild build -project apple/CoupleRoom.xcodeproj -scheme CoupleRoom-Mac -destination 'generic/platform=macOS' CODE_SIGNING_ALLOWED=NO
xcodebuild build -project apple/CoupleRoom.xcodeproj -scheme CoupleRoom-iPad -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO
```

The Worker integration suite uses a local Cloudflare runtime, D1, and two room WebSockets. It also verifies that the fixture supports byte ranges and that the production build disables the fixture and debug codes by default. The Apple tests cover clock estimation and capture stop ordering with synthetic inputs.
