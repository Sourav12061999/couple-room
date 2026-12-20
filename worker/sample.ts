// The sample service: a tiny streaming site served by this Worker, so a couple
// can try browsing, choosing and watching together without a subscription.
// It goes through exactly the same in-app browser and player bridge as the
// real services.

export const sampleMediaPath = '/media/sync-test.mp4';

const style = `
  :root { color-scheme: dark; --night: #120b16; --velvet: #1d1322; --curtain: #3b2236; --plush: #2a1c31;
    --blush: #f4a6a0; --marquee: #e9c98f; --moonlight: #f5ede3; --mauve: #bbaeb8; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; background: radial-gradient(120% 80% at 50% -10%, var(--curtain), var(--night) 70%);
    color: var(--moonlight); font: 500 17px/1.55 Manrope, "Avenir Next", "Segoe UI", system-ui, sans-serif; }
  h1, h2 { font-family: "Bodoni Moda", Didot, "Bodoni 72", Georgia, serif; font-style: italic; font-weight: 500; margin: 0; }
  a { color: inherit; }
  a:focus-visible { outline: 2px solid var(--blush); outline-offset: 4px; border-radius: 18px; }
`;

const page = (title: string, body: string, extra = '') => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${style}${extra}</style>
</head>
<body>
${body}
</body>
</html>`;

const home = page('Sample film', `
<main>
  <h1>Sample film</h1>
  <p class="lede">A short clip for trying Couple Room without a subscription. Open it and press play, and it opens for you both.</p>
  <a class="film" href="/sample/watch/sync-test">
    <span class="poster" aria-hidden="true"><span class="lamp"></span></span>
    <span class="caption">
      <h2>Sync test</h2>
      <span class="meta">1 min 30 s, no sign-in needed</span>
    </span>
  </a>
</main>`, `
  main { max-width: 760px; margin: 0 auto; padding: 56px 28px 72px; }
  h1 { font-size: clamp(44px, 9vw, 72px); line-height: 1; color: var(--moonlight); }
  .lede { max-width: 34em; color: var(--mauve); margin: 14px 0 40px; }
  .film { display: grid; grid-template-columns: minmax(150px, 220px) 1fr; gap: 26px; align-items: end; text-decoration: none;
    padding: 18px; border-radius: 26px; background: linear-gradient(160deg, rgba(42,28,49,.85), rgba(29,19,34,.9));
    border: 1px solid rgba(233,201,143,.22); box-shadow: 0 30px 80px -40px rgba(244,166,160,.45); }
  .film:hover { border-color: rgba(233,201,143,.5); }
  .poster { position: relative; aspect-ratio: 2 / 3; border-radius: 16px; overflow: hidden;
    background: radial-gradient(70% 55% at 50% 30%, rgba(233,201,143,.55), transparent 70%), linear-gradient(180deg, var(--plush), var(--night)); }
  .lamp { position: absolute; left: 50%; top: 26%; width: 34%; aspect-ratio: 1; transform: translateX(-50%); border-radius: 50%;
    background: radial-gradient(circle, var(--marquee), rgba(233,201,143,0) 70%); }
  .caption { padding-bottom: 6px; }
  h2 { font-size: 40px; line-height: 1.05; color: var(--marquee); }
  .meta { display: block; margin-top: 8px; color: var(--mauve); font-size: 15px; }
  @media (max-width: 520px) { .film { grid-template-columns: 1fr; } .poster { aspect-ratio: 16 / 10; } }
`);

// Every sample title plays the same clip. Episodes of the sample series are
// separate watch pages, so choosing one exercises the same path as an episode
// of a real series.
export const sampleTitles: Record<string, string> = {
  'sync-test': 'Sync test',
  'letters-1x01': 'Letters, episode 1',
  'letters-1x02': 'Letters, episode 2',
};

const watchStyle = `
  body { background: #000; overflow: hidden; }
  video { position: fixed; inset: 0; width: 100vw; height: 100vh; object-fit: contain; background: #000; }
  .back { position: fixed; z-index: 1; top: 18px; left: 20px; padding: 8px 14px; border-radius: 999px; text-decoration: none;
    font-size: 15px; color: var(--moonlight); background: rgba(18,11,22,.6); }
`;

const watch = (title: string) => page(title, `
<a class="back" href="/sample/">‹ Sample film</a>
<video id="film" src="${sampleMediaPath}" controls playsinline preload="auto"></video>`, watchStyle);

const pages: Record<string, string> = {
  '/sample/': home,
  ...Object.fromEntries(Object.entries(sampleTitles).map(([slug, title]) => [`/sample/watch/${slug}`, watch(title)])),
};

export function samplePage(request: Request): Response | null {
  const html = pages[new URL(request.url).pathname];
  if (!html || (request.method !== 'GET' && request.method !== 'HEAD')) return null;
  const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'public, max-age=300' };
  return new Response(request.method === 'HEAD' ? null : html, { headers });
}
