import { WatchApi, type HttpFetch } from '../../src/core/api.ts';
import { ProviderBrowser, type BrowserPort } from '../../src/core/browser.ts';
import type { IceServer, MediaSignal, RoomCommand, RoomSnapshot, RoomUser, ShareState, Timeline, WatchItem } from '../../src/core/protocol.ts';
import { DeviceMemory } from '../../src/core/device-memory.ts';
import { RoomSession, type MediaPort, type PlaybackPort, type SocketLike } from '../../src/core/room-session.ts';
import type { TitleCard } from '../../src/core/titles.ts';

const me: RoomUser = { id: 'a', email: 'alex@example.com' };
const partner: RoomUser = { id: 'b', email: 'blake@example.com' };
const sampleUrl = 'https://rooms.example/sample/watch/sync-test';
const testItem: WatchItem = { id: 'sample:sync-test', provider: 'sample', title: 'Sync test', url: sampleUrl, durationMs: 90_000 };

type Sent = Record<string, unknown>;

class FakeSocket implements SocketLike {
  sent: Sent[] = [];
  closed = false;
  url: string;
  token: string;
  onmessage: ((text: string) => void) | null = null;
  onclose: ((closed?: { refused: boolean }) => void) | null = null;
  constructor(url: string, token: string) {
    this.url = url;
    this.token = token;
  }
  send(text: string) { this.sent.push(JSON.parse(text)); }
  close() { this.closed = true; }
  deliver(event: object) { this.onmessage?.(JSON.stringify(event)); }
  drop() { this.onclose?.(); }
  // The server turned the connection away: the room is open on another device.
  refuse() { this.onclose?.({ refused: true }); }
  of(type: string) { return this.sent.filter((entry) => entry.type === type); }
}

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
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
  calls: string[] = [];
  hidden: boolean[] = [];
  received: MediaSignal[] = [];
  servers: IceServer[] = [];
  connectImpl = () => Promise.resolve();
  startImpl = () => Promise.resolve();
  stopImpl = () => Promise.resolve();
  micImpl = async (enabled: boolean) => { this.microphoneEnabled = enabled; };
  connect(servers: IceServer[], initiator: boolean) { this.calls.push(`connect:${initiator}`); this.servers = servers; return this.connectImpl(); }
  async receive(signal: MediaSignal) { this.received.push(signal); }
  startScreenShare() { this.calls.push('start'); return this.startImpl(); }
  stopScreenShare() { this.calls.push('stop'); return this.stopImpl(); }
  unpublishScreenShare() { this.calls.push('unpublish'); }
  setMicrophoneEnabled(enabled: boolean) { this.calls.push(`mic:${enabled}`); return this.micImpl(enabled); }
  detachRemoteVideo() { this.calls.push('detach'); }
  setScreenShareHidden(hidden: boolean) { this.hidden.push(hidden); }
  async disconnect() { this.calls.push('disconnect'); }
}

class FakePort implements BrowserPort {
  loads: string[] = [];
  scripts: string[] = [];
  load(url: string) { this.loads.push(url); }
  evaluate(js: string) { this.scripts.push(js); }
  goBack() {}
}

class FakePlayback implements PlaybackPort {
  displayMs = 0;
  onReport?: (command: RoomCommand) => void;
  applied: RoomSnapshot[] = [];
  samples: [number, number][] = [];
  resets = 0;
  apply(room: RoomSnapshot) { this.applied.push(room); }
  sample(serverNow: number, localNow: number) { this.samples.push([serverNow, localNow]); }
  reset() { this.resets += 1; }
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

function setup({ solo = false, memory, timeZone }: { solo?: boolean; memory?: DeviceMemory; timeZone?: () => string } = {}) {
  const sockets: FakeSocket[] = [];
  const media = new FakeMedia();
  const playback = new FakePlayback();
  const server: { pairId: string | null } = { pairId: solo ? null : 'pair-1' };
  const fetchImpl: HttpFetch = async (url) => {
    const path = new URL(url).pathname;
    const body = path === '/v1/room/relay' ? { iceServers: [{ urls: ['stun:stun.example:3478'] }] }
      : path === '/v1/catalog' ? { providers: [{ id: 'youtube', name: 'YouTube' }, { id: 'sample', name: 'Sample film' }] }
      : path === '/v1/account' ? { user: me, partner: server.pairId ? partner : null, pairId: server.pairId, invitations: [] }
      : { error: 'missing' };
    return { status: 200, text: async () => JSON.stringify(body) };
  };
  const browser = new ProviderBrowser({ platform: 'android', apiBase: 'https://rooms.example', now: () => Date.now() });
  const port = new FakePort();
  // Mounts a fresh web view whenever the browser asks for one, as the UI does.
  let mounted = -1;
  browser.subscribe(() => {
    if (browser.provider && browser.session !== mounted) {
      mounted = browser.session;
      browser.attach(port);
    }
  });
  const session = new RoomSession({
    api: new WatchApi('https://rooms.example', fetchImpl), token: 'token-1',
    pairId: solo ? null : 'pair-1', me, partner: solo ? null : partner,
    deviceId: 'device-1234', instanceId: 'instance-1234', platform: 'android',
    openSocket: (url, token) => { const socket = new FakeSocket(url, token); sockets.push(socket); return socket; },
    media, playback, browser, now: () => Date.now(), memory, timeZone,
    timers: { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) },
  });
  return { session, sockets, media, playback, server, browser, port };
}

