import { commandScript, ProviderBrowser, type BrowserPort } from '../../src/core/browser.ts';
import { providerById } from '../../src/core/providers.ts';

const youtube = providerById('youtube')!;
const netflix = providerById('netflix')!;
const sample = providerById('sample')!;
const prime = providerById('prime')!;
const watchUrl = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';

class FakePort implements BrowserPort {
  loads: string[] = [];
  scripts: string[] = [];
  backs = 0;
  load(url: string) { this.loads.push(url); }
  evaluate(js: string) { this.scripts.push(js); }
  goBack() { this.backs += 1; }
  sent(command: object) { return this.scripts.filter((js) => js === commandScript(command)).length; }
}

function setup(platform: 'android' | 'mac' = 'android') {
  const clock = { now: 1_000 };
  const browser = new ProviderBrowser({ platform, apiBase: 'https://rooms.example', now: () => clock.now });
  const port = new FakePort();
  return { browser, port, clock };
}

const video = (fields: Record<string, unknown> = {}) => JSON.stringify({
  t: 'video', frame: 'main', positionMs: 0, durationMs: 600_000, paused: true, waiting: false,
  ended: false, muted: false, rate: 1, ad: false, ready: true, ...fields,
});
const page = (url: string, title = 'A title') => JSON.stringify({ t: 'page', url, title });

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test('browser extrapolates position while playing', () => {
  const { browser, port, clock } = setup();
  browser.open(youtube, watchUrl, 'watch');
  browser.attach(port);
  browser.receive(video({ positionMs: 10_000, paused: false }), clock.now);
  expect(browser.positionMs()).toBe(10_000);
  expect(browser.isPlaying()).toBe(true);
  clock.now += 500;
  expect(browser.positionMs()).toBe(10_500);
  browser.receive(video({ positionMs: 12_000, paused: true }), clock.now);
  clock.now += 2_000;
  expect(browser.positionMs()).toBe(12_000);
  expect(browser.isPlaying()).toBe(false);
  browser.receive(video({ positionMs: 12_000, paused: false, waiting: true }), clock.now);
  expect(browser.isPlaying()).toBe(false);
});

test('browser reloads the watch url after signin ends', () => {
  const { browser, port, clock } = setup();
  const signins: boolean[] = [];
  browser.onSignin = (active) => signins.push(active);
  browser.open(youtube, watchUrl, 'watch');
  browser.attach(port);
  browser.receive(page('https://accounts.google.com/signin/v2'), clock.now);
  browser.receive(JSON.stringify({ t: 'signin', active: true }), clock.now);
  expect(browser.signin).toBe(true);
  expect(browser.interruption()).toBe('signin');
  browser.receive(page('https://m.youtube.com/'), clock.now);
  browser.receive(JSON.stringify({ t: 'signin', active: false }), clock.now);
  expect(signins).toEqual([true, false]);
  expect(port.loads).toEqual([watchUrl]);
  expect(browser.interruption()).toBeNull();
});

test('load opens the title in watch mode and resolves once its video is ready', async () => {
  const { browser, port, clock } = setup();
  browser.open(sample, 'https://rooms.example/sample/', 'browse');
  browser.attach(port);
  const target = 'https://rooms.example/sample/watch/sync-test';
  let loaded: boolean | null = null;
  void browser.load(target).then((ok) => { loaded = ok; });
  expect(port.loads).toEqual([target]);
  expect(port.sent({ op: 'mode', mode: 'watch' })).toBe(1);
  browser.receive(video({ ready: true }), clock.now);
  await Promise.resolve();
  expect(loaded).toBeNull();
  browser.receive(page(target, 'Sync test'), clock.now);
  browser.receive(video({ ready: true, durationMs: 90_000 }), clock.now);
  await Promise.resolve();
  expect(loaded).toBe(true);
  expect(browser.durationMs()).toBe(90_000);
});

