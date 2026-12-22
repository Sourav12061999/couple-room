import { PermissionsAndroid, Platform } from 'react-native';
import { MediaStream, mediaDevices, type MediaStreamTrack } from 'react-native-webrtc';
import { Observable } from '../core/observable.ts';
import type { IceServer, MediaSignal } from '../core/protocol.ts';
import type { MediaPort } from '../core/room-session.ts';
import { RoomPeer, mediaErrors } from './peer.ts';
import { systemPrompts } from './system-prompts.ts';

// Voice and browsing video for the room. Mirrors RoomMedia.swift and the
// start/stop ordering of RoomScreenShare.swift: a stop waits for a pending
// start, and an unpublished capture never reaches the partner.
//
// Streams are released, not only stopped: in react-native-webrtc, stop()
// pauses capture but only release() disposes the native track, which is what
// ends the screen-sharing foreground service and its notification.

export interface PeerLike {
  onSignal?: (signal: MediaSignal) => void;
  onState?: (state: string) => void;
  onRemoteTrack?: () => void;
  readonly videoSender: { replaceTrack(track: MediaStreamTrack | null): Promise<void> } | null;
  readonly audioSender: { replaceTrack(track: MediaStreamTrack | null): Promise<void> } | null;
  readonly remoteVideo: MediaStreamTrack | null;
  start(): Promise<void>;
  receive(signal: MediaSignal): Promise<void>;
  close(): void;
}

export type CreatePeer = (servers: IceServer[], initiator: boolean) => PeerLike;

export interface MicrophoneAccess {
  // Whether the app may record, without asking.
  allowed(): Promise<boolean>;
  // Asks (a system prompt on Android) and says whether it may now.
  request(): Promise<boolean>;
}

interface ShareSession {
  startup: Promise<void>;
  stream: MediaStream | null;
  track: MediaStreamTrack | null;
  stopRequested: boolean;
  // Whether the partner is being sent nothing (the chooser is signing in).
  hidden: boolean;
}

// Whole-screen consent only. Android 14+ otherwise offers "A single app",
// which would send the person to another app while the room shares it.
const displayCapture = { android: { createConfigForDefaultDisplay: true } };

function errorText(error: unknown, fallback: string): string {
  const name = (error as { name?: string; message?: string } | null)?.name;
  const text = (error as { message?: string } | null)?.message;
  if (name === 'NotAllowedError' || text === 'NotAllowedError') return mediaErrors.captureDenied;
  return error instanceof Error && Object.values(mediaErrors).includes(error.message) ? error.message : fallback;
}

const deviceMicrophone: MicrophoneAccess = {
  allowed: async () => Platform.OS !== 'android' || PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO),
  request: async () => {
    if (Platform.OS !== 'android') return true;
    const result = await systemPrompts.around(() => PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO));
    return result === PermissionsAndroid.RESULTS.GRANTED;
  },
};

function release(stream: MediaStream | null, track: MediaStreamTrack | null): void {
  track?.stop();
  stream?.release();
}

export class WebRtcMedia extends Observable implements MediaPort {
  connected = false;
  microphoneEnabled = false;
  screenShareActive = false;
  remoteStreamUrl: string | null = null;
  onSignal?: (signal: MediaSignal) => void;
  onConnected?: () => void;
  onShareEnded?: () => void;
  onError?: (message: string) => void;
  onConnectionLost?: () => void;

  private readonly createPeer: CreatePeer;
  private readonly microphone: MicrophoneAccess;
  private peer: PeerLike | null = null;
  // Android's voice channel opens the microphone once, when the call
  // connects: a call that started without permission never records, even
  // once it's given. So a call asks first, once per room.
  private askedForMicrophone = false;
  private peerCanRecord = true;
  private connectAttempt = 0;
  private share: ShareSession | null = null;
  private stopping: Promise<void> | null = null;
  private microphoneStream: MediaStream | null = null;
  private microphoneTrack: MediaStreamTrack | null = null;
  private microphoneRequest = 0;
  private remoteAttached = false;
  private remoteStream: MediaStream | null = null;
  // Kept across shares: one started while hidden starts hidden.
  private shareHidden = false;

