import { AccountStore, type SecureStore } from '../../src/core/account-store.ts';
import { WatchApi, type HttpFetch } from '../../src/core/api.ts';
import type { RoomSession } from '../../src/core/room-session.ts';

const user = { id: 'a', email: 'alex@example.com' };
const partner = { id: 'b', email: 'blake@example.com' };
const sessionKey = 'session:https://rooms.example';

class MemoryStore implements SecureStore {
  values = new Map<string, string>();
  async read(key: string) { return this.values.get(key) ?? null; }
  async write(key: string, value: string) { this.values.set(key, value); }
  async remove(key: string) { this.values.delete(key); }
}

type Route = { status: number; body?: object; wait?: Promise<void> };

class FakeRoom {
  opened = 0;
  closed = 0;
  leaveResult = true;
  args: Record<string, unknown>;
  onPaired?: () => void;
  onEnded?: () => void;
  constructor(args: Record<string, unknown>) { this.args = args; }
  get pairId() { return this.args.pairId; }
  open() { this.opened += 1; }
  close() { this.closed += 1; }
  async prepareToLeave() { return this.leaveResult; }
}

function setup(options: { store?: SecureStore & { values: Map<string, string> }; showDebugCode?: boolean; routes?: Record<string, Route>; now?: () => number } = {}) {
  const store = options.store ?? new MemoryStore();
  const requests: { method: string; path: string; body?: Record<string, string>; auth?: string }[] = [];
  const routes: Record<string, Route> = {
    'POST /v1/auth/code': { status: 200, body: { sent: true, debugCode: '123456' } },
    'POST /v1/auth/verify': { status: 200, body: { token: 'new-token', user } },
    'GET /v1/account': { status: 200, body: { user, partner, pairId: 'pair-1', invitations: [] } },
    'POST /v1/auth/sign-out': { status: 204 },
    'DELETE /v1/account': { status: 204 },
    'POST /v1/pair/invite': { status: 204 },
    'DELETE /v1/pair': { status: 204 },
    ...options.routes,
  };
  const fetchImpl: HttpFetch = async (url, init) => {
    const path = new URL(url).pathname;
    requests.push({ method: init.method, path, body: init.body ? JSON.parse(init.body) : undefined, auth: init.headers.Authorization });
    const route = routes[`${init.method} ${path}`] ?? { status: 404, body: { error: 'missing' } };
    await route.wait;
    return { status: route.status, text: async () => (route.body ? JSON.stringify(route.body) : '') };
  };
  const rooms: FakeRoom[] = [];
  let ids = 0;
  const account = new AccountStore({
    api: new WatchApi('https://rooms.example', fetchImpl), store,
    createRoom: (args) => { const room = new FakeRoom(args); rooms.push(room); return room as unknown as RoomSession; },
    newId: () => `generated-id-${++ids}`,
    showDebugCode: options.showDebugCode ?? false,
    now: options.now,
  });
  return { account, store, requests, rooms, routes };
}

test('restore reads the saved token and loads the account', async () => {
  const store = new MemoryStore();
  await store.write(sessionKey, 'saved-token');
  const { account, requests } = setup({ store });
  expect(account.restoring).toBe(true);
  await account.restore();
  expect(account.restoring).toBe(false);
  expect(account.account?.partner?.email).toBe('blake@example.com');
  expect(requests[0].auth).toBe('Bearer saved-token');
});

test('restore without a saved token shows sign-in', async () => {
  const { account, requests } = setup();
  await account.restore();
  expect(account.restoring).toBe(false);
  expect(account.account).toBeNull();
  expect(requests).toEqual([]);
});

