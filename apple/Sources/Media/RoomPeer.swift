import Foundation
@preconcurrency import LiveKitWebRTC

struct RoomIceServer: Codable, Sendable {
    let urls: [String]
    let username: String?
    let credential: String?

    init(urls: [String], username: String? = nil, credential: String? = nil) {
        self.urls = urls
        self.username = username
        self.credential = credential
    }
}

struct RoomMediaSignal: Codable, Sendable {
    let kind: String
    let sdp: String?
    let candidate: String?
    let sdpMid: String?
    let sdpMLineIndex: Int32?

    init(kind: String, sdp: String? = nil, candidate: String? = nil, sdpMid: String? = nil, sdpMLineIndex: Int32? = nil) {
        self.kind = kind
        self.sdp = sdp
        self.candidate = candidate
        self.sdpMid = sdpMid
        self.sdpMLineIndex = sdpMLineIndex
    }
}

enum RoomMediaError: LocalizedError {
    case unavailable
    case invalidTurnCredentials
    case invalidSignal
    case negotiationFailed
    case notConnected
    case microphonePermission
    case audioUnavailable
    case windowUnavailable
    case captureUnavailable

    var errorDescription: String? {
        switch self {
        case .unavailable: "The room media connection is unavailable."
        case .invalidTurnCredentials: "The room could not get valid media relay credentials."
        case .invalidSignal: "The room received an invalid media message."
        case .negotiationFailed: "The two devices could not negotiate voice and browsing video."
        case .notConnected: "Wait for your partner’s media connection."
        case .microphonePermission: "Allow microphone access to talk in the room."
        case .audioUnavailable: "The room could not change the microphone state."
        case .windowUnavailable: "Keep the room’s browsing window visible to share it."
        case .captureUnavailable: "Screen sharing is unavailable right now."
        }
    }
}

@MainActor
final class RoomPeer {
    var onSignal: ((RoomMediaSignal) -> Void)?
    var onState: ((LKRTCPeerConnectionState) -> Void)?

    private let connection: LKRTCPeerConnection
    private let events: RoomPeerEvents
    private let initiator: Bool
    private var remoteDescriptionSet = false
    private var applyingRemoteDescription = false
    private var sentDescription = false
    private var localCandidates: [RoomMediaSignal] = []
    private var remoteCandidates: [LKRTCIceCandidate] = []
    private var closed = false

    var videoSender: LKRTCRtpSender? { transceiver(.video)?.sender }
    var audioSender: LKRTCRtpSender? { transceiver(.audio)?.sender }
    var remoteVideo: LKRTCVideoTrack? { transceiver(.video)?.receiver.track as? LKRTCVideoTrack }

    init(factory: LKRTCPeerConnectionFactory, servers: [RoomIceServer], initiator: Bool) throws {
        let events = RoomPeerEvents()
        self.events = events
        self.initiator = initiator
        let configuration = try Self.configuration(servers)
        let constraints = LKRTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
        guard let connection = factory.peerConnection(with: configuration, constraints: constraints, delegate: events) else {
            throw RoomMediaError.unavailable
        }
        self.connection = connection
        events.owner = self
    }

    func start() async throws {
        guard initiator else { return }
        guard connection.addTransceiver(of: .audio) != nil,
              connection.addTransceiver(of: .video) != nil else {
            throw RoomMediaError.negotiationFailed
        }
        let constraints = LKRTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
        let offer = try await connection.offer(for: constraints)
        try await sendDescription(offer, kind: "offer")
    }

    func receive(_ signal: RoomMediaSignal) async throws {
        guard !closed else { return }
        switch signal.kind {
        case "ice":
            guard let sdp = signal.candidate, !sdp.isEmpty,
                  let index = signal.sdpMLineIndex, (0...1).contains(index) else {
                throw RoomMediaError.invalidSignal
            }
            let candidate = LKRTCIceCandidate(sdp: sdp, sdpMLineIndex: index, sdpMid: signal.sdpMid)
            if remoteDescriptionSet {
                try await connection.add(candidate)
            } else if remoteCandidates.count < 128 {
                remoteCandidates.append(candidate)
            }
        case "offer", "answer":
            let expectedKind = initiator ? "answer" : "offer"
            guard signal.kind == expectedKind, let sdp = signal.sdp, !sdp.isEmpty else {
                throw RoomMediaError.invalidSignal
            }
            guard !remoteDescriptionSet, !applyingRemoteDescription else { return }
            try await acceptDescription(sdp, type: initiator ? .answer : .offer)
        default:
            throw RoomMediaError.invalidSignal
        }
    }

    func close() {
        closed = true
        events.owner = nil
        connection.close()
        remoteCandidates.removeAll()
        localCandidates.removeAll()
    }

    fileprivate func emit(_ signal: RoomMediaSignal) {
        guard !closed else { return }
        if sentDescription {
            onSignal?(signal)
        } else {
            localCandidates.append(signal)
        }
    }

