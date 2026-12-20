import React, { act } from 'react';
import { Text, TextInput } from 'react-native';
import ReactTestRenderer, { type ReactTestInstance, type ReactTestRenderer as Renderer } from 'react-test-renderer';
import { AccountStore, type SecureStore } from '../../src/core/account-store.ts';
import { WatchApi, type HttpFetch } from '../../src/core/api.ts';
import { ProviderBrowser } from '../../src/core/browser.ts';
import { DeviceMemory } from '../../src/core/device-memory.ts';
import type { Account, IceServer, MediaSignal, RoomCommand, RoomSnapshot, RoomUser, ShareState, Timeline, WatchItem } from '../../src/core/protocol.ts';
import { RoomSession, type MediaPort, type PlaybackPort, type SocketLike } from '../../src/core/room-session.ts';
import { WebRtcMedia } from '../../src/native/webrtc-media.ts';
import { RoomScreen } from '../../src/ui/RoomScreen.tsx';
import { SignInScreen } from '../../src/ui/SignInScreen.tsx';

const me: RoomUser = { id: 'a', email: 'alex@example.com' };
const partner: RoomUser = { id: 'b', email: 'blake@example.com' };
const base = 'https://rooms.example';
const film: WatchItem = { id: 'youtube:abcdefghijk', provider: 'youtube', title: 'A long film', url: 'https://www.youtube.com/watch?v=abcdefghijk', durationMs: 90_000 };
const allServices = [
  { id: 'netflix', name: 'Netflix' }, { id: 'youtube', name: 'YouTube' }, { id: 'crunchyroll', name: 'Crunchyroll' },
  { id: 'prime', name: 'Prime Video' }, { id: 'sample', name: 'Sample film' },
];

class MemoryStore implements SecureStore {
  values = new Map<string, string>();
  async read(key: string) { return this.values.get(key) ?? null; }
  async write(key: string, value: string) { this.values.set(key, value); }
  async remove(key: string) { this.values.delete(key); }
}

class FakeSocket implements SocketLike {
  sent: Record<string, unknown>[] = [];
  onmessage: ((text: string) => void) | null = null;
  onclose: (() => void) | null = null;
  send(text: string) { this.sent.push(JSON.parse(text)); }
  close() {}
  deliver(event: object) { this.onmessage?.(JSON.stringify(event)); }
  of(type: string) { return this.sent.filter((entry) => entry.type === type); }
}

class FakeMedia implements MediaPort {
  connected = false;
  microphoneEnabled = false;
  screenShareActive = false;
  onSignal?: (signal: MediaSignal) => void;
  onConnected?: () => void;
  onShareEnded?: () => void;
  onError?: (message: string) => void;
  onConnectionLost?: () => void;
  async connect(_servers: IceServer[], _initiator: boolean) {}
  async receive() {}
  async startScreenShare() {}
  async stopScreenShare() {}
  unpublishScreenShare() {}
  async setMicrophoneEnabled() {}
  setScreenShareHidden() {}
  detachRemoteVideo() {}
  async disconnect() {}
}

class FakePlayback implements PlaybackPort {
  displayMs = 0;
  onReport?: (command: RoomCommand) => void;
  apply() {}
  sample() {}
  reset() {}
}

// Restoring enters the room, which is `room` when given.
function accountStore(routes: Record<string, unknown>, token?: string, room?: RoomSession) {
  const store = new MemoryStore();
  if (token) store.values.set(`session:${base}`, token);
  const fetchImpl: HttpFetch = async (url, init) => {
    const key = `${init?.method ?? 'GET'} ${new URL(url).pathname}`;
    const body = routes[key] ?? { error: `missing ${key}` };
    return { status: key in routes ? 200 : 404, text: async () => JSON.stringify(body) };
  };
  return new AccountStore({
    api: new WatchApi(base, fetchImpl), store, showDebugCode: true, newId: () => 'device-12345678',
    createRoom: () => { if (!room) throw new Error('not used'); return room; },
  });
}

function snap(overrides: Partial<Omit<RoomSnapshot, 'share' | 'timeline'>> & { share?: Partial<ShareState>; timeline?: Partial<Timeline> } = {}): RoomSnapshot {
  const { share, timeline, ...rest } = overrides;
  return {
    revision: 1, generation: 1, mediaGeneration: 1, members: [me, partner], leaderId: me.id, phase: 'lobby', provider: null,
    item: null, messages: [], devices: {},
    players: { a: { online: true, status: 'idle' }, b: { online: true, status: 'idle' } },
    ...rest,
    share: { id: 0, status: 'off', acknowledged: [], hidden: false, ...share },
    timeline: { positionMs: 0, anchorMs: 0, playing: false, intent: false, ...timeline },
  };
}

const sessions: RoomSession[] = [];
const renderers: Renderer[] = [];

