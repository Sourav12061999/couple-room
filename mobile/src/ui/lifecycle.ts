import type { Timers } from '../core/playback.ts';
import type { SystemPrompts } from '../native/system-prompts.ts';

export interface LifecycleRoom {
  open(): void;
  close(): void;
  stopSharing(): void;
  holdForPrompt(on: boolean): void;
  readonly media: { readonly screenShareActive: boolean };
}

// Android delivers a prompt's result just before the activity resumes, so a
// prompt that ends while AppState still says "background" gets this long to
// see "active" before the room closes.
const promptGraceMs = 1_500;

// CoupleRoomApp.swift closes the room in the background and reopens it when
// active. A system prompt over the app is not the background, with two
// limits: a live share stops anyway, because the person may leave the app
// while the prompt waits; and once the prompt ends, the room closes unless
// the app comes back. While a prompt is open the app's timers stop, so the
// room is asked to keep its place.
export class RoomLifecycle {
  private state: string;
  private graceTimer: unknown = null;
  private readonly room: () => LifecycleRoom | null;
  private readonly prompts: SystemPrompts;
  private readonly timers: Timers;

  constructor(room: () => LifecycleRoom | null, prompts: SystemPrompts, timers: Timers, initialState: string) {
    this.room = room;
    this.prompts = prompts;
    this.timers = timers;
    this.state = initialState;
    prompts.onOpened = () => this.room()?.holdForPrompt(true);
    prompts.onSettled = () => this.promptSettled();
  }

  change(state: string): void {
    this.state = state;
    const room = this.room();
    if (state === 'active') {
      this.clearGrace();
      room?.open();
      return;
    }
    if (state !== 'background' || !room) return;
    if (!this.prompts.open) room.close();
    else if (room.media.screenShareActive) room.stopSharing();
  }

  dispose(): void {
    this.clearGrace();
    this.prompts.onOpened = undefined;
    this.prompts.onSettled = undefined;
  }

  private promptSettled(): void {
    this.room()?.holdForPrompt(false);
    if (this.state !== 'background') return;
    this.clearGrace();
    this.graceTimer = this.timers.setTimeout(() => {
      this.graceTimer = null;
      if (this.state === 'background' && !this.prompts.open) this.room()?.close();
    }, promptGraceMs);
  }

  private clearGrace(): void {
    if (this.graceTimer !== null) this.timers.clearTimeout(this.graceTimer);
    this.graceTimer = null;
  }
}