test('load keeps the page when the chooser already started that title', async () => {
  const { browser, port, clock } = setup();
  browser.open(youtube, 'https://m.youtube.com/', 'browse');
  browser.attach(port);
  browser.receive(page(`${watchUrl}&t=42s#comments`), clock.now);
  browser.receive(video({ positionMs: 42_000 }), clock.now);
  await expect(browser.load(`${watchUrl}&t=42s`)).resolves.toBe(true);
  expect(port.loads).toEqual([]);
  expect(browser.mode).toBe('watch');
});

test('started reaches the room only while browsing, and page actions only while watching', () => {
  const { browser, port, clock } = setup();
  const started: unknown[] = [];
  const actions: unknown[] = [];
  browser.onStarted = (title) => started.push(title);
  browser.onUserAction = (action) => actions.push(action);
  browser.open(youtube, 'https://m.youtube.com/', 'browse');
  browser.attach(port);
  browser.receive(page(watchUrl), clock.now);
  const start = JSON.stringify({ t: 'started', url: watchUrl, title: 'Video', positionMs: 1_000, durationMs: 200_000 });
  const pause = JSON.stringify({ t: 'user', op: 'pause', positionMs: 3_000 });
  browser.receive(start, clock.now);
  browser.receive(pause, clock.now);
  browser.setMode('watch');
  browser.receive(start, clock.now);
  browser.receive(pause, clock.now);
  expect(started).toEqual([{ url: watchUrl, title: 'Video', positionMs: 1_000, durationMs: 200_000 }]);
  expect(actions).toEqual([{ op: 'pause', positionMs: 3_000 }]);
});

test('a different service asks for a fresh web view', () => {
  const { browser, port } = setup('mac');
  browser.open(youtube, 'https://www.youtube.com/', 'browse');
  const first = browser.session;
  browser.attach(port);
  browser.open(youtube, watchUrl, 'browse');
  expect(browser.session).toBe(first);
  expect(port.loads).toEqual([watchUrl]);
  browser.open(netflix, 'https://www.netflix.com/browse', 'browse');
  expect(browser.session).toBe(first + 1);
  expect(browser.initialUrl).toBe('https://www.netflix.com/browse');
  browser.play();
  expect(port.scripts.some((js) => js === commandScript({ op: 'play' }))).toBe(false);
  expect(browser.setupScript).toBe(`window.__coupleRoomSetup = ${JSON.stringify({ provider: 'netflix', mode: 'browse', watch: netflix.watch, selectOnPlay: false, hosts: ['netflix.com'], signin: [] })};`);
  browser.close();
  expect(browser.provider).toBeNull();
});

test('seek resolves when the player reaches the target', async () => {
  const { browser, port, clock } = setup();
  browser.open(youtube, watchUrl, 'watch');
  browser.attach(port);
  let done: boolean | null = null;
  void browser.seek(20_000).then((ok) => { done = ok; });
  expect(port.sent({ op: 'seek', ms: 20_000 })).toBe(1);
  browser.receive(video({ positionMs: 5_000 }), clock.now);
  await Promise.resolve();
  expect(done).toBeNull();
  browser.receive(video({ positionMs: 20_100 }), clock.now);
  await Promise.resolve();
  expect(done).toBe(true);
});

test('the main video is the longest one in any frame, and ads interrupt it', () => {
  const { browser, port, clock } = setup();
  browser.open(youtube, watchUrl, 'watch');
  browser.attach(port);
  browser.receive(video({ frame: 'trailer', durationMs: 30_000 }), clock.now);
  browser.receive(video({ frame: 'player', durationMs: 600_000, ad: true }), clock.now);
  expect(browser.durationMs()).toBe(600_000);
  expect(browser.interruption()).toBe('ad');
  browser.receive(JSON.stringify({ t: 'gone', frame: 'player' }), clock.now);
  expect(browser.durationMs()).toBe(30_000);
  expect(browser.interruption()).toBeNull();
  expect(browser.canPlay('netflix')).toBe(false);
  expect(browser.canPlay('youtube')).toBe(true);
});