const browsing = (overrides: Parameters<typeof snap>[0] = {}) => snap({ phase: 'browsing', provider: 'sample', ...overrides });
const watching = (overrides: Parameters<typeof snap>[0] = {}) => snap({ phase: 'playback', provider: 'sample', item: testItem, ...overrides });

const settle = () => jest.advanceTimersByTimeAsync(0);

async function joined(room = snap(), ownsShare = false, options: Parameters<typeof setup>[0] = {}) {
  const context = setup(options);
  context.session.open();
  context.sockets[0].deliver({ type: 'state', room, serverTime: Date.now(), ownsShare });
  await settle();
  return context;
}

beforeEach(() => jest.useFakeTimers({ now: 1_000_000 }));
afterEach(() => jest.useRealTimers());

test('opens the room socket with the device, instance, and token', () => {
  const { session, sockets } = setup();
  session.open(true);
  expect(sockets[0].url).toBe('wss://rooms.example/v1/room?v=2&deviceId=device-1234&instanceId=instance-1234&takeover=1');
  expect(sockets[0].token).toBe('token-1');
  session.open();
  expect(sockets).toHaveLength(1);
});

test('status strings follow the room', async () => {
  const { session, sockets } = setup();
  expect(session.status).toBe('Connecting to your room');
  session.open();
  const deliver = (room: RoomSnapshot) => sockets[0].deliver({ type: 'state', room, serverTime: Date.now() });
  deliver(snap({ players: { a: { online: true, status: 'idle' }, b: { online: false, status: 'idle' } } }));
  expect(session.status).toBe('Blake isn’t here yet');
  deliver(snap());
  expect(session.status).toBe('Pick a service to start');
  deliver(browsing({ share: { id: 1, status: 'live' } }));
  expect(session.status).toBe('You’re choosing on Sample film');
  deliver(browsing({ leaderId: partner.id, share: { id: 1, status: 'live' } }));
  expect(session.status).toBe('Blake is choosing on Sample film');
  deliver(browsing({ leaderId: partner.id, share: { id: 1, status: 'live', hidden: true } }));
  expect(session.status).toBe('Blake is signing in');
  deliver(snap({ phase: 'closingShare', provider: 'sample' }));
  expect(session.status).toBe('Stopping screen share');
  const playback = { phase: 'playback' as const, provider: 'sample', item: testItem };
  deliver(snap({ ...playback, timeline: { playing: true, intent: true, anchorMs: Date.now() + 900 } }));
  expect(session.status).toBe('Starting together');
  deliver(snap({ ...playback, timeline: { playing: true, intent: true, anchorMs: Date.now() - 10 } }));
  expect(session.status).toBe('Watching together');
  deliver(snap({ ...playback, timeline: { intent: true } }));
  expect(session.status).toBe('Getting you both ready');
  deliver(snap({ ...playback }));
  expect(session.status).toBe('Paused');
  deliver(snap({ ...playback, players: { a: { online: true, status: 'ready' }, b: { online: true, status: 'blocked', reason: 'region' } } }));
  expect(session.status).toBe('Blake: Unavailable in this region');
  deliver(snap({ ...playback, players: { a: { online: true, status: 'blocked', reason: 'subscription' }, b: { online: true, status: 'ready' } } }));
  expect(session.status).toBe('You: Subscription required');
  deliver(snap({ ...playback, players: { a: { online: true, status: 'ready' }, b: { online: true, status: 'blocked', reason: 'signin' } } }));
  expect(session.status).toBe('Blake is signing in');
  deliver(snap({ ...playback, players: { a: { online: true, status: 'ready' }, b: { online: true, status: 'buffering', reason: 'ad' } } }));
  expect(session.status).toBe('Blake is watching an ad');

  const away = { a: { online: true, status: 'ready' as const }, b: { online: false, status: 'idle' as const } };
  deliver(snap({ ...playback, players: away, timeline: { playing: true, intent: true, anchorMs: Date.now() - 10 } }));
  expect(session.status).toBe('Watching. Blake can join any time');
  expect(session.waitingForPartner).toBe(false);
  deliver(snap({ ...playback, players: away, awaiting: ['b'], timeline: { intent: true } }));
  expect(session.status).toBe('Blake lost connection');
  expect(session.waitingForPartner).toBe(true);
});

