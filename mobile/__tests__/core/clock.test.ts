import { RoomClock, timelinePosition } from '../../src/core/clock.ts';

test('clock seeds once then keeps the lowest-delay sample', () => {
  const clock = new RoomClock();
  clock.seed(1000, 400);
  expect(clock.serverTime(500)).toBe(1100);
  clock.seed(9000, 0);
  expect(clock.serverTime(500)).toBe(1100);

  clock.observe(5000, 100, 300);
  expect(clock.serverTime(0)).toBe(4800);
  clock.observe(5000, 100, 150);
  expect(clock.serverTime(0)).toBe(5000 - 125);
});

test('ignores outliers', () => {
  const clock = new RoomClock();
  clock.observe(5000, 100, 150);
  const before = clock.serverTime(0);
  clock.observe(NaN, 0, 10);
  clock.observe(1, 0, 7000);
  clock.observe(1, 10, 5);
  expect(clock.serverTime(0)).toBe(before);
});

test('clock keeps 8 samples', () => {
  const clock = new RoomClock();
  clock.observe(10_000, 0, 2);
  for (let i = 0; i < 8; i += 1) clock.observe(20_000, 0, 100);
  expect(clock.serverTime(0)).toBe(20_000 - 50);
});

test('timelinePosition caps at duration and holds while paused', () => {
  const playing = { positionMs: 1_000, anchorMs: 10_000, playing: true, intent: true };
  expect(timelinePosition(playing, 9_000, 90_000)).toBe(1_000);
  expect(timelinePosition(playing, 12_500, 90_000)).toBe(3_500);
  expect(timelinePosition(playing, 200_000, 90_000)).toBe(90_000);
  const paused = { ...playing, playing: false };
  expect(timelinePosition(paused, 50_000, 90_000)).toBe(1_000);
});
