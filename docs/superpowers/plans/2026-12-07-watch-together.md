# Watch Together Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Lobby of service cards; one chooser browses a service in an in-app browser shared to their partner; pressing play on a title chooses it; both watch in sync in their own in-app browsers, on Mac and Android.

**Architecture:** One provider list (`providers/providers.json`) and one injected player bridge (`providers/bridge.js`) are shared by the Worker, the Android app and the Mac app. The room state machine gains a lobby, URL titles, device capabilities and a hidden-share flag. Each app's existing sync engine drives a web player adapter instead of a native video player.

**Tech Stack:**
- Cloudflare Worker and a Durable Object (TypeScript, bun test, vitest-pool-workers integration)
- React Native 0.88 with the new architecture, plus a codegen native component in Kotlin with androidx.webkit
- SwiftUI on macOS 14, with WKWebView and ScreenCaptureKit
- playwright-core with the cached headless Chromium shell, for the bridge tests

**Spec:** `docs/superpowers/specs/2026-12-07-watch-together-design.md`

## Global Constraints

- Service ids: `netflix`, `youtube`, `crunchyroll`, `prime`, `sample`. Netflix platforms: `["mac"]`. The others: `["mac", "android"]`.
- Copy rules (existing design system): no middle-dot strings, no ALL-CAPS labels, no `→` suffixes. Use curly apostrophes (`’`) in UI copy.
- Colours:

  | Name | Value |
  | --- | --- |
  | night | `#12060C` |
  | velvet | `#1E0911` |
  | curtain | `#3A0F22` |
  | plush | `#4A1729` |
  | blush | `#F6B3C2` |
  | marquee | `#F3D29B` |
  | moonlight | `#FFF1EC` |
  | mauve | `#CDA6B4` |
  | ember | `#FFAA85` |

- Fonts: `CormorantGaramond-SemiBoldItalic` (titles); `Jost-Regular`, `Jost-Medium` and `Jost-SemiBold` (text).
- Accent colours: Netflix `#E50914`, YouTube `#FF3B30`, Crunchyroll `#F47521`, Prime Video `#1A98FF`, Sample `#F3D29B`. Use them only as glows and accent lines. Never draw a service logo.
- The bridge message transport is `window.webkit.messageHandlers.coupleRoom.postMessage(string)` on Mac and `window.coupleRoomNative.postMessage(string)` on Android (and in tests).
- The bridge command entry point is `window.__coupleRoom.command(object)`.
- The bridge setup global is `window.__coupleRoomSetup = { provider, mode, watch: string[], selectOnPlay: boolean }`. It is injected before the bridge.
- Never commit. The user commits.

## Review Focus

