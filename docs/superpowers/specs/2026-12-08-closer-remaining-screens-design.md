# Closer: picking together, ratings, services and alerts

Date: 2026-12-08. Builds on the title cards and palette shipped in `4ce15cd`. The look and flows come from the "Closer — Couple watch-together app screens" mockup. Android and Mac get the same features; the Worker carries them.

## Intent

Two partners who live apart choose something to watch the way they would on a couch: each says what they'd watch, a match appears when they agree, and afterwards each says what they thought. The room also tells each of them what the other has signed in to, so a title they can't both open is never a surprise.

## Goals

- **Pick together.** A heart on every poster. Picks are keyed by catalog id, so a series can be picked too. The title both of you picked most recently is the match, shown in a bar with **Watch now**. Choosing a title from the cards takes it off both lists.
- **Rate it.** When a film plays to its end the room shows an "after" card: your stars, your partner's once you have rated (never before), **Another movie** and **Watch it again**. Watching it again keeps the ratings; a new film clears them.
- **Connect services.** A screen listing each service with whether you have signed in (and whether your partner has). Signing in happens in the existing private browser. A service that plays for you is learned as connected; one that asks you to sign in is learned as not. YouTube and the sample need no account.
- **Alerts.** A message from your partner shows as a five-second peek with **Reply** and a heart back; the chat button carries an unread count; your partner arriving shows a short toast; the lobby shows notes left while you were away; hearts float up the screen.
- **Your partner's time.** The lobby shows their local time and place from the zone their device reports.
- **Fonts.** Bodoni Moda Medium Italic for titles and Manrope for everything else, bundled on Android, Mac and the website (SIL OFL licences included). They replace Cormorant Garamond and Jost.

## Non-goals and anti-goals

- No server-side accounts for services. The room never sees a password or a token; "connected" is the device's own claim.
- A partner's rating is never sent to you before you rate. The Worker redacts it per viewer, not the client.
- Hearts are never stored, never echoed to the sender, and never wake a closed app.

## Not built, on purpose

- **Camera call and a partner video panel in theatre mode.** It needs a second video transceiver on the shared WebRTC connection and the camera permission on both platforms. It cannot be exercised without a camera and two live devices, and a mistake would break the voice and screen share that work today. Full screen exists on Mac and Android; it shows the film alone.
- **Notifications while the app is closed.** They need FCM and APNs credentials this project does not have. While the app is open (or in the lobby) the alerts above work.
- **"Ring Kabir", "Add to our list" and the Home countdown** from the mockup.

## Design

**Protocol (version 2, not bumped; every field is additive and clients tolerate its absence).**

| Where | What |
| --- | --- |
| `hello` | optional `connected: string[]` and `tz` (an IANA zone) beside `platform` and `providers` |
| `pick` | `{id, title, kind, poster, picked}`; lobby only; at most 40 per person; ids match `^[A-Za-z0-9_.:-]{1,40}$` |
| `choose` | optional `titleId`, which clears that pick for both |
| `rate` | `{stars: 1..5}`; only once the film has finished |
| `heart` | relayed to the partner's sockets, throttled to one per 400 ms, never stored |
| state | `picks` (per member), `match`, `finished`, `ratings` (yours, and your partner's only after you rate), `rated` (who has rated) |

`finished` is set by an accepted `ended` report (one that arrives within 1.5 s of the end) and cleared by a seek, by playing again from the end, and by a new film or going back to the lobby; the last two also clear the ratings. `publicRoom(room, viewerId)` builds the per-viewer state, so `publish()` sends each socket its own copy.

**Matching.** A match is a title both partners have picked. If there are several, it is the one the first member of the room picked most recently.

**Alerts.** `lastRead` per pair is kept on the device (`DeviceMemory` on Mac, `device-memory.ts` on Android). The first state of a visit counts the partner's messages after it as notes; later states compare message ids.

**Connected services.** Persisted on the device and re-sent in `hello` when it changes. A partner whose device has not said what it has connected (an older build) is assumed to have every service it can play.

## Approaches considered

1. **Picks keyed by provider and URL.** Simple, but a series has no single URL, and the two services can address one film differently. Rejected.
2. **Picks keyed by catalog id (chosen).** Same on both devices, works for series, and `choose` can carry the id to clear it.
3. **A separate "wishlist" service in D1.** Survives rooms and weeks, but needs a schema and sync for no stated need. Left for later.

## Testing

Worker: `bun test tests/*.test.ts` (picks, match, ratings redaction, hello, limits) and the runtime integration test (two sockets pick the same title, a heart reaches only the partner). Android: jest for the session logic and the screens. Mac: `swift test` covers picks, partner time, device memory, message alerts and the new fields; the SwiftUI screens are compiled by `xcodebuild` for macOS and iPad but not driven by UI tests. Nothing here has been run on a device with a partner.
