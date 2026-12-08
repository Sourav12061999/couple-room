import Foundation
import Observation

/// The local player the sync engine drives: the service's own web player,
/// through the bridge (ProviderBrowser). Mirrors VideoAdapter in
/// mobile/src/core/playback.ts.
@MainActor
protocol VideoAdapter: AnyObject {
    /// Opens the title's page and answers once its video is ready.
    func load(_ url: String) async -> Bool
    func unload()
    func seek(_ ms: Double) async -> Bool
    func play()
    func pause()
    func setRate(_ rate: Double)
    func positionMs() -> Double
    func isPlaying() -> Bool
    func failed() -> Bool
    func canPlay(_ provider: String) -> Bool
    /// The video's length as the player knows it, or 0.
    func durationMs() -> Double
    func interruption() -> PlayerInterruption?
}

extension ProviderBrowser: VideoAdapter {}

/// Keeps one local player on the shared room timeline: scheduled starts,
/// drift seeks and rate nudges. Mirrors PlaybackController in
/// mobile/src/core/playback.ts, including its timings.
@MainActor @Observable
final class RoomPlayback {
    private(set) var displayMs = 0.0
    @ObservationIgnored var onReport: ((RoomCommand) -> Void)?

    @ObservationIgnored private let video: VideoAdapter
    @ObservationIgnored private var generation: Int?
    @ObservationIgnored private var item: WatchItem?
    @ObservationIgnored private var itemID: String?
    /// Signed out after the title had loaded: once signed back in, the
    /// service has to open the title again.
    @ObservationIgnored private var signinHeld = false
    /// An ad came on before this player was placed on the room's moment:
    /// once it's over, the film is placed again and then reported ready.
    @ObservationIgnored private var adHeld = false
    @ObservationIgnored private var loadResult: Task<Bool, Never>?
    @ObservationIgnored private var loaded = false
    @ObservationIgnored private var desired: RoomTimeline?
    @ObservationIgnored private var duration = 0.0
    @ObservationIgnored private var lastCorrection = -Double.infinity
    @ObservationIgnored private var interruptedAt: Double?
    @ObservationIgnored private var reported: String?
    @ObservationIgnored private var rate = 1.0
    @ObservationIgnored private var token = 0
    @ObservationIgnored private var startTimer: Task<Void, Never>?

    // Streaming pages are heavy. Time spent signing in or watching an ad
    // doesn't count.
    private static let loadTimeoutMs = 45_000
    private static let loadCheckMs = 1_000
    private static let settleAfterAnchorMs = 450.0
    private static let stallMs = 450.0
    private static let endMarginMs = 450.0
    private static let seekDriftMs = 750.0
    private static let seekCooldownMs = 1_250.0
    private static let rateDriftMs = 130.0
    private static let pausedToleranceMs = 80.0

    init(video: VideoAdapter) {
        self.video = video
    }

    /// A title whose length nobody knows yet has no end.
    private var length: Double {
        if duration > 0 { return duration }
        let local = video.durationMs()
        return local > 0 ? local : .infinity
    }

    func apply(_ room: RoomSnapshot, serverNow: Double) {
        guard room.phase == "playback", let item = room.item else {
            if generation != nil { reset() }
            return
        }
        let changed = room.generation != generation
        let timelineChanged = desired != room.timeline
        desired = room.timeline
        duration = item.durationMs
        if changed {
            generation = room.generation
            displayMs = room.timeline.position(at: serverNow, duration: length)
            prepare(item, at: displayMs)
        } else if loaded && timelineChanged {
            anchor(room.timeline, serverNow: serverNow)
        }
    }

    func sample(serverNow: Double, uptime: Double) {
        guard let timeline = desired, generation != nil else { return }
        displayMs = timeline.position(at: serverNow, duration: length)
        let interruption = video.interruption()
        // Signed out: the room waits while this person signs in.
        if interruption == .signin {
            if loaded {
                loaded = false
                signinHeld = true
            }
            send("blocked", reason: "signin")
            return
        }
        if signinHeld, let item {
            signinHeld = false
            loadResult = nil
            prepare(item, at: displayMs)
            return
        }
        // An ad before the film is placed: your partner waits at the same moment.
        if !loaded, interruption == .ad, item != nil {
            adHeld = true
            send("buffering", reason: "ad")
            return
        }
        if adHeld, !loaded, let item {
            adHeld = false
            prepare(item, at: displayMs)
            return
        }
        guard loaded, timeline.playing, serverNow >= timeline.anchorMs + Self.settleAfterAnchorMs else { return }
        if video.failed() {
            send("blocked", reason: "playback")
            return
        }
        let position = video.positionMs()
        let end = length
        if position > end - Self.endMarginMs && displayMs > end - Self.endMarginMs {
            send("ended")
            return
        }
        if !video.isPlaying() {
            let since = interruptedAt ?? uptime
            interruptedAt = since
            if uptime - since >= Self.stallMs { send("buffering", reason: interruption == .ad ? "ad" : nil) }
            return
        }
        interruptedAt = nil
        let drift = displayMs - position
        if abs(drift) > Self.seekDriftMs && uptime - lastCorrection > Self.seekCooldownMs {
            lastCorrection = uptime
            let target = displayMs
            Task { _ = await video.seek(target) }
        } else if abs(drift) > Self.rateDriftMs {
            setRate(drift > 0 ? 1.035 : 0.965)
        } else {
            setRate(1)
        }
    }

