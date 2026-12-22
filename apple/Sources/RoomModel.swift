import Foundation
import Observation

@MainActor @Observable
final class RoomModel {
    let me: RoomUser
    /// Nil in a room of your own, before your partner accepts an invitation.
    let partner: RoomUser?
    let pairId: String?
    let media = RoomMedia()
    /// This person's in-app browser. Its video is the one `playback` drives.
    let browser: ProviderBrowser
    let playback: RoomPlayback
    let platform = ProviderBrowser.devicePlatform
    let providers = ProviderCatalog.bundled
    private(set) var snapshot: RoomSnapshot?
    private(set) var catalog: Catalog?
    private(set) var connected = false
    private(set) var ownsShare = false
    private(set) var mediaNeedsReconnect = false
    /// Hearts your partner has sent this visit; the screen floats one for each.
    private(set) var heartsReceived = 0
    /// Your partner's messages you haven't read, the newest one while it is
    /// still being shown, and your partner arriving.
    private(set) var unread = 0
    private(set) var peek: ChatMessage?
    private(set) var arrival = false
    /// The services you've signed in to, kept on this Mac between launches.
    private(set) var connectedServices: Set<String>
    var microphone: Bool { media.microphoneEnabled }
    var error: String?
    /// The room turned this Mac away because it's open on your other device.
    private(set) var openElsewhere = false
    /// Called when a room of your own closes because you paired; the app
    /// opens the shared room instead.
    var onPaired: (() -> Void)?
    /// Called when the pair ended (from either side): the app opens a room
    /// of your own.
    var onEnded: (() -> Void)?

    private let api: WatchAPI
    private let token: String
    @ObservationIgnored private var titleBrowser: TitleBrowser?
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
    private var helloSocket: URLSessionWebSocketTask?
    private var helloKey: String?
    private let memory = DeviceMemory()
    private var chatVisible = false
    @ObservationIgnored private var peekTask: Task<Void, Never>?
    @ObservationIgnored private var arrivalTask: Task<Void, Never>?
    /// The chooser turned the share off (or it failed) while browsing this
    /// service: don't start it again until they move on.
    private var shareDeclined: String?
    private var localHidden = false
    private var sentHidden: String?
    /// The private sign-in sheet is open over the room.
    private var privateBrowsing = false

