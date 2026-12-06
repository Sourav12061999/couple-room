# Mac and Android clients implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the Swift Mac app and a new React Native Android app as direct downloads that need no paid developer accounts.

**Architecture:** The Swift Mac app is packaged with an ad hoc signature. The Swift iPad target stays but is not distributed. `mobile/` is a React Native 0.88 Android app. Its platform-free core (`mobile/src/core/`) ports the Swift room logic and talks to native code through small interfaces. The Cloudflare backend is unchanged.

**Tech stack:** SwiftUI, XcodeGen, React Native 0.88.1, TypeScript, Jest, react-native-webrtc 155.0.2, react-native-video 6.20.0, react-native-keychain 11.0.0, @react-native-community/slider, Gradle, JDK 17, GitHub Actions, Astro, and Workers Static Assets.

**Spec:** `docs/superpowers/specs/2026-12-06-mac-android-clients-design.md`

**Checkpoints:** This folder is not a git checkout. A task's checkpoint means its listed checks pass. Commits happen once the owner connects the folder to `Sourav12061999/couple-room`.

**Environment:** `export JAVA_HOME=/opt/homebrew/opt/openjdk@17 ANDROID_HOME="$HOME/Library/Android/sdk"`. Never launch emulators, simulators, or apps. Every build is headless.

## Global constraints

- The hosted API is `https://couple-watch-room.sourav-das120699.workers.dev`. The Android debug API is `http://localhost:8787`.
- The Android package ID and Mac bundle ID are both `dev.coupleroom.app`. The display name is `Couple Room`.
- The server protocol is fixed by `worker/room.ts` and `worker/room-state.ts`. Clients send only the commands that `parseCommand` accepts, plus `ping` and `signal`.
- Timings copy the Swift client exactly:
  - Ping every 2,500 ms. Drop the socket after 9,000 ms without a pong or state.
  - Reconnect backoff is `500 * 2^(n-1)` ms. Give up after 4 failures.
  - Playback sampling runs every 250 ms. Corrections start 450 ms after the anchor.
  - Report buffering after 450 ms stalled. Report ended within 450 ms of the end.
  - Seek on drift over 750 ms, with a 1,250 ms cooldown. Set rate 1.035 or 0.965 for drift over 130 ms.
  - Re-seek a paused player off by more than 80 ms. Wait up to 15 s for a load.
  - Allow at most 75 queued signals and 128 queued remote ICE candidates.
- Colors: ink `#171827`, slate `#252741`, cream `#F8F0E8`, lavender `#BDB9D4`, lilac `#DCC6FF`, amber `#F5BE78`. Fonts: Bricolage Grotesque for titles, Atkinson Hyperlegible Next for text.
- Every downloadable file must be 25 MiB or smaller.
- The release signing key never enters the repository.

## Review focus

1. **The Android app goes to the background while sharing.** Capture must stop and the room must close. Covered in Task 5 (`close stops capture`) and Task 9 (the AppState handler).
2. **The partner denies the Android screen-capture consent.** The share returns to off with an error instead of staying in "starting". Covered in Task 5 (`denied capture stops the share`).
3. **Microphone permission is denied.** The mic stays off and the person sees "Allow microphone access to talk in the room." Covered in Task 5 (`denied microphone`).
4. **The network drops mid-room.** Reconnect with backoff, stop with a message after 4 failures, and stop at once if the pair ended. Covered in Task 5 (`reconnect backoff`, `ended pair`).
5. **Clock outliers.** Round trips longer than 6,000 ms or non-finite samples must not move the offset. Covered in Task 3 (`ignores outliers`).

---

### Task 1: Confirm the Swift baseline (iPad target stays)

The owner decided on 2026-12-06 to keep the `CoupleRoom-iPad` target and `.github/workflows/ipad.yml`. Only the download site drops iPad (Task 11). This task records that both Apple targets still build before other work starts.