test('a room of your own needs no partner and hands over once you pair', async () => {
  const { session, sockets, media, server } = setup({ solo: true });
  const paired = jest.fn();
  session.onPaired = paired;
  session.open();
  sockets[0].deliver({ type: 'state', room: snap({ members: [me], players: { a: { online: true, status: 'idle' } } }), serverTime: Date.now() });
  await settle();
  expect(session.solo).toBe(true);
  expect(session.partnerOnline).toBe(false);
  expect(session.status).toBe('Pick a service to start');
  expect(media.calls).not.toContain('connect:true');
  expect(media.calls).not.toContain('connect:false');

  server.pairId = 'pair-1';
  sockets[0].drop();
  await settle();
  expect(paired).toHaveBeenCalledTimes(1);
  expect(session.error).toBeNull();
  await jest.advanceTimersByTimeAsync(10_000);
  expect(sockets).toHaveLength(1);
});

test('pings every 2.5 s and feeds the clock from pongs', async () => {
  const { session, sockets, playback } = setup();
  session.open();
  const started = Date.now();
  expect(sockets[0].of('ping')).toEqual([{ type: 'ping', at: started }]);
  await jest.advanceTimersByTimeAsync(100);
  sockets[0].deliver({ type: 'pong', at: started, serverTime: started + 5_050 });
  await jest.advanceTimersByTimeAsync(2_400);
  expect(sockets[0].of('ping')).toHaveLength(2);
  const [serverNow, localNow] = playback.samples.at(-1)!;
  expect(serverNow - localNow).toBe(5_000);
});

test('drops the socket after 9 s without a pong', async () => {
  const { session, sockets } = setup();
  session.open();
  await jest.advanceTimersByTimeAsync(9_000);
  expect(sockets[0].closed).toBe(false);
  await jest.advanceTimersByTimeAsync(250);
  expect(sockets[0].closed).toBe(true);
});

// While an Android system prompt covers the app its timers stop, so no
// pings go out: the room is told to keep its place, and the silence doesn't
// count against the socket.
test('a system prompt holds the room’s place and its silence doesn’t drop the socket', async () => {
  const { session, sockets } = setup();
  session.open();
  session.holdForPrompt(true);
  expect(sockets[0].of('hold')).toEqual([{ type: 'hold', on: true }]);
  await jest.advanceTimersByTimeAsync(30_000);
  expect(sockets[0].closed).toBe(false);
  const pings = sockets[0].of('ping').length;
  session.holdForPrompt(false);
  expect(sockets[0].of('hold')).toEqual([{ type: 'hold', on: true }, { type: 'hold', on: false }]);
  // A ping goes out straight away, and the usual 9 s limit starts again.
  await jest.advanceTimersByTimeAsync(250);
  expect(sockets[0].of('ping').length).toBe(pings + 1);
  await jest.advanceTimersByTimeAsync(8_750);
  expect(sockets[0].closed).toBe(false);
  await jest.advanceTimersByTimeAsync(500);
  expect(sockets[0].closed).toBe(true);
});

test('reconnect backoff keeps trying, at most 15 s apart', async () => {
  const { session, sockets } = setup();
  session.open();
  for (const [index, wait] of [500, 1_000, 2_000, 4_000, 8_000, 15_000, 15_000].entries()) {
    sockets[index].drop();
    await jest.advanceTimersByTimeAsync(wait - 1);
    expect(sockets).toHaveLength(index + 1);
    await jest.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(index + 2);
    expect(session.error).toBe(index >= 3 ? 'Can’t reach the room. Still trying to reconnect.' : null);
  }
  expect(session.openElsewhere).toBe(false);
});

test('a room open on your other device stops trying and offers to move it here', async () => {
  const { session, sockets } = setup();
  session.open();
  sockets[0].refuse();
  await settle();
  expect(session.error).toBe('The room is open on your other device.');
  expect(session.openElsewhere).toBe(true);
  await jest.advanceTimersByTimeAsync(60_000);
  expect(sockets).toHaveLength(1);
  session.close();
  session.open(true);
  expect(sockets).toHaveLength(2);
  expect(sockets[1].url).toContain('takeover=1');
  expect(session.openElsewhere).toBe(false);
});

test('a dropped room says playback will wait', async () => {
  const { session, sockets } = await joined();
  sockets[0].drop();
  expect(session.connected).toBe(false);
  expect(session.error).toBe('Connection interrupted. Playback will wait for both of you.');
});

test('ended pair', async () => {
  const { session, sockets, server } = await joined();
  server.pairId = 'pair-2';
  sockets[0].drop();
  await settle();
  expect(session.error).toBe('Room access ended. Go back and check your partner connection.');
  await jest.advanceTimersByTimeAsync(10_000);
  expect(sockets).toHaveLength(1);
});

test('lead stops capture before acknowledging', async () => {
  const { sockets, media } = await joined(browsing({ share: { id: 3, status: 'live' } }), true);
  const stop = deferred();
  media.stopImpl = () => stop.promise;
  sockets[0].deliver({ type: 'state', room: browsing({ phase: 'closingShare', share: { id: 3, status: 'stopping' } }), serverTime: Date.now(), ownsShare: true });
  expect(media.calls).toContain('stop');
  expect(sockets[0].of('shareStopped')).toEqual([]);
  stop.resolve();
  await settle();
  expect(sockets[0].of('shareStopped')).toEqual([{ type: 'shareStopped', shareId: 3 }]);
});

