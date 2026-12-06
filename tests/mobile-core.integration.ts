import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AccountStore, type SecureStore } from '../mobile/src/core/account-store.ts';
import { WatchApi, type HttpFetch } from '../mobile/src/core/api.ts';
import { PlaybackController, systemTimers, type VideoAdapter } from '../mobile/src/core/playback.ts';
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
  detachRemoteVideo() {}
  async disconnect() {}
}

class InstantVideo implements VideoAdapter {
  position = 0;
  playing = false;
  async load(_uri: string) { return true; }
  unload() {}
  async seek(ms: number) { this.position = ms; return true; }
  play() { this.playing = true; }
  pause() { this.playing = false; }
  setRate(_rate: number) {}
  positionMs() { return this.position; }
  isPlaying() { return this.playing; }
  failed() { return false; }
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

test('two mobile cores pair, enter the room, and start the sync test together', { timeout: 60_000 }, async () => {
  const runtime = await startCloudflareRuntime();
  const fetchImpl: HttpFetch = (url, init) => runtime.dispatchFetch(url, init);
  const openSocket = socketThrough(runtime);
  let ids = 0;
  const device = () => {
    const api = new WatchApi('http://localhost', fetchImpl);
    return new AccountStore({
      api, store: new MemoryStore(), showDebugCode: true, newId: () => `mobile-device-${++ids}`,
      createRoom: ({ token, pairId, me, partner, deviceId }) => {
        const media = new OfflineMedia();
        const playback = new PlaybackController(new InstantVideo(), (path) => api.url(path));
        return new RoomSession({
          api, token, pairId, me, partner, deviceId, instanceId: `${deviceId}-app`, openSocket, media, playback,
          now: () => performance.now(), timers: systemTimers,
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

    await first.enterRoom();
    await second.enterRoom();
    const rooms = [first.room!, second.room!];
    await until(() => rooms.every((room) => room.connected && room.partnerOnline), 'both partners online');
    const lead = rooms.find((room) => room.isLead)!;
    const guest = rooms.find((room) => room !== lead)!;
    await until(() => lead.catalog, 'the catalog');
    const syncTest = lead.catalog!.items.find((item) => item.id === 'sync-test');
    assert.ok(syncTest);

    lead.startSharing();
    await until(() => rooms.every((room) => room.snapshot?.share.status === 'starting'), 'the share to start');
    lead.choose(syncTest);
    await until(() => rooms.every((room) => room.snapshot?.phase === 'playback'), 'the share barrier to clear');
    assert.equal(lead.snapshot?.share.status, 'off');

    await until(() => rooms.every((room) => room.snapshot?.timeline.playing), 'both players to start');
    assert.equal(lead.snapshot!.timeline.anchorMs, guest.snapshot!.timeline.anchorMs);
    assert.equal(lead.status === 'Starting together' || lead.status === 'Watching together', true);

    guest.sendMessage('hi from the guest');
    await until(() => lead.snapshot?.messages.some((entry) => entry.text === 'hi from the guest'), 'the chat message');

    lead.command('pause');
    await until(() => rooms.every((room) => room.snapshot && !room.snapshot.timeline.intent), 'the pause');
    assert.equal(guest.status, 'Paused');
  } finally {
    first.room?.close();
    second.room?.close();
    await runtime.dispose();
  }
});
