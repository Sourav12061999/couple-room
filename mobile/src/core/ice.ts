import type { IceServer } from './protocol.ts';

// Peer connection ICE settings. Mirrors RoomPeer.configuration in
// apple/Sources/Media/RoomPeer.swift: when the Worker hands out TURN
// credentials, use only the relay so both partners' addresses stay private.

export interface IceConfiguration {
  iceServers: IceServer[];
  iceTransportPolicy: 'all' | 'relay';
  bundlePolicy: 'max-bundle';
}

const isTurn = (url: string) => /^turns?:/i.test(url);

export function iceConfiguration(servers: IceServer[]): IceConfiguration {
  const relayRequested = servers.some((server) => server.username !== undefined || server.credential !== undefined || server.urls.some(isTurn));
  if (!relayRequested) {
    return { iceServers: servers.map((server) => ({ urls: server.urls })), iceTransportPolicy: 'all', bundlePolicy: 'max-bundle' };
  }
  const iceServers = servers.flatMap((server) => {
    const urls = server.urls.filter(isTurn);
    if (urls.length === 0 || !server.username || !server.credential) return [];
    return [{ urls, username: server.username, credential: server.credential }];
  });
  if (iceServers.length === 0) throw new Error('The room could not get valid media relay credentials.');
  return { iceServers, iceTransportPolicy: 'relay', bundlePolicy: 'max-bundle' };
}
