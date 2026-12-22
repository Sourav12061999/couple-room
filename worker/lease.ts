// How long a room connection counts as present after its last message.
export const leaseMs = 12_000;

// Android stops an app's timers while a system prompt (screen-sharing
// consent, the microphone permission) covers it, so the app can't ping. It
// says so first, and the room keeps its place for up to this long.
export const promptHoldMs = 60_000;

export interface Lease { seenAt: number; heldUntil?: number }

export function leaseEnds(lease: Lease): number {
  return Math.max(lease.seenAt + leaseMs, lease.heldUntil ?? 0);
}

export function withHold<T extends Lease>(lease: T, on: boolean, now: number): T {
  const { heldUntil: _ended, ...rest } = lease;
  return on ? { ...rest, heldUntil: now + promptHoldMs } as T : rest as T;
}
