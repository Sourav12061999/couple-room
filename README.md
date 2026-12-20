# Couple Room

Couple Room gives two partners a private watch room on macOS 14 and later and Android 7 and later. Both apps download directly from the project site, with no app store account. Each person signs in with an email code and lands in their room; once their partner accepts the invitation, both move into a shared room. The room opens on a lobby of services: Netflix, YouTube, Crunchyroll and Prime Video. Whoever picks a service becomes the chooser. It opens in an in-app browser, and their partner sees that browsing live as a shared screen. Or skip the browsing: **Pick a movie together** opens poster cards for Netflix, Prime Video and Crunchyroll titles, with seasons and episodes for series, and one tap starts the title on both devices. Pressing play on any film, episode or video is the choice: the share ends and the title opens on both devices, each in that person's own in-app browser and signed in to their own account. A Cloudflare Durable Object coordinates the shared time, play, pause, seek, and recovery when a partner buffers, watches an ad, needs to sign in or loses their connection.

Each app opens the services' own websites and drives their players with one injected script, `providers/bridge.js`; `providers/providers.json` lists the services, their watch-page addresses and where they play. Netflix plays in the Mac app only, because Netflix doesn't play in browsers on Android phones; its card stays on Android marked "On Mac for now". On Android, YouTube plays without signing in, because Google doesn't allow signing in inside an app's browser. When a service goes on to another title by itself, such as the next episode, or one of you picks another title on its page while watching, you both move on to it. Prime Video starts a title from its page, which names a series rather than an episode, so on a Prime series each of you may start your own next episode. While you watch, only the service's player shows: the picture, its subtitles and its own buttons for subtitle and audio language fill the screen, and the rest of the page is hidden. **Show page** in the playback bar brings the whole page back, to pick the next episode from it, say, and the page also comes back by itself for signing in, for a dialog of the service's own and on Prime Video's title page before its play button is pressed. Couple Room never touches the video itself, and each service decides which titles each viewer can watch. A "Sample film" card plays an original 90-second timecoded clip through the same pipeline, so the whole flow can be tried without a subscription. The Worker serves it in local development and in staging builds that enable test media. Apps from before the lobby can't join this room: they're asked to update. [Watch-together design](docs/superpowers/specs/2026-12-07-watch-together-design.md) · [Film-only view](docs/superpowers/specs/2026-12-07-film-only-view-design.md) · [Room design](docs/superpowers/specs/2026-12-06-couple-watch-room-design.md) · [Fixture license](public/media/LICENSE.txt) · [Mac and Android clients](docs/superpowers/specs/2026-12-06-mac-android-clients-design.md)

On the cards, tap the heart on anything you'd watch; when you both pick the same title it's a match, with **Watch now** in a bar under the cards. When a film ends, each of you rates it and sees the other's stars once you have rated. **Your streaming services** shows which of you has signed in to what, so a title one of you can't open is flagged before you start. A message from your partner peeks at the top of the screen, the chat button counts what you haven't read, and hearts float up when your partner sends one. The apps bundle Bodoni Moda (titles) and Manrope (text), both under the SIL Open Font License. [Picking, ratings, services and alerts](docs/superpowers/specs/2026-12-08-closer-remaining-screens-design.md)

## Run the local Worker

Use Node.js 24.22 or a later supported release, npm, and Bun for unit tests. For the Mac app, install Xcode and XcodeGen. For the Android app, install JDK 17 and the Android SDK command-line tools.

```sh
npm ci
cp -n .dev.vars.example .dev.vars
npm run db:migrate:local
npm run dev
```