- [ ] **Step 1: Verify.** Each of these must succeed:
  - `swift test --package-path apple`
  - `xcodegen generate --spec apple/project.yml`
  - `xcodebuild build -project apple/CoupleRoom.xcodeproj -scheme CoupleRoom-Mac -destination 'generic/platform=macOS' CODE_SIGNING_ALLOWED=NO -quiet`
- [ ] **Step 2: Checkpoint.**

### Task 2: Mac release without an Apple account

**Files:**
- Modify: `tools/package-mac-release.sh` (same 3 arguments; drops all Apple secrets)
- Modify: `.github/workflows/release.yml` (`mac` job: drop the Apple secret env, keep universal build and artifact upload)

**Interfaces:**
- Produces: `bash tools/package-mac-release.sh <CoupleRoom.app> <WebRTC-LICENSE> <out.zip>` with `COUPLE_API_URL` set. It writes a ZIP containing `CoupleRoom.app`, `WebRTC-LICENSE.txt`, and `INSTALL.txt`.

- [ ] **Step 1:** Rewrite the script with these steps:
  - Keep the existing bundle ID, API URL, and universal `lipo` checks.
  - Sign the framework and then the app with `codesign --force --sign - --timestamp=none`, passing `--entitlements apple/Config/Mac.entitlements` for the app. Do not use `--options runtime`.
  - Verify with `codesign --verify --deep --strict`.
  - Write `INSTALL.txt`. It tells the person to move the app to Applications and open it. When macOS says it can't check the app, they go to System Settings → Privacy & Security and choose **Open Anyway**.
  - Zip the result with `ditto -c -k --sequesterRsrc` and test it with `unzip -tq`.
- [ ] **Step 2: Verify locally:**
  - Build Release universal, as the `mac` job does, with `COUPLE_API_URL=https://couple-watch-room.sourav-das120699.workers.dev`.
  - Run the script into `artifacts/couple-room-mac.zip`.
  - `codesign -dv` on the unzipped app reports `Signature=adhoc`.
  - The ZIP is 25 MiB or smaller.
- [ ] **Step 3: Checkpoint.**

### Task 3: Mobile scaffold and core protocol, clock, and API

**Files:**
- Create: `mobile/`, using `npx @react-native-community/cli@21.1.1 init CoupleRoom --directory mobile --version 0.88.1 --package-name dev.coupleroom.app --skip-git-init --install-pods false`. Set `app.json` displayName to `Couple Room`.
- Modify: `mobile/tsconfig.json` (`allowImportingTsExtensions: true`, `noEmit: true`)
- Create: `mobile/src/core/protocol.ts`, `mobile/src/core/clock.ts`, `mobile/src/core/api.ts`
- Test: `mobile/__tests__/core/clock.test.ts`, `protocol.test.ts`, `api.test.ts`

Core files import nothing from `react-native`. Relative imports use `.ts` extensions, and the files use only erasable TypeScript, with no enums and no parameter properties. Node can then run them directly.

**Interfaces:**
- Produces from `protocol.ts`:
  - Types `RoomUser`, `Invitation`, `Account`, `CatalogItem`, `SubscriptionProvider`, `Catalog`, `ShareState`, `PlayerFailure`, `PlayerState`, `Timeline`, `ChatMessage`, `RoomSnapshot`, `MediaSignal`, `IceServer`, `RoomEvent`, `RoomCommand`. Their fields match `RoomProtocol.swift`, with `MediaSignal`/`IceServer` from `RoomPeer.swift`.
  - `displayName(user: RoomUser): string`
  - `playerDescription(state?: PlayerState): string`
  - `parseRoomEvent(text: string): RoomEvent | null`
- Produces from `clock.ts`:
  - `class RoomClock { seed(server: number, received: number): void; observe(server: number, sent: number, received: number): void; serverTime(localMs: number): number }`
  - `timelinePosition(t: Timeline, serverTime: number, durationMs: number): number`
- Produces from `api.ts`:
  - `class AuthRequiredError extends Error`, `class ServiceError extends Error`
  - `type HttpFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>`
  - `class WatchApi { constructor(base: string, fetchImpl?: HttpFetch); url(path: string): string; request<T>(path: string, options?: { method?: string; token?: string; body?: Record<string, string> }): Promise<T>; roomSocketUrl(deviceId: string, instanceId: string, takeover: boolean): string }`

