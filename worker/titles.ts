import { enabledProviders, validateSelection, type Provider } from './providers';
import { sampleTitles } from './sample';

// The title catalog: films and series from an outside catalog (the Streaming
// Availability API), as cards the apps draw themselves. The catalog only says
// what exists and where it streams. It never carries video: choosing a title
// hands its watch address to the room, and each partner plays it in their own
// in-app browser, on their own account.
//
// The API key lives here, as a Worker secret, so no app ever holds it.

export type StreamKind = 'subscription' | 'free';
export interface TitleService {
  provider: string;
  kind: StreamKind;
  // Where the title plays on the service. Null when the catalog has no
  // address this room can open.
  url: string | null;
}
export interface TitleEpisode { number: number; title: string; overview: string; services: TitleService[] }
export interface TitleSeason { number: number; title: string; episodes: TitleEpisode[] }
export interface TitleCard {
  id: string;
  kind: 'movie' | 'series';
  title: string;
  year: number | null;
  overview: string;
  // 0 to 100, the average of ratings found online.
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

export interface TitlesEnv {
  APP_ENV?: string;
  TEST_MEDIA_ENABLED?: string;
  STREAMING_API_KEY?: string;
  // Defaults to the Streaming Availability API. A RapidAPI address works too.
  STREAMING_API_BASE?: string;
}

const defaultBase = 'https://api.movieofthenight.com/v4';
// Catalog service ids this room can open, by the room's own provider ids.
// Netflix, Prime Video and Crunchyroll are what the catalog and the apps share.
const catalogServices: Record<string, string> = { netflix: 'netflix', prime: 'prime', crunchyroll: 'crunchyroll' };
// What to search in for each service: the titles a subscription plays.
const catalogs: Record<string, string> = { netflix: 'netflix.subscription', prime: 'prime.subscription', crunchyroll: 'crunchyroll' };
const listTtlSeconds = 30 * 60;
const detailTtlSeconds = 6 * 60 * 60;
const upstreamTimeoutMs = 8_000;

type Raw = Record<string, unknown>;
const isRaw = (value: unknown): value is Raw => typeof value === 'object' && value !== null && !Array.isArray(value);
const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, max) : '');
const whole = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : null);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

// Netflix's catalog links a title's page, and the same number opens it in the
// player.
function watchAddress(provider: string, raw: string): string {
  return provider === 'netflix' ? raw.replace(/^(https:\/\/www\.netflix\.com)\/title\/(\d+)/, '$1/watch/$2') : raw;
}

// The services a streaming-options entry offers that this room can play.
// Rentals and purchases are left out: they aren't on anyone's subscription.
export function servicesFrom(options: unknown, providers: readonly Provider[], origin: string): TitleService[] {
  const found = new Map<string, TitleService>();
  for (const entry of list(options)) {
    if (!isRaw(entry)) continue;
    const catalogService = entry.service;
    if (!isRaw(catalogService)) continue;
    const provider = providers.find(({ id }) => catalogServices[id] === catalogService.id);
    const kind = entry.type === 'subscription' || entry.type === 'free' ? entry.type : null;
    if (!provider || !kind) continue;
    const address = text(entry.videoLink, 2_000) || text(entry.link, 2_000);
    const chosen = address ? validateSelection(provider, watchAddress(provider.id, address), origin) : null;
    const existing = found.get(provider.id);
    if (existing && (existing.url || !chosen)) continue;
    found.set(provider.id, { provider: provider.id, kind, url: chosen?.url ?? null });
  }
  return [...found.values()];
}

function imageFrom(set: unknown, key: string, widths: readonly string[]): string | null {
  const group = isRaw(set) && isRaw(set[key]) ? set[key] : null;
  if (!group) return null;
  for (const width of widths) {
    const url = text(group[width], 600);
    if (url.startsWith('https://')) return url;
  }
  return null;
}

export function cardFrom(raw: unknown, country: string, providers: readonly Provider[], origin: string): TitleCard | null {
  if (!isRaw(raw)) return null;
  const id = text(raw.id, 40);
  const title = text(raw.title, 200);
  if (!id || !title) return null;
  const options = isRaw(raw.streamingOptions) ? raw.streamingOptions[country] : undefined;
  const services = servicesFrom(options, providers, origin);
  if (services.length === 0) return null;
  const kind = raw.showType === 'series' ? 'series' : 'movie';
  const set = raw.imageSet;
  return {
    id, kind, title,
    year: whole(kind === 'series' ? raw.firstAirYear : raw.releaseYear),
    overview: text(raw.overview, 600),
    rating: whole(raw.rating),
    genres: list(raw.genres).flatMap((genre) => (isRaw(genre) && text(genre.name, 40) ? [text(genre.name, 40)] : [])).slice(0, 4),
    poster: imageFrom(set, 'verticalPoster', ['w480', 'w360', 'w600']),
    backdrop: imageFrom(set, 'horizontalBackdrop', ['w1080', 'w720']) ?? imageFrom(set, 'horizontalPoster', ['w1080', 'w720']),
    services,
  };
}