test('viewer detaches and acknowledges at once', async () => {
  const { sockets, media } = await joined(browsing({ leaderId: partner.id, share: { id: 4, status: 'live' } }));
  sockets[0].deliver({ type: 'state', room: browsing({ leaderId: partner.id, phase: 'closingShare', share: { id: 4, status: 'stopping' } }), serverTime: Date.now() });
  expect(media.calls).toContain('detach');
  expect(sockets[0].of('shareStopped')).toEqual([{ type: 'shareStopped', shareId: 4 }]);
  expect(media.calls).not.toContain('stop');
});

async function sharing(startImpl?: () => Promise<void>) {
  const context = await joined(browsing({ revision: 5 }));
  context.media.connected = true;
  if (startImpl) context.media.startImpl = startImpl;
  context.session.startSharing();
  await settle();
  return context;
}

test('starts capture only when it owns a starting share and media is connected', async () => {
  const { sockets, media, session } = await sharing();
  expect(sockets[0].of('shareStart')).toEqual([{ type: 'shareStart', revision: 5 }]);
  expect(media.calls).toContain('connect:true');
  sockets[0].deliver({ type: 'state', room: browsing({ revision: 6, share: { id: 1, status: 'starting' } }), serverTime: Date.now(), ownsShare: false });
  expect(media.calls).not.toContain('start');
  sockets[0].deliver({ type: 'state', room: browsing({ revision: 6, share: { id: 1, status: 'starting' } }), serverTime: Date.now(), ownsShare: true });
  expect(media.calls.filter((call) => call === 'start')).toHaveLength(1);
  await settle();
  expect(sockets[0].of('shareLive')).toEqual([{ type: 'shareLive', shareId: 1 }]);
  expect(session.error).toBeNull();
});

test('denied capture stops the share', async () => {
  const { sockets, session } = await sharing(() => Promise.reject(new Error('Screen sharing is unavailable right now.')));
  sockets[0].deliver({ type: 'state', room: browsing({ revision: 6, share: { id: 1, status: 'starting' } }), serverTime: Date.now(), ownsShare: true });
  await settle();
  expect(session.error).toBe('Screen sharing is unavailable right now.');
  expect(sockets[0].of('shareStop')).toEqual([{ type: 'shareStop', shareId: 1 }]);
  expect(sockets[0].of('shareLive')).toEqual([]);
  sockets[0].deliver({ type: 'state', room: browsing({ revision: 7 }), serverTime: Date.now() });
  await settle();
  expect(sockets[0].of('shareStart')).toHaveLength(1);
});

test('close stops capture', async () => {
  const { session, sockets, media } = await joined();
  session.close();
  expect(media.calls).toContain('unpublish');
  expect(media.calls).toContain('disconnect');
  expect(sockets[0].closed).toBe(true);
  const sentBefore = sockets[0].sent.length;
  session.command('play');
  session.sendMessage('still here?');
  await jest.advanceTimersByTimeAsync(20_000);
  expect(sockets[0].sent.length).toBe(sentBefore);
  expect(sockets).toHaveLength(1);
});

test('denied microphone', async () => {
  const { session, media } = await joined();
  media.connected = true;
  media.micImpl = () => Promise.reject(new Error('Allow microphone access to talk in the room.'));
  session.toggleMicrophone();
  await settle();
  expect(media.calls).toContain('mic:true');
  expect(session.error).toBe('Allow microphone access to talk in the room.');
  expect(session.microphone).toBe(false);
});

test('signals for an old media generation are dropped, and the queue caps at 75', async () => {
  const context = setup();
  const connecting = deferred();
  context.media.connectImpl = () => connecting.promise;
  context.session.open();
  context.sockets[0].deliver({ type: 'state', room: snap({ mediaGeneration: 2 }), serverTime: Date.now() });
  await settle();
  context.sockets[0].deliver({ type: 'signal', mediaGeneration: 1, signal: { kind: 'ice', candidate: 'old', sdpMLineIndex: 0 } });
  for (let i = 0; i < 80; i += 1) {
    context.sockets[0].deliver({ type: 'signal', mediaGeneration: 2, signal: { kind: 'ice', candidate: `c${i}`, sdpMLineIndex: 0 } });
  }
  connecting.resolve();
  await settle();
  expect(context.media.received).toHaveLength(75);
  expect(context.media.received[0].candidate).toBe('c5');
  expect(context.media.received.some((signal) => signal.candidate === 'old')).toBe(false);
});

test('local signals carry the media generation they were created for', async () => {
  const { sockets, media } = await joined(snap({ mediaGeneration: 3 }));
  media.onSignal?.({ kind: 'offer', sdp: 'v=0' });
  expect(sockets[0].of('signal')).toEqual([{ type: 'signal', signal: { kind: 'offer', sdp: 'v=0' }, mediaGeneration: 3 }]);
});

