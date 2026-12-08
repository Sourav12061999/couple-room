// Serves the bridge test pages on two origins, so one page can embed a
// cross-origin frame the way some streaming players do.
import { createReadStream, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';

const fixtures = new URL('./fixtures/', import.meta.url).pathname;

const routes = [
  [/^\/(browse|watch\/[a-z0-9]+)$/, 'watch.html'],
  [/^\/netflix\/(browse|watch\/\d+)$/, 'netflix.html'],
  [/^\/yt\/watch$/, 'youtube.html'],
  [/^\/frame\/watch\/\d+$/, 'frame.html'],
  [/^\/inner$/, 'inner.html'],
  [/^\/login$/, 'signin.html'],
  [/^\/ap\/mfa$/, 'code.html'],
  [/^\/player\/(browse|watch\/\d+)$/, 'player.html'],
  [/^\/framed\/watch\/\d+$/, 'framed.html'],
  [/^\/player-frame$/, 'player-frame.html'],
  [/^\/ad-frame$/, 'ad-frame.html'],
  [/^\/short\/watch\/\d+$/, 'short.html'],
  [/^\/late\/watch\/\d+$/, 'late.html'],
  [/^\/drawer\/watch\/\d+$/, 'drawer.html'],
  [/^\/gate\/watch\/\d+$/, 'gate.html'],
  [/^\/strict\/watch\/\d+$/, 'strict.html', { 'Content-Security-Policy': "style-src 'self' 'nonce-fixture'" }],
];

function serveClip(request, response) {
  const file = join(fixtures, 'clip.webm');
  const size = statSync(file).size;
  const range = /bytes=(\d*)-(\d*)/.exec(request.headers.range ?? '');
  if (!range) {
    response.writeHead(200, { 'Content-Type': 'video/webm', 'Content-Length': size, 'Accept-Ranges': 'bytes' });
    createReadStream(file).pipe(response);
    return;
  }
  const start = range[1] ? Number(range[1]) : 0;
  const end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  response.writeHead(206, {
    'Content-Type': 'video/webm', 'Content-Length': end - start + 1,
    'Content-Range': `bytes ${start}-${end}/${size}`, 'Accept-Ranges': 'bytes',
  });
  createReadStream(file, { start, end }).pipe(response);
}

function listen(other) {
  const server = createServer((request, response) => {
    const path = new URL(request.url, 'http://local').pathname;
    if (path === '/clip.webm') return serveClip(request, response);
    const match = routes.find(([pattern]) => pattern.test(path));
    if (!match) {
      response.writeHead(404).end('Not found');
      return;
    }
    const html = readFileSync(join(fixtures, match[1]), 'utf8').replaceAll('{{OTHER}}', other());
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...match[2] }).end(html);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

export async function startServers() {
  let second;
  const first = await listen(() => `http://localhost:${second.address().port}`);
  second = await listen(() => `http://127.0.0.1:${first.address().port}`);
  return {
    origin: `http://127.0.0.1:${first.address().port}`,
    close: () => Promise.all([first, second].map((server) => new Promise((resolve) => server.close(resolve)))),
  };
}
