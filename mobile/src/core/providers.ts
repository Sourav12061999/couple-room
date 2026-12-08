import { providerConfig, type ProviderConfig } from '../providers/bundle.generated.ts';
import { displayName, type Platform, type RoomSnapshot, type RoomUser } from './protocol.ts';

// The streaming services, from providers/providers.json (bundled by
// tools/build-providers.mjs). Mirrors apple/Core/Providers.swift.

export type { ProviderConfig };

const all = providerConfig.providers;

export function providerById(id: string | null | undefined): ProviderConfig | null {
  return all.find((provider) => provider.id === id) ?? null;
}

const macOnly = (provider: ProviderConfig) => provider.platforms.length === 1 && provider.platforms[0] === 'mac';

function onHost(hostname: string, hosts: readonly string[]): boolean {
  return hosts.some((host) => hostname === host || hostname.endsWith(`.${host}`));
}

// The title's id on the service (the first capture of its watch pattern), or
// null when the address isn't a title. The sample lives on the room server,
// so only its path is checked.
export function watchKey(provider: ProviderConfig, url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (!provider.sample && (parsed.protocol !== 'https:' || !onHost(parsed.hostname, provider.hosts))) return null;
  const path = parsed.pathname.split('/').filter((segment) => !segment.startsWith('ref=')).join('/') + parsed.search;
  for (const pattern of provider.watch) {
    const key = new RegExp(pattern).exec(path)?.[1];
    if (key) return key;
  }
  return null;
}

export function matchWatch(provider: ProviderConfig, url: string): boolean {
  return watchKey(provider, url) !== null;
}

// The services this kind of device can play.
export function servicesFor(platform: Platform): ProviderConfig[] {
  return all.filter((provider) => (provider.platforms as string[]).includes(platform));
}

// The lobby's cards: every service the server offers, in the bundled order,
// including ones this device can't play (they explain why). Before the
// server answers, the real services show.
export function lobbyServices(enabled: readonly string[] | null): ProviderConfig[] {
  return all.filter((provider) => (enabled ? enabled.includes(provider.id) : !provider.sample));
}

export function homeUrl(provider: ProviderConfig, apiBase: string, platform: Platform): string {
  const home = platform === 'android' ? provider.android?.home ?? provider.home : provider.home;
  return home.startsWith('/') ? `${apiBase.replace(/\/+$/, '')}${home}` : home;
}

// Whether this service can be opened for both of you right now, and if not,
// the short reason its card shows.
export function availability(room: RoomSnapshot | null, me: RoomUser, provider: ProviderConfig, platform: Platform): { ok: true } | { ok: false; reason: string } {
  if (!(provider.platforms as string[]).includes(platform)) {
    return { ok: false, reason: macOnly(provider) ? 'On Mac for now' : 'Not on this device yet' };
  }
  const partner = room?.members.find((member) => member.id !== me.id);
  const device = partner ? room?.devices?.[partner.id] : undefined;
  if (!room || !partner || !device || !room.players[partner.id]?.online || device.providers.includes(provider.id)) return { ok: true };
  const name = displayName(partner).split(' ')[0];
  return { ok: false, reason: macOnly(provider) && device.platform !== 'mac' ? `Not on ${name}’s phone yet` : `${name} can’t play this yet` };
}
