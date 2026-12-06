import Foundation

struct RoomClock {
    private var offset: Double?
    private var samples: [(delay: Double, offset: Double)] = []

    mutating func seed(server: Double, received: Double) {
        if offset == nil { offset = server - received }
    }

    mutating func observe(server: Double, sent: Double, received: Double) {
        let delay = received - sent
        guard server.isFinite, delay.isFinite, (0...6_000).contains(delay) else { return }
        samples.append((delay, server - (sent + delay / 2)))
        if samples.count > 8 { samples.removeFirst() }
        offset = samples.min { $0.delay < $1.delay }?.offset
    }

    func serverTime(at uptimeMs: Double) -> Double {
        uptimeMs + (offset ?? 0)
    }
}

struct RoomTimeline: Decodable, Equatable {
    let positionMs: Double
    let anchorMs: Double
    let playing: Bool
    let intent: Bool

    func position(at serverTime: Double, duration: Double) -> Double {
        let elapsed = playing ? max(0, serverTime - anchorMs) : 0
        return min(duration, positionMs + elapsed)
    }
}
