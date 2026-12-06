import assert from 'node:assert/strict';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestHarness } from 'wrangler';

test('Cloudflare serves the Astro page and streams the complete archive from R2', async () => {
  const runtime = createTestHarness({
    workers: [{ configPath: fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)) }],
  });
  try {
    await runtime.listen();
    const origin = 'http://localhost';
    const page = await runtime.fetch(origin);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Movie night,/);
    assert.match(html, /href="\/downloads\/mac"/);
    const href = html.match(/href="(\/[^"\s]+\.css)"/)?.[1];
    assert.ok(href);
    const css = await runtime.fetch(`${origin}${href}`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type') ?? '', /text\/css/);

    const path = `${origin}/downloads/mac`;
    const missing = await runtime.fetch(path);
    assert.equal(missing.status, 404);
    const archive = await readFile(new URL('../../artifacts/couple-room-mac-test.zip', import.meta.url)).catch((error) => {
      if (error.code === 'ENOENT') return Buffer.from('R2 archive test fixture');
      throw error;
    });
    const env = await runtime.getWorker('couple-room-downloads').getEnv();
    await env.RELEASES.put('macos/couple-room-mac-test.zip', archive);

    const download = await runtime.fetch(path);
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-type'), 'application/zip');
    assert.equal(download.headers.get('content-disposition'), 'attachment; filename="Couple-Room-Mac-test.zip"');
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), archive);
    const metadata = await runtime.fetch(path, { method: 'HEAD' });
    assert.equal(metadata.status, 200);
    assert.equal(metadata.headers.get('content-length'), String(archive.byteLength));
    assert.equal(await metadata.text(), '');
    const denied = await runtime.fetch(`${origin}/downloads/macos/couple-room-mac-test.zip`);
    assert.equal(denied.status, 404);
  } finally {
    await runtime.close();
  }
});

test('the static environment serves the staged archive at the same download URL', async () => {
  const directory = new URL('../dist/downloads/', import.meta.url);
  const stagedFile = new URL('couple-room-mac-test.zip', directory);
  const archive = Buffer.from('Static archive test fixture');
  await mkdir(directory, { recursive: true });
  await writeFile(stagedFile, archive, { flag: 'wx' });
  const runtime = createTestHarness({
    workers: [{ configPath: fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)), env: 'static-downloads' }],
  });
  try {
    await runtime.listen();
    const download = await runtime.fetch('http://localhost/downloads/mac');
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-disposition'), 'attachment; filename="Couple-Room-Mac-test.zip"');
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), archive);
    const metadata = await runtime.fetch('http://localhost/downloads/mac', { method: 'HEAD' });
    assert.equal(metadata.status, 200);
    assert.equal(metadata.headers.get('content-disposition'), download.headers.get('content-disposition'));
    assert.equal(await metadata.text(), '');
  } finally {
    await runtime.close();
    await unlink(stagedFile);
  }
});

test('the signed Mac beta uses its own archive and keeps the public download URL', async () => {
  const directory = new URL('../dist/downloads/', import.meta.url);
  const stagedFile = new URL('couple-room-mac.zip', directory);
  const archive = Buffer.from('Mac release archive test fixture');
  await mkdir(directory, { recursive: true });
  await writeFile(stagedFile, archive, { flag: 'wx' });
  const runtime = createTestHarness({
    workers: [{ configPath: fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)), env: 'mac-beta' }],
  });
  try {
    await runtime.listen();
    const download = await runtime.fetch('http://localhost/downloads/mac');
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-disposition'), 'attachment; filename="Couple-Room-Mac.zip"');
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), archive);
    const metadata = await runtime.fetch('http://localhost/downloads/mac', { method: 'HEAD' });
    assert.equal(metadata.status, 200);
    assert.equal(metadata.headers.get('content-disposition'), download.headers.get('content-disposition'));
    assert.equal(await metadata.text(), '');
  } finally {
    await runtime.close();
    await unlink(stagedFile);
  }
});
