import { WatchApi, type HttpFetch } from '../../src/core/api.ts';
import type { IceServer, MediaSignal, RoomCommand, RoomSnapshot, RoomUser, ShareState, Timeline } from '../../src/core/protocol.ts';
import { RoomSession, type MediaPort, type PlaybackPort, type SocketLike } from '../../src/core/room-session.ts';

const me: RoomUser = { id: 'a', email: 'alex@example.com' };
const partner: RoomUser = { id: 'b', email: 'blake@example.com' };
const testItem = { id: 'sync-test', provider: 'test', title: 'Sync test', durationMs: 90_000, mediaPath: '/media/sync-test.mp4' };

type Sent = Record<string, unknown>;

class FakeSocket implements SocketLike {
  sent: Sent[] = [];
  closed = false;
  url: string;
  token: string;
  onmessage: ((text: string) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor(url: string, token: string) {
    this.url = url;
    this.token = token;
  }
  send(text: string) { this.sent.push(JSON.parse(text)); }
  close() { this.closed = true; }
  deliver(event: object) { this.onmessage?.(JSON.stringify(event)); }
  drop() { this.onclose?.(); }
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
  async disconnect() { this.calls.push('disconnect'); }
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
    revision: 1, generation: 1, mediaGeneration: 1, members: [me, partner], leaderId: me.id, phase: 'browsing',
    item: null, messages: [],
    players: { a: { online: true, status: 'idle' }, b: { online: true, status: 'idle' } },
    ...rest,
    share: { id: 0, status: 'off', acknowledged: [], ...share },
    timeline: { positionMs: 0, anchorMs: 0, playing: false, intent: false, ...timeline },
  };
}

function setup() {
  const sockets: FakeSocket[] = [];
  const media = new FakeMedia();
  const playback = new FakePlayback();
  const server = { pairId: 'pair-1' };
  const fetchImpl: HttpFetch = async (url) => {
    const path = new URL(url).pathname;
    const body = path === '/v1/room/relay' ? { iceServers: [{ urls: ['stun:stun.example:3478'] }] }
      : path === '/v1/catalog' ? { items: [testItem], providers: [] }
      : path === '/v1/account' ? { user: me, partner, pairId: server.pairId, invitations: [] }
      : { error: 'missing' };
    return { status: 200, text: async () => JSON.stringify(body) };
  };
  const session = new RoomSession({
    api: new WatchApi('https://rooms.example', fetchImpl), token: 'token-1', pairId: 'pair-1', me, partner,
    deviceId: 'device-1234', instanceId: 'instance-1234',
    openSocket: (url, token) => { const socket = new FakeSocket(url, token); sockets.push(socket); return socket; },
    media, playback, now: () => Date.now(),
    timers: { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) },
  });
  return { session, sockets, media, playback, server };
}

const settle = () => jest.advanceTimersByTimeAsync(0);

