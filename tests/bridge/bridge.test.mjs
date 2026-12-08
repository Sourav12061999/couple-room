// Runs providers/bridge.js in headless Chromium against small stand-in pages:
// the same script the Mac and Android apps inject into each service's site.
// BRIDGE_BROWSER=webkit runs them in Playwright's WebKit instead, the engine
// of the Mac app's web view.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium, webkit } from 'playwright-core';
import { startServers } from './server.mjs';

const bridge = readFileSync(new URL('../../providers/bridge.js', import.meta.url), 'utf8');
const executablePath = process.env.BRIDGE_CHROMIUM
  ?? join(homedir(), 'Library/Caches/ms-playwright/chromium_headless_shell-1187/chrome-mac/headless_shell');

let browser;
let servers;

before(async () => {
  servers = await startServers();
  browser = process.env.BRIDGE_BROWSER === 'webkit'
    ? await webkit.launch()
    : await chromium.launch({ executablePath, args: ['--autoplay-policy=no-user-gesture-required'] });
});

after(async () => {
  await browser?.close();
  await servers?.close();
});

// Opens a page with the bridge injected into every frame, as the apps do.
async function open(path, setup, { viewport } = {}) {
  const context = await browser.newContext(viewport ? { viewport } : {});
  const messages = [];
  await context.exposeBinding('__nativePost', (_source, text) => { messages.push(JSON.parse(text)); });
  const config = { provider: 'test', mode: 'browse', watch: ['^/watch/', '^/netflix/watch/', '^/yt/watch', '^/frame/watch/', '^/player/watch/', '^/framed/watch/', '^/short/watch/', '^/late/watch/', '^/drawer/watch/', '^/gate/watch/', '^/strict/watch/'], selectOnPlay: false, ...setup };
  await context.addInitScript({
    content: `window.__coupleRoomSetup = ${JSON.stringify(config)};
      window.coupleRoomNative = { postMessage: (text) => window.__nativePost(text) };
      ${bridge}`,
  });
  const page = await context.newPage();
  await page.goto(servers.origin + path);
  const command = (cmd) => page.evaluate((value) => window.__coupleRoom.command(value), cmd);
  const waitFor = async (predicate, timeout = 8_000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const found = messages.find(predicate);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`No matching bridge message. Last: ${JSON.stringify(messages.slice(-4))}`);
  };
  const latestVideo = () => [...messages].reverse().find((message) => message.t === 'video');
  const latestView = () => [...messages].reverse().find((message) => message.t === 'view');
  // Waits until the newest view report matches, as the view can change back and forth.
  const waitForView = async (predicate, timeout = 8_000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const view = latestView();
      if (view && predicate(view)) return view;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error(`The view never matched. Last: ${JSON.stringify(latestView())}`);
  };
  return { page, messages, command, waitFor, waitForView, latestVideo, close: () => context.close() };
}

const nearly = (value, target, tolerance = 500) => Math.abs(value - target) <= tolerance;

test('reports SPA navigation and title', async () => {
  const session = await open('/browse');
  try {
    await session.waitFor((m) => m.t === 'page' && m.url.endsWith('/browse') && m.title === 'Test film');
    await session.page.evaluate(() => history.pushState({}, '', '/watch/abc'));
    await session.waitFor((m) => m.t === 'page' && m.url.endsWith('/watch/abc'));
  } finally {
    await session.close();
  }
});

test('started fires once on a watch page and pauses in browse mode', async () => {
  const session = await open('/watch/abc');
  try {
    const started = await session.waitFor((m) => m.t === 'started');
    assert.ok(started.positionMs >= 0);
    assert.ok(started.url.endsWith('/watch/abc'));
    assert.ok(nearly(started.durationMs, 60_000, 1_000));
    await session.page.waitForFunction(() => document.getElementById('v').paused);
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(session.messages.filter((m) => m.t === 'started').length, 1);
  } finally {
    await session.close();
  }
});

test('trailer on a non-watch page does not start', async () => {
  const session = await open('/browse');
  try {
    await session.page.waitForFunction(() => document.getElementById('v').currentTime > 0.3);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    assert.equal(session.messages.some((m) => m.t === 'started'), false);
  } finally {
    await session.close();
  }
});

