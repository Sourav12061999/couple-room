import Foundation

/// How the room reconnects after its connection fails. Mirrors the reconnect
/// rules in mobile/src/core/room-session.ts.
enum RoomRetry {
    /// After this many failed tries in a row the room says it can't reach the
    /// server, and keeps trying.
    static let noticeAfterFailures = 4
    static let longestWaitMs = 15_000
    static let stillTrying = "Can’t reach the room. Still trying to reconnect."
    static let openElsewhere = "The room is open on your other device."

    /// The wait before the next try, after this many failures in a row.
    static func waitMs(afterFailures failures: Int) -> Int {
        min(500 << min(max(failures - 1, 0), 15), longestWaitMs)
    }

    static func notice(afterFailures failures: Int) -> String? {
        failures >= noticeAfterFailures ? stillTrying : nil
    }

    /// The room answers 409 when it's open on your other device, which is no
    /// reason to keep trying.
    static func refused(status: Int?) -> Bool { status == 409 }
}
