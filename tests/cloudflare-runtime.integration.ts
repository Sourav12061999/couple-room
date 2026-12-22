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
    // Someone without a partner yet gets a room of their own, without voice or screen sharing.
    const own = await runtime.dispatchFetch(`${origin}/v1/room?v=2&deviceId=other-device&instanceId=other-app`, {
      headers: { authorization: `Bearer ${stranger.token}`, upgrade: 'websocket' },
    });
    assert.equal(own.status, 101);
    const ownSocket = own.webSocket;
    assert.ok(ownSocket);
    const ownInbox: Array<any> = [];
    ownSocket.addEventListener('message', (event) => ownInbox.push(JSON.parse(String(event.data))));
    ownSocket.accept();
    for (let i = 0; i < 200 && !ownInbox.some((entry) => entry.type === 'state'); i += 1) await new Promise((resolve) => setTimeout(resolve, 15));
    const ownRoom = ownInbox.find((entry) => entry.type === 'state')?.room;
    assert.deepEqual(ownRoom.members, [stranger.user]);
    assert.equal(ownRoom.leaderId, stranger.user.id);
    const relay = await json('/v1/room/relay', { method: 'POST', token: stranger.token });
    assert.equal(relay.status, 403);
    ownSocket.close();
    // Mac has a room of its own before pairing; pairing closes it so the app moves to the shared room.
    const solo = await runtime.dispatchFetch(`${origin}/v1/room?v=2&deviceId=mac-device&instanceId=mac-solo-app`, {
      headers: { authorization: `Bearer ${mac.token}`, upgrade: 'websocket' },
    });
    assert.equal(solo.status, 101);
    const soloSocket = solo.webSocket;
    assert.ok(soloSocket);
    let soloPongs = 0;
    soloSocket.addEventListener('message', (event) => { if (JSON.parse(String(event.data)).type === 'pong') soloPongs += 1; });
    soloSocket.accept();
    const pongsAfterPing = async () => {
      const before = soloPongs;
      for (let i = 0; i < 40; i += 1) {
        try { soloSocket.send(JSON.stringify({ type: 'ping', at: i })); } catch { break; }
        await new Promise((resolve) => setTimeout(resolve, 15));
        if (soloPongs > before) break;
      }
      return soloPongs - before;
    };
    assert.ok(await pongsAfterPing() > 0, 'own room answers before pairing');
    const invite = await json('/v1/pair/invite', { method: 'POST', token: mac.token, body: { email: ipad.user.email } });
    assert.ok(invite.status < 300);
    const account = await json('/v1/account', { token: ipad.token });
    assert.equal(account.body.invitations[0].direction, 'incoming');
    const accept = await json('/v1/pair/accept', { method: 'POST', token: ipad.token, body: { id: account.body.invitations[0].id } });
    assert.ok(accept.status < 300);
    assert.equal(await pongsAfterPing(), 0, 'own room closes once paired');

    const attach = async (token: string, deviceId: string, instanceId = `${deviceId}-app`) => {
      const response = await runtime.dispatchFetch(`${origin}/v1/room?v=2&deviceId=${deviceId}&instanceId=${instanceId}`, {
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
    assert.equal(latest(devices[0]).phase, 'lobby');
    const catalog = await json('/v1/catalog', { token: mac.token });
    assert.deepEqual(catalog.body.providers.map(({ id }: { id: string }) => id), ['netflix', 'youtube', 'crunchyroll', 'prime', 'sample']);
    const sendTo = (device: typeof devices[number], body: object) => device.socket.send(JSON.stringify(body));
    // The iPad stands in for a phone: Netflix can't be chosen while it's here.
    sendTo(devices[1], { type: 'hello', platform: 'android', providers: ['youtube', 'crunchyroll', 'prime', 'sample'] });
    await until(() => latest(devices[0])?.devices[ipad.user.id]?.platform === 'android');
    // Picking a film: picking the same one is a match for both, and a heart reaches the partner only.
    sendTo(devices[0], { type: 'pick', id: 'tt-sample', title: 'Sample film', kind: 'movie', picked: true });
    sendTo(devices[1], { type: 'pick', id: 'tt-sample', title: 'Sample film', kind: 'movie', poster: null, picked: true });
    await until(() => devices.every((device) => latest(device)?.match?.id === 'tt-sample'));
    assert.equal(latest(devices[0]).picks[ipad.user.id][0].title, 'Sample film');
    sendTo(devices[0], { type: 'heart' });
    await until(() => devices[1].inbox.some((entry) => entry.type === 'heart'));
    assert.ok(!devices[0].inbox.some((entry) => entry.type === 'heart'), 'a heart is never echoed to its sender');
    sendTo(devices[0], { type: 'open', revision: latest(devices[0]).revision, activity: 'watch', provider: 'netflix' });
    await until(() => devices[0].inbox.some((entry) => entry.type === 'error' && /plays on Mac for now/.test(entry.error)));
    sendTo(devices[0], { type: 'open', revision: latest(devices[0]).revision, activity: 'watch', provider: 'sample' });
    await until(() => devices.every((device) => latest(device)?.phase === 'browsing' && latest(device)?.provider === 'sample'));
    const [lead, guest] = latest(devices[0]).leaderId === mac.user.id ? devices : [...devices].reverse();
    const send = sendTo;
    send(guest, { type: 'shareStart', revision: latest(guest).revision });
    await until(() => guest.inbox.some((entry) => entry.type === 'error'));
    send(lead, { type: 'shareStart', revision: latest(lead).revision });
    await until(() => latest(guest)?.share.status === 'starting');
    const shareId = latest(lead).share.id;
    const leadToken = lead === devices[0] ? mac.token : ipad.token;
    const replacement = await runtime.dispatchFetch(`${origin}/v1/room?v=2&deviceId=replacement-device&instanceId=replacement-app&takeover=1`, {
      headers: { authorization: `Bearer ${leadToken}`, upgrade: 'websocket' },
    });
    assert.equal(replacement.status, 409);
    assert.equal((await replacement.json()).code, 'share-active');
    send(lead, { type: 'shareHidden', shareId, hidden: true });
    await until(() => latest(guest)?.share.hidden === true);
    assert.equal('ownerInstance' in latest(guest).share, false);
    assert.equal('after' in latest(guest), false);
    send(lead, { type: 'select', revision: latest(lead).revision, url: `${origin}/sample/watch/sync-test`, title: 'Sync test', positionMs: 0 });
    await until(() => devices.every((device) => latest(device)?.phase === 'closingShare'));
    send(guest, { type: 'shareStopped', shareId });
    await until(() => latest(lead)?.share.acknowledged.length === 1);
    assert.equal(latest(lead).item, null);
    send(lead, { type: 'shareStopped', shareId });
    await until(() => devices.every((device) => latest(device)?.item?.id === 'sample:sync-test'));
    assert.equal(latest(guest).share.hidden, false);
    assert.equal(latest(guest).item.url, `${origin}/sample/watch/sync-test`);

    const generation = latest(lead).generation;
    for (const device of devices) send(device, { type: 'player', generation, status: 'ready', positionMs: 0, durationMs: 90_000 });
    await until(() => devices.every((device) => latest(device)?.timeline.playing));
    assert.equal(latest(lead).timeline.anchorMs, latest(guest).timeline.anchorMs);
    assert.equal(latest(lead).item.durationMs, 90_000);

    send(guest, { type: 'return', revision: latest(guest).revision });
    await until(() => devices.every((device) => latest(device)?.phase === 'lobby' && latest(device)?.item === null));

    // An app from before the services can't follow this room: it hears why,
    // its pings are answered so the message stays up, and it doesn't take
    // over or count as being here.
    const outdated = await runtime.dispatchFetch(`${origin}/v1/room?deviceId=old-device&instanceId=old-app-instance&takeover=1`, {
      headers: { authorization: `Bearer ${ipad.token}`, upgrade: 'websocket' },
    });
    assert.equal(outdated.status, 101);
    const outdatedSocket = outdated.webSocket;
    assert.ok(outdatedSocket);
    const outdatedInbox: Array<any> = [];
    outdatedSocket.addEventListener('message', (event) => outdatedInbox.push(JSON.parse(String(event.data))));
    outdatedSocket.accept();
    await until(() => outdatedInbox.some((entry) => entry.type === 'error'));
    assert.equal(outdatedInbox.find((entry) => entry.type === 'error').error, 'Update Couple Room to keep watching together.');
    outdatedSocket.send(JSON.stringify({ type: 'ping', at: 1 }));
    await until(() => outdatedInbox.some((entry) => entry.type === 'pong'));
    sendTo(devices[1], { type: 'hello', platform: 'android', providers: ['youtube', 'sample'] });
    await until(() => latest(devices[0])?.devices[ipad.user.id]?.providers.length === 2);
    assert.equal(latest(devices[0]).players[ipad.user.id].online, true);
    assert.equal(outdatedInbox.some((entry) => entry.type === 'state'), false);
    outdatedSocket.close();

    // The chooser's app restarting on the same device mid-share gets the
    // room back: their old app counts as having stopped sharing.
    send(lead, { type: 'open', revision: latest(lead).revision, activity: 'watch', provider: 'sample' });
    await until(() => latest(guest)?.phase === 'browsing');
    send(lead, { type: 'shareStart', revision: latest(lead).revision });
    await until(() => latest(guest)?.share.status === 'starting');
    const restartedShare = latest(lead).share.id;
    const restarted = await attach(leadToken, lead === devices[0] ? 'mac-device' : 'ipad-device', 'restarted-app');
    await until(() => latest(guest)?.share.status === 'stopping');
    send(guest, { type: 'shareStopped', shareId: restartedShare });
    await until(() => latest(restarted)?.phase === 'browsing' && latest(restarted)?.share.status === 'off');
    restarted.socket.close();

    const unpair = await json('/v1/pair', { method: 'DELETE', token: mac.token });
    assert.ok(unpair.status < 300);
    const accountAfter = await json('/v1/account', { token: ipad.token });
    assert.equal(accountAfter.body.pairId, null);
    for (const device of devices) device.socket.close();
  } finally {
    await runtime.dispose();
  }
});

