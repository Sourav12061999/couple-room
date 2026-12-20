import { validateSelection, type Provider } from './providers';

export interface RoomMember { id: string; email: string }
// One member before pairing (a room of your own), two once paired.
export type Members = RoomMember[];
export type PlayerFailure = 'region' | 'subscription' | 'edition' | 'unavailable' | 'playback';
// Why a player is waiting: an ad (buffering) or a signed-out account (blocked).
export type PlayerReason = PlayerFailure | 'ad' | 'signin';
export type PlayerReport = 'ready' | 'buffering' | 'blocked' | 'ended';

export interface PlayerState {
  online: boolean;
  status: 'idle' | 'loading' | PlayerReport;
  reason?: PlayerReason;
}

// A title on a streaming service. Its length is unknown (0) until a player
// reports it.
export interface WatchItem { id: string; provider: string; title: string; url: string; durationMs: number }

// What a member's device can do, so the room never opens a service one of
// you can't watch.
// `connected` is the services its owner has signed in to (the ones that need
// no sign-in are always there); `tz` is where they are, for the time they see
// on their partner.
export interface DeviceInfo { platform: 'mac' | 'android' | 'ios'; providers: string[]; connected?: string[]; tz?: string }

// A title from the catalog that one of you would watch, by its catalog id so
// a series can be picked too. Picking the same title is a match; nothing
// starts until someone chooses an episode or film to watch.
export interface PickedTitle { id: string; title: string; kind: 'movie' | 'series'; poster: string | null }
const maxPicks = 40;
const catalogId = /^[A-Za-z0-9_.:-]{1,40}$/;

// What happens once a share has stopped on both devices.
type After = { kind: 'item'; item: WatchItem; positionMs: number } | { kind: 'lobby' } | { kind: 'lead'; userId: string };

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
  // The chooser's screen is hidden while they sign in to their account.
  hidden: boolean;
}

export interface ChatMessage { id: string; userId: string; text: string; at: number }
export interface RoomState {
  revision: number;
  generation: number;
  mediaGeneration: number;
  members: Members;
  leaderId: string;
  // The lobby is where an activity is picked. Watching moves through
  // browsing (one of you choosing), closingShare and playback. A game will
  // add its own phase and be opened from the lobby.
  phase: 'lobby' | 'browsing' | 'closingShare' | 'playback';
  provider: string | null;
  share: ShareState;
  item: WatchItem | null;
  timeline: Timeline;
  players: Record<string, PlayerState>;
  messages: ChatMessage[];
  // Members a held film waits for: someone who dropped out while it was
  // meant to play. Anyone else who is away doesn't hold up the film.
  awaiting: string[];
  devices: Record<string, DeviceInfo>;
  after: After | null;
  // What each of you would watch, and the title you both picked most recently.
  picks: Record<string, PickedTitle[]>;
  match: PickedTitle | null;
  // The film has played to its end on this room; ratings are for it.
  finished: boolean;
  ratings: Record<string, number>;
}

export type RoomCommand =
  | { type: 'hello'; platform: DeviceInfo['platform']; providers: string[]; connected?: string[]; tz?: string }
  | { type: 'open'; revision: number; activity: 'watch'; provider: string }
  | { type: 'pass' | 'return' | 'shareStart' | 'play' | 'pause'; revision: number }
  | { type: 'select'; revision: number; url: string; title: string; positionMs: number }
  // A title picked from the catalog: opens its service and starts it for both
  // of you in one step, from the lobby or from browsing a service.
  | { type: 'choose'; provider: string; url: string; title: string; positionMs: number; titleId?: string }
  | { type: 'seek'; revision: number; positionMs: number }
  | { type: 'shareLive' | 'shareStop' | 'shareStopped'; shareId: number }
  | { type: 'shareHidden'; shareId: number; hidden: boolean }
  | { type: 'player'; generation: number; status: PlayerReport; positionMs: number; durationMs?: number; reason?: PlayerReason }
  | { type: 'chat'; text: string }
  // Would you watch this? A matching pick from your partner is a match.
  | { type: 'pick'; id: string; title: string; kind: 'movie' | 'series'; poster: string | null; picked: boolean }
  | { type: 'rate'; stars: number };

const startLeadMs = 900;
const readinessToleranceMs = 500;

function timeline(at: number): Timeline {
  return { positionMs: 0, anchorMs: at, playing: false, intent: false };
}

