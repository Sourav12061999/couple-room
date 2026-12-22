import { MediaStream, mediaDevices } from 'react-native-webrtc';
import type { MediaSignal } from '../../src/core/protocol.ts';
import { mediaErrors } from '../../src/native/peer.ts';
import { WebRtcMedia, type MicrophoneAccess, type PeerLike } from '../../src/native/webrtc-media.ts';

class FakeTrack {
  stop = jest.fn();
  private listeners: Record<string, (() => void)[]> = {};
  id: string;
  constructor(id: string) { this.id = id; }
  addEventListener(type: string, listener: () => void) { (this.listeners[type] ??= []).push(listener); }
  emit(type: string) { for (const listener of this.listeners[type] ?? []) listener(); }
}

class FakeStream {
  release = jest.fn();
  tracks: FakeTrack[];
  constructor(tracks: FakeTrack[]) { this.tracks = tracks; }
  getVideoTracks() { return this.tracks; }
  getAudioTracks() { return this.tracks; }
  toURL() { return `stream:${this.tracks.map((track) => track.id).join(',')}`; }
}

class FakeSender {
  tracks: (FakeTrack | null)[] = [];
  async replaceTrack(track: FakeTrack | null) { this.tracks.push(track); }
}

class FakePeer {
  onSignal?: (signal: MediaSignal) => void;
  onState?: (state: string) => void;
  onRemoteTrack?: () => void;
  videoSender = new FakeSender();
  audioSender = new FakeSender();
  remoteVideo: FakeTrack | null = null;
  closed = false;
  async start() {}
  async receive() {}
  close() { this.closed = true; }
}

const displayMedia = mediaDevices.getDisplayMedia as unknown as jest.Mock;
const userMedia = mediaDevices.getUserMedia as unknown as jest.Mock;
const streamConstructor = MediaStream as unknown as jest.Mock;

async function connected() {
  const peers: FakePeer[] = [];
  const media = new WebRtcMedia(() => { const peer = new FakePeer(); peers.push(peer); return peer as unknown as PeerLike; });
  await media.connect([], true);
  peers[0].onState?.('connected');
  return { media, peer: peers[0] };
}

beforeEach(() => {
  displayMedia.mockReset();
  userMedia.mockReset();
  streamConstructor.mockReset();
  streamConstructor.mockImplementation((tracks: FakeTrack[]) => new FakeStream(tracks));
});

test('screen capture asks for the whole default display', async () => {
  const { media, peer } = await connected();
  const capture = new FakeStream([new FakeTrack('screen')]);
  displayMedia.mockResolvedValue(capture);
  await media.startScreenShare();
  expect(displayMedia).toHaveBeenCalledWith({ android: { createConfigForDefaultDisplay: true } });
  expect(peer.videoSender.tracks).toEqual([capture.tracks[0]]);
  expect(media.screenShareActive).toBe(true);
});

test('stopping a share releases the capture so its service ends', async () => {
  const { media, peer } = await connected();
  const capture = new FakeStream([new FakeTrack('screen')]);
  displayMedia.mockResolvedValue(capture);
  await media.startScreenShare();
  await media.stopScreenShare();
  expect(peer.videoSender.tracks.at(-1)).toBeNull();
  expect(capture.tracks[0].stop).toHaveBeenCalled();
  expect(capture.release).toHaveBeenCalledTimes(1);
  expect(media.screenShareActive).toBe(false);
});

test('a capture that ends by itself is released', async () => {
  const { media } = await connected();
  const capture = new FakeStream([new FakeTrack('screen')]);
  displayMedia.mockResolvedValue(capture);
  const ended = jest.fn();
  media.onShareEnded = ended;
  await media.startScreenShare();
  capture.tracks[0].emit('ended');
  await new Promise<void>((resolve) => { setImmediate(() => resolve()); });
  expect(capture.release).toHaveBeenCalledTimes(1);
  expect(ended).toHaveBeenCalled();
});

test('turning the microphone off releases its stream', async () => {
  const { media, peer } = await connected();
  const microphone = new FakeStream([new FakeTrack('mic')]);
  userMedia.mockResolvedValue(microphone);
  await media.setMicrophoneEnabled(true);
  expect(peer.audioSender.tracks).toEqual([microphone.tracks[0]]);
  await media.setMicrophoneEnabled(false);
  expect(microphone.tracks[0].stop).toHaveBeenCalled();
  expect(microphone.release).toHaveBeenCalledTimes(1);
  expect(media.microphoneEnabled).toBe(false);
});

test('disconnecting releases the microphone and a live capture', async () => {
  const { media, peer } = await connected();
  const microphone = new FakeStream([new FakeTrack('mic')]);
  const capture = new FakeStream([new FakeTrack('screen')]);
  userMedia.mockResolvedValue(microphone);
  displayMedia.mockResolvedValue(capture);
  await media.setMicrophoneEnabled(true);
  await media.startScreenShare();
  await media.disconnect();
  expect(peer.closed).toBe(true);
  expect(microphone.release).toHaveBeenCalledTimes(1);
  expect(capture.release).toHaveBeenCalledTimes(1);
});