export function detailFrom(raw: unknown, country: string, providers: readonly Provider[], origin: string): TitleDetail | null {
  const card = cardFrom(raw, country, providers, origin);
  if (!card || !isRaw(raw)) return null;
  const seasons: TitleSeason[] = list(raw.seasons).flatMap((season, seasonIndex) => {
    if (!isRaw(season)) return [];
    const episodes: TitleEpisode[] = list(season.episodes).flatMap((episode, episodeIndex) => {
      if (!isRaw(episode)) return [];
      const options = isRaw(episode.streamingOptions) ? episode.streamingOptions[country] : undefined;
      return [{
        number: episodeIndex + 1,
        title: text(episode.title, 200) || `Episode ${episodeIndex + 1}`,
        overview: text(episode.overview, 400),
        services: servicesFrom(options, providers, origin),
      }];
    });
    return [{ number: seasonIndex + 1, title: text(season.title, 120) || `Season ${seasonIndex + 1}`, episodes }];
  });
  return {
    ...card,
    runtimeMin: whole(raw.runtime),
    cast: list(raw.cast).flatMap((name) => (text(name, 80) ? [text(name, 80)] : [])).slice(0, 6),
    seasons,
  };
}

// The built-in sample, for trying the whole flow without a catalog key. Its
// watch pages are served by this Worker (worker/sample.ts).
function sampleServices(origin: string, slug: string): TitleService[] {
  return [{ provider: 'sample', kind: 'free', url: `${origin}/sample/watch/${slug}` }];
}

const sampleBase = { year: 2026, rating: null, genres: ['Sample'], backdrop: null };

export function sampleCards(origin: string): TitleDetail[] {
  const episode = (number: number): TitleEpisode => ({
    number, title: sampleTitles[`letters-1x0${number}`], overview: 'A 90-second timecoded clip. It plays the same on both screens.',
    services: sampleServices(origin, `letters-1x0${number}`),
  });
  return [
    {
      ...sampleBase, id: 'sample-sync-test', kind: 'movie', title: 'Sync test', poster: null, runtimeMin: 2, cast: [],
      overview: 'A short timecoded clip for trying Couple Room without a subscription.',
      services: sampleServices(origin, 'sync-test'), seasons: [],
    },
    {
      ...sampleBase, id: 'sample-letters', kind: 'series', title: 'Letters', poster: null, runtimeMin: null, cast: [],
      overview: 'A two-episode sample series, for trying seasons and episodes.',
      services: sampleServices(origin, 'letters-1x01'),
      seasons: [{ number: 1, title: 'Season 1', episodes: [episode(1), episode(2)] }],
    },
  ];
}

const withoutDetail = ({ runtimeMin: _runtime, cast: _cast, seasons: _seasons, ...card }: TitleDetail): TitleCard => card;