function roomIn(room: RoomSnapshot, { solo = false, services = allServices, titles = (_url: URL): unknown => ({ titles: [], nextCursor: null }) } = {}) {
  const sockets: FakeSocket[] = [];
  const fetchImpl: HttpFetch = async (url) => {
    const path = new URL(url).pathname;
    const body = path === '/v1/room/relay' ? { iceServers: [{ urls: ['stun:stun.example:3478'] }] }
      : path === '/v1/catalog' ? { providers: services }
      : path.startsWith('/v1/titles') ? titles(new URL(url))
      : { error: 'missing' };
    return { status: 200, text: async () => JSON.stringify(body) };
  };
  const browser = new ProviderBrowser({ platform: 'android', apiBase: base, now: () => Date.now() });
  const session = new RoomSession({
    api: new WatchApi(base, fetchImpl), token: 'token-1', pairId: solo ? null : 'pair-1', me, partner: solo ? null : partner,
    deviceId: 'device-12345678', instanceId: 'instance-12345678', platform: 'android',
    openSocket: () => { const socket = new FakeSocket(); sockets.push(socket); return socket; },
    media: new FakeMedia(), playback: new FakePlayback(), browser, now: () => Date.now(), memory: new DeviceMemory(new MemoryStore()),
    timers: { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) },
  });
  sessions.push(session);
  session.open();
  sockets[0].deliver({ type: 'state', room, serverTime: Date.now() });
  return { session, socket: sockets[0], browser };
}

async function render(element: React.ReactElement) {
  let renderer!: Renderer;
  await act(async () => { renderer = ReactTestRenderer.create(element); });
  // The catalog arrives.
  await act(async () => { await jest.advanceTimersByTimeAsync(0); });
  renderers.push(renderer);
  return renderer.root;
}

function screen(session: RoomSession, store?: AccountStore) {
  return <RoomScreen room={session} media={new WebRtcMedia()} apiBase={base} store={store} account={store?.account} />;
}

function texts(root: ReactTestInstance): string[] {
  return root.findAllByType(Text).map((node) => [node.props.children].flat(Infinity).filter((part) => typeof part === 'string' || typeof part === 'number').join(''));
}

function buttons(root: ReactTestInstance, label: string) {
  return root.findAll((node) => typeof node.type !== 'string' && node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === label);
}

function press(root: ReactTestInstance, label: string) {
  const [button] = buttons(root, label);
  if (!button) throw new Error(`No button labelled ${label}. Buttons: ${root.findAll((node) => typeof node.type !== 'string' && node.props.accessibilityRole === 'button').map((node) => node.props.accessibilityLabel).join(', ')}`);
  return act(async () => { await button.props.onPress(); });
}

function field(root: ReactTestInstance, label: string) {
  return root.findAllByType(TextInput).find((node) => node.props.accessibilityLabel === label);
}

function webViews(root: ReactTestInstance) {
  return root.findAll((node) => typeof node.type === 'string' && node.props.testID === 'couple-web-view');
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => {
  act(() => { for (const renderer of renderers.splice(0)) renderer.unmount(); });
  for (const session of sessions.splice(0)) session.close();
  jest.useRealTimers();
});

test('sign-in shows the code step after sendCode', async () => {
  const store = accountStore({ 'POST /v1/auth/code': { sent: true, debugCode: '246810' } });
  const root = await render(<SignInScreen store={store} />);
  expect(field(root, 'Six-digit code')).toBeUndefined();

  await act(async () => { field(root, 'Email address')!.props.onChangeText('alex@example.com'); });
  await press(root, 'Send sign-in code');

  expect(texts(root)).toContain('Enter the code sent to alex@example.com.');
  expect(field(root, 'Six-digit code')).toBeDefined();
  expect(texts(root)).toContain('Local test code 246810');
  expect(field(root, 'Email address')).toBeUndefined();
});

test('the lobby shows the four services, the sample when offered, and games to come', async () => {
  const { session } = roomIn(snap());
  const root = await render(screen(session));
  expect(texts(root)).toContain('Alex & Blake');
  expect(texts(root)).toContain('Blake is here');
  expect(texts(root)).toContain('What are we watching tonight?');
  for (const name of ['YouTube', 'Crunchyroll', 'Prime Video', 'Sample film']) {
    expect(buttons(root, `${name}, Choose together`)).not.toHaveLength(0);
  }
  expect(buttons(root, 'Netflix, On Mac for now')).not.toHaveLength(0);
  expect(texts(root)).toContain('Try it without a subscription');
  expect(texts(root)).toContain('Games for two');
  expect(texts(root)).toContain('Coming soon');
  expect(webViews(root)).toHaveLength(0);

  const { session: hosted } = roomIn(snap(), { services: allServices.filter(({ id }) => id !== 'sample') });
  const hostedRoot = await render(screen(hosted));
  expect(buttons(hostedRoot, 'YouTube, Choose together')).not.toHaveLength(0);
  expect(buttons(hostedRoot, 'Sample film, Choose together')).toHaveLength(0);
  expect(texts(hostedRoot)).not.toContain('Try it without a subscription');
});