test('media generation change disconnects media', async () => {
  const { sockets, media } = await joined();
  expect(media.calls.filter((call) => call.startsWith('connect'))).toHaveLength(1);
  sockets[0].deliver({ type: 'state', room: snap({ mediaGeneration: 2 }), serverTime: Date.now() });
  expect(media.calls).toContain('disconnect');
  await settle();
  expect(media.calls.filter((call) => call.startsWith('connect'))).toHaveLength(2);
});

test('commands carry the current revision', async () => {
  const { session, sockets } = await joined(snap({ revision: 7 }));
  session.command('play');
  session.choose({ url: sampleUrl, title: 'Sync test', positionMs: 1_500.6, durationMs: 90_000 });
  session.seek(1234.7);
  session.openService('youtube');
  session.backToServices();
  session.letPartnerChoose();
  session.sendMessage('hi');
  expect(sockets[0].sent.filter((entry) => entry.type !== 'ping' && entry.type !== 'hello')).toEqual([
    { type: 'play', revision: 7 },
    { type: 'select', revision: 7, url: sampleUrl, title: 'Sync test', positionMs: 1_501 },
    { type: 'seek', revision: 7, positionMs: 1234 },
    { type: 'open', revision: 7, activity: 'watch', provider: 'youtube' },
    { type: 'return', revision: 7 },
    { type: 'pass', revision: 7 },
    { type: 'chat', text: 'hi' },
  ]);
});

test('loads the catalog after joining', async () => {
  const { session } = await joined();
  expect(session.catalog?.providers.map((provider) => provider.id)).toEqual(['youtube', 'sample']);
});

test('hello tells the room what this device can play, once per connection', async () => {
  const { sockets } = await joined(snap(), false, { timeZone: () => 'Europe/London' });
  sockets[0].deliver({ type: 'state', room: snap({ revision: 2 }), serverTime: Date.now() });
  expect(sockets[0].of('hello')).toEqual([{
    type: 'hello', platform: 'android', providers: ['youtube', 'crunchyroll', 'prime', 'sample'], connected: ['youtube', 'sample'], tz: 'Europe/London',
  }]);
  sockets[0].drop();
  await jest.advanceTimersByTimeAsync(500);
  sockets[1].deliver({ type: 'state', room: snap(), serverTime: Date.now() });
  expect(sockets[1].of('hello')).toHaveLength(1);
});

test('the chooser’s browser opens the service, and closes back at the lobby', async () => {
  const { sockets, browser, port } = await joined(browsing({ provider: 'youtube' }));
  expect(browser.providerId).toBe('youtube');
  expect(browser.mode).toBe('browse');
  expect(browser.initialUrl).toBe('https://m.youtube.com/');
  expect(port.loads).toEqual([]);
  sockets[0].deliver({ type: 'state', room: snap({ revision: 2 }), serverTime: Date.now() });
  expect(browser.provider).toBeNull();
});

test('the partner’s browser stays closed while they watch the share, then opens the title', async () => {
  const { sockets, browser } = await joined(browsing({ leaderId: partner.id }));
  expect(browser.provider).toBeNull();
  sockets[0].deliver({ type: 'state', room: watching({ leaderId: partner.id, revision: 2 }), serverTime: Date.now() });
  expect(browser.providerId).toBe('sample');
  expect(browser.mode).toBe('watch');
  expect(browser.initialUrl).toBe(sampleUrl);
});

test('started from lead in browsing sends select with positionMs', async () => {
  const { sockets, browser } = await joined(browsing({ revision: 4 }));
  browser.receive(JSON.stringify({ t: 'page', url: sampleUrl, title: 'Sync test' }), Date.now());
  browser.receive(JSON.stringify({ t: 'started', url: sampleUrl, title: 'Sync test', positionMs: 12_345, durationMs: 90_000 }), Date.now());
  expect(sockets[0].of('select')).toEqual([{ type: 'select', revision: 4, url: sampleUrl, title: 'Sync test', positionMs: 12_345 }]);
});

test('auto share starts once when partner present', async () => {
  const away = { a: { online: true, status: 'idle' as const }, b: { online: false, status: 'idle' as const } };
  const { sockets, session } = await joined(browsing({ players: away }));
  expect(sockets[0].of('shareStart')).toEqual([]);
  sockets[0].deliver({ type: 'state', room: browsing({ revision: 2 }), serverTime: Date.now() });
  await settle();
  sockets[0].deliver({ type: 'state', room: browsing({ revision: 3 }), serverTime: Date.now() });
  await settle();
  expect(sockets[0].of('shareStart')).toEqual([{ type: 'shareStart', revision: 2 }]);
  // Stopping the share is a choice that holds until the chooser moves on.
  sockets[0].deliver({ type: 'state', room: browsing({ revision: 4, share: { id: 1, status: 'live' } }), serverTime: Date.now(), ownsShare: true });
  session.stopSharing();
  sockets[0].deliver({ type: 'state', room: browsing({ revision: 5, share: { id: 1, status: 'off' } }), serverTime: Date.now() });
  await settle();
  expect(sockets[0].of('shareStart')).toHaveLength(1);
  sockets[0].deliver({ type: 'state', room: snap({ revision: 6 }), serverTime: Date.now() });
  sockets[0].deliver({ type: 'state', room: browsing({ revision: 7, provider: 'youtube' }), serverTime: Date.now() });
  await settle();
  expect(sockets[0].of('shareStart')).toHaveLength(2);
});