export function createRoom(members: Members, at: number): RoomState {
  return {
    revision: 0, generation: 0, mediaGeneration: 0, members, leaderId: members[0].id, phase: 'lobby', provider: null,
    share: { id: 0, status: 'off', acknowledged: [], ownerInstance: null, hidden: false }, item: null,
    timeline: timeline(at),
    players: Object.fromEntries(members.map(({ id }) => [id, { online: false, status: 'idle' }])),
    messages: [],
    awaiting: [],
    devices: {},
    after: null,
    picks: Object.fromEntries(members.map(({ id }) => [id, []])),
    match: null,
    finished: false,
    ratings: {},
  };
}

// A title whose length isn't known yet has no end.
function endOf(room: RoomState): number {
  if (!room.item) return 0;
  return room.item.durationMs > 0 ? room.item.durationMs : Number.POSITIVE_INFINITY;
}

export function positionAt(room: RoomState, at: number): number {
  const elapsed = room.timeline.playing ? Math.max(0, at - room.timeline.anchorMs) : 0;
  return Math.min(endOf(room), room.timeline.positionMs + elapsed);
}

function separateGeneration(room: RoomState, positionMs: number, at: number) {
  room.generation += 1;
  room.timeline = { ...room.timeline, positionMs, anchorMs: at, playing: false };
  for (const member of room.members) {
    const { online } = room.players[member.id];
    room.players[member.id] = { online, status: room.item && online ? 'loading' : 'idle' };
  }
}

// The title you both picked, the one picked last if there are several.
function matchOf(room: RoomState): PickedTitle | null {
  const [first, second] = room.members;
  if (!first || !second) return null;
  const theirs = room.picks[second.id] ?? [];
  const both = (room.picks[first.id] ?? []).filter(({ id }) => theirs.some((pick) => pick.id === id));
  return both.at(-1) ?? null;
}

// A title that is being watched is no longer something to pick.
function clearPick(room: RoomState, id: string) {
  for (const member of room.members) room.picks[member.id] = (room.picks[member.id] ?? []).filter((pick) => pick.id !== id);
  room.match = matchOf(room);
}

function loadSelected(room: RoomState, item: WatchItem, positionMs: number, at: number) {
  room.ratings = {};
  room.finished = false;
  room.item = item;
  room.provider = item.provider;
  room.after = null;
  room.phase = 'playback';
  room.timeline = { ...timeline(at), intent: true };
  room.awaiting = [];
  separateGeneration(room, positionMs, at);
}

function toLobby(room: RoomState, at: number) {
  room.ratings = {};
  room.finished = false;
  room.item = null;
  room.provider = null;
  room.after = null;
  room.phase = 'lobby';
  room.timeline = timeline(at);
  room.awaiting = [];
  separateGeneration(room, 0, at);
}

// The film starts once everyone in the room is ready. A partner who hasn't
// arrived doesn't hold it up; one who dropped out mid-film does, until
// someone presses play to keep watching.
function scheduleStart(room: RoomState, at: number) {
  if (!room.timeline.intent || room.timeline.playing) return;
  // Someone whose device can't play the service (Netflix on a phone) is told
  // why; they don't keep the film from their partner.
  const cantWatch = (id: string) => room.players[id].status === 'blocked' && room.players[id].reason === 'unavailable';
  const here = room.members.filter(({ id }) => room.players[id].online && !cantWatch(id));
  const awaited = room.members.some(({ id }) => !room.players[id].online && room.awaiting.includes(id));
  if (here.length > 0 && !awaited && here.every(({ id }) => room.players[id].status === 'ready')) {
    room.timeline = { ...room.timeline, playing: true, anchorMs: at + startLeadMs };
  }
}

const sameSet = (a: readonly string[] = [], b: readonly string[] = []) => a.length === b.length && a.every((id) => b.includes(id));
function sameDevice(a: DeviceInfo | undefined, b: DeviceInfo): boolean {
  return !!a && a.platform === b.platform && a.tz === b.tz && sameSet(a.providers, b.providers)
    && (a.connected === undefined) === (b.connected === undefined) && sameSet(a.connected, b.connected);
}

// Brings rooms saved by earlier versions up to date: before `awaiting`, and
// before the lobby, when the only film was the built-in test clip.
export function normalized(room: RoomState): RoomState {
  const saved = room as RoomState & { pendingItem?: unknown; item: (WatchItem & { mediaPath?: string }) | null };
  room.awaiting ??= [];
  room.devices ??= {};
  room.after ??= null;
  room.picks ??= {};
  room.match ??= null;
  room.finished ??= false;
  room.ratings ??= {};
  room.share.hidden ??= false;
  if (saved.provider === undefined) {
    room.provider = room.item?.provider ?? null;
    if (room.phase === 'browsing') room.phase = 'lobby';
    if (room.phase === 'closingShare') room.after = { kind: 'lobby' };
  }
  delete saved.pendingItem;
  if (saved.item && (saved.item.mediaPath !== undefined || saved.item.url === undefined)) toLobby(room, room.timeline.anchorMs);
  return room;
}

