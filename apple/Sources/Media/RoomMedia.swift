import AVFoundation
import Observation
@preconcurrency import LiveKitWebRTC

#if os(macOS)
import AppKit
#endif

@MainActor
@Observable
final class RoomMedia {
    @ObservationIgnored var onSignal: ((RoomMediaSignal) -> Void)?
    @ObservationIgnored var onConnected: (() -> Void)?
    @ObservationIgnored var onShareEnded: (() -> Void)?
    @ObservationIgnored var onError: ((String) -> Void)?
    @ObservationIgnored var onConnectionLost: (() -> Void)?

    private(set) var connected = false
    private(set) var screenShareActive = false
    private(set) var microphoneEnabled = false
    /// The shape of your partner's shared screen (their browsing area), once
    /// its first frame arrives.
    private(set) var remoteVideoSize: CGSize?

    @ObservationIgnored private var peer: RoomPeer?
    @ObservationIgnored private let screenShare = RoomScreenShare()
    @ObservationIgnored private var captureID: UUID?
    @ObservationIgnored private var interruptedCaptureID: UUID?
    @ObservationIgnored private var microphoneRequest: UUID?
    @ObservationIgnored private weak var renderer: RoomVideoSurface?
    @ObservationIgnored private var renderedTrack: LKRTCVideoTrack?
    @ObservationIgnored private var liveFrames: RoomVideoFrames?
    @ObservationIgnored private var shareHidden = false
    @ObservationIgnored private var captureRect: CGRect?

    #if os(macOS)
    @ObservationIgnored private weak var captureWindowAnchor: NSView?
    @ObservationIgnored private weak var liveCapture: RoomVisualCapture?
    #endif

    private static let initializedSSL = LKRTCInitializeSSL()

    @ObservationIgnored private lazy var factory = LKRTCPeerConnectionFactory(
        audioDeviceModuleType: .audioEngine, bypassVoiceProcessing: false,
        encoderFactory: LKRTCDefaultVideoEncoderFactory(), decoderFactory: LKRTCDefaultVideoDecoderFactory(),
        audioProcessingModule: nil
    )

    func connect(servers: [RoomIceServer], initiator: Bool) async throws {
        guard peer == nil else { return }
        if screenShare.hasCapture { try await stopScreenShare() }
        guard peer == nil else { return }
        guard Self.initializedSSL else { throw RoomMediaError.unavailable }
        try prepareAudio()
        let peer = try RoomPeer(factory: factory, servers: servers, initiator: initiator)
        self.peer = peer
        peer.onSignal = { [weak self, weak peer] signal in
            guard let self, let peer, self.peer === peer else { return }
            onSignal?(signal)
        }
        peer.onState = { [weak self, weak peer] state in
            guard let self, let peer, self.peer === peer else { return }
            connectionChanged(state)
        }

        do {
            try await peer.start()
        } catch {
            if self.peer === peer { closePeer() }
            throw error
        }
    }

    func receive(_ signal: RoomMediaSignal) async throws {
        guard let peer else { throw RoomMediaError.notConnected }
        try await peer.receive(signal)
        if self.peer === peer { refreshRenderer() }
    }

    func startScreenShare() async throws {
        guard connected, let sender = peer?.videoSender else { throw RoomMediaError.notConnected }
        guard !screenShare.hasCapture else { throw RoomScreenShare.ShareError.alreadyActive }
        let id = UUID()
        let source = factory.videoSource(forScreenCast: true)
        let track = factory.videoTrack(with: source, trackId: id.uuidString)
        let frames = RoomVideoFrames(source: source)
        frames.setHidden(shareHidden)
        let onEnded: (String?) -> Void = { [weak self] message in self?.captureWasInterrupted(id, message: message) }

        #if os(macOS)
        guard let window = captureWindowAnchor?.window, window.isVisible, window.windowNumber > 0 else {
            throw RoomMediaError.windowUnavailable
        }
        let capture = RoomVisualCapture(windowNumber: window.windowNumber, sourceRect: captureRect, frames: frames, onEnded: onEnded)
        liveCapture = capture
        #else
        let capture = RoomVisualCapture(frames: frames, onEnded: onEnded)
        #endif

        captureID = id
        liveFrames = frames
        interruptedCaptureID = nil
        do {
            try await screenShare.start(capture, publish: {
                guard connected else { throw RoomMediaError.notConnected }
                sender.track = track
                guard sender.track?.trackId == track.trackId else { throw RoomMediaError.negotiationFailed }
                frames.setForwarding(true)
                screenShareActive = true
            }, unpublish: {
                frames.setForwarding(false)
                sender.track = nil
            })
        } catch {
            if captureID == id, !screenShare.hasCapture { captureID = nil }
            throw error
        }
    }

    func stopScreenShare() async throws {
        let id = captureID
        try await screenShare.stop()
        if captureID == id {
            captureID = nil
            liveFrames = nil
            screenShareActive = false
        }
    }

    func unpublishScreenShare() {
        screenShare.unpublish()
    }

    /// Sends nothing while hidden (the chooser is signing in), without
    /// stopping the share. Sign-in pages never reach your partner.
    func setScreenShareHidden(_ hidden: Bool) {
        shareHidden = hidden
        liveFrames?.setHidden(hidden)
    }

