import { AuthRequiredError, ServiceError, WatchApi, type HttpFetch } from '../../src/core/api.ts';

type Call = { url: string; init: Parameters<HttpFetch>[1] };

function fakeFetch(status: number, body: string) {
  const calls: Call[] = [];
  const fetchImpl: HttpFetch = async (url, init) => {
    calls.push({ url, init });
    return { status, text: async () => body };
  };
  return { calls, fetchImpl };
}

test('api sends bearer and JSON', async () => {
  const { calls, fetchImpl } = fakeFetch(200, '{"sent":true}');
  const api = new WatchApi('https://rooms.example/', fetchImpl);
  const reply = await api.request<{ sent: boolean }>('/v1/auth/code', { method: 'POST', token: 'tok', body: { email: 'a@b.c' } });
  expect(reply).toEqual({ sent: true });
  expect(calls[0].url).toBe('https://rooms.example/v1/auth/code');
  expect(calls[0].init.method).toBe('POST');
  expect(calls[0].init.headers.Authorization).toBe('Bearer tok');
  expect(calls[0].init.headers['Content-Type']).toBe('application/json');
  expect(calls[0].init.headers.Accept).toBe('application/json');
  expect(JSON.parse(calls[0].init.body!)).toEqual({ email: 'a@b.c' });
});

test('api returns an empty object for an empty success body', async () => {
  const { calls, fetchImpl } = fakeFetch(204, '');
  const api = new WatchApi('https://rooms.example', fetchImpl);
  expect(await api.request('v1/pair', { method: 'DELETE', token: 't' })).toEqual({});
  expect(calls[0].init.body).toBeUndefined();
  expect(calls[0].init.headers['Content-Type']).toBeUndefined();
});

test('api maps 401 to AuthRequiredError', async () => {
  const { fetchImpl } = fakeFetch(401, '{"error":"Sign in to continue."}');
  await expect(new WatchApi('https://rooms.example', fetchImpl).request('v1/account')).rejects.toBeInstanceOf(AuthRequiredError);
});

test('api surfaces the service error text', async () => {
  const known = fakeFetch(403, '{"error":"Add your partner before joining a room."}');
  await expect(new WatchApi('https://rooms.example', known.fetchImpl).request('v1/room/relay'))
    .rejects.toEqual(new ServiceError('Add your partner before joining a room.'));
  const unknown = fakeFetch(500, '<html>');
  await expect(new WatchApi('https://rooms.example', unknown.fetchImpl).request('v1/account'))
    .rejects.toEqual(new ServiceError('The service is unavailable. Try again.'));
});

test('roomSocketUrl names the room protocol, uses wss for https, ws for http, and adds takeover=1 only when asked', () => {
  expect(new WatchApi('https://rooms.example').roomSocketUrl('device-1234', 'instance-1234', false))
    .toBe('wss://rooms.example/v1/room?v=2&deviceId=device-1234&instanceId=instance-1234');
  expect(new WatchApi('http://localhost:8787').roomSocketUrl('device-1234', 'instance-1234', true))
    .toBe('ws://localhost:8787/v1/room?v=2&deviceId=device-1234&instanceId=instance-1234&takeover=1');
});
