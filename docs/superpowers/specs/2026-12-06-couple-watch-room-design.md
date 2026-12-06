# Couple watch room

## First release

Two partners on Mac and Android can sign in with separate email codes, pair their accounts, and watch together in a private room. One person controls discovery and can share the room’s browsing screen live. The share ends before either device starts video playback. Each person plays the same title through their own provider account. On-demand playback with Netflix, Disney+, Prime Video, and Crunchyroll is required at launch. Private text and voice let the two partners talk during a watch session. The backend and room protocol will also serve future Windows, iPad, and iPhone clients. [Rave feature reference](https://rave.io/faq)

**Update, 2026-12-06.** The first release targets Mac and Android, both downloaded directly from the project site with no app store account. The Mac app stays in SwiftUI and ships signed ad hoc. The Android app is React Native with a TypeScript port of the room core. The iPad target stays in the codebase but isn't distributed until an Apple Developer account is available. Where this document says iPad below, the Android client now fills that role. [Mac and Android clients](2026-12-06-mac-android-clients-design.md)

## Client and playback approach

**Proposed client.** Use one SwiftUI codebase with native macOS and iPadOS targets. Both share the account, room, and playback UI and use platform-specific capture. This keeps the initial Apple release within one client project and leaves the HTTPS and WebSocket interfaces available to future apps. A shared framework such as Flutter would carry more UI code to future platforms and need native capture integrations on both Apple platforms. [Flutter platform support](https://docs.flutter.dev/reference/supported-platforms)

**Proposed playback.** Use an approved integration for each provider that can identify the exact episode or edition, start entitled playback on both platforms, read playback time and buffering, and handle room play, pause, and seek. A provider-managed handoff can also meet the requirement when the provider officially supports automatic synchronization on a mixed Mac–iPad session and exposes enough status for the room to show what happened. Validate those capabilities per provider and platform. [Apple Group Activities](https://developer.apple.com/documentation/GroupActivities)

## Subscription playback dependencies

| Provider | What public documentation establishes |
| --- | --- |
| Netflix | Netflix publishes supported browsers for Mac and iPad. Its former public API closed in 2014. Approved third-party playback and timing controls remain unverified. [Netflix browser requirements](https://help.netflix.com/en/node/30081) · [Public API closure](https://techcrunch.com/2014/11/16/Netflix-API/) |
| Disney+ | Disney+ documents SharePlay for iPad, iPhone, and Apple TV and explicitly excludes Mac. A mixed-device session needs another approved integration. [Disney+ SharePlay](https://help.disneyplus.com/article/disneyplus-en-us-share-play) |
| Prime Video | Amazon documents Mac and iPad playback through its own supported clients. Approved third-party playback and timing controls remain unverified. [Prime Video on computers](https://www.primevideo.com/help/?nodeId=GUX9FYHU5D8LC9EJ) · [Prime Video on iPad](https://www.primevideo.com/help?nodeId=G97NYNWZ7BB9CNDW) |
| Crunchyroll | Crunchyroll documents SharePlay on iOS and Apple TV. The current App Store listing omits Mac. A mixed-device session remains unverified. [Crunchyroll SharePlay](https://help.crunchyroll.com/hc/en-us/articles/20365134443668-Crunchyroll-Shareplay) · [App Store listing](https://apps.apple.com/us/app/crunchyroll/id329913454) |

Before enabling each provider, obtain approved catalog, entitlement, and playback access. Confirm licensed metadata, episode and edition identity, usable player controls, DRM and ads behavior, and test accounts on both devices. Apple’s app review guidelines require authorization for access to third-party services. The provider handles its account sign-in and supplies video directly to each device. The room exchanges title identity and timing information. [Apple App Review Guidelines, section 5.2.2](https://developer.apple.com/app-store/review/guidelines/#intellectual-property)

A video licensed for testing can exercise the room end to end during internal development. The four provider checks remain part of release acceptance. Availability is country-agnostic in the app and driven by each provider’s response for each participant. Tests exercise both matching and different availability for the same title using controlled provider responses. [Disney+ availability](https://help.disneyplus.com/article/disneyplus-location-availability)

## Cloudflare deployment

| Service | Responsibility |
| --- | --- |
| Workers | HTTPS API, authentication, pairing, authorization, provider access, and WebSocket upgrades. [Workers](https://developers.cloudflare.com/workers/) |
| D1 | Users, login challenges, sessions, partner invitations and memberships. [D1 binding](https://developers.cloudflare.com/d1/worker-api/d1-database/) |
| SQLite-backed Durable Objects | One authoritative room per pair. Serialize commands, persist the current title and playback timeline, and coordinate presence through WebSockets. [Durable Objects storage](https://developers.cloudflare.com/durable-objects/best-practices/access-durable-objects-storage/) · [WebSockets](https://developers.cloudflare.com/durable-objects/best-practices/websockets/) |
| Email Sending | Send single-use login codes from an onboarded domain. Workers Paid supports ordinary sign-ups with arbitrary recipient addresses. [Cloudflare Email Service](https://developers.cloudflare.com/email-service/) · [Sending domain setup](https://developers.cloudflare.com/email-service/get-started/send-emails/) |
| Realtime TURN | Relay the WebRTC screen share and optional voice between the two devices. The Worker issues short-lived relay credentials to active room members. Use TURN over TLS when the network blocks UDP. [TURN service](https://developers.cloudflare.com/realtime/turn/) · [TURN credentials](https://developers.cloudflare.com/realtime/turn/generate-credentials/) |

The Worker runs in the Cloudflare runtime with separate local, staging, and production bindings. Subscription streams travel from the providers to their respective clients. Cloudflare hosts the application backend. Apple signs and distributes the native clients through its normal channels. [Apple distribution](https://developer.apple.com/documentation/xcode/distributing-your-app-for-beta-testing-and-releases)

## Room flow

1. Each person enters their own email and verifies a short-lived, single-use code. Bound resend and verification attempts. Store the code as a server-keyed digest and consume it atomically. Store session credentials in Keychain and give users a way to revoke them by signing out.
2. One person invites their partner by email. The intended recipient signs in and accepts. Create the pair and both memberships in one transaction, with a unique membership per user. Concurrent invites and acceptances must leave at most one active partner for either account. Either person can end the pairing or delete their account from settings. Both actions close the room and revoke its access.
3. Partners enter their private room. One active device per partner can control the room. The room grants one browsing role, with an explicit handoff when partners switch. The browsing partner grants OS permission to share the room’s discovery view. Show a live share indicator and stop-sharing control while capture is active. The receiving partner can watch and talk. The screen track carries the discovery view with audio disabled. Use a window filter on Mac and in-app capture on iPad. Stop capture before opening an account screen or switching out of the discovery view. [Mac window capture](https://developer.apple.com/documentation/screencapturekit/capturing-screen-content-in-macos) · [iPad capture API](https://developer.apple.com/documentation/replaykit/rpscreenrecorder)
4. When the lead chooses a title, the room first ends the share. The lead stops the OS capture and unpublishes the screen track. The other device detaches the stream. Only after the handoff succeeds does the room authorize the players to load. If stopping fails or the lead drops mid-handoff, keep playback blocked until the share has been cleared. Returning to browsing requires an explicit share start.
5. Each player reports readiness for the same provider title, episode and edition. Start at a future room-clock time after both partners are ready. Room playback controls apply to both players after the room confirms the new state. The session returns to the selected title and position when either partner securely reconnects.

## Playback and recovery

The Durable Object is the source of truth for the title, timeline position, rate, state, and revision. Both clients estimate the room-clock offset using timed round trips and apply scheduled changes against a monotonic local clock. Use small rate adjustments where supported and a seek for larger drift. Serialize simultaneous playback commands against the current revision and refresh state after a reconnect. Players report their actual state and position so the UI can distinguish playing together from waiting.

| Situation | Room behavior |
| --- | --- |
| One player buffers | Pause the group at a common recoverable position. Recheck that both have enough data and resume at a scheduled time. Keep any manual pause in effect. |
| Slow or lost connection | Stop advancing the affected players when room connectivity expires. Retry with backoff, get the latest snapshot, and check readiness again before resuming. Rebuild the screen connection only during browsing and with a valid grant. |
| Country restriction or entitlement failure | Hold both players. Show the provider’s actual reason when available. Let the lead choose another title or let the affected person resolve their access and retry. |
| Different editions, ads, credits, or episode cuts | Check that both players can use the same content timeline. Hold when a provider signals an interruption or an incompatible timeline. Resume only when both report the same playable timeline. |
| Client backgrounds, disappears, or changes device | Expire the previous device’s authority, pause the group if it loses readiness, and require the new active device to confirm the room snapshot. |
| Share permission denied or revoked | Let the lead retry, pass browsing control, or continue browsing with the share clearly shown as off. |

**Proposed sync target.** For controllable sources on a healthy connection, at least 95% of samples during steady playback should show at most 250 ms between the two displayed positions. Measure drift and recovery time on a real Mac and iPad. Test interruption and recovery with a controllable source, then verify entitlement, pause and seek, forced buffering, reconnection, and regional denial on each actual provider. Publish a provider’s sync status only after the mixed-device checks pass.

## Room interface

The room has one shared stage. During browsing it shows the lead’s catalog or the incoming live view. During playback it shows the local player. Two participant status labels sit on either side of the shared time, keeping the reason for a pause visible. On a wider Mac window, chat sits beside the stage. On iPad it opens as a panel beside or below the stage, as space allows.

```text
┌─────────────────────────────────────────────────┐
│ Partner is browsing               Pass control  │
│                                                 │
│                 Shared view                     │
│                                                 │
│ You · Watching                   Partner · Live │
└─────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────┐
│                   Local video                   │
│                                                 │
│ You · Ready        24:18    Partner · Buffering │
│                            Waiting for both     │
└─────────────────────────────────────────────────┘
```

Use ink `#171827` for the room, slate `#252741` for controls, cream `#F8F0E8` for primary text, lavender `#BDB9D4` for secondary text, lilac `#DCC6FF` for primary actions, and amber `#F5BE78` for interruptions. Use Bricolage Grotesque for the room title and Atkinson Hyperlegible Next for controls, participant names, and status. Pair text with any color-coded state. Keep the role, share indicator, and recovery action readable with a keyboard, VoiceOver, or touch.
