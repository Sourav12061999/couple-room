import type { CatalogItem } from './catalog';

export interface RoomMember { id: string; email: string }
export type Members = [RoomMember, RoomMember];
export type PlayerFailure = 'region' | 'subscription' | 'edition' | 'unavailable' | 'playback';
export type PlayerReport = 'ready' | 'buffering' | 'blocked' | 'ended';

export interface PlayerState {
  online: boolean;
  status: 'idle' | 'loading' | PlayerReport;
  reason?: PlayerFailure;
}

export interface Timeline {
  positionMs: number;
  anchorMs: number;
  playing: boolean;
  intent: boolean;
}

interface ShareState {
  id: number;
  status: 'off' | 'starting' | 'live' | 'stopping';
  acknowledged: string[];
  ownerInstance: string | null;
}

export interface ChatMessage { id: string; userId: string; text: string; at: number }
export interface RoomState {
  revision: number;
  generation: number;
  mediaGeneration: number;
  members: Members;
  leaderId: string;
  phase: 'browsing' | 'closingShare' | 'playback';
  share: ShareState;
  item: CatalogItem | null;
  pendingItem: CatalogItem | null;
  timeline: Timeline;
  players: Record<string, PlayerState>;
  messages: ChatMessage[];
}

export type RoomCommand =
  | { type: 'pass' | 'return' | 'shareStart' | 'play' | 'pause'; revision: number }
  | { type: 'select'; revision: number; itemId: string }
  | { type: 'seek'; revision: number; positionMs: number }
  | { type: 'shareLive' | 'shareStop' | 'shareStopped'; shareId: number }
  | { type: 'player'; generation: number; status: PlayerReport; positionMs: number; reason?: PlayerFailure }
  | { type: 'chat'; text: string };

const startLeadMs = 900;
const readinessToleranceMs = 500;

function timeline(at: number): Timeline {
  return { positionMs: 0, anchorMs: at, playing: false, intent: false };
}

export function createRoom(members: Members, at: number): RoomState {
  return {
    revision: 0, generation: 0, mediaGeneration: 0, members, leaderId: members[0].id, phase: 'browsing',
    share: { id: 0, status: 'off', acknowledged: [], ownerInstance: null }, item: null, pendingItem: null,
    timeline: timeline(at),
    players: Object.fromEntries(members.map(({ id }) => [id, { online: false, status: 'idle' }])),
    messages: [],
  };
}

export function positionAt(room: RoomState, at: number): number {
  const elapsed = room.timeline.playing ? Math.max(0, at - room.timeline.anchorMs) : 0;
  return Math.min(room.item?.durationMs ?? 0, room.timeline.positionMs + elapsed);
}

function separateGeneration(room: RoomState, positionMs: number, at: number) {
  room.generation += 1;
  room.timeline = { ...room.timeline, positionMs, anchorMs: at, playing: false };
  for (const member of room.members) {
    const { online } = room.players[member.id];
    room.players[member.id] = { online, status: room.item && online ? 'loading' : 'idle' };
  }
}

function loadSelected(room: RoomState, item: CatalogItem, at: number) {
  room.item = item;
  room.pendingItem = null;
  room.phase = 'playback';
  room.timeline = { ...timeline(at), intent: true };
  separateGeneration(room, 0, at);
}

function scheduleStart(room: RoomState, at: number) {
  if (!room.timeline.intent || room.timeline.playing) return;
  const bothReady = room.members.every(({ id }) => room.players[id].online && room.players[id].status === 'ready');
  if (bothReady) {
    room.timeline = { ...room.timeline, playing: true, anchorMs: at + startLeadMs };
  }
}

function stopShare(room: RoomState) {
  if (room.share.status === 'off' || room.share.status === 'stopping') return;
  room.share = { ...room.share, status: 'stopping', acknowledged: [] };
  room.phase = 'closingShare';
}

export function presence(state: RoomState, userId: string, online: boolean, at: number): RoomState {
  if (!state.members.some((member) => member.id === userId) || state.players[userId].online === online) return state;
  const room = structuredClone(state);
  room.players[userId] = { online, status: online && room.item ? 'loading' : 'idle' };
  room.mediaGeneration += 1;
  if (!online) {
    stopShare(room);
    if (room.phase === 'playback') separateGeneration(room, positionAt(state, at), at);
  }
  room.revision += 1;
  return room;
}

export function reconcilePresence(room: RoomState, liveUsers: readonly string[], at: number): RoomState {
  return room.members.reduce((current, { id }) =>
    current.players[id].online && !liveUsers.includes(id) ? presence(current, id, false, at) : current, room);
}

type Decision = { state: RoomState; error?: string };