test('commands play, pause and seek a video in a cross-origin iframe', async () => {
  const session = await open('/frame/watch/1', { mode: 'watch' });
  try {
    await session.waitFor((m) => m.t === 'video' && m.ready);
    await session.command({ op: 'seek', ms: 20_000 });
    await session.waitFor((m) => m.t === 'video' && nearly(m.positionMs, 20_000) && m.paused);
    await session.command({ op: 'play' });
    await session.waitFor((m) => m.t === 'video' && !m.paused && m.positionMs > 20_200);
    await session.command({ op: 'pause' });
    await session.waitFor((m) => m.t === 'video' && m.paused && m.positionMs > 20_200);
  } finally {
    await session.close();
  }
});

test('netflix seeks through the player API', async () => {
  const session = await open('/netflix/watch/123', { provider: 'netflix', mode: 'watch' });
  try {
    await session.waitFor((m) => m.t === 'video' && m.ready);
    await session.command({ op: 'seek', ms: 15_000 });
    await session.waitFor((m) => m.t === 'video' && nearly(m.positionMs, 15_000));
    const calls = await session.page.evaluate(() => ({ seeks: window.__seeks, direct: window.__directWrites }));
    assert.deepEqual(calls.seeks, [15_000]);
    assert.equal(calls.direct, 0);
  } finally {
    await session.close();
  }
});

test('ad defers seek until the ad ends', async () => {
  const session = await open('/yt/watch', { provider: 'youtube', mode: 'watch' });
  try {
    await session.waitFor((m) => m.t === 'video' && m.ready);
    await session.page.evaluate(() => document.getElementById('player').classList.add('ad-showing'));
    await session.waitFor((m) => m.t === 'video' && m.ad);
    await session.command({ op: 'seek', ms: 10_000 });
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.ok(session.latestVideo().positionMs < 2_000);
    await session.page.evaluate(() => document.getElementById('player').classList.remove('ad-showing'));
    await session.waitFor((m) => m.t === 'video' && !m.ad && nearly(m.positionMs, 10_000));
  } finally {
    await session.close();
  }
});

test('user pause in watch mode is reported', async () => {
  const session = await open('/watch/abc', { mode: 'watch' });
  try {
    await session.waitFor((m) => m.t === 'video' && m.ready);
    await session.command({ op: 'play' });
    await session.waitFor((m) => m.t === 'video' && !m.paused);
    await new Promise((resolve) => setTimeout(resolve, 1_700));
    await session.page.click('#pause');
    const action = await session.waitFor((m) => m.t === 'user');
    assert.equal(action.op, 'pause');
    assert.ok(action.positionMs > 0);
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(session.messages.filter((m) => m.t === 'user').length, 1);
  } finally {
    await session.close();
  }
});

test('autoplay in watch mode is held, not reported as a user play', async () => {
  const session = await open('/watch/abc', { mode: 'watch' });
  try {
    await session.waitFor((m) => m.t === 'video' && m.ready);
    await session.page.waitForFunction(() => document.getElementById('v').paused);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    assert.ok(session.latestVideo().paused);
    assert.equal(session.messages.some((m) => m.t === 'user' || m.t === 'started'), false);
  } finally {
    await session.close();
  }
});

test('repeating the current mode keeps a playing video playing', async () => {
  const session = await open('/watch/abc', { mode: 'watch' });
  try {
    await session.waitFor((m) => m.t === 'video' && m.ready);
    await session.command({ op: 'play' });
    await session.waitFor((m) => m.t === 'video' && !m.paused);
    await session.command({ op: 'mode', mode: 'watch' });
    await new Promise((resolve) => setTimeout(resolve, 700));
    assert.equal(session.latestVideo().paused, false);
    assert.equal(await session.page.evaluate(() => document.getElementById('v').paused), false);
  } finally {
    await session.close();
  }
});

test('a trailer on a choose-on-play detail page is not taken for the film', async () => {
  const session = await open('/watch/abc', { mode: 'watch', selectOnPlay: true });
  try {
    await session.page.waitForFunction(() => document.getElementById('v').readyState >= 2);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    assert.equal(session.messages.some((m) => m.t === 'video'), false);
  } finally {
    await session.close();
  }
});

test('password field reports signin', async () => {
  const session = await open('/login');
  try {
    await session.waitFor((m) => m.t === 'signin' && m.active === true);
  } finally {
    await session.close();
  }
});

