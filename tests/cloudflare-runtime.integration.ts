import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startCloudflareRuntime } from './support/cloudflare-runtime.ts';

test('a verified pair uses the Worker and two room sockets', { timeout: 30_000 }, async () => {
  const runtime = await startCloudflareRuntime();
  const origin = 'http://localhost';
  const json = async (path: string, options: { method?: string; token?: string; body?: object } = {}) => {
    const response = await runtime.dispatchFetch(`${origin}${path}`, {
      method: options.method ?? 'GET',
      headers: {
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
        ...(options.body ? { 'content-type': 'application/json' } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
    return { status: response.status, body: await response.json() };
  };

  try {
    const register = async (email: string) => {
      const code = await json('/v1/auth/code', { method: 'POST', body: { email } });
      assert.equal(code.status, 200);
      assert.match(code.body.debugCode, /^\d{6}$/);
      const login = await json('/v1/auth/verify', { method: 'POST', body: { email, code: code.body.debugCode } });
      assert.equal(login.status, 200);
      assert.equal(login.body.user.email, email);
      return login.body;
    };
    const mac = await register('mac@example.com');
    const ipad = await register('ipad@example.com');
    const stranger = await register('stranger@example.com');
    const denied = await runtime.dispatchFetch(`${origin}/v1/room?deviceId=other-device&instanceId=other-app`, {
      headers: { authorization: `Bearer ${stranger.token}`, upgrade: 'websocket' },
    });
    assert.equal(denied.status, 403);
    const invite = await json('/v1/pair/invite', { method: 'POST', token: mac.token, body: { email: ipad.user.email } });
    assert.ok(invite.status < 300);
    const account = await json('/v1/account', { token: ipad.token });
    assert.equal(account.body.invitations[0].direction, 'incoming');
    const accept = await json('/v1/pair/accept', { method: 'POST', token: ipad.token, body: { id: account.body.invitations[0].id } });
    assert.ok(accept.status < 300);

    const attach = async (token: string, deviceId: string) => {
      const response = await runtime.dispatchFetch(`${origin}/v1/room?deviceId=${deviceId}&instanceId=${deviceId}-app`, {
        headers: { authorization: `Bearer ${token}`, upgrade: 'websocket' },
      });
      assert.equal(response.status, 101);
      const socket = response.webSocket;
      assert.ok(socket);
      const inbox: Array<any> = [];
      socket.addEventListener('message', (event) => inbox.push(JSON.parse(String(event.data))));
      socket.accept();
      return { socket, inbox };
    };
    const devices = [await attach(mac.token, 'mac-device'), await attach(ipad.token, 'ipad-device')];
    const latest = (client: typeof devices[number]) => client.inbox.findLast((entry) => entry.type === 'state')?.room;
    const until = async (condition: () => unknown) => {
      for (let i = 0; i < 200; i += 1) {
        if (condition()) return;
        await new Promise((resolve) => setTimeout(resolve, 15));
      }
      assert.fail('Room event did not arrive');
    };
    await until(() => devices.every((device) => latest(device)?.players[mac.user.id].online && latest(device)?.players[ipad.user.id].online));
    const [lead, guest] = latest(devices[0]).leaderId === mac.user.id ? devices : [...devices].reverse();
    const send = (device: typeof lead, body: object) => device.socket.send(JSON.stringify(body));
    send(guest, { type: 'shareStart', revision: latest(guest).revision });
    await until(() => guest.inbox.some((entry) => entry.type === 'error'));
    send(lead, { type: 'shareStart', revision: latest(lead).revision });
    await until(() => latest(guest)?.share.status === 'starting');
    const shareId = latest(lead).share.id;
    const leadToken = lead === devices[0] ? mac.token : ipad.token;
    const replacement = await runtime.dispatchFetch(`${origin}/v1/room?deviceId=replacement-device&instanceId=replacement-app&takeover=1`, {
      headers: { authorization: `Bearer ${leadToken}`, upgrade: 'websocket' },
    });
    assert.equal(replacement.status, 409);
    assert.equal((await replacement.json()).code, 'share-active');
    send(lead, { type: 'select', revision: latest(lead).revision, itemId: 'sync-test' });
    await until(() => devices.every((device) => latest(device)?.phase === 'closingShare'));
    send(guest, { type: 'shareStopped', shareId });
    await until(() => latest(lead)?.share.acknowledged.length === 1);
    assert.equal(latest(lead).item, null);
    send(lead, { type: 'shareStopped', shareId });
    await until(() => devices.every((device) => latest(device)?.item?.id === 'sync-test'));

    const generation = latest(lead).generation;
    for (const device of devices) send(device, { type: 'player', generation, status: 'ready', positionMs: 0 });
    await until(() => devices.every((device) => latest(device)?.timeline.playing));
    assert.equal(latest(lead).timeline.anchorMs, latest(guest).timeline.anchorMs);

    const unpair = await json('/v1/pair', { method: 'DELETE', token: mac.token });
    assert.ok(unpair.status < 300);
    const accountAfter = await json('/v1/account', { token: ipad.token });
    assert.equal(accountAfter.body.pairId, null);
    for (const device of devices) device.socket.close();
  } finally {
    await runtime.dispose();
  }
});

test('the test catalog serves full MP4 responses and byte ranges for seeking', { timeout: 10_000 }, async () => {
  const runtime = await startCloudflareRuntime();
  const url = 'http://localhost/media/sync-test.mp4';
  try {
    const range = await runtime.dispatchFetch(url, { headers: { Range: 'bytes=0-31' } });
    const firstBytes = Buffer.from(await range.arrayBuffer());
    assert.equal(range.status, 206);
    assert.equal(range.headers.get('content-type'), 'video/mp4');
    assert.equal(firstBytes.length, 32);
    assert.equal(firstBytes.toString('ascii', 4, 8), 'ftyp');
    assert.equal(range.headers.get('content-length'), '32');

    const full = await runtime.dispatchFetch(url);
    const video = Buffer.from(await full.arrayBuffer());
    assert.equal(full.status, 200);
    assert.equal(full.headers.get('content-type'), 'video/mp4');
    assert.equal(full.headers.get('accept-ranges'), 'bytes');
    assert.equal(range.headers.get('content-range'), `bytes 0-31/${video.length}`);
    assert.deepEqual(firstBytes, video.subarray(0, 32));

    const suffix = await runtime.dispatchFetch(url, { headers: { Range: 'bytes=-8' } });
    const lastBytes = Buffer.from(await suffix.arrayBuffer());
    assert.equal(suffix.status, 206);
    assert.deepEqual(lastBytes, video.subarray(-8));

    const start = video.length - 8;
    const openEnded = await runtime.dispatchFetch(url, { headers: { Range: `bytes=${start}-` } });
    const trailingBytes = Buffer.from(await openEnded.arrayBuffer());
    assert.equal(openEnded.status, 206);
    assert.equal(openEnded.headers.get('content-range'), `bytes ${start}-${video.length - 1}/${video.length}`);
    assert.deepEqual(trailingBytes, lastBytes);

    const beyondEnd = await runtime.dispatchFetch(url, { headers: { Range: `bytes=${video.length}-` } });
    assert.equal((await beyondEnd.arrayBuffer()).byteLength, 0);
    assert.equal(beyondEnd.status, 416);
    assert.equal(beyondEnd.headers.get('content-range'), `bytes */${video.length}`);

    const head = await runtime.dispatchFetch(url, { method: 'HEAD' });
    assert.equal((await head.arrayBuffer()).byteLength, 0);
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), String(video.length));
    assert.equal(head.headers.get('accept-ranges'), 'bytes');
  } finally {
    await runtime.dispose();
  }
});

test('the production build disables the fixture and loopback debug codes by default', { timeout: 10_000 }, async () => {
  const runtime = await startCloudflareRuntime({ production: true });
  try {
    const asset = await runtime.dispatchFetch('http://localhost/media/sync-test.mp4');
    await asset.arrayBuffer();
    assert.equal(asset.status, 404);

    const code = await runtime.dispatchFetch('http://localhost/v1/auth/code', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'production-smoke@example.test' }),
    });
    const result = await code.json<{ debugCode?: string }>();
    assert.equal(code.status, 503);
    assert.equal(result.debugCode, undefined);
  } finally {
    await runtime.dispose();
  }
});
