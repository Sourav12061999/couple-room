import { displayName, parseRoomEvent, playerDescription } from '../../src/core/protocol.ts';

test('playerDescription matches Mac copy', () => {
  const online = (status: string, reason?: string) =>
    playerDescription({ online: true, status, reason } as Parameters<typeof playerDescription>[0]);
  expect(playerDescription({ online: false, status: 'ready' })).toBe('Offline');
  expect(online('ready')).toBe('Ready');
  expect(online('loading')).toBe('Loading video');
  expect(online('buffering')).toBe('Buffering');
  expect(online('blocked', 'region')).toBe('Unavailable in this region');
  expect(online('blocked', 'subscription')).toBe('Subscription required');
  expect(online('blocked', 'edition')).toBe('Different version');
  expect(online('blocked', 'playback')).toBe('Unable to play');
  expect(online('blocked', 'signin')).toBe('Needs to sign in');
  expect(online('buffering', 'ad')).toBe('Watching an ad');
  expect(online('ended')).toBe('Finished');
  expect(online('idle')).toBe('Here');
  expect(playerDescription(undefined)).toBe('Connecting');
});

test('displayName turns the email local part into a name', () => {
  expect(displayName({ id: 'a', email: 'sam.lee@example.com' })).toBe('Sam Lee');
  expect(displayName({ id: 'a', email: 'sourav12061999+films@example.com' })).toBe('Sourav');
  expect(displayName({ id: 'a', email: '1999@example.com' })).toBe('1999');
  expect(displayName({ id: 'a', email: '@example.com' })).toBe('Partner');
});

test('parseRoomEvent rejects non-objects and unknown types', () => {
  expect(parseRoomEvent('not json')).toBeNull();
  expect(parseRoomEvent('[1,2]')).toBeNull();
  expect(parseRoomEvent('null')).toBeNull();
  expect(parseRoomEvent('{"type":"mystery"}')).toBeNull();
  expect(parseRoomEvent('{"type":"state","serverTime":5}')).toBeNull();
  expect(parseRoomEvent('{"type":"pong","at":1,"serverTime":2}')).toEqual({ type: 'pong', at: 1, serverTime: 2 });
  expect(parseRoomEvent('{"type":"error","error":"Nope"}')).toEqual({ type: 'error', error: 'Nope' });
  const signal = parseRoomEvent('{"type":"signal","mediaGeneration":3,"signal":{"kind":"offer","sdp":"v=0"}}');
  expect(signal).toEqual({ type: 'signal', mediaGeneration: 3, signal: { kind: 'offer', sdp: 'v=0' } });
});