test('signin hides the share', async () => {
  const { sockets, browser, media } = await joined(browsing({ share: { id: 2, status: 'live' } }), true);
  browser.receive(JSON.stringify({ t: 'signin', active: true }), Date.now());
  expect(media.hidden).toEqual([true]);
  expect(sockets[0].of('shareHidden')).toEqual([{ type: 'shareHidden', shareId: 2, hidden: true }]);
  sockets[0].deliver({ type: 'state', room: browsing({ revision: 2, share: { id: 2, status: 'live', hidden: true } }), serverTime: Date.now(), ownsShare: true });
  expect(sockets[0].of('shareHidden')).toHaveLength(1);
  browser.receive(JSON.stringify({ t: 'signin', active: false }), Date.now());
  expect(media.hidden).toEqual([true, false]);
  expect(sockets[0].of('shareHidden').at(-1)).toEqual({ type: 'shareHidden', shareId: 2, hidden: false });
});

test('user pause sends pause', async () => {
  const { sockets, browser } = await joined(watching({ revision: 9, timeline: { playing: true, intent: true } }));
  browser.receive(JSON.stringify({ t: 'user', op: 'pause', positionMs: 4_000 }), Date.now());
  browser.receive(JSON.stringify({ t: 'user', op: 'seek', positionMs: 8_000 }), Date.now());
  expect(sockets[0].sent.filter((entry) => entry.type === 'pause' || entry.type === 'seek')).toEqual([
    { type: 'pause', revision: 9 },
    { type: 'seek', revision: 9, positionMs: 8_000 },
  ]);
});

test('prepareToLeave waits for the share to clear', async () => {
  const { session, sockets, media } = await joined(browsing({ share: { id: 2, status: 'starting' } }), true);
  const leaving = session.prepareToLeave();
  await settle();
  expect(media.calls).toContain('unpublish');
  expect(sockets[0].of('shareStop')).toEqual([{ type: 'shareStop', shareId: 2 }]);
  sockets[0].deliver({ type: 'state', room: browsing({ share: { id: 2, status: 'off' } }), serverTime: Date.now() });
  await jest.advanceTimersByTimeAsync(100);
  await expect(leaving).resolves.toBe(true);
});

test('prepareToLeave gives up after 4.5 s', async () => {
  const { session } = await joined(browsing({ share: { id: 2, status: 'starting' } }), true);
  const leaving = session.prepareToLeave();
  await jest.advanceTimersByTimeAsync(4_600);
  await expect(leaving).resolves.toBe(false);
  expect(session.error).toBe('Reconnect this device to confirm that screen sharing stopped.');
});

test('player reports go to the room', async () => {
  const { sockets, playback } = await joined();
  playback.onReport?.({ type: 'player', generation: 1, status: 'ready', positionMs: 0 });
  expect(sockets[0].of('player')).toEqual([{ type: 'player', generation: 1, status: 'ready', positionMs: 0 }]);
});

const netflixItem: WatchItem = { id: 'netflix:81234567', provider: 'netflix', title: 'A film', url: 'https://www.netflix.com/watch/81234567', durationMs: 0 };

test('when the service moves on to another title, the room moves you both', async () => {
  const { sockets, browser } = await joined(watching());
  const next = 'https://rooms.example/sample/watch/second';
  browser.onMovedOn?.({ url: next, title: 'Second' });
  expect(sockets[0].of('select').at(-1)).toMatchObject({ type: 'select', url: next, title: 'Second', positionMs: 0 });
});

test('a phone that can’t play the film doesn’t open it, and says why', async () => {
  const { session, browser } = await joined(watching({
    provider: 'netflix', item: netflixItem,
    players: { a: { online: true, status: 'blocked', reason: 'unavailable' }, b: { online: true, status: 'ready' } },
    timeline: { playing: true, intent: true },
  }));
  expect(browser.provider).toBeNull();
  expect(session.status).toBe('Netflix plays on Mac for now. Blake is watching.');
});

test('a partner who can’t play the film is named, and the film plays on', async () => {
  const { session } = await joined(watching({
    provider: 'netflix', item: netflixItem, devices: { b: { platform: 'android', providers: ['youtube'] } },
    players: { a: { online: true, status: 'ready' }, b: { online: true, status: 'blocked', reason: 'unavailable' } },
    timeline: { playing: true, intent: true, anchorMs: 0 },
  }));
  expect(session.status).toBe('Watching. Blake can’t play Netflix on their phone');
});

