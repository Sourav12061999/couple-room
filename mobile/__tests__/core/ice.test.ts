import { iceConfiguration } from '../../src/core/ice.ts';

test('relay when any TURN credential is present', () => {
  const config = iceConfiguration([
    { urls: ['stun:stun.cloudflare.com:3478', 'turn:turn.cloudflare.com:3478?transport=udp', 'turns:turn.cloudflare.com:5349?transport=tcp'], username: 'user', credential: 'secret' },
    { urls: ['turn:other.example:3478'] },
  ]);
  expect(config).toEqual({
    iceServers: [{ urls: ['turn:turn.cloudflare.com:3478?transport=udp', 'turns:turn.cloudflare.com:5349?transport=tcp'], username: 'user', credential: 'secret' }],
    iceTransportPolicy: 'relay',
    bundlePolicy: 'max-bundle',
  });
});

test('throws when relay was requested but none are usable', () => {
  expect(() => iceConfiguration([{ urls: ['turn:turn.example:3478'], username: '', credential: 'x' }]))
    .toThrow('The room could not get valid media relay credentials.');
});

test('STUN-only servers pass through with policy all', () => {
  expect(iceConfiguration([{ urls: ['stun:stun.cloudflare.com:3478'] }])).toEqual({
    iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }],
    iceTransportPolicy: 'all',
    bundlePolicy: 'max-bundle',
  });
});
