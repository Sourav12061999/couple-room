import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AccountStore, type SecureStore } from '../mobile/src/core/account-store.ts';
import { WatchApi, type HttpFetch } from '../mobile/src/core/api.ts';
import { ProviderBrowser, type BrowserPort } from '../mobile/src/core/browser.ts';
import { PlaybackController, systemTimers } from '../mobile/src/core/playback.ts';
import type { IceServer, MediaSignal } from '../mobile/src/core/protocol.ts';
import { RoomSession, type MediaPort, type SocketLike } from '../mobile/src/core/room-session.ts';
import { startCloudflareRuntime } from './support/cloudflare-runtime.ts';

class MemoryStore implements SecureStore {
  values = new Map<string, string>();
  async read(key: string) { return this.values.get(key) ?? null; }
  async write(key: string, value: string) { this.values.set(key, value); }
  async remove(key: string) { this.values.delete(key); }
}

// Live media needs a device; the room only needs it to resolve and stop cleanly.
class OfflineMedia implements MediaPort {
  connected = false;
  microphoneEnabled = false;
  screenShareActive = false;
  onSignal?: (signal: MediaSignal) => void;
  onConnected?: () => void;
  onShareEnded?: () => void;
  onError?: (message: string) => void;
  onConnectionLost?: () => void;
  async connect(_servers: IceServer[], _initiator: boolean) {}
  async receive(_signal: MediaSignal) {}
  async startScreenShare() {}
  async stopScreenShare() {}
  unpublishScreenShare() {}
  async setMicrophoneEnabled(_enabled: boolean) {}
  setScreenShareHidden(_hidden: boolean) {}
  detachRemoteVideo() {}
  async disconnect() {}
}

// Stands in for the native web view and providers/bridge.js on the sample
// service: it mounts when the browser asks for a fresh view, loads pages,
// answers bridge commands, and lets the chooser press play.
class SimulatedPage implements BrowserPort {
  url = '';
  position = 0;
  paused = true;
  ended = false;
  private mounted = -1;
  private readonly browser: ProviderBrowser;
  constructor(browser: ProviderBrowser) {
    this.browser = browser;
    browser.subscribe(() => {
      if (!browser.provider || browser.session === this.mounted) return;
      this.mounted = browser.session;
      browser.attach(this);
      if (browser.initialUrl) this.load(browser.initialUrl);
    });
  }
  load(url: string) {
    this.url = url;
    this.position = 0;
    this.paused = true;
    this.ended = false;
    this.post({ t: 'page', url, title: url.includes('/watch/') ? 'Sync test' : 'Sample film' });
    if (url.includes('/watch/')) this.report();
  }
  evaluate(js: string) {
    const command = JSON.parse(/command\((.*)\)$/s.exec(js)![1]);
    if (command.op === 'play') this.paused = false;
    else if (command.op === 'pause') this.paused = true;
    else if (command.op === 'seek') {
      this.position = command.ms;
      this.ended = false;
    } else return;
    this.report();
  }
  goBack() {}
  // The film plays to its end: an HTML video stops there, paused and ended.
  finish() {
    this.position = 90_000;
    this.paused = true;
    this.ended = true;
    this.report();
  }
  pressPlay() {
    this.post({ t: 'started', url: this.url, title: 'Sync test', positionMs: this.position, durationMs: 90_000 });
    this.report();
  }
  private report() {
    this.post({ t: 'video', frame: 'main', positionMs: this.position, durationMs: 90_000, paused: this.paused, waiting: false, ended: this.ended, muted: false, rate: 1, ad: false, ready: true });
  }
  private post(message: object) {
    this.browser.receive(JSON.stringify(message), performance.now());
  }
}

type Runtime = Awaited<ReturnType<typeof startCloudflareRuntime>>;