export function applyCommand(state: RoomState, userId: string, command: RoomCommand, at: number, items: readonly CatalogItem[], instanceId = userId): Decision {
  const reject = (error: string): Decision => ({ state, error });
  const ignore = { state };
  const other = state.members.find((member) => member.id !== userId);
  if (!other || !state.members.some((member) => member.id === userId) || !state.players[userId].online) {
    return reject('Reconnect to the room first.');
  }
  if ('revision' in command && command.revision !== state.revision) return reject('The room changed. Try again.');
  const lead = state.leaderId === userId;
  const room = structuredClone(state);

  switch (command.type) {
    case 'pass':
      if (!lead || room.phase !== 'browsing' || room.share.status !== 'off') return reject('Stop sharing before passing control.');
      room.leaderId = other.id;
      break;
    case 'shareStart':
      if (!lead || room.phase !== 'browsing' || room.share.status !== 'off') return reject('Only the browsing partner can share.');
      if (!room.players[other.id].online) return reject('Wait for your partner to join.');
      room.share = { id: room.share.id + 1, status: 'starting', acknowledged: [], ownerInstance: instanceId };
      break;
    case 'shareLive':
      if (!lead || room.share.ownerInstance !== instanceId || room.share.id !== command.shareId || room.share.status !== 'starting') return ignore;
      room.share.status = 'live';
      break;
    case 'shareStop':
      if (!lead || room.share.id !== command.shareId || room.share.status === 'off' || room.share.status === 'stopping') return ignore;
      stopShare(room);
      break;
    case 'shareStopped':
      if (room.share.id !== command.shareId || room.share.status !== 'stopping' || room.share.acknowledged.includes(userId)) return ignore;
      if (lead && room.share.ownerInstance !== instanceId) return reject('Stop sharing on the device that started the share.');
      room.share.acknowledged.push(userId);
      if (room.share.acknowledged.length === room.members.length) {
        room.share = { ...room.share, status: 'off', acknowledged: [], ownerInstance: null };
        if (room.pendingItem) loadSelected(room, room.pendingItem, at);
        else room.phase = 'browsing';
      }
      break;
    case 'select': {
      if (!lead || room.phase !== 'browsing') return reject('Only the browsing partner can choose a video.');
      const item = items.find((entry) => entry.id === command.itemId);
      if (!item) return reject('This video is unavailable. Choose another.');
      if (room.share.status === 'off') loadSelected(room, item, at);
      else {
        room.pendingItem = item;
        stopShare(room);
      }
      break;
    }
    case 'return':
      if (!lead || room.phase !== 'playback') return reject('The browsing partner can return to discovery.');
      room.item = null;
      room.phase = 'browsing';
      room.timeline = timeline(at);
      separateGeneration(room, 0, at);
      break;
    case 'play':
      if (!room.item || room.phase !== 'playback') return reject('Choose a video first.');
      if (room.timeline.positionMs >= room.item.durationMs) separateGeneration(room, 0, at);
      room.timeline.intent = true;
      scheduleStart(room, at);
      break;
    case 'pause':
      if (!room.item || room.phase !== 'playback') return reject('Choose a video first.');
      room.timeline.intent = false;
      separateGeneration(room, positionAt(room, at), at);
      break;
    case 'seek':
      if (!room.item || room.phase !== 'playback') return reject('Choose a video first.');
      separateGeneration(room, Math.max(0, Math.min(room.item.durationMs, command.positionMs)), at);
      break;
    case 'player': {
      if (!room.item || room.phase !== 'playback' || room.generation !== command.generation) return ignore;
      if (command.status === 'ready' && !room.timeline.playing && Math.abs(command.positionMs - room.timeline.positionMs) > readinessToleranceMs) return ignore;
      if (room.players[userId].status === command.status && room.players[userId].reason === command.reason) return ignore;
      if (command.status === 'ended') {
        if (positionAt(room, at) < room.item.durationMs - 1_500) return ignore;
        room.timeline = { positionMs: room.item.durationMs, anchorMs: at, playing: false, intent: false };
      } else if (command.status !== 'ready' && room.timeline.playing) {
        const current = positionAt(room, at);
        separateGeneration(room, Math.min(current, Math.max(0, command.positionMs)), at);
      }
      room.players[userId] = { online: true, status: command.status, reason: command.status === 'blocked' ? command.reason ?? 'playback' : undefined };
      scheduleStart(room, at);
      break;
    }
    case 'chat': {
      const message = command.text.trim();
      if (!message || message.length > 500) return reject('Keep messages between 1 and 500 characters.');
      room.messages = [...room.messages.slice(-49), { id: crypto.randomUUID(), userId, text: message, at }];
      return { state: room };
    }
  }

  room.revision += 1;
  return { state: room };
}

export function publicRoom({ pendingItem: _pendingItem, share: { ownerInstance: _ownerInstance, ...share }, ...visible }: RoomState) {
  return { ...visible, share };
}
