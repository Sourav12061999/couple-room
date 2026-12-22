import { getRoomAccess, type AccountEnv } from './accounts';
import { leaseEnds, leaseMs, withHold } from './lease';
import { enabledProviders } from './providers';
import {
  applyCommand, createRoom, normalized, presence, publicRoom, reconcilePresence,
  type DeviceInfo, type Members, type PlayerReason, type PlayerReport, type RoomCommand, type RoomState,
} from './room-state';

type RoomEnv = AccountEnv & { APP_ENV?: string; TEST_MEDIA_ENABLED?: string };
interface Connection {
  userId: string;
  sessionId: string;
  deviceId: string;
  instanceId: string;
  // The address the app reached this server on, where the sample service lives.
  origin: string;
  expiresAt: number;
  seenAt: number;
  // Set while a system prompt keeps the app from pinging (lease.ts).
  heldUntil?: number;
  rateStart: number;
  messages: number;
  lastRelay: number;
  lastHeart?: number;
}
interface RoomRecord { room: RoomState | null; pairId: string | null; closed: boolean; revoked: Record<string, number> }

function integer(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

const shortText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max;

function parseCommand(value: Record<string, unknown>): RoomCommand | null {
  const { type, revision, shareId, generation, status, reason, positionMs, durationMs, text } = value;
  if (type === 'pick' && shortText(value.id, 40) && shortText(value.title, 300) && typeof value.picked === 'boolean'
    && (value.kind === 'movie' || value.kind === 'series') && (value.poster == null || shortText(value.poster, 500))) {
    return { type, id: value.id, title: value.title, kind: value.kind, poster: value.poster ?? null, picked: value.picked };
  }
  if (type === 'rate' && typeof value.stars === 'number' && Number.isFinite(value.stars)) return { type, stars: value.stars };
  if ((type === 'shareStart' || type === 'pass' || type === 'return' || type === 'play' || type === 'pause') && integer(revision)) return { type, revision };
  const platforms: readonly unknown[] = ['mac', 'android', 'ios'] satisfies DeviceInfo['platform'][];
  const { platform, providers } = value;
  const { connected, tz } = value;
  const idList = (list: unknown): list is string[] => Array.isArray(list) && list.length <= 12 && list.every((id) => shortText(id, 20));
  if (type === 'hello' && platforms.includes(platform) && idList(providers) && (connected === undefined || idList(connected))
    && (tz === undefined || (shortText(tz, 64) && /^[A-Za-z0-9_+\-/]+$/.test(tz)))) {
    return { type, platform: platform as DeviceInfo['platform'], providers, connected, tz };
  }
  const { activity, provider } = value;
  if (type === 'open' && integer(revision) && activity === 'watch' && shortText(provider, 20)) return { type, revision, activity, provider };
  const { url, title } = value;
  if (type === 'select' && integer(revision) && shortText(url, 2_000) && shortText(title, 300) && integer(positionMs)) {
    return { type, revision, url, title, positionMs };
  }
  if (type === 'choose' && shortText(provider, 20) && shortText(url, 2_000) && shortText(title, 300) && integer(positionMs)
    && (value.titleId === undefined || shortText(value.titleId, 40))) {
    return { type, provider, url, title, positionMs, titleId: value.titleId };
  }
  if (type === 'seek' && integer(revision) && integer(positionMs)) return { type, revision, positionMs };
  if ((type === 'shareLive' || type === 'shareStop' || type === 'shareStopped') && integer(shareId)) return { type, shareId };
  if (type === 'shareHidden' && integer(shareId) && typeof value.hidden === 'boolean') return { type, shareId, hidden: value.hidden };
  if (type === 'chat' && typeof text === 'string' && text.length <= 500) return { type, text };
  const reports: readonly unknown[] = ['ready', 'buffering', 'blocked', 'ended'] satisfies PlayerReport[];
  const reasons: readonly unknown[] = ['region', 'subscription', 'edition', 'unavailable', 'playback', 'ad', 'signin'] satisfies PlayerReason[];
  if (type === 'player' && integer(generation) && integer(positionMs) && reports.includes(status)
    && (reason === undefined || reasons.includes(reason)) && (durationMs === undefined || integer(durationMs))) {
    return { type, generation, positionMs, durationMs, status: status as PlayerReport, reason: reason as PlayerReason | undefined };
  }
  return null;
}

function parseSignal(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const { kind, sdp, candidate, sdpMid, sdpMLineIndex } = value as Record<string, unknown>;
  if ((kind === 'offer' || kind === 'answer') && typeof sdp === 'string' && sdp.length <= 15_000) return { kind, sdp };
  if (kind === 'ice' && typeof candidate === 'string' && candidate.length <= 1500 && integer(sdpMLineIndex) && sdpMLineIndex <= 16 && (sdpMid == null || (typeof sdpMid === 'string' && sdpMid.length <= 64))) {
    return { kind, candidate, sdpMid: sdpMid ?? null, sdpMLineIndex };
  }
  return null;
}

// The room protocol the apps speak. Apps from before the services send no
// version: they can't read this room, so they're told to update.
export const roomProtocol = '2';
const updateMessage = 'Update Couple Room to keep watching together.';

type Attachment = Connection | { outdated: true } | null;

function tag(socket: WebSocket): Connection | null {
  const attachment = socket.deserializeAttachment() as Attachment;
  return attachment && 'userId' in attachment ? attachment : null;
}

function outdated(socket: WebSocket): boolean {
  const attachment = socket.deserializeAttachment() as Attachment;
  return attachment !== null && 'outdated' in attachment;
}

function event(socket: WebSocket, value: object) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(value));
}

