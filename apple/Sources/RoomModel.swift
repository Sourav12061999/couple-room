import Foundation
import Observation

@MainActor @Observable
final class RoomModel {
    let me: RoomUser
    let partner: RoomUser
    let media = RoomMedia()
    let playback = RoomPlayback()
    private(set) var snapshot: RoomSnapshot?
    private(set) var catalog: Catalog?
    private(set) var connected = false
    private(set) var ownsShare = false
    private(set) var mediaNeedsReconnect = false
    var microphone: Bool { media.microphoneEnabled }
    var error: String?

    private let api: WatchAPI
    private let token: String
    private let pairId: String
    private let deviceId: String
    private let instanceId = UUID().uuidString
    private var clock = RoomClock()
    private var lastPong: Double = 0
    private var socket: URLSessionWebSocketTask?
    private var connection: Task<Void, Never>?
    private var monitor: Task<Void, Never>?
    private var mediaConnection: Task<Void, Never>?
    private var captureStart: Task<Void, Never>?
    private var captureStop: Task<Void, Never>?
    private var signals: [RoomMediaSignal] = []
    private var mediaPrepared = false
    private var mediaEpoch = 0
    private var signalGeneration: Int?
    private var active = false
    private var requestedShare = false
    private var waitingForShareReply = false
    private var requestedMicrophone = false
    private var startedShare: Int?
    private var stoppedShare: Int?
    private var unconfirmedShare: Int?
    private var leaving = false

    init(api: WatchAPI, token: String, pairId: String, me: RoomUser, partner: RoomUser, deviceId: String) {
        self.api = api
        self.token = token
        self.pairId = pairId
        self.me = me
        self.partner = partner
        self.deviceId = deviceId
        playback.onReport = { [weak self] in self?.send($0) }
        media.onSignal = { [weak self] signal in
            guard let self, let generation = signalGeneration, generation == snapshot?.mediaGeneration else { return }
            send(RoomCommand(type: "signal", signal: signal, mediaGeneration: generation))
        }
        media.onShareEnded = { [weak self] in self?.stopSharing() }
        media.onConnected = { [weak self] in self?.mediaBecameConnected() }
        media.onConnectionLost = { [weak self] in self?.mediaNeedsReconnect = true }
        media.onError = { [weak self] message in
            self?.error = message
            if self?.snapshot?.share.status == "starting" { self?.stopSharing() }
        }
    }

    var isLead: Bool { snapshot?.leaderId == me.id }
    var partnerOnline: Bool { snapshot?.players[partner.id]?.online == true }
    var status: String {
        if !connected { return "Connecting to your room" }
        guard let snapshot else { return "Waiting for your room" }
        if !partnerOnline { return "Waiting for \(partner.name)" }
        if snapshot.phase == "closingShare" { return "Stopping screen share" }
        if snapshot.phase == "browsing" { return isLead ? "You’re browsing" : "\(partner.name) is browsing" }
        if let blocked = snapshot.members.first(where: { snapshot.players[$0.id]?.status == "blocked" }),
           let state = snapshot.players[blocked.id] {
            return "\(blocked.id == me.id ? "You" : blocked.name) · \(state.description)"
        }
        if snapshot.timeline.playing && clock.serverTime(at: uptime) < snapshot.timeline.anchorMs { return "Starting together" }
        if snapshot.timeline.playing { return "Watching together" }
        if snapshot.timeline.intent { return "Waiting for both players" }
        return "Paused"
    }

    private var uptime: Double { ProcessInfo.processInfo.systemUptime * 1_000 }

    func open(takeover: Bool = false) {
        guard connection == nil else { return }
        active = true
        connection = Task { [weak self] in await self?.keepConnected(takeover: takeover) }
    }

    func close() {
        active = false
        media.unpublishScreenShare()
        connection?.cancel()
        connection = nil
        socket?.cancel(with: .goingAway, reason: nil)
        disconnectRoom()
    }

    func prepareToLeave() async -> Bool {
        guard !leaving else { return false }
        leaving = true
        defer { leaving = false }
        requestedShare = false
        media.unpublishScreenShare()
        if ownsShare { stopSharing() }
        do { try await media.stopScreenShare() }
        catch { self.error = error.localizedDescription; return false }
        for _ in 0..<45 {
            if unconfirmedShare == nil && !waitingForShareReply { return true }
            try? await Task.sleep(for: .milliseconds(100))
        }
        error = "Reconnect this device to confirm that screen sharing stopped."
        return false
    }