    /// The browsing area in the window's points, measured from its top-left
    /// corner. The share shows only that part of the window; nil shows it all.
    func setCaptureRect(_ rect: CGRect?) {
        let rounded = rect.map { CGRect(x: $0.minX.rounded(), y: $0.minY.rounded(), width: $0.width.rounded(), height: $0.height.rounded()) }
        guard rounded != captureRect else { return }
        captureRect = rounded
        #if os(macOS)
        liveCapture?.setSourceRect(rounded)
        #endif
    }

    func setMicrophoneEnabled(_ enabled: Bool) async throws {
        guard enabled else {
            microphoneRequest = nil
            microphoneEnabled = false
            if let peer {
                peer.audioSender?.track = nil
                try setMicrophoneAvailability(false)
            }
            return
        }
        guard !microphoneEnabled else { return }
        guard connected, let peer, let sender = peer.audioSender else { throw RoomMediaError.notConnected }
        let request = UUID()
        microphoneRequest = request

        #if os(macOS)
        let granted = await AVCaptureDevice.requestAccess(for: .audio)
        #else
        let granted = await AVAudioApplication.requestRecordPermission()
        #endif

        guard microphoneRequest == request, self.peer === peer, connected else { throw CancellationError() }
        microphoneRequest = nil
        guard granted else { throw RoomMediaError.microphonePermission }
        try Task.checkCancellation()

        #if os(iOS)
        try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker])
        #endif

        let track = factory.audioTrack(withTrackId: request.uuidString)
        try setMicrophoneAvailability(true)
        sender.track = track
        guard sender.track?.trackId == track.trackId else {
            sender.track = nil
            try setMicrophoneAvailability(false)
            throw RoomMediaError.audioUnavailable
        }
        microphoneEnabled = true
    }

    func disconnect() async {
        closePeer()
        do {
            try await stopScreenShare()
        } catch {
            onError?(error.localizedDescription)
        }
    }

    func detachRemoteVideo() {
        if let renderer {
            renderedTrack?.remove(renderer)
            renderer.isHidden = true
            renderer.renderFrame(nil)
        }
        renderedTrack = nil
        renderer = nil
        remoteVideoSize = nil
    }

    func remoteVideoChanged(size: CGSize) {
        guard size.width > 0, size.height > 0, size != remoteVideoSize else { return }
        remoteVideoSize = size
    }

    func attachRemoteVideo(_ renderer: RoomVideoSurface) {
        detachRemoteVideo()
        self.renderer = renderer
        refreshRenderer()
    }

    func removeRemoteVideo(_ renderer: RoomVideoSurface) {
        if self.renderer === renderer { detachRemoteVideo() }
    }

    #if os(macOS)
    func registerDiscoveryWindow(_ anchor: NSView) {
        if let previous = captureWindowAnchor, previous.window !== anchor.window {
            discoveryDidDisappear()
        }
        captureWindowAnchor = anchor
    }

    func unregisterDiscoveryWindow(_ anchor: NSView) {
        guard captureWindowAnchor === anchor else { return }
        captureWindowAnchor = nil
        discoveryDidDisappear()
    }
    #endif

    func discoveryDidDisappear() {
        if let captureID { captureWasInterrupted(captureID, message: nil) }
    }

    private func refreshRenderer() {
        guard let renderer else { return }
        let track = peer?.remoteVideo
        if let track, renderedTrack?.isEqual(track) == true { return }
        renderedTrack?.remove(renderer)
        renderer.isHidden = track == nil
        track?.add(renderer)
        renderedTrack = track
    }

    private func captureWasInterrupted(_ id: UUID, message: String?) {
        guard captureID == id, interruptedCaptureID != id, !screenShare.stopInProgress else { return }
        interruptedCaptureID = id
        screenShare.unpublish()
        Task { [weak self] in
            guard let self, captureID == id else { return }
            do {
                try await stopScreenShare()
                onShareEnded?()
                if let message { onError?(message) }
            } catch {
                interruptedCaptureID = nil
                onError?(error.localizedDescription)
            }
        }
    }

    private func connectionChanged(_ state: LKRTCPeerConnectionState) {
        let wasConnected = connected
        connected = state == .connected
        switch state {
        case .connected:
            if !wasConnected { onConnected?() }
        case .disconnected, .failed, .closed:
            discoveryDidDisappear()
            microphoneRequest = nil
            peer?.audioSender?.track = nil
            microphoneEnabled = false
            try? setMicrophoneAvailability(false)
            if state == .failed {
                onError?("The room media connection was lost.")
                onConnectionLost?()
            }
        default:
            break
        }
    }

    private func closePeer() {
        screenShare.unpublish()
        connected = false
        microphoneRequest = nil
        microphoneEnabled = false
        detachRemoteVideo()
        guard let peer else { return }
        self.peer = nil
        peer.audioSender?.track = nil
        peer.close()
        try? setMicrophoneAvailability(false)
    }

    private func prepareAudio() throws {
        try setMicrophoneAvailability(false)
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
        try session.setActive(true)
        #endif
    }

    private func setMicrophoneAvailability(_ enabled: Bool) throws {
        let availability = LKRTCAudioEngineAvailability(isInputAvailable: ObjCBool(enabled), isOutputAvailable: true)
        guard factory.audioDeviceModule.setEngineAvailability(availability) == 0 else {
            throw RoomMediaError.audioUnavailable
        }
    }
}
