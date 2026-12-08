import { Observable } from './observable.ts';
import { systemTimers, type Timers, type VideoAdapter } from './playback.ts';
import type { Platform } from './protocol.ts';
import { servicesFor, watchKey, type ProviderConfig } from './providers.ts';

// One person's in-app browser on a streaming service, as the room sees it.
// The native web view loads pages and runs providers/bridge.js in every
// frame; this turns the bridge's messages into state, and the sync engine's
// play, pause and seek into bridge commands. Mirrors
// apple/Sources/ProviderBrowser.swift.

// browse: the chooser looking for a title. watch: the room's title. private:
// the sign-in sheet, where nothing is chosen, held or reported.
export type BridgeMode = 'browse' | 'watch' | 'private';

// Which frame a bridge message came from, as the native web view knows it.
export interface MessageSource { mainFrame: boolean; origin: string }

// What the native web view offers. It loads `initialUrl` itself when it is
// created; later navigation goes through `load`.
export interface BrowserPort {
  load(url: string): void;
  evaluate(js: string): void;
  goBack(): void;
}

export interface VideoState {
  frame: string;
  positionMs: number;
  durationMs: number;
  paused: boolean;
  waiting: boolean;
  ended: boolean;
  muted: boolean;
  rate: number;
  ad: boolean;
  ready: boolean;
  // Local time the report arrived, for extrapolating the position.
  at: number;
}

export interface StartedTitle { url: string; title: string; positionMs: number; durationMs: number }
export interface MovedOnTitle { url: string; title: string }
export interface UserAction { op: 'play' | 'pause' | 'seek'; positionMs: number }

export interface ProviderBrowserOptions {
  platform: Platform;
  apiBase: string;
  now: () => number;
  timers?: Timers;
}

export function commandScript(command: object): string {
  return `window.__coupleRoom&&window.__coupleRoom.command(${JSON.stringify(command)})`;
}

// A frame that hasn't reported for this long has gone (navigated away).
const frameStaleMs = 2_000;
const seekToleranceMs = 1_000;
const seekGiveUpMs = 5_000;
// While the film opens, the page is covered this long at most, so it doesn't
// flash up before the player takes over.
const veilMs = 8_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

function hostOf(origin: string): string {
  try {
    return new URL(origin).hostname;
  } catch {
    return '';
  }
}

const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const text = (value: unknown) => (typeof value === 'string' ? value : '');

export class ProviderBrowser extends Observable implements VideoAdapter {
  provider: ProviderConfig | null = null;
  mode: BridgeMode = 'browse';
  // Changes whenever a fresh web view is needed (a different service).
  session = 0;
  initialUrl: string | null = null;
  url = '';
  title = '';
  signin = false;
  video: VideoState | null = null;
  canGoBack = false;
  loading = false;
  // While watching, the bridge shows the service's player alone. The person
  // can ask for the whole page (to pick the next episode on it, say), and a
  // dialog of the service's own keeps the page on show until it closes.
  playerShown = false;
  pageShown = false;
  serviceDialog = false;

  onStarted?: (title: StartedTitle) => void;
  onUserAction?: (action: UserAction) => void;
  onSignin?: (active: boolean) => void;
  // While watching, the service went on to another of its titles by itself
  // (the next episode) or because you picked one on its page.
  onMovedOn?: (title: MovedOnTitle) => void;

  private readonly platform: Platform;
  private readonly apiOrigin: string;
  private readonly now: () => number;
  private readonly timers: Timers;
  private port: BrowserPort | null = null;
  private frames = new Map<string, VideoState>();
  // The title the room wants on screen, while watching.
  private target: string | null = null;
  private pendingLoad: ((ok: boolean) => void) | null = null;
  private pendingSeek: { ms: number; resolve: (ok: boolean) => void; timer: unknown } | null = null;
  // The page has shown the target title since it was asked for, so a
  // different title after that is the service moving on, not a stale page.
  private reachedTarget = false;
  private movedOnKey: string | null = null;
  // When the page now opening started to, for the veil.
  private openingSince = 0;

