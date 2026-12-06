import React, { act } from 'react';
import { Text, TextInput } from 'react-native';
import ReactTestRenderer, { type ReactTestInstance, type ReactTestRenderer as Renderer } from 'react-test-renderer';
import { AccountStore, type SecureStore } from '../../src/core/account-store.ts';
import { WatchApi, type HttpFetch } from '../../src/core/api.ts';
import type { Account, IceServer, MediaSignal, RoomCommand, RoomSnapshot, RoomUser, ShareState, Timeline } from '../../src/core/protocol.ts';
import { RoomSession, type MediaPort, type PlaybackPort, type SocketLike } from '../../src/core/room-session.ts';
import { WebRtcMedia } from '../../src/native/webrtc-media.ts';
import { NativeVideoAdapter } from '../../src/native/video.tsx';
import { PartnerScreen } from '../../src/ui/PartnerScreen.tsx';
import { RoomScreen } from '../../src/ui/RoomScreen.tsx';
import { SignInScreen } from '../../src/ui/SignInScreen.tsx';

const me: RoomUser = { id: 'a', email: 'alex@example.com' };
const partner: RoomUser = { id: 'b', email: 'blake@example.com' };
const testItem = { id: 'sync-test', provider: 'test', title: 'Sync test', durationMs: 90_000, mediaPath: '/media/sync-test.mp4' };
const base = 'https://rooms.example';

class MemoryStore implements SecureStore {
  values = new Map<string, string>();
  async read(key: string) { return this.values.get(key) ?? null; }
  async write(key: string, value: string) { this.values.set(key, value); }
  async remove(key: string) { this.values.delete(key); }
}

class FakeSocket implements SocketLike {
  onmessage: ((text: string) => void) | null = null;
  onclose: (() => void) | null = null;
  send() {}
  close() {}
  deliver(event: object) { this.onmessage?.(JSON.stringify(event)); }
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

function accountStore(routes: Record<string, unknown>, token?: string) {
  const store = new MemoryStore();
  if (token) store.values.set(`session:${base}`, token);
  const fetchImpl: HttpFetch = async (url, init) => {
    const key = `${init?.method ?? 'GET'} ${new URL(url).pathname}`;
    const body = routes[key] ?? { error: `missing ${key}` };
    return { status: key in routes ? 200 : 404, text: async () => JSON.stringify(body) };
  };
  return new AccountStore({
    api: new WatchApi(base, fetchImpl), store, showDebugCode: true, newId: () => 'device-12345678',
    createRoom: () => { throw new Error('not used'); },
  });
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

const sessions: RoomSession[] = [];
const renderers: Renderer[] = [];

function roomIn(room: RoomSnapshot) {
  const sockets: FakeSocket[] = [];
  const fetchImpl: HttpFetch = async (url) => {
    const path = new URL(url).pathname;
    const body = path === '/v1/room/relay' ? { iceServers: [{ urls: ['stun:stun.example:3478'] }] }
      : path === '/v1/catalog' ? { items: [testItem], providers: [] }
      : { error: 'missing' };
    return { status: 200, text: async () => JSON.stringify(body) };
  };
  const session = new RoomSession({
    api: new WatchApi(base, fetchImpl), token: 'token-1', pairId: 'pair-1', me, partner,
    deviceId: 'device-12345678', instanceId: 'instance-12345678',
    openSocket: () => { const socket = new FakeSocket(); sockets.push(socket); return socket; },
    media: new FakeMedia(), playback: new FakePlayback(), now: () => Date.now(),
    timers: { setTimeout: (fn, ms) => setTimeout(fn, ms), clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) },
  });
  sessions.push(session);
  session.open();
  sockets[0].deliver({ type: 'state', room, serverTime: Date.now() });
  return session;
}

async function render(element: React.ReactElement) {
  let renderer!: Renderer;
  await act(async () => { renderer = ReactTestRenderer.create(element); });
  renderers.push(renderer);
  return renderer.root;
}

function texts(root: ReactTestInstance): string[] {
  return root.findAllByType(Text).map((node) => [node.props.children].flat(Infinity).filter((part) => typeof part === 'string' || typeof part === 'number').join(''));
}

function buttons(root: ReactTestInstance, label: string) {
  return root.findAll((node) => typeof node.type !== 'string' && node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === label);
}

function field(root: ReactTestInstance, label: string) {
  return root.findAllByType(TextInput).find((node) => node.props.accessibilityLabel === label);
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
  await act(async () => { await buttons(root, 'Send sign-in code')[0].props.onPress(); });

  expect(texts(root)).toContain('Enter the code sent to alex@example.com.');
  expect(field(root, 'Six-digit code')).toBeDefined();
  expect(texts(root)).toContain('Local test code 246810');
  expect(field(root, 'Email address')).toBeUndefined();
});

