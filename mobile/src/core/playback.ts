import { timelinePosition } from './clock.ts';
import type { CatalogItem, PlayerFailure, PlayerReport, RoomCommand, RoomSnapshot, Timeline } from './protocol.ts';

// Keeps one local player on the shared room timeline. Mirrors
// apple/Sources/RoomPlayback.swift; the native player sits behind VideoAdapter.

export interface VideoAdapter {
  load(uri: string): Promise<boolean>;
  unload(): void;
  seek(ms: number): Promise<boolean>;
  play(): void;
  pause(): void;
  setRate(rate: number): void;
  positionMs(): number;
  isPlaying(): boolean;
  failed(): boolean;
}

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const loadTimeoutMs = 15_000;
const settleAfterAnchorMs = 450;
const stallMs = 450;
const endMarginMs = 450;
const seekDriftMs = 750;
const seekCooldownMs = 1_250;
const rateDriftMs = 130;
const pausedToleranceMs = 80;

function sameTimeline(a: Timeline | null, b: Timeline): boolean {
  return !!a && a.positionMs === b.positionMs && a.anchorMs === b.anchorMs && a.playing === b.playing && a.intent === b.intent;
}

export class PlaybackController {
  displayMs = 0;
  onReport?: (command: RoomCommand) => void;

  private readonly video: VideoAdapter;
  private readonly mediaUrl: (path: string) => string;
  private readonly timers: Timers;

  private generation: number | null = null;
  private itemId: string | null = null;
  private loadResult: Promise<boolean> | null = null;
  private loaded = false;
  private desired: Timeline | null = null;
  private duration = 0;
  private lastCorrection = -Infinity;
  private interruptedAt: number | null = null;
  private reported: PlayerReport | null = null;
  private rate = 1;
  private token = 0;
  private startTimer: unknown = null;

  constructor(video: VideoAdapter, mediaUrl: (path: string) => string, timers: Timers = systemTimers) {
    this.video = video;
    this.mediaUrl = mediaUrl;
    this.timers = timers;
  }

  apply(room: RoomSnapshot, serverNow: number): void {
    if (room.phase !== 'playback' || !room.item) {
      if (this.generation !== null) this.reset();
      return;
    }
    const changed = room.generation !== this.generation;
    const timelineChanged = !sameTimeline(this.desired, room.timeline);
    this.desired = room.timeline;
    this.duration = room.item.durationMs;
    if (changed) {
      this.generation = room.generation;
      this.displayMs = timelinePosition(room.timeline, serverNow, this.duration);
      void this.prepare(room.item, this.displayMs);
    } else if (this.loaded && timelineChanged) {
      this.anchor(room.timeline, serverNow);
    }
  }

  sample(serverNow: number, localNow: number): void {
    const timeline = this.desired;
    if (!timeline || this.generation === null) return;
    this.displayMs = timelinePosition(timeline, serverNow, this.duration);
    if (!this.loaded || !timeline.playing || serverNow < timeline.anchorMs + settleAfterAnchorMs) return;
    if (this.video.failed()) {
      this.send('blocked', 'playback');
      return;
    }
    const position = this.video.positionMs();
    if (position > this.duration - endMarginMs && this.displayMs > this.duration - endMarginMs) {
      this.send('ended');
      return;
    }
    if (!this.video.isPlaying()) {
      this.interruptedAt ??= localNow;
      if (localNow - this.interruptedAt >= stallMs) this.send('buffering');
      return;
    }
    this.interruptedAt = null;
    const drift = this.displayMs - position;
    if (Math.abs(drift) > seekDriftMs && localNow - this.lastCorrection > seekCooldownMs) {
      this.lastCorrection = localNow;
      void this.video.seek(this.displayMs);
    } else if (Math.abs(drift) > rateDriftMs) {
      this.setRate(drift > 0 ? 1.035 : 0.965);
    } else {
      this.setRate(1);
    }
  }

  reset(): void {
    this.token += 1;
    this.clearStart();
    this.video.pause();
    this.video.unload();
    this.itemId = null;
    this.loadResult = null;
    this.generation = null;
    this.desired = null;
    this.reported = null;
    this.interruptedAt = null;
    this.loaded = false;
    this.rate = 1;
    this.displayMs = 0;
  }

  private async prepare(item: CatalogItem, position: number): Promise<void> {
    const token = ++this.token;
    this.clearStart();
    this.video.pause();
    this.loaded = false;
    this.reported = null;
    this.interruptedAt = null;
    if (this.itemId !== item.id || this.video.failed() || !this.loadResult) {
      if (item.provider !== 'test' || !item.mediaPath.startsWith('/media/')) {
        this.send('blocked', 'unavailable');
        return;
      }
      this.itemId = item.id;
      this.loadResult = this.loadWithTimeout(this.mediaUrl(item.mediaPath));
    }
    const result = this.loadResult;
    const ready = await result;
    // A load that failed or timed out is not reused: the next generation (for
    // example Retry playback) loads again, as RoomPlayback.swift replaces a
    // failed item.
    if (!ready && this.loadResult === result) this.loadResult = null;
    if (token !== this.token) return;
    if (!ready) {
      this.send('blocked', 'playback');
      return;
    }
    const positioned = await this.video.seek(position);
    if (token !== this.token || !positioned) return;
    this.loaded = true;
    this.send('ready');
  }

  private loadWithTimeout(uri: string): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = this.timers.setTimeout(() => resolve(false), loadTimeoutMs);
      this.video.load(uri).then((ok) => {
        this.timers.clearTimeout(timer);
        resolve(ok);
      }, () => {
        this.timers.clearTimeout(timer);
        resolve(false);
      });
    });
  }

  private anchor(timeline: Timeline, serverNow: number): void {
    this.interruptedAt = null;
    this.clearStart();
    const target = timelinePosition(timeline, serverNow, this.duration);
    if (timeline.playing) {
      if (this.reported === 'ended' || this.reported === 'buffering') this.reported = null;
      if (Math.abs(this.video.positionMs() - target) > pausedToleranceMs) void this.video.seek(target);
      this.setRate(1);
      const delay = Math.max(0, timeline.anchorMs - serverNow);
      if (delay > 0) {
        this.video.pause();
        this.startTimer = this.timers.setTimeout(() => {
          this.startTimer = null;
          this.video.play();
        }, delay);
      } else {
        this.video.play();
      }
    } else {
      this.video.pause();
      if (Math.abs(this.video.positionMs() - target) > pausedToleranceMs) void this.video.seek(target);
    }
    this.displayMs = target;
  }

  private setRate(rate: number): void {
    if (this.rate === rate) return;
    this.rate = rate;
    this.video.setRate(rate);
  }

  private clearStart(): void {
    if (this.startTimer !== null) this.timers.clearTimeout(this.startTimer);
    this.startTimer = null;
  }

  private send(status: PlayerReport, reason?: PlayerFailure): void {
    if (this.generation === null || this.reported === status) return;
    this.reported = status;
    const positionMs = Math.round(Math.max(0, this.video.positionMs()));
    this.onReport?.(reason
      ? { type: 'player', generation: this.generation, status, reason, positionMs }
      : { type: 'player', generation: this.generation, status, positionMs });
  }
}