    private func transceiver(_ type: LKRTCRtpMediaType) -> LKRTCRtpTransceiver? {
        connection.transceivers.first { $0.mediaType == type }
    }

    private func acceptDescription(_ sdp: String, type: LKRTCSdpType) async throws {
        applyingRemoteDescription = true
        defer { applyingRemoteDescription = false }
        try await connection.setRemoteDescription(LKRTCSessionDescription(type: type, sdp: sdp))
        guard !closed else { return }
        remoteDescriptionSet = true
        let candidates = remoteCandidates
        remoteCandidates.removeAll()

        if type == .offer {
            guard let audio = transceiver(.audio), let video = transceiver(.video) else {
                throw RoomMediaError.negotiationFailed
            }
            // The offer creates recv-only transceivers on the answering peer.
            // Let either person attach a microphone or browsing track later.
            for transceiver in [audio, video] {
                var error: NSError?
                transceiver.setDirection(.sendRecv, error: &error)
                if let error { throw error }
            }
            let constraints = LKRTCMediaConstraints(mandatoryConstraints: nil, optionalConstraints: nil)
            let answer = try await connection.answer(for: constraints)
            try await sendDescription(answer, kind: "answer")
        }

        for candidate in candidates where !closed {
            try await connection.add(candidate)
        }
    }

    private func sendDescription(_ description: LKRTCSessionDescription, kind: String) async throws {
        guard !closed else { throw CancellationError() }
        try await connection.setLocalDescription(description)
        guard !closed else { throw CancellationError() }
        onSignal?(RoomMediaSignal(kind: kind, sdp: description.sdp))
        sentDescription = true
        for candidate in localCandidates { onSignal?(candidate) }
        localCandidates.removeAll()
    }

    private static func configuration(_ servers: [RoomIceServer]) throws -> LKRTCConfiguration {
        let configuration = LKRTCConfiguration()
        configuration.sdpSemantics = .unifiedPlan
        configuration.bundlePolicy = .maxBundle
        let relayRequested = servers.contains { server in
            server.username != nil || server.credential != nil || server.urls.contains(where: isTurnURL)
        }
        if relayRequested {
            configuration.iceTransportPolicy = .relay
            configuration.iceServers = servers.compactMap { server in
                let urls = server.urls.filter(isTurnURL)
                guard !urls.isEmpty, let username = server.username, !username.isEmpty,
                      let credential = server.credential, !credential.isEmpty else { return nil }
                return LKRTCIceServer(urlStrings: urls, username: username, credential: credential)
            }
            guard !configuration.iceServers.isEmpty else { throw RoomMediaError.invalidTurnCredentials }
        } else {
            configuration.iceServers = servers.map { LKRTCIceServer(urlStrings: $0.urls) }
        }
        return configuration
    }

    private nonisolated static func isTurnURL(_ url: String) -> Bool {
        let url = url.lowercased()
        return url.hasPrefix("turn:") || url.hasPrefix("turns:")
    }
}

@MainActor
private final class RoomPeerEvents: NSObject, LKRTCPeerConnectionDelegate {
    weak var owner: RoomPeer?

    nonisolated func peerConnection(_ peerConnection: LKRTCPeerConnection, didChange state: LKRTCPeerConnectionState) {
        Task { @MainActor [weak self] in self?.owner?.onState?(state) }
    }

    nonisolated func peerConnection(_ peerConnection: LKRTCPeerConnection, didGenerate candidate: LKRTCIceCandidate) {
        let signal = RoomMediaSignal(
            kind: "ice", candidate: candidate.sdp, sdpMid: candidate.sdpMid, sdpMLineIndex: candidate.sdpMLineIndex
        )
        Task { @MainActor [weak self] in self?.owner?.emit(signal) }
    }

    nonisolated func peerConnection(_ peerConnection: LKRTCPeerConnection, didChange state: LKRTCSignalingState) {}
    nonisolated func peerConnection(_ peerConnection: LKRTCPeerConnection, didChange state: LKRTCIceConnectionState) {}
    nonisolated func peerConnection(_ peerConnection: LKRTCPeerConnection, didChange state: LKRTCIceGatheringState) {}
    nonisolated func peerConnection(_ peerConnection: LKRTCPeerConnection, didAdd stream: LKRTCMediaStream) {}
    nonisolated func peerConnection(_ peerConnection: LKRTCPeerConnection, didRemove stream: LKRTCMediaStream) {}
    nonisolated func peerConnection(_ peerConnection: LKRTCPeerConnection, didRemove candidates: [LKRTCIceCandidate]) {}
    nonisolated func peerConnection(_ peerConnection: LKRTCPeerConnection, didOpen dataChannel: LKRTCDataChannel) {}
    nonisolated func peerConnectionShouldNegotiate(_ peerConnection: LKRTCPeerConnection) {}
}
