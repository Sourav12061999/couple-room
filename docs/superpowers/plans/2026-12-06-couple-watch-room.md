# Couple watch room implementation plan

> **For agentic workers:** Use superpowers:executing-plans for integration and the test-first cycle for each independently testable component.

**Goal** — Build and verify the Mac and iPad core on the Cloudflare runtime with a test video licensed for playback. Keep all four subscription integrations as release acceptance requirements.

**Architecture** — A SwiftUI client handles capture and playback on each device. A Worker authenticates users and resolves one-to-one membership in D1. One Durable Object per pair owns the room timeline, socket signaling, and browsing-to-playback transition.

**Tech stack** — SwiftUI, AVFoundation, ScreenCaptureKit, ReplayKit, WebRTC, TypeScript, Workers, D1, Durable Objects, Cloudflare Email Sending and Realtime TURN.

**Spec** — `docs/superpowers/specs/2026-12-06-couple-watch-room-design.md`

## Global constraints

- Support Mac and iPad in the core, with a platform-neutral API for future Windows, Android, and iPhone clients.
- Each person verifies a separate email and has at most one partner. Discovery and live sharing have one controller.
- Only authorize loading the chosen video after the browsing share stops. Each device plays the source directly.
- Derive availability from each player’s provider response. Netflix, Disney+, Prime Video, and Crunchyroll require approved integration access and mixed-device testing before release.
- Run builds and tests headlessly. Screen capture acceptance requires a user-operated device test.

## Review focus

- Concurrent accepts must leave each person with at most one partner. Cover with a D1 transaction test.
- A delayed share authorization or stop acknowledgment must never overlap playback. Cover with a room transition test.
- Reordered readiness reports after a seek or reconnect must never resume an old timeline. Cover with a generation test.
- A lost connection or stall must pause the room and preserve an intentional pause. Cover with lease and player-state tests.
- A provider denying access for either viewer must leave both waiting and let the lead choose a new title. Cover with a region denial test.

## Tasks

1. **Accounts and pairing** — Implement `worker/accounts.ts` and `migrations/0001_accounts.sql`. Test OTP replay, attempt limits, recipient authorization, and simultaneous acceptances. Export `accountRoute`, `getSession`, and `getPair` for the Worker gateway.
2. **Room and protocol** — Implement `worker/room-state.ts`, `worker/room.ts`, and `worker/index.ts`. Test the one-controller rule, two-device stop barrier, room clock, readiness, region denial, buffering, stale revisions, and reconnection. Exercise the API and two sockets in the Cloudflare runtime.
3. **Native clients** — Implement `apple/Sources` and the XcodeGen project. Test clock estimation and snapshot application before connecting to the room. Bind the sign-in, invitation, browsing, player, and chat views to the API. Build both targets without launching them.
4. **Media** — Integrate native WebRTC and the Apple capture APIs behind `RoomMedia`. Verify both platform SDKs compile and confirm the room waits for the sender and receiver stop acknowledgments. Keep the test video and all subscription availability in the same catalog and player contract.
5. **Cloudflare configuration and handoff** — Configure D1 migrations, the SQLite room class, a short-lived TURN credential endpoint, email delivery, and the fixture. Run the full Worker suite and both Apple builds. Document credentials and hands-on checks for the user’s devices.

## Verification

Run `bun test` for behavior and `npm run test:cloudflare` for API and WebSocket integration. Generate the Xcode project with `xcodegen generate --spec apple/project.yml`. Build the `CoupleRoom-Mac` and `CoupleRoom-iPad` schemes with signing disabled for local checks.