test('a phone held by a system prompt stays in the room while it is quiet', { timeout: 40_000 }, async () => {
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
  const register = async (email: string) => {
    const code = await json('/v1/auth/code', { method: 'POST', body: { email } });
    return (await json('/v1/auth/verify', { method: 'POST', body: { email, code: code.body.debugCode } })).body;
  };
  const attach = async (token: string, deviceId: string) => {
    const response = await runtime.dispatchFetch(`${origin}/v1/room?v=2&deviceId=${deviceId}&instanceId=${deviceId}-app`, {
      headers: { authorization: `Bearer ${token}`, upgrade: 'websocket' },
    });
    assert.equal(response.status, 101);
    const socket = response.webSocket!;
    const inbox: Array<any> = [];
    socket.addEventListener('message', (event) => inbox.push(JSON.parse(String(event.data))));
    socket.accept();
    return { socket, inbox };
  };
  try {
    const phone = await register('held-phone@example.com');
    const partner = await register('held-partner@example.com');
    await json('/v1/pair/invite', { method: 'POST', token: phone.token, body: { email: partner.user.email } });
    const account = await json('/v1/account', { token: partner.token });
    await json('/v1/pair/accept', { method: 'POST', token: partner.token, body: { id: account.body.invitations[0].id } });
    const [held, other] = [await attach(phone.token, 'held-device'), await attach(partner.token, 'other-device')];
    const latest = () => other.inbox.findLast((entry) => entry.type === 'state')?.room;
    for (let i = 0; i < 200 && !latest()?.players[phone.user.id]?.online; i += 1) await new Promise((resolve) => setTimeout(resolve, 15));
    assert.equal(latest().players[phone.user.id].online, true);
    const mediaGeneration = latest().mediaGeneration;

    // Android's screen-sharing consent is open: the phone's timers stop, so
    // it sends nothing for longer than the 12 s lease.
    held.socket.send(JSON.stringify({ type: 'hold', on: true }));
    for (let waited = 0; waited < 13_500; waited += 1_500) {
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      other.socket.send(JSON.stringify({ type: 'ping', at: waited }));
    }
    other.socket.send(JSON.stringify({ type: 'chat', text: 'still there?' }));
    for (let i = 0; i < 200 && !latest()?.messages.some((entry: any) => entry.text === 'still there?'); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    assert.equal(latest().messages.at(-1).text, 'still there?');
    assert.equal(latest().players[phone.user.id].online, true, 'the held phone is still in the room');
    assert.equal(latest().mediaGeneration, mediaGeneration, 'the call was not rebuilt');
    held.socket.close();
    other.socket.close();
  } finally {
    await runtime.dispose();
  }
});

test('the sample service serves its pages where the app can open them', { timeout: 10_000 }, async () => {
  const runtime = await startCloudflareRuntime();
  try {
    const home = await runtime.dispatchFetch('http://localhost/sample/');
    assert.equal(home.status, 200);
    assert.match(home.headers.get('content-type') ?? '', /text\/html/);
    assert.match(await home.text(), /href="\/sample\/watch\/sync-test"/);
    const watch = await runtime.dispatchFetch('http://localhost/sample/watch/sync-test');
    assert.match(await watch.text(), /<video id="film" src="\/media\/sync-test.mp4"/);
    const missing = await runtime.dispatchFetch('http://localhost/sample/watch/other');
    await missing.arrayBuffer();
    assert.equal(missing.status, 404);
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
    const sample = await runtime.dispatchFetch('http://localhost/sample/');
    await sample.arrayBuffer();
    assert.equal(sample.status, 404);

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
