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

export interface CatalogItem {
  id: string;
  provider: string;
  title: string;
  durationMs: number;
  mediaPath: string;
}

export interface SubscriptionProvider { id: string; name: string; status: string }
export interface Catalog { items: CatalogItem[]; providers: SubscriptionProvider[] }

export interface ShareState {
  id: number;
  status: 'off' | 'starting' | 'live' | 'stopping';
  acknowledged: string[];
}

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

export interface ChatMessage { id: string; userId: string; text: string; at: number }

export interface RoomSnapshot {
  revision: number;
  generation: number;
  mediaGeneration: number;
  members: RoomUser[];
  leaderId: string;
  phase: 'browsing' | 'closingShare' | 'playback';
  share: ShareState;
  item: CatalogItem | null;
  timeline: Timeline;
  players: Record<string, PlayerState>;
  messages: ChatMessage[];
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
  | { type: 'error'; error: string };

export type RoomCommand =
  | { type: 'pass' | 'return' | 'shareStart' | 'play' | 'pause'; revision: number }
  | { type: 'select'; revision: number; itemId: string }
  | { type: 'seek'; revision: number; positionMs: number }
  | { type: 'shareLive' | 'shareStop' | 'shareStopped'; shareId: number }
  | { type: 'player'; generation: number; status: PlayerReport; positionMs: number; reason?: PlayerFailure }
  | { type: 'chat'; text: string }
  | { type: 'ping'; at: number }
  | { type: 'signal'; signal: MediaSignal; mediaGeneration: number };

export function displayName(user: RoomUser): string {
  const local = user.email.split('@')[0];
  return local ? local : 'Partner';
}

export function playerDescription(state?: PlayerState): string {
  if (!state) return 'Connecting';
  if (!state.online) return 'Offline';
  switch (state.status) {
    case 'ready': return 'Ready';
    case 'loading': return 'Loading video';
    case 'buffering': return 'Buffering';
    case 'blocked':
      switch (state.reason) {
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
    case 'error':
      return { type: 'error', error: typeof value.error === 'string' ? value.error : 'Something went wrong.' };
    default:
      return null;
  }
}
