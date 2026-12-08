import { expect, test } from 'bun:test';
import { enabledProviders, validateSelection, type Provider } from '../worker/providers';

const api = 'https://api.example.com';
const providers = enabledProviders({ TEST_MEDIA_ENABLED: 'true' });
const get = (id: string): Provider => providers.find((provider) => provider.id === id)!;

test('youtube watch url accepted, home rejected', () => {
  expect(validateSelection(get('youtube'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10#top', api))
    .toEqual({ url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10', key: 'dQw4w9WgXcQ' });
  expect(validateSelection(get('youtube'), 'https://m.youtube.com/watch?v=dQw4w9WgXcQ', api)?.key).toBe('dQw4w9WgXcQ');
  expect(validateSelection(get('youtube'), 'https://www.youtube.com/', api)).toBeNull();
});

test('netflix watch id captured', () => {
  expect(validateSelection(get('netflix'), 'https://www.netflix.com/watch/80100172?trackId=14170286', api)?.key).toBe('80100172');
  expect(validateSelection(get('netflix'), 'https://www.netflix.com/browse', api)).toBeNull();
});

test('crunchyroll episodes accepted with or without a language prefix', () => {
  expect(validateSelection(get('crunchyroll'), 'https://www.crunchyroll.com/watch/GG1U2Q5VY/to-you-in-2000-years', api)?.key).toBe('GG1U2Q5VY');
  expect(validateSelection(get('crunchyroll'), 'https://www.crunchyroll.com/fr/watch/GG1U2Q5VY/', api)?.key).toBe('GG1U2Q5VY');
  expect(validateSelection(get('crunchyroll'), 'https://www.crunchyroll.com/series/GR751KNZY/attack-on-titan', api)).toBeNull();
});

test('prime detail accepted on amazon.com', () => {
  expect(validateSelection(get('prime'), 'https://www.amazon.com/gp/video/detail/B0B8TRDN6V/ref=atv_dp_share?autoplay=1', api))
    .toEqual({ url: 'https://www.amazon.com/gp/video/detail/B0B8TRDN6V?autoplay=1', key: 'B0B8TRDN6V' });
  expect(validateSelection(get('prime'), 'https://www.primevideo.com/detail/0KRGHGZCHKS920ZQGY5LBRF7MA/ref=atv_hm_hom_1', api)?.key)
    .toBe('0KRGHGZCHKS920ZQGY5LBRF7MA');
  expect(validateSelection(get('prime'), 'https://www.primevideo.com/region/eu/detail/0KRGHGZCHKS920ZQGY5LBRF7MA', api)?.key)
    .toBe('0KRGHGZCHKS920ZQGY5LBRF7MA');
});

test('prime titles named by their long amzn1 ids are accepted', () => {
  const id = 'amzn1.dv.gti.8eb6c4a4-1c4c-4f8e-9c2b-3f1f2a7d9e01';
  expect(validateSelection(get('prime'), `https://www.primevideo.com/detail/${id}/ref=atv_hm_hom_c_9zZ8D2_1_1`, api)?.key).toBe(id);
  expect(validateSelection(get('prime'), `https://www.primevideo.com/dp/${id}?autoplay=0&ref_=atv_cf_strg_wb`, api)?.key).toBe(id);
  expect(validateSelection(get('prime'), `https://www.primevideo.com/region/eu/detail/${id}`, api)?.key).toBe(id);
  expect(validateSelection(get('prime'), 'https://www.primevideo.com/detail/amzn1.evil/', api)).toBeNull();
});

test('http and foreign hosts rejected', () => {
  const youtube = get('youtube');
  for (const url of [
    'http://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://www.youtube.com.evil.example/watch?v=dQw4w9WgXcQ',
    'https://evilyoutube.com/watch?v=dQw4w9WgXcQ',
    'https://user:pass@www.youtube.com/watch?v=dQw4w9WgXcQ',
    'javascript:alert(1)',
    'not a url',
    `https://www.youtube.com/watch?v=dQw4w9WgXcQ&pad=${'x'.repeat(2_100)}`,
  ]) {
    expect(validateSelection(youtube, url, api)).toBeNull();
  }
});

test('sample path only on api origin', () => {
  expect(validateSelection(get('sample'), `${api}/sample/watch/sync-test`, api)?.key).toBe('sync-test');
  expect(validateSelection(get('sample'), 'https://other.example.com/sample/watch/sync-test', api)).toBeNull();
  expect(validateSelection(get('sample'), 'http://localhost:8787/sample/watch/sync-test', 'http://localhost:8787')?.key).toBe('sync-test');
});

test('sample is only enabled with test media', () => {
  expect(enabledProviders({}).map(({ id }) => id)).toEqual(['netflix', 'youtube', 'crunchyroll', 'prime']);
  expect(enabledProviders({ APP_ENV: 'local' }).some(({ id }) => id === 'sample')).toBe(true);
});