  constructor(
    createPeer: CreatePeer = (servers, initiator) => new RoomPeer(servers, initiator),
    microphone: MicrophoneAccess = deviceMicrophone,
  ) {
    super();
    this.createPeer = createPeer;
    this.microphone = microphone;
  }

  async connect(servers: IceServer[], initiator: boolean): Promise<void> {
    if (this.peer) return;
    if (this.share) await this.stopScreenShare();
    if (this.peer) return;
    const attempt = ++this.connectAttempt;
    let canRecord = await this.microphone.allowed();
    if (!canRecord && !this.askedForMicrophone) {
      this.askedForMicrophone = true;
      canRecord = await this.microphone.request();
    }
    // The room went away, or another call started, while the prompt was open.
    if (attempt !== this.connectAttempt || this.peer) throw new Error(mediaErrors.notConnected);
    const peer = this.createPeer(servers, initiator);
    this.peer = peer;
    this.peerCanRecord = canRecord;
    peer.onSignal = (signal) => { if (this.peer === peer) this.onSignal?.(signal); };
    peer.onState = (state) => { if (this.peer === peer) this.connectionChanged(state); };
    peer.onRemoteTrack = () => { if (this.peer === peer) this.refreshRemote(); };
    try {
      await peer.start();
    } catch (error) {
      if (this.peer === peer) this.closePeer();
      throw new Error(errorText(error, mediaErrors.negotiationFailed));
    }
  }

  async receive(signal: MediaSignal): Promise<void> {
    const peer = this.peer;
    if (!peer) throw new Error(mediaErrors.notConnected);
    await peer.receive(signal);
    if (this.peer === peer) this.refreshRemote();
  }

  async startScreenShare(): Promise<void> {
    const sender = this.peer?.videoSender;
    if (!this.connected || !sender) throw new Error(mediaErrors.notConnected);
    if (this.share) throw new Error('Stop the current screen share before starting another.');
    const session: ShareSession = { startup: Promise.resolve(), stream: null, track: null, stopRequested: false, hidden: false };
    session.startup = (async () => {
      session.stream = await systemPrompts.around(() => mediaDevices.getDisplayMedia(displayCapture));
      session.track = session.stream.getVideoTracks()[0] ?? null;
      if (!session.track) throw new Error(mediaErrors.captureUnavailable);
    })();
    this.share = session;
    try {
      await session.startup;
      if (session.stopRequested) throw new Error(mediaErrors.captureUnavailable);
      if (!this.connected || this.peer?.videoSender !== sender) throw new Error(mediaErrors.notConnected);
      const track = session.track!;
      session.hidden = this.shareHidden;
      await sender.replaceTrack(session.hidden ? null : track);
      track.addEventListener('ended', () => this.captureInterrupted(session));
      this.screenShareActive = true;
      // Hidden or shown again while the track was being attached.
      this.applyHidden(session);
      this.changed();
    } catch (error) {
      if (!session.stopRequested) await this.stopScreenShare();
      throw new Error(errorText(error, mediaErrors.captureUnavailable));
    }
  }

  // While hidden the share keeps running, but the partner is sent no video.
  setScreenShareHidden(hidden: boolean): void {
    this.shareHidden = hidden;
    const session = this.share;
    if (session && this.screenShareActive) this.applyHidden(session);
  }

  unpublishScreenShare(): void {
    const session = this.share;
    if (!session || session.stopRequested) return;
    session.stopRequested = true;
    this.peer?.videoSender?.replaceTrack(null).catch(() => undefined);
    this.screenShareActive = false;
    this.changed();
  }

  async stopScreenShare(): Promise<void> {
    if (this.stopping) return this.stopping;
    const session = this.share;
    if (!session) return;
    this.unpublishScreenShare();
    this.stopping = (async () => {
      await session.startup.catch(() => undefined);
      release(session.stream, session.track);
      if (this.share === session) this.share = null;
      this.screenShareActive = false;
    })();
    try {
      await this.stopping;
    } finally {
      this.stopping = null;
      this.changed();
    }
  }