test('setup tells the bridge the service’s own sites and sign-in steps', () => {
  const { browser } = setup();
  browser.open(prime, 'https://www.primevideo.com/', 'browse');
  expect(browser.setupScript).toContain('"hosts":["primevideo.com","amazon.com"');
  expect(browser.setupScript).toContain('"signin":["^/ap/"]');
  browser.open(sample, 'https://rooms.example/sample/', 'browse');
  expect(browser.setupScript).toContain('"hosts":[]');
  expect(browser.setupScript).toContain('"signin":[]');
});

test('the sign-in sheet’s private mode never chooses or controls anything', () => {
  const { browser, port, clock } = setup();
  const started: unknown[] = [];
  const actions: unknown[] = [];
  browser.onStarted = (title) => started.push(title);
  browser.onUserAction = (action) => actions.push(action);
  browser.open(youtube, watchUrl, 'private');
  browser.attach(port);
  expect(browser.setupScript).toContain('"mode":"private"');
  browser.receive(page(watchUrl), clock.now);
  browser.receive(JSON.stringify({ t: 'started', url: watchUrl, title: 'Video', positionMs: 0, durationMs: 200_000 }), clock.now);
  browser.receive(JSON.stringify({ t: 'user', op: 'pause', positionMs: 0 }), clock.now);
  expect(started).toEqual([]);
  expect(actions).toEqual([]);
});

test('only the top frame reports pages and sign-in, and only the service’s own frames report videos and choices', () => {
  const { browser, port, clock } = setup();
  const started: unknown[] = [];
  browser.onStarted = (title) => started.push(title);
  browser.open(youtube, 'https://m.youtube.com/', 'browse');
  browser.attach(port);
  const top = { mainFrame: true, origin: 'https://m.youtube.com' };
  const adFrame = { mainFrame: false, origin: 'https://ads.example' };
  const playerFrame = { mainFrame: false, origin: 'https://www.youtube.com' };
  browser.receive(page(watchUrl), clock.now, top);
  browser.receive(page('https://evil.example/'), clock.now, playerFrame);
  expect(browser.url).toBe(watchUrl);
  browser.receive(JSON.stringify({ t: 'signin', active: true }), clock.now, playerFrame);
  expect(browser.signin).toBe(false);
  browser.receive(JSON.stringify({ t: 'signin', active: true }), clock.now, top);
  browser.receive(JSON.stringify({ t: 'signin', active: false }), clock.now, adFrame);
  expect(browser.signin).toBe(true);
  browser.receive(JSON.stringify({ t: 'signin', active: false }), clock.now, top);
  const start = JSON.stringify({ t: 'started', url: watchUrl, title: 'Video', positionMs: 0, durationMs: 200_000 });
  browser.receive(video(), clock.now, adFrame);
  browser.receive(start, clock.now, adFrame);
  expect(browser.video).toBeNull();
  expect(started).toEqual([]);
  browser.receive(video(), clock.now, playerFrame);
  browser.receive(start, clock.now, playerFrame);
  expect(browser.video).not.toBeNull();
  expect(started).toHaveLength(1);
});

test('a choice has to be the title on the page', () => {
  const { browser, port, clock } = setup();
  const started: unknown[] = [];
  browser.onStarted = (title) => started.push(title);
  browser.open(youtube, 'https://m.youtube.com/', 'browse');
  browser.attach(port);
  browser.receive(page('https://m.youtube.com/'), clock.now);
  const start = JSON.stringify({ t: 'started', url: watchUrl, title: 'Video', positionMs: 0, durationMs: 200_000 });
  browser.receive(start, clock.now);
  expect(started).toEqual([]);
  browser.receive(page(watchUrl), clock.now);
  browser.receive(start, clock.now);
  expect(started).toHaveLength(1);
});

test('the sample’s frames are on the room’s own server', () => {
  const { browser, port, clock } = setup();
  browser.open(sample, 'https://rooms.example/sample/', 'browse');
  browser.attach(port);
  browser.receive(video(), clock.now, { mainFrame: false, origin: 'https://elsewhere.example' });
  expect(browser.video).toBeNull();
  browser.receive(video(), clock.now, { mainFrame: false, origin: 'https://rooms.example' });
  expect(browser.video).not.toBeNull();
});

