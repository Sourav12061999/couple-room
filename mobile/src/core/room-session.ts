import { AuthRequiredError, type WatchApi } from './api.ts';
import { RoomClock } from './clock.ts';
import { Observable } from './observable.ts';
import type { Timers } from './playback.ts';
import {
  displayName, parseRoomEvent, playerDescription,
  type Account, type Catalog, type CatalogItem, type IceServer, type MediaSignal,
  type RoomCommand, type RoomEvent, type RoomSnapshot, type RoomUser, type ShareState,
} from './protocol.ts';

// One partner's connection to the shared room. Mirrors
// apple/Sources/RoomModel.swift, including its timings and messages.

export interface SocketLike {
  send(text: string): void;
  close(): void;
  onmessage: ((text: string) => void) | null;
  onclose: (() => void) | null;
}

export type OpenSocket = (url: string, token: string) => SocketLike;

export interface MediaPort {
  readonly connected: boolean;
  readonly microphoneEnabled: boolean;
  readonly screenShareActive: boolean;
  onSignal?: (signal: MediaSignal) => void;
  onConnected?: () => void;
  onShareEnded?: () => void;
  onError?: (message: string) => void;
  onConnectionLost?: () => void;
  connect(servers: IceServer[], initiator: boolean): Promise<void>;
  receive(signal: MediaSignal): Promise<void>;
  startScreenShare(): Promise<void>;
  stopScreenShare(): Promise<void>;
  unpublishScreenShare(): void;
  setMicrophoneEnabled(enabled: boolean): Promise<void>;
  detachRemoteVideo(): void;
  disconnect(): Promise<void>;
}

export interface PlaybackPort {
  displayMs: number;
  onReport?: (command: RoomCommand) => void;
  apply(room: RoomSnapshot, serverNow: number): void;
  sample(serverNow: number, localNow: number): void;
  reset(): void;
}

export interface RoomSessionOptions {
  api: WatchApi;
  token: string;
  pairId: string;
  me: RoomUser;
  partner: RoomUser;
  deviceId: string;
  instanceId: string;
  openSocket: OpenSocket;
  media: MediaPort;
  playback: PlaybackPort;
  now: () => number;
  timers: Timers;
}

const pingEveryMs = 2_500;
const silenceLimitMs = 9_000;
const tickMs = 250;
const maxFailures = 4;
const maxQueuedSignals = 75;

function message(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Something went wrong. Try again.';
}

export class RoomSession extends Observable {
  readonly me: RoomUser;
  readonly partner: RoomUser;
  readonly media: MediaPort;
  readonly playback: PlaybackPort;
  snapshot: RoomSnapshot | null = null;
  catalog: Catalog | null = null;
  connected = false;
  ownsShare = false;
  mediaNeedsReconnect = false;
  error: string | null = null;

  private readonly api: WatchApi;
  private readonly token: string;
  private readonly pairId: string;
  private readonly deviceId: string;
  private readonly instanceId: string;
  private readonly openSocket: OpenSocket;
  private readonly now: () => number;
  private readonly timers: Timers;

  private clock = new RoomClock();
  private lastPong = 0;
  private nextPing = 0;
  private socket: SocketLike | null = null;
  private running = false;
  private active = false;
  private failures = 0;
  private reconnectTimer: unknown = null;
  private tickTimer: unknown = null;
  private catalogLoading = false;
  private signals: MediaSignal[] = [];
  private deliveringSignals = false;
  private mediaPrepared = false;
  private mediaEpoch = 0;
  private mediaConnection: Promise<void> | null = null;
  private signalGeneration: number | null = null;
  private requestedShare = false;
  private waitingForShareReply = false;
  private requestedMicrophone = false;
  private startedShare: number | null = null;
  private stoppedShare: number | null = null;
  private unconfirmedShare: number | null = null;
  private captureStart: Promise<void> | null = null;
  private captureStop: Promise<void> | null = null;
  private leaving = false;

  constructor(options: RoomSessionOptions) {
    super();
    this.api = options.api;
    this.token = options.token;
    this.pairId = options.pairId;
    this.me = options.me;
    this.partner = options.partner;
    this.deviceId = options.deviceId;
    this.instanceId = options.instanceId;
    this.openSocket = options.openSocket;
    this.media = options.media;
    this.playback = options.playback;
    this.now = options.now;
    this.timers = options.timers;

    this.playback.onReport = (command) => this.send(command);
    this.media.onSignal = (signal) => {
      const generation = this.signalGeneration;
      if (generation === null || generation !== this.snapshot?.mediaGeneration) return;
      this.send({ type: 'signal', signal, mediaGeneration: generation });
    };
    this.media.onShareEnded = () => this.stopSharing();
    this.media.onConnected = () => this.mediaBecameConnected();
    this.media.onConnectionLost = () => {
      this.mediaNeedsReconnect = true;
      this.changed();
    };
    this.media.onError = (text) => {
      this.error = text;
      if (this.snapshot?.share.status === 'starting') this.stopSharing();
      this.changed();
    };
  }