test('Netflix stays visible on Android but can’t be chosen', async () => {
  const { session, socket } = roomIn(snap());
  const root = await render(screen(session));
  const [netflix] = buttons(root, 'Netflix, On Mac for now');
  expect(netflix.props.disabled).toBe(true);
  expect(texts(root)).toContain('On Mac for now');
  expect(buttons(root, 'Sign in to Netflix, privately')).toHaveLength(0);
  expect(socket.of('open')).toHaveLength(0);
});

test('tapping a service card opens it for both of you', async () => {
  const { session, socket } = roomIn(snap());
  const root = await render(screen(session));
  await press(root, 'YouTube, Choose together');
  expect(socket.of('open')).toEqual([{ type: 'open', revision: 1, activity: 'watch', provider: 'youtube' }]);
  expect(texts(root)).toContain('Opening');
});

test('a card says why your partner’s phone can’t play it', async () => {
  const { session } = roomIn(snap({ devices: { b: { platform: 'android', providers: ['youtube', 'sample'] } } }));
  const root = await render(screen(session));
  expect(buttons(root, 'Crunchyroll, Blake can’t play this yet')).not.toHaveLength(0);
  expect(buttons(root, 'YouTube, Choose together')).not.toHaveLength(0);
});

test('a card’s private sign-in opens its own browser, never the room’s, and is never shared', async () => {
  const { session, browser } = roomIn(snap());
  const privately = jest.spyOn(session, 'setPrivateBrowsing');
  const root = await render(screen(session));
  await press(root, 'Sign in to Crunchyroll, privately');
  expect(texts(root)).toContain('Sign in to Crunchyroll');
  expect(texts(root)).toContain('Only you can see this');
  const [view] = webViews(root);
  expect(view.props.initialUrl).toBe('https://www.crunchyroll.com/');
  expect(view.props.setupScript).toContain('"mode":"private"');
  expect(browser.provider).toBeNull();
  expect(privately).toHaveBeenLastCalledWith(true);
  await press(root, 'Done');
  expect(webViews(root)).toHaveLength(0);
  expect(privately).toHaveBeenLastCalledWith(false);
});

test('YouTube plays without signing in on Android, so its card offers no sign-in', async () => {
  const { session } = roomIn(snap());
  const root = await render(screen(session));
  expect(buttons(root, 'Sign in to YouTube, privately')).toHaveLength(0);
  expect(texts(root)).toContain('Plays without signing in');
});

test('a phone that can’t play the film says why where the film would be', async () => {
  const { session } = roomIn(snap({
    phase: 'playback', provider: 'netflix', leaderId: partner.id,
    item: { ...film, provider: 'netflix', id: 'netflix:81234567', url: 'https://www.netflix.com/watch/81234567' },
    players: { a: { online: true, status: 'blocked', reason: 'unavailable' }, b: { online: true, status: 'ready' } },
    timeline: { playing: true, intent: true },
  }));
  const root = await render(screen(session));
  expect(webViews(root)).toHaveLength(0);
  expect(texts(root)).toContain('Netflix plays on Mac for now. Blake is watching.');
});

test('a follower whose page wandered off the film is offered the way back', async () => {
  const { session, browser } = roomIn(snap({ phase: 'playback', provider: 'youtube', leaderId: partner.id, item: film }));
  const root = await render(screen(session));
  await act(async () => { browser.receive(JSON.stringify({ t: 'page', url: 'https://m.youtube.com/', title: 'YouTube' }), Date.now()); });
  expect(texts(root)).toContain('You’ve left the film');
  expect(texts(root)).toContain('YouTube took you to another page.');
  const back = jest.spyOn(browser, 'returnToTitle');
  await press(root, 'Back to the film');
  expect(back).toHaveBeenCalledTimes(1);
});

test('the account sheet holds pairing, sign out and deletion', async () => {
  const paired: Account = { user: me, partner, pairId: 'pair-1', invitations: [] };
  const { session } = roomIn(snap());
  const store = accountStore({ 'GET /v1/account': paired }, 'token-1', session);
  await store.restore();
  expect(store.room).toBe(session);
  const root = await render(screen(session, store));
  await press(root, 'Account');
  expect(texts(root)).toContain('Your account');
  expect(texts(root)).toContain('alex@example.com');
  expect(texts(root)).toContain('blake@example.com');
  for (const label of ['Sign out', 'End pairing', 'Delete account']) expect(buttons(root, label)).not.toHaveLength(0);
  expect(texts(root)).not.toContain('Invite your partner');
});