    init(api: WatchAPI, token: String, pairId: String?, me: RoomUser, partner: RoomUser?, deviceId: String) {
        self.api = api
        self.token = token
        self.pairId = pairId
        self.me = me
        self.partner = partner
        self.deviceId = deviceId
        connectedServices = Set(memory.connected)
        browser = ProviderBrowser(apiBase: api.base.absoluteString)
        playback = RoomPlayback(video: browser)
        // Pressing play on a title is the choice.
        browser.onStarted = { [weak self] started in
            guard let self, let room = snapshot, isLead, room.phase == "browsing", browser.providerId == room.provider else { return }
            choose(started)
        }
        // The service's own controls work for both of you.
        browser.onUserAction = { [weak self] action in
            guard let self, let room = snapshot, room.phase == "playback", room.item != nil else { return }
            switch action.op {
            case .seek: seek(action.positionMs)
            case .play: command("play")
            case .pause: command("pause")
            }
        }
        browser.onSignin = { [weak self] _ in self?.syncShareHidden() }
        // The service went on to another title while you watch (the next
        // episode): you both go on to it.
        browser.onMovedOn = { [weak self] url, title in
            guard let self, let room = snapshot, room.phase == "playback", let item = room.item,
                  browser.providerId == item.provider else { return }
            send(RoomCommand(type: "select", revision: room.revision, positionMs: 0, url: url, title: title))
        }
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
    var solo: Bool { partner == nil }
    var partnerOnline: Bool {
        guard let partner else { return false }
        return snapshot?.players[partner.id]?.online == true
    }

    /// The film is held because your partner dropped out mid-film. Pressing
    /// play keeps watching without them; they rejoin at the same moment.
    var waitingForPartner: Bool {
        guard let snapshot, let partner, !partnerOnline, snapshot.phase == "playback" else { return false }
        return snapshot.timeline.intent && !snapshot.timeline.playing && (snapshot.awaiting ?? []).contains(partner.id)
    }

    /// What each of you would watch, and the one you both picked.
    var myPicks: [PickedTitle] { snapshot?.picks?[me.id] ?? [] }
    var partnerPicks: [PickedTitle] { partner.flatMap { snapshot?.picks?[$0.id] } ?? [] }
    var match: PickedTitle? { snapshot?.match }
    func picked(_ id: String) -> PickState? { Picks.state(of: id, mine: myPicks, theirs: partnerPicks) }

    /// The film has played to its end: time to say what you thought of it.
    var finished: Bool { snapshot?.phase == "playback" && snapshot?.finished == true }
    var myRating: Int { snapshot?.ratings?[me.id] ?? 0 }
    /// Nil until you have rated: it stays hidden until then.
    var partnerRating: Int? { partner.flatMap { snapshot?.ratings?[$0.id] } }
    var partnerRated: Bool { partner.map { snapshot?.rated?.contains($0.id) == true } ?? false }

    /// Whether you can watch a service: it needs no account, or you've signed in.
    func connectedTo(_ id: String) -> Bool {
        providers.provider(id)?.account == false || connectedServices.contains(id)
    }

    /// Whether your partner can: what their device says it has signed in to.
    /// Nil until their device has said anything.
    func partnerConnectedTo(_ id: String) -> Bool? {
        guard let device = partnerDevice?.device else { return nil }
        return (device.connected ?? device.providers).contains(id)
    }

    /// The room server, for the sample's pages.
    var apiBase: String { api.base.absoluteString }

    /// The service being browsed or watched.
    var service: ProviderConfig? { providers.provider(snapshot?.provider) }
    var serviceName: String { service?.name ?? "the service" }

    /// The member choosing what to watch, while browsing.
    var chooser: RoomUser? {
        guard let snapshot else { return nil }
        return snapshot.members.first { $0.id == snapshot.leaderId }
    }

    /// Your partner's device, as the lobby's cards see it.
    var partnerDevice: PartnerDevice? {
        guard let partner else { return nil }
        return PartnerDevice(firstName: partner.firstName, online: partnerOnline, device: snapshot?.devices?[partner.id])
    }

    /// The lobby's cards: the services the server offers.
    var lobbyServices: [ProviderConfig] { providers.lobbyServices(catalog?.providers.map(\.id)) }

    func availability(_ provider: ProviderConfig) -> Availability {
        provider.availability(on: platform, partner: partnerDevice)
    }

    /// Mirrors RoomSession.status in mobile/src/core/room-session.ts.
    var status: String {
        if !connected { return "Connecting to your room" }
        guard let snapshot else { return "Opening your room" }
        let together = partnerOnline
        if snapshot.phase == "closingShare" { return "Stopping screen share" }
        if snapshot.phase == "lobby" {
            if let partner, !together { return "\(partner.name) isn’t here yet" }
            return "Pick a service to start"
        }
        if snapshot.phase == "browsing" {
            if isLead { return "You’re choosing on \(serviceName)" }
            let name = chooser?.name ?? partner?.name ?? "Your partner"
            return snapshot.share.hidden ? "\(name) is signing in" : "\(name) is choosing on \(serviceName)"
        }
        // A device that can't play the service doesn't hold the film.
        let cantWatch = { (id: String) in snapshot.players[id]?.status == "blocked" && snapshot.players[id]?.reason == "unavailable" }
        let provider = providers.provider(snapshot.item?.provider ?? snapshot.provider)
        if cantWatch(me.id) {
            let why = provider?.macOnly == true ? "\(serviceName) plays on Mac for now" : "\(serviceName) can’t play on this device yet"
            if together, let partner { return "\(why). \(partner.name) is watching." }
            return "\(why)."
        }
        if let waiting = snapshot.members.first(where: {
            if cantWatch($0.id) { return false }
            guard let player = snapshot.players[$0.id], player.online else { return false }
            return player.status == "blocked" || (player.status == "buffering" && player.reason == "ad")
        }), let state = snapshot.players[waiting.id] {
            let mine = waiting.id == me.id
            if state.reason == "signin" { return mine ? "Sign in to keep watching" : "\(waiting.name) is signing in" }
            if state.reason == "ad" { return mine ? "Your ad is playing" : "\(waiting.name) is watching an ad" }
            return "\(mine ? "You" : waiting.name): \(state.description)"
        }
        if snapshot.timeline.playing && clock.serverTime(at: uptime) < snapshot.timeline.anchorMs { return together ? "Starting together" : "Starting" }
        if snapshot.timeline.playing {
            if let partner, together, cantWatch(partner.id) {
                let platform = snapshot.devices?[partner.id]?.platform
                let device = platform == "android" ? "phone" : platform == "ios" ? "iPad" : "device"
                return "Watching. \(partner.name) can’t play \(serviceName) on their \(device)"
            }
            if together { return "Watching together" }
            return partner.map { "Watching. \($0.name) can join any time" } ?? "Watching"
        }
        if snapshot.timeline.intent {
            if waitingForPartner, let partner { return "\(partner.name) lost connection" }
            return together ? "Getting you both ready" : "Getting ready"
        }
        return "Paused"
    }

    private var uptime: Double { ProcessInfo.processInfo.systemUptime * 1_000 }

    func open(takeover: Bool = false) {
        guard connection == nil else { return }
        active = true
        openElsewhere = false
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
                let status = (ws.response as? HTTPURLResponse)?.statusCode
                ws.cancel(with: .goingAway, reason: nil)
                disconnectRoom()
                if RoomRetry.refused(status: status) {
                    self.error = RoomRetry.openElsewhere
                    openElsewhere = true
                    connection = nil
                    return
                }
                if wasConnected { self.error = "Connection interrupted. Playback will wait for both of you." }
                switch await refreshAccess() {
                case .paired:
                    self.error = nil
                    connection = nil
                    onPaired?()
                    return
                case .ended:
                    self.error = "Room access ended. Go back and check your partner connection."
                    connection = nil
                    onEnded?()
                    return
                case .allowed:
                    break
                }
                failures += 1
                if let notice = RoomRetry.notice(afterFailures: failures) { self.error = notice }
                try? await Task.sleep(for: .milliseconds(RoomRetry.waitMs(afterFailures: failures)))
            }
        }
    }

    private enum Access { case allowed, paired, ended }

    private func refreshAccess() async -> Access {
        do {
            let account: Account = try await api.request("v1/account", token: token)
            if account.pairId == pairId { return .allowed }
            return pairId == nil ? .paired : .ended
        } catch let error as URLError {
            return error.code == .userAuthenticationRequired ? .ended : .allowed
        } catch {
            return .allowed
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
            let previous = snapshot
            if let previous, previous.mediaGeneration != room.mediaGeneration { disconnectMedia() }
            snapshot = room
            ownsShare = event.ownsShare == true
            notice(previous: previous, room: room)
            learnServices(room)
            sayHello()
            if room.phase == "lobby" { shareDeclined = nil }
            syncBrowser(room)
            if ownsShare && !room.share.acknowledged.contains(me.id) {
                waitingForShareReply = false
                unconfirmedShare = room.share.id
                if leaving && room.share.status != "stopping" { stopSharing() }
            }
            else if room.share.status == "off" || room.share.acknowledged.contains(me.id) { unconfirmedShare = nil }
            playback.apply(room, serverNow: clock.serverTime(at: uptime))
            if catalog == nil { Task { await refreshCatalog() } }
            if partnerOnline { ensureMedia() }
            else if mediaPrepared || mediaConnection != nil { disconnectMedia() }
            updateSharing(room.share)
            autoShare(room)
            syncShareHidden()
        case "pong":
            guard let sent = event.at, let serverTime = event.serverTime else { return }
            lastPong = uptime
            clock.observe(server: serverTime, sent: sent, received: lastPong)
        case "heart":
            heartsReceived += 1
        case "signal":
            guard let signal = event.signal, event.mediaGeneration == snapshot?.mediaGeneration else { return }
            signals.append(signal)
            if signals.count > 75 { signals.removeFirst() }
            if mediaPrepared { Task { await flushSignals() } }
        case "error":
            error = event.error
            if waitingForShareReply { shareDeclined = shareKey }
            if snapshot?.share.status != "starting" { requestedShare = false; waitingForShareReply = false }
        default: break
        }
    }

    /// Tells the room what this Mac can play and which services you're signed
    /// in to, again whenever that changes.
    private func sayHello() {
        guard let socket else { return }
        let services = providers.servicesFor(platform)
        let connected = services.filter { connectedTo($0.id) }.map(\.id)
        let zone = TimeZone.current.identifier
        let key = (connected.sorted() + [zone]).joined(separator: ",")
        guard helloSocket !== socket || helloKey != key else { return }
        helloSocket = socket
        helloKey = key
        send(RoomCommand(type: "hello", platform: platform, providers: services.map(\.id), connected: connected, tz: zone))
    }

    /// A service that plays for you is one you're signed in to; one that
    /// asks you to sign in isn't.
    private func learnServices(_ room: RoomSnapshot) {
        guard room.phase == "playback", let item = room.item, let provider = providers.provider(item.provider),
              provider.account, let mine = room.players[me.id] else { return }
        if mine.status == "ready" { setServiceConnected(provider.id, true) }
        else if mine.status == "blocked" && mine.reason == "signin" { setServiceConnected(provider.id, false) }
    }

    /// Marks a service as signed in to (or not), and tells the room.
    func setServiceConnected(_ id: String, _ on: Bool) {
        guard memory.setConnected(id, on) else { return }
        connectedServices = Set(memory.connected)
        sayHello()
    }

    private var roomKey: String { pairId ?? "solo" }

    private func markRead(_ room: RoomSnapshot?) {
        guard let last = room?.messages.last else { return }
        memory.markRead(room: roomKey, messageId: last.id)
    }

    /// Your partner's new messages, and their arrival, as short alerts.
    private func notice(previous: RoomSnapshot?, room: RoomSnapshot) {
        guard let partner else { return }
        let alert = { (messages: [ChatMessage]) in messages.map { AlertMessage(id: $0.id, userId: $0.userId) } }
        guard let previous else {
            // The first look at the room: notes left while you were away.
            if chatVisible { markRead(room) }
            else if let waiting = MessageAlerts.waiting(in: alert(room.messages), me: me.id, lastRead: memory.lastRead(room: roomKey)) { unread = waiting }
            return
        }
        let fresh = MessageAlerts.fresh(previous: alert(previous.messages), current: alert(room.messages), me: me.id)
        if let last = fresh.last.flatMap({ note in room.messages.first { $0.id == note.id } }) {
            if chatVisible {
                markRead(room)
            } else {
                unread += fresh.count
                peek = last
                hold(&peekTask) { $0.peek = nil }
            }
        }
        if previous.players[partner.id]?.online == false && room.players[partner.id]?.online == true {
            arrival = true
            hold(&arrivalTask) { $0.arrival = false }
        }
    }

    /// Runs `clear` after a few seconds, replacing any earlier wait.
    private func hold(_ task: inout Task<Void, Never>?, clear: @escaping (RoomModel) -> Void) {
        task?.cancel()
        task = Task { [weak self] in
            try? await Task.sleep(for: .seconds(5))
            guard !Task.isCancelled, let self else { return }
            clear(self)
        }
    }

    /// The chooser's browser shows the service while choosing; everyone's
    /// shows the title while watching. The partner watches the share instead
    /// of browsing, and the lobby has no browser.
    private func syncBrowser(_ room: RoomSnapshot) {
        if room.phase == "browsing" && isLead {
            guard let provider = providers.provider(room.provider) else { return }
            if browser.providerId != provider.id {
                browser.open(provider, url: provider.homeURL(apiBase: api.base.absoluteString, platform: platform), mode: .browse)
            }
        } else if room.phase == "playback", let item = room.item {
            // A service this device can't play isn't opened: the room says why.
            if let provider = providers.provider(item.provider), browser.canPlay(provider.id) {
                if browser.providerId != provider.id { browser.open(provider, url: item.url, mode: .watch) }
            } else {
                browser.close()
            }
        } else if room.phase == "lobby" || room.phase == "browsing" {
            browser.close()
        }
    }

    private var shareKey: String? {
        guard let snapshot, snapshot.phase != "lobby" else { return nil }
        return "\(snapshot.leaderId)|\(snapshot.provider ?? "")"
    }

    /// Your partner sees what you're choosing as soon as you start browsing.
    private func autoShare(_ room: RoomSnapshot) {
        guard isLead, room.phase == "browsing", partnerOnline, room.share.status == "off" else { return }
        guard !waitingForShareReply, captureStart == nil, captureStop == nil, !leaving else { return }
        if let declined = shareDeclined, declined == shareKey { return }
        startSharing()
    }

    /// Sign-in pages stay private: the share goes blank until they're done.
    private func syncShareHidden() {
        let room = snapshot
        let hidden = (browser.signin || privateBrowsing) && room?.phase == "browsing" && isLead
        if hidden != localHidden {
            localHidden = hidden
            media.setScreenShareHidden(hidden)
        }
        guard let room, ownsShare, room.share.status == "starting" || room.share.status == "live" else { return }
        let key = "\(room.share.id):\(hidden)"
        guard room.share.hidden != hidden, sentHidden != key else { return }
        sentHidden = key
        send(RoomCommand(type: "shareHidden", shareId: room.share.id, hidden: hidden))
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
        guard mediaConnection == nil, !mediaPrepared, let partner, partnerOnline else { return }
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
        shareDeclined = shareKey
        if share.status == "stopping" { finishSharing(share) }
        else { send(RoomCommand(type: "shareStop", shareId: share.id)) }
    }

    func command(_ type: String) {
        guard let revision = snapshot?.revision else { return }
        send(RoomCommand(type: type, revision: revision))
    }

    /// Opens a service from the lobby, making you the chooser.
    func openService(_ provider: String) {
        guard let revision = snapshot?.revision else { return }
        error = nil
        send(RoomCommand(type: "open", revision: revision, activity: "watch", provider: provider))
    }

    /// Picks a title from the cards: opens its service and starts it for both
    /// of you, from the lobby.
    func chooseTitle(provider: String, url: String, title: String, titleId: String? = nil) {
        error = nil
        send(RoomCommand(type: "choose", positionMs: 0, provider: provider, url: url, title: title, titleId: titleId))
    }

    /// Would you watch this? Tap again to take it back. When you both say
    /// yes it's a match.
    func togglePick(_ card: TitleCard) {
        let mine = picked(card.id)?.isMine == true
        send(RoomCommand(type: "pick", title: card.title, id: card.id, kind: card.kind, poster: card.poster, picked: !mine))
    }

    func rate(_ stars: Int) {
        send(RoomCommand(type: "rate", stars: stars))
    }

    func sendHeart() {
        send(RoomCommand(type: "heart"))
    }

    /// The chat is open (or closed). Opening it reads what's new.
    func setChatVisible(_ open: Bool) {
        guard chatVisible != open else { return }
        chatVisible = open
        guard open else { return }
        unread = 0
        peekTask?.cancel()
        peek = nil
        markRead(snapshot)
    }

    func dismissPeek() {
        peekTask?.cancel()
        peek = nil
    }

    /// The cards screen's titles, made on first use.
    var titles: TitleBrowser {
        if let titleBrowser { return titleBrowser }
        let made = TitleBrowser(api: api, token: token)
        titleBrowser = made
        return made
    }

    /// Chooses the title the chooser started, from where their player was.
    func choose(_ started: StartedTitle) {
        guard let revision = snapshot?.revision else { return }
        send(RoomCommand(type: "select", revision: revision, positionMs: Int(max(0, started.positionMs).rounded()),
                         url: started.url, title: started.title))
    }

    /// The private sign-in sheet is open: it's never shared, so a share that
    /// starts or runs meanwhile is hidden.
    func setPrivateBrowsing(_ open: Bool) {
        guard privateBrowsing != open else { return }
        privateBrowsing = open
        syncShareHidden()
    }

    func backToServices() {
        command("return")
    }

    func letPartnerChoose() {
        command("pass")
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