    private func keepConnected(takeover: Bool) async {
        var failures = 0
        var replaceDevice = takeover
        while !Task.isCancelled && active {
            let ws = api.roomSocket(token: token, device: deviceId, instance: instanceId, takeover: replaceDevice)
            replaceDevice = false
            socket = ws
            clock = RoomClock()
            lastPong = uptime
            ws.resume()
            monitor = Task { [weak self] in await self?.watchConnection(ws) }
            do {
                while !Task.isCancelled {
                    let message = try await ws.receive()
                    guard socket === ws, active else { return }
                    let data: Data
                    switch message {
                    case .string(let string): data = Data(string.utf8)
                    case .data(let bytes): data = bytes
                    @unknown default: continue
                    }
                    if let event = try? JSONDecoder().decode(RoomEvent.self, from: data) {
                        receive(event)
                        failures = 0
                    }
                }
            } catch {
                guard socket === ws, active, !Task.isCancelled else { return }
                let wasConnected = connected
                ws.cancel(with: .goingAway, reason: nil)
                disconnectRoom()
                if wasConnected { self.error = "Connection interrupted. Playback will wait for both of you." }
                if await refreshAccess() == false {
                    self.error = "Room access ended. Go back and check your partner connection."
                    connection = nil
                    return
                }
                failures += 1
                if failures >= 4 {
                    self.error = "Couldn’t reach the room. Retry here, or use this device if you’re connected elsewhere."
                    connection = nil
                    return
                }
                try? await Task.sleep(for: .milliseconds(500 * (1 << (failures - 1))))
            }
        }
    }

    private func refreshAccess() async -> Bool {
        do {
            let account: Account = try await api.request("v1/account", token: token)
            return account.pairId == pairId
        } catch let error as URLError {
            return error.code != .userAuthenticationRequired
        } catch {
            return true
        }
    }

    private func watchConnection(_ ws: URLSessionWebSocketTask) async {
        var nextPing = 0.0
        while !Task.isCancelled, socket === ws {
            let time = uptime
            if time - lastPong > 9_000 {
                ws.cancel(with: .goingAway, reason: nil)
                return
            }
            if time >= nextPing {
                send(RoomCommand(type: "ping", at: time))
                nextPing = time + 2_500
            }
            playback.sample(serverNow: clock.serverTime(at: time), uptime: time)
            try? await Task.sleep(for: .milliseconds(250))
        }
    }

    private func receive(_ event: RoomEvent) {
        switch event.type {
        case "state":
            guard let room = event.room, let serverTime = event.serverTime else { return }
            clock.seed(server: serverTime, received: uptime)
            lastPong = uptime
            if !connected { connected = true; error = nil; waitingForShareReply = false }
            if let previous = snapshot, previous.mediaGeneration != room.mediaGeneration { disconnectMedia() }
            snapshot = room
            ownsShare = event.ownsShare == true
            if ownsShare && !room.share.acknowledged.contains(me.id) {
                waitingForShareReply = false
                unconfirmedShare = room.share.id
                if leaving && room.share.status != "stopping" { stopSharing() }
            }
            else if room.share.status == "off" || room.share.acknowledged.contains(me.id) { unconfirmedShare = nil }
            playback.apply(room, api: api, serverNow: clock.serverTime(at: uptime))
            if catalog == nil { Task { await refreshCatalog() } }
            if partnerOnline { ensureMedia() }
            else if mediaPrepared || mediaConnection != nil { disconnectMedia() }
            updateSharing(room.share)
        case "pong":
            guard let sent = event.at, let serverTime = event.serverTime else { return }
            lastPong = uptime
            clock.observe(server: serverTime, sent: sent, received: lastPong)
        case "signal":
            guard let signal = event.signal, event.mediaGeneration == snapshot?.mediaGeneration else { return }
            signals.append(signal)
            if signals.count > 75 { signals.removeFirst() }
            if mediaPrepared { Task { await flushSignals() } }
        case "error":
            error = event.error
            if snapshot?.share.status != "starting" { requestedShare = false; waitingForShareReply = false }
        default: break
        }
    }

    private func disconnectRoom() {
        monitor?.cancel()
        monitor = nil
        socket = nil
        connected = false
        snapshot = nil
        ownsShare = false
        playback.reset()
        disconnectMedia()
        requestedShare = false
        startedShare = nil
        stoppedShare = nil
    }

    private func disconnectMedia() {
        mediaEpoch += 1
        mediaConnection?.cancel()
        mediaConnection = nil
        mediaPrepared = false
        mediaNeedsReconnect = false
        signalGeneration = nil
        signals.removeAll()
        requestedMicrophone = false
        media.detachRemoteVideo()
        let interrupted = media
        Task { await interrupted.disconnect() }
    }

    private var deliveringSignals = false

    private func flushSignals() async {
        guard !deliveringSignals else { return }
        deliveringSignals = true
        defer { deliveringSignals = false }
        while mediaPrepared, !signals.isEmpty {
            let signal = signals.removeFirst()
            do { try await media.receive(signal) }
            catch { self.error = "Couldn’t connect live media. Try again." }
        }
    }