test('a room of your own lets you browse alone and invite your partner', async () => {
  const single: Account = { user: me, partner: null, pairId: null, invitations: [] };
  const { session } = roomIn(snap({ members: [me], players: { a: { online: true, status: 'idle' } } }), { solo: true });
  const store = accountStore({ 'GET /v1/account': single }, 'token-1', session);
  await store.restore();
  const root = await render(screen(session, store));
  expect(texts(root)).toContain('Your room');
  expect(texts(root)).toContain('What are you watching tonight?');
  expect(buttons(root, 'YouTube, Browse')).not.toHaveLength(0);
  expect(texts(root)).toContain('Invite your partner');
  expect(buttons(root, 'Open chat')).toHaveLength(0);
});

test('the chooser browses the service under a slim bar', async () => {
  const { session, socket } = roomIn(snap({ phase: 'browsing', provider: 'youtube', share: { id: 3, status: 'live' } }));
  const root = await render(screen(session));
  const [view] = webViews(root);
  expect(view.props.initialUrl).toBe('https://m.youtube.com/');
  expect(view.props.userAgentMode).toBe('mobile');
  expect(view.props.bridgeScript).toContain('__coupleRoom');
  expect(texts(root)).toContain('YouTube');
  expect(texts(root)).toContain('Blake can see this');
  expect(texts(root)).toContain('Start any film or episode and it opens for you both.');
  expect(buttons(root, 'Go back a page')[0].props.disabled).toBe(true);

  await press(root, 'Let Blake choose');
  expect(socket.of('pass')).toHaveLength(1);
  await press(root, 'Back to services');
  expect(socket.of('return')).toHaveLength(1);
});

test('the chooser’s share pill says when it’s hidden or off', async () => {
  const { session: hidden } = roomIn(snap({ phase: 'browsing', provider: 'youtube', share: { id: 3, status: 'live', hidden: true } }));
  expect(texts(await render(screen(hidden)))).toContain('Hidden while you sign in');

  // The share starts by itself; after it fails, the chooser can try again.
  const { session: off, socket } = roomIn(snap({ phase: 'browsing', provider: 'youtube' }));
  const offRoot = await render(screen(off));
  expect(socket.of('shareStart')).toHaveLength(1);
  await act(async () => { socket.deliver({ type: 'error', error: 'Screen sharing didn’t start.' }); });
  expect(texts(offRoot)).toContain('Not sharing');
  expect(texts(offRoot)).toContain('Screen sharing didn’t start.');
  await press(offRoot, 'Share your screen with Blake again');
  expect(socket.of('shareStart')).toHaveLength(2);
});

test('the partner watches the chooser’s screen instead of browsing', async () => {
  const { session } = roomIn(snap({ phase: 'browsing', provider: 'youtube', leaderId: partner.id, share: { id: 3, status: 'live' } }));
  const root = await render(screen(session));
  expect(texts(root)).toContain('Blake is choosing on YouTube');
  expect(webViews(root)).toHaveLength(0);
  expect(root.findAll((node) => node.props.testID === 'rtc-view' || node.props.accessibilityLabel === 'Blake’s screen')).not.toHaveLength(0);

  const { session: signingIn } = roomIn(snap({ phase: 'browsing', provider: 'youtube', leaderId: partner.id, share: { id: 3, status: 'live', hidden: true } }));
  const signingInRoot = await render(screen(signingIn));
  expect(texts(signingInRoot)).toContain('Blake is signing in');
  expect(texts(signingInRoot)).toContain('Their screen stays private until they’re done.');
});

test('the share closing is a calm moment for both of you', async () => {
  const { session } = roomIn(snap({ phase: 'closingShare', provider: 'youtube', leaderId: partner.id, share: { id: 3, status: 'stopping' } }));
  const root = await render(screen(session));
  expect(texts(root)).toContain('Opening it for you both');
});

test('watching shows your own player with the room’s controls', async () => {
  const { session, socket } = roomIn(snap({ phase: 'playback', provider: 'youtube', item: film, timeline: { intent: true } }));
  const root = await render(screen(session));
  const [view] = webViews(root);
  expect(view.props.initialUrl).toBe(film.url);
  expect(view.props.setupScript).toContain('"mode":"watch"');
  expect(texts(root)).toContain('A long film');
  expect(buttons(root, 'Pause both')).not.toHaveLength(0);
  expect(buttons(root, 'Play together')).toHaveLength(0);
  expect(root.findAll((node) => node.props.testID === 'slider')).not.toHaveLength(0);

  await press(root, 'Forward 10 seconds');
  expect(socket.of('seek').at(-1)).toMatchObject({ positionMs: 10_000 });
  await press(root, 'Back to services');
  expect(socket.of('return')).toHaveLength(1);

  await press(root, 'Full screen');
  expect(texts(root)).not.toContain('A long film');
  expect(webViews(root)).toHaveLength(1);
  await press(root, 'Exit full screen');
  expect(texts(root)).toContain('A long film');

  const { session: paused } = roomIn(snap({ phase: 'playback', provider: 'youtube', item: film }));
  expect(buttons(await render(screen(paused)), 'Play together')).not.toHaveLength(0);
});

