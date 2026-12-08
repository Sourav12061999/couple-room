# Film-only view while watching

## Intent

While a couple watches, each app shows the service's whole web page:
Crunchyroll's header, episode list and comments sit around the film. The
person wants only the film on screen. This is part of making the watching
screen look as good as the rest of the app.

## Goals

- In playback, only the service's player shows: the picture, the subtitles
  and the service's own player buttons (subtitle and audio language, skip
  intro). Everything else on the page is hidden, and the rest of the viewing
  area is black.
- Works on Mac and Android, for Crunchyroll, YouTube, Prime Video, Netflix
  and the sample film, from one shared piece of code.
- The page comes back whenever the person is needed on it: signing in, a
  page the service wandered to, Prime Video's title page before its own play
  button is pressed, or a dialog the service opens (an age check, "still
  watching?").
- A "Show page" button in the playback bar shows the whole page on demand
  (to pick the next episode from the service's list, say), and "Hide page"
  goes back. Moving on to another title goes back to the film by itself.
- While the film is opening, a dark "Getting the film ready" veil covers
  the page for up to 8 seconds, so the page doesn't flash before the player
  takes over. Not on Prime Video, where the person has to press play on the
  page.

## Non-goals

- Replacing the service's own player buttons with ours. Subtitles and audio
  tracks are the service's, so its buttons stay.
- Browsing and the shared screen while choosing: unchanged.
- Players nested two frames deep: none of the services does this today.

## Approaches

- **A, chosen: reshape the page from inside.** The player bridge, already
  injected into every frame, finds the player box, lifts it out to fill the
  view and hides the rest. One shared change, testable in a real browser.
  Risk: it finds the player by shape, so a redesign could fool it; "Show
  page" is the fallback.
- B: zoom the app's web view onto the player's rectangle. Separate Mac and
  Android code, breaks when the page scrolls or shifts.
- C: a hand-written selector per service. Precise on day one, but
  unverifiable here and silently broken by any redesign.

## Design

In the bridge, only the top frame changes the page:

- **The player box.** For a video in the page itself: the largest ancestor of
  the film's video no more than 1.5 times its width and height, which takes
  in the subtitle and button layers that sit beside the video. For a film in
  an embedded frame (Crunchyroll's player): the frame itself. A frame
  reports up to its parent when it holds a film; the parent accepts that only
  from the service's own hosts. The largest candidate wins, and it must cover
  at least a tenth of the view, so an ad's small player never does.
- **Showing it.** Attributes mark the box and its ancestors, and one injected
  style sheet does the rest. Everything outside the box is hidden with
  `visibility` and nothing is removed or moved, so the page is restored by
  taking the attributes away. The box is fixed to the view. A frame, or a box
  that already fills the view, is sized to the view and reflows. Any other box
  keeps the size the page gave it and is scaled to fit, centred, so the
  service's own layout inside it is untouched. Ancestors that would trap a
  fixed element (transform, filter, containment) are neutralised.
- **When.** In watch mode, on the title's own page (one of the service's
  watch addresses), unless the app asked for the page, a sign-in page is
  showing, the service is in its own full screen, or one of its dialogs is
  on show outside the box. A password field counts as a dialog, and so is
  reported even before the film exists; a dialog off screen, hidden, inert
  or inside something hidden doesn't count. While the box stays in the page,
  drawn and holding the film, it is kept, so the choice doesn't flicker; if
  the page moves it, its ancestors are marked again. A frame that says it no
  longer holds a film keeps the view for 3 seconds, long enough to start a
  new player. Its natural size is measured again when the view changes size.
- **Style policy.** The style sheet is a constructed one adopted by the
  document, which a page's content security policy doesn't block; a style
  element is the fallback. If the box still isn't fixed after writing it, the
  page is left as it is until the next page.
- **Telling the app.** The top frame posts `{t:'view', player, dialog}` when
  that changes and with every page report. The app sends
  `{op:'view', page:true|false}`, and repeats it on each new page while the
  page is shown.

In the apps, `ProviderBrowser` (browser.ts and ProviderBrowser.swift) keeps
`playerShown`, `pageShown` and when the current page started opening, and
answers `veiled(now)`. The playback bar gains "Show page" / "Hide page" while
there is a player to hide. The stage shows the veil, with the existing banners
above it.

## Left to the builder

The veil's look follows the room's existing curtain: night background, the
rings, display type. Exact copy is settled in the code.