test('a title the service moves on to while watching is passed on, once', () => {
  const { browser, port, clock } = setup();
  const moved: unknown[] = [];
  browser.onMovedOn = (title) => moved.push(title);
  browser.open(youtube, watchUrl, 'watch');
  browser.attach(port);
  void browser.load(watchUrl);
  browser.receive(page('https://www.youtube.com/watch?v=aaaaaaaaaaa'), clock.now);
  expect(moved).toEqual([]);
  browser.receive(page(watchUrl), clock.now);
  const next = 'https://www.youtube.com/watch?v=9bZkp7q19f0';
  browser.receive(page(next, 'Next one'), clock.now);
  browser.receive(page(next, 'Next one - YouTube'), clock.now);
  browser.receive(page('https://www.youtube.com/'), clock.now);
  expect(moved).toEqual([{ url: next, title: 'Next one' }]);
});

test('a page away from the title offers the way back', () => {
  const { browser, port, clock } = setup();
  browser.open(youtube, watchUrl, 'watch');
  browser.attach(port);
  void browser.load(watchUrl);
  browser.receive(page(watchUrl), clock.now);
  expect(browser.awayFromTitle).toBe(false);
  browser.receive(page('https://www.youtube.com/'), clock.now);
  expect(browser.awayFromTitle).toBe(true);
  browser.receive(JSON.stringify({ t: 'signin', active: true }), clock.now);
  expect(browser.awayFromTitle).toBe(false);
  browser.receive(JSON.stringify({ t: 'signin', active: false }), clock.now);
  port.loads = [];
  browser.receive(page('https://www.youtube.com/feed/you'), clock.now);
  browser.returnToTitle();
  expect(port.loads).toEqual([watchUrl]);
});

// The film alone: the bridge shows only the player while watching.

const view = (player: boolean, dialog = false) => JSON.stringify({ t: 'view', player, dialog });

test('whether the film is shown alone is heard from the top frame only', () => {
  const { browser, port, clock } = setup();
  browser.open(youtube, watchUrl, 'watch');
  browser.attach(port);
  browser.receive(view(true), clock.now, { mainFrame: false, origin: 'https://www.youtube.com' });
  expect(browser.playerShown).toBe(false);
  browser.receive(view(true), clock.now);
  expect(browser.playerShown).toBe(true);
  expect(browser.canShowPage).toBe(true);
  browser.receive(view(false, true), clock.now);
  expect(browser.playerShown).toBe(false);
  expect(browser.serviceDialog).toBe(true);
  expect(browser.canShowPage).toBe(false);
});

test('Show page asks for the whole page, again on each new page, and Hide page returns to the film', () => {
  const { browser, port, clock } = setup();
  browser.open(youtube, watchUrl, 'watch');
  browser.attach(port);
  browser.receive(view(true), clock.now);
  browser.showPage(true);
  expect(browser.pageShown).toBe(true);
  expect(port.sent({ op: 'view', page: true })).toBe(1);
  browser.receive(view(false), clock.now);
  expect(browser.canShowPage).toBe(true);
  browser.receive(page(watchUrl), clock.now);
  expect(port.sent({ op: 'view', page: true })).toBe(2);
  browser.showPage(false);
  expect(browser.pageShown).toBe(false);
  expect(port.sent({ op: 'view', page: false })).toBe(1);
  browser.receive(page(watchUrl), clock.now);
  expect(port.sent({ op: 'view', page: true })).toBe(2);
});

test('another title, or leaving the film, goes back to the film alone', async () => {
  const { browser, port, clock } = setup();
  browser.open(youtube, watchUrl, 'watch');
  browser.attach(port);
  browser.showPage(true);
  void browser.load('https://www.youtube.com/watch?v=aaaaaaaaaaa');
  expect(browser.pageShown).toBe(false);
  expect(port.sent({ op: 'view', page: false })).toBe(1);
  browser.showPage(true);
  browser.setMode('browse');
  expect(browser.pageShown).toBe(false);
  expect(port.sent({ op: 'view', page: false })).toBe(2);
  expect(browser.canShowPage).toBe(false);
  void clock;
});

