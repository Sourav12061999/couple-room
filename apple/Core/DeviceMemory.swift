import Foundation

/// What this Mac remembers between launches, apart from your sign-in: the
/// services you've signed in to (so your partner can see which of you has
/// what), and the last message you read in each room (so notes left while you
/// were away show up as new). Nothing here is secret.
struct DeviceMemory {
    private let defaults: UserDefaults
    private static let connectedKey = "connectedServices"
    private static let readKey = "lastReadMessage"

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    var connected: [String] {
        defaults.stringArray(forKey: Self.connectedKey) ?? []
    }

    func isConnected(_ id: String) -> Bool { connected.contains(id) }

    /// Returns whether anything changed.
    @discardableResult
    func setConnected(_ id: String, _ on: Bool) -> Bool {
        var ids = connected
        guard ids.contains(id) != on else { return false }
        if on { ids.append(id) } else { ids.removeAll { $0 == id } }
        defaults.set(ids, forKey: Self.connectedKey)
        return true
    }

    func lastRead(room: String) -> String? {
        (defaults.dictionary(forKey: Self.readKey) as? [String: String])?[room]
    }

    func markRead(room: String, messageId: String) {
        var read = (defaults.dictionary(forKey: Self.readKey) as? [String: String]) ?? [:]
        guard read[room] != messageId else { return }
        read[room] = messageId
        defaults.set(read, forKey: Self.readKey)
    }
}
