import { AuthRequiredError, type WatchApi } from './api.ts';
import type { ProviderBrowser, StartedTitle } from './browser.ts';
import { RoomClock } from './clock.ts';
import type { DeviceMemory } from './device-memory.ts';
import { Observable } from './observable.ts';
import type { Timers } from './playback.ts';
import {
  displayName, parseRoomEvent, playerDescription,
  type Account, type Catalog, type ChatMessage, type IceServer, type MediaSignal, type PickedTitle, type Platform,
  type RoomCommand, type RoomEvent, type RoomSnapshot, type RoomUser, type ShareState,
} from './protocol.ts';
import { homeUrl, providerById, servicesFor } from './providers.ts';
import { TitleBrowser, type TitleCard } from './titles.ts';

// One partner's connection to the shared room. Mirrors
// apple/Sources/RoomModel.swift, including its timings and messages.

export interface SocketLike {
  send(text: string): void;
  close(): void;
  onmessage: ((text: string) => void) | null;
  onclose: ((closed?: SocketClosed) => void) | null;
}

// How a room socket ended. Refused means the room turned it away because it
// is open on your other device.
export interface SocketClosed { refused: boolean }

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
  // Sends nothing while hidden (the chooser is signing in), without
  // stopping the share.
  setScreenShareHidden(hidden: boolean): void;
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
  // Null for a room of your own, before pairing.
  pairId: string | null;
  me: RoomUser;
  partner: RoomUser | null;
  deviceId: string;
  instanceId: string;
  platform: Platform;
  openSocket: OpenSocket;
  media: MediaPort;
  playback: PlaybackPort;
  // This person's in-app browser. Its video is the one `playback` drives.
  browser: ProviderBrowser;
  now: () => number;
  timers: Timers;
  // What this device remembers: the services you've signed in to and the
  // messages you've read.
  memory?: DeviceMemory;
  // Where you are, for the time your partner sees. Defaults to the device's.
  timeZone?: () => string;
}

// A message or an arrival is shown for this long, then tucks away.
const alertForMs = 5_000;
const pingEveryMs = 2_500;
const silenceLimitMs = 9_000;
const tickMs = 250;
// After this many failed tries in a row the room says it can't reach the
// server, and keeps trying, waiting longer each time up to the longest wait.
const noticeAfterFailures = 4;
const longestReconnectWaitMs = 15_000;
const maxQueuedSignals = 75;

function message(error: unknown): string {
  return error instanceof Error && error.message ? error.message : 'Something went wrong. Try again.';
}

export class RoomSession extends Observable {
  readonly me: RoomUser;
  readonly partner: RoomUser | null;
  readonly pairId: string | null;
  // Called when a room of your own closes because you paired: the app opens
  // the shared room instead.
  onPaired?: () => void;
  // Called when the pair ended (from either side): the app opens a room of
  // your own.
  onEnded?: () => void;
  readonly media: MediaPort;
  readonly playback: PlaybackPort;
  readonly browser: ProviderBrowser;
  readonly platform: Platform;
  snapshot: RoomSnapshot | null = null;
  catalog: Catalog | null = null;
  // Hearts your partner has sent this visit; the screen floats one for each.
  heartsReceived = 0;
  // Your partner's messages you haven't read, the newest one while it is still
  // being shown, and your partner arriving.
  unread = 0;
  peek: ChatMessage | null = null;
  arrival: { at: number } | null = null;
  readonly memory: DeviceMemory | null;
  connected = false;
  ownsShare = false;
  mediaNeedsReconnect = false;
  error: string | null = null;
  // The room turned this device away because it's open on your other one.
  openElsewhere = false;

  private readonly api: WatchApi;
  private readonly token: string;
  private readonly deviceId: string;
  private readonly instanceId: string;
  private readonly openSocket: OpenSocket;
  private readonly now: () => number;
  private readonly timers: Timers;
  private readonly timeZone: () => string;
  private chatVisible = false;
  private peekTimer: unknown = null;
  private arrivalTimer: unknown = null;
  private helloKey: string | null = null;