test('the remote view stream is released on detach and when the track changes', async () => {
  const { media, peer } = await connected();
  peer.remoteVideo = new FakeTrack('remote-1');
  media.attachRemoteVideo();
  const first = streamConstructor.mock.results[0].value as FakeStream;
  expect(media.remoteStreamUrl).toBe('stream:remote-1');

  peer.remoteVideo = new FakeTrack('remote-2');
  peer.onRemoteTrack?.();
  expect(first.release).toHaveBeenCalledWith(false);
  const second = streamConstructor.mock.results[1].value as FakeStream;

  media.detachRemoteVideo();
  expect(second.release).toHaveBeenCalledWith(false);
  expect(media.remoteStreamUrl).toBeNull();
});

test('hiding the share sends no video until it is shown again, without stopping it', async () => {
  const { media, peer } = await connected();
  const capture = new FakeStream([new FakeTrack('screen')]);
  displayMedia.mockResolvedValue(capture);
  await media.startScreenShare();
  media.setScreenShareHidden(true);
  media.setScreenShareHidden(true);
  expect(peer.videoSender.tracks).toEqual([capture.tracks[0], null]);
  expect(media.screenShareActive).toBe(true);
  expect(capture.tracks[0].stop).not.toHaveBeenCalled();
  media.setScreenShareHidden(false);
  expect(peer.videoSender.tracks).toEqual([capture.tracks[0], null, capture.tracks[0]]);
});

test('a share started while hidden stays hidden until shown', async () => {
  const { media, peer } = await connected();
  const capture = new FakeStream([new FakeTrack('screen')]);
  displayMedia.mockResolvedValue(capture);
  media.setScreenShareHidden(true);
  await media.startScreenShare();
  expect(peer.videoSender.tracks).toEqual([null]);
  media.setScreenShareHidden(false);
  expect(peer.videoSender.tracks).toEqual([null, capture.tracks[0]]);
});

// Android's voice channel opens the microphone once, when the call connects.
// Without permission by then it never records, even after permission
// arrives, so the call asks first.
class FakeMicrophone implements MicrophoneAccess {
  granted = false;
  answer = true;
  requests = 0;
  log: string[];
  constructor(log: string[]) { this.log = log; }
  async allowed() { return this.granted; }
  async request() {
    this.requests += 1;
    this.log.push('ask');
    this.granted = this.answer;
    return this.granted;
  }
}

function withMicrophone() {
  const log: string[] = [];
  const microphone = new FakeMicrophone(log);
  const peers: FakePeer[] = [];
  const media = new WebRtcMedia(() => {
    log.push('peer');
    const peer = new FakePeer();
    peers.push(peer);
    return peer as unknown as PeerLike;
  }, microphone);
  return { media, microphone, peers, log };
}

test('a call asks for the microphone before it starts', async () => {
  const { media, log } = withMicrophone();
  await media.connect([], true);
  expect(log).toEqual(['ask', 'peer']);
});

test('a call does not ask when the microphone is already allowed', async () => {
  const { media, microphone, log } = withMicrophone();
  microphone.granted = true;
  await media.connect([], true);
  expect(log).toEqual(['peer']);
});

test('a refused microphone is asked for once: later calls start without asking', async () => {
  const { media, microphone, log } = withMicrophone();
  microphone.answer = false;
  await media.connect([], true);
  await media.disconnect();
  await media.connect([], true);
  expect(log).toEqual(['ask', 'peer', 'peer']);
  expect(microphone.requests).toBe(1);
});

test('a call that ends while the microphone prompt is open does not start', async () => {
  const log: string[] = [];
  let answer!: (granted: boolean) => void;
  const microphone: MicrophoneAccess = {
    allowed: async () => false,
    request: () => new Promise((resolve) => { answer = resolve; }),
  };
  const media = new WebRtcMedia(() => { log.push('peer'); return new FakePeer() as unknown as PeerLike; }, microphone);
  const connecting = media.connect([], true);
  await Promise.resolve();
  await media.disconnect();
  answer(true);
  await expect(connecting).rejects.toThrow(mediaErrors.notConnected);
  expect(log).toEqual([]);
});

test('a microphone allowed after the call started asks for the call to be rebuilt', async () => {
  const { media, microphone, peers } = withMicrophone();
  microphone.answer = false;
  await media.connect([], true);
  peers[0].onState?.('connected');
  const lost = jest.fn();
  media.onConnectionLost = lost;
  microphone.answer = true;
  await expect(media.setMicrophoneEnabled(true)).rejects.toThrow(mediaErrors.microphoneNeedsReconnect);
  expect(userMedia).not.toHaveBeenCalled();
  expect(lost).toHaveBeenCalledTimes(1);
  expect(media.microphoneEnabled).toBe(false);
});

test('turning the microphone on asks only when it is not allowed yet', async () => {
  const { media, microphone, peers } = withMicrophone();
  microphone.granted = true;
  await media.connect([], true);
  peers[0].onState?.('connected');
  userMedia.mockResolvedValue(new FakeStream([new FakeTrack('mic')]));
  await media.setMicrophoneEnabled(true);
  expect(microphone.requests).toBe(0);
  expect(media.microphoneEnabled).toBe(true);
});
