import { describe, expect, test } from 'bun:test';
import { enabledProviders } from '../worker/providers';
import { cardFrom, detailFrom, titlesRoute, type TitlesFetch } from '../worker/titles';

const origin = 'https://room.example.com';
const providers = enabledProviders({});
const withSample = enabledProviders({ TEST_MEDIA_ENABLED: 'true' });

const netflixOption = {
  service: { id: 'netflix', name: 'Netflix' }, type: 'subscription',
  link: 'https://www.netflix.com/title/80057281', videoLink: 'https://www.netflix.com/watch/80057281',
};

function show(overrides: Record<string, unknown> = {}) {
  return {
    itemType: 'show', showType: 'movie', id: '155', title: 'Monsoon Letters', releaseYear: 2019, rating: 82,
    overview: 'A   letter that arrives\n twenty years late.', genres: [{ id: 'drama', name: 'Drama' }, { id: 'romance', name: 'Romance' }],
    imageSet: {
      verticalPoster: { w360: 'https://img.example.com/p360.jpg', w480: 'https://img.example.com/p480.jpg' },
      horizontalBackdrop: { w1080: 'https://img.example.com/b1080.jpg' },
    },
    streamingOptions: { in: [netflixOption], us: [] },
    ...overrides,
  };
}

describe('title cards', () => {
  test('keep what a subscription plays, tidy the text and pick the right pictures', () => {
    const card = cardFrom(show(), 'in', providers, origin);
    expect(card).toEqual({
      id: '155', kind: 'movie', title: 'Monsoon Letters', year: 2019, rating: 82,
      overview: 'A letter that arrives twenty years late.', genres: ['Drama', 'Romance'],
      poster: 'https://img.example.com/p480.jpg', backdrop: 'https://img.example.com/b1080.jpg',
      services: [{ provider: 'netflix', kind: 'subscription', url: 'https://www.netflix.com/watch/80057281' }],
    });
  });

  test('leave out rentals, services the room cannot open, and titles nobody can play', () => {
    const options = [
      { service: { id: 'prime' }, type: 'rent', link: 'https://www.primevideo.com/detail/B0ABCDEFGH' },
      { service: { id: 'disney' }, type: 'subscription', link: 'https://www.disneyplus.com/movies/x/1' },
    ];
    expect(cardFrom(show({ streamingOptions: { in: options } }), 'in', providers, origin)).toBeNull();
    expect(cardFrom(show({ streamingOptions: { in: [...options, netflixOption] } }), 'in', providers, origin)?.services.map((s) => s.provider)).toEqual(['netflix']);
    expect(cardFrom(show(), 'us', providers, origin)).toBeNull();
    expect(cardFrom({ id: '1' }, 'in', providers, origin)).toBeNull();
  });

  test("open Netflix's title page link in the player, and refuse an address the service does not own", () => {
    const pageOnly = { ...netflixOption, videoLink: undefined };
    expect(cardFrom(show({ streamingOptions: { in: [pageOnly] } }), 'in', providers, origin)?.services[0].url).toBe('https://www.netflix.com/watch/80057281');
    const elsewhere = { ...netflixOption, videoLink: 'https://evil.example.com/watch/80057281', link: 'https://evil.example.com/title/80057281' };
    expect(cardFrom(show({ streamingOptions: { in: [elsewhere] } }), 'in', providers, origin)?.services).toEqual([{ provider: 'netflix', kind: 'subscription', url: null }]);
  });

  test('a series carries its seasons and each episode’s own address', () => {
    const episode = (id: string, title: string) => ({ title, overview: 'x', streamingOptions: { in: [{ ...netflixOption, videoLink: `https://www.netflix.com/watch/${id}` }] } });
    const detail = detailFrom(show({
      showType: 'series', firstAirYear: 2021, seasons: [
        { title: 'Season 1', episodes: [episode('1001', 'Pilot'), episode('1002', 'The letter')] },
        { title: '', episodes: [{ title: '', streamingOptions: {} }] },
      ],
    }), 'in', providers, origin);
    expect(detail?.kind).toBe('series');
    expect(detail?.year).toBe(2021);
    expect(detail?.seasons.map((season) => season.episodes.length)).toEqual([2, 1]);
    expect(detail?.seasons[0].episodes[1]).toMatchObject({ number: 2, title: 'The letter', services: [{ provider: 'netflix', url: 'https://www.netflix.com/watch/1002' }] });
    expect(detail?.seasons[1]).toMatchObject({ number: 2, title: 'Season 2' });
    expect(detail?.seasons[1].episodes[0]).toMatchObject({ number: 1, title: 'Episode 1', services: [] });
  });
});