test('a title of unknown length shows the time watched only', async () => {
  const { session } = roomIn(snap({ phase: 'playback', provider: 'youtube', item: { ...film, durationMs: 0 } }));
  const root = await render(screen(session));
  expect(root.findAll((node) => node.props.testID === 'slider')).toHaveLength(0);
  expect(root.findAll((node) => node.props.accessibilityLabel === 'Shared time 0:00')).not.toHaveLength(0);
});

test('a signed-out follower is asked to sign in to join', async () => {
  const { session, browser } = roomIn(snap({ phase: 'playback', provider: 'youtube', leaderId: partner.id, item: film }));
  const root = await render(screen(session));
  await act(async () => { browser.receive(JSON.stringify({ t: 'signin', active: true }), Date.now()); });
  expect(texts(root)).toContain('Sign in to YouTube to join Blake');
});

test('a player stuck loading asks for a tap on the service’s own play', async () => {
  const { session } = roomIn(snap({
    phase: 'playback', provider: 'prime', leaderId: partner.id,
    item: { ...film, provider: 'prime', id: 'prime:B0ABCDEFGH', url: 'https://www.primevideo.com/detail/B0ABCDEFGH' },
    players: { a: { online: true, status: 'loading' }, b: { online: true, status: 'ready' } },
  }));
  const root = await render(screen(session));
  expect(texts(root)).not.toContain('Press play on your screen to join');
  await act(async () => { await jest.advanceTimersByTimeAsync(7_000); });
  expect(texts(root)).toContain('Press play on your screen to join');
});

test('the chooser’s page carries on from browsing into the film without reloading', async () => {
  const { session, socket, browser } = roomIn(snap({ phase: 'browsing', provider: 'youtube', share: { id: 3, status: 'live' } }));
  const attach = jest.spyOn(browser, 'attach');
  const root = await render(screen(session));
  expect(attach).toHaveBeenCalledTimes(1);
  const deliver = (room: RoomSnapshot) => act(async () => { socket.deliver({ type: 'state', room, serverTime: Date.now() }); });

  await deliver(snap({ revision: 2, phase: 'closingShare', provider: 'youtube', share: { id: 3, status: 'stopping' } }));
  expect(texts(root)).toContain('Opening it for you both');
  await deliver(snap({ revision: 3, generation: 2, phase: 'playback', provider: 'youtube', item: film }));
  expect(texts(root)).toContain('A long film');
  expect(webViews(root)).toHaveLength(1);
  expect(webViews(root)[0].props.initialUrl).toBe('https://m.youtube.com/');
  expect(attach).toHaveBeenCalledTimes(1);

  await deliver(snap({ revision: 4, generation: 3, phase: 'lobby' }));
  expect(webViews(root)).toHaveLength(0);
});

const shownAlone = (player: boolean) => JSON.stringify({ t: 'view', player, dialog: false });

test('while the film opens, the service’s page is veiled until the player is shown alone', async () => {
  const { session, browser } = roomIn(snap({ phase: 'playback', provider: 'youtube', leaderId: partner.id, item: film }));
  const root = await render(screen(session));
  expect(texts(root)).toContain('Getting the film ready');
  await act(async () => { browser.receive(shownAlone(true), Date.now()); });
  expect(texts(root)).not.toContain('Getting the film ready');
});

test('the veil lifts by itself if the player never shows alone', async () => {
  const { session } = roomIn(snap({ phase: 'playback', provider: 'youtube', leaderId: partner.id, item: film }));
  const root = await render(screen(session));
  expect(texts(root)).toContain('Getting the film ready');
  await act(async () => { await jest.advanceTimersByTimeAsync(9_000); });
  expect(texts(root)).not.toContain('Getting the film ready');
});

test('the veil lifts as soon as the person is asked to press play on the page', async () => {
  const { session } = roomIn(snap({
    phase: 'playback', provider: 'youtube', leaderId: partner.id, item: film,
    players: { a: { online: true, status: 'loading' }, b: { online: true, status: 'ready' } },
  }));
  const root = await render(screen(session));
  expect(texts(root)).toContain('Getting the film ready');
  await act(async () => { await jest.advanceTimersByTimeAsync(7_000); });
  expect(texts(root)).toContain('Press play on your screen to join');
  expect(texts(root)).not.toContain('Getting the film ready');
});