- [ ] **Step 1: Write failing tests:**
  - `clock seeds once then keeps the lowest-delay sample`: after `seed(1000, 400)`, `serverTime(500) === 1100`. After `observe(5000, 100, 300)` and `observe(5000, 100, 150)`, `serverTime(0) === 5000 - 125`.
  - `ignores outliers`: `observe(NaN, 0, 10)`, `observe(1, 0, 7000)`, and `observe(1, 10, 5)` leave `serverTime` unchanged.
  - `clock keeps 8 samples`.
  - `timelinePosition caps at duration and holds while paused`.
  - `playerDescription matches Mac copy`:
    - offline → `Offline`
    - ready → `Ready`
    - loading → `Loading video`
    - blocked with `region` → `Unavailable in this region`
    - blocked with `subscription` → `Subscription required`
    - blocked with `edition` → `Different version`
    - blocked with other reasons → `Unable to play`
    - ended → `Finished`
    - idle → `Here`
  - `displayName uses the email local part`.
  - `parseRoomEvent rejects non-objects and unknown types`.
  - `api sends bearer and JSON`.
  - `api maps 401 to AuthRequiredError`.
  - `api surfaces the service error text`, falling back to `The service is unavailable. Try again.`
  - `roomSocketUrl uses wss for https, ws for http, and adds takeover=1 only when asked`.
- [ ] **Step 2:** Run `cd mobile && npx jest __tests__/core`. Expected: FAIL.
- [ ] **Step 3:** Implement the three modules. The API timeout is 15 s, using `AbortController` and `setTimeout`. An empty 2xx body returns `{}`.
- [ ] **Step 4:** Run `npx jest __tests__/core && npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Checkpoint.**

### Task 4: Playback controller

**Files:**
- Create: `mobile/src/core/playback.ts`
- Test: `mobile/__tests__/core/playback.test.ts`

**Interfaces:**
- Consumes: `RoomSnapshot`, `Timeline`, and `RoomCommand` (Task 3), plus `timelinePosition`.
- Produces:
  - `interface VideoAdapter { load(uri: string): Promise<boolean>; unload(): void; seek(ms: number): Promise<boolean>; play(): void; pause(): void; setRate(rate: number): void; positionMs(): number; isPlaying(): boolean; failed(): boolean }`
  - `interface Timers { setTimeout(fn: () => void, ms: number): unknown; clearTimeout(handle: unknown): void }`
  - `class PlaybackController { constructor(video: VideoAdapter, mediaUrl: (path: string) => string, report: (command: RoomCommand) => void, timers?: Timers); displayMs: number; apply(room: RoomSnapshot, serverNow: number): void; sample(serverNow: number, localNow: number): void; reset(): void }`

The controller sends only `{ type: 'player', generation, status, reason?, positionMs }`. It never sends the same status twice in a row within one generation. It follows `RoomPlayback.swift`, with one difference: when the anchor is in the future, it pauses at the anchor position and plays from a timer after `anchorMs - serverNow`. Only `provider === 'test'` items whose `mediaPath` starts with `/media/` load. Any other item reports `blocked` with reason `unavailable`.

- [ ] **Step 1: Write failing tests** using a fake adapter and fake timers:
  - `reports ready after load and exact seek` (positionMs equals the seek target)
  - `blocks non-test providers`
  - `reports blocked playback when load fails or times out`
  - `starts at the anchor`: with anchor = now + 900, `play()` is not called before 900 ms and is called once at 900.
  - `drift correction`: drift 800 → one seek, then no second seek within 1,250 ms. Drift 200 → `setRate(1.035)`. Drift −200 → `0.965`. Drift 50 → `setRate(1)`.
  - `buffering after 450 ms stalled`
  - `ended near the end`
  - `a new generation reloads and ignores late results from the old one`
  - `paused room seeks only when off by more than 80 ms`
- [ ] **Step 2:** Run `npx jest __tests__/core/playback.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `PlaybackController`.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5: Checkpoint.**

