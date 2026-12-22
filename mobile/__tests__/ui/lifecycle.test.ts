import { SystemPrompts } from '../../src/native/system-prompts.ts';
import { RoomLifecycle } from '../../src/ui/lifecycle.ts';

class FakeRoom {
  calls: string[] = [];
  media = { screenShareActive: false };
  open() { this.calls.push('open'); }
  close() { this.calls.push('close'); }
  stopSharing() { this.calls.push('stopSharing'); }
  holdForPrompt(on: boolean) { this.calls.push(`hold:${on}`); }
}

const timers = {
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

function setup() {
  const room = new FakeRoom();
  const prompts = new SystemPrompts();
  let current: FakeRoom | null = room;
  const lifecycle = new RoomLifecycle(() => current, prompts, timers, 'active');
  return { room, prompts, lifecycle, leave: () => { current = null; } };
}

function pendingPrompt(prompts: SystemPrompts) {
  let finish!: () => void;
  const done = prompts.around(() => new Promise<void>((resolve) => { finish = resolve; }));
  return { done, finish: () => finish() };
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

test('backgrounding closes the room and returning reopens it', () => {
  const { room, lifecycle, leave } = setup();
  lifecycle.change('background');
  lifecycle.change('active');
  expect(room.calls).toEqual(['close', 'open']);
  leave();
  lifecycle.change('background');
  expect(room.calls).toEqual(['close', 'open']);
});

test('a system prompt over the app does not close the room', async () => {
  const { room, prompts, lifecycle } = setup();
  const consent = pendingPrompt(prompts);
  expect(prompts.open).toBe(true);
  lifecycle.change('background');
  expect(room.calls).toEqual(['hold:true']);
  consent.finish();
  await consent.done;
  lifecycle.change('active');
  jest.advanceTimersByTime(5_000);
  expect(room.calls).toEqual(['hold:true', 'hold:false', 'open']);
  expect(prompts.open).toBe(false);
});

test('a prompt that ends while the app stays in the background closes the room', async () => {
  const { room, prompts, lifecycle } = setup();
  const consent = pendingPrompt(prompts);
  lifecycle.change('background');
  consent.finish();
  await consent.done;
  expect(room.calls).toEqual(['hold:true', 'hold:false']);
  jest.advanceTimersByTime(1_499);
  expect(room.calls).toEqual(['hold:true', 'hold:false']);
  jest.advanceTimersByTime(1);
  expect(room.calls).toEqual(['hold:true', 'hold:false', 'close']);
});

test('backgrounding during a prompt stops a live share', () => {
  const { room, prompts, lifecycle } = setup();
  room.media.screenShareActive = true;
  pendingPrompt(prompts);
  lifecycle.change('background');
  expect(room.calls).toEqual(['hold:true', 'stopSharing']);
});

test('a refused prompt still clears the open flag', async () => {
  const prompts = new SystemPrompts();
  await expect(prompts.around(() => Promise.reject(new Error('NotAllowedError')))).rejects.toThrow('NotAllowedError');
  expect(prompts.open).toBe(false);
});

// Android stops the app's timers while a prompt covers it, so the room is
// told to keep its place (worker/lease.ts) until the prompt ends.
test('a system prompt holds the room’s place until it ends', async () => {
  const { room, prompts } = setup();
  const first = pendingPrompt(prompts);
  const second = pendingPrompt(prompts);
  expect(room.calls).toEqual(['hold:true']);
  first.finish();
  await first.done;
  expect(room.calls).toEqual(['hold:true']);
  second.finish();
  await second.done;
  expect(room.calls).toEqual(['hold:true', 'hold:false']);
});