  get isLead(): boolean { return this.snapshot?.leaderId === this.me.id; }
  get partnerOnline(): boolean { return this.snapshot?.players[this.partner.id]?.online === true; }
  get microphone(): boolean { return this.media.microphoneEnabled; }

  get status(): string {
    if (!this.connected) return 'Connecting to your room';
    const room = this.snapshot;
    if (!room) return 'Waiting for your room';
    const partnerName = displayName(this.partner);
    if (!this.partnerOnline) return `Waiting for ${partnerName}`;
    if (room.phase === 'closingShare') return 'Stopping screen share';
    if (room.phase === 'browsing') return this.isLead ? 'You’re browsing' : `${partnerName} is browsing`;
    const blocked = room.members.find((member) => room.players[member.id]?.status === 'blocked');
    if (blocked) {
      const who = blocked.id === this.me.id ? 'You' : displayName(blocked);
      return `${who} · ${playerDescription(room.players[blocked.id])}`;
    }
    if (room.timeline.playing && this.clock.serverTime(this.now()) < room.timeline.anchorMs) return 'Starting together';
    if (room.timeline.playing) return 'Watching together';
    if (room.timeline.intent) return 'Waiting for both players';
    return 'Paused';
  }

  open(takeover = false): void {
    if (this.running) return;
    this.running = true;
    this.active = true;
    this.failures = 0;
    this.connect(takeover);
  }

  close(): void {
    this.active = false;
    this.running = false;
    this.media.unpublishScreenShare();
    this.clearReconnect();
    const socket = this.socket;
    this.disconnectRoom();
    socket?.close();
  }

  async prepareToLeave(): Promise<boolean> {
    if (this.leaving) return false;
    this.leaving = true;
    try {
      this.requestedShare = false;
      this.media.unpublishScreenShare();
      if (this.ownsShare) this.stopSharing();
      try {
        await this.media.stopScreenShare();
      } catch (error) {
        this.error = message(error);
        return false;
      }
      for (let attempt = 0; attempt < 45; attempt += 1) {
        if (this.unconfirmedShare === null && !this.waitingForShareReply) return true;
        await this.sleep(100);
      }
      this.error = 'Reconnect this device to confirm that screen sharing stopped.';
      return false;
    } finally {
      this.leaving = false;
      this.changed();
    }
  }

  startSharing(): void {
    if (!this.connected || this.leaving || this.waitingForShareReply) return;
    this.requestedShare = true;
    this.waitingForShareReply = true;
    this.error = null;
    this.command('shareStart');
    this.ensureMedia();
    this.changed();
  }

  stopSharing(): void {
    const share = this.snapshot?.share;
    if (!share) return;
    if (share.status === 'stopping') this.finishSharing(share);
    else this.send({ type: 'shareStop', shareId: share.id });
  }

  command(type: 'pass' | 'return' | 'play' | 'pause' | 'shareStart'): void {
    const revision = this.snapshot?.revision;
    if (revision === undefined) return;
    this.send({ type, revision });
  }

  choose(item: CatalogItem): void {
    const revision = this.snapshot?.revision;
    if (revision === undefined) return;
    this.send({ type: 'select', revision, itemId: item.id });
  }

  seek(ms: number): void {
    const revision = this.snapshot?.revision;
    if (revision === undefined) return;
    this.send({ type: 'seek', revision, positionMs: Math.trunc(Math.max(0, ms)) });
  }

  sendMessage(text: string): void {
    this.send({ type: 'chat', text });
  }

  toggleMicrophone(): void {
    this.requestedMicrophone = !this.requestedMicrophone;
    if (this.mediaPrepared && (this.media.connected || !this.requestedMicrophone)) void this.enableRequestedMicrophone();
    else this.ensureMedia();
    this.changed();
  }

  reconnectMedia(): void {
    const socket = this.socket;
    if (!socket) return;
    socket.close();
    void this.socketClosed(socket);
  }

  async refreshCatalog(): Promise<void> {
    if (this.catalogLoading) return;
    this.catalogLoading = true;
    try {
      this.catalog = await this.api.request<Catalog>('v1/catalog', { token: this.token });
    } catch (error) {
      this.error = message(error);
    } finally {
      this.catalogLoading = false;
      this.changed();
    }
  }

