import { WatchApi, type HttpFetch } from '../../src/core/api.ts';
import { playableOn, TitleBrowser, type TitleCard } from '../../src/core/titles.ts';

const card = (id: string, extra: Partial<TitleCard> = {}): TitleCard => ({
  id, kind: 'movie', title: `Title ${id}`, year: 2020, overview: '', rating: null, genres: [], poster: null, backdrop: null,
  services: [{ provider: 'netflix', kind: 'subscription', url: `https://www.netflix.com/watch/${id}` }], ...extra,
});

function server(handler: (path: string) => { status?: number; body: unknown } | Promise<{ status?: number; body: unknown }>) {
  const requests: string[] = [];
  const fetchImpl: HttpFetch = async (url, init) => {
    requests.push(url.replace('https://rooms.example/', ''));
    expect(init.headers.Authorization).toBe('Bearer token');
    const { status = 200, body } = await handler(url.replace('https://rooms.example/', ''));
    return { status, text: async () => JSON.stringify(body) };
  };
  return { requests, browser: new TitleBrowser(new WatchApi('https://rooms.example', fetchImpl), 'token') };
}

describe('title browser', () => {
  test('loads the first page, then adds the next without repeating a title', async () => {
    const { browser, requests } = server((path) => (path.includes('cursor=c1')
      ? { body: { titles: [card('2'), card('3')], nextCursor: null } }
      : { body: { titles: [card('1'), card('2')], nextCursor: 'c1' } }));
    await browser.load();
    expect(browser.titles.map(({ id }) => id)).toEqual(['1', '2']);
    expect(browser.hasMore).toBe(true);
    expect(browser.loaded).toBe(true);
    await browser.more();
    expect(browser.titles.map(({ id }) => id)).toEqual(['1', '2', '3']);
    expect(browser.hasMore).toBe(false);
    expect(requests).toEqual(['v1/titles', 'v1/titles?cursor=c1']);
    await browser.more();
    expect(requests).toHaveLength(2);
  });

  test('asks again from the first page when the search, service or kind changes', async () => {
    const { browser, requests } = server(() => ({ body: { titles: [], nextCursor: null } }));
    browser.setQuery('monsoon letters');
    browser.setService('netflix');
    browser.setKind('series');
    await Promise.resolve();
    await browser.load();
    expect(requests.at(-1)).toBe('v1/titles?q=monsoon+letters&service=netflix&type=series');
    browser.setKind('series');
    expect(requests.filter((path) => path.includes('type=series')).length).toBeGreaterThan(0);
  });

  test('never lets an answer to an earlier question replace a later one', async () => {
    const answers: ((value: { body: unknown }) => void)[] = [];
    const { browser } = server(() => new Promise<{ body: unknown }>((resolve) => { answers.push(resolve); }));
    const first = browser.load();
    browser.setQuery('b');
    answers[1]({ body: { titles: [card('new')], nextCursor: null } });
    await Promise.resolve();
    answers[0]({ body: { titles: [card('old')], nextCursor: null } });
    await first;
    await new Promise<void>((resolve) => { setTimeout(resolve, 0); });
    expect(browser.titles.map(({ id }) => id)).toEqual(['new']);
  });

  test('says what went wrong in the server’s words, and clears it on the next try', async () => {
    let failing = true;
    const { browser } = server(() => (failing ? { status: 503, body: { error: 'Titles are busy. Try again in a minute.' } } : { body: { titles: [card('1')], nextCursor: null } }));
    await browser.load();
    expect(browser.error).toBe('Titles are busy. Try again in a minute.');
    expect(browser.titles).toEqual([]);
    failing = false;
    await browser.load();
    expect(browser.error).toBeNull();
    expect(browser.titles).toHaveLength(1);
  });

  test('opens a title with its seasons, with the id made safe for the address', async () => {
    const { browser, requests } = server(() => ({ body: { title: { ...card('tv/87108'), kind: 'series', runtimeMin: null, cast: [], seasons: [] } } }));
    const detail = await browser.detail('tv/87108');
    expect(detail.kind).toBe('series');
    expect(requests).toEqual(['v1/titles/tv%2F87108']);
  });
});

describe('playing a title', () => {
  const services = [
    { provider: 'prime', kind: 'subscription' as const, url: null },
    { provider: 'netflix', kind: 'subscription' as const, url: 'https://www.netflix.com/watch/1' },
    { provider: 'crunchyroll', kind: 'subscription' as const, url: 'https://www.crunchyroll.com/watch/GRX' },
  ];
  test('prefers the service the person asked for, but only one that can be opened', () => {
    expect(playableOn(services, 'crunchyroll')?.provider).toBe('crunchyroll');
    expect(playableOn(services, 'prime')?.provider).toBe('netflix');
    expect(playableOn(services)?.provider).toBe('netflix');
    expect(playableOn([services[0]])).toBeNull();
  });
});
