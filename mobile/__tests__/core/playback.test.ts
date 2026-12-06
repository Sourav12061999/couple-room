import { PlaybackController, type VideoAdapter } from '../../src/core/playback.ts';
import type { CatalogItem, RoomCommand, RoomSnapshot, Timeline } from '../../src/core/protocol.ts';

const testItem: CatalogItem = { id: 'sync-test', provider: 'test', title: 'Sync test', durationMs: 90_000, mediaPath: '/media/sync-test.mp4' };

class FakeVideo implements VideoAdapter {
  loads: string[] = [];
  seeks: number[] = [];
  plays = 0;
  pauses = 0;
  rates: number[] = [];
  position = 0;
  playing = false;
  broken = false;
  private pending: ((ok: boolean) => void)[] = [];
  autoLoad = true;

  load(uri: string): Promise<boolean> {
    this.loads.push(uri);
    if (this.autoLoad) return Promise.resolve(true);
    return new Promise((resolve) => this.pending.push(resolve));
  }
  finishLoad(ok: boolean) { this.pending.shift()?.(ok); }
  unload() {}
  seek(ms: number) { this.seeks.push(ms); this.position = ms; return Promise.resolve(true); }
  play() { this.plays += 1; this.playing = true; }
  pause() { this.pauses += 1; this.playing = false; }
  setRate(rate: number) { this.rates.push(rate); }
  positionMs() { return this.position; }
  isPlaying() { return this.playing; }
  failed() { return this.broken; }
}

function room(overrides: { generation?: number; timeline?: Partial<Timeline>; item?: CatalogItem | null; phase?: RoomSnapshot['phase'] } = {}): RoomSnapshot {
  return {
    revision: 1, generation: overrides.generation ?? 1, mediaGeneration: 1,
    members: [{ id: 'a', email: 'a@x.y' }, { id: 'b', email: 'b@x.y' }], leaderId: 'a',
    phase: overrides.phase ?? 'playback', share: { id: 0, status: 'off', acknowledged: [] },
    item: overrides.item === undefined ? testItem : overrides.item,
    timeline: { positionMs: 0, anchorMs: 0, playing: false, intent: true, ...overrides.timeline },
    players: {}, messages: [],
  };
}

function setup() {
  const video = new FakeVideo();
  const reports: RoomCommand[] = [];
  const controller = new PlaybackController(video, (path) => `https://rooms.example${path}`);
  controller.onReport = (command) => reports.push(command);
  return { video, reports, controller };
}

const settle = () => jest.advanceTimersByTimeAsync(0);

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

test('reports ready after load and exact seek', async () => {
  const { video, reports, controller } = setup();
  controller.apply(room({ timeline: { positionMs: 4_000, anchorMs: 1_000 } }), 2_000);
  await settle();
  expect(video.loads).toEqual(['https://rooms.example/media/sync-test.mp4']);
  expect(video.seeks).toEqual([4_000]);
  expect(reports).toEqual([{ type: 'player', generation: 1, status: 'ready', positionMs: 4_000 }]);
});

test('blocks non-test providers', async () => {
  const { video, reports, controller } = setup();
  controller.apply(room({ item: { ...testItem, provider: 'netflix', mediaPath: 'https://netflix.example/title' } }), 0);
  await settle();
  expect(video.loads).toEqual([]);
  expect(reports).toEqual([{ type: 'player', generation: 1, status: 'blocked', reason: 'unavailable', positionMs: 0 }]);
});

test('reports blocked playback when load fails or times out', async () => {
  const failing = setup();
  failing.video.autoLoad = false;
  failing.controller.apply(room(), 0);
  failing.video.finishLoad(false);
  await settle();
  expect(failing.reports).toEqual([{ type: 'player', generation: 1, status: 'blocked', reason: 'playback', positionMs: 0 }]);

  const slow = setup();
  slow.video.autoLoad = false;
  slow.controller.apply(room(), 0);
  await jest.advanceTimersByTimeAsync(14_999);
  expect(slow.reports).toEqual([]);
  await jest.advanceTimersByTimeAsync(1);
  expect(slow.reports).toEqual([{ type: 'player', generation: 1, status: 'blocked', reason: 'playback', positionMs: 0 }]);
});

test('starts at the anchor', async () => {
  const { video, controller } = setup();
  controller.apply(room(), 10_000);
  await settle();
  controller.apply(room({ timeline: { playing: true, anchorMs: 10_900 } }), 10_000);
  await jest.advanceTimersByTimeAsync(899);
  expect(video.plays).toBe(0);
  await jest.advanceTimersByTimeAsync(1);
  expect(video.plays).toBe(1);
  await jest.advanceTimersByTimeAsync(5_000);
  expect(video.plays).toBe(1);
});