The title cards come from the [Streaming Availability API](https://docs.movieofthenight.com/). Put its key in `.dev.vars` as `STREAMING_API_KEY` to see real catalogs. Without a key, local and staging builds that enable test media still show the Sample film and a two-episode Sample series, and every other build answers that titles are unavailable. Add `STREAMING_API_BASE` only to point at the RapidAPI host or a test double.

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

In the staging Worker, set `OTP_SECRET` to a random secret of at least 32 characters, and optionally `STREAMING_API_KEY` to your Streaming Availability key (add it as a GitHub Actions secret for the backend and release workflows; without it the room works and the title cards say titles are unavailable). Set `EMAIL_FROM` to a sender on a Cloudflare Email Sending domain and configure `TURN_KEY_ID` and `TURN_API_TOKEN` from a Cloudflare Realtime TURN key. Use Workers Paid to send OTPs to arbitrary recipients. The local fixture uses Cloudflare STUN when TURN credentials are absent and can be tested on a suitable network. [Email Sending setup](https://developers.cloudflare.com/email-service/get-started/send-emails/) · [TURN setup](https://developers.cloudflare.com/realtime/turn/generate-credentials/)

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

To check the handoff, sign in on a Mac and an Android phone with different emails and pair them. On one device, choose the **Sample film** card. Confirm the other device shows the chooser's screen, open **Sync test** and press play. Confirm the shared view ends before either player starts, then compare the timecodes, seek, pause from Couple Room's controls and from the page's own controls, disconnect one device's network, then reconnect. Confirm both wait for each other and restart at the same position. Repeat with the Mac and the phone taking turns as the chooser, and send the Android app to the background while it shares to confirm the share stops.

Then open **Pick a movie together** from the lobby on one device. Search, filter by service and kind, open a series and start an episode. Confirm both devices leave the lobby for that exact episode, the partner is told what is playing, and a phone shows the Netflix reason (“On Mac for now”) instead of starting it. The Worker only passes on watch addresses that match `providers/providers.json`, so a card can never open an arbitrary page. Each viewer's availability is the Worker's view for the requester's country, so partners in different countries may see a title that fails to play for one of them; the player reports that as a region failure.

Then repeat with the real services, each person signed in to their own account. Use **Sign in** on a card to sign in privately first, or sign in when the service asks; the chooser's screen is hidden from their partner while a sign-in page is open. Check a YouTube video with a pre-roll ad on one side and one with a mid-roll ad (the other waits at the same moment, and you start together), a Prime Video sign-in with two-step verification (the share stays hidden and the title comes back afterwards), a Netflix episode running into the next one, a Prime Video title (it's chosen once the feature itself plays, not a trailer), a Crunchyroll episode, and Netflix between two Macs. On each service, check that only the player shows once the film opens, with its subtitles and its own subtitle and audio buttons, that **Show page** and **Hide page** switch between the whole page and the film, and that picking the next episode from the page goes back to the film by itself. With a phone in the room, the Netflix card explains why it can't be chosen.

## Headless checks

```sh
bun test tests/*.test.ts
npm run check
npm run test:cloudflare
npm run test:bridge
node tools/build-providers.mjs --check
swift test --package-path apple
xcodegen generate --spec apple/project.yml
xcodebuild build -project apple/CoupleRoom.xcodeproj -scheme CoupleRoom-Mac -destination 'generic/platform=macOS' CODE_SIGNING_ALLOWED=NO
xcodebuild build -project apple/CoupleRoom.xcodeproj -scheme CoupleRoom-iPad -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO
(cd mobile && npx tsc --noEmit && npx jest)
(cd mobile/android && ./gradlew :app:testDebugUnitTest assembleDebug)
(cd website && npm run test:cloudflare)
```

The Worker integration suite uses a local Cloudflare runtime, D1, and two room WebSockets, through the lobby, a device that can't play Netflix, the hidden share, choosing the sample by its watch address and synchronized start. It also verifies that the fixture and the sample pages are served only when test media is enabled, and that the production build disables them and debug codes by default. `npm run test:bridge` runs the player bridge in headless Chromium against stand-in pages: single-page navigation, choosing only on watch pages, commands into a cross-origin frame, Netflix's player API, ads, person-made pauses, sign-in pages and showing the film alone (a player in the page or in a frame, content that arrives late, a frame from elsewhere, a frame reloading its player, a service's dialog or sign-in prompt, a page off the title, a page that hides or moves its player, and a page whose style policy refuses injected styles). `BRIDGE_BROWSER=webkit npm run test:bridge` runs the same tests in Playwright's WebKit, the Mac app's engine, after `npx playwright-core install webkit`. After editing `providers/`, run `node tools/build-providers.mjs` to refresh the Android bundle. The Apple tests cover clock estimation and capture stop ordering with synthetic inputs. The mobile Jest suite covers the TypeScript room core with fake sockets, media and players, and renders the Android screens. The Gradle unit test checks that your partner’s voice plays on the phone’s loudspeaker or headphones rather than its earpiece. `npm run test:cloudflare` also runs two mobile cores against the real Worker through sign-in, pairing, opening the sample, the automatic share, choosing by pressing play on a simulated page, synchronized playback and a pause from the page's own controls.