function recorder(response: unknown, status = 200) {
  const calls: { url: URL; headers: Record<string, string> }[] = [];
  const fetchImpl: TitlesFetch = async (input, init) => {
    calls.push({ url: new URL(input), headers: init.headers });
    return Response.json(response, { status });
  };
  return { calls, fetchImpl };
}

const ask = (path: string, env: Record<string, string | undefined>, fetchImpl?: TitlesFetch) =>
  titlesRoute(new Request(`${origin}${path}`), env, fetchImpl);

describe('titles route', () => {
  test('browses popular titles on every service the room can open, in the asker’s country', async () => {
    const { calls, fetchImpl } = recorder({ shows: [show(), show({ id: '9', streamingOptions: { in: [] } })], hasMore: true, nextCursor: 'abc' });
    const response = await ask('/v1/titles?country=IN', { STREAMING_API_KEY: 'key' }, fetchImpl);
    expect(response.status).toBe(200);
    const body = await response.json<{ titles: { id: string }[]; nextCursor: string | null }>();
    expect(body.titles.map((title) => title.id)).toEqual(['155']);
    expect(body.nextCursor).toBe('abc');
    const call = calls[0];
    expect(call.url.origin + call.url.pathname).toBe('https://api.movieofthenight.com/v4/shows/search/filters');
    expect(call.url.searchParams.get('country')).toBe('in');
    expect(call.url.searchParams.get('catalogs')).toBe('netflix.subscription,prime.subscription,crunchyroll');
    expect(call.url.searchParams.get('series_granularity')).toBe('show');
    expect(call.headers['X-API-Key']).toBe('key');
  });

  test('narrows to one service and type, and pages on the cursor', async () => {
    const { calls, fetchImpl } = recorder({ shows: [], hasMore: false });
    await ask('/v1/titles?service=prime&type=series&cursor=c1', { STREAMING_API_KEY: 'key' }, fetchImpl);
    const params = calls[0].url.searchParams;
    expect(params.get('catalogs')).toBe('prime.subscription');
    expect(params.get('show_type')).toBe('series');
    expect(params.get('cursor')).toBe('c1');
    expect(params.get('country')).toBe('us');
  });

  test('searches by title, which answers with a bare list', async () => {
    const { calls, fetchImpl } = recorder([show()]);
    const response = await ask('/v1/titles?q=Monsoon&country=in', { STREAMING_API_KEY: 'key' }, fetchImpl);
    expect(calls[0].url.pathname).toBe('/v4/shows/search/title');
    expect(calls[0].url.searchParams.get('title')).toBe('Monsoon');
    expect((await response.json<{ titles: unknown[] }>()).titles).toHaveLength(1);
  });

  test('reaches a RapidAPI key through its own host', async () => {
    const { calls, fetchImpl } = recorder({ shows: [], hasMore: false });
    await ask('/v1/titles', { STREAMING_API_KEY: 'key', STREAMING_API_BASE: 'https://streaming-availability.p.rapidapi.com' }, fetchImpl);
    expect(calls[0].headers).toMatchObject({ 'X-RapidAPI-Key': 'key', 'X-RapidAPI-Host': 'streaming-availability.p.rapidapi.com' });
    expect(calls[0].url.pathname).toBe('/shows/search/filters');
  });

  test('opens a series with every season and episode', async () => {
    const { calls, fetchImpl } = recorder(show({ showType: 'series', seasons: [{ title: 'Season 1', episodes: [{ title: 'Pilot', streamingOptions: { in: [netflixOption] } }] }] }));
    const response = await ask(`/v1/titles/${encodeURIComponent('tv/87108')}?country=in`, { STREAMING_API_KEY: 'key' }, fetchImpl);
    expect(calls[0].url.pathname).toBe('/v4/shows/tv/87108');
    expect(calls[0].url.searchParams.get('series_granularity')).toBe('episode');
    const { title } = await response.json<{ title: { seasons: { episodes: unknown[] }[] } }>();
    expect(title.seasons[0].episodes).toHaveLength(1);
  });

  test('says plainly when a title is gone, the catalog is busy or it is down', async () => {
    const gone = await ask('/v1/titles/tt0000001', { STREAMING_API_KEY: 'key' }, recorder({}, 404).fetchImpl);
    expect(gone.status).toBe(404);
    const busy = await ask('/v1/titles', { STREAMING_API_KEY: 'key' }, recorder({}, 429).fetchImpl);
    expect(busy.status).toBe(503);
    expect((await busy.json<{ error: string }>()).error).toBe('Titles are busy. Try again in a minute.');
    const down = await ask('/v1/titles', { STREAMING_API_KEY: 'key' }, recorder({}, 500).fetchImpl);
    expect(down.status).toBe(502);
    const invalid = await ask('/v1/titles/..%2F..', { STREAMING_API_KEY: 'key' });
    expect(invalid.status).toBe(404);
    expect((await ask('/v1/titles?service=hotstar', { STREAMING_API_KEY: 'key' })).status).toBe(400);
  });

  test('without a key the room still works where the sample film is on, and says so where it is not', async () => {
    expect((await ask('/v1/titles', {})).status).toBe(503);
    const response = await ask('/v1/titles', { TEST_MEDIA_ENABLED: 'true' });
    const { titles } = await response.json<{ titles: { id: string; services: { provider: string; url: string }[] }[] }>();
    expect(titles.map((title) => title.id)).toEqual(['sample-sync-test', 'sample-letters']);
    expect(titles[0].services[0]).toEqual({ provider: 'sample', kind: 'free', url: `${origin}/sample/watch/sync-test` });
    expect(withSample.some((provider) => provider.sample)).toBe(true);
    const filtered = await (await ask('/v1/titles?type=series&q=let', { TEST_MEDIA_ENABLED: 'true' })).json<{ titles: { id: string }[] }>();
    expect(filtered.titles.map((title) => title.id)).toEqual(['sample-letters']);
    const detail = await (await ask('/v1/titles/sample-letters', { TEST_MEDIA_ENABLED: 'true' })).json<{ title: { seasons: { episodes: { services: { url: string }[] }[] }[] } }>();
    expect(detail.title.seasons[0].episodes.map((episode) => episode.services[0].url)).toEqual([`${origin}/sample/watch/letters-1x01`, `${origin}/sample/watch/letters-1x02`]);
    expect((await ask('/v1/titles/sample-letters', {})).status).toBe(404);
  });

  test('puts the sample first on the first page only', async () => {
    const { fetchImpl } = recorder({ shows: [show()], hasMore: true, nextCursor: 'n' });
    const first = await (await ask('/v1/titles?country=in', { STREAMING_API_KEY: 'key', TEST_MEDIA_ENABLED: 'true' }, fetchImpl)).json<{ titles: { id: string }[] }>();
    expect(first.titles.map((title) => title.id)).toEqual(['sample-sync-test', 'sample-letters', '155']);
    const next = await (await ask('/v1/titles?country=in&cursor=n', { STREAMING_API_KEY: 'key', TEST_MEDIA_ENABLED: 'true' }, fetchImpl)).json<{ titles: { id: string }[] }>();
    expect(next.titles.map((title) => title.id)).toEqual(['155']);
  });
});
