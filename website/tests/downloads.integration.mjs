import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createTestHarness } from 'wrangler';

const origin = 'http://localhost';
const directory = new URL('../dist/downloads/', import.meta.url);
const builds = [
  {
    route: '/downloads/mac',
    file: 'couple-room-mac.dmg',
    filename: 'Couple-Room.dmg',
    type: 'application/x-apple-diskimage',
    body: Buffer.from('Mac disk image test fixture'),
  },
  {
    route: '/downloads/android',
    file: 'couple-room-android.apk',
    filename: 'Couple-Room.apk',
    type: 'application/vnd.android.package-archive',
    body: Buffer.from('Android APK test fixture'),
  },
];

async function withSite(run) {
  const runtime = createTestHarness({
    workers: [{ configPath: fileURLToPath(new URL('../wrangler.jsonc', import.meta.url)) }],
  });
  try {
    await runtime.listen();
    await run(runtime);
  } finally {
    await runtime.close();
  }
}

async function stage() {
  await mkdir(directory, { recursive: true });
  for (const build of builds) await writeFile(new URL(build.file, directory), build.body);
}

async function unstage() {
  for (const build of builds) await rm(new URL(build.file, directory), { force: true });
}

test('Cloudflare serves the Astro page with Mac and Android downloads', async () => {
  await withSite(async (runtime) => {
    const page = await runtime.fetch(origin);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /Save me a seat\./);
    assert.match(html, /href="\/downloads\/mac"/);
    assert.match(html, /Download for Mac/);
    assert.match(html, /Open Anyway/);
    assert.match(html, /drag Couple Room to Applications/i);
    assert.doesNotMatch(html, /unzip|\.zip/i);
    assert.match(html, /href="\/downloads\/android"/);
    assert.match(html, /Download for Android/);
    assert.match(html, /Android 7 or later/);
    assert.doesNotMatch(html, /iPad|TestFlight/i);
    for (const service of ['Netflix', 'YouTube', 'Crunchyroll', 'Prime Video']) assert.match(html, new RegExp(service));
    assert.match(html, /presses play to choose/);
    assert.match(html, /each on your own account/);
    assert.match(html, /Netflix plays on Mac for now/);
    assert.doesNotMatch(html, /Disney|Hotstar/i);
    const href = html.match(/href="(\/[^"\s]+\.css)"/)?.[1];
    assert.ok(href);
    const css = await runtime.fetch(`${origin}${href}`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get('content-type') ?? '', /text\/css/);
  });
});

test('each download route serves its staged file as an attachment', async () => {
  await unstage();
  await stage();
  try {
    await withSite(async (runtime) => {
      for (const build of builds) {
        const download = await runtime.fetch(`${origin}${build.route}?release=test`);
        assert.equal(download.status, 200, build.route);
        assert.equal(download.headers.get('content-type'), build.type);
        assert.equal(download.headers.get('content-disposition'), `attachment; filename="${build.filename}"`);
        assert.equal(download.headers.get('cache-control'), 'public, max-age=300');
        assert.deepEqual(Buffer.from(await download.arrayBuffer()), build.body);

        const metadata = await runtime.fetch(`${origin}${build.route}`, { method: 'HEAD' });
        assert.equal(metadata.status, 200, `HEAD ${build.route}`);
        assert.equal(metadata.headers.get('content-type'), build.type);
        assert.equal(metadata.headers.get('content-disposition'), download.headers.get('content-disposition'));
        assert.equal(await metadata.text(), '');

        const direct = await runtime.fetch(`${origin}/downloads/${build.file}`);
        assert.equal(direct.status, 404, `direct ${build.file}`);
      }
    });
  } finally {
    await unstage();
  }
});

test('other download paths, missing files and other methods are refused', async () => {
  await unstage();
  await withSite(async (runtime) => {
    const missingMac = await runtime.fetch(`${origin}/downloads/mac`);
    assert.equal(missingMac.status, 404);
    assert.equal(await missingMac.text(), 'The Mac download is temporarily unavailable.');
    const missingAndroid = await runtime.fetch(`${origin}/downloads/android`);
    assert.equal(missingAndroid.status, 404);
    assert.equal(await missingAndroid.text(), 'The Android download is temporarily unavailable.');
    for (const path of ['/downloads/ipad', '/downloads/', '/downloads/mac/extra', '/downloads/constructor']) {
      const response = await runtime.fetch(`${origin}${path}`);
      assert.equal(response.status, 404, path);
      await response.arrayBuffer();
    }
    const post = await runtime.fetch(`${origin}/downloads/android`, { method: 'POST' });
    assert.equal(post.status, 405);
    assert.equal(post.headers.get('allow'), 'GET, HEAD');
  });
});