test('an ad playing in the film’s own video reports where the film is, not the ad', async () => {
  const session = await open('/yt/watch', { provider: 'youtube', mode: 'watch' });
  try {
    await session.waitFor((m) => m.t === 'video' && m.ready);
    await session.command({ op: 'seek', ms: 20_000 });
    await session.waitFor((m) => m.t === 'video' && m.ready && nearly(m.positionMs, 20_000));
    await session.page.evaluate(() => {
      document.getElementById('player').classList.add('ad-showing');
      document.getElementById('v').currentTime = 3;
    });
    await new Promise((resolve) => setTimeout(resolve, 700));
    const during = session.latestVideo();
    assert.equal(during.ad, true);
    assert.equal(during.ready, false);
    assert.ok(nearly(during.positionMs, 20_000), `position during the ad: ${during.positionMs}`);
    assert.ok(nearly(during.durationMs, 60_000, 1_000), `length during the ad: ${during.durationMs}`);
    await session.page.evaluate(() => {
      document.getElementById('player').classList.remove('ad-showing');
      document.getElementById('v').currentTime = 20;
    });
    await session.waitFor((m) => m.t === 'video' && !m.ad && m.ready && nearly(m.positionMs, 20_000));
  } finally {
    await session.close();
  }
});

test('signing in lasts through a code page with no password field, and ends a moment after', async () => {
  const session = await open('/login', { provider: 'prime', hosts: ['127.0.0.1'], signin: ['^/ap/'] });
  try {
    await session.waitFor((m) => m.t === 'signin' && m.active === true);
    await session.page.goto(`${servers.origin}/ap/mfa`);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    assert.equal(session.messages.some((m) => m.t === 'signin' && m.active === false), false);
    await session.page.goto(`${servers.origin}/watch/abc`);
    const left = Date.now();
    await session.waitFor((m) => m.t === 'signin' && m.active === false);
    assert.ok(Date.now() - left >= 1_200, 'sign-in ends only once the page has settled');
  } finally {
    await session.close();
  }
});

test('a page off the service’s own sites counts as signing in', async () => {
  const session = await open('/watch/abc', { provider: 'youtube', hosts: ['youtube.com'] });
  try {
    await session.waitFor((m) => m.t === 'signin' && m.active === true);
  } finally {
    await session.close();
  }
});

// The film alone: while watching, only the player's box shows.

const box = (page, selector) => page.evaluate((query) => {
  const rect = document.querySelector(query).getBoundingClientRect();
  return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
}, selector);
const visibility = (page, selector) => page.evaluate((query) => getComputedStyle(document.querySelector(query)).visibility, selector);
const sameBox = (actual, expected, tolerance = 1.5) => ['x', 'y', 'width', 'height']
  .every((key) => Math.abs(actual[key] - expected[key]) <= tolerance);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('watching shows only the player, scaled to fit and centred, with its subtitles and buttons', async () => {
  const session = await open('/player/watch/1', { mode: 'watch' }, { viewport: { width: 1280, height: 800 } });
  try {
    await session.waitForView((view) => view.player === true);
    const shown = await box(session.page, '#wrap');
    assert.ok(sameBox(shown, { x: 0, y: 40, width: 1280, height: 720 }), `player box: ${JSON.stringify(shown)}`);
    for (const kept of ['#wrap', '#v', '#captions', '#controls']) assert.equal(await visibility(session.page, kept), 'visible', kept);
    for (const hidden of ['#header', '#title', '#comments', '#sidebar']) assert.equal(await visibility(session.page, hidden), 'hidden', hidden);
    assert.equal(await session.page.evaluate(() => !!document.elementFromPoint(640, 400).closest('#player')), true);
  } finally {
    await session.close();
  }
});

test('Show page brings the whole page back, Hide page returns to the film, and browsing restores it', async () => {
  const session = await open('/player/watch/1', { mode: 'watch' }, { viewport: { width: 1280, height: 800 } });
  try {
    await session.waitForView((view) => view.player === true);
    await session.command({ op: 'view', page: true });
    await session.waitForView((view) => view.player === false);
    assert.equal(await visibility(session.page, '#header'), 'visible');
    const natural = await box(session.page, '#wrap');
    assert.ok(sameBox(natural, { x: 24, y: 80, width: 640, height: 360 }), `page box: ${JSON.stringify(natural)}`);
    await session.command({ op: 'view', page: false });
    await session.waitForView((view) => view.player === true);
    assert.ok(sameBox(await box(session.page, '#wrap'), { x: 0, y: 40, width: 1280, height: 720 }));
    await session.command({ op: 'mode', mode: 'browse' });
    await session.waitForView((view) => view.player === false);
    assert.equal(await visibility(session.page, '#header'), 'visible');
    assert.ok(sameBox(await box(session.page, '#wrap'), natural));
    assert.equal(await session.page.evaluate(() => document.querySelectorAll('[data-couple-room-stage], [data-couple-room-path]').length), 0);
  } finally {
    await session.close();
  }
});