const activeShare = (room: RoomState) => room.share.status === 'starting' || room.share.status === 'live';

// "alex.smith@x" is "Alex", matching the apps' first names.
function firstName(member: RoomMember | undefined): string {
  const local = (member?.email.split('@')[0] ?? '').split('+')[0] ?? '';
  const word = local.split(/[._-]+/).map((part) => part.replace(/[0-9]+/g, '')).find(Boolean);
  return word ? word[0].toUpperCase() + word.slice(1) : 'Your partner';
}

// Every member who is here must be able to watch the service on the device
// they're using.
function unplayable(room: RoomState, userId: string, provider: Provider): string | null {
  for (const member of room.members) {
    const device = room.devices[member.id];
    if (!room.players[member.id].online || !device || device.providers.includes(provider.id)) continue;
    const macOnly = provider.platforms.length === 1 && provider.platforms[0] === 'mac';
    if (member.id === userId) return macOnly ? `${provider.name} plays on Mac for now.` : `${provider.name} can’t play on this device yet.`;
    const name = firstName(member);
    return macOnly && device.platform !== 'mac'
      ? `${provider.name} plays on Mac for now, so ${name} can’t watch it on their phone.`
      : `${name} can’t play ${provider.name} on their device yet.`;
  }
  return null;
}

function stopShare(room: RoomState) {
  if (room.share.status === 'off' || room.share.status === 'stopping') return;
  room.share = { ...room.share, status: 'stopping', acknowledged: [] };
  room.phase = 'closingShare';
}

// A share is over once every member has stopped it. Someone who has left
// has stopped: their media goes with their connection, and their partner's
// is torn down because presence moves the media generation on. Then the
// step that was waiting on the share happens.
function settleShare(room: RoomState, at: number) {
  if (room.share.status !== 'stopping') return;
  for (const { id } of room.members) {
    if (!room.players[id].online && !room.share.acknowledged.includes(id)) room.share.acknowledged.push(id);
  }
  if (room.share.acknowledged.length < room.members.length) return;
  room.share = { ...room.share, status: 'off', acknowledged: [], ownerInstance: null, hidden: false };
  const after = room.after;
  room.after = null;
  if (after?.kind === 'item') loadSelected(room, after.item, after.positionMs, at);
  else if (after?.kind === 'lobby') toLobby(room, at);
  else {
    if (after?.kind === 'lead') room.leaderId = after.userId;
    room.phase = 'browsing';
  }
}

export function presence(state: RoomState, userId: string, online: boolean, at: number): RoomState {
  if (!state.members.some((member) => member.id === userId) || state.players[userId].online === online) return state;
  const room = normalized(structuredClone(state));
  room.awaiting = room.awaiting.filter((id) => id !== userId);
  room.players[userId] = { online, status: online && room.item ? 'loading' : 'idle' };
  room.mediaGeneration += 1;
  if (!online) {
    stopShare(room);
    settleShare(room, at);
    if (room.phase === 'playback') {
      if (room.timeline.intent) room.awaiting.push(userId);
      separateGeneration(room, positionAt(state, at), at);
    }
  } else if (room.phase === 'playback' && room.timeline.playing) {
    // Someone joining mid-film: hold everyone at the same moment so the film
    // carries on for both of you together.
    separateGeneration(room, positionAt(state, at), at);
  }
  room.revision += 1;
  return room;
}

export function reconcilePresence(room: RoomState, liveUsers: readonly string[], at: number): RoomState {
  return room.members.reduce((current, { id }) =>
    current.players[id].online && !liveUsers.includes(id) ? presence(current, id, false, at) : current, room);
}

type Decision = { state: RoomState; error?: string };