test('Show page and Hide page in the playback bar, once there’s a player to show alone', async () => {
  const { session, browser } = roomIn(snap({ phase: 'playback', provider: 'youtube', leaderId: partner.id, item: film }));
  const root = await render(screen(session));
  expect(buttons(root, 'Show page')).toHaveLength(0);
  await act(async () => { browser.receive(shownAlone(true), Date.now()); });
  await press(root, 'Show page');
  expect(browser.pageShown).toBe(true);
  await act(async () => { browser.receive(shownAlone(false), Date.now()); });
  await press(root, 'Hide page');
  expect(browser.pageShown).toBe(false);
});

const sampleMovie = {
  id: 'sample-sync-test', kind: 'movie', title: 'Sync test', year: 2026, overview: 'A short clip.', rating: null, genres: ['Sample'], poster: null, backdrop: null,
  services: [{ provider: 'sample', kind: 'free', url: `${base}/sample/watch/sync-test` }],
};
const sampleSeries = {
  id: 'sample-letters', kind: 'series', title: 'Letters', year: 2026, overview: 'Two episodes.', rating: null, genres: [], poster: null, backdrop: null,
  services: [{ provider: 'sample', kind: 'free', url: `${base}/sample/watch/letters-1x01` }],
};
const netflixMovie = {
  id: 'tt1', kind: 'movie', title: 'Monsoon Letters', year: 2019, overview: '', rating: 82, genres: [], poster: null, backdrop: null,
  services: [{ provider: 'netflix', kind: 'subscription', url: 'https://www.netflix.com/watch/80057281' }],
};
const episode = (number: number) => ({ number, title: `Letters, episode ${number}`, overview: '', services: [{ provider: 'sample', kind: 'free', url: `${base}/sample/watch/letters-1x0${number}` }] });
const cards = (url: URL): unknown => {
  if (url.pathname === '/v1/titles/sample-letters') {
    return { title: { ...sampleSeries, runtimeMin: null, cast: [], seasons: [{ number: 1, title: 'Season 1', episodes: [episode(1), episode(2)] }] } };
  }
  const all = [sampleMovie, sampleSeries, netflixMovie];
  if (url.pathname.startsWith('/v1/titles/')) return { title: { ...all.find(({ id }) => url.pathname.endsWith(`/${id}`)), runtimeMin: 2, cast: [], seasons: [] } };
  const query = url.searchParams.get('q');
  return { titles: query ? all.filter(({ title }) => title.toLowerCase().includes(query.toLowerCase())) : all, nextCursor: null };
};

test('the cards open from the lobby, and a movie starts for both of you', async () => {
  const { session, socket } = roomIn(snap(), { titles: cards });
  const root = await render(screen(session));
  await press(root, 'Pick a movie together');
  await act(async () => { await jest.advanceTimersByTimeAsync(0); });
  expect(texts(root)).toContain('Pick a movie together');
  expect(texts(root)).toContain('Open a title and it starts for you and Blake.');
  expect(buttons(root, 'Sync test, Movie, 2026, on Sample film')).not.toHaveLength(0);
  expect(buttons(root, 'Letters, Series, 2026, on Sample film')).not.toHaveLength(0);

  await press(root, 'Sync test, Movie, 2026, on Sample film');
  await act(async () => { await jest.advanceTimersByTimeAsync(0); });
  expect(texts(root)).toContain('Starts for you and Blake, on Sample film');
  await press(root, 'Watch Sync test together');
  expect(socket.of('choose')).toEqual([{ type: 'choose', provider: 'sample', url: `${base}/sample/watch/sync-test`, title: 'Sync test', positionMs: 0, titleId: 'sample-sync-test' }]);
});

test('a series lists its episodes, and an episode starts on its own', async () => {
  const { session, socket } = roomIn(snap(), { titles: cards });
  const root = await render(screen(session));
  await press(root, 'Pick a movie together');
  await act(async () => { await jest.advanceTimersByTimeAsync(0); });
  await press(root, 'Letters, Series, 2026, on Sample film');
  await act(async () => { await jest.advanceTimersByTimeAsync(0); });
  expect(texts(root)).toContain('Season 1');
  expect(texts(root)).toContain('Letters, episode 2');
  expect(buttons(root, 'Watch Letters together')).toHaveLength(0);
  await press(root, 'Watch Letters, episode 2, season 1 episode 2, together');
  expect(socket.of('choose')).toEqual([{ type: 'choose', provider: 'sample', url: `${base}/sample/watch/letters-1x02`, title: 'Letters, season 1 episode 2', positionMs: 0, titleId: 'sample-letters' }]);
});

