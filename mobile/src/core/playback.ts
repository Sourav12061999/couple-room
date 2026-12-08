import { timelinePosition } from './clock.ts';
import type { PlayerReason, PlayerReport, RoomCommand, RoomSnapshot, Timeline, WatchItem } from './protocol.ts';

// Keeps one local player on the shared room timeline. Mirrors
// apple/Sources/RoomPlayback.swift. The player is the service's own web
// player, driven through the bridge (ProviderBrowser implements VideoAdapter).

export interface VideoAdapter {
  // Opens the title's page and resolves once its video is ready.
  load(url: string): Promise<boolean>;
  unload(): void;
  seek(ms: number): Promise<boolean>;
  play(): void;
  pause(): void;
  setRate(rate: number): void;
  positionMs(): number;
  isPlaying(): boolean;
  failed(): boolean;
  canPlay(provider: string): boolean;
  // The video's length as the player knows it, or 0.
  durationMs(): number;
  // Why the video can't play right now, when it's the service's doing.
  interruption(): 'ad' | 'signin' | null;
}

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const systemTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

// Streaming pages are heavy. Time spent signing in or watching an ad
// doesn't count.
const loadTimeoutMs = 45_000;
const loadCheckMs = 1_000;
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
  private readonly timers: Timers;

  private generation: number | null = null;
  private item: WatchItem | null = null;
  private itemId: string | null = null;
  // Signed out after the title had loaded: once signed back in, the service
  // has to open the title again.
  private signinHeld = false;
  // An ad came on before this player was placed on the room's moment: once
  // it's over, the film is placed again and then reported ready.
  private adHeld = false;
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

  constructor(video: VideoAdapter, timers: Timers = systemTimers) {
    this.video = video;
    this.timers = timers;
  }

  // A title whose length nobody knows yet has no end.
  private get length(): number {
    if (this.duration > 0) return this.duration;
    const local = this.video.durationMs();
    return local > 0 ? local : Number.POSITIVE_INFINITY;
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
      this.displayMs = timelinePosition(room.timeline, serverNow, this.length);
      void this.prepare(room.item, this.displayMs);
    } else if (this.loaded && timelineChanged) {
      this.anchor(room.timeline, serverNow);
    }
  }

  sample(serverNow: number, localNow: number): void {
    const timeline = this.desired;
    if (!timeline || this.generation === null) return;
    this.displayMs = timelinePosition(timeline, serverNow, this.length);
    const interruption = this.video.interruption();
    // Signed out: the room waits while this person signs in.
    if (interruption === 'signin') {
      if (this.loaded) {
        this.loaded = false;
        this.signinHeld = true;
      }
      this.send('blocked', 'signin');
      return;
    }
    if (this.signinHeld && this.item) {
      this.signinHeld = false;
      this.loadResult = null;
      void this.prepare(this.item, this.displayMs);
      return;
    }
    // An ad before the film is placed: your partner waits at the same moment.
    if (!this.loaded && interruption === 'ad' && this.item) {
      this.adHeld = true;
      this.send('buffering', 'ad');
      return;
    }
    if (this.adHeld && !this.loaded && this.item) {
      this.adHeld = false;
      void this.prepare(this.item, this.displayMs);
      return;
    }
    if (!this.loaded || !timeline.playing || serverNow < timeline.anchorMs + settleAfterAnchorMs) return;
    if (this.video.failed()) {
      this.send('blocked', 'playback');
      return;
    }
    const position = this.video.positionMs();
    const length = this.length;
    if (position > length - endMarginMs && this.displayMs > length - endMarginMs) {
      this.send('ended');
      return;
    }
    if (!this.video.isPlaying()) {
      this.interruptedAt ??= localNow;
      if (localNow - this.interruptedAt >= stallMs) this.send('buffering', interruption === 'ad' ? 'ad' : undefined);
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
    this.item = null;
    this.itemId = null;
    this.signinHeld = false;
    this.adHeld = false;
    this.loadResult = null;
    this.generation = null;
    this.desired = null;
    this.reported = null;
    this.interruptedAt = null;
    this.loaded = false;
    this.rate = 1;
    this.displayMs = 0;
  }

  private async prepare(item: WatchItem, position: number): Promise<void> {
    const token = ++this.token;
    this.item = item;
    this.clearStart();
    this.video.pause();
    this.loaded = false;
    this.reported = null;
    this.interruptedAt = null;
    if (this.itemId !== item.id || this.video.failed() || !this.loadResult) {
      if (!this.video.canPlay(item.provider)) {
        this.send('blocked', 'unavailable');
        return;
      }
      this.itemId = item.id;
      this.loadResult = this.loadWithTimeout(item.url);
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
    const interruption = this.video.interruption();
    if (interruption === 'signin') {
      this.signinHeld = true;
      this.send('blocked', 'signin');
      return;
    }
    if (interruption === 'ad') {
      this.adHeld = true;
      this.send('buffering', 'ad');
      return;
    }
    this.adHeld = false;
    this.loaded = true;
    this.send('ready');
  }

  private loadWithTimeout(url: string): Promise<boolean> {
    return new Promise((resolve) => {
      let waited = 0;
      let timer: unknown = null;
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        if (timer !== null) this.timers.clearTimeout(timer);
        resolve(ok);
      };
      const check = () => {
        const interruption = this.video.interruption();
        if (interruption !== 'signin' && interruption !== 'ad') waited += loadCheckMs;
        if (waited >= loadTimeoutMs) finish(false);
        else timer = this.timers.setTimeout(check, loadCheckMs);
      };
      timer = this.timers.setTimeout(check, loadCheckMs);
      this.video.load(url).then(finish, () => finish(false));
    });
  }

  private anchor(timeline: Timeline, serverNow: number): void {
    this.interruptedAt = null;
    this.clearStart();
    const target = timelinePosition(timeline, serverNow, this.length);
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

  private send(status: PlayerReport, reason?: PlayerReason): void {
    if (this.generation === null || this.reported === status) return;
    this.reported = status;
    const positionMs = Math.round(Math.max(0, this.video.positionMs()));
    const durationMs = Math.round(this.video.durationMs());
    const report: RoomCommand = { type: 'player', generation: this.generation, status, positionMs };
    if (reason) report.reason = reason;
    if ((status === 'ready' || status === 'ended') && durationMs > 0) report.durationMs = durationMs;
    this.onReport?.(report);
  }
}