1. **A follower who is signed out of the service.** Their player is redirected to a sign-in page. Expected: they see their own browser with "Sign in to {Service} to join {name}"; the room holds the film (`blocked`/`signin`); after they sign in, the title reloads automatically. Owner: Task 3 (`ProviderBrowser` re-navigates when `signin` goes false) and Task 2 (the `signin` reason is accepted).
2. **A YouTube pre-roll ad on one side.** Expected: the other partner waits at the same moment ("Blake is watching an ad"), and both start together when it ends. Owner: Task 1 (bridge `ad` state, and seek deferred during an ad) and Task 3 (controller reports `buffering`/`ad`).
3. **A trailer autoplaying on a browse or detail page.** Expected: not treated as a choice. Owner: Task 1 (`started` only fires on a watch URL; for `selectOnPlay` it also needs at least 300 s and unmuted).
4. **A partner on Android when Netflix is opened.** Expected: `open` is rejected with "Netflix plays on Mac for now, so {name} can’t watch it on their phone." Owner: Task 2.
5. **A forged selection URL from a modified client.** Expected: rejected unless it is https (or the Worker's own sample path), on an allowed host, and matching a watch pattern. Owner: Task 2.

---

### Task 1: Provider list, player bridge and bridge tests

**Files:**
- Create: `providers/providers.json` and `providers/bridge.js`
- Create: `tools/build-providers.mjs`, which writes `mobile/src/providers/bundle.generated.ts`; `--check` exits 1 when that file is stale
- Create: `tests/bridge/bridge.test.mjs` (playwright-core), `tests/bridge/server.mjs` and the fixture pages `tests/bridge/fixtures/*.html`
- Create: `tests/bridge/fixtures/clip.webm`, a 60 s VP8 clip at 320×180 made from PIL frames through `~/Library/Caches/ms-playwright/ffmpeg-1011/ffmpeg-mac -f image2pipe`
- Modify: root `package.json`. Add the devDependency `playwright-core` and the script `"test:bridge": "node --test tests/bridge/bridge.test.mjs"`.

**Interfaces:**
- Produces this `providers.json` shape:

  ```ts
  {
    providers: Array<{
      id: string; name: string; accent: string;
      home: string;            // absolute https URL, or "/sample/" relative to the API base
      hosts: string[];         // the host or any subdomain of it
      watch: string[];         // regex sources tested against pathname + search
      selectOnPlay?: boolean;
      platforms: ('mac' | 'android')[];
      android?: { userAgent: 'desktop' | 'mobile' };
      sample?: boolean;
    }>
  }
  ```

- Produces these bridge messages (page to native, JSON strings):

  ```ts
  { t: 'page', url: string, title: string }                  // main frame only, on load and SPA navigation
  { t: 'signin', active: boolean }                           // main frame only, on change
  { t: 'video', frame: string, positionMs: number, durationMs: number, paused: boolean,
    waiting: boolean, ended: boolean, muted: boolean, rate: number, ad: boolean, ready: boolean }  // every 250 ms while a main video exists
  { t: 'started', url: string, title: string, positionMs: number, durationMs: number }  // browse mode only
  { t: 'user', op: 'play' | 'pause' | 'seek', positionMs: number }                     // watch mode, person-initiated
  { t: 'gone' }                                              // the main video disappeared
  ```

- Produces these bridge commands (native to page):

  ```ts
  { op: 'mode', mode: 'browse' | 'watch' | 'private' }
  { op: 'play' } | { op: 'pause' } | { op: 'seek', ms: number } | { op: 'rate', rate: number }
  ```

  Commands are relayed to child frames with `postMessage({ __coupleRoom: cmd }, '*')`.
- Produces `mobile/src/providers/bundle.generated.ts`, exporting `providerConfig` (the parsed JSON, typed as `ProviderConfig`) and `bridgeSource: string`.

Bridge rules:
- **Main video:** among `<video>` elements in this frame (including open shadow roots), take the one with the largest area that has a finite duration of at least 30 s, or any video on a watch page.
- **Watch mode:** an unexpected `play` that native didn't request is reported as `user`/`play`, and the same for `pause` and `seeked`. Programmatic actions are marked expected for 1500 ms.
- **Ads:** while `.html5-video-player.ad-showing` exists, `ad` is true. Play, pause and seek commands are queued until the ad ends. Seek is applied once the ad ends.
- **Netflix:** seek uses `netflix.appContext.state.playerApp.getAPI().videoPlayer.getVideoPlayerBySessionId(id).seek(ms)`, where the id is the first session id starting with `watch`, falling back to the first id. Play and pause use the same player object when present.
- **Browse mode:** on a main video `playing` event, when `location.pathname + location.search` matches a `watch` pattern and no ad is showing, and for `selectOnPlay` providers the video is also at least 300 s long and unmuted: post `started`, then pause the video.
- **Sign-in detection:** the URL path matches `/(login|signin|sign-in|ap\/signin|account\/login)/i`, or a visible `input[type=password]` exists.

- [ ] **Step 1:** Write `tests/bridge/bridge.test.mjs` with these cases:
  - `reports SPA navigation and title`: the test page pushes a state to `/watch/abc`, and expects a `page` message whose url ends with `/watch/abc`.
  - `started fires once on a watch page and pauses in browse mode`: expects `started` with `positionMs` ≥ 0, and the video is paused.
  - `trailer on a non-watch page does not start`: expects no `started` within 1500 ms.
  - `commands play, pause and seek a video in a cross-origin iframe`: a seek to 20000 reports a `video` message with `positionMs` in [19500, 20500].
  - `netflix seeks through the player API`: the fixture counts `seek` calls; expects 1 call with 15000, and no direct `currentTime` write.
  - `ad defers seek until the ad ends`: while `ad-showing` is set, a seek doesn't move the video; after it's removed, `positionMs` is in [9500, 10500].
  - `user pause in watch mode is reported`: the page calls `video.pause()`, and expects `{ t: 'user', op: 'pause' }`.
  - `password field reports signin`: expects `{ t: 'signin', active: true }`.
- [ ] **Step 2:** Run `npm run test:bridge`. Expected: FAIL (the bridge is missing).
- [ ] **Step 3:** Implement `providers/bridge.js` as an IIFE that is idempotent per frame (guarded by `window.__coupleRoom`), with no dependencies. Implement `providers.json` and `tools/build-providers.mjs`, then run the generator.
- [ ] **Step 4:** Run `npm run test:bridge` and `node tools/build-providers.mjs --check`. Expected: PASS, and the check exits 0.

### Task 2: Worker, room v2 and the sample service

**Files:**
- Create: `worker/providers.ts`
- Create: `worker/sample.ts` (`/sample/` and `/sample/watch/sync-test` HTML)
- Modify: `worker/catalog.ts` (remove `testItem`, `catalog()` and `subscriptions`; keep `sync-test` media)
- Modify: `worker/room-state.ts`, `worker/room.ts` and `worker/index.ts`
- Modify: `tsconfig.json` (`resolveJsonModule`)
- Test: `tests/room.test.ts`, `tests/providers.test.ts` and `tests/cloudflare-runtime.integration.ts`

**Interfaces:**
- Produces from `worker/providers.ts`:

  ```ts
  export interface Provider { id; name; accent; home; hosts; watch: RegExp[]; selectOnPlay; platforms; sample }
  export function enabledProviders(env: { APP_ENV?: string; TEST_MEDIA_ENABLED?: string }): Provider[]  // sample only when test media is enabled
  export function validateSelection(provider: Provider, rawUrl: string, apiOrigin: string): { url: string; key: string } | null
  ```

  `key` is the first capture group of the first matching watch pattern. `url` is normalised: https, no hash; Prime also drops `ref=` path segments.
- Produces from `worker/room-state.ts`:
  - New types:

    ```ts
    export interface WatchItem { id: string; provider: string; title: string; url: string; durationMs: number }
    export interface DeviceInfo { platform: 'mac' | 'android' | 'ios'; providers: string[] }
    type After = { kind: 'item'; item: WatchItem } | { kind: 'lobby' } | { kind: 'lead'; userId: string }
    ```

  - `RoomState` changes:
    - `phase` becomes `'lobby' | 'browsing' | 'closingShare' | 'playback'`.
    - Add `provider: string | null`, `share.hidden: boolean`, `devices: Record<string, DeviceInfo>` and `after: After | null`.
    - `item: WatchItem | null`.
    - Remove `pendingItem`.
  - `RoomCommand` adds:

    ```ts
    { type: 'hello'; platform: DeviceInfo['platform']; providers: string[] }
    { type: 'open'; revision: number; activity: 'watch'; provider: string }
    { type: 'select'; revision: number; url: string; title: string; positionMs: number }
    { type: 'shareHidden'; shareId: number; hidden: boolean }
    // player gains:
    durationMs?: number; reason?: PlayerFailure | 'ad' | 'signin'
    ```

  - `applyCommand(state, userId, command, at, providers: readonly Provider[], apiOrigin: string, instanceId)`. The providers and the origin replace the catalog items.
  - `publicRoom` hides `after` and `share.ownerInstance`.
- Rules (state machine):
  - **`createRoom`:** phase `lobby`, provider null, devices `{}`, `share.hidden` false.
  - **`open`:** allowed from `lobby` by any member, or from `browsing` by the lead or when the lead is offline. The provider must be enabled. Every online member's known device must list the provider; otherwise reject with `${name} plays on Mac for now, so ${partnerFirstName} can’t watch it on their phone.` (generic: `${partner} can’t play ${service} on their device yet.`). On success: `leaderId = userId`, `phase = 'browsing'`, `provider`, `after = null`.
  - **`select`:** lead only, in `browsing`. `validateSelection` against `room.provider`, else reject with `That page isn’t a title on ${service}.`. The item is `{ id: `${provider}:${key}`, provider, title: trimmed to 200 chars (or the service name), url, durationMs: 0 }`. The timeline starts at `positionMs`. If the share is off, `loadSelected`. Otherwise set `after = { kind: 'item', item }` and stop the share.
  - **`return`:** from `browsing` by the lead, or when the lead is offline. If the share is active, set `after = { kind: 'lobby' }` and stop the share; otherwise go to the lobby. From `playback`, any member goes to the lobby. Going to the lobby clears provider, item and awaiting, resets the timeline and calls `separateGeneration`.
  - **`pass`:** lead, in `browsing`, with an online partner. If the share is active, set `after = { kind: 'lead', userId: other }` and stop the share; otherwise switch `leaderId`.
  - **`shareStopped` completion:** apply `after` (item, lobby or lead), otherwise go to `browsing`, then clear `after`, and set `share.hidden = false`.
  - **`shareHidden`:** from the share-owning instance, while the share is starting or live.
  - **`hello`:** sets `devices[userId]`, keeping only known provider ids, and bumps the revision.
  - **`player`:** when `item.durationMs === 0` and `durationMs > 0`, set `item.durationMs`. `positionAt`, `seek` and `ended` treat `durationMs === 0` as unbounded.
  - **`normalized()`:** migrates old persisted rooms. Old browsing becomes lobby; an old item with `mediaPath` is cleared to the lobby; `pendingItem` is dropped; defaults are set.
- `GET /v1/catalog` returns `{ providers: [{ id, name }] }` (the enabled ones).
- `/sample/*` is served when test media is enabled.

- [ ] **Step 1:** Write failing tests in `tests/room.test.ts`:
  - `lobby opens a provider for anyone and makes them lead`
  - `open rejects a provider an online partner's device can't play`
  - `select validates host and watch pattern`
  - `select during a live share stops the share then loads`
  - `return from browsing with a share goes to lobby after both stop`
  - `pass during a share hands over after it stops`
  - `shareHidden only from the owner`
  - `player durationMs fills an unknown duration`
  - `legacy browsing room migrates to lobby`

  Write failing tests in `tests/providers.test.ts`:
  - `youtube watch url accepted, home rejected`
  - `netflix watch id captured`
  - `prime detail accepted on amazon.com`
  - `http and foreign hosts rejected`
  - `sample path only on api origin`
- [ ] **Step 2:** Run `bun test`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement. Update `parseCommand` in `worker/room.ts` to accept exactly these shapes:
  - `hello`: `providers` is an array of at most 12 strings, each at most 20 characters.
  - `select`: `url` at most 2000 characters, `title` at most 300.
  - `shareHidden`: `hidden` is a boolean.
  - `player`: `durationMs` an integer when present; `reason` one of `region`, `subscription`, `edition`, `unavailable`, `playback`, `ad`, `signin`.
- [ ] **Step 4:** Update `tests/cloudflare-runtime.integration.ts` and `tests/mobile-core.integration.ts`. They must exercise `open` sample, then `select` the sample watch URL, then play.
- [ ] **Step 5:** Run `bun test`, `npm run check` and `npm run test:cloudflare`. Expected: all PASS.

### Task 3: Mobile core (platform-free TypeScript)

**Files:**
- Modify: `mobile/src/core/protocol.ts` (v2 types mirroring Task 2; `playerDescription` adds `signin` → "Needs to sign in", `ad` → "Watching an ad")
- Create: `mobile/src/core/providers.ts`

  ```ts
  matchWatch(provider, url): boolean
  servicesFor(platform): Provider[]
  homeUrl(provider, apiBase): string
  availability(room, me, provider, platform): { ok: true } | { ok: false; reason: string }
  ```

- Create: `mobile/src/core/browser.ts`. `ProviderBrowser extends Observable implements VideoAdapter`, with:

  ```ts
  attach(port: { load(url: string): void; evaluate(js: string): void; goBack(): void }): void
  detach(): void
  receive(json: string, localNow: number): void
  open(provider: Provider, url: string, mode: BridgeMode): void
  setMode(mode: BridgeMode): void
  // readonly state
  url; title; signin: boolean; video: VideoState | null; canGoBack
  // callbacks
  onStarted?: (s: { url; title; positionMs; durationMs }) => void
  onUserAction?: (a: { op: 'play' | 'pause' | 'seek'; positionMs: number }) => void
  onSignin?: (active: boolean) => void
  ```

  It also implements `canPlay(provider)`, `durationMs()` and `interruption()`.
- Modify: `mobile/src/core/playback.ts`. `VideoAdapter` gains `canPlay(provider): boolean`, `durationMs(): number` and `interruption(): 'ad' | 'signin' | null`. `load(url)` takes the item URL. The load timeout is 45 s, and it waits without timing out while `interruption() === 'signin'` (it reports `blocked`/`signin` once). `ready` carries `durationMs`. A stall during an ad reports `buffering`/`ad`. The constructor drops `mediaUrl`.
- Modify: `mobile/src/core/room-session.ts`:
  - It sends `hello` on each `state` after connecting, once per socket.
  - New methods:

    ```ts
    openService(id)
    choose(started)          // select with url, title, positionMs
    backToServices()
    letPartnerChoose()
    ```

  - Auto-start the share when lead, in `browsing`, with the partner online, the share off, and not declined for this provider session.
  - The lead's `ProviderBrowser.onSignin` sends `shareHidden` and calls `media.setScreenShareHidden(active)`.
  - `onStarted`, when lead and browsing and the provider matches, calls `choose`.
  - `onUserAction` maps to play, pause or seek commands.
  - Status strings: "Pick a service to start", "{name} is choosing on {Service}", "You’re choosing on {Service}", "{name} is signing in", "{name} is watching an ad".
  - It exposes `browser: ProviderBrowser` (the lead's browser persists from browsing into playback; recreate it when the provider changes).
- Modify: `mobile/src/core/account-store.ts`. Enter the room automatically after the account loads. Remove `leaveRoom` from the UI path, but keep it for sign-out.
- Test: `mobile/__tests__/core/browser.test.ts`, `playback.test.ts`, `room-session.test.ts` and `account-store.test.ts`.

- [ ] **Step 1:** Write failing tests:
  - `browser extrapolates position while playing`
  - `browser reloads the watch url after signin ends`
  - `started from lead in browsing sends select with positionMs`
  - `auto share starts once when partner present`
  - `signin hides the share`
  - `user pause sends pause`
  - `controller waits through signin and reports blocked signin once`
  - `ad stall reports buffering with reason ad`
  - `account enters room after restore`
- [ ] **Step 2:** Run `cd mobile && npx jest`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `cd mobile && npx tsc --noEmit && npx jest`, and `npm run test:cloudflare` at the root. Expected: PASS.

### Task 4: Android native web view and media

**Files:**
- Create: `mobile/src/native/specs/CoupleWebViewNativeComponent.ts`. It is a codegen spec:
  - Props: `initialUrl`, `userAgentMode` (`'mobile' | 'desktop'`), `bridgeScript`, `setupScript`, `allowProtectedMedia`.
  - Events: `onBridgeMessage {data}`, `onNavigationState {url, canGoBack, loading}`.
  - Commands: `loadUrl(url)`, `evaluate(js)`, `goBack()`.
- Create: `mobile/android/app/src/main/java/dev/coupleroom/app/webview/CoupleWebView.kt`, `CoupleWebViewManager.kt` and `CoupleWebViewPackage.kt`. They:
  - inject document-start scripts into all frames with `WebViewCompat.addDocumentStartJavaScript(view, setup+bridge, setOf("*"))`;
  - listen with `WebViewCompat.addWebMessageListener(view, "coupleRoomNative", setOf("*"))`;
  - fall back to `evaluateJavascript` in `onPageStarted`;
  - grant `PermissionRequest.RESOURCE_PROTECTED_MEDIA_ID`;
  - set `mediaPlaybackRequiresUserGesture = false`, enable DOM storage and third-party cookies;
  - for desktop mode, use the UA `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/<version from default UA> Safari/537.36`.
- Create: `mobile/src/native/CoupleWebView.tsx`. A component that binds a `ProviderBrowser` to the native view.
- Modify: `mobile/package.json` (`codegenConfig`, add nothing else; remove `react-native-video`), `mobile/android/app/build.gradle` (`androidx.webkit:webkit`) and `MainApplication.kt` (register the package).
- Modify: `mobile/src/native/webrtc-media.ts`. Add `setScreenShareHidden(hidden)` (replace the track with null, or restore it), and add it to `MediaPort`.
- Delete: `mobile/src/native/video.tsx`.

- [ ] **Step 1:** Run `cd mobile/android && ./gradlew assembleDebug` after the changes. Expected: BUILD SUCCESSFUL, and the codegen output contains `CoupleWebViewManagerInterface`.
- [ ] **Step 2:** Run `cd mobile && npx tsc --noEmit && npx jest`. Expected: PASS.

### Task 5: Android UI

**Files:**
- Create: `mobile/src/ui/LobbyScreen.tsx`:
  - service cards (a 2-column grid on a phone, 4 across when wide);
  - the sample card and the "Games for two" coming-soon card;
  - the seats;
  - the invite panel when solo;
  - the account sheet.
- Create: `mobile/src/ui/ServiceStage.tsx`, the chooser's browser with a top bar: "‹ Services", the service name, the share pill and "Let {name} choose".
- Create: `mobile/src/ui/WatchStage.tsx`, the own-account player, the sign-in banner and the "Press play on your screen to join" fallback.
- Create: `mobile/src/ui/SignInSheet.tsx`, a private browser in `private` mode.
- Create: `mobile/src/ui/AccountSheet.tsx`.
- Modify: `RoomScreen.tsx`, which routes by phase. Modify `PlaybackControls.tsx` (−10/+10, "Back to services", "Full screen" which hides the header) and `App.tsx` (no PartnerScreen).
- Delete: `PartnerScreen.tsx`.
- Test: update `mobile/__tests__/ui/*.test.tsx`. The lobby shows four service cards plus the sample; Netflix shows "On Mac for now" on Android; a tap sends `open`.

- [ ] **Step 1:** Update the UI tests. Expected: FAIL.
- [ ] **Step 2:** Implement.
- [ ] **Step 3:** Run `cd mobile && npx tsc --noEmit && npx jest`, and `cd mobile/android && ./gradlew assembleDebug`. Expected: PASS and BUILD SUCCESSFUL.

### Task 6: Mac core

**Files:**
- Modify: `apple/Sources/RoomProtocol.swift` (v2 types and commands, matching Task 2)
- Create: `apple/Core/Providers.swift` (`ProviderConfig` decoding and `matchesWatch`), with `apple/Tests/ProvidersTests.swift`
- Create: `apple/Sources/ProviderBrowser.swift`. It is `@MainActor @Observable`, owns a `WKWebView`, and has:
  - injected user scripts (setup and bridge, all frames, document start);
  - the message handler `coupleRoom` (behind a weak proxy);
  - `applicationNameForUserAgent = "Version/<Safari major> Safari/605.1.15"`, where the Safari major is the macOS major version if it is ≥ 26, otherwise the macOS major + 3;
  - `websiteDataStore = .default()` and `mediaTypesRequiringUserActionForPlayback = []`;
  - links with `target=_blank` loaded in place;
  - the same surface as the TS `ProviderBrowser`.
- Rewrite: `apple/Sources/RoomPlayback.swift`, mirroring the TS `PlaybackController` over `ProviderBrowser`.
- Modify: `apple/Sources/RoomModel.swift` (mirror the Task 3 session changes) and `AccountModel.swift` (enter the room after the account loads).
- Modify: `apple/Sources/Media/*`. `RoomMedia.setCaptureRect(_ rect: CGRect?)` crops with `SCStreamConfiguration.sourceRect` (updated with `updateConfiguration`). `setScreenShareHidden(_:)` stops forwarding frames.
- Modify: `apple/project.yml`, which bundles `../providers/bridge.js` and `../providers/providers.json` as resources.
- Delete: `NativeVideoView.swift`.

- [ ] **Step 1:** Run `swift test --package-path apple`. Expected: PASS, including `ProvidersTests`.
- [ ] **Step 2:** Run `xcodegen` and build the Mac and iPad schemes. Expected: BUILD SUCCEEDED for both.

### Task 7: Mac UI

**Files:**
- Create: `apple/Sources/LobbyView.swift`, `ServiceStage.swift`, `WatchStage.swift`, `SignInSheet.swift` and `ProviderWebView.swift` (an `NSViewRepresentable` hosting `ProviderBrowser.webView`)
- Modify: `WatchRoomView.swift`, which routes by phase. It uses a full-window stage in playback, and full screen uses `NSWindow.toggleFullScreen`. Also modify `AccountViews.swift` (the account menu in the room header; the PartnerView home is removed) and `CoupleRoomApp.swift`.

- [ ] **Step 1:** Build the Mac and iPad schemes. Expected: BUILD SUCCEEDED.
- [ ] **Step 2:** Render `LobbyView` offscreen to PNG with `ImageRenderer` in a scratch test, and review it. This is not a screen capture.

### Task 8: Website, docs and verification

- Modify: `website/src/pages/index.astro`. The steps name the services, and Netflix is Mac only. Also update `README.md` and the room spec.
- Run all of the following:
  - `bun test`
  - `npm run check`
  - `npm run test:cloudflare`
  - `npm run test:bridge`
  - `node tools/build-providers.mjs --check`
  - `cd mobile && npx tsc --noEmit && npx jest`
  - the Android `assembleDebug`
  - `swift test --package-path apple`
  - the Mac and iPad builds
  - `cd website && npm run test:cloudflare`