### Task 5: Room session

**Files:**
- Create: `mobile/src/core/room-session.ts`, `mobile/src/core/observable.ts`
- Test: `mobile/__tests__/core/room-session.test.ts`

**Interfaces:**
- Consumes: `WatchApi`, `RoomClock`, protocol types (Task 3), and the `PlaybackController` shape (Task 4).
- Produces from `observable.ts`: `class Observable { subscribe(listener: () => void): () => void; protected changed(): void; version: number }`
- Produces from `room-session.ts`:
  - `interface SocketLike { send(text: string): void; close(): void; onmessage: ((text: string) => void) | null; onclose: (() => void) | null }`
  - `type OpenSocket = (url: string, token: string) => SocketLike`
  - `interface MediaPort { readonly connected: boolean; readonly microphoneEnabled: boolean; readonly screenShareActive: boolean; onSignal?: (s: MediaSignal) => void; onConnected?: () => void; onShareEnded?: () => void; onError?: (message: string) => void; onConnectionLost?: () => void; connect(servers: IceServer[], initiator: boolean): Promise<void>; receive(signal: MediaSignal): Promise<void>; startScreenShare(): Promise<void>; stopScreenShare(): Promise<void>; unpublishScreenShare(): void; setMicrophoneEnabled(enabled: boolean): Promise<void>; detachRemoteVideo(): void; disconnect(): Promise<void> }`
  - `interface PlaybackPort { displayMs: number; apply(room: RoomSnapshot, serverNow: number): void; sample(serverNow: number, localNow: number): void; reset(): void }`
  - `class RoomSession extends Observable`:
    - Constructor takes one object: `{ api: WatchApi; token: string; pairId: string; me: RoomUser; partner: RoomUser; deviceId: string; instanceId: string; openSocket: OpenSocket; media: MediaPort; playback: PlaybackPort; now: () => number; timers: Timers }`.
    - Read-only state: `snapshot`, `catalog`, `connected`, `ownsShare`, `mediaNeedsReconnect`, `error`, `status`, `isLead`, `partnerOnline`, `microphone`.
    - Methods: `open(takeover?: boolean)`, `close()`, `prepareToLeave(): Promise<boolean>`, `startSharing()`, `stopSharing()`, `command(type: 'pass' | 'return' | 'play' | 'pause' | 'shareStart')`, `choose(item: CatalogItem)`, `seek(ms: number)`, `sendMessage(text: string)`, `toggleMicrophone()`, `reconnectMedia()`, `refreshCatalog(): Promise<void>`.

Behavior, status text, and error text copy `RoomModel.swift` line for line, using the timings from Global Constraints. The initiator is the user whose ID sorts lower. The room exposes `connected` once the first `state` event arrives. The `onclose` handler drives reconnect. A pong or state watchdog closes the socket.

- [ ] **Step 1: Write failing tests** with a fake socket factory, fake media, fake playback, a fake fetch for `WatchApi`, and fake timers:
  - `status strings follow the room`: "Connecting to your room", "Waiting for {partner}", "You’re browsing", "{partner} is browsing", "Stopping screen share", "Starting together", "Watching together", "Waiting for both players", "Paused"
  - `pings every 2.5 s and feeds the clock from pongs`
  - `drops the socket after 9 s without a pong`
  - `reconnect backoff`: retries at 500, 1,000, and 2,000 ms, then stops after the 4th failure with "Couldn’t reach the room. Retry here, or use this device if you’re connected elsewhere."
  - `ended pair`: when `/v1/account` returns a different `pairId` after a drop, stop with "Room access ended. Go back and check your partner connection."
  - `lead stops capture before acknowledging`: on `share.status === 'stopping'` the session awaits `media.stopScreenShare()` and only then sends `shareStopped` with the share ID.
  - `viewer detaches and acknowledges at once`
  - `starts capture only when it owns a starting share and media is connected`, then sends `shareLive`
  - `denied capture stops the share`: `startScreenShare` rejects → the error message is shown and `shareStop` is sent.
  - `close stops capture`: `close()` calls `unpublishScreenShare` and `disconnect`, and sends nothing afterward.
  - `denied microphone`: `setMicrophoneEnabled` rejects with "Allow microphone access to talk in the room." → `error` equals that text and `microphone` stays false.
  - `signals for an old media generation are dropped`, and the queue caps at 75.
  - `media generation change disconnects media`
  - `commands carry the current revision`
  - `prepareToLeave waits for the share to clear`, giving up after 4.5 s with "Reconnect this device to confirm that screen sharing stopped."