test('browsing never hides the page', async () => {
  const session = await open('/player/watch/1');
  try {
    await session.page.waitForFunction(() => document.getElementById('v').readyState >= 2);
    await pause(1_000);
    assert.equal(session.messages.some((m) => m.t === 'view' && m.player), false);
    assert.equal(await visibility(session.page, '#header'), 'visible');
  } finally {
    await session.close();
  }
});

test('a film in an embedded frame fills the view, keeps the frame’s subtitles, and an ad’s small player never takes over', async () => {
  const session = await open('/framed/watch/1', { mode: 'watch', hosts: ['127.0.0.1', 'localhost'] }, { viewport: { width: 1280, height: 720 } });
  try {
    await session.waitForView((view) => view.player === true);
    const shown = await box(session.page, '#player');
    assert.ok(sameBox(shown, { x: 0, y: 0, width: 1280, height: 720 }), `frame box: ${JSON.stringify(shown)}`);
    for (const hidden of ['#header', '#comments', '#ad']) assert.equal(await visibility(session.page, hidden), 'hidden', hidden);
    const inside = session.page.frames().find((frame) => frame.url().endsWith('/player-frame'));
    await inside.waitForFunction(() => document.getElementById('v').getBoundingClientRect().width === 1280);
    assert.equal(await inside.evaluate(() => getComputedStyle(document.getElementById('subs')).visibility), 'visible');
  } finally {
    await session.close();
  }
});

test('a frame from outside the service’s sites can’t take over the view', async () => {
  const session = await open('/framed/watch/1', { mode: 'watch', hosts: ['127.0.0.1'] });
  try {
    await session.waitFor((m) => m.t === 'video' && m.ready);
    await pause(1_000);
    assert.equal(session.messages.some((m) => m.t === 'view' && m.player), false);
    assert.equal(await visibility(session.page, '#header'), 'visible');
  } finally {
    await session.close();
  }
});

test('a service dialog outside the player brings the page back until it closes, and a closed menu doesn’t', async () => {
  const session = await open('/player/watch/1', { mode: 'watch' });
  try {
    await session.waitForView((view) => view.player === true);
    await session.page.evaluate(() => { document.getElementById('notice').style.display = 'block'; });
    await session.waitForView((view) => view.player === false && view.dialog === true);
    assert.equal(await visibility(session.page, '#notice'), 'visible');
    assert.equal(await visibility(session.page, '#header'), 'visible');
    await session.page.evaluate(() => { document.getElementById('notice').style.display = 'none'; });
    await session.waitForView((view) => view.player === true && view.dialog === false);
  } finally {
    await session.close();
  }
});

test('a trailer on a choose-on-play page leaves the page as it is', async () => {
  const session = await open('/player/watch/1', { mode: 'watch', selectOnPlay: true });
  try {
    await session.page.waitForFunction(() => document.getElementById('v').readyState >= 2);
    await pause(1_000);
    assert.equal(session.messages.some((m) => m.t === 'view' && m.player), false);
    assert.equal(await visibility(session.page, '#header'), 'visible');
  } finally {
    await session.close();
  }
});

test('the title row below the player stays hidden, even when the player is most of the page', async () => {
  const session = await open('/short/watch/1', { mode: 'watch' }, { viewport: { width: 1280, height: 720 } });
  try {
    await session.waitForView((view) => view.player === true);
    assert.equal(await visibility(session.page, '#title'), 'hidden');
    assert.ok(sameBox(await box(session.page, '#wrap'), { x: 0, y: 0, width: 1280, height: 720 }));
  } finally {
    await session.close();
  }
});

test('content that arrives below the player after the film is found ends up hidden', async () => {
  const session = await open('/late/watch/1', { mode: 'watch' }, { viewport: { width: 1280, height: 720 } });
  try {
    await session.waitForView((view) => view.player === true);
    await session.page.waitForSelector('#title');
    await session.page.waitForFunction(() => getComputedStyle(document.getElementById('title')).visibility === 'hidden', null, { timeout: 4_000 });
    assert.ok(sameBox(await box(session.page, '#wrap'), { x: 0, y: 0, width: 1280, height: 720 }));
  } finally {
    await session.close();
  }
});