function socketThrough(runtime: Runtime) {
  return (url: string, token: string): SocketLike => {
    const pending: string[] = [];
    let live: { send(text: string): void; close(): void } | null = null;
    let closed = false;
    const socket: SocketLike = {
      onmessage: null,
      onclose: null,
      send(text) { if (live) live.send(text); else pending.push(text); },
      close() { closed = true; live?.close(); },
    };
    void runtime.dispatchFetch(url.replace(/^ws/, 'http'), {
      headers: { authorization: `Bearer ${token}`, upgrade: 'websocket' },
    }).then((response) => {
      const ws = response.webSocket;
      if (response.status !== 101 || !ws || closed) { socket.onclose?.(); return; }
      ws.accept();
      live = ws;
      ws.addEventListener('message', (event) => socket.onmessage?.(String(event.data)));
      ws.addEventListener('close', () => socket.onclose?.());
      for (const text of pending.splice(0)) ws.send(text);
    });
    return socket;
  };
}

async function until(condition: () => unknown, label: string) {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`Timed out waiting for ${label}`);
}

test('two mobile cores pair, choose the sample by pressing play, and watch it together', { timeout: 60_000 }, async () => {
  const runtime = await startCloudflareRuntime();
  const fetchImpl: HttpFetch = (url, init) => runtime.dispatchFetch(url, init);
  const openSocket = socketThrough(runtime);
  let ids = 0;
  const pages = new Map<string, SimulatedPage>();
  const device = () => {
    const api = new WatchApi('http://localhost', fetchImpl);
    return new AccountStore({
      api, store: new MemoryStore(), showDebugCode: true, newId: () => `mobile-device-${++ids}`,
      createRoom: ({ token, pairId, me, partner, deviceId }) => {
        const media = new OfflineMedia();
        const browser = new ProviderBrowser({ platform: 'android', apiBase: api.base, now: () => performance.now() });
        pages.set(me.id, new SimulatedPage(browser));
        const playback = new PlaybackController(browser);
        return new RoomSession({
          api, token, pairId, me, partner, deviceId, instanceId: `${deviceId}-app`, platform: 'android',
          openSocket, media, playback, browser, now: () => performance.now(), timers: systemTimers,
        });
      },
    });
  };
  const [first, second] = [device(), device()];
  try {
    for (const [store, email] of [[first, 'phone-one@example.com'], [second, 'phone-two@example.com']] as const) {
      await store.sendCode(email);
      assert.match(store.localCode ?? '', /^\d{6}$/);
      await store.confirmCode(store.localCode!);
      assert.equal(store.error, null);
      assert.equal(store.account?.user.email, email);
    }

    await first.invite('phone-two@example.com');
    await second.refresh();
    const invitation = second.account?.invitations.find((entry) => entry.direction === 'incoming');
    assert.ok(invitation);
    await second.answer(invitation, true);
    await first.refresh();
    assert.equal(first.account?.partner?.email, 'phone-two@example.com');

    // Home is the room: both are in it as soon as their accounts load.
    await until(() => first.room && second.room, 'both rooms');
    const rooms = [first.room!, second.room!];
    await until(() => rooms.every((room) => room.connected && room.partnerOnline), 'both partners online');
    assert.ok(rooms.every((room) => room.snapshot?.phase === 'lobby'));
    await until(() => rooms[0].catalog, 'the catalog');
    assert.ok(rooms[0].catalog!.providers.some((provider) => provider.id === 'sample'));

    // The guest opens the sample, which makes them the chooser.
    const lead = rooms[1];
    const guest = rooms[0];
    lead.openService('sample');
    await until(() => rooms.every((room) => room.snapshot?.phase === 'browsing') && lead.isLead, 'browsing');
    assert.equal(lead.status, 'You’re choosing on Sample film');
    assert.equal(lead.browser.initialUrl, 'http://localhost/sample/');
    assert.equal(guest.browser.provider, null);
    await until(() => rooms.every((room) => room.snapshot?.share.status === 'starting'), 'the share to start on its own');

    // The chooser opens the film and presses play: that is the choice.
    const page = pages.get(lead.me.id)!;
    page.load('http://localhost/sample/watch/sync-test');
    page.pressPlay();
    await until(() => rooms.every((room) => room.snapshot?.phase === 'playback'), 'the share barrier to clear');
    assert.equal(lead.snapshot?.share.status, 'off');
    assert.equal(lead.snapshot?.item?.id, 'sample:sync-test');
    assert.equal(guest.browser.initialUrl, 'http://localhost/sample/watch/sync-test');

    await until(() => rooms.every((room) => room.snapshot?.timeline.playing), 'both players to start');
    assert.equal(lead.snapshot!.timeline.anchorMs, guest.snapshot!.timeline.anchorMs);
    assert.equal(lead.status === 'Starting together' || lead.status === 'Watching together', true);

    guest.sendMessage('hi from the guest');
    await until(() => lead.snapshot?.messages.some((entry) => entry.text === 'hi from the guest'), 'the chat message');

    assert.equal(lead.snapshot?.item?.durationMs, 90_000);
    // Both services' players start at the shared moment.
    await until(() => [...pages.values()].every((page) => !page.paused), 'both players to play');

    // Pausing on the service's own player pauses both of you.
    lead.browser.receive(JSON.stringify({ t: 'user', op: 'pause', positionMs: 1_000 }), performance.now());
    await until(() => rooms.every((room) => room.snapshot && !room.snapshot.timeline.intent), 'the pause');
    assert.equal(guest.status, 'Paused');
    await until(() => pages.get(guest.me.id)!.paused, 'the guest’s player to pause');

    guest.backToServices();
    await until(() => rooms.every((room) => room.snapshot?.phase === 'lobby'), 'the lobby');
    assert.equal(lead.browser.provider, null);
  } finally {
    first.room?.close();
    second.room?.close();
    await runtime.dispose();
  }
});