test('a Netflix title says it plays on Mac for now, and nothing is sent', async () => {
  const { session, socket } = roomIn(snap(), { titles: cards });
  const root = await render(screen(session));
  await press(root, 'Pick a movie together');
  await act(async () => { await jest.advanceTimersByTimeAsync(0); });
  await press(root, 'Monsoon Letters, Movie, 2019, on Netflix');
  await act(async () => { await jest.advanceTimersByTimeAsync(0); });
  expect(texts(root)).toContain('On Mac for now');
  const [watch] = buttons(root, 'Watch Monsoon Letters together');
  expect(watch.props.accessibilityState.disabled).toBe(true);
  expect(socket.of('choose')).toHaveLength(0);
});

test('searching and narrowing ask the server again, and the way back returns to the lobby', async () => {
  const asked: string[] = [];
  const { session } = roomIn(snap(), { titles: (url) => { asked.push(url.search); return cards(url); } });
  const root = await render(screen(session));
  await press(root, 'Pick a movie together');
  await act(async () => { await jest.advanceTimersByTimeAsync(0); });
  await act(async () => { field(root, 'Search titles')!.props.onChangeText('letters'); });
  await act(async () => { await jest.advanceTimersByTimeAsync(400); });
  expect(asked.at(-1)).toBe('?q=letters');
  expect(buttons(root, 'Monsoon Letters, Movie, 2019, on Netflix')).not.toHaveLength(0);
  expect(buttons(root, 'Sync test, Movie, 2026, on Sample film')).toHaveLength(0);
  await press(root, 'Series');
  await act(async () => { await jest.advanceTimersByTimeAsync(0); });
  expect(asked.at(-1)).toBe('?q=letters&type=series');
  await press(root, 'Back to the room');
  expect(texts(root)).toContain('What are we watching tonight?');
});


const labelled = (root: ReactTestInstance, label: string) => root.findAll((node) => node.props.accessibilityLabel === label);
const pickOf = (id: string, title: string) => ({ id, title, kind: 'movie' as const, poster: null });

test('a heart on a poster picks it, and a title you both picked is a match to watch now', async () => {
  const { session, socket } = roomIn(snap(), { titles: cards });
  const root = await render(screen(session));
  await press(root, 'Pick a movie together');
  await act(async () => { await jest.advanceTimersByTimeAsync(0); });
  expect(texts(root)).toContain('Tap the heart on anything you’d watch. When you both pick the same one, it’s a match.');

  await press(root, 'Pick Sync test');
  expect(socket.of('pick')).toEqual([{ type: 'pick', id: 'sample-sync-test', title: 'Sync test', kind: 'movie', poster: null, picked: true }]);

  await act(async () => {
    socket.deliver({ type: 'state', room: snap({ revision: 2, picks: { a: [pickOf('sample-sync-test', 'Sync test')], b: [pickOf('tt1', 'Monsoon Letters'), pickOf('x', 'Other')] } }), serverTime: Date.now() });
  });
  expect(texts(root)).toContain('Blake has picked 2. Tap the heart on one of them for a match.');
  expect(buttons(root, 'Take back your pick of Sync test')).not.toHaveLength(0);
  expect(buttons(root, 'Monsoon Letters, Movie, 2019, on Netflix, your partner picked it')).not.toHaveLength(0);

  await act(async () => {
    const picks = { a: [pickOf('sample-sync-test', 'Sync test')], b: [pickOf('sample-sync-test', 'Sync test')] };
    socket.deliver({ type: 'state', room: snap({ revision: 3, picks, match: pickOf('sample-sync-test', 'Sync test') }), serverTime: Date.now() });
  });
  expect(texts(root)).toContain('It’s a match');
  expect(buttons(root, 'Sync test, Movie, 2026, on Sample film, you both picked it')).not.toHaveLength(0);
  await press(root, 'Watch now: Sync test');
  await act(async () => { await jest.advanceTimersByTimeAsync(0); });
  await press(root, 'Watch Sync test together');
  expect(socket.of('choose')).toEqual([expect.objectContaining({ title: 'Sync test', titleId: 'sample-sync-test' })]);
});

test('a service you haven’t signed in to says so, and takes you to connect it', async () => {
  const { session, socket } = roomIn(snap({ devices: { b: { platform: 'android', providers: ['prime'], connected: ['prime'] } } }), { titles: cards });
  const root = await render(screen(session));
  await press(root, 'Pick a movie together');
  await act(async () => { await jest.advanceTimersByTimeAsync(0); });
  expect(buttons(root, 'Prime Video, you haven’t connected it')).not.toHaveLength(0);
  await press(root, 'Prime Video, you haven’t connected it');
  await act(async () => { await jest.advanceTimersByTimeAsync(0); });
  expect(texts(root)).toContain('Connect your Prime Video account to watch it together.');

  await press(root, 'Connect Prime Video');
  expect(texts(root)).toContain('Your streaming services');
  expect(texts(root)).toContain('Blake has it');
  expect(texts(root)).toContain('No sign-in needed');
  await press(root, 'Connect Prime Video');
  expect(texts(root)).toContain('Sign in to Prime Video');

  await press(root, 'Done');
  expect(texts(root)).toContain('Prime Video connected. You and Blake can watch it together now.');
  expect(texts(root)).toContain('Connected just now');
  expect((socket.of('hello').at(-1) as { connected: string[] }).connected).toContain('prime');
});

