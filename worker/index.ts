import { accountRoute, getRoomAccess, getSession, type AccountEnv } from './accounts';
import { serveTestMedia } from './media';
import { enabledProviders, testMediaEnabled } from './providers';
import { sampleMediaPath, samplePage } from './sample';
import { titlesRoute, type TitlesEnv } from './titles';
export { WatchRoom } from './room';

interface Env extends AccountEnv, TitlesEnv {
  ROOMS: DurableObjectNamespace;
  ASSETS?: Fetcher;
  TEST_MEDIA_ENABLED?: string;
  TURN_KEY_ID?: string;
  TURN_API_TOKEN?: string;
}

function json(data: object, status = 200) {
  return Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
}

async function turnCredentials(env: Env) {
  if (!env.TURN_KEY_ID || !env.TURN_API_TOKEN) {
    if (env.APP_ENV === 'local') return json({ iceServers: [{ urls: ['stun:stun.cloudflare.com:3478'] }] });
    return json({ error: 'Screen sharing and voice need relay setup.' }, 503);
  }
  const response = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.TURN_KEY_ID)}/credentials/generate-ice-servers`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.TURN_API_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ttl: 6 * 60 * 60 }),
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) return json({ error: 'Could not connect the media relay. Try again.' }, 502);
  const result = await response.json<{ iceServers?: { urls: string[] | string; username?: string; credential?: string }[] }>();
  if (!Array.isArray(result.iceServers)) return json({ error: 'Media relay is unavailable.' }, 502);
  const iceServers = result.iceServers.map((entry) => ({ ...entry, urls: [entry.urls].flat().filter((url) => !/:53(?:\?|$)/.test(url)) }));
  return json({ iceServers });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/health' && request.method === 'GET') return json({ ok: true });
    const room = (id: string) => env.ROOMS.get(env.ROOMS.idFromName(id));
    try {
      if (url.pathname === sampleMediaPath && (request.method === 'GET' || request.method === 'HEAD')) {
        if (env.ASSETS && testMediaEnabled(env)) return await serveTestMedia(request, env.ASSETS);
        return json({ error: 'This route does not exist.' }, 404);
      }
      if (url.pathname.startsWith('/sample/')) {
        const sample = testMediaEnabled(env) ? samplePage(request) : null;
        return sample ?? json({ error: 'This route does not exist.' }, 404);
      }
      const accountResponse = await accountRoute(request, env, async (id, revoke) => {
        const result = await room(id).fetch('https://room.internal/revoke', { method: 'POST', body: JSON.stringify(revoke) });
        if (!result.ok) throw new Error('Room revocation failed');
      });
      if (accountResponse) return accountResponse;
      const isTitles = (url.pathname === '/v1/titles' || url.pathname.startsWith('/v1/titles/')) && request.method === 'GET';
      const isCatalog = url.pathname === '/v1/catalog' && request.method === 'GET';
      const isRoom = url.pathname === '/v1/room' && request.method === 'GET';
      const isRelay = url.pathname === '/v1/room/relay' && request.method === 'POST';
      if (!isCatalog && !isTitles && !isRoom && !isRelay) return json({ error: 'This route does not exist.' }, 404);
      const session = await getSession(request, env);
      if (!session) return json({ error: 'Sign in to continue.' }, 401);
      if (isTitles) return await titlesRoute(request, env);
      if (isCatalog) return json({ providers: enabledProviders(env).map(({ id, name }) => ({ id, name })) });
      const access = await getRoomAccess(env, session.id, session.sessionId);
      if (!access) return json({ error: 'Sign in to continue.' }, 401);
      const target = room(access.id);
      if (isRelay) {
        if (access.solo) return json({ error: 'Invite your partner to talk and share your screen.' }, 403);
        const granted = await target.fetch('https://room.internal/relay', {
          method: 'POST', body: JSON.stringify({ userId: session.id, sessionId: session.sessionId }),
        });
        if (!granted.ok) return granted;
        return await turnCredentials(env);
      }
      if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return json({ error: 'Room endpoint requires a WebSocket.' }, 426);
      const device = url.searchParams.get('deviceId') ?? '';
      const instance = url.searchParams.get('instanceId') ?? '';
      const identifier = /^[a-zA-Z0-9-]{8,80}$/;
      if (!identifier.test(device) || !identifier.test(instance)) return json({ error: 'Device and app instance IDs are required.' }, 400);
      const headers = new Headers({
        Upgrade: 'websocket', 'x-room-pair': access.id, 'x-room-user': session.id,
        'x-room-session': session.sessionId, 'x-room-expiry': String(session.expiresAt),
        'x-room-device': device, 'x-room-instance': instance, 'x-room-takeover': url.searchParams.get('takeover') === '1' ? '1' : '0',
        'x-room-members': JSON.stringify(access.members), 'x-room-origin': url.origin,
        'x-room-protocol': url.searchParams.get('v') ?? '',
      });
      return await target.fetch('https://room.internal/connect', { headers });
    } catch (error) {
      console.error('Request failed', { method: request.method, path: url.pathname, error: error instanceof Error ? error.name : 'Unknown' });
      return json({ error: 'The service is temporarily unavailable. Try again.' }, 503);
    }
  },
} satisfies ExportedHandler<Env>;
