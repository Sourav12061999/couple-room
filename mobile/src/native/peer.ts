import { RTCIceCandidate, RTCPeerConnection, RTCSessionDescription } from 'react-native-webrtc';
import { iceConfiguration } from '../core/ice.ts';
import type { IceServer, MediaSignal } from '../core/protocol.ts';

// One peer connection carrying voice and the browsing video. Mirrors
// apple/Sources/Media/RoomPeer.swift: the initiator offers audio and video
// transceivers, the answerer turns both to sendrecv, and candidates wait until
// the matching description is in place.

export const mediaErrors = {
  unavailable: 'The room media connection is unavailable.',
  invalidSignal: 'The room received an invalid media message.',
  negotiationFailed: 'The two devices could not negotiate voice and browsing video.',
  notConnected: 'Wait for your partner’s media connection.',
  microphonePermission: 'Allow microphone access to talk in the room.',
  microphoneNeedsReconnect: 'Your mic is allowed now. Tap Reconnect voice and screen to use it.',
  audioUnavailable: 'The room could not change the microphone state.',
  captureUnavailable: 'Screen sharing is unavailable right now.',
  captureDenied: 'Screen sharing wasn’t allowed. Tap Share screen to try again.',
  connectionLost: 'The room media connection was lost.',
};

type Transceiver = ReturnType<RTCPeerConnection['getTransceivers']>[number];

export class RoomPeer {
  onSignal?: (signal: MediaSignal) => void;
  onState?: (state: string) => void;
  onRemoteTrack?: () => void;

  private readonly connection: RTCPeerConnection;
  private readonly initiator: boolean;
  private remoteDescriptionSet = false;
  private applyingRemoteDescription = false;
  private sentDescription = false;
  private localCandidates: MediaSignal[] = [];
  private remoteCandidates: RTCIceCandidate[] = [];
  private closed = false;

  constructor(servers: IceServer[], initiator: boolean) {
    this.initiator = initiator;
    this.connection = new RTCPeerConnection(iceConfiguration(servers));
    this.connection.addEventListener('icecandidate', (event) => {
      const candidate = event.candidate;
      if (!candidate?.candidate) return;
      this.emit({ kind: 'ice', candidate: candidate.candidate, sdpMid: candidate.sdpMid ?? null, sdpMLineIndex: candidate.sdpMLineIndex ?? 0 });
    });
    this.connection.addEventListener('connectionstatechange', () => this.onState?.(this.connection.connectionState));
    this.connection.addEventListener('track', () => this.onRemoteTrack?.());
  }

  get videoSender() { return this.transceiver('video')?.sender ?? null; }
  get audioSender() { return this.transceiver('audio')?.sender ?? null; }
  get remoteVideo() { return this.transceiver('video')?.receiver.track ?? null; }

  async start(): Promise<void> {
    if (!this.initiator) return;
    this.connection.addTransceiver('audio', { direction: 'sendrecv' });
    this.connection.addTransceiver('video', { direction: 'sendrecv' });
    if (!this.transceiver('audio') || !this.transceiver('video')) throw new Error(mediaErrors.negotiationFailed);
    const offer = await this.connection.createOffer({});
    await this.sendDescription(offer, 'offer');
  }

  async receive(signal: MediaSignal): Promise<void> {
    if (this.closed) return;
    if (signal.kind === 'ice') {
      const index = signal.sdpMLineIndex;
      if (!signal.candidate || index === undefined || index < 0 || index > 1) throw new Error(mediaErrors.invalidSignal);
      const candidate = new RTCIceCandidate({ candidate: signal.candidate, sdpMid: signal.sdpMid ?? undefined, sdpMLineIndex: index });
      if (this.remoteDescriptionSet) await this.connection.addIceCandidate(candidate);
      else if (this.remoteCandidates.length < 128) this.remoteCandidates.push(candidate);
      return;
    }
    const expected = this.initiator ? 'answer' : 'offer';
    if (signal.kind !== expected || !signal.sdp) throw new Error(mediaErrors.invalidSignal);
    if (this.remoteDescriptionSet || this.applyingRemoteDescription) return;
    await this.acceptDescription(signal.sdp, expected);
  }

  close(): void {
    this.closed = true;
    this.onSignal = undefined;
    this.onState = undefined;
    this.onRemoteTrack = undefined;
    this.connection.close();
    this.remoteCandidates = [];
    this.localCandidates = [];
  }

  private emit(signal: MediaSignal): void {
    if (this.closed) return;
    if (this.sentDescription) this.onSignal?.(signal);
    else this.localCandidates.push(signal);
  }

  private transceiver(kind: 'audio' | 'video'): Transceiver | undefined {
    return this.connection.getTransceivers().find((entry) => entry.receiver.track?.kind === kind);
  }

  private async acceptDescription(sdp: string, type: 'offer' | 'answer'): Promise<void> {
    this.applyingRemoteDescription = true;
    try {
      await this.connection.setRemoteDescription(new RTCSessionDescription({ type, sdp }));
      if (this.closed) return;
      this.remoteDescriptionSet = true;
      const candidates = this.remoteCandidates.splice(0);
      if (type === 'offer') {
        const audio = this.transceiver('audio');
        const video = this.transceiver('video');
        if (!audio || !video) throw new Error(mediaErrors.negotiationFailed);
        // The offer creates receive-only transceivers here. Either partner may
        // attach a microphone or browsing track later.
        audio.direction = 'sendrecv';
        video.direction = 'sendrecv';
        const answer = await this.connection.createAnswer();
        await this.sendDescription(answer, 'answer');
      }
      for (const candidate of candidates) {
        if (this.closed) break;
        await this.connection.addIceCandidate(candidate);
      }
    } finally {
      this.applyingRemoteDescription = false;
    }
  }

  private async sendDescription(description: { sdp?: string; type?: string | null }, kind: 'offer' | 'answer'): Promise<void> {
    if (this.closed) throw new Error(mediaErrors.unavailable);
    await this.connection.setLocalDescription(description as RTCSessionDescription);
    if (this.closed || !description.sdp) throw new Error(mediaErrors.unavailable);
    this.onSignal?.({ kind, sdp: description.sdp });
    this.sentDescription = true;
    for (const candidate of this.localCandidates.splice(0)) this.onSignal?.(candidate);
  }
}