  constructor(options: ProviderBrowserOptions) {
    super();
    this.platform = options.platform;
    this.apiOrigin = originOf(options.apiBase);
    this.now = options.now;
    this.timers = options.timers ?? systemTimers;
  }

  get providerId(): string | null { return this.provider?.id ?? null; }

  // Injected before the bridge at document start in every frame.
  get setupScript(): string {
    const provider = this.provider;
    const setup = {
      provider: provider?.id ?? '', mode: this.mode, watch: provider?.watch ?? [], selectOnPlay: provider?.selectOnPlay === true,
      hosts: provider?.hosts ?? [], signin: provider?.signin ?? [],
    };
    return `window.__coupleRoomSetup = ${JSON.stringify(setup)};`;
  }

  get userAgentMode(): 'mobile' | 'desktop' {
    return this.provider?.android?.userAgent ?? 'mobile';
  }

  attach(port: BrowserPort): void {
    this.port = port;
  }

  detach(port?: BrowserPort): void {
    if (!port || this.port === port) this.port = null;
  }

  // Shows a page of `provider`. A different service gets a fresh web view;
  // the same one navigates in place.
  open(provider: ProviderConfig, url: string, mode: BridgeMode): void {
    const fresh = this.provider?.id !== provider.id;
    if (fresh) {
      this.clear();
      this.provider = provider;
      this.session += 1;
      this.port = null;
      this.initialUrl = url;
      this.mode = mode;
      this.openingSince = this.now();
    } else {
      this.setMode(mode);
      this.navigate(url);
    }
    this.target = mode === 'watch' ? url : null;
    this.reachedTarget = false;
    this.changed();
  }

  setMode(mode: BridgeMode): void {
    if (this.mode === mode) return;
    this.mode = mode;
    this.evaluate({ op: 'mode', mode });
    this.backToFilm();
    if (mode === 'watch') this.openingSince = this.now();
    this.changed();
  }

  // The playback bar's Show page and Hide page.
  get canShowPage(): boolean {
    return this.mode === 'watch' && (this.playerShown || this.pageShown);
  }

  showPage(show: boolean): void {
    if (this.pageShown === show) return;
    this.pageShown = show;
    this.evaluate({ op: 'view', page: show });
    this.changed();
  }

  // The page is covered while the film opens on it: until the bridge shows
  // the player alone, for a few seconds at most, and never when the person is
  // needed on the page or where the film starts with the service's own play
  // button.
  get veiledNow(): boolean {
    return this.veiled(this.now());
  }

  veiled(now: number): boolean {
    return this.mode === 'watch' && !this.playerShown && !this.pageShown && !this.serviceDialog && !this.signin
      && !this.awayFromTitle && this.provider?.selectOnPlay !== true && now - this.openingSince < veilMs;
  }

  close(): void {
    if (!this.provider) return;
    this.clear();
    this.provider = null;
    this.session += 1;
    this.port = null;
    this.initialUrl = null;
    this.mode = 'browse';
    this.changed();
  }

  goBack(): void {
    this.port?.goBack();
  }

  // While watching, the page has wandered off the title: a profile picker,
  // the service's home page. The room's title is one tap away.
  get awayFromTitle(): boolean {
    return this.mode === 'watch' && this.target !== null && !this.signin && !this.loading && this.url !== '' && !this.onTarget();
  }

  returnToTitle(): void {
    if (!this.target) return;
    this.backToFilm();
    this.navigate(this.target);
  }

  // From the native web view's navigation events.
  navigated(state: { url: string; canGoBack: boolean; loading: boolean }): void {
    if (this.canGoBack === state.canGoBack && this.loading === state.loading && this.url === state.url) return;
    if (state.loading && !this.loading) this.pageOpening();
    this.canGoBack = state.canGoBack;
    this.loading = state.loading;
    if (state.url) this.url = state.url;
    this.changed();
  }

