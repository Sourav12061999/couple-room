import { expect, test } from 'bun:test';
import { leaseEnds, leaseMs, promptHoldMs, withHold } from '../worker/lease';

test('a connection stays in the room for 12 s after its last message', () => {
  expect(leaseMs).toBe(12_000);
  expect(leaseEnds({ seenAt: 1_000 })).toBe(13_000);
});

test('a hold for a system prompt keeps a quiet connection in the room for up to a minute', () => {
  expect(promptHoldMs).toBe(60_000);
  const held = withHold({ seenAt: 1_000 }, true, 2_000);
  expect(leaseEnds(held)).toBe(62_000);
  // Later messages renew the lease as usual, and the hold still stands.
  expect(leaseEnds({ ...held, seenAt: 3_000 })).toBe(62_000);
});

test('ending the hold goes back to the usual lease', () => {
  const held = withHold({ seenAt: 1_000 }, true, 1_000);
  const released = withHold({ ...held, seenAt: 20_000 }, false, 20_000);
  expect(leaseEnds(released)).toBe(32_000);
  expect('heldUntil' in released).toBe(false);
});

test('a hold never shortens the lease', () => {
  expect(leaseEnds(withHold({ seenAt: 100_000 }, true, 0))).toBe(112_000);
});
