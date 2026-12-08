# Watch together on real services

## Why

Couple Room exists so two people in a relationship can have a movie night from two places. Until now the room could only play one built-in test clip, and the streaming services were placeholder names. This change makes the core promise real: open the app, pick a service, one of you chooses while the other watches over your shoulder, and the film plays for both of you in sync, each on your own account.

## What people see

1. **Home is the room.** After sign-in the app opens straight onto the room's lobby. There is no separate "Go to our room" step.
2. **Service cards.** The lobby shows Netflix, YouTube, Crunchyroll and Prime Video. Disney+ Hotstar is left out for now. When the server has test media enabled, a quieter "Sample film" card appears, so a couple can try the whole flow without a subscription. A "Games for two" card marked "Coming soon" shows where games will go.
3. **One chooser.** Whoever taps a card becomes the chooser. The service opens inside the app for them. Their partner sees that browsing live as a shared screen, with the line "Alex is choosing on Netflix". Only the chooser can browse. They can go back to the services or hand the choice to their partner with "Let Blake choose".
4. **Choosing is pressing play.** When the chooser starts any film, episode or video on the service, Couple Room takes that as the choice. The share ends, and the title opens on both devices.
5. **Your own accounts.** Each person watches in their own in-app browser, signed in to their own account. Sign-in happens inside the app and is remembered. The chooser's screen is hidden from their partner while a sign-in page is open. Each card also has a private "Sign in" link that is never shared.
6. **In sync.** Play, pause and seek from Couple Room's controls, or from the service's own controls, happen for both. If one person is signed out, buffering, or watching an ad, the other waits at the same moment.
7. **Device limits are honest.** Netflix won't play in browsers on Android phones. On Android its card stays visible, marked "On Mac for now". If one partner is on Android, the card says why it can't be chosen.

## Goals

- The flow above works end to end on Mac and Android, including a Mac and an Android phone together.
- The same player bridge runs on both platforms, from one source file.
- The sample card exercises exactly the same browse, choose, share and play pipeline as the real services, so the flow can be verified without accounts.
- The room is ready for games: the lobby is where an activity is picked, devices report what they can do, and room commands are organised so a game can add its own.

## Non-goals

- Official partner integrations, offline downloads, or any DRM workaround. We never touch the video data; each person's service plays it as normal.
- Disney+ Hotstar, iPad distribution, and building games themselves.

## Anti-goals

- Sharing someone's password or account page with their partner.
- Letting a partner make the other app open an arbitrary website.
- A pause that only happens on one screen.

## Constraints

- No service offers an embeddable, controllable player. Couple Room opens each service's website in an embedded browser, as Teleparty does in a browser extension, and controls the page's video element. The services' terms don't welcome this, and their pages change. Each service's quirks live in one small, isolated part of the bridge, so they can be fixed quickly.
- Mac uses WKWebView with a Safari user agent suffix, so services pick FairPlay. Android uses the system WebView with Widevine (protected media granted) and a desktop user agent for Prime Video and Crunchyroll. Netflix is Mac-only.
- Protected video shows as black in screen captures. The share is only used while browsing, so this only affects autoplaying trailers on browse pages.
- These flows can't be tested here against real accounts. Real playback has to be checked by a person signed in to each service.

## Approaches considered

1. **In-app browser per service, with a JavaScript bridge (chosen).** Each person signs in to their own account; it works for every service that plays in a browser engine; the bridge is shared code.
2. **Hand off to each service's own app (deep links) and sync with a countdown.** There's no shared pause or seek, and the two of you drift apart. Rejected, because it breaks "in sync".
3. **Stream the chooser's screen during playback.** DRM blacks out the video, and it would mean watching one person's account. Rejected.

## How it works

### Services

`providers/providers.json` is the single list of services. For each service it gives:

- id, name and accent colour
- home URL
- allowed hosts
- watch-URL patterns
- which platforms it plays on
- whether choosing waits for the feature to play (`selectOnPlay`, used for Prime Video, where the URL doesn't change when a title starts)
- the user agent to use on Android

The Worker validates choices against this list. Both apps bundle it. The sample service is served by the Worker at `/sample/`.

### Player bridge

`providers/bridge.js` is injected at document start into every frame:

- WKUserScript on Mac, `forMainFrameOnly: false`
- `WebViewCompat.addDocumentStartJavaScript` on Android, through a small native web view of our own

It does five things:

- **Reports navigation:** page URL and title, including single-page navigation.
- **Detects sign-in:** sign-in URLs or a visible password field.
- **Finds the main video:** the largest long video, including inside frames, and reports its state four times a second.
- **Applies commands:** play, pause, seek and rate. Commands are relayed to child frames with `postMessage`. Netflix seeks through its own player API.
- **Reports user actions:** play, pause or seek that the person made on the page.

It also reports `started` when a main video begins playing on a watch page. In browse mode it then pauses that video, until the room says to play.

### Room

The room state gains the following:

- **A `lobby` phase.** Phases are now `lobby`, `browsing`, `closingShare` and `playback`.
- **`provider`,** the service being browsed or played.
- **`share.hidden`,** set while the chooser is signing in.
- **Per-member `devices`:** platform and the services that device can play.
- **A hidden `after` step,** for what happens once a share has stopped: open the chosen title, return to the lobby, or hand over the choice.
- **Titles that are web addresses.** An item is `{ id, provider, title, url, durationMs }`, and `durationMs` stays 0 until a player reports it.

The commands are:

| Command | What it does |
| --- | --- |
| `hello` | Records the device's platform and the services it can play |
| `open { activity: 'watch', provider }` | Opens a service from the lobby; the lead can also switch services |
| `select { url, title, positionMs }` | Chooses a title. It starts where the chooser's player was, so "Continue watching" resumes |
| `choose { provider, url, title, positionMs }` | Chooses a title straight from the title cards, with no browsing first. Allowed from the lobby, from browsing as the chooser, or while the chooser is away. The Worker validates the address against the provider's watch-page patterns and the device checks, then loads it for both devices exactly as `select` does. It is refused with "Your partner is choosing right now." while a partner browses, and during playback until someone goes back to the room |
| `return` | Goes back to the lobby |
| `pass` | Hands the choice to the partner, stopping the share first if needed |
| `shareHidden` | Hides or shows the chooser's screen |
| `player` | Gains `durationMs`, plus the reasons `ad` (buffering) and `signin` (blocked) |

A future game adds a phase, a state slice and its own commands, and is opened from the lobby with `open { activity: 'game', ... }`.

### Apps

The sync engine stays as it is. It keeps one local player on the shared timeline, with scheduled starts, drift seeks and rate nudges. Its native video player is replaced by a web player adapter over the bridge, so every service, the sample included, goes through the same code.

On Mac, the share crops to the browsing area with `SCStreamConfiguration.sourceRect`. Android shares the whole screen, as before.

## UI

The UI keeps the private-screening look: velvet, blush for your actions, gold only when you're together, Cormorant Garamond italic titles and Jost text.

```text
Lobby
┌──────────────────────────────────────────────────────────────┐
│ ◎◎ Couple Room                          Mic  Chat  Account ▾ │
│ Alex & Blake                                                 │
│ Blake is here                                                │
│                [A]  ◎◎  [B]   (seats glow gold together)     │
│ What are we watching tonight?                                │
│ ┌─────────┐ ┌─────────┐ ┌───────────┐ ┌───────────┐          │
│ │Netflix  │ │YouTube  │ │Crunchyroll│ │Prime Video│          │
│ │Choose   │ │Choose   │ │Choose     │ │Choose     │          │
│ │together │ │together │ │together   │ │together   │          │
│ │Sign in  │ │Sign in  │ │Sign in    │ │Sign in    │          │
│ └─────────┘ └─────────┘ └───────────┘ └───────────┘          │
│ Sample film: try it without a subscription   Games for two:  │
│                                              Coming soon     │
└──────────────────────────────────────────────────────────────┘

Chooser                              Partner
┌──────────────────────────────┐     ┌──────────────────────────────┐
│ ‹ Services  Netflix          │     │ Alex is choosing on Netflix  │
│ Blake can see this           │     │ ┌──────────────────────────┐ │
│ [Let Blake choose]           │     │ │  Alex's shared screen    │ │
│ ┌──────────────────────────┐ │     │ └──────────────────────────┘ │
│ │ Netflix (in-app browser) │ │     │       [A]  ◎◎  [B]           │
│ └──────────────────────────┘ │     └──────────────────────────────┘
│ Start any film or episode    │
│ and it opens for you both.   │
└──────────────────────────────┘

Playback (each person's own account)
┌──────────────────────────────────────────────────────────────┐
│                 Netflix player, large                        │
│ ( Pause both )  -10  +10   24:18 ━━━━━●━━━━ 1:52:06           │
│ [A]◎◎[B]   Watching together   Back to services   Full screen│
└──────────────────────────────────────────────────────────────┘
```

## Left to the builder

- Spacing and motion, within the existing theme.
- The wording of rare errors.
- How chat docks on narrow screens.
