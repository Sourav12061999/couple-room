import { AuthRequiredError, ServiceError, type WatchApi } from './api.ts';
import { Observable } from './observable.ts';

// The title cards: films and series from the catalog the Worker serves
// (worker/titles.ts, which these types mirror). The catalog only says what
// exists and where it streams; choosing a title hands its watch address to
// the room, and each of you plays it in your own browser on your own account.

export type TitleKind = 'movie' | 'series';
export interface TitleService {
  provider: string;
  kind: 'subscription' | 'free';
  // Null when the catalog has no address this room can open.
  url: string | null;
}
export interface TitleEpisode { number: number; title: string; overview: string; services: TitleService[] }
export interface TitleSeason { number: number; title: string; episodes: TitleEpisode[] }
export interface TitleCard {
  id: string;
  kind: TitleKind;
  title: string;
  year: number | null;
  overview: string;
  rating: number | null;
  genres: string[];
  poster: string | null;
  backdrop: string | null;
  services: TitleService[];
}
export interface TitleDetail extends TitleCard {
  runtimeMin: number | null;
  cast: string[];
  seasons: TitleSeason[];
}

export type KindFilter = 'all' | TitleKind;

// The way to play a title that suits what the person asked for: their chosen
// service if it has the title, otherwise the first that can be opened.
export function playableOn(services: readonly TitleService[], provider: string | null = null): TitleService | null {
  const openable = services.filter((service) => service.url !== null);
  return openable.find((service) => service.provider === provider) ?? openable[0] ?? null;
}

const unavailable = 'Titles are unavailable right now. Try again in a moment.';

// What the cards screen shows: the current page of titles for a search, a
// service and a kind. Each change starts again from the first page; an answer
// to an earlier question never replaces a later one.
export class TitleBrowser extends Observable {
  titles: TitleCard[] = [];
  query = '';
  service: string | null = null;
  kind: KindFilter = 'all';
  loading = false;
  loadingMore = false;
  error: string | null = null;
  // Set once a first page has arrived, so an empty result can say so.
  loaded = false;

  private cursor: string | null = null;
  private generation = 0;
  private readonly api: WatchApi;
  private readonly token: string;

  constructor(api: WatchApi, token: string) {
    super();
    this.api = api;
    this.token = token;
  }

  get hasMore(): boolean {
    return this.cursor !== null;
  }

  setQuery(query: string): void {
    if (query === this.query) return;
    this.query = query;
    void this.load();
  }

  setService(service: string | null): void {
    if (service === this.service) return;
    this.service = service;
    void this.load();
  }

  setKind(kind: KindFilter): void {
    if (kind === this.kind) return;
    this.kind = kind;
    void this.load();
  }

  private path(cursor: string | null): string {
    const query = new URLSearchParams();
    const search = this.query.trim();
    if (search) query.set('q', search);
    if (this.service) query.set('service', this.service);
    if (this.kind !== 'all') query.set('type', this.kind);
    if (cursor) query.set('cursor', cursor);
    const text = query.toString();
    return text ? `v1/titles?${text}` : 'v1/titles';
  }

  // The first page for the current search and filters.
  async load(): Promise<void> {
    const generation = ++this.generation;
    this.loading = true;
    this.loadingMore = false;
    this.error = null;
    this.changed();
    try {
      const page = await this.api.request<{ titles: TitleCard[]; nextCursor: string | null }>(this.path(null), { token: this.token });
      if (generation !== this.generation) return;
      this.titles = page.titles;
      this.cursor = page.nextCursor;
      this.loaded = true;
    } catch (error) {
      if (generation !== this.generation) return;
      this.titles = [];
      this.cursor = null;
      this.error = message(error);
    } finally {
      if (generation === this.generation) {
        this.loading = false;
        this.changed();
      }
    }
  }

  // The next page, added after the titles already shown.
  async more(): Promise<void> {
    const cursor = this.cursor;
    if (cursor === null || this.loading || this.loadingMore) return;
    const generation = this.generation;
    this.loadingMore = true;
    this.changed();
    try {
      const page = await this.api.request<{ titles: TitleCard[]; nextCursor: string | null }>(this.path(cursor), { token: this.token });
      if (generation !== this.generation) return;
      const known = new Set(this.titles.map(({ id }) => id));
      this.titles = [...this.titles, ...page.titles.filter(({ id }) => !known.has(id))];
      this.cursor = page.nextCursor;
    } catch (error) {
      if (generation !== this.generation) return;
      this.error = message(error);
    } finally {
      if (generation === this.generation) {
        this.loadingMore = false;
        this.changed();
      }
    }
  }

  // A title with its seasons and episodes.
  async detail(id: string): Promise<TitleDetail> {
    const { title } = await this.api.request<{ title: TitleDetail }>(`v1/titles/${encodeURIComponent(id)}`, { token: this.token });
    return title;
  }
}

export function message(error: unknown): string {
  return error instanceof ServiceError || error instanceof AuthRequiredError ? error.message : unavailable;
}