  private connect(takeover: boolean): void {
    this.reconnectTimer = null;
    const socket = this.openSocket(this.api.roomSocketUrl(this.deviceId, this.instanceId, takeover), this.token);
    this.socket = socket;
    this.clock = new RoomClock();
    this.lastPong = this.now();
    this.nextPing = 0;
    socket.onmessage = (text) => {
      if (this.socket !== socket || !this.active) return;
      const event = parseRoomEvent(text);
      if (!event) return;
      this.receive(event);
      this.failures = 0;
    };
    socket.onclose = () => { void this.socketClosed(socket); };
    this.tick(socket);
  }

  private tick(socket: SocketLike): void {
    this.tickTimer = null;
    if (this.socket !== socket) return;
    const time = this.now();
    if (time - this.lastPong > silenceLimitMs) {
      socket.close();
      void this.socketClosed(socket);
      return;
    }
    if (time >= this.nextPing) {
      this.send({ type: 'ping', at: time });
      this.nextPing = time + pingEveryMs;
    }
    if (this.socket !== socket) return;
    const before = this.playback.displayMs;
    this.playback.sample(this.clock.serverTime(time), time);
    if (this.playback.displayMs !== before || this.snapshot?.timeline.playing) this.changed();
    this.tickTimer = this.timers.setTimeout(() => this.tick(socket), tickMs);
  }

  private async socketClosed(socket: SocketLike): Promise<void> {
    if (this.socket !== socket || !this.active) return;
    const wasConnected = this.connected;
    this.disconnectRoom();
    if (wasConnected) this.error = 'Connection interrupted. Playback will wait for both of you.';
    this.changed();
    const allowed = await this.refreshAccess();
    if (!this.active || this.socket !== null || this.reconnectTimer !== null) return;
    if (!allowed) {
      this.error = 'Room access ended. Go back and check your partner connection.';
      this.running = false;
      this.changed();
      return;
    }
    this.failures += 1;
    if (this.failures >= maxFailures) {
      this.error = 'Couldn’t reach the room. Retry here, or use this device if you’re connected elsewhere.';
      this.running = false;
      this.changed();
      return;
    }
    this.reconnectTimer = this.timers.setTimeout(() => this.connect(false), 500 * 2 ** (this.failures - 1));
  }

  private async refreshAccess(): Promise<boolean> {
    try {
      const account = await this.api.request<Account>('v1/account', { token: this.token });
      return account.pairId === this.pairId;
    } catch (error) {
      return !(error instanceof AuthRequiredError);
    }
  }

  private receive(event: RoomEvent): void {
    switch (event.type) {
      case 'state': {
        const room = event.room;
        const received = this.now();
        this.clock.seed(event.serverTime, received);
        this.lastPong = received;
        if (!this.connected) {
          this.connected = true;
          this.error = null;
          this.waitingForShareReply = false;
        }
        const previous = this.snapshot;
        if (previous && previous.mediaGeneration !== room.mediaGeneration) this.disconnectMedia();
        this.snapshot = room;
        this.ownsShare = event.ownsShare === true;
        if (this.ownsShare && !room.share.acknowledged.includes(this.me.id)) {
          this.waitingForShareReply = false;
          this.unconfirmedShare = room.share.id;
          if (this.leaving && room.share.status !== 'stopping') this.stopSharing();
        } else if (room.share.status === 'off' || room.share.acknowledged.includes(this.me.id)) {
          this.unconfirmedShare = null;
        }
        this.playback.apply(room, this.clock.serverTime(this.now()));
        if (!this.catalog) void this.refreshCatalog();
        if (this.partnerOnline) this.ensureMedia();
        else if (this.mediaPrepared || this.mediaConnection) this.disconnectMedia();
        this.updateSharing(room.share);
        break;
      }
      case 'pong': {
        this.lastPong = this.now();
        this.clock.observe(event.serverTime, event.at, this.lastPong);
        break;
      }
      case 'signal': {
        if (event.mediaGeneration !== this.snapshot?.mediaGeneration) return;
        this.signals.push(event.signal);
        if (this.signals.length > maxQueuedSignals) this.signals.shift();
        if (this.mediaPrepared) void this.flushSignals();
        return;
      }
      case 'error': {
        this.error = event.error;
        if (this.snapshot?.share.status !== 'starting') {
          this.requestedShare = false;
          this.waitingForShareReply = false;
        }
        break;
      }
    }
    this.changed();
  }

  private disconnectRoom(): void {
    if (this.tickTimer !== null) this.timers.clearTimeout(this.tickTimer);
    this.tickTimer = null;
    this.socket = null;
    this.connected = false;
    this.snapshot = null;
    this.ownsShare = false;
    this.playback.reset();
    this.disconnectMedia();
    this.requestedShare = false;
    this.startedShare = null;
    this.stoppedShare = null;
    this.changed();
  }

