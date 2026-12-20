import Foundation

/// A message as the alerts need to see it.
struct AlertMessage: Equatable, Sendable {
    let id: String
    let userId: String
}

/// Which of your partner's messages are new, mirroring RoomSession.notice in
/// mobile/src/core/room-session.ts.
enum MessageAlerts {
    /// The first look at the room: notes left while you were away are
    /// everything after the last one you read. Nil when this Mac has never
    /// read any (old history isn't new).
    static func waiting(in messages: [AlertMessage], me: String, lastRead: String?) -> Int? {
        guard let lastRead else { return nil }
        let at = messages.firstIndex { $0.id == lastRead }
        let after = at.map { Array(messages[($0 + 1)...]) } ?? messages
        return after.filter { $0.userId != me }.count
    }

    /// Your partner's messages that weren't there before.
    static func fresh(previous: [AlertMessage], current: [AlertMessage], me: String) -> [AlertMessage] {
        let known = Set(previous.map(\.id))
        return current.filter { !known.contains($0.id) && $0.userId != me }
    }
}