  private clock = new RoomClock();
  private lastPong = 0;
  private nextPing = 0;
  private promptHeld = false;
  private socket: SocketLike | null = null;
  private running = false;
  private active = false;
  private failures = 0;
  private reconnectTimer: unknown = null;
  private tickTimer: unknown = null;
  private catalogLoading = false;
  private titleBrowser: TitleBrowser | null = null;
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
  private helloSocket: SocketLike | null = null;
  // The chooser turned the share off (or it failed) while browsing this
  // service: don't start it again until they move on.
  private shareDeclined: string | null = null;
  private localHidden = false;
  private sentHidden: string | null = null;
  // The private sign-in sheet is open over the room.
  private privateBrowsing = false;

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
    this.browser = options.browser;
    this.platform = options.platform;
    this.now = options.now;
    this.timers = options.timers;
    this.memory = options.memory ?? null;
    this.timeZone = options.timeZone ?? (() => Intl.DateTimeFormat().resolvedOptions().timeZone ?? '');

    // Pressing play on a title is the choice.
    this.browser.onStarted = (started) => {
      const room = this.snapshot;
      if (room && this.isLead && room.phase === 'browsing' && this.browser.providerId === room.provider) this.choose(started);
    };
    // The service's own controls work for both of you.
    this.browser.onUserAction = ({ op, positionMs }) => {
      const room = this.snapshot;
      if (!room || room.phase !== 'playback' || !room.item) return;
      if (op === 'seek') this.seek(positionMs);
      else this.command(op);
    };
    this.browser.onSignin = () => {
      this.syncShareHidden();
      this.changed();
    };
    // The service went on to another title while you watch (the next
    // episode): you both go on to it.
    this.browser.onMovedOn = ({ url, title }) => {
      const room = this.snapshot;
      if (!room || room.phase !== 'playback' || !room.item || this.browser.providerId !== room.item.provider) return;
      this.send({ type: 'select', revision: room.revision, url, title, positionMs: 0 });
    };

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
  get solo(): boolean { return this.partner === null; }
  get partnerOnline(): boolean {
    return this.partner !== null && this.snapshot?.players[this.partner.id]?.online === true;
  }
  get microphone(): boolean { return this.media.microphoneEnabled; }

  // What each of you would watch, and the one you both picked.
  get myPicks(): PickedTitle[] { return this.snapshot?.picks?.[this.me.id] ?? []; }
  get partnerPicks(): PickedTitle[] { return this.partner ? this.snapshot?.picks?.[this.partner.id] ?? [] : []; }
  get match(): PickedTitle | null { return this.snapshot?.match ?? null; }
  picked(id: string): 'mine' | 'theirs' | 'both' | null {
    const mine = this.myPicks.some((pick) => pick.id === id);
    const theirs = this.partnerPicks.some((pick) => pick.id === id);
    return mine && theirs ? 'both' : mine ? 'mine' : theirs ? 'theirs' : null;
  }

  // The film has played to its end: time to say what you thought of it.
  get finished(): boolean { return this.snapshot?.phase === 'playback' && this.snapshot.finished === true; }
  get myRating(): number { return this.snapshot?.ratings?.[this.me.id] ?? 0; }
  // Null until you have rated: it stays hidden until then.
  get partnerRating(): number | null { return this.partner ? this.snapshot?.ratings?.[this.partner.id] ?? null : null; }
  get partnerRated(): boolean { return this.partner !== null && (this.snapshot?.rated ?? []).includes(this.partner.id); }

  // Whether you can watch a service: it needs no account, or you've signed in.
  connectedTo(id: string): boolean {
    return providerById(id)?.account === false || this.memory?.isConnected(id) === true;
  }

  // Whether your partner can: what their device says it has signed in to.
  partnerConnectedTo(id: string): boolean | null {
    const device = this.partner ? this.snapshot?.devices?.[this.partner.id] : undefined;
    if (!device) return null;
    return (device.connected ?? device.providers).includes(id);
  }