  // Messages come from the bridge in every frame of the page. Only the top
  // frame speaks for the page and its sign-in; videos and choices count only
  // from the service's own frames, never an ad's or anyone else's.
  receive(json: string, localNow: number, source: MessageSource = { mainFrame: true, origin: '' }): void {
    let message: unknown;
    try {
      message = JSON.parse(json);
    } catch {
      return;
    }
    if (!isRecord(message)) return;
    const topOnly = message.t === 'page' || message.t === 'signin' || message.t === 'view';
    if (topOnly ? !source.mainFrame : !source.mainFrame && !this.serviceFrame(source.origin)) return;
    switch (message.t) {
      case 'page':
        this.url = text(message.url);
        this.title = text(message.title);
        // A page whose bridge started before a mode change hears it again,
        // and a new page that the person wants whole.
        this.evaluate({ op: 'mode', mode: this.mode });
        if (this.pageShown) this.evaluate({ op: 'view', page: true });
        this.checkMovedOn();
        this.checkLoad();
        this.changed();
        return;
      case 'view': {
        const player = message.player === true;
        const dialog = message.dialog === true;
        if (player === this.playerShown && dialog === this.serviceDialog) return;
        this.playerShown = player;
        this.serviceDialog = dialog;
        this.changed();
        return;
      }
      case 'signin': {
        const active = message.active === true;
        if (active === this.signin) return;
        this.signin = active;
        // Services land on their home page after sign-in: go back to the title.
        if (!active && this.mode === 'watch' && this.target && !this.onTarget()) this.navigate(this.target);
        this.onSignin?.(active);
        this.changed();
        return;
      }
      case 'video': {
        const frame = text(message.frame) || 'main';
        const before = this.video;
        this.frames.set(frame, {
          frame,
          positionMs: number(message.positionMs),
          durationMs: number(message.durationMs),
          paused: message.paused === true,
          waiting: message.waiting === true,
          ended: message.ended === true,
          muted: message.muted === true,
          rate: number(message.rate) || 1,
          ad: message.ad === true,
          ready: message.ready === true,
          at: localNow,
        });
        this.pickMain(localNow);
        this.checkLoad();
        this.checkSeek();
        const after = this.video;
        if (!before || !after || before.paused !== after.paused || before.ad !== after.ad || before.ready !== after.ready || before.ended !== after.ended) this.changed();
        return;
      }
      case 'gone':
        if (typeof message.frame === 'string') this.frames.delete(message.frame);
        else this.frames.clear();
        this.pickMain(localNow);
        this.changed();
        return;
      case 'started': {
        const provider = this.provider;
        const url = text(message.url);
        const key = provider ? watchKey(provider, url) : null;
        // The choice is the title the page is showing.
        if (this.mode !== 'browse' || !provider || key === null || key !== watchKey(provider, this.url)) return;
        this.onStarted?.({ url, title: text(message.title), positionMs: number(message.positionMs), durationMs: number(message.durationMs) });
        return;
      }
      case 'user': {
        const op = message.op;
        if (this.mode !== 'watch' || (op !== 'play' && op !== 'pause' && op !== 'seek')) return;
        this.onUserAction?.({ op, positionMs: number(message.positionMs) });
        return;
      }
      default:
        return;
    }
  }

  // VideoAdapter: the sync engine drives the service's own player.

  load(url: string): Promise<boolean> {
    this.pendingLoad?.(false);
    this.setMode('watch');
    if (this.target !== url) {
      this.backToFilm();
      this.openingSince = this.now();
    }
    this.target = url;
    this.reachedTarget = this.onTarget();
    this.movedOnKey = null;
    if (!this.onTarget()) {
      this.frames.clear();
      this.video = null;
      this.navigate(url);
    }
    return new Promise((resolve) => {
      this.pendingLoad = resolve;
      this.checkLoad();
    });
  }

  unload(): void {
    this.pendingLoad?.(false);
    this.pendingLoad = null;
    this.target = null;
    this.reachedTarget = false;
    this.finishSeek(false);
  }