  private disconnectMedia(): void {
    this.mediaEpoch += 1;
    this.mediaConnection = null;
    this.mediaPrepared = false;
    this.mediaNeedsReconnect = false;
    this.signalGeneration = null;
    this.signals = [];
    this.requestedMicrophone = false;
    this.media.detachRemoteVideo();
    void this.media.disconnect();
  }

  private async flushSignals(): Promise<void> {
    if (this.deliveringSignals) return;
    this.deliveringSignals = true;
    try {
      while (this.mediaPrepared && this.signals.length > 0) {
        const signal = this.signals.shift()!;
        try {
          await this.media.receive(signal);
        } catch {
          this.error = 'Couldn’t connect live media. Try again.';
          this.changed();
        }
      }
    } finally {
      this.deliveringSignals = false;
    }
  }

  private ensureMedia(): void {
    if (this.mediaConnection || this.mediaPrepared || !this.partnerOnline) return;
    const epoch = this.mediaEpoch;
    this.mediaConnection = (async () => {
      try {
        const relay = await this.api.request<{ iceServers: IceServer[] }>('v1/room/relay', { method: 'POST', token: this.token });
        if (epoch !== this.mediaEpoch) return;
        this.signalGeneration = this.snapshot?.mediaGeneration ?? null;
        await this.media.connect(relay.iceServers, this.me.id < this.partner.id);
        if (epoch !== this.mediaEpoch) return;
        this.mediaPrepared = true;
        await this.flushSignals();
        if (epoch === this.mediaEpoch && this.media.connected) this.mediaBecameConnected();
      } catch (error) {
        if (epoch !== this.mediaEpoch) return;
        if (this.requestedShare || this.requestedMicrophone) this.error = message(error);
        this.mediaNeedsReconnect = true;
        this.requestedMicrophone = false;
        if (this.requestedShare) this.stopSharing();
      } finally {
        if (epoch === this.mediaEpoch) this.mediaConnection = null;
        this.changed();
      }
    })();
  }

  private mediaBecameConnected(): void {
    this.mediaNeedsReconnect = false;
    if (this.snapshot) this.updateSharing(this.snapshot.share);
    if (this.requestedMicrophone) void this.enableRequestedMicrophone();
    this.changed();
  }

  private updateSharing(share: ShareState): void {
    if (share.status === 'stopping' && !share.acknowledged.includes(this.me.id)) {
      this.finishSharing(share);
      return;
    }
    if (share.status !== 'starting' || !this.ownsShare || !this.requestedShare || !this.mediaPrepared
      || !this.media.connected || this.startedShare === share.id || this.captureStart) return;
    this.startedShare = share.id;
    this.captureStart = (async () => {
      try {
        await this.media.startScreenShare();
        if (this.snapshot?.share.id === share.id && this.snapshot.share.status === 'starting') {
          this.send({ type: 'shareLive', shareId: share.id });
        }
      } catch (error) {
        if (this.snapshot?.share.status === 'starting') {
          this.error = message(error);
          this.stopSharing();
        }
      } finally {
        this.captureStart = null;
      }
      const current = this.snapshot?.share;
      if (current?.status === 'stopping') this.finishSharing(current);
      this.changed();
    })();
  }

  private finishSharing(share: ShareState): void {
    if (this.captureStop || this.stoppedShare === share.id || share.acknowledged.includes(this.me.id)) return;
    this.requestedShare = false;
    if (!this.isLead) {
      this.media.detachRemoteVideo();
      this.stoppedShare = share.id;
      this.send({ type: 'shareStopped', shareId: share.id });
      return;
    }
    if (!this.ownsShare) return;
    this.captureStop = (async () => {
      try {
        await this.media.stopScreenShare();
        if (this.snapshot?.share.id !== share.id || this.snapshot.share.status !== 'stopping') return;
        this.stoppedShare = share.id;
        this.send({ type: 'shareStopped', shareId: share.id });
      } catch (error) {
        this.error = message(error);
      } finally {
        this.captureStop = null;
        this.changed();
      }
    })();
  }

  private async enableRequestedMicrophone(): Promise<void> {
    if (!this.media.connected && this.requestedMicrophone) return;
    try {
      await this.media.setMicrophoneEnabled(this.requestedMicrophone);
    } catch (error) {
      this.requestedMicrophone = false;
      this.error = message(error);
    }
    this.changed();
  }

  private send(command: RoomCommand): void {
    const socket = this.socket;
    if (!socket) return;
    try {
      socket.send(JSON.stringify(command));
    } catch {
      if (this.socket === socket) {
        socket.close();
        void this.socketClosed(socket);
      }
    }
  }

  private clearReconnect(): void {
    if (this.reconnectTimer !== null) this.timers.clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => { this.timers.setTimeout(resolve, ms); });
  }
}
