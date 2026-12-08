import list from '../providers/providers.json';

// The streaming services a couple can choose from. providers/providers.json is
// the one list both apps bundle; the room checks every choice against it.
export interface Provider {
  id: string;
  name: string;
  accent: string;
  home: string;
  hosts: string[];
  watch: RegExp[];
  selectOnPlay: boolean;
  platforms: string[];
  sample: boolean;
}

const all: Provider[] = list.providers.map((entry) => ({
  id: entry.id,
  name: entry.name,
  accent: entry.accent,
  home: entry.home,
  hosts: entry.hosts,
  watch: entry.watch.map((pattern) => new RegExp(pattern)),
  selectOnPlay: 'selectOnPlay' in entry && entry.selectOnPlay === true,
  platforms: entry.platforms,
  sample: 'sample' in entry && entry.sample === true,
}));

export function testMediaEnabled(env: { APP_ENV?: string; TEST_MEDIA_ENABLED?: string }): boolean {
  return env.APP_ENV === 'local' || env.TEST_MEDIA_ENABLED === 'true';
}

// The sample service only exists where the server hosts the sample film.
export function enabledProviders(env: { APP_ENV?: string; TEST_MEDIA_ENABLED?: string }): Provider[] {
  const sample = testMediaEnabled(env);
  return all.filter((provider) => !provider.sample || sample);
}

function onHost(hostname: string, hosts: readonly string[]): boolean {
  return hosts.some((host) => hostname === host || hostname.endsWith(`.${host}`));
}

// A chosen page counts only if it is a title on the service itself: a watch
// page on one of its own hosts, over https. The sample lives on this server.
export function validateSelection(provider: Provider, rawUrl: string, apiOrigin: string): { url: string; key: string } | null {
  if (rawUrl.length > 2_000) return null;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  if (provider.sample) {
    if (url.origin !== apiOrigin) return null;
  } else if (url.protocol !== 'https:' || url.port || !onHost(url.hostname, provider.hosts)) {
    return null;
  }
  url.hash = '';
  url.pathname = url.pathname.split('/').filter((segment) => !segment.startsWith('ref=')).join('/') || '/';
  const path = url.pathname + url.search;
  for (const pattern of provider.watch) {
    const key = pattern.exec(path)?.[1];
    if (key) return { url: url.toString(), key };
  }
  return null;
}
