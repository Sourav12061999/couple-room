#!/usr/bin/env bash
set -euo pipefail

: "${CLOUDFLARE_ACCOUNT_ID:?Set the Cloudflare account ID}"
: "${CLOUDFLARE_API_TOKEN:?Set the Cloudflare deployment token}"
: "${COUPLE_D1_DATABASE_ID:?Set the production D1 database ID}"
: "${COUPLE_API_URL:?Set the deployed Worker HTTPS URL}"
: "${EMAIL_FROM:?Set a verified Cloudflare Email Sending address}"
: "${OTP_SECRET:?Set the sign-in secret}"
: "${TURN_KEY_ID:?Set the Cloudflare TURN key ID}"
: "${TURN_API_TOKEN:?Set the Cloudflare TURN key secret}"
# Optional: the key for the title cards. Without it the room works and the
# cards say titles are unavailable.
STREAMING_API_KEY="${STREAMING_API_KEY:-}"
[[ -n $STREAMING_API_KEY ]] || echo "No STREAMING_API_KEY: deploying without title cards." >&2
export COUPLE_D1_DATABASE_ID COUPLE_API_URL
export EMAIL_FROM OTP_SECRET TURN_KEY_ID TURN_API_TOKEN STREAMING_API_KEY

umask 077
scratch=$(mktemp -d "${TMPDIR:-/tmp}/coupleroom-deploy.XXXXXX")
trap 'rm -rf "$scratch"' EXIT

node --input-type=module - "$scratch/secrets.json" <<'JS'
import { writeFileSync } from 'node:fs';

const url = new URL(process.env.COUPLE_API_URL);
if (url.protocol !== 'https:' || url.pathname !== '/' || url.username || url.password || url.search || url.hash) {
  throw new Error('COUPLE_API_URL must be a plain HTTPS origin.');
}
if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(process.env.COUPLE_D1_DATABASE_ID)) {
  throw new Error('COUPLE_D1_DATABASE_ID must be a database UUID.');
}
const { EMAIL_FROM, OTP_SECRET, TURN_KEY_ID, TURN_API_TOKEN, STREAMING_API_KEY } = process.env;
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(EMAIL_FROM) || OTP_SECRET.trim().length < 32) {
  throw new Error('Supply a verified sender address and a sign-in secret of at least 32 characters.');
}
writeFileSync(process.argv[2], JSON.stringify({ EMAIL_FROM, OTP_SECRET, TURN_KEY_ID, TURN_API_TOKEN, ...(STREAMING_API_KEY && { STREAMING_API_KEY }) }), { mode: 0o600 });
JS

./node_modules/.bin/cf d1 migrations apply "$COUPLE_D1_DATABASE_ID" --dir migrations
./node_modules/.bin/cf deploy --no-provision --secrets-file "$scratch/secrets.json"

node --input-type=module <<'JS'
import assert from 'node:assert/strict';

const base = new URL(process.env.COUPLE_API_URL);
const health = await fetch(new URL('/health', base), { signal: AbortSignal.timeout(15_000) });
assert.equal(health.status, 200);
assert.deepEqual(await health.json(), { ok: true });
const account = await fetch(new URL('/v1/account', base), { signal: AbortSignal.timeout(15_000) });
assert.equal(account.status, 401);
if (process.env.COUPLE_TEST_MEDIA_ENABLED === 'true') {
  const video = await fetch(new URL('/media/sync-test.mp4', base), {
    headers: { range: 'bytes=0-31' },
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(video.status, 206);
  assert.equal(video.headers.get('content-type'), 'video/mp4');
  assert.equal((await video.arrayBuffer()).byteLength, 32);
}
console.log('The deployed Worker passed its HTTPS checks.');
JS
