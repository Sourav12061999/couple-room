import type { OpenSocket, SocketLike } from '../core/room-session.ts';

// The room socket over React Native's WebSocket. The token travels in the
// upgrade's Authorization header, as WatchAPI.roomSocket does in Swift.
// Commands sent before the socket opens wait for it.

interface NativeWebSocket {
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: ((event?: { reason?: string }) => void) | null;
  send(text: string): void;
  close(): void;
}

// OkHttp reports a refused upgrade as "Expected HTTP 101 response but was
// '<code> <message>'". The room answers 409 when it's open on your other
// device, which is no reason to keep trying.
const refusedUpgrade = /but was '409\b/;

type WebSocketConstructor = new (url: string, protocols: null, options: { headers: Record<string, string> }) => NativeWebSocket;

export function nativeSocketOpener(Impl: WebSocketConstructor): OpenSocket {
  return (url, token) => {
    const ws = new Impl(url, null, { headers: { Authorization: `Bearer ${token}` } });
    const pending: string[] = [];
    let live = false;
    let closed = false;
    const socket: SocketLike = {
      onmessage: null,
      onclose: null,
      send(text) {
        if (closed) return;
        if (live) ws.send(text);
        else pending.push(text);
      },
      close() {
        if (closed) return;
        closed = true;
        pending.length = 0;
        ws.close();
      },
    };
    ws.onopen = () => {
      if (closed) return;
      live = true;
      for (const text of pending.splice(0)) ws.send(text);
    };
    ws.onmessage = (event) => { if (typeof event.data === 'string') socket.onmessage?.(event.data); };
    ws.onerror = () => undefined;
    ws.onclose = (event) => {
      live = false;
      socket.onclose?.({ refused: refusedUpgrade.test(event?.reason ?? '') });
    };
    return socket;
  };
}

export const openNativeSocket: OpenSocket = nativeSocketOpener(WebSocket as unknown as WebSocketConstructor);
