import { nativeSocketOpener } from '../../src/native/socket.ts';

class FakeWebSocket {
  static made: FakeWebSocket[] = [];
  sent: string[] = [];
  closed = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  url: string;
  options: { headers: Record<string, string> };
  constructor(url: string, _protocols: null, options: { headers: Record<string, string> }) {
    this.url = url;
    this.options = options;
    FakeWebSocket.made.push(this);
  }
  send(text: string) { this.sent.push(text); }
  close() { this.closed += 1; }
}

beforeEach(() => { FakeWebSocket.made = []; });

test('native socket sends the bearer token and buffers until open', () => {
  const open = nativeSocketOpener(FakeWebSocket);
  const socket = open('wss://rooms.example/v1/room/socket', 'token-1');
  const ws = FakeWebSocket.made[0];
  expect(ws.url).toBe('wss://rooms.example/v1/room/socket');
  expect(ws.options.headers.Authorization).toBe('Bearer token-1');

  socket.send('{"type":"ping","at":1}');
  expect(ws.sent).toEqual([]);
  ws.onopen?.();
  expect(ws.sent).toEqual(['{"type":"ping","at":1}']);
  socket.send('{"type":"chat","text":"hi"}');
  expect(ws.sent).toHaveLength(2);
});

test('native socket forwards text messages and close', () => {
  const socket = nativeSocketOpener(FakeWebSocket)('wss://rooms.example/s', 'token-1');
  const ws = FakeWebSocket.made[0];
  const received: string[] = [];
  let closes = 0;
  socket.onmessage = (text) => received.push(text);
  socket.onclose = () => { closes += 1; };
  ws.onmessage?.({ data: '{"type":"pong"}' });
  ws.onmessage?.({ data: new ArrayBuffer(2) });
  ws.onerror?.();
  ws.onclose?.();
  expect(received).toEqual(['{"type":"pong"}']);
  expect(closes).toBe(1);
});

test('closing before open drops queued sends', () => {
  const socket = nativeSocketOpener(FakeWebSocket)('wss://rooms.example/s', 'token-1');
  const ws = FakeWebSocket.made[0];
  socket.send('queued');
  socket.close();
  socket.close();
  ws.onopen?.();
  expect(ws.sent).toEqual([]);
  expect(ws.closed).toBe(1);
});