test('the share is hidden while the private sign-in sheet is open', async () => {
  const { session, sockets, media } = await joined(browsing({ share: { id: 3, status: 'live' } }), true);
  session.setPrivateBrowsing(true);
  expect(media.hidden.at(-1)).toBe(true);
  expect(sockets[0].of('shareHidden').at(-1)).toEqual({ type: 'shareHidden', shareId: 3, hidden: true });
  session.setPrivateBrowsing(false);
  expect(media.hidden.at(-1)).toBe(false);
});


const card = (id: string, extra: Partial<TitleCard> = {}): TitleCard => ({
  id, kind: 'movie', title: `Title ${id}`, year: 2020, overview: '', rating: null, genres: [], poster: 'https://img.example/p.jpg', backdrop: null, services: [], ...extra,
});
const pickOf = (id: string) => ({ id, title: `Title ${id}`, kind: 'movie' as const, poster: null });

describe('picking, rating and hearts', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('picks a title for you both to like, and takes the pick back on the next tap', async () => {
    const { session, sockets } = await joined();
    session.togglePick(card('t1', { kind: 'series' }));
    expect(sockets[0].of('pick').at(-1)).toEqual({ type: 'pick', id: 't1', title: 'Title t1', kind: 'series', poster: 'https://img.example/p.jpg', picked: true });
    sockets[0].deliver({ type: 'state', room: snap({ revision: 2, picks: { a: [pickOf('t1')], b: [pickOf('t2')] } }), serverTime: Date.now() });
    await settle();
    expect(session.myPicks.map(({ id }) => id)).toEqual(['t1']);
    expect(session.partnerPicks.map(({ id }) => id)).toEqual(['t2']);
    expect(session.picked('t1')).toBe('mine');
    expect(session.picked('t2')).toBe('theirs');
    expect(session.picked('t3')).toBeNull();
    session.togglePick(card('t1'));
    expect(sockets[0].of('pick').at(-1)).toMatchObject({ id: 't1', picked: false });
  });

  it('shows the match, and a pick you both made', async () => {
    const { session, sockets } = await joined(snap({ picks: { a: [pickOf('t1')], b: [pickOf('t1')] }, match: pickOf('t1') }));
    expect(session.match?.id).toBe('t1');
    expect(session.picked('t1')).toBe('both');
    sockets[0].deliver({ type: 'state', room: snap({ revision: 2 }), serverTime: Date.now() });
    expect(session.match).toBeNull();
  });

  it('works with a server that sends no picks', async () => {
    const { session } = await joined();
    expect(session.myPicks).toEqual([]);
    expect(session.match).toBeNull();
    expect(session.finished).toBe(false);
  });

  it('says which title was chosen so it comes off the list', async () => {
    const { session, sockets } = await joined();
    session.chooseTitle('sample', sampleUrl, 'Sync test', 'sample-sync-test');
    expect(sockets[0].of('choose').at(-1)).toMatchObject({ provider: 'sample', title: 'Sync test', titleId: 'sample-sync-test' });
    session.chooseTitle('sample', sampleUrl, 'Sync test');
    expect(sockets[0].of('choose').at(-1)).not.toHaveProperty('titleId');
  });

  it('rates the film once it is over, and your partner’s rating appears after yours', async () => {
    const { session, sockets } = await joined(watching({ finished: true, rated: ['b'], ratings: {} }));
    expect(session.finished).toBe(true);
    expect(session.myRating).toBe(0);
    expect(session.partnerRated).toBe(true);
    expect(session.partnerRating).toBeNull();
    session.rate(4);
    expect(sockets[0].of('rate').at(-1)).toEqual({ type: 'rate', stars: 4 });
    sockets[0].deliver({ type: 'state', room: watching({ revision: 2, finished: true, rated: ['b', 'a'], ratings: { a: 4, b: 5 } }), serverTime: Date.now() });
    expect(session.myRating).toBe(4);
    expect(session.partnerRating).toBe(5);
  });

  it('is not finished outside the film', async () => {
    const { session } = await joined(snap({ finished: true }));
    expect(session.finished).toBe(false);
  });

  it('sends hearts, and counts the ones that arrive', async () => {
    const { session, sockets } = await joined();
    session.sendHeart();
    expect(sockets[0].of('heart')).toHaveLength(1);
    expect(session.heartsReceived).toBe(0);
    sockets[0].deliver({ type: 'heart', at: 1 });
    sockets[0].deliver({ type: 'heart', at: 2 });
    expect(session.heartsReceived).toBe(2);
  });
});