  seek(ms: number): Promise<boolean> {
    this.finishSeek(true);
    this.evaluate({ op: 'seek', ms: Math.round(ms) });
    return new Promise((resolve) => {
      const timer = this.timers.setTimeout(() => this.finishSeek(true), seekGiveUpMs);
      this.pendingSeek = { ms, resolve, timer };
      this.checkSeek();
    });
  }

  play(): void { this.evaluate({ op: 'play' }); }
  pause(): void { this.evaluate({ op: 'pause' }); }
  setRate(rate: number): void { this.evaluate({ op: 'rate', rate }); }

  positionMs(): number {
    const video = this.video;
    if (!video) return 0;
    if (!this.moving(video)) return video.positionMs;
    const position = video.positionMs + Math.max(0, this.now() - video.at) * video.rate;
    return video.durationMs > 0 ? Math.min(video.durationMs, position) : position;
  }

  isPlaying(): boolean {
    return !!this.video && this.moving(this.video);
  }

  failed(): boolean { return false; }

  canPlay(provider: string): boolean {
    return servicesFor(this.platform).some(({ id }) => id === provider);
  }

  durationMs(): number { return this.video?.durationMs ?? 0; }

  interruption(): 'ad' | 'signin' | null {
    if (this.signin) return 'signin';
    return this.video?.ad ? 'ad' : null;
  }

  private moving(video: VideoState): boolean {
    return !video.paused && !video.waiting && !video.ended && !video.ad;
  }

  private onTarget(): boolean {
    const provider = this.provider;
    if (!provider || !this.target || !this.url) return false;
    const key = watchKey(provider, this.target);
    return key !== null && key === watchKey(provider, this.url);
  }

  private serviceFrame(origin: string): boolean {
    const provider = this.provider;
    if (!provider) return false;
    if (provider.sample) return origin !== '' && origin === this.apiOrigin;
    const host = hostOf(origin);
    return host !== '' && provider.hosts.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
  }

  private checkMovedOn(): void {
    const provider = this.provider;
    if (this.mode !== 'watch' || !provider || !this.target) return;
    if (this.onTarget()) {
      this.reachedTarget = true;
      return;
    }
    const key = watchKey(provider, this.url);
    if (!this.reachedTarget || key === null || key === this.movedOnKey) return;
    this.movedOnKey = key;
    this.onMovedOn?.({ url: this.url, title: this.title });
  }

  private checkLoad(): void {
    if (this.pendingLoad && this.video?.ready && this.onTarget()) {
      const resolve = this.pendingLoad;
      this.pendingLoad = null;
      resolve(true);
    }
  }

  private checkSeek(): void {
    const seek = this.pendingSeek;
    if (seek && this.video && Math.abs(this.video.positionMs - seek.ms) <= seekToleranceMs) this.finishSeek(true);
  }

  private finishSeek(ok: boolean): void {
    const seek = this.pendingSeek;
    if (!seek) return;
    this.pendingSeek = null;
    this.timers.clearTimeout(seek.timer);
    seek.resolve(ok);
  }

  private pickMain(localNow: number): void {
    let best: VideoState | null = null;
    for (const [frame, state] of this.frames) {
      if (localNow - state.at > frameStaleMs) {
        this.frames.delete(frame);
        continue;
      }
      if (!best || state.durationMs > best.durationMs) best = state;
    }
    this.video = best;
  }

  private navigate(url: string): void {
    this.pageOpening();
    if (this.port) this.port.load(url);
    else this.initialUrl = url;
  }

  // A new page starts covered, until its bridge says how it's shown.
  private pageOpening(): void {
    this.openingSince = this.now();
    this.playerShown = false;
    this.serviceDialog = false;
  }

  // A new title, or a new turn at watching, starts with the film alone.
  private backToFilm(): void {
    if (this.pageShown) this.showPage(false);
  }

  private evaluate(command: object): void {
    this.port?.evaluate(commandScript(command));
  }

  private clear(): void {
    this.unload();
    this.frames.clear();
    this.video = null;
    this.url = '';
    this.title = '';
    this.signin = false;
    this.canGoBack = false;
    this.loading = false;
    this.playerShown = false;
    this.pageShown = false;
    this.serviceDialog = false;
  }
}
