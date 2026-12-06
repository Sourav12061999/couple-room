const macKey = 'macos/couple-room-mac-test.zip';

async function r2Archive(bucket, method) {
  const object = method === 'HEAD' ? await bucket.head(macKey) : await bucket.get(macKey);
  if (!object) return;
  return new Response(method === 'HEAD' ? null : object.body, {
    headers: { 'Content-Length': String(object.size), ETag: object.httpEtag },
  });
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith('/downloads/')) return env.ASSETS.fetch(request);
    if (pathname !== '/downloads/mac') return new Response('Download not found.', { status: 404 });
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    }

    const notarized = env.MAC_NOTARIZED === 'true';
    const assetPath = notarized ? '/downloads/couple-room-mac.zip' : '/downloads/couple-room-mac-test.zip';
    const archive = env.RELEASES
      ? await r2Archive(env.RELEASES, request.method)
      : await env.ASSETS.fetch(new Request(new URL(assetPath, request.url), { method: request.method }));
    if (!archive?.ok) return new Response('The Mac download is temporarily unavailable.', { status: 404 });

    const headers = new Headers(archive.headers);
    headers.set('Cache-Control', 'public, max-age=300');
    const filename = notarized ? 'Couple-Room-Mac.zip' : 'Couple-Room-Mac-test.zip';
    headers.set('Content-Disposition', `attachment; filename="${filename}"`);
    headers.set('Content-Type', 'application/zip');
    return new Response(archive.body, { headers });
  },
};