  // The film is held because your partner dropped out mid-film. Pressing
  // play keeps watching without them; they rejoin at the same moment.
  get waitingForPartner(): boolean {
    const room = this.snapshot;
    const partner = this.partner;
    if (!room || !partner || this.partnerOnline || room.phase !== 'playback') return false;
    return room.timeline.intent && !room.timeline.playing && (room.awaiting ?? []).includes(partner.id);
  }

  // The service being browsed or watched.
  get serviceName(): string {
    return providerById(this.snapshot?.provider)?.name ?? 'the service';
  }

  get status(): string {
    if (!this.connected) return 'Connecting to your room';
    const room = this.snapshot;
    if (!room) return 'Opening your room';
    const partnerName = this.partner ? displayName(this.partner) : null;
    const together = this.partnerOnline;
    if (room.phase === 'closingShare') return 'Stopping screen share';
    if (room.phase === 'lobby') {
      if (partnerName && !together) return `${partnerName} isn’t here yet`;
      return 'Pick a service to start';
    }
    if (room.phase === 'browsing') {
      if (this.isLead) return `You’re choosing on ${this.serviceName}`;
      const chooser = room.members.find((member) => member.id === room.leaderId);
      const name = chooser ? displayName(chooser) : partnerName ?? 'Your partner';
      return room.share.hidden ? `${name} is signing in` : `${name} is choosing on ${this.serviceName}`;
    }
    // A device that can't play the service doesn't hold the film.
    const cantWatch = (id: string) => room.players[id]?.status === 'blocked' && room.players[id]?.reason === 'unavailable';
    const provider = providerById(room.item?.provider ?? room.provider);
    if (cantWatch(this.me.id)) {
      const why = provider?.platforms.length === 1 && provider.platforms[0] === 'mac'
        ? `${this.serviceName} plays on Mac for now` : `${this.serviceName} can’t play on this device yet`;
      return together && partnerName ? `${why}. ${partnerName} is watching.` : `${why}.`;
    }
    const waiting = room.members.find((member) => {
      const player = room.players[member.id];
      if (cantWatch(member.id)) return false;
      return player?.online && (player.status === 'blocked' || (player.status === 'buffering' && player.reason === 'ad'));
    });
    if (waiting) {
      const player = room.players[waiting.id];
      const mine = waiting.id === this.me.id;
      if (player.reason === 'signin') return mine ? 'Sign in to keep watching' : `${displayName(waiting)} is signing in`;
      if (player.reason === 'ad') return mine ? 'Your ad is playing' : `${displayName(waiting)} is watching an ad`;
      return `${mine ? 'You' : displayName(waiting)}: ${playerDescription(player)}`;
    }
    if (room.timeline.playing && this.clock.serverTime(this.now()) < room.timeline.anchorMs) return together ? 'Starting together' : 'Starting';
    if (room.timeline.playing) {
      if (this.partner && together && cantWatch(this.partner.id)) {
        const platform = room.devices?.[this.partner.id]?.platform;
        const device = platform === 'android' ? 'phone' : platform === 'ios' ? 'iPad' : 'device';
        return `Watching. ${partnerName} can’t play ${this.serviceName} on their ${device}`;
      }
      if (together) return 'Watching together';
      return partnerName ? `Watching. ${partnerName} can join any time` : 'Watching';
    }
    if (room.timeline.intent) {
      if (this.waitingForPartner) return `${partnerName} lost connection`;
      return together ? 'Getting you both ready' : 'Getting ready';
    }
    return 'Paused';
  }

  open(takeover = false): void {
    if (this.running) return;
    this.running = true;
    this.active = true;
    this.failures = 0;
    this.openElsewhere = false;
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
    this.shareDeclined = this.shareKey();
    if (share.status === 'stopping') this.finishSharing(share);
    else this.send({ type: 'shareStop', shareId: share.id });
  }

  command(type: 'pass' | 'return' | 'play' | 'pause' | 'shareStart'): void {
    const revision = this.snapshot?.revision;
    if (revision === undefined) return;
    this.send({ type, revision });
  }

  // Opens a service from the lobby, making you the chooser.
  openService(provider: string): void {
    const revision = this.snapshot?.revision;
    if (revision === undefined) return;
    this.error = null;
    this.send({ type: 'open', revision, activity: 'watch', provider });
    this.changed();
  }