test('partner screen offers Enter watch room only when paired', async () => {
  const paired: Account = { user: me, partner, pairId: 'pair-1', invitations: [] };
  const pairedStore = accountStore({ 'GET /v1/account': paired }, 'token-1');
  await pairedStore.restore();
  const pairedRoot = await render(<PartnerScreen store={pairedStore} account={pairedStore.account!} />);
  expect(buttons(pairedRoot, 'Enter watch room')).not.toHaveLength(0);
  expect(texts(pairedRoot)).not.toContain('Invite your partner');

  const single: Account = { user: me, partner: null, pairId: null, invitations: [{ id: 'inv-1', email: 'blake@example.com', direction: 'incoming', expiresAt: 0 }] };
  const singleStore = accountStore({ 'GET /v1/account': single }, 'token-1');
  await singleStore.restore();
  const singleRoot = await render(<PartnerScreen store={singleStore} account={singleStore.account!} />);
  expect(buttons(singleRoot, 'Enter watch room')).toHaveLength(0);
  expect(texts(singleRoot)).toContain('Invite your partner');
  expect(texts(singleRoot)).toContain('Invitation from blake@example.com');
  expect(buttons(singleRoot, 'Accept')).not.toHaveLength(0);
});

test('room shows Share screen only to the lead while browsing', async () => {
  const lead = roomIn(snap({ leaderId: me.id }));
  const leadRoot = await render(<RoomScreen room={lead} video={new NativeVideoAdapter()} media={new WebRtcMedia()} onLeave={() => {}} />);
  expect(buttons(leadRoot, 'Share screen')).not.toHaveLength(0);
  expect(texts(leadRoot)).toContain('Choose a video');

  const follower = roomIn(snap({ leaderId: partner.id }));
  const followerRoot = await render(<RoomScreen room={follower} video={new NativeVideoAdapter()} media={new WebRtcMedia()} onLeave={() => {}} />);
  expect(buttons(followerRoot, 'Share screen')).toHaveLength(0);
  expect(texts(followerRoot)).toContain('blake is choosing a video');
});

test('room shows Pause both while intent is set', async () => {
  const intent = roomIn(snap({ phase: 'playback', item: testItem, timeline: { intent: true } }));
  const intentRoot = await render(<RoomScreen room={intent} video={new NativeVideoAdapter()} media={new WebRtcMedia()} onLeave={() => {}} />);
  expect(buttons(intentRoot, 'Pause both')).not.toHaveLength(0);
  expect(buttons(intentRoot, 'Play together')).toHaveLength(0);

  const paused = roomIn(snap({ phase: 'playback', item: testItem, timeline: { intent: false } }));
  const pausedRoot = await render(<RoomScreen room={paused} video={new NativeVideoAdapter()} media={new WebRtcMedia()} onLeave={() => {}} />);
  expect(buttons(pausedRoot, 'Play together')).not.toHaveLength(0);
  expect(buttons(pausedRoot, 'Pause both')).toHaveLength(0);
});