test('the page is veiled while the film opens, for 8 seconds at most', () => {
  const { browser, port, clock } = setup();
  browser.open(youtube, watchUrl, 'watch');
  browser.attach(port);
  expect(browser.veiled(clock.now)).toBe(true);
  expect(browser.veiled(clock.now + 7_999)).toBe(true);
  expect(browser.veiled(clock.now + 8_000)).toBe(false);
  browser.receive(view(true), clock.now);
  expect(browser.veiled(clock.now)).toBe(false);
  clock.now += 20_000;
  browser.receive(view(false), clock.now);
  expect(browser.veiled(clock.now)).toBe(false);
  browser.navigated({ url: watchUrl, canGoBack: true, loading: true });
  expect(browser.veiled(clock.now)).toBe(true);
});

test('the veil lifts whenever the person is needed on the page', () => {
  const { browser, port, clock } = setup();
  browser.open(youtube, watchUrl, 'watch');
  browser.attach(port);
  browser.receive(view(false, true), clock.now);
  expect(browser.veiled(clock.now)).toBe(false);
  browser.receive(view(false), clock.now);
  browser.receive(JSON.stringify({ t: 'signin', active: true }), clock.now);
  expect(browser.veiled(clock.now)).toBe(false);
  browser.receive(JSON.stringify({ t: 'signin', active: false }), clock.now);
  browser.showPage(true);
  expect(browser.veiled(clock.now)).toBe(false);
  browser.showPage(false);
  browser.receive(page('https://www.youtube.com/'), clock.now);
  expect(browser.awayFromTitle).toBe(true);
  expect(browser.veiled(clock.now)).toBe(false);
});

test('a new page loading covers the film again until its player is shown alone', () => {
  const { browser, port, clock } = setup();
  browser.open(youtube, watchUrl, 'watch');
  browser.attach(port);
  browser.receive(view(true), clock.now);
  clock.now += 20_000;
  browser.navigated({ url: watchUrl, canGoBack: true, loading: true });
  expect(browser.playerShown).toBe(false);
  expect(browser.canShowPage).toBe(false);
  expect(browser.veiled(clock.now)).toBe(true);
  browser.receive(view(true, true), clock.now);
  clock.now += 20_000;
  browser.returnToTitle();
  expect(browser.playerShown).toBe(false);
  expect(browser.serviceDialog).toBe(false);
  expect(browser.veiled(clock.now)).toBe(true);
});

test('moving on to a title already on the page covers it until the film is alone', () => {
  const { browser, port, clock } = setup();
  const next = 'https://www.youtube.com/watch?v=aaaaaaaaaaa';
  browser.open(youtube, watchUrl, 'watch');
  browser.attach(port);
  browser.receive(view(true), clock.now);
  browser.showPage(true);
  browser.receive(view(false), clock.now);
  clock.now += 20_000;
  browser.receive(page(next), clock.now);
  void browser.load(next);
  expect(port.loads).toEqual([]);
  expect(browser.pageShown).toBe(false);
  expect(browser.veiled(clock.now)).toBe(true);
});

test('Back to the film goes back to the film alone', () => {
  const { browser, port, clock } = setup();
  browser.open(youtube, watchUrl, 'watch');
  browser.attach(port);
  browser.receive(view(true), clock.now);
  browser.showPage(true);
  browser.receive(page('https://www.youtube.com/'), clock.now);
  expect(browser.awayFromTitle).toBe(true);
  browser.returnToTitle();
  expect(port.loads).toEqual([watchUrl]);
  expect(browser.pageShown).toBe(false);
  expect(port.sent({ op: 'view', page: false })).toBe(1);
});

test('no veil while browsing, or where the film starts with the service’s own play button', () => {
  const { browser, port, clock } = setup();
  browser.open(youtube, 'https://m.youtube.com/', 'browse');
  browser.attach(port);
  expect(browser.veiled(clock.now)).toBe(false);
  const primed = setup();
  primed.browser.open(prime, 'https://www.primevideo.com/detail/0ABCDEFGHI', 'watch');
  expect(primed.browser.veiled(primed.clock.now)).toBe(false);
});
