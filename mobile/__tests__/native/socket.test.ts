import { nativeSocketOpener } from '../../src/native/socket.ts';

// React Native's WebSocket, as far as the opener uses it.
class FakeNativeSocket {
  static last: FakeNativeSocket;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event?: { message?: string }) => void) | null = null;
  onclose: ((event?: { code?: number; reason?: string }) => void) | null = null;
  constructor() { FakeNativeSocket.last = this; }
  send() {}
  close() {}
}

function opened() {
  const socket = nativeSocketOpener(FakeNativeSocket as never)('wss://rooms.example/v1/room', 'token-1');
  const closes: unknown[] = [];
  socket.onclose = (closed) => { closes.push(closed); };
  return { native: FakeNativeSocket.last, closes };
}

// OkHttp reports a refused upgrade as "Expected HTTP 101 response but was
// '<code> <message>'"; the room answers 409 when it's open on another device.
test.each([
  "Expected HTTP 101 response but was '409 '",
  "Expected HTTP 101 response but was '409 Conflict'",
])('a refused upgrade (%s) is reported as refused', (reason) => {
  const { native, closes } = opened();
  native.onerror?.({ message: reason });
  native.onclose?.({ code: 1006, reason });
  expect(closes).toEqual([{ refused: true }]);
});

test.each([
  'Software caused connection abort',
  'Unable to resolve host "rooms.example": No address associated with hostname',
  "Expected HTTP 101 response but was '503 Service Unavailable'",
  '',
])('a lost connection (%s) is not a refusal', (reason) => {
  const { native, closes } = opened();
  native.onclose?.({ code: 1006, reason });
  expect(closes).toEqual([{ refused: false }]);
});

test('a close with no details is not a refusal', () => {
  const { native, closes } = opened();
  native.onclose?.();
  expect(closes).toEqual([{ refused: false }]);
});