test('two mobile cores pick an episode from the cards and both start it', { timeout: 60_000 }, async () => {
  const runtime = await startCloudflareRuntime();
  const fetchImpl: HttpFetch = (url, init) => runtime.dispatchFetch(url, init);
  const openSocket = socketThrough(runtime);
  let ids = 100;
  const pages = new Map<string, SimulatedPage>();
  const device = () => {
    const api = new WatchApi('http://localhost', fetchImpl);
    return new AccountStore({
      api, store: new MemoryStore(), showDebugCode: true, newId: () => `mobile-device-${++ids}`,
      createRoom: ({ token, pairId, me, partner, deviceId }) => {
        const browser = new ProviderBrowser({ platform: 'android', apiBase: api.base, now: () => performance.now() });
        pages.set(me.id, new SimulatedPage(browser));
        return new RoomSession({
          api, token, pairId, me, partner, deviceId, instanceId: `${deviceId}-app`, platform: 'android',
          openSocket, media: new OfflineMedia(), playback: new PlaybackController(browser), browser, now: () => performance.now(), timers: systemTimers,
        });
      },
    });
  };
  const [first, second] = [device(), device()];
  try {
    for (const [store, email] of [[first, 'cards-one@example.com'], [second, 'cards-two@example.com']] as const) {
      await store.sendCode(email);
      await store.confirmCode(store.localCode!);
      assert.equal(store.error, null);
    }
    await first.invite('cards-two@example.com');
    await second.refresh();
    await second.answer(second.account!.invitations.find((entry) => entry.direction === 'incoming')!, true);
    await first.refresh();
    await until(() => first.room && second.room, 'both rooms');
    const rooms = [first.room!, second.room!];
    await until(() => rooms.every((room) => room.connected && room.partnerOnline && room.snapshot?.phase === 'lobby'), 'both in the lobby');

    // The cards come from the Worker: without a catalog key, the sample film and series.
    const [picker, other] = [rooms[1], rooms[0]];
    await picker.titles.load();
    assert.equal(picker.titles.error, null);
    assert.deepEqual(picker.titles.titles.map(({ id }) => id), ['sample-sync-test', 'sample-letters']);
    await picker.titles.setKind('series');
    await until(() => !picker.titles.loading && picker.titles.titles.length === 1, 'the series filter');
    assert.equal(picker.titles.titles[0].title, 'Letters');

    const detail = await picker.titles.detail('sample-letters');
    assert.equal(detail.seasons[0].episodes.length, 2);
    const episode = detail.seasons[0].episodes[1];
    const way = episode.services[0];
    assert.equal(way.url, 'http://localhost/sample/watch/letters-1x02');

    // Tapping the episode starts it for both of you, with no browsing first.
    picker.chooseTitle(way.provider, way.url!, 'Letters, season 1 episode 2');
    await until(() => rooms.every((room) => room.snapshot?.phase === 'playback'), 'both in playback');
    assert.equal(picker.snapshot?.item?.id, 'sample:letters-1x02');
    assert.equal(picker.snapshot?.item?.title, 'Letters, season 1 episode 2');
    assert.equal(other.snapshot?.item?.url, 'http://localhost/sample/watch/letters-1x02');
    assert.equal(picker.browser.initialUrl, 'http://localhost/sample/watch/letters-1x02');
    assert.equal(other.browser.initialUrl, 'http://localhost/sample/watch/letters-1x02');

    // Each device's own player opens that page and the room starts them together.
    await until(() => rooms.every((room) => room.snapshot?.timeline.playing), 'both players to start');
    await until(() => [...pages.values()].every((page) => !page.paused && page.url.endsWith('/letters-1x02')), 'both players to play the episode');

    // A card that isn't a title on its service is refused, and the room stays put.
    other.backToServices();
    await until(() => rooms.every((room) => room.snapshot?.phase === 'lobby'), 'the lobby again');
    picker.chooseTitle('prime', 'https://evil.example.com/detail/B0ABCDEFGH', 'Not a title');
    await until(() => picker.error !== null, 'the refusal');
    assert.equal(picker.error, 'That page isn’t a title on Prime Video.');
    // And Netflix on a phone is refused for the phone, not for the address.
    picker.chooseTitle('netflix', 'https://www.netflix.com/watch/80057281', 'Monsoon Letters');
    await until(() => picker.error?.startsWith('Netflix plays on Mac for now') === true, 'the device reason');
    assert.equal(picker.snapshot?.phase, 'lobby');
  } finally {
    first.room?.close();
    second.room?.close();
    await runtime.dispose();
  }
});