  // Picks a title from the cards: opens its service and starts it for both
  // of you, from the lobby.
  chooseTitle(provider: string, url: string, title: string, titleId?: string): void {
    this.error = null;
    this.send({ type: 'choose', provider, url, title, positionMs: 0, ...(titleId && { titleId }) });
    this.changed();
  }

  // Would you watch this? Tap again to take it back. When you both say yes
  // it's a match.
  togglePick(card: TitleCard): void {
    const mine = this.picked(card.id);
    this.send({ type: 'pick', id: card.id, title: card.title, kind: card.kind, poster: card.poster, picked: mine !== 'mine' && mine !== 'both' });
  }

  rate(stars: number): void {
    this.send({ type: 'rate', stars });
  }

  sendHeart(): void {
    this.send({ type: 'heart' });
  }

  // The chat is open (or closed). Opening it reads what's new.
  setChatVisible(open: boolean): void {
    if (this.chatVisible === open) return;
    this.chatVisible = open;
    if (open) {
      this.unread = 0;
      this.clearTimer('peek');
      this.peek = null;
      this.markRead(this.snapshot);
    }
    this.changed();
  }

  dismissPeek(): void {
    if (this.peek === null) return;
    this.clearTimer('peek');
    this.peek = null;
    this.changed();
  }

  // Marks a service as signed in to (or not), and tells the room.
  setServiceConnected(id: string, on: boolean): void {
    if (this.memory?.setConnected(id, on)) {
      this.sayHello();
      this.changed();
    }
  }

  // The cards screen's titles, made on first use.
  get titles(): TitleBrowser {
    this.titleBrowser ??= new TitleBrowser(this.api, this.token);
    return this.titleBrowser;
  }

  // Chooses the title the chooser started, from where their player was.
  choose(started: StartedTitle): void {
    const revision = this.snapshot?.revision;
    if (revision === undefined) return;
    this.send({ type: 'select', revision, url: started.url, title: started.title, positionMs: Math.round(Math.max(0, started.positionMs)) });
  }

  // The private sign-in sheet is open: it's never shared, so a share that
  // starts or runs meanwhile is hidden.
  setPrivateBrowsing(open: boolean): void {
    if (this.privateBrowsing === open) return;
    this.privateBrowsing = open;
    this.syncShareHidden();
    this.changed();
  }

  backToServices(): void {
    this.command('return');
  }