    func reset() {
        token += 1
        clearStart()
        video.pause()
        video.unload()
        item = nil
        itemID = nil
        signinHeld = false
        adHeld = false
        loadResult = nil
        generation = nil
        desired = nil
        reported = nil
        interruptedAt = nil
        loaded = false
        rate = 1
        displayMs = 0
    }

    private func prepare(_ item: WatchItem, at position: Double) {
        token += 1
        let token = token
        self.item = item
        clearStart()
        video.pause()
        loaded = false
        reported = nil
        interruptedAt = nil
        if itemID != item.id || video.failed() || loadResult == nil {
            guard video.canPlay(item.provider) else {
                send("blocked", reason: "unavailable")
                return
            }
            itemID = item.id
            loadResult = loadWithTimeout(item.url)
        }
        guard let result = loadResult else { return }
        Task { [weak self] in
            let ready = await result.value
            guard let self else { return }
            // A load that failed or timed out isn't reused: the next
            // generation (Retry playback, for one) loads again.
            if !ready && loadResult == result { loadResult = nil }
            guard token == self.token else { return }
            guard ready else {
                send("blocked", reason: "playback")
                return
            }
            let positioned = await video.seek(position)
            guard token == self.token, positioned else { return }
            let interruption = video.interruption()
            if interruption == .signin {
                signinHeld = true
                send("blocked", reason: "signin")
                return
            }
            if interruption == .ad {
                adHeld = true
                send("buffering", reason: "ad")
                return
            }
            adHeld = false
            loaded = true
            send("ready")
        }
    }

    /// The title's page loads within 45 s of time not spent signing in or
    /// watching an ad.
    private func loadWithTimeout(_ url: String) -> Task<Bool, Never> {
        let video = video
        return Task {
            await withCheckedContinuation { (continuation: CheckedContinuation<Bool, Never>) in
                let race = LoadRace(continuation)
                race.timer = Task {
                    var waited = 0
                    while waited < Self.loadTimeoutMs {
                        try? await Task.sleep(for: .milliseconds(Self.loadCheckMs))
                        if Task.isCancelled { return }
                        let interruption = video.interruption()
                        if interruption != .signin && interruption != .ad { waited += Self.loadCheckMs }
                    }
                    race.finish(false)
                }
                Task { race.finish(await video.load(url)) }
            }
        }
    }

    private func anchor(_ timeline: RoomTimeline, serverNow: Double) {
        interruptedAt = nil
        clearStart()
        let target = timeline.position(at: serverNow, duration: length)
        if timeline.playing {
            if reported == "ended" || reported == "buffering" { reported = nil }
            if abs(video.positionMs() - target) > Self.pausedToleranceMs { Task { _ = await video.seek(target) } }
            setRate(1)
            let delay = max(0, timeline.anchorMs - serverNow)
            if delay > 0 {
                video.pause()
                startTimer = Task { [weak self] in
                    try? await Task.sleep(for: .milliseconds(Int(delay.rounded())))
                    guard !Task.isCancelled, let self else { return }
                    startTimer = nil
                    video.play()
                }
            } else {
                video.play()
            }
        } else {
            video.pause()
            if abs(video.positionMs() - target) > Self.pausedToleranceMs { Task { _ = await video.seek(target) } }
        }
        displayMs = target
    }

    private func setRate(_ value: Double) {
        guard rate != value else { return }
        rate = value
        video.setRate(value)
    }

    private func clearStart() {
        startTimer?.cancel()
        startTimer = nil
    }

    private func send(_ status: String, reason: String? = nil) {
        guard let generation, reported != status else { return }
        reported = status
        let duration = Int(video.durationMs().rounded())
        onReport?(RoomCommand(
            type: "player", generation: generation, status: status, reason: reason,
            positionMs: Int(max(0, video.positionMs()).rounded()),
            durationMs: (status == "ready" || status == "ended") && duration > 0 ? duration : nil
        ))
    }
}

/// Whichever answers first, the page or the timeout, settles the load.
@MainActor
private final class LoadRace {
    private var continuation: CheckedContinuation<Bool, Never>?
    var timer: Task<Void, Never>?

    init(_ continuation: CheckedContinuation<Bool, Never>) {
        self.continuation = continuation
    }

    func finish(_ ok: Bool) {
        guard let continuation else { return }
        self.continuation = nil
        timer?.cancel()
        continuation.resume(returning: ok)
    }
}