test('confirmCode saves the token and clears pendingEmail', async () => {
  const { account, store, requests } = setup();
  await account.sendCode('  alex@example.com ');
  expect(account.pendingEmail).toBe('alex@example.com');
  await account.confirmCode('654321');
  expect(requests[1]).toMatchObject({ method: 'POST', path: '/v1/auth/verify', body: { email: 'alex@example.com', code: '654321' } });
  expect(await store.read(sessionKey)).toBe('new-token');
  expect(account.pendingEmail).toBeNull();
  expect(account.account?.user.id).toBe('a');
});

test('debug code shows only when showDebugCode', async () => {
  const hidden = setup();
  await hidden.account.sendCode('alex@example.com');
  expect(hidden.account.localCode).toBeNull();
  const shown = setup({ showDebugCode: true });
  await shown.account.sendCode('alex@example.com');
  expect(shown.account.localCode).toBe('123456');
  shown.account.changeEmail();
  expect(shown.account.pendingEmail).toBeNull();
  expect(shown.account.localCode).toBeNull();
});

test('expired session clears the token', async () => {
  const store = new MemoryStore();
  await store.write(sessionKey, 'old-token');
  const { account } = setup({ store, routes: { 'GET /v1/account': { status: 401, body: { error: 'Sign in to continue.' } } } });
  await account.restore();
  expect(await store.read(sessionKey)).toBeNull();
  expect(account.account).toBeNull();
  expect(account.error).toBe('Your sign-in session ended. Enter your email to continue.');
});

test('wrong code message', async () => {
  const { account } = setup({ routes: { 'POST /v1/auth/verify': { status: 401, body: { error: 'Invalid code.' } } } });
  await account.sendCode('alex@example.com');
  await account.confirmCode('000000');
  expect(account.error).toBe('That code didn’t work. Check it or request a new code.');
  expect(account.pendingEmail).toBe('alex@example.com');
});

test('busy guard drops overlapping actions', async () => {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  const { account, requests } = setup({ routes: { 'POST /v1/auth/code': { status: 200, body: { sent: true }, wait } } });
  const first = account.sendCode('alex@example.com');
  const second = account.sendCode('alex@example.com');
  expect(account.busy).toBe(true);
  release();
  await Promise.all([first, second]);
  expect(requests.filter((request) => request.path === '/v1/auth/code')).toHaveLength(1);
  expect(account.busy).toBe(false);
});

test('invite refreshes the account after the change', async () => {
  const store = new MemoryStore();
  await store.write(sessionKey, 'saved-token');
  const { account, requests } = setup({ store });
  await account.restore();
  await account.invite('blake@example.com');
  expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual(['GET /v1/account', 'POST /v1/pair/invite', 'GET /v1/account']);
  expect(requests[1].body).toEqual({ email: 'blake@example.com' });
});

async function signedIn(store = new MemoryStore()) {
  await store.write(sessionKey, 'saved-token');
  const context = setup({ store });
  await context.account.restore();
  return context;
}

const tick = () => new Promise<void>((resolve) => { setTimeout(() => resolve(), 0); });

test('account enters room after restore', async () => {
  const { account, rooms } = await signedIn();
  expect(rooms).toHaveLength(1);
  expect(rooms[0].opened).toBe(1);
  expect(account.room).toBe(rooms[0] as unknown as RoomSession);
  await account.enterRoom();
  expect(rooms).toHaveLength(1);
});

test('signing in opens the room straight away', async () => {
  const { account, rooms } = setup();
  await account.sendCode('alex@example.com');
  await account.confirmCode('654321');
  expect(rooms).toHaveLength(1);
  expect(rooms[0].args).toMatchObject({ token: 'new-token', pairId: 'pair-1', partner });
});

test('unpairing moves you to a room of your own', async () => {
  const { account, rooms, routes } = await signedIn();
  routes['GET /v1/account'] = { status: 200, body: { user, partner: null, pairId: null, invitations: [] } };
  await account.unpair();
  await tick();
  expect(rooms[0].closed).toBe(1);
  expect(rooms[1].args).toMatchObject({ pairId: null, partner: null });
  expect(account.room).toBe(rooms[1] as unknown as RoomSession);
});