test('the film ends on a rating card, your partner’s rating appears after yours, and another movie goes back to picking', async () => {
  const { session, socket } = roomIn(snap({ phase: 'playback', provider: 'youtube', item: film, finished: true, rated: ['b'], ratings: {} }), { titles: cards });
  const root = await render(screen(session));
  expect(texts(root)).toContain('A long film, done.');
  expect(texts(root)).toContain('2 min together');
  expect(texts(root)).toContain('Blake has rated it. Rate it to see theirs.');
  expect(buttons(root, 'Pause for both')).toHaveLength(0);

  const star = root.findAll((node) => typeof node.type !== 'string' && node.props.accessibilityRole === 'radio' && node.props.accessibilityLabel === '4 stars')[0];
  await act(async () => { await star.props.onPress(); });
  expect(socket.of('rate')).toEqual([{ type: 'rate', stars: 4 }]);
  await act(async () => {
    socket.deliver({ type: 'state', room: snap({ revision: 2, phase: 'playback', provider: 'youtube', item: film, finished: true, rated: ['b', 'a'], ratings: { a: 4, b: 5 } }), serverTime: Date.now() });
  });
  expect(texts(root)).toContain('Blake gave it 5 stars');

  await press(root, 'Another movie');
  expect(socket.of('return')).toHaveLength(1);
  await act(async () => { socket.deliver({ type: 'state', room: snap({ revision: 3 }), serverTime: Date.now() }); });
  await act(async () => { await jest.advanceTimersByTimeAsync(0); });
  expect(texts(root)).toContain('Pick a movie together');
});

test('a message from your partner pops up, counts on the chat button, and clears when you reply', async () => {
  const { session, socket } = roomIn(snap({ phase: 'playback', provider: 'youtube', item: film }));
  const root = await render(screen(session));
  await act(async () => {
    socket.deliver({ type: 'state', room: snap({ revision: 2, phase: 'playback', provider: 'youtube', item: film, messages: [{ id: 'm1', userId: 'b', text: 'okay you pick tonight', at: 1 }] }), serverTime: Date.now() });
  });
  expect(labelled(root, 'Blake says: okay you pick tonight')).not.toHaveLength(0);
  expect(buttons(root, 'Open chat, 1 new message')).not.toHaveLength(0);
  await act(async () => { await jest.advanceTimersByTimeAsync(5_100); });
  expect(labelled(root, 'Blake says: okay you pick tonight')).toHaveLength(0);
  expect(buttons(root, 'Open chat, 1 new message')).not.toHaveLength(0);

  await press(root, 'Open chat, 1 new message');
  expect(texts(root)).toContain('okay you pick tonight');
  expect(buttons(root, 'Close chat')).not.toHaveLength(0);
  expect(session.unread).toBe(0);
});

test('hearts go to your partner, and the ones they send float up', async () => {
  const { session, socket } = roomIn(snap({ phase: 'playback', provider: 'youtube', item: film }));
  const root = await render(screen(session));
  await press(root, 'Send Blake a heart');
  expect(socket.of('heart')).toHaveLength(1);
  expect(labelled(root, 'Blake sent a heart')).toHaveLength(0);
  await act(async () => { socket.deliver({ type: 'heart', at: 1 }); });
  expect(labelled(root, 'Blake sent a heart')).not.toHaveLength(0);
  await act(async () => { await jest.advanceTimersByTimeAsync(2_600); });
  expect(labelled(root, 'Blake sent a heart')).toHaveLength(0);
});

test('your partner arriving is announced, and notes they left are waiting on the lobby', async () => {
  const away = { a: { online: true, status: 'idle' as const }, b: { online: false, status: 'idle' as const } };
  const { session, socket } = roomIn(snap({ players: away, devices: { b: { platform: 'android', providers: [], tz: 'Asia/Dubai' } }, messages: [{ id: 'm1', userId: 'b', text: 'stuck in a meeting', at: 1 }] }));
  const root = await render(screen(session));
  expect(texts(root)).toContain('Blake isn’t here yet');
  expect(texts(root).some((line) => line.startsWith('Blake’s time in Dubai:'))).toBe(true);
  await act(async () => { socket.deliver({ type: 'state', room: snap({ revision: 2, devices: { b: { platform: 'android', providers: [] } } }), serverTime: Date.now() }); });
  expect(labelled(root, 'Blake is in the room')).not.toHaveLength(0);
  await act(async () => { await jest.advanceTimersByTimeAsync(5_100); });
  expect(labelled(root, 'Blake is in the room')).toHaveLength(0);
});
