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
  constructor(args: Record<string, unknown>) { this.args = args; }
  open() { this.opened += 1; }
  close() { this.closed += 1; }
  async prepareToLeave() { return this.leaveResult; }
}

function setup(options: { store?: MemoryStore; showDebugCode?: boolean; routes?: Record<string, Route> } = {}) {
  const store = options.store ?? new MemoryStore();
  const requests: { method: string; path: string; body?: Record<string, string>; auth?: string }[] = [];
  const routes: Record<string, Route> = {
    'POST /v1/auth/code': { status: 200, body: { sent: true, debugCode: '123456' } },
    'POST /v1/auth/verify': { status: 200, body: { token: 'new-token', user } },
    'GET /v1/account': { status: 200, body: { user, partner, pairId: 'pair-1', invitations: [] } },
    'POST /v1/auth/sign-out': { status: 204 },
    'DELETE /v1/account': { status: 204 },
    'POST /v1/pair/invite': { status: 204 },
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