test('a pair your partner ended moves you to a room of your own', async () => {
  const { account, rooms, routes } = await signedIn();
  routes['GET /v1/account'] = { status: 200, body: { user, partner: null, pairId: null, invitations: [] } };
  rooms[0].onEnded?.();
  await tick();
  await tick();
  expect(rooms[1].args).toMatchObject({ pairId: null, partner: null });
  expect(account.room).toBe(rooms[1] as unknown as RoomSession);
});

test('enterRoom reuses one device ID across launches', async () => {
  const store = new MemoryStore();
  const first = await signedIn(store);
  await first.account.enterRoom();
  const second = await signedIn(store);
  await second.account.enterRoom();
  expect(first.rooms[0].args).toEqual({ token: 'saved-token', pairId: 'pair-1', me: user, partner, deviceId: 'generated-id-1' });
  expect(second.rooms[0].args.deviceId).toBe('generated-id-1');
  expect(first.rooms[0].opened).toBe(1);
});

test('enterRoom opens a room of your own before pairing, then moves to the shared room', async () => {
  const single = { status: 200, body: { user, partner: null, pairId: null, invitations: [] } };
  const store = new MemoryStore();
  await store.write(sessionKey, 'saved-token');
  const context = setup({ store, routes: { 'GET /v1/account': single } });
  await context.account.restore();
  await context.account.enterRoom();
  expect(context.rooms[0].args).toMatchObject({ pairId: null, partner: null, me: user });
  expect(context.rooms[0].opened).toBe(1);

  context.routes['GET /v1/account'] = { status: 200, body: { user, partner, pairId: 'pair-1', invitations: [] } };
  context.rooms[0].onPaired?.();
  await new Promise<void>((resolve) => { setTimeout(() => resolve(), 0); });
  await new Promise<void>((resolve) => { setTimeout(() => resolve(), 0); });
  expect(context.rooms[0].closed).toBe(1);
  expect(context.rooms[1].args).toMatchObject({ pairId: 'pair-1', partner });
  expect(context.account.room).toBe(context.rooms[1] as unknown as RoomSession);
});

test('leaveRoom closes only after prepareToLeave succeeds', async () => {
  const { account, rooms, requests } = await signedIn();
  await account.enterRoom();
  rooms[0].leaveResult = false;
  await account.leaveRoom();
  expect(rooms[0].closed).toBe(0);
  expect(account.room).not.toBeNull();
  rooms[0].leaveResult = true;
  await account.leaveRoom();
  expect(rooms[0].closed).toBe(1);
  expect(account.room).toBeNull();
  expect(requests.at(-1)?.path).toBe('/v1/account');
});

test('signOut and deleteAccount close the room and remove the token', async () => {
  for (const action of ['signOut', 'deleteAccount'] as const) {
    const { account, rooms, store, requests } = await signedIn();
    await account.enterRoom();
    await account[action]();
    expect(rooms[0].closed).toBe(1);
    expect(account.room).toBeNull();
    expect(account.account).toBeNull();
    expect(await store.read(sessionKey)).toBeNull();
    expect(requests.at(-1)?.method).toBe(action === 'signOut' ? 'POST' : 'DELETE');
  }
});


const offline = { status: 503, body: { error: 'The service is unavailable. Try again.' } };

test('a launch with no connection keeps the saved sign-in and waits instead of asking for the email', async () => {
  const store = new MemoryStore();
  await store.write(sessionKey, 'saved-token');
  const { account, routes, rooms } = setup({ store, routes: { 'GET /v1/account': offline } });
  await account.restore();
  expect(account.restoring).toBe(false);
  expect(account.account).toBeNull();
  expect(account.hasSession).toBe(true);
  expect(account.error).toBe('The service is unavailable. Try again.');
  expect(await store.read(sessionKey)).toBe('saved-token');

  // The connection comes back: the account loads and the room opens by itself.
  routes['GET /v1/account'] = { status: 200, body: { user, partner, pairId: 'pair-1', invitations: [] } };
  await account.reconnect();
  expect(account.account?.user.id).toBe('a');
  expect(account.error).toBeNull();
  expect(rooms).toHaveLength(1);
  expect(rooms[0].opened).toBe(1);
});

