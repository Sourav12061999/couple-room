// Serves the static site and the two direct downloads. The release workflow
// stages both files in dist/downloads before deploying; only these routes
// reach them, with download headers.
const builds = new Map([
  ['/downloads/mac', {
    asset: '/downloads/couple-room-mac.dmg',
    filename: 'Couple-Room.dmg',
    type: 'application/x-apple-diskimage',
    label: 'Mac',
  }],
  ['/downloads/android', {
    asset: '/downloads/couple-room-android.apk',
    filename: 'Couple-Room.apk',
    type: 'application/vnd.android.package-archive',
    label: 'Android',
  }],
]);

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (!pathname.startsWith('/downloads/')) return env.ASSETS.fetch(request);
    const build = builds.get(pathname);
    if (!build) return new Response('Download not found.', { status: 404 });
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
    }

    const file = await env.ASSETS.fetch(new Request(new URL(build.asset, request.url), { method: request.method }));
    if (!file.ok) return new Response(`The ${build.label} download is temporarily unavailable.`, { status: 404 });

    const headers = new Headers(file.headers);
    headers.set('Cache-Control', 'public, max-age=300');
    headers.set('Content-Disposition', `attachment; filename="${build.filename}"`);
    headers.set('Content-Type', build.type);
    return new Response(request.method === 'HEAD' ? null : file.body, { headers });
  },
};