async function playingAt() {
  const context = setup();
  context.controller.apply(room(), 0);
  await settle();
  context.controller.apply(room({ timeline: { playing: true, anchorMs: 0 } }), 0);
  await settle();
  context.video.seeks = [];
  context.video.rates = [];
  context.video.playing = true;
  return context;
}

test('drift correction', async () => {
  const { video, controller } = await playingAt();
  video.position = 10_000 - 800;
  controller.sample(10_000, 50_000);
  expect(video.seeks).toEqual([10_000]);
  video.position = 10_500 - 800;
  controller.sample(10_500, 50_500);
  expect(video.seeks).toEqual([10_000]);
  expect(video.rates).toEqual([1.035]);
  video.position = 12_000 - 200;
  controller.sample(12_000, 52_000);
  expect(video.rates.at(-1)).toBe(1.035);
  video.position = 12_100 + 200;
  controller.sample(12_100, 52_100);
  expect(video.rates.at(-1)).toBe(0.965);
  video.position = 12_200 - 50;
  controller.sample(12_200, 52_200);
  expect(video.rates.at(-1)).toBe(1);
  const settled = video.rates.length;
  controller.sample(12_200, 52_300);
  expect(video.rates.length).toBe(settled);
});

test('buffering after 450 ms stalled', async () => {
  const { video, reports, controller } = await playingAt();
  reports.length = 0;
  video.playing = false;
  video.position = 5_000;
  controller.sample(5_000, 1_000);
  controller.sample(5_250, 1_449);
  expect(reports).toEqual([]);
  controller.sample(5_450, 1_450);
  expect(reports).toEqual([{ type: 'player', generation: 1, status: 'buffering', positionMs: 5_000 }]);
  controller.sample(5_700, 1_700);
  expect(reports).toHaveLength(1);
});

test('ended near the end', async () => {
  const { video, reports, controller } = await playingAt();
  reports.length = 0;
  video.position = 89_600;
  controller.sample(89_600, 1_000);
  expect(reports).toEqual([{ type: 'player', generation: 1, status: 'ended', positionMs: 89_600 }]);
});

test('no corrections before 450 ms after the anchor', async () => {
  const { video, controller } = await playingAt();
  video.position = 0;
  controller.sample(449, 1_000);
  expect(video.seeks).toEqual([]);
  expect(video.rates).toEqual([]);
});

test('a new generation reloads and ignores late results from the old one', async () => {
  const { video, reports, controller } = setup();
  video.autoLoad = false;
  controller.apply(room(), 0);
  controller.apply(room({ generation: 2, item: { ...testItem, id: 'other', mediaPath: '/media/other.mp4' }, timeline: { positionMs: 5_000 } }), 0);
  expect(video.loads).toEqual(['https://rooms.example/media/sync-test.mp4', 'https://rooms.example/media/other.mp4']);
  video.finishLoad(true);
  await settle();
  expect(video.seeks).toEqual([]);
  expect(reports).toEqual([]);
  video.finishLoad(true);
  await settle();
  expect(video.seeks).toEqual([5_000]);
  expect(reports).toEqual([{ type: 'player', generation: 2, status: 'ready', positionMs: 5_000 }]);
});

test('paused room seeks only when off by more than 80 ms', async () => {
  const { video, controller } = setup();
  controller.apply(room(), 0);
  await settle();
  video.seeks = [];
  video.position = 0;
  controller.apply(room({ timeline: { positionMs: 70, intent: false } }), 0);
  expect(video.seeks).toEqual([]);
  controller.apply(room({ timeline: { positionMs: 3_000, intent: false } }), 0);
  expect(video.seeks).toEqual([3_000]);
  expect(video.playing).toBe(false);
});

test('leaving playback resets the player', async () => {
  const { reports, controller } = setup();
  controller.apply(room({ timeline: { positionMs: 2_000 } }), 0);
  await settle();
  controller.apply(room({ phase: 'browsing', item: null }), 0);
  expect(controller.displayMs).toBe(0);
  controller.sample(10_000, 10_000);
  expect(controller.displayMs).toBe(0);
  expect(reports).toHaveLength(1);
});

test('a load that failed is retried on the next generation', async () => {
  const { video, reports, controller } = setup();
  video.autoLoad = false;
  controller.apply(room({ generation: 1 }), 0);
  video.finishLoad(false);
  await settle();
  expect(reports.at(-1)).toMatchObject({ type: 'player', generation: 1, status: 'blocked', reason: 'playback' });

  controller.apply(room({ generation: 2 }), 0);
  expect(video.loads).toHaveLength(2);
  video.finishLoad(true);
  await settle();
  expect(reports.at(-1)).toMatchObject({ type: 'player', generation: 2, status: 'ready' });
});