    private func ensureMedia() {
        guard mediaConnection == nil, !mediaPrepared, partnerOnline else { return }
        let epoch = mediaEpoch
        mediaConnection = Task { [weak self] in
            guard let self else { return }
            defer { if self.mediaEpoch == epoch { self.mediaConnection = nil } }
            do {
                let relay: RelayResponse = try await api.request("v1/room/relay", method: "POST", token: token)
                guard mediaEpoch == epoch, !Task.isCancelled else { return }
                signalGeneration = snapshot?.mediaGeneration
                try await media.connect(servers: relay.iceServers, initiator: me.id < partner.id)
                guard mediaEpoch == epoch, !Task.isCancelled else { return }
                mediaPrepared = true
                await flushSignals()
                if media.connected { mediaBecameConnected() }
            } catch {
                guard mediaEpoch == epoch, !Task.isCancelled else { return }
                if requestedShare || requestedMicrophone { self.error = error.localizedDescription }
                mediaNeedsReconnect = true
                requestedMicrophone = false
                if requestedShare { stopSharing() }
            }
        }
    }

    private func mediaBecameConnected() {
        mediaNeedsReconnect = false
        if let state = snapshot?.share { updateSharing(state) }
        if requestedMicrophone { Task { await enableRequestedMicrophone() } }
    }

    private func updateSharing(_ share: ShareState) {
        if share.status == "stopping", !share.acknowledged.contains(me.id) {
            finishSharing(share)
        } else if share.status == "starting", ownsShare, requestedShare, mediaPrepared, media.connected,
                  startedShare != share.id, captureStart == nil {
            startedShare = share.id
            captureStart = Task { [weak self] in
                guard let self else { return }
                defer { captureStart = nil }
                do {
                    try await media.startScreenShare()
                    if snapshot?.share.id == share.id, snapshot?.share.status == "starting" {
                        send(RoomCommand(type: "shareLive", shareId: share.id))
                    }
                } catch {
                    if snapshot?.share.status == "starting" {
                        self.error = error.localizedDescription
                        stopSharing()
                    }
                }
                if let state = snapshot?.share, state.status == "stopping" { finishSharing(state) }
            }
        }
    }

    private func finishSharing(_ share: ShareState) {
        guard captureStop == nil, stoppedShare != share.id, !share.acknowledged.contains(me.id) else { return }
        requestedShare = false
        if !isLead {
            media.detachRemoteVideo()
            stoppedShare = share.id
            send(RoomCommand(type: "shareStopped", shareId: share.id))
            return
        }
        guard ownsShare else { return }
        captureStop = Task { [weak self] in
            guard let self else { return }
            defer { captureStop = nil }
            do {
                try await media.stopScreenShare()
                guard snapshot?.share.id == share.id, snapshot?.share.status == "stopping" else { return }
                stoppedShare = share.id
                send(RoomCommand(type: "shareStopped", shareId: share.id))
            } catch {
                self.error = error.localizedDescription
            }
        }
    }

    func refreshCatalog() async {
        do { catalog = try await api.request("v1/catalog", token: token) }
        catch { self.error = error.localizedDescription }
    }

    private func send(_ command: RoomCommand) {
        guard let socket, let bytes = try? JSONEncoder().encode(command), let text = String(data: bytes, encoding: .utf8) else { return }
        socket.send(.string(text)) { [weak self, weak socket] failure in
            guard failure != nil else { return }
            Task { @MainActor in
                if let self, let socket, self.socket === socket { socket.cancel(with: .goingAway, reason: nil) }
            }
        }
    }

    func startSharing() {
        guard connected, !leaving, !waitingForShareReply else { return }
        requestedShare = true
        waitingForShareReply = true
        error = nil
        command("shareStart")
        ensureMedia()
    }

    func stopSharing() {
        guard let share = snapshot?.share else { return }
        if share.status == "stopping" { finishSharing(share) }
        else { send(RoomCommand(type: "shareStop", shareId: share.id)) }
    }

    func command(_ type: String) {
        guard let revision = snapshot?.revision else { return }
        send(RoomCommand(type: type, revision: revision))
    }

    func choose(_ item: CatalogItem) {
        guard let revision = snapshot?.revision else { return }
        send(RoomCommand(type: "select", revision: revision, itemId: item.id))
    }

    func seek(_ position: Double) {
        guard let revision = snapshot?.revision else { return }
        send(RoomCommand(type: "seek", revision: revision, positionMs: Int(max(0, position))))
    }

    func sendMessage(_ text: String) {
        send(RoomCommand(type: "chat", text: text))
    }

    private func enableRequestedMicrophone() async {
        guard media.connected || !requestedMicrophone else { return }
        do {
            try await media.setMicrophoneEnabled(requestedMicrophone)
        } catch {
            requestedMicrophone = false
            self.error = error.localizedDescription
        }
    }

    func toggleMicrophone() {
        requestedMicrophone.toggle()
        if mediaPrepared, media.connected || !requestedMicrophone { Task { await enableRequestedMicrophone() } }
        else { ensureMedia() }
    }

    func reconnectMedia() {
        socket?.cancel(with: .goingAway, reason: nil)
    }
}