export class WatchRoom {
  private record: RoomRecord = { room: null, pairId: null, closed: false, revoked: {} };

  constructor(private context: DurableObjectState, private env: RoomEnv) {
    void context.blockConcurrencyWhile(async () => {
      this.record = await context.storage.get<RoomRecord>('room') ?? this.record;
      if (this.record.room) {
        this.record.room = normalized(this.record.room);
        await this.refreshPresence(Date.now());
      }
    });
  }

  private async persist() {
    await this.context.storage.put('room', this.record);
  }

  private live(socket: WebSocket, now: number): Connection | null {
    const info = socket.readyState === WebSocket.OPEN ? tag(socket) : null;
    if (!info || info.expiresAt <= now || leaseEnds(info) <= now || (this.record.revoked[info.sessionId] ?? 0) > now) return null;
    return info;
  }

  private active(userId: string, now = Date.now()) {
    return this.context.getWebSockets(userId).find((socket) => this.live(socket, now));
  }

  private async refreshPresence(now: number) {
    const room = this.record.room;
    if (!room) return;
    const current = reconcilePresence(room, room.members.filter(({ id }) => this.active(id, now)).map(({ id }) => id), now);
    if (current !== room) {
      this.record.room = current;
      await this.persist();
      this.publish();
    }
  }

  private publish() {
    if (!this.record.room) return;
    const room = this.record.room;
    const serverTime = Date.now();
    for (const socket of this.context.getWebSockets()) {
      const connection = this.live(socket, serverTime);
      if (connection) {
        const ownsShare = connection.userId === room.leaderId && connection.instanceId === room.share.ownerInstance;
        event(socket, { type: 'state', room: publicRoom(room, connection.userId), serverTime, ownsShare });
      }
    }
  }

  private async scheduleLeaseCheck() {
    if (await this.context.storage.getAlarm() === null && this.context.getWebSockets().some((socket) => socket.readyState === WebSocket.OPEN)) {
      await this.context.storage.setAlarm(Date.now() + leaseMs);
    }
  }

  async fetch(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/revoke' && request.method === 'POST') {
      const { sessionId, userId, reason } = await request.json<{ sessionId?: string; userId?: string; reason?: string }>();
      if (reason === 'paired') {
        // A room of your own closes when you pair; the app reopens the shared
        // room. It stays usable in case the pair later ends.
        this.record.room = null;
        for (const socket of this.context.getWebSockets()) socket.close(4004, 'Paired');
        await this.context.storage.deleteAlarm();
        await this.persist();
        return new Response(null, { status: 204 });
      }
      if (!sessionId) {
        this.record.closed = true;
        this.record.room = null;
        this.record.revoked = {};
        for (const socket of this.context.getWebSockets()) socket.close(4003, 'Pair ended');
        await this.context.storage.deleteAlarm();
      } else {
        const now = Date.now();
        const socket = userId ? this.active(userId, now) : undefined;
        this.record.revoked = Object.fromEntries(Object.entries(this.record.revoked).filter(([, expires]) => now < expires));
        this.record.revoked[sessionId] = now + 86_400_000;
        if (socket && tag(socket)?.sessionId === sessionId) {
          socket.close(4003, 'Signed out');
          if (this.record.room && userId) this.record.room = presence(this.record.room, userId, false, Date.now());
        }
      }
      await this.persist();
      this.publish();
      return new Response(null, { status: 204 });
    }
    if (this.record.closed) return Response.json({ error: 'This pair has ended.' }, { status: 403 });