  async setMicrophoneEnabled(enabled: boolean): Promise<void> {
    if (!enabled) {
      this.microphoneRequest += 1;
      this.microphoneEnabled = false;
      await this.peer?.audioSender?.replaceTrack(null).catch(() => undefined);
      this.releaseMicrophone();
      this.changed();
      return;
    }
    if (this.microphoneEnabled) return;
    const peer = this.peer;
    const sender = peer?.audioSender;
    if (!this.connected || !peer || !sender) throw new Error(mediaErrors.notConnected);
    const request = ++this.microphoneRequest;
    const granted = await this.microphone.allowed() || await this.microphone.request();
    if (request !== this.microphoneRequest || this.peer !== peer || !this.connected) throw new Error(mediaErrors.notConnected);
    if (!granted) throw new Error(mediaErrors.microphonePermission);
    if (!this.peerCanRecord) {
      this.onConnectionLost?.();
      throw new Error(mediaErrors.microphoneNeedsReconnect);
    }
    const stream = await mediaDevices.getUserMedia({ audio: true, video: false });
    const track = stream.getAudioTracks()[0] ?? null;
    if (!track || request !== this.microphoneRequest || this.peer !== peer) {
      release(stream, track);
      throw new Error(mediaErrors.audioUnavailable);
    }
    try {
      await sender.replaceTrack(track);
    } catch (error) {
      release(stream, track);
      throw error;
    }
    this.microphoneStream = stream;
    this.microphoneTrack = track;
    this.microphoneEnabled = true;
    this.changed();
  }

  attachRemoteVideo(): void {
    this.remoteAttached = true;
    this.refreshRemote();
  }

  detachRemoteVideo(): void {
    this.remoteAttached = false;
    this.remoteStream?.release(false);
    this.remoteStream = null;
    if (this.remoteStreamUrl !== null) {
      this.remoteStreamUrl = null;
      this.changed();
    }
  }

  async disconnect(): Promise<void> {
    this.closePeer();
    try {
      await this.stopScreenShare();
    } catch (error) {
      this.onError?.(errorText(error, mediaErrors.captureUnavailable));
    }
  }

  private refreshRemote(): void {
    if (!this.remoteAttached) return;
    const track = this.peer?.remoteVideo;
    if (!track) return;
    if (this.remoteStream?.getVideoTracks()[0]?.id === track.id) return;
    // The remote track belongs to the peer connection: release only the wrapper.
    this.remoteStream?.release(false);
    this.remoteStream = new MediaStream([track]);
    this.remoteStreamUrl = this.remoteStream.toURL();
    this.changed();
  }

  private applyHidden(session: ShareSession): void {
    const sender = this.peer?.videoSender;
    if (!sender || !session.track || session.stopRequested || session.hidden === this.shareHidden) return;
    session.hidden = this.shareHidden;
    sender.replaceTrack(session.hidden ? null : session.track).catch(() => undefined);
  }

  private releaseMicrophone(): void {
    release(this.microphoneStream, this.microphoneTrack);
    this.microphoneStream = null;
    this.microphoneTrack = null;
  }

  private captureInterrupted(session: ShareSession): void {
    if (this.share !== session || session.stopRequested || this.stopping) return;
    this.unpublishScreenShare();
    this.stopScreenShare().then(() => this.onShareEnded?.(), (error) => this.onError?.(errorText(error, mediaErrors.captureUnavailable)));
  }

  private connectionChanged(state: string): void {
    const wasConnected = this.connected;
    this.connected = state === 'connected';
    if (this.connected && !wasConnected) this.onConnected?.();
    if (state === 'disconnected' || state === 'failed' || state === 'closed') {
      if (this.share) this.captureInterrupted(this.share);
      this.microphoneRequest += 1;
      this.peer?.audioSender?.replaceTrack(null).catch(() => undefined);
      this.releaseMicrophone();
      this.microphoneEnabled = false;
      if (state === 'failed') {
        this.onError?.(mediaErrors.connectionLost);
        this.onConnectionLost?.();
      }
    }
    this.changed();
  }

  private closePeer(): void {
    this.connectAttempt += 1;
    this.unpublishScreenShare();
    this.connected = false;
    this.microphoneRequest += 1;
    this.microphoneEnabled = false;
    this.detachRemoteVideo();
    const peer = this.peer;
    if (!peer) return;
    this.peer = null;
    this.releaseMicrophone();
    peer.close();
    this.changed();
  }
}