  letPartnerChoose(): void {
    this.command('pass');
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

  // An Android system prompt (screen-sharing consent, the mic permission)
  // stops the app's timers, so no pings go out while it is open. The room
  // keeps your place meanwhile (worker/lease.ts), and the silence doesn't
  // count against the connection.
  holdForPrompt(on: boolean): void {
    if (this.promptHeld === on) return;
    this.promptHeld = on;
    if (!on) {
      this.lastPong = this.now();
      this.nextPing = 0;
    }
    this.send({ type: 'hold', on });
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
    socket.onclose = (closed) => { void this.socketClosed(socket, closed?.refused === true); };
    this.tick(socket);
  }

  private tick(socket: SocketLike): void {
    this.tickTimer = null;
    if (this.socket !== socket) return;
    const time = this.now();
    if (!this.promptHeld && time - this.lastPong > silenceLimitMs) {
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

  private async socketClosed(socket: SocketLike, refused = false): Promise<void> {
    if (this.socket !== socket || !this.active) return;
    const wasConnected = this.connected;
    this.disconnectRoom();
    if (refused) {
      this.error = 'The room is open on your other device.';
      this.openElsewhere = true;
      this.running = false;
      this.changed();
      return;
    }
    if (wasConnected) this.error = 'Connection interrupted. Playback will wait for both of you.';
    this.changed();
    const allowed = await this.refreshAccess();
    if (!this.active || this.socket !== null || this.reconnectTimer !== null) return;
    if (allowed === 'paired') {
      this.error = null;
      this.running = false;
      this.changed();
      this.onPaired?.();
      return;
    }
    if (allowed === 'ended') {
      this.error = 'Room access ended. Go back and check your partner connection.';
      this.running = false;
      this.changed();
      this.onEnded?.();
      return;
    }
    this.failures += 1;
    if (this.failures >= noticeAfterFailures) {
      this.error = 'Can’t reach the room. Still trying to reconnect.';
      this.changed();
    }
    const waitMs = Math.min(500 * 2 ** (this.failures - 1), longestReconnectWaitMs);
    this.reconnectTimer = this.timers.setTimeout(() => this.connect(false), waitMs);
  }

  private async refreshAccess(): Promise<'allowed' | 'paired' | 'ended'> {
    try {
      const account = await this.api.request<Account>('v1/account', { token: this.token });
      if (account.pairId === this.pairId) return 'allowed';
      return this.pairId === null ? 'paired' : 'ended';
    } catch (error) {
      return error instanceof AuthRequiredError ? 'ended' : 'allowed';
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
        this.notice(previous, room);
        this.learnServices(room);
        this.ownsShare = event.ownsShare === true;
        this.sayHello();
        if (room.phase === 'lobby') this.shareDeclined = null;
        this.syncBrowser(room);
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
        this.autoShare(room);
        this.syncShareHidden();
        break;
      }
      case 'pong': {
        this.lastPong = this.now();
        this.clock.observe(event.serverTime, event.at, this.lastPong);
        break;
      }
      case 'heart':
        this.heartsReceived += 1;
        break;
      case 'signal': {
        if (event.mediaGeneration !== this.snapshot?.mediaGeneration) return;
        this.signals.push(event.signal);
        if (this.signals.length > maxQueuedSignals) this.signals.shift();
        if (this.mediaPrepared) void this.flushSignals();
        return;
      }
      case 'error': {
        this.error = event.error;
        if (this.waitingForShareReply) this.shareDeclined = this.shareKey();
        if (this.snapshot?.share.status !== 'starting') {
          this.requestedShare = false;
          this.waitingForShareReply = false;
        }
        break;
      }
    }
    this.changed();
  }

  // Tells the room what this device can play and which services you're signed
  // in to, again whenever that changes.
  private sayHello(): void {
    if (!this.socket) return;
    const services = servicesFor(this.platform);
    const connected = services.filter(({ id }) => this.connectedTo(id)).map(({ id }) => id);
    const tz = this.timeZone();
    const key = JSON.stringify([[...connected].sort(), tz]);
    if (this.helloSocket === this.socket && this.helloKey === key) return;
    this.helloSocket = this.socket;
    this.helloKey = key;
    this.send({ type: 'hello', platform: this.platform, providers: services.map(({ id }) => id), connected, ...(tz && { tz }) });
  }

  // A service that plays for you is one you're signed in to; one that asks
  // you to sign in isn't.
  private learnServices(room: RoomSnapshot): void {
    const provider = providerById(room.item?.provider);
    const mine = room.players[this.me.id];
    if (!this.memory || !provider || provider.account === false || room.phase !== 'playback' || !mine) return;
    if (mine.status === 'ready') this.memory.setConnected(provider.id, true);
    else if (mine.status === 'blocked' && mine.reason === 'signin') this.memory.setConnected(provider.id, false);
  }

  private get roomKey(): string {
    return this.pairId ?? 'solo';
  }

  private markRead(room: RoomSnapshot | null): void {
    const last = room?.messages.at(-1);
    if (last) this.memory?.markRead(this.roomKey, last.id);
  }

  // Your partner's new messages, and their arrival, as short alerts.
  private notice(previous: RoomSnapshot | null, room: RoomSnapshot): void {
    const partner = this.partner;
    if (!partner) return;
    const theirs = (message: ChatMessage) => message.userId !== this.me.id;
    if (!previous) {
      // The first look at the room: notes left while you were away are
      // everything after the last one you read.
      const read = this.memory?.lastRead(this.roomKey) ?? null;
      if (read !== null && !this.chatVisible) {
        const at = room.messages.findIndex((message) => message.id === read);
        this.unread = room.messages.slice(at + 1).filter(theirs).length;
      } else if (this.chatVisible) {
        this.markRead(room);
      }
    } else {
      const known = new Set(previous.messages.map(({ id }) => id));
      const fresh = room.messages.filter((message) => !known.has(message.id) && theirs(message));
      if (fresh.length > 0) {
        if (this.chatVisible) {
          this.markRead(room);
        } else {
          this.unread += fresh.length;
          this.peek = fresh[fresh.length - 1];
          this.startTimer('peek');
        }
      }
      if (previous.players[partner.id]?.online === false && room.players[partner.id]?.online === true) {
        this.arrival = { at: this.now() };
        this.startTimer('arrival');
      }
    }
  }

  private startTimer(which: 'peek' | 'arrival'): void {
    this.clearTimer(which);
    const handle = this.timers.setTimeout(() => {
      if (which === 'peek') {
        this.peekTimer = null;
        this.peek = null;
      } else {
        this.arrivalTimer = null;
        this.arrival = null;
      }
      this.changed();
    }, alertForMs);
    if (which === 'peek') this.peekTimer = handle;
    else this.arrivalTimer = handle;
  }

  private clearTimer(which: 'peek' | 'arrival'): void {
    const handle = which === 'peek' ? this.peekTimer : this.arrivalTimer;
    if (handle !== null) this.timers.clearTimeout(handle);
    if (which === 'peek') this.peekTimer = null;
    else this.arrivalTimer = null;
  }

  // The chooser's browser shows the service while choosing; everyone's shows
  // the title while watching. The partner watches the share instead of
  // browsing, and the lobby has no browser.
  private syncBrowser(room: RoomSnapshot): void {
    const browser = this.browser;
    if (room.phase === 'browsing' && this.isLead) {
      const provider = providerById(room.provider);
      if (!provider) return;
      if (browser.providerId !== provider.id) browser.open(provider, homeUrl(provider, this.api.base, this.platform), 'browse');
    } else if (room.phase === 'playback' && room.item) {
      const provider = providerById(room.item.provider);
      // A service this device can't play isn't opened: the room says why.
      if (!provider || !browser.canPlay(provider.id)) browser.close();
      else if (browser.providerId !== provider.id) browser.open(provider, room.item.url, 'watch');
    } else if (room.phase === 'lobby' || room.phase === 'browsing') {
      browser.close();
    }
  }

  private shareKey(): string | null {
    const room = this.snapshot;
    return room && room.phase !== 'lobby' ? `${room.leaderId}|${room.provider}` : null;
  }

  // Your partner sees what you're choosing as soon as you start browsing.
  private autoShare(room: RoomSnapshot): void {
    if (!this.isLead || room.phase !== 'browsing' || !this.partnerOnline || room.share.status !== 'off') return;
    if (this.waitingForShareReply || this.captureStart || this.captureStop || this.leaving) return;
    if (this.shareDeclined !== null && this.shareDeclined === this.shareKey()) return;
    this.startSharing();
  }

  // Sign-in pages stay private: the share goes blank until they're done.
  private syncShareHidden(): void {
    const room = this.snapshot;
    const hidden = (this.browser.signin || this.privateBrowsing) && room?.phase === 'browsing' && this.isLead;
    if (hidden !== this.localHidden) {
      this.localHidden = hidden;
      this.media.setScreenShareHidden(hidden);
    }
    if (!room || !this.ownsShare || (room.share.status !== 'starting' && room.share.status !== 'live')) return;
    const key = `${room.share.id}:${hidden}`;
    if (room.share.hidden === hidden || this.sentHidden === key) return;
    this.sentHidden = key;
    this.send({ type: 'shareHidden', shareId: room.share.id, hidden });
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
    const partner = this.partner;
    if (this.mediaConnection || this.mediaPrepared || !partner || !this.partnerOnline) return;
    const epoch = this.mediaEpoch;
    this.mediaConnection = (async () => {
      try {
        const relay = await this.api.request<{ iceServers: IceServer[] }>('v1/room/relay', { method: 'POST', token: this.token });
        if (epoch !== this.mediaEpoch) return;
        this.signalGeneration = this.snapshot?.mediaGeneration ?? null;
        await this.media.connect(relay.iceServers, this.me.id < partner.id);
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