function json(data: object, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

class UpstreamError extends Error {
  constructor(readonly status: number) {
    super(`Catalog request failed: ${status}`);
  }
}

export type TitlesFetch = (input: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>;

function catalogHeaders(env: TitlesEnv, base: string): Record<string, string> {
  const key = env.STREAMING_API_KEY ?? '';
  return base.includes('rapidapi.com')
    ? { 'X-RapidAPI-Key': key, 'X-RapidAPI-Host': new URL(base).host, Accept: 'application/json' }
    : { 'X-API-Key': key, Accept: 'application/json' };
}

async function upstream(env: TitlesEnv, fetchImpl: TitlesFetch, path: string, query: Record<string, string>): Promise<unknown> {
  const base = (env.STREAMING_API_BASE ?? defaultBase).replace(/\/+$/, '');
  const url = new URL(`${base}${path}`);
  for (const [name, value] of Object.entries(query)) if (value) url.searchParams.set(name, value);
  const response = await fetchImpl(url.toString(), { headers: catalogHeaders(env, base), signal: AbortSignal.timeout(upstreamTimeoutMs) });
  if (!response.ok) throw new UpstreamError(response.status);
  return response.json();
}

// Cloudflare's per-data-center cache keeps repeat browsing off the catalog's
// request quota. It is absent in unit tests, which then fetch every time.
async function cached(key: string, ttlSeconds: number, produce: () => Promise<unknown>): Promise<unknown> {
  const store = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  const request = new Request(`https://titles.cache.internal/${encodeURIComponent(key)}`);
  const hit = await store?.match(request);
  if (hit) return hit.json();
  const value = await produce();
  await store?.put(request, Response.json(value, { headers: { 'Cache-Control': `public, max-age=${ttlSeconds}` } }));
  return value;
}

const country = (request: Request, requested: string | null): string => {
  const asked = requested?.toLowerCase() ?? '';
  if (/^[a-z]{2}$/.test(asked)) return asked;
  const detected = (request as Request & { cf?: { country?: string } }).cf?.country?.toLowerCase() ?? '';
  return /^[a-z]{2}$/.test(detected) ? detected : 'us';
};

const unavailable = 'Titles are unavailable right now. Try again in a moment.';

// GET /v1/titles?q=&service=&type=&cursor=&country=   and   GET /v1/titles/<id>
export async function titlesRoute(request: Request, env: TitlesEnv, fetchImpl: TitlesFetch = (input, init) => fetch(input, init)): Promise<Response> {
  const url = new URL(request.url);
  const providers = enabledProviders(env);
  const origin = url.origin;
  const withSample = providers.some(({ sample }) => sample);
  const configured = Boolean(env.STREAMING_API_KEY);
  const region = country(request, url.searchParams.get('country'));
  const detailId = url.pathname.startsWith('/v1/titles/') ? decodeURIComponent(url.pathname.slice('/v1/titles/'.length)) : null;

  if (detailId !== null) {
    if (!/^[A-Za-z0-9/_-]{1,40}$/.test(detailId)) return json({ error: 'That title isn’t available.' }, 404);
    const sample = sampleCards(origin).find(({ id }) => id === detailId);
    if (sample) return withSample ? json({ title: sample }) : json({ error: 'That title isn’t available.' }, 404);
    if (!configured) return json({ error: unavailable }, 503);
    try {
      const raw = await cached(`detail:${region}:${detailId}`, detailTtlSeconds,
        () => upstream(env, fetchImpl, `/shows/${encodeURI(detailId)}`, { country: region, series_granularity: 'episode' }));
      const title = detailFrom(raw, region, providers, origin);
      return title ? json({ title }) : json({ error: 'That title isn’t on a service you can watch together yet.' }, 404);
    } catch (error) {
      return upstreamFailure(error, 'That title isn’t available.');
    }
  }

  const query = (url.searchParams.get('q') ?? '').trim().slice(0, 80);
  const service = url.searchParams.get('service') ?? '';
  const type = url.searchParams.get('type');
  const cursor = (url.searchParams.get('cursor') ?? '').slice(0, 600);
  if (service && service !== 'sample' && !catalogs[service]) return json({ error: 'That service has no titles here yet.' }, 400);
  const showType = type === 'movie' || type === 'series' ? type : '';
  const samples = withSample && !cursor && (service === '' || service === 'sample')
    ? sampleCards(origin).filter((card) => (!showType || card.kind === showType) && (!query || card.title.toLowerCase().includes(query.toLowerCase()))).map(withoutDetail)
    : [];
  if (service === 'sample' || !configured) {
    if (!configured && !withSample) return json({ error: unavailable }, 503);
    return json({ titles: samples, nextCursor: null });
  }

  try {
    const offered = Object.keys(catalogs).filter((id) => providers.some((provider) => provider.id === id));
    const raw = await cached(`list:${region}:${service}:${showType}:${query}:${cursor}`, listTtlSeconds, () => query
      ? upstream(env, fetchImpl, '/shows/search/title', { country: region, title: query, show_type: showType, series_granularity: 'show' })
      : upstream(env, fetchImpl, '/shows/search/filters', {
        country: region,
        catalogs: service ? catalogs[service] : offered.map((id) => catalogs[id]).join(','),
        show_type: showType, order_by: 'popularity_1week', series_granularity: 'show', cursor,
      }));
    // The title search answers with a bare list; the filter search wraps it.
    const shows = Array.isArray(raw) ? raw : isRaw(raw) ? list(raw.shows) : [];
    const next = !Array.isArray(raw) && isRaw(raw) && raw.hasMore === true ? text(raw.nextCursor, 600) : '';
    const titles = shows.flatMap((show) => {
      const card = cardFrom(show, region, providers, origin);
      return card && (!service || card.services.some(({ provider }) => provider === service)) ? [card] : [];
    });
    return json({ titles: [...samples, ...titles], nextCursor: next || null });
  } catch (error) {
    return upstreamFailure(error, unavailable);
  }
}

function upstreamFailure(error: unknown, missing: string): Response {
  if (error instanceof UpstreamError && error.status === 404) return json({ error: missing }, 404);
  const busy = error instanceof UpstreamError && error.status === 429;
  console.error('Catalog request failed', { reason: error instanceof UpstreamError ? error.status : error instanceof Error ? error.name : 'Unknown' });
  return json({ error: busy ? 'Titles are busy. Try again in a minute.' : unavailable }, busy ? 503 : 502);
}