    if (path === '/relay' && request.method === 'POST') {
      const { userId, sessionId } = await request.json<{ userId: string; sessionId: string }>();
      const socket = this.active(userId);
      const detail = socket ? tag(socket) : null;
      if (!socket || !detail || detail.sessionId !== sessionId || leaseEnds(detail) <= Date.now()) {
        return Response.json({ error: 'Join the room before connecting media.' }, { status: 403 });
      }
      if (Date.now() - detail.lastRelay < 2_000) return Response.json({ error: 'Wait a moment and retry.' }, { status: 429 });
      socket.serializeAttachment({ ...detail, lastRelay: Date.now() });
      return new Response(null, { status: 204 });
    }

    if (path !== '/connect' || request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return Response.json({ error: 'Room endpoint requires a WebSocket.' }, { status: 426 });
    }
    const pairId = request.headers.get('x-room-pair')!;
    const userId = request.headers.get('x-room-user')!;
    const sessionId = request.headers.get('x-room-session')!;
    const deviceId = request.headers.get('x-room-device')!;
    const instanceId = request.headers.get('x-room-instance')!;
    const expiresAt = Number(request.headers.get('x-room-expiry'));
    const members = JSON.parse(request.headers.get('x-room-members')!) as Members;
    const origin = request.headers.get('x-room-origin') ?? '';
    const now = Date.now();
    if (expiresAt <= now || (this.record.revoked[sessionId] ?? 0) > now || !members.some(({ id }) => id === userId)) {
      return Response.json({ error: 'Room access expired.' }, { status: 403 });
    }
    if (request.headers.get('x-room-protocol') !== roomProtocol) {
      // An old app keeps this socket open, sees why it can't join, and
      // doesn't take over or count as being in the room.
      const sockets = new WebSocketPair();
      this.context.acceptWebSocket(sockets[1], ['outdated']);
      sockets[1].serializeAttachment({ outdated: true });
      event(sockets[1], { type: 'error', error: updateMessage });
      return new Response(null, { status: 101, webSocket: sockets[0] });
    }
    this.record.pairId = pairId;
    this.record.room ??= createRoom(members, now);
    await this.refreshPresence(now);
    if (this.record.closed || !this.record.room || (this.record.revoked[sessionId] ?? 0) > now) {
      return Response.json({ error: 'Room access expired.' }, { status: 403 });
    }
    const old = this.active(userId, now);
    if (old) {
      const sharePending = this.record.room.leaderId === userId && this.record.room.share.ownerInstance && !this.record.room.share.acknowledged.includes(userId);
      const ownsShare = sharePending && this.record.room.share.ownerInstance === instanceId;
      // The same device reconnecting is the app restarting: its old capture
      // went with it, and dropping the old connection counts as stopping it.
      const sameDevice = tag(old)?.deviceId === deviceId;
      if (sharePending && !ownsShare && !sameDevice && tag(old)?.instanceId === this.record.room.share.ownerInstance) {
        return Response.json({ error: 'Stop sharing on the original device before switching.', code: 'share-active' }, { status: 409 });
      }
      if (tag(old)?.deviceId !== deviceId && request.headers.get('x-room-takeover') !== '1' && !ownsShare) {
        return Response.json({ error: 'The room is open on your other device.', code: 'device-active' }, { status: 409 });
      }
      old.close(4001, 'Room opened on another connection');
      this.record.room = presence(this.record.room, userId, false, now);
    }
    const sockets = new WebSocketPair();
    const server = sockets[1];
    this.context.acceptWebSocket(server, [userId]);
    server.serializeAttachment({ userId, sessionId, deviceId, instanceId, origin, expiresAt, seenAt: now, rateStart: now, messages: 0, lastRelay: 0 } satisfies Connection);
    this.record.room = presence(this.record.room, userId, true, now);
    await this.persist();
    await this.scheduleLeaseCheck();
    this.publish();
    return new Response(null, { status: 101, webSocket: sockets[0] });
  }

  async webSocketMessage(socket: WebSocket, payload: string | ArrayBuffer) {
    const now = Date.now();
    if (outdated(socket)) {
      if (typeof payload === 'string' && payload.length <= 200 && /"type"\s*:\s*"ping"/.test(payload)) {
        const at = (JSON.parse(payload) as { at?: unknown }).at;
        if (typeof at === 'number' && Number.isFinite(at)) event(socket, { type: 'pong', at, serverTime: now });
      }
      return;
    }
    const details = this.live(socket, now);
    if (!details || this.record.closed) {
      socket.close(4003, 'Room access expired');
      await this.remove(socket);
      return;
    }
    if (this.active(details.userId, now) !== socket) return;
    if (typeof payload !== 'string' || payload.length > 20_000) return;
    if (now - details.rateStart >= 1_000) {
      details.rateStart = now;
      details.messages = 0;
    }
    details.messages += 1;
    if (details.messages > 60) {
      socket.close(4008, 'Too many room messages');
      await this.remove(socket);
      return;
    }
    details.seenAt = now;
    socket.serializeAttachment(details);
    await this.refreshPresence(now);
    const room = this.record.room;
    if (!room || this.active(details.userId) !== socket) return;
    let object: Record<string, unknown>;
    try {
      const decoded: unknown = JSON.parse(payload);
      if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return;
      object = decoded as Record<string, unknown>;
    } catch {
      return;
    }
    if (object.type === 'ping' && typeof object.at === 'number' && Number.isFinite(object.at)) {
      event(socket, { type: 'pong', at: object.at, serverTime: now });
      return;
    }
    if (object.type === 'hold' && typeof object.on === 'boolean') {
      socket.serializeAttachment(withHold(details, object.on, now));
      return;
    }
    if (object.type === 'signal') {
      const signal = parseSignal(object.signal);
      const partner = room.members.find(({ id }) => id !== details.userId);
      const peer = partner ? this.active(partner.id) : undefined;
      if (signal && peer && object.mediaGeneration === room.mediaGeneration) {
        event(peer, { type: 'signal', signal, mediaGeneration: room.mediaGeneration });
      }
      return;
    }
    if (object.type === 'heart') {
      // A heart is for the moment: it is passed on, never kept.
      const partner = room.members.find(({ id }) => id !== details.userId);
      const peer = partner ? this.active(partner.id) : undefined;
      if (peer && now - (details.lastHeart ?? 0) >= 400) {
        socket.serializeAttachment({ ...details, lastHeart: now });
        event(peer, { type: 'heart', at: now });
      }
      return;
    }
    const command = parseCommand(object);
    if (!command) return;
    const decision = applyCommand(room, details.userId, command, now, enabledProviders(this.env), details.origin ?? '', details.instanceId);
    if (decision.error) event(socket, { type: 'error', error: decision.error });
    if (decision.state === room) return;
    this.record.room = decision.state;
    await this.persist();
    this.publish();
  }

  private async remove(socket: WebSocket) {
    const connection = tag(socket);
    if (!connection || !this.record.room) return;
    const other = this.active(connection.userId);
    if (other && other !== socket) return;
    const next = presence(this.record.room, connection.userId, false, Date.now());
    if (next === this.record.room) return;
    this.record.room = next;
    await this.persist();
    this.publish();
  }

  async webSocketClose(socket: WebSocket, code: number, reason: string) {
    if (socket.readyState === WebSocket.CLOSING) socket.close(code === 1005 || code === 1006 || code === 1015 ? 1000 : code, reason);
    await this.remove(socket);
  }

  async webSocketError(socket: WebSocket) {
    socket.close(1011, 'Room connection interrupted');
    await this.remove(socket);
  }

  async alarm() {
    let next = Infinity;
    for (const socket of this.context.getWebSockets()) {
      const connection = tag(socket);
      if (!connection || socket.readyState !== WebSocket.OPEN) continue;
      const now = Date.now();
      const deadline = Math.min(connection.expiresAt, leaseEnds(connection));
      if (deadline <= now) {
        socket.close(4000, 'Room connection expired');
        await this.remove(socket);
        continue;
      }
      const access = await getRoomAccess(this.env, connection.userId, connection.sessionId);
      if (access?.id !== this.record.pairId && socket.readyState === WebSocket.OPEN) {
        if (access && !access.solo) socket.close(4004, 'Paired');
        else socket.close(4003, 'Pair ended');
        await this.remove(socket);
        continue;
      }
      next = Math.min(next, deadline);
    }
    if (Number.isFinite(next)) await this.context.storage.setAlarm(next);
  }
}
