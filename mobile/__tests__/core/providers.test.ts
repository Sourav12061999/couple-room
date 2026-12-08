import { availability, homeUrl, lobbyServices, matchWatch, providerById, servicesFor, watchKey } from '../../src/core/providers.ts';
import type { RoomSnapshot } from '../../src/core/protocol.ts';

const youtube = providerById('youtube')!;
const netflix = providerById('netflix')!;
const sample = providerById('sample')!;
const me = { id: 'a', email: 'alex@example.com' };
const partner = { id: 'b', email: 'blake@example.com' };

function room(partnerOnline: boolean, partnerDevice?: RoomSnapshot['devices'][string]): RoomSnapshot {
  return {
    revision: 1, generation: 1, mediaGeneration: 1, members: [me, partner], leaderId: me.id, phase: 'lobby', provider: null,
    share: { id: 0, status: 'off', acknowledged: [], hidden: false }, item: null, messages: [],
    timeline: { positionMs: 0, anchorMs: 0, playing: false, intent: false },
    players: { a: { online: true, status: 'idle' }, b: { online: partnerOnline, status: 'idle' } },
    devices: partnerDevice ? { b: partnerDevice } : {},
  };
}

test('matchWatch accepts titles on the service’s own hosts', () => {
  expect(matchWatch(youtube, 'https://m.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(true);
  expect(matchWatch(youtube, 'https://www.youtube.com/')).toBe(false);
  expect(matchWatch(youtube, 'https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ')).toBe(false);
  expect(matchWatch(sample, 'http://localhost:8787/sample/watch/sync-test')).toBe(true);
  expect(watchKey(netflix, 'https://www.netflix.com/watch/80100172?trackId=1#x')).toBe('80100172');
  expect(watchKey(netflix, 'not a url')).toBeNull();
});

test('servicesFor leaves Netflix out on Android', () => {
  expect(servicesFor('android').map(({ id }) => id)).toEqual(['youtube', 'crunchyroll', 'prime', 'sample']);
  expect(servicesFor('mac').map(({ id }) => id)).toEqual(['netflix', 'youtube', 'crunchyroll', 'prime', 'sample']);
});

test('lobby shows the services the server offers, Netflix included', () => {
  expect(lobbyServices(null).map(({ id }) => id)).toEqual(['netflix', 'youtube', 'crunchyroll', 'prime']);
  expect(lobbyServices(['youtube', 'sample', 'netflix']).map(({ id }) => id)).toEqual(['netflix', 'youtube', 'sample']);
});

test('homeUrl uses the phone site where one exists and the server for the sample', () => {
  expect(homeUrl(youtube, 'https://rooms.example', 'android')).toBe('https://m.youtube.com/');
  expect(homeUrl(youtube, 'https://rooms.example', 'mac')).toBe('https://www.youtube.com/');
  expect(homeUrl(sample, 'https://rooms.example', 'android')).toBe('https://rooms.example/sample/');
});

test('availability explains device limits on either side', () => {
  expect(availability(room(true), me, netflix, 'android')).toEqual({ ok: false, reason: 'On Mac for now' });
  expect(availability(room(true), me, youtube, 'android')).toEqual({ ok: true });
  const onPhone = { platform: 'android' as const, providers: ['youtube', 'crunchyroll', 'prime', 'sample'] };
  expect(availability(room(true, onPhone), me, netflix, 'mac')).toEqual({ ok: false, reason: 'Not on Blake’s phone yet' });
  expect(availability(room(false, onPhone), me, netflix, 'mac')).toEqual({ ok: true });
  expect(availability(null, me, netflix, 'mac')).toEqual({ ok: true });
});
