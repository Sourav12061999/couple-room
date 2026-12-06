import AVFoundation
import Foundation
import Observation

@MainActor @Observable
final class RoomPlayback {
    let player = AVPlayer()
    private(set) var displayMs = 0.0
    private var generation: Int?
    private var itemID: String?
    private var loaded = false
    private var desired: RoomTimeline?
    private var duration = 0.0
    private var lastCorrection = 0.0
    private var interruptedAt: Double?
    private var report: String?
    private var preparation: Task<Void, Never>?
    var onReport: ((RoomCommand) -> Void)?

    init() {
        player.automaticallyWaitsToMinimizeStalling = false
    }

    func apply(_ room: RoomSnapshot, api: WatchAPI, serverNow: Double) {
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
            displayMs = room.timeline.position(at: serverNow, duration: duration)
            prepare(item, api: api, generation: room.generation, at: displayMs)
        } else if loaded && timelineChanged {
            anchor(room.timeline, serverNow: serverNow)
        }
    }

    private func prepare(_ item: CatalogItem, api: WatchAPI, generation: Int, at position: Double) {
        preparation?.cancel()
        player.cancelPendingPrerolls()
        player.currentItem?.cancelPendingSeeks()
        player.pause()
        loaded = false
        report = nil
        interruptedAt = nil
        if itemID != item.id || player.currentItem?.status == .failed {
            guard item.provider == "test", item.mediaPath.hasPrefix("/media/") else {
                send("blocked", reason: "unavailable")
                return
            }
            itemID = item.id
            player.replaceCurrentItem(with: AVPlayerItem(url: api.url(item.mediaPath)))
        }
        guard let playerItem = player.currentItem else { return }
        preparation = Task { [weak self] in
            guard let self else { return }
            for _ in 0..<120 {
                if Task.isCancelled || generation != self.generation { return }
                if playerItem.status != .unknown { break }
                try? await Task.sleep(for: .milliseconds(125))
            }
            guard !Task.isCancelled, generation == self.generation else { return }
            guard playerItem.status == .readyToPlay else {
                send("blocked", reason: "playback")
                return
            }
            let positioned = await player.seek(to: mediaTime(position), toleranceBefore: .zero, toleranceAfter: .zero)
            guard !Task.isCancelled, generation == self.generation, positioned else { return }
            let primed = await player.preroll(atRate: 1)
            guard !Task.isCancelled, generation == self.generation else { return }
            if primed {
                loaded = true
                send("ready")
            } else {
                send("blocked", reason: "playback")
            }
        }
    }

    private func mediaTime(_ ms: Double) -> CMTime {
        CMTime(seconds: max(0, ms) / 1_000, preferredTimescale: 60_000)
    }

    private func anchor(_ timeline: RoomTimeline, serverNow: Double) {
        interruptedAt = nil
        let target = timeline.position(at: serverNow, duration: duration)
        if timeline.playing {
            if report == "ended" || report == "buffering" { report = nil }
            let hostClock = CMClockGetTime(CMClockGetHostTimeClock())
            let delay = max(0, timeline.anchorMs - serverNow)
            player.setRate(1, time: mediaTime(target), atHostTime: CMTimeAdd(hostClock, mediaTime(delay)))
        } else {
            player.pause()
            if abs(positionMs - target) > 80 {
                player.seek(to: mediaTime(target), toleranceBefore: .zero, toleranceAfter: .zero)
            }
        }
        displayMs = target
    }

    private var positionMs: Double {
        let seconds = player.currentTime().seconds
        return seconds.isFinite ? seconds * 1_000 : 0
    }

    func sample(serverNow: Double, uptime: Double) {
        guard let timeline = desired, generation != nil else { return }
        displayMs = timeline.position(at: serverNow, duration: duration)
        guard loaded, timeline.playing, serverNow >= timeline.anchorMs + 450 else { return }
        if player.currentItem?.status == .failed {
            send("blocked", reason: "playback")
            return
        }
        if positionMs > duration - 450 && displayMs > duration - 450 {
            send("ended")
            return
        }
        if player.timeControlStatus != .playing {
            let interruption = interruptedAt ?? uptime
            interruptedAt = interruption
            if uptime - interruption >= 450 { send("buffering") }
            return
        }
        interruptedAt = nil
        let drift = displayMs - positionMs
        if abs(drift) > 750 && uptime - lastCorrection > 1_250 {
            lastCorrection = uptime
            player.seek(to: mediaTime(displayMs), toleranceBefore: .zero, toleranceAfter: .zero)
        } else if abs(drift) > 130 {
            player.rate = drift > 0 ? 1.035 : 0.965
        } else if player.rate != 1 {
            player.rate = 1
        }
    }

    private func send(_ status: String, reason: String? = nil) {
        guard let generation, report != status else { return }
        report = status
        onReport?(RoomCommand(type: "player", generation: generation, status: status, reason: reason, positionMs: Int(max(0, positionMs.rounded()))))
    }

    func reset() {
        preparation?.cancel()
        preparation = nil
        player.cancelPendingPrerolls()
        player.pause()
        player.replaceCurrentItem(with: nil)
        itemID = nil
        generation = nil
        desired = nil
        report = nil
        interruptedAt = nil
        loaded = false
        displayMs = 0
    }
}