async function joined(room = snap(), ownsShare = false) {
  const context = setup();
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
  expect(sockets[0].url).toBe('wss://rooms.example/v1/room?deviceId=device-1234&instanceId=instance-1234&takeover=1');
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
  expect(session.status).toBe('Waiting for blake');
  deliver(snap());
  expect(session.status).toBe('You’re browsing');
  deliver(snap({ leaderId: partner.id }));
  expect(session.status).toBe('blake is browsing');
  deliver(snap({ phase: 'closingShare' }));
  expect(session.status).toBe('Stopping screen share');
  const playback = { phase: 'playback' as const, item: testItem };
  deliver(snap({ ...playback, timeline: { playing: true, intent: true, anchorMs: Date.now() + 900 } }));
  expect(session.status).toBe('Starting together');
  deliver(snap({ ...playback, timeline: { playing: true, intent: true, anchorMs: Date.now() - 10 } }));
  expect(session.status).toBe('Watching together');
  deliver(snap({ ...playback, timeline: { intent: true } }));
  expect(session.status).toBe('Waiting for both players');
  deliver(snap({ ...playback }));
  expect(session.status).toBe('Paused');
  deliver(snap({ ...playback, players: { a: { online: true, status: 'ready' }, b: { online: true, status: 'blocked', reason: 'region' } } }));
  expect(session.status).toBe('blake · Unavailable in this region');
  deliver(snap({ ...playback, players: { a: { online: true, status: 'blocked', reason: 'subscription' }, b: { online: true, status: 'ready' } } }));
  expect(session.status).toBe('You · Subscription required');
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

test('reconnect backoff', async () => {
  const { session, sockets } = setup();
  session.open();
  for (const [index, wait] of [500, 1_000, 2_000].entries()) {
    sockets[index].drop();
    await jest.advanceTimersByTimeAsync(wait - 1);
    expect(sockets).toHaveLength(index + 1);
    await jest.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(index + 2);
  }
  sockets[3].drop();
  await settle();
  expect(session.error).toBe('Couldn’t reach the room. Retry here, or use this device if you’re connected elsewhere.');
  await jest.advanceTimersByTimeAsync(20_000);
  expect(sockets).toHaveLength(4);
  session.open();
  expect(sockets).toHaveLength(5);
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
  const { sockets, media } = await joined(snap({ share: { id: 3, status: 'live' } }), true);
  const stop = deferred();
  media.stopImpl = () => stop.promise;
  sockets[0].deliver({ type: 'state', room: snap({ phase: 'closingShare', share: { id: 3, status: 'stopping' } }), serverTime: Date.now(), ownsShare: true });
  expect(media.calls).toContain('stop');
  expect(sockets[0].of('shareStopped')).toEqual([]);
  stop.resolve();
  await settle();
  expect(sockets[0].of('shareStopped')).toEqual([{ type: 'shareStopped', shareId: 3 }]);
});

test('viewer detaches and acknowledges at once', async () => {
  const { sockets, media } = await joined(snap({ leaderId: partner.id, share: { id: 4, status: 'live' } }));
  sockets[0].deliver({ type: 'state', room: snap({ leaderId: partner.id, phase: 'closingShare', share: { id: 4, status: 'stopping' } }), serverTime: Date.now() });
  expect(media.calls).toContain('detach');
  expect(sockets[0].of('shareStopped')).toEqual([{ type: 'shareStopped', shareId: 4 }]);
  expect(media.calls).not.toContain('stop');
});

async function sharing(startImpl?: () => Promise<void>) {
  const context = await joined(snap({ revision: 5 }));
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
  sockets[0].deliver({ type: 'state', room: snap({ revision: 6, share: { id: 1, status: 'starting' } }), serverTime: Date.now(), ownsShare: false });
  expect(media.calls).not.toContain('start');
  sockets[0].deliver({ type: 'state', room: snap({ revision: 6, share: { id: 1, status: 'starting' } }), serverTime: Date.now(), ownsShare: true });
  expect(media.calls.filter((call) => call === 'start')).toHaveLength(1);
  await settle();
  expect(sockets[0].of('shareLive')).toEqual([{ type: 'shareLive', shareId: 1 }]);
  expect(session.error).toBeNull();
});

test('denied capture stops the share', async () => {
  const { sockets, session } = await sharing(() => Promise.reject(new Error('Screen sharing is unavailable right now.')));
  sockets[0].deliver({ type: 'state', room: snap({ revision: 6, share: { id: 1, status: 'starting' } }), serverTime: Date.now(), ownsShare: true });
  await settle();
  expect(session.error).toBe('Screen sharing is unavailable right now.');
  expect(sockets[0].of('shareStop')).toEqual([{ type: 'shareStop', shareId: 1 }]);
  expect(sockets[0].of('shareLive')).toEqual([]);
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
  session.choose(testItem);
  session.seek(1234.7);
  session.sendMessage('hi');
  expect(sockets[0].sent.filter((entry) => entry.type !== 'ping')).toEqual([
    { type: 'play', revision: 7 },
    { type: 'select', revision: 7, itemId: 'sync-test' },
    { type: 'seek', revision: 7, positionMs: 1234 },
    { type: 'chat', text: 'hi' },
  ]);
});

test('loads the catalog after joining', async () => {
  const { session } = await joined();
  expect(session.catalog?.items.map((item) => item.id)).toEqual(['sync-test']);
});

test('prepareToLeave waits for the share to clear', async () => {
  const { session, sockets, media } = await joined(snap({ share: { id: 2, status: 'starting' } }), true);
  const leaving = session.prepareToLeave();
  await settle();
  expect(media.calls).toContain('unpublish');
  expect(sockets[0].of('shareStop')).toEqual([{ type: 'shareStop', shareId: 2 }]);
  sockets[0].deliver({ type: 'state', room: snap({ share: { id: 2, status: 'off' } }), serverTime: Date.now() });
  await jest.advanceTimersByTimeAsync(100);
  await expect(leaving).resolves.toBe(true);
});

test('prepareToLeave gives up after 4.5 s', async () => {
  const { session } = await joined(snap({ share: { id: 2, status: 'starting' } }), true);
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