export function applyCommand(
  state: RoomState, userId: string, command: RoomCommand, at: number,
  providers: readonly Provider[], apiOrigin: string, instanceId = userId,
): Decision {
  const reject = (error: string): Decision => ({ state, error });
  const ignore = { state };
  const other = state.members.find((member) => member.id !== userId);
  if (!state.members.some((member) => member.id === userId) || !state.players[userId].online) {
    return reject('Reconnect to the room first.');
  }
  // A choice is made by pressing play on the service's page, or by picking a
  // title, and neither can be repeated, so they don't depend on the revision.
  if ('revision' in command && command.type !== 'select' && command.revision !== state.revision) return reject('The room changed. Try again.');
  const lead = state.leaderId === userId;
  const room = normalized(structuredClone(state));
  // A chooser who has left doesn't keep the choice from their partner.
  const leadAway = !room.players[room.leaderId]?.online;
  const service = (id: string | null) => providers.find((provider) => provider.id === id);

  switch (command.type) {
    case 'hello': {
      const known = (ids: readonly string[]) => [...new Set(ids)].filter((id) => providers.some((provider) => provider.id === id));
      const device: DeviceInfo = {
        platform: command.platform,
        providers: known(command.providers),
        ...(command.connected && { connected: known(command.connected) }),
        ...(command.tz && { tz: command.tz }),
      };
      if (sameDevice(room.devices[userId], device)) return ignore;
      room.devices[userId] = device;
      break;
    }
    case 'open': {
      const provider = service(command.provider);
      if (!provider) return reject('That service isn’t available.');
      const switching = room.phase === 'browsing' && (lead || leadAway);
      if (room.phase !== 'lobby' && !switching) return reject('Your partner is choosing right now.');
      const problem = unplayable(room, userId, provider);
      if (problem) return reject(problem);
      room.leaderId = userId;
      room.phase = 'browsing';
      room.provider = provider.id;
      room.after = null;
      break;
    }
    case 'pass':
      if (!other) return reject('Invite your partner to pass them control.');
      if (!lead || room.phase !== 'browsing') return reject('Only the chooser can hand over the choice.');
      if (!room.players[other.id].online) return reject(`Wait for ${firstName(other)} to join.`);
      {
        const provider = service(room.provider);
        const problem = provider && unplayable(room, userId, provider);
        if (problem) return reject(problem);
      }
      if (activeShare(room)) {
        room.after = { kind: 'lead', userId: other.id };
        stopShare(room);
      } else {
        room.leaderId = other.id;
      }
      break;
    case 'shareStart':
      if (!lead || room.phase !== 'browsing' || room.share.status !== 'off') return reject('Only the browsing partner can share.');
      if (!other || !room.players[other.id].online) return reject('Wait for your partner to join.');
      room.share = { id: room.share.id + 1, status: 'starting', acknowledged: [], ownerInstance: instanceId, hidden: false };
      break;
    case 'shareHidden':
      if (!lead || room.share.ownerInstance !== instanceId || room.share.id !== command.shareId || !activeShare(room)) return ignore;
      if (room.share.hidden === command.hidden) return ignore;
      room.share.hidden = command.hidden;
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
      settleShare(room, at);
      break;
    case 'select': {
      const provider = service(room.provider);
      const choosing = lead && room.phase === 'browsing';
      // While watching, either of you can move you both on to another title
      // on the same service: the next episode, say.
      const movingOn = room.phase === 'playback' && room.item !== null;
      if ((!choosing && !movingOn) || !provider) return reject('Only the chooser can pick what you watch.');
      const problem = choosing ? unplayable(room, userId, provider) : null;
      if (problem) return reject(problem);
      const chosen = validateSelection(provider, command.url, apiOrigin);
      if (!chosen) return reject(`That page isn’t a title on ${provider.name}.`);
      const title = command.title.trim().replace(/\s+/g, ' ').slice(0, 200) || provider.name;
      const item: WatchItem = { id: `${provider.id}:${chosen.key}`, provider: provider.id, title, url: chosen.url, durationMs: 0 };
      if (movingOn && item.id === room.item!.id) return ignore;
      const positionMs = Math.max(0, command.positionMs);
      if (room.share.status === 'off') loadSelected(room, item, positionMs, at);
      else {
        room.after = { kind: 'item', item, positionMs };
        stopShare(room);
      }
      break;
    }
    case 'choose': {
      const provider = service(command.provider);
      if (!provider) return reject('That service isn’t available.');
      const switching = room.phase === 'browsing' && (lead || leadAway);
      if (room.phase !== 'lobby' && !switching) {
        return reject(room.phase === 'browsing' ? 'Your partner is choosing right now.' : 'Go back to the room to pick something else.');
      }
      const problem = unplayable(room, userId, provider);
      if (problem) return reject(problem);
      const chosen = validateSelection(provider, command.url, apiOrigin);
      if (!chosen) return reject(`That page isn’t a title on ${provider.name}.`);
      const title = command.title.trim().replace(/\s+/g, ' ').slice(0, 200) || provider.name;
      const item: WatchItem = { id: `${provider.id}:${chosen.key}`, provider: provider.id, title, url: chosen.url, durationMs: 0 };
      const positionMs = Math.max(0, command.positionMs);
      if (room.phase === 'lobby') room.leaderId = userId;
      // Watching a title you picked takes it off the list.
      if (command.titleId) clearPick(room, command.titleId);
      if (room.share.status === 'off') loadSelected(room, item, positionMs, at);
      else {
        room.after = { kind: 'item', item, positionMs };
        stopShare(room);
      }
      break;
    }
    case 'return':
      if (room.phase === 'browsing') {
        if (!lead && !leadAway) return reject('Only the chooser can go back to the services.');
        if (activeShare(room)) {
          room.after = { kind: 'lobby' };
          stopShare(room);
        } else {
          toLobby(room, at);
        }
      } else if (room.phase === 'playback') {
        toLobby(room, at);
      } else {
        return reject('Wait a moment while the screen share stops.');
      }
      break;
    case 'play':
      if (!room.item || room.phase !== 'playback') return reject('Choose a video first.');
      if (room.timeline.positionMs >= endOf(room)) {
        room.finished = false;
        separateGeneration(room, 0, at);
      }
      room.timeline.intent = true;
      // Pressing play is the choice to keep watching without whoever is away.
      room.awaiting = [];
      scheduleStart(room, at);
      break;
    case 'pause':
      if (!room.item || room.phase !== 'playback') return reject('Choose a video first.');
      room.timeline.intent = false;
      room.awaiting = [];
      separateGeneration(room, positionAt(room, at), at);
      break;
    case 'seek':
      if (!room.item || room.phase !== 'playback') return reject('Choose a video first.');
      room.finished = false;
      separateGeneration(room, Math.max(0, Math.min(endOf(room), command.positionMs)), at);
      break;
    case 'player': {
      if (!room.item || room.phase !== 'playback' || room.generation !== command.generation) return ignore;
      if (command.status === 'ready' && !room.timeline.playing && Math.abs(command.positionMs - room.timeline.positionMs) > readinessToleranceMs) return ignore;
      const learnsLength = room.item.durationMs === 0 && (command.durationMs ?? 0) > 0;
      const reason = command.status === 'blocked' ? command.reason ?? 'playback'
        : command.status === 'buffering' && command.reason === 'ad' ? 'ad' : undefined;
      if (room.players[userId].status === command.status && room.players[userId].reason === reason && !learnsLength) return ignore;
      if (learnsLength) room.item.durationMs = command.durationMs!;
      if (command.status === 'ended') {
        if (positionAt(room, at) < endOf(room) - 1_500) return ignore;
        room.timeline = { positionMs: room.item.durationMs, anchorMs: at, playing: false, intent: false };
        room.finished = true;
      } else if (command.status !== 'ready' && room.timeline.playing) {
        const current = positionAt(room, at);
        separateGeneration(room, Math.min(current, Math.max(0, command.positionMs)), at);
      }
      room.players[userId] = { online: true, status: command.status, reason };
      scheduleStart(room, at);
      break;
    }
    case 'pick': {
      if (room.phase !== 'lobby') return reject('Go back to the room to pick films.');
      if (!catalogId.test(command.id)) return reject('That title isn’t available to pick.');
      const mine = room.picks[userId] ?? [];
      if (mine.some((pick) => pick.id === command.id) === command.picked) return ignore;
      if (command.picked) {
        if (mine.length >= maxPicks) return reject('You have picked a lot already. Take one back first.');
        const title = command.title.trim().replace(/\s+/g, ' ').slice(0, 200);
        if (!title) return reject('That title isn’t available to pick.');
        const poster = command.poster !== null && command.poster.length <= 500 && /^https:\/\//.test(command.poster) ? command.poster : null;
        const entry: PickedTitle = { id: command.id, title, kind: command.kind, poster };
        room.picks[userId] = [...mine, entry];
        if (other && (room.picks[other.id] ?? []).some((pick) => pick.id === command.id)) room.match = entry;
      } else {
        room.picks[userId] = mine.filter((pick) => pick.id !== command.id);
        if (room.match?.id === command.id) room.match = matchOf(room);
      }
      break;
    }
    case 'rate':
      if (!room.item || room.phase !== 'playback' || !room.finished) return reject('Rate it once the film has finished.');
      if (!Number.isInteger(command.stars) || command.stars < 1 || command.stars > 5) return reject('Rate it from one to five stars.');
      if (room.ratings[userId] === command.stars) return ignore;
      room.ratings[userId] = command.stars;
      break;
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

// What one of you is sent. Your partner's rating stays hidden until you have
// rated too; `rated` says who has, so you can be told they have.
export function publicRoom({ after: _after, share: { ownerInstance: _ownerInstance, ...share }, ratings, ...visible }: RoomState, viewerId: string) {
  return { ...visible, share, rated: Object.keys(ratings), ratings: viewerId in ratings ? ratings : {} };
}