test('a page away from the title is left whole, even with a long video playing on it', async () => {
  const session = await open('/player/browse', { mode: 'watch' });
  try {
    await session.page.waitForFunction(() => document.getElementById('v').readyState >= 2);
    await pause(1_000);
    assert.equal(session.messages.some((m) => m.t === 'view' && m.player), false);
    assert.equal(await visibility(session.page, '#header'), 'visible');
  } finally {
    await session.close();
  }
});

test('when the page hides its player, the page comes back at once rather than a black screen', async () => {
  const session = await open('/player/watch/1', { mode: 'watch' });
  try {
    await session.waitForView((view) => view.player === true);
    // Straight away: the box is looked at again only after a second.
    await session.page.evaluate(() => { document.querySelector('.layout').style.display = 'none'; });
    await session.waitForView((view) => view.player === false, 400);
    assert.equal(await visibility(session.page, '#header'), 'visible');
  } finally {
    await session.close();
  }
});

test('a film frame that reloads keeps the film on show while its new player starts', async () => {
  const session = await open('/framed/watch/1', { mode: 'watch', hosts: ['127.0.0.1', 'localhost'] });
  try {
    await session.waitForView((view) => view.player === true);
    const before = session.messages.length;
    await session.page.evaluate(() => { const frame = document.getElementById('player'); frame.src = frame.src; });
    for (const wait of [150, 400, 800]) {
      await pause(wait);
      assert.equal(await visibility(session.page, '#header'), 'hidden', `the page showed ${wait} ms into the reload`);
    }
    await pause(1_000);
    assert.equal(session.messages.slice(before).some((m) => m.t === 'view' && !m.player), false);
  } finally {
    await session.close();
  }
});

test('a sign-in prompt over the film brings the page back and reports signing in', async () => {
  const session = await open('/player/watch/1', { mode: 'watch' });
  try {
    await session.waitForView((view) => view.player === true);
    await session.page.evaluate(() => {
      const prompt = document.createElement('div');
      prompt.style.cssText = 'position:fixed;left:30%;top:30%;width:400px;height:200px;background:#fff';
      prompt.innerHTML = '<p>Your session ended</p><input type="password" id="password">';
      document.body.appendChild(prompt);
    });
    await session.waitForView((view) => view.player === false);
    await session.waitFor((m) => m.t === 'signin' && m.active === true);
    assert.equal(await visibility(session.page, '#password'), 'visible');
  } finally {
    await session.close();
  }
});

test('a closed drawer parked off screen and a closed modal don’t keep the page on show', async () => {
  const session = await open('/drawer/watch/1', { mode: 'watch' });
  try {
    await session.waitForView((view) => view.player === true);
    assert.equal(await visibility(session.page, '#title'), 'hidden');
  } finally {
    await session.close();
  }
});

test('a dialog that comes before the film is reported, so the app can show it', async () => {
  const session = await open('/gate/watch/1', { mode: 'watch' });
  try {
    await session.waitForView((view) => view.player === false && view.dialog === true);
  } finally {
    await session.close();
  }
});

test('the film shows alone under a strict style policy', async () => {
  const session = await open('/strict/watch/1', { mode: 'watch' }, { viewport: { width: 1280, height: 720 } });
  try {
    await session.waitForView((view) => view.player === true);
    assert.equal(await visibility(session.page, '#title'), 'hidden');
    assert.ok(sameBox(await box(session.page, '#wrap'), { x: 0, y: 0, width: 1280, height: 720 }));
  } finally {
    await session.close();
  }
});

test('a player box the page moves under a transformed container still fills the view', async () => {
  const session = await open('/player/watch/1', { mode: 'watch' }, { viewport: { width: 1280, height: 800 } });
  try {
    await session.waitForView((view) => view.player === true);
    await session.page.evaluate(() => {
      const holder = document.createElement('div');
      holder.style.cssText = 'transform:translate(500px,500px);width:640px';
      document.body.appendChild(holder);
      holder.appendChild(document.getElementById('wrap'));
      holder.insertAdjacentHTML('beforeend', '<h2>Up next</h2>');
    });
    await session.page.waitForFunction(() => {
      const rect = document.getElementById('wrap').getBoundingClientRect();
      return Math.abs(rect.x) <= 1.5 && Math.abs(rect.y - 40) <= 1.5 && Math.abs(rect.width - 1280) <= 1.5;
    }, null, { timeout: 1_500 });
  } finally {
    await session.close();
  }
});
