// Wire types for the Couple Room API and room socket. They mirror
// apple/Sources/RoomProtocol.swift and worker/room-state.ts.

export interface RoomUser { id: string; email: string }

export interface Invitation {
  id: string;
  email: string;
  direction: 'incoming' | 'outgoing';
  expiresAt: number;
}

export interface Account {
  user: RoomUser;
  partner: RoomUser | null;
  pairId: string | null;
  invitations: Invitation[];
}

// A title on a streaming service. Its length is 0 until a player reports it.
export interface WatchItem { id: string; provider: string; title: string; url: string; durationMs: number }

// The services the server offers. The sample appears only where it hosts it.
export interface Catalog { providers: { id: string; name: string }[] }

export type Platform = 'mac' | 'android' | 'ios';
// `connected` is the services this person has signed in to (the ones that
// need no account are always there); `tz` is where they are.
export interface DeviceInfo { platform: Platform; providers: string[]; connected?: string[]; tz?: string }

// A title one of you would watch. Picking the same one is a match.
export interface PickedTitle { id: string; title: string; kind: 'movie' | 'series'; poster: string | null }

export interface ShareState {
  id: number;
  status: 'off' | 'starting' | 'live' | 'stopping';
  acknowledged: string[];
  // The chooser's screen is hidden while they sign in.
  hidden: boolean;
}

export type PlayerFailure = 'region' | 'subscription' | 'edition' | 'unavailable' | 'playback';
// Why a player waits: an ad (buffering) or a signed-out account (blocked).
export type PlayerReason = PlayerFailure | 'ad' | 'signin';
export type PlayerReport = 'ready' | 'buffering' | 'blocked' | 'ended';

export interface PlayerState {
  online: boolean;
  status: 'idle' | 'loading' | PlayerReport;
  reason?: PlayerReason;
}

export interface Timeline {
  positionMs: number;
  anchorMs: number;
  playing: boolean;
  intent: boolean;
}

export interface ChatMessage { id: string; userId: string; text: string; at: number }

export interface RoomSnapshot {
  revision: number;
  generation: number;
  mediaGeneration: number;
  members: RoomUser[];
  leaderId: string;
  // The lobby is where an activity is picked; watching moves through
  // browsing, closingShare and playback.
  phase: 'lobby' | 'browsing' | 'closingShare' | 'playback';
  provider: string | null;
  share: ShareState;
  item: WatchItem | null;
  timeline: Timeline;
  players: Record<string, PlayerState>;
  messages: ChatMessage[];
  // Members a held film waits for (someone who dropped out mid-film).
  awaiting?: string[];
  devices: Record<string, DeviceInfo>;
  // Older servers don't send these.
  picks?: Record<string, PickedTitle[]>;
  match?: PickedTitle | null;
  // The film has played to its end. Your partner's rating stays out of
  // `ratings` until you have rated; `rated` says who has.
  finished?: boolean;
  ratings?: Record<string, number>;
  rated?: string[];
}

export interface MediaSignal {
  kind: 'offer' | 'answer' | 'ice';
  sdp?: string;
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number;
}

export interface IceServer { urls: string[]; username?: string; credential?: string }

export type RoomEvent =
  | { type: 'state'; room: RoomSnapshot; serverTime: number; ownsShare?: boolean }
  | { type: 'pong'; at: number; serverTime: number }
  | { type: 'signal'; signal: MediaSignal; mediaGeneration: number }
  | { type: 'heart'; at: number }
  | { type: 'error'; error: string };

export type RoomCommand =
  | { type: 'hello'; platform: Platform; providers: string[]; connected?: string[]; tz?: string }
  | { type: 'open'; revision: number; activity: 'watch'; provider: string }
  | { type: 'pass' | 'return' | 'shareStart' | 'play' | 'pause'; revision: number }
  | { type: 'select'; revision: number; url: string; title: string; positionMs: number }
  | { type: 'choose'; provider: string; url: string; title: string; positionMs: number; titleId?: string }
  | { type: 'seek'; revision: number; positionMs: number }
  | { type: 'shareLive' | 'shareStop' | 'shareStopped'; shareId: number }
  | { type: 'shareHidden'; shareId: number; hidden: boolean }
  | { type: 'player'; generation: number; status: PlayerReport; positionMs: number; durationMs?: number; reason?: PlayerReason }
  | { type: 'chat'; text: string }
  | { type: 'pick'; id: string; title: string; kind: 'movie' | 'series'; poster: string | null; picked: boolean }
  | { type: 'rate'; stars: number }
  | { type: 'heart' }
  | { type: 'ping'; at: number }
  | { type: 'hold'; on: boolean }
  | { type: 'signal'; signal: MediaSignal; mediaGeneration: number };

// A friendly name from an email address: "alex.smith+films@x" is "Alex Smith",
// "sourav1999@x" is "Sourav". Mirrors RoomUser.name in RoomProtocol.swift.
export function displayName(user: RoomUser): string {
  const local = (user.email.split('@')[0] ?? '').split('+')[0] ?? '';
  const words = local.split(/[._-]+/).map((word) => word.replace(/[0-9]+/g, '')).filter(Boolean);
  if (words.length === 0) return local || 'Partner';
  return words.slice(0, 2).map((word) => word[0].toUpperCase() + word.slice(1)).join(' ');
}

export function firstName(user: RoomUser): string {
  return displayName(user).split(' ')[0];
}

export function playerDescription(state?: PlayerState): string {
  if (!state) return 'Connecting';
  if (!state.online) return 'Offline';
  switch (state.status) {
    case 'ready': return 'Ready';
    case 'loading': return 'Loading video';
    case 'buffering': return state.reason === 'ad' ? 'Watching an ad' : 'Buffering';
    case 'blocked':
      switch (state.reason) {
        case 'signin': return 'Needs to sign in';
        case 'region': return 'Unavailable in this region';
        case 'subscription': return 'Subscription required';
        case 'edition': return 'Different version';
        default: return 'Unable to play';
      }
    case 'ended': return 'Finished';
    default: return 'Here';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

export function parseRoomEvent(text: string): RoomEvent | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  switch (value.type) {
    case 'state':
      if (!isRecord(value.room) || !finite(value.serverTime)) return null;
      return { type: 'state', room: value.room as unknown as RoomSnapshot, serverTime: value.serverTime, ownsShare: value.ownsShare === true };
    case 'pong':
      if (!finite(value.at) || !finite(value.serverTime)) return null;
      return { type: 'pong', at: value.at, serverTime: value.serverTime };
    case 'signal':
      if (!isRecord(value.signal) || !finite(value.mediaGeneration)) return null;
      return { type: 'signal', signal: value.signal as unknown as MediaSignal, mediaGeneration: value.mediaGeneration };
    case 'heart':
      return { type: 'heart', at: finite(value.at) ? value.at : 0 };
    case 'error':
      return { type: 'error', error: typeof value.error === 'string' ? value.error : 'Something went wrong.' };
    default:
      return null;
  }
}