- [ ] **Step 2:** Run `npx jest __tests__/core/room-session.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `Observable` and `RoomSession`.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5: Checkpoint.**

### Task 6: Account store

**Files:**
- Create: `mobile/src/core/account-store.ts`
- Test: `mobile/__tests__/core/account-store.test.ts`

**Interfaces:**
- Consumes: `WatchApi`, `AuthRequiredError`, `Account` (Task 3), `Observable`, and `RoomSession` (Task 5).
- Produces:
  - `interface SecureStore { read(key: string): Promise<string | null>; write(key: string, value: string): Promise<void>; remove(key: string): Promise<void> }`
  - `type CreateRoom = (args: { token: string; pairId: string; me: RoomUser; partner: RoomUser; deviceId: string }) => RoomSession`
  - `class AccountStore extends Observable`:
    - Constructor: `{ api: WatchApi; store: SecureStore; createRoom: CreateRoom; newId: () => string; showDebugCode: boolean }`.
    - State: `account`, `room`, `pendingEmail`, `localCode`, `busy`, `restoring`, `error`.
    - Methods: `restore()`, `sendCode(email: string)`, `changeEmail()`, `confirmCode(code: string)`, `refresh()`, `invite(email: string)`, `answer(invitation: Invitation, accept: boolean)`, `unpair()`, `signOut()`, `deleteAccount()`, `enterRoom()`, `leaveRoom()`.

The store keeps the token under `session:{api base}` and the device ID under `roomDevice`. Routes, guard rules, and error text copy `AccountModel.swift`. A 401 with a token clears the session and shows "Your sign-in session ended. Enter your email to continue." A 401 without a token shows "That code didn’t work. Check it or request a new code."

- [ ] **Step 1: Write failing tests:**
  - `restore reads the saved token and loads the account`
  - `confirmCode saves the token and clears pendingEmail`
  - `debug code shows only when showDebugCode`
  - `expired session clears the token`
  - `wrong code message`
  - `busy guard drops overlapping actions`
  - `enterRoom reuses one device ID across launches`
  - `leaveRoom closes only after prepareToLeave succeeds`
  - `signOut and deleteAccount close the room and remove the token`
- [ ] **Step 2:** Run `npx jest __tests__/core/account-store.test.ts`. Expected: FAIL.
- [ ] **Step 3:** Implement `AccountStore`.
- [ ] **Step 4:** Run the same command. Expected: PASS.
- [ ] **Step 5: Checkpoint.**

### Task 7: Core against the real Worker

**Files:**
- Create: `tests/mobile-core.integration.ts`
- Modify: `package.json` (`test:cloudflare` also runs `tests/mobile-core.integration.ts`)

**Interfaces:**
- Consumes: `startCloudflareRuntime()` from `tests/support/cloudflare-runtime.ts`, plus `WatchApi`, `AccountStore`, `RoomSession`, and `PlaybackController` from `mobile/src/core/*.ts`.

The test adapts `runtime.dispatchFetch` to `HttpFetch`. It adapts the Cloudflare upgrade response's `webSocket` (call `accept()`, then forward `message` and `close`) to `SocketLike`, putting the bearer token in the `authorization` header. It uses an in-memory `SecureStore`, a fake `MediaPort` that is never connected, and a `PlaybackController` over a fake adapter whose `load` and `seek` resolve true.

- [ ] **Step 1: Write the test** `two mobile cores pair, enter the room, and start the sync test together`:
  - Two `AccountStore`s sign in with their `localCode`. One invites and the other accepts.
  - Both call `enterRoom()` and wait for `room.connected` and `partnerOnline`.
  - The lead calls `refreshCatalog()` and `choose(sync-test)`.
  - Both snapshots reach `phase === 'playback'`. Both players report ready. Both snapshots reach `timeline.playing === true` with equal `anchorMs`.
  - `sendMessage('hi')` reaches the other snapshot's `messages`.
  - `command('pause')` sets `timeline.intent === false` on both.
- [ ] **Step 2:** Run `npm run test:cloudflare`. Expected: PASS, along with the existing suites. Fix only core code, never the Worker.
- [ ] **Step 3: Checkpoint.**

### Task 8: Android native layer

**Files:**
- Create: `mobile/src/native/webrtc-media.ts` (class `WebRtcMedia implements MediaPort`, plus `remoteStreamUrl: string | null` for `RTCView`)
- Create: `mobile/src/native/peer.ts` (a port of `RoomPeer.swift`)
- Create: `mobile/src/core/ice.ts`, exporting `iceConfiguration(servers: IceServer[]): { iceServers: IceServer[]; iceTransportPolicy: 'all' | 'relay'; bundlePolicy: 'max-bundle' }`
- Create: `mobile/src/native/video.tsx` (`class NativeVideoAdapter implements VideoAdapter` and a `<RoomVideo adapter={...} />` component built on `react-native-video` with `progressUpdateInterval={250}`)
- Create: `mobile/src/native/secure-store.ts` (`keychainStore: SecureStore`, using service `dev.coupleroom.{key}`)
- Create: `mobile/src/config.ts` (`API_URL`)
- Modify: `mobile/android/app/src/main/AndroidManifest.xml`. Add permissions `INTERNET`, `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS`, `ACCESS_NETWORK_STATE`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_MEDIA_PROJECTION`, and `POST_NOTIFICATIONS`. Keep cleartext only in the debug manifest.
- Modify: `mobile/android/app/src/main/java/dev/coupleroom/app/MainApplication.kt`. Set `WebRTCModuleOptions.getInstance().enableMediaProjectionService = true` in `onCreate`.
- Create: `mobile/android/app/src/main/assets/fonts/BricolageGrotesque.ttf`, `AtkinsonHyperlegibleNext.ttf`, copied from `apple/Resources`, with their OFL files.
- Test: `mobile/__tests__/core/ice.test.ts`

**Interfaces:**
- Consumes: `MediaPort` (Task 5), `VideoAdapter` (Task 4), `SecureStore` (Task 6), and `IceServer` and `MediaSignal` (Task 3).
- `WebRtcMedia` behavior and error text follow `RoomMedia.swift` and `RoomPeer.swift`:
  - The initiator adds audio and video transceivers and sends the offer. The answerer sets both transceivers to `sendrecv` and answers.
  - Local candidates wait until the description is sent. Remote candidates wait until the remote description is set.
  - Screen share: `mediaDevices.getDisplayMedia({ video: true })` → `videoSender.replaceTrack(track)`. The track's `ended` event triggers `onShareEnded`. To stop: `replaceTrack(null)`, then `track.stop()`.
  - Microphone: request `PermissionsAndroid.RECORD_AUDIO`, then `getUserMedia({ audio: true })` → `audioSender.replaceTrack`.
  - Peer state `failed` → `onError("The room media connection was lost.")`, then `onConnectionLost()`.

- [ ] **Step 1: Write failing `ice.test.ts`:**
  - `relay when any TURN credential is present`: keeps only `turn:`/`turns:` URLs that have a username and credential. Policy is `relay`.
  - `throws "The room could not get valid media relay credentials." when relay was requested but none are usable`
  - `STUN-only servers pass through with policy all`
- [ ] **Step 2:** Run `npx jest __tests__/core/ice.test.ts`. Expected: FAIL. Implement `ice.ts`. Run again. Expected: PASS.
- [ ] **Step 3:** Install and wire the native libraries:
  - `npm install react-native-webrtc@155.0.2 react-native-video@6.20.0 react-native-keychain@11.0.0 @react-native-community/slider`
  - Write the native files.
  - Add Jest mocks for these modules in `mobile/jest.setup.js`.
- [ ] **Step 4: Verify** (all must pass):
  - `npx tsc --noEmit`
  - `npx jest`
  - `cd mobile/android && ./gradlew assembleDebug --no-daemon`
  - `unzip -l app/build/outputs/apk/debug/app-debug.apk` shows `libjingle_peerconnection_so.so` and both fonts.
- [ ] **Step 5: Checkpoint.**

### Task 9: Android screens

**Files:**
- Create: `mobile/src/ui/theme.ts`, `components.tsx` (`Button`, `Panel`, `Notice`, `Field`), `useObservable.ts`, `SignInScreen.tsx`, `PartnerScreen.tsx`, `RoomScreen.tsx`, `PlaybackControls.tsx`, `ChatPanel.tsx`
- Modify: `mobile/App.tsx`
- Test: `mobile/__tests__/ui/screens.test.tsx`

**Interfaces:**
- Consumes: `AccountStore` and `RoomSession` state and methods, plus `RoomVideo`, `NativeVideoAdapter`, `WebRtcMedia`, `keychainStore`, and `API_URL`.
- `useObservable(o: Observable): number` re-renders on `changed()` through `useSyncExternalStore`.

Screen content and wording copy `AccountViews.swift` and `WatchRoomView.swift`. That covers sign-in with code entry, the local test code notice, invite, accept and decline, and the account menu. Destructive actions confirm through `Alert.alert`. The room screen has the stage, seats, playback controls, chat, mic, leave, and reconnect controls.

The receiving partner sees the live share in an `RTCView` with `objectFit="contain"`. `App.tsx` closes the room when `AppState` becomes `background` and reopens it on `active`, as `CoupleRoomApp.swift` does.

- [ ] **Step 1: Write failing render tests** using `@testing-library/react-native` or `react-test-renderer`, with stores built on fake ports:
  - `sign-in shows the code step after sendCode`
  - `partner screen offers Enter watch room only when paired`
  - `room shows Share screen only to the lead while browsing`
  - `room shows Pause both while intent is set`
- [ ] **Step 2:** Run `npx jest __tests__/ui`. Expected: FAIL.
- [ ] **Step 3:** Implement the screens and `App.tsx`.
- [ ] **Step 4: Verify:**
  - `npx tsc --noEmit && npx jest`
  - `cd android && ./gradlew assembleRelease --no-daemon` succeeds, signed with the debug key until Task 10.
  - The release bundle contains the hosted API URL: `unzip -p app/build/outputs/apk/release/app-release.apk assets/index.android.bundle | grep -c couple-watch-room.sourav-das120699.workers.dev` prints at least 1.
- [ ] **Step 5: Checkpoint.**

### Task 10: Android release signing and CI

**Files:**
- Modify: `mobile/android/app/build.gradle`:
  - `signingConfigs.release` reads `COUPLE_KEYSTORE_FILE`, `COUPLE_KEYSTORE_PASSWORD`, `COUPLE_KEY_ALIAS`, and `COUPLE_KEY_PASSWORD` from the environment.
  - The release build fails if they are missing.
  - `reactNativeArchitectures` is set by the size check in Step 2.
- Create: `tools/package-android-release.sh`. It builds `assembleRelease`, verifies with `apksigner verify --print-certs`, and checks that the size is 25 MiB or smaller. It writes `artifacts/couple-room-android.apk`.
- Modify: `.github/workflows/checks.yml` (new `mobile` job: `npm ci`, `npx tsc --noEmit`, `npx jest` in `mobile/`)
- Modify: `.github/workflows/release.yml`:
  - Rename the workflow to `Publish apps`.
  - Add an `android` job on `ubuntu-24.04`. It sets up JDK 17, decodes `ANDROID_KEYSTORE_BASE64` into the runner temp directory, runs the package script, and uploads the `couple-room-android` artifact.
  - `downloads` needs `[backend, android]`.
- Create, outside the repo: `~/.couple-room/android-release.jks` and `~/.couple-room/android-release.env` (mode 600). Generate them with `keytool -genkeypair -v -storetype PKCS12 -keyalg RSA -keysize 4096 -validity 10000 -alias couple-room`.

- [ ] **Step 1:** Generate the key, if it is missing, and make the Gradle and script changes.
- [ ] **Step 2: Size check.** Run the script with `arm64-v8a,armeabi-v7a`. If the APK is over 25 MiB, switch to `arm64-v8a` and rerun. Record the final choice in the script.
- [ ] **Step 3: Verify:**
  - `apksigner verify --print-certs artifacts/couple-room-android.apk` shows the `couple-room` certificate.
  - Both workflow files parse: `ruby -ryaml -e 'YAML.load_file(ARGV[0])' <file>`.
- [ ] **Step 4: Checkpoint.**

### Task 11: Download site and documentation

**Files:**
- Modify: `website/worker.mjs`:
  - Serve `GET`/`HEAD` `/downloads/mac` → `/downloads/couple-room-mac.zip` with `Couple-Room-Mac.zip` and `application/zip`.
  - Serve `/downloads/android` → `/downloads/couple-room-android.apk` with `Couple-Room.apk` and `application/vnd.android.package-archive`.
  - Drop the R2 and notarized branches.
- Modify: `website/wrangler.jsonc` (drop `r2_buckets` and the `static-downloads` and `mac-beta` envs)
- Modify: `website/package.json` (`publish` copies both artifacts into `dist/downloads` and deploys; drop `upload:mac`, `publish:assets`, `publish:mac`, and `build:assets`)
- Modify: `website/src/pages/index.astro`:
  - Mac card: "macOS 14 or later" and "Download for Mac", with an **Open Anyway** note.
  - Android card: "Android 7 or later" and "Download for Android", with a note about allowing installs from the browser.
  - Remove the iPad card, `PUBLIC_IPAD_TESTFLIGHT_URL` (also from `release.yml`), and the local setup block.
- Modify: `website/styles.css` (add a `device-android` illustration and remove `device-ipad`)
- Modify: `website/tests/downloads.integration.mjs` (cover both routes, their headers, HEAD requests, and 404s for other paths)
- Modify: `.github/workflows/release.yml` (`downloads` job: put both artifacts in place, run `npm run publish`, and `cmp` both public downloads against the artifacts)
- Modify: `README.md` (Mac and Android. Cover headless checks for `mobile/`, the Android debug flow with `adb reverse tcp:8787 tcp:8787`, the release secrets table without Apple secrets, the four `ANDROID_*` secrets with `gh secret set` commands, and the two-device check on Mac and Android.)
- Modify: `docs/superpowers/specs/2026-12-06-couple-watch-room-design.md` (state that the first release targets Mac and Android, and link the new spec)

- [ ] **Step 1:** Update the tests in `website/tests/downloads.integration.mjs` first. Run `cd website && npm run test:cloudflare`. Expected: FAIL on the Android route.
- [ ] **Step 2:** Make the site and worker changes. Run the same command. Expected: PASS.
- [ ] **Step 3:** Update the README and spec. The README keeps the iPad build instructions and says the iPad app is not distributed until an Apple Developer account exists. Then confirm `grep -rniE "ipad|testflight" website/src website/worker.mjs .github/workflows/release.yml` prints nothing.
- [ ] **Step 4: Full verification:**
  - From the repo root: `bun test`, `npm run check`, and `npm run test:cloudflare`.
  - `swift test --package-path apple`
  - The Mac `xcodebuild` from Task 1, plus `xcodebuild build -project apple/CoupleRoom.xcodeproj -scheme CoupleRoom-iPad -destination 'generic/platform=iOS' CODE_SIGNING_ALLOWED=NO -quiet`.
  - `cd mobile && npx tsc --noEmit && npx jest`
  - `cd website && npm run test:cloudflare`
- [ ] **Step 5: Checkpoint.**