describe('message and arrival alerts', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const note = (id: string, userId = 'b') => ({ id, userId, text: `note ${id}`, at: 1 });

  it('shows your partner’s new message for a few seconds, and keeps count until you open the chat', async () => {
    const { session, sockets } = await joined(snap({ messages: [note('m1')] }));
    expect(session.unread).toBe(0);
    sockets[0].deliver({ type: 'state', room: snap({ revision: 2, messages: [note('m1'), note('m2')] }), serverTime: Date.now() });
    expect(session.unread).toBe(1);
    expect(session.peek?.id).toBe('m2');
    await jest.advanceTimersByTimeAsync(5_100);
    expect(session.peek).toBeNull();
    expect(session.unread).toBe(1);
    session.setChatVisible(true);
    expect(session.unread).toBe(0);
    sockets[0].deliver({ type: 'state', room: snap({ revision: 3, messages: [note('m1'), note('m2'), note('m3')] }), serverTime: Date.now() });
    expect(session.unread).toBe(0);
    expect(session.peek).toBeNull();
  });

  it('does not alert for your own messages', async () => {
    const { session, sockets } = await joined(snap());
    sockets[0].deliver({ type: 'state', room: snap({ revision: 2, messages: [note('m1', 'a')] }), serverTime: Date.now() });
    expect(session.unread).toBe(0);
    expect(session.peek).toBeNull();
  });

  it('counts notes left while you were away, from the last one you read', async () => {
    const memory = new DeviceMemory({ read: async () => JSON.stringify({ connected: [], read: { 'pair-1': 'm1' } }), write: async () => undefined, remove: async () => undefined });
    await memory.load();
    const { session } = await joined(snap({ messages: [note('m0'), note('m1'), note('m2'), note('m3', 'a'), note('m4')] }), false, { memory });
    expect(session.unread).toBe(2);
    expect(session.peek).toBeNull();
    session.setChatVisible(true);
    expect(session.unread).toBe(0);
    expect(memory.lastRead('pair-1')).toBe('m4');
  });

  it('does not count old messages when this device has never read any', async () => {
    const memory = new DeviceMemory({ read: async () => null, write: async () => undefined, remove: async () => undefined });
    await memory.load();
    const { session } = await joined(snap({ messages: [note('m1'), note('m2')] }), false, { memory });
    expect(session.unread).toBe(0);
  });

  it('tells you when your partner arrives, for a few seconds', async () => {
    const away = { a: { online: true, status: 'idle' as const }, b: { online: false, status: 'idle' as const } };
    const { session, sockets } = await joined(snap({ players: away }));
    expect(session.arrival).toBeNull();
    sockets[0].deliver({ type: 'state', room: snap({ revision: 2 }), serverTime: Date.now() });
    expect(session.arrival).not.toBeNull();
    await jest.advanceTimersByTimeAsync(5_100);
    expect(session.arrival).toBeNull();
  });

  it('does not announce a partner who was already here', async () => {
    const { session } = await joined(snap());
    expect(session.arrival).toBeNull();
  });
});

describe('what you have signed in to', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const primeItem = { ...testItem, id: 'prime:B0ABCDEFGH', provider: 'prime', url: 'https://www.primevideo.com/detail/B0ABCDEFGH' };

  it('tells the room which services you have, and where you are', async () => {
    const memory = new DeviceMemory({ read: async () => JSON.stringify({ connected: ['prime'], read: {} }), write: async () => undefined, remove: async () => undefined });
    await memory.load();
    const { sockets } = await joined(snap(), false, { memory, timeZone: () => 'Asia/Kolkata' });
    const hello = sockets[0].of('hello')[0] as { providers: string[]; connected: string[]; tz: string };
    expect(hello.tz).toBe('Asia/Kolkata');
    expect(hello.providers).toEqual(expect.arrayContaining(['youtube', 'prime', 'sample']));
    expect(hello.connected.sort()).toEqual(['prime', 'sample', 'youtube']);
  });

  it('says so again when you sign in to another service, and not otherwise', async () => {
    const memory = new DeviceMemory({ read: async () => null, write: async () => undefined, remove: async () => undefined });
    await memory.load();
    const { session, sockets } = await joined(snap(), false, { memory });
    expect((sockets[0].of('hello')[0] as { connected: string[] }).connected.sort()).toEqual(['sample', 'youtube']);
    sockets[0].deliver({ type: 'state', room: snap({ revision: 2 }), serverTime: Date.now() });
    expect(sockets[0].of('hello')).toHaveLength(1);
    session.setServiceConnected('crunchyroll', true);
    expect(sockets[0].of('hello')).toHaveLength(2);
    expect((sockets[0].of('hello')[1] as { connected: string[] }).connected).toContain('crunchyroll');
    session.setServiceConnected('crunchyroll', true);
    expect(sockets[0].of('hello')).toHaveLength(2);
  });

  it('counts a service as connected once it plays for you, and not once it asks you to sign in', async () => {
    const memory = new DeviceMemory({ read: async () => null, write: async () => undefined, remove: async () => undefined });
    await memory.load();
    const { sockets } = await joined(snap(), false, { memory });
    const mine = (status: 'ready' | 'blocked', reason?: 'signin') => watching({
      revision: 9, provider: 'prime', item: primeItem,
      players: { a: { online: true, status, reason }, b: { online: true, status: 'idle' } },
    });
    sockets[0].deliver({ type: 'state', room: mine('ready'), serverTime: Date.now() });
    expect(memory.isConnected('prime')).toBe(true);
    sockets[0].deliver({ type: 'state', room: mine('blocked', 'signin'), serverTime: Date.now() });
    expect(memory.isConnected('prime')).toBe(false);
  });
});
