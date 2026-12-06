export async function serveTestMedia(request: Request, assets: Fetcher): Promise<Response> {
  const assetHeaders = new Headers(request.headers);
  assetHeaders.delete('Range');
  assetHeaders.delete('If-Range');
  const asset = await assets.fetch(new Request(request, { headers: assetHeaders, method: 'GET' }));
  const headers = new Headers(asset.headers);
  if (asset.ok) {
    headers.set('Content-Type', 'video/mp4');
    headers.set('Accept-Ranges', 'bytes');
  }
  if (request.method === 'HEAD') {
    if (asset.ok) {
      const size = headers.get('Content-Length') ?? String((await asset.arrayBuffer()).byteLength);
      headers.set('Content-Length', size);
    }
    if (!asset.bodyUsed) await asset.body?.cancel();
    return new Response(null, { headers, status: asset.status });
  }
  if (!asset.ok) return asset;

  const range = /^bytes=(\d*)-(\d*)$/i.exec(request.headers.get('Range') ?? '');
  const ifRange = request.headers.get('If-Range');
  if (!range || (!range[1] && !range[2]) || (ifRange && ifRange !== headers.get('ETag'))) {
    return new Response(asset.body, { headers, status: asset.status });
  }

  // Only the bundled test fixture reaches this route. Its MP4 is under 1 MB.
  const fixture = await asset.arrayBuffer();
  const size = fixture.byteLength;
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (start > end) {
    return new Response(null, {
      status: 416,
      headers: { 'Accept-Ranges': 'bytes', 'Content-Range': `bytes */${size}` },
    });
  }

  headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  headers.set('Content-Length', String(end - start + 1));
  return new Response(fixture.slice(start, end + 1), { status: 206, headers });
}
