# Mac and Android clients without paid developer accounts

## Intent

Couple Room ships as direct downloads for Mac and Android, and nobody has to buy an Apple, Google, or Microsoft developer account. The owner has no Apple Developer account, so the Mac app ships without notarization and the download site stops offering the iPad app. The iPad target stays in the Swift project for a later release. Android gets a new React Native app that matches the Mac room behavior and uses the same Cloudflare backend. Windows is out of scope for this round.

## Goals

- Mac users download a ZIP from the download site, open the app after one **Open Anyway** step, and sign in to the hosted API.
- Android users download an APK from the same site, install it after allowing installs from their browser, and sign in to the hosted API.
- A Mac user and an Android user can pair, enter the room, share the browsing view, choose the sync test video, and watch it in sync with chat and voice. Two Android users can do the same.
- The Android room follows the same server protocol, timings, and recovery rules as the Mac room. The backend does not change.

## Non-goals

- Windows, iPad, iPhone, Google Play, and the Mac App Store.
- Netflix, Disney+, Prime Video, and Crunchyroll playback. They still need provider approval on every platform.
- Retiring the Swift Mac app.

## Anti-goals

- Android screen capture that continues after the person leaves the room, backgrounds the app, or the room moves to playback. A whole-screen capture on Android can show other apps.
- Video playback that starts while either device is still sharing.
- A Mac release that requires Apple credentials.
- An Android update signed with a different key from the previous release. Android refuses to install it over the old one.

## Constraints

- The Worker, D1 schema, Durable Object, and room protocol stay as they are (`worker/room-state.ts`, `worker/room.ts`).
- Builds and tests run headlessly. Screen sharing, voice, and real sync acceptance need the owner's devices.
- Android developer verification reaches every country in 2027. Until then, direct APK installs work on certified devices. After that, a free limited distribution account covers up to 50 devices, and ADB installs stay exempt. [Android developer verification](https://developer.android.com/developer-verification)
- The download site serves files through Workers Static Assets, which allows up to 25 MiB per file. [Static Assets limits](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/)

## Approaches

| Approach | Trade-off | Outcome |
| --- | --- | --- |
| Flutter for Windows and Android | Covers both with native WebRTC. Not TypeScript. | Rejected by the owner, who wants TypeScript. |
| Tauri for desktop, React Native for mobile | One TypeScript stack, but Tauri's Mac view has open screen sharing bugs. React Native has no WebRTC on Windows. | Deferred. Tauri remains the candidate for Windows. |
| **Swift Mac app, React Native Android app** | The Mac keeps the working native capture path. Android gets full WebRTC, including screen sharing. The UI exists in two codebases. | **Chosen by the owner.** |

## Decisions

**Mac.** The Swift project keeps both the Mac and iPad targets and the iPad build workflow. Only the download site drops iPad. Mac release builds remain universal and use the hosted API. The release packager signs ad hoc with the existing entitlements and without hardened runtime, then zips the app with the WebRTC license and install notes. GitHub Actions builds it on a hosted macOS runner. The Apple certificate and notary secrets are no longer used.

**Android app location and framework.** `mobile/` holds a React Native 0.88 app with the package ID `dev.coupleroom.app` and the display name "Couple Room". It uses the React Native Community CLI template, not Expo, so the Android project can be edited directly. Its `ios/` folder stays unconfigured until an Apple account exists.

**Shared logic.** `mobile/src/core/` holds platform-free TypeScript: protocol types, room clock, API client, playback controller, room session, and account store. These ports mirror `RoomProtocol.swift`, `RoomClock.swift`, `WatchAPI.swift`, `RoomPlayback.swift`, `RoomModel.swift`, and `AccountModel.swift` with the same constants. Native code reaches the core through small interfaces, so Jest can test it and a Node test can run it against the real Worker.

**Native libraries.** `react-native-webrtc` 155 provides peer connections, the microphone, and `getDisplayMedia`. Its media projection foreground service is enabled. A small native web view of our own (`CoupleWebView`, Kotlin with `androidx.webkit`) is the local player: it opens each service's website and runs the shared player bridge in every frame. It replaced `react-native-video` on 2026-12-07; see [Watch together on real services](2026-12-07-watch-together-design.md). `react-native-keychain` stores the session token and device ID in the Android Keystore. `@react-native-community/slider` provides the seek bar.

**Android screen sharing.** The browsing partner taps **Share screen**. Android shows its system consent dialog, and the library starts a foreground service with a notification. The share stops when the person stops it, chooses a video, leaves the room, or moves the app to the background. Backgrounding closes the room connection, as it does on Mac.

**API address.** Release builds use `https://couple-watch-room.sourav-das120699.workers.dev`. Debug builds use `http://localhost:8787` through `adb reverse`, which lets the local Worker return debug sign-in codes.

**Signing and distribution.** A self-generated release key signs the APK. It lives outside the repository, and its copy for GitHub Actions is stored as repository secrets. The release APK targets `arm64-v8a`, and `armeabi-v7a` is added if the APK stays within 25 MiB. The site serves `/downloads/mac` and `/downloads/android` and drops the iPad card and the notarized/test toggle.

## Left to the builder

The component layout inside each screen, as long as it follows the existing theme. This includes the private-screening colors (night, velvet, curtain, plush, moonlight, mauve, blush, marquee and ember), Cormorant Garamond SemiBold Italic for titles, Jost for text, and readable state labels. Also left to the builder: the error wording for Android-only failures, and how the Android room arranges chat on a narrow phone.