test('reconnect stays quiet while offline and signs out only when the server ends the session', async () => {
  const store = new MemoryStore();
  await store.write(sessionKey, 'saved-token');
  const { account, routes, requests } = setup({ store, routes: { 'GET /v1/account': offline } });
  await account.restore();
  await account.reconnect();
  expect(account.hasSession).toBe(true);
  expect(account.busy).toBe(false);
  expect(await store.read(sessionKey)).toBe('saved-token');

  routes['GET /v1/account'] = { status: 401, body: { error: 'Sign in to continue.' } };
  await account.reconnect();
  expect(account.hasSession).toBe(false);
  expect(await store.read(sessionKey)).toBeNull();
  expect(account.error).toBe('Your sign-in session ended. Enter your email to continue.');
  const before = requests.length;
  await account.reconnect();
  expect(requests).toHaveLength(before);
});

test('forgetSession leaves a sign-in that cannot reach the server, without calling it', async () => {
  const store = new MemoryStore();
  await store.write(sessionKey, 'saved-token');
  const { account, requests } = setup({ store, routes: { 'GET /v1/account': offline } });
  await account.restore();
  const before = requests.length;
  await account.forgetSession();
  expect(account.hasSession).toBe(false);
  expect(account.error).toBeNull();
  expect(await store.read(sessionKey)).toBeNull();
  expect(requests).toHaveLength(before);
});

test('a store that cannot be read means sign in again, and one that cannot be written does not block signing in', async () => {
  class BrokenStore extends MemoryStore {
    async read(): Promise<string | null> { throw new Error('Keystore key was lost'); }
    async write(): Promise<void> { throw new Error('Keystore unavailable'); }
  }
  const { account, requests } = setup({ store: new BrokenStore() });
  await account.restore();
  expect(account.restoring).toBe(false);
  expect(account.hasSession).toBe(false);
  expect(requests).toEqual([]);

  await account.sendCode('alex@example.com');
  expect(account.pendingEmail).toBe('alex@example.com');
  await account.confirmCode('123456');
  expect(account.error).toBeNull();
  expect(account.account?.user.id).toBe('a');
});

test('the email a code was sent to survives closing the app for as long as the code lasts', async () => {
  const store = new MemoryStore();
  let clock = 1_000_000;
  const first = setup({ store, now: () => clock });
  await first.account.sendCode('alex@example.com');

  // The app is killed while they read the code in their mail app.
  clock += 4 * 60_000;
  const reopened = setup({ store, now: () => clock });
  await reopened.account.restore();
  expect(reopened.account.pendingEmail).toBe('alex@example.com');
  await reopened.account.confirmCode('123456');
  expect(reopened.account.account?.user.id).toBe('a');
  expect(reopened.account.pendingEmail).toBeNull();
  expect([...store.values.keys()].some((key) => key.startsWith('pending:'))).toBe(false);
});

test('an old or changed email is not brought back', async () => {
  const store = new MemoryStore();
  let clock = 1_000_000;
  const first = setup({ store, now: () => clock });
  await first.account.sendCode('alex@example.com');
  clock += 11 * 60_000;
  const late = setup({ store, now: () => clock });
  await late.account.restore();
  expect(late.account.pendingEmail).toBeNull();

  const again = setup({ store, now: () => clock });
  await again.account.sendCode('alex@example.com');
  again.account.changeEmail();
  await tick();
  const other = setup({ store, now: () => clock });
  await other.account.restore();
  expect(other.account.pendingEmail).toBeNull();
});
