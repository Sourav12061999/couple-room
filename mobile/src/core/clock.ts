import type { Timeline } from './protocol.ts';

// Estimates the room server's clock from timed round trips. Mirrors
// apple/Core/RoomClock.swift: keep the last 8 samples and trust the one with
// the shortest round trip.
export class RoomClock {
  private offset: number | null = null;
  private samples: { delay: number; offset: number }[] = [];

  seed(server: number, received: number): void {
    if (this.offset === null) this.offset = server - received;
  }

  observe(server: number, sent: number, received: number): void {
    const delay = received - sent;
    if (!Number.isFinite(server) || !Number.isFinite(delay) || delay < 0 || delay > 6_000) return;
    this.samples.push({ delay, offset: server - (sent + delay / 2) });
    if (this.samples.length > 8) this.samples.shift();
    this.offset = this.samples.reduce((best, sample) => (sample.delay < best.delay ? sample : best)).offset;
  }

  serverTime(localMs: number): number {
    return localMs + (this.offset ?? 0);
  }
}

export function timelinePosition(timeline: Timeline, serverTime: number, durationMs: number): number {
  const elapsed = timeline.playing ? Math.max(0, serverTime - timeline.anchorMs) : 0;
  return Math.min(durationMs, timeline.positionMs + elapsed);
}