test('watching it again after the film ends starts it over for both', { timeout: 60_000 }, async () => {
  const runtime = await startCloudflareRuntime();
  const fetchImpl: HttpFetch = (url, init) => runtime.dispatchFetch(url, init);
  const openSocket = socketThrough(runtime);
  let ids = 200;
  const pages = new Map<string, SimulatedPage>();
  const device = () => {
    const api = new WatchApi('http://localhost', fetchImpl);
    return new AccountStore({
      api, store: new MemoryStore(), showDebugCode: true, newId: () => `mobile-device-${++ids}`,
      createRoom: ({ token, pairId, me, partner, deviceId }) => {
        const browser = new ProviderBrowser({ platform: 'android', apiBase: api.base, now: () => performance.now() });
        pages.set(me.id, new SimulatedPage(browser));
        return new RoomSession({
          api, token, pairId, me, partner, deviceId, instanceId: `${deviceId}-app`, platform: 'android',
          openSocket, media: new OfflineMedia(), playback: new PlaybackController(browser), browser, now: () => performance.now(), timers: systemTimers,
        });
      },
    });
  };
  const [first, second] = [device(), device()];
  try {
    for (const [store, email] of [[first, 'again-one@example.com'], [second, 'again-two@example.com']] as const) {
      await store.sendCode(email);
      await store.confirmCode(store.localCode!);
      assert.equal(store.error, null);
    }
    await first.invite('again-two@example.com');
    await second.refresh();
    await second.answer(second.account!.invitations.find((entry) => entry.direction === 'incoming')!, true);
    await first.refresh();
    await until(() => first.room && second.room, 'both rooms');
    const rooms = [first.room!, second.room!];
    await until(() => rooms.every((room) => room.connected && room.partnerOnline && room.snapshot?.phase === 'lobby'), 'both in the lobby');

    rooms[0].chooseTitle('sample', 'http://localhost/sample/watch/sync-test', 'Sync test');
    await until(() => rooms.every((room) => room.snapshot?.timeline.playing), 'both players to start');
    // Close to the end, so the film finishes within the test.
    rooms[0].seek(88_800);
    await until(() => rooms.every((room) => room.finished), 'the end of the film');
    for (const page of pages.values()) page.finish();

    rooms[1].command('play');
    await until(() => rooms.every((room) => !room.finished), 'the end screen to close');
    await until(() => rooms.every((room) => room.snapshot?.timeline.playing), 'both players to start over');
    assert.ok(rooms.every((room) => room.snapshot!.timeline.positionMs === 0));
    assert.ok(rooms.every((room) => room.error === null), String(rooms.map((room) => room.error)));
  } finally {
    first.room?.close();
    second.room?.close();
    await runtime.dispose();
  }
});
