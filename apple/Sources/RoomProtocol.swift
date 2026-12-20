import Foundation

struct RoomUser: Decodable, Identifiable, Equatable {
    let id: String
    let email: String

    /// A friendly name from the email address: "alex.smith+films@x" is
    /// "Alex Smith", "sourav1999@x" is "Sourav". Mirrors displayName in
    /// mobile/src/core/protocol.ts.
    var name: String {
        let local = String(email.split(separator: "@", omittingEmptySubsequences: false).first ?? "")
            .split(separator: "+", omittingEmptySubsequences: false).first.map(String.init) ?? ""
        let words = local.split(whereSeparator: { ".-_".contains($0) })
            .map { $0.filter { !$0.isNumber } }
            .filter { !$0.isEmpty }
        guard !words.isEmpty else { return local.isEmpty ? "Partner" : local }
        return words.prefix(2).map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " ")
    }

    var firstName: String { String(name.split(separator: " ").first ?? Substring(name)) }
}

struct Invitation: Decodable, Identifiable {
    let id: String
    let email: String
    let direction: String
    let expiresAt: Double
}

struct Account: Decodable {
    let user: RoomUser
    let partner: RoomUser?
    let pairId: String?
    let invitations: [Invitation]
}

/// A title on a streaming service. Its length is 0 until a player reports it.
struct WatchItem: Decodable, Equatable {
    let id: String
    let provider: String
    let title: String
    let url: String
    let durationMs: Double
}

/// The services the server offers. The sample appears only where it hosts it.
struct Catalog: Decodable {
    struct Service: Decodable, Identifiable {
        let id: String
        let name: String
    }

    let providers: [Service]
}

struct ShareState: Decodable {
    let id: Int
    let status: String
    let acknowledged: [String]
    /// The chooser's screen is hidden while they sign in.
    let hidden: Bool
}

extension ShareState {
    private enum CodingKeys: String, CodingKey { case id, status, acknowledged, hidden }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        self.init(id: try container.decode(Int.self, forKey: .id),
                  status: try container.decode(String.self, forKey: .status),
                  acknowledged: try container.decode([String].self, forKey: .acknowledged),
                  hidden: try container.decodeIfPresent(Bool.self, forKey: .hidden) ?? false)
    }
}

struct RoomPlayerState: Decodable {
    let online: Bool
    /// idle, loading, ready, buffering, blocked or ended.
    let status: String
    /// Why it waits: region, subscription, edition, unavailable or playback
    /// (blocked); ad (buffering); signin (blocked).
    let reason: String?

    /// Mirrors playerDescription in mobile/src/core/protocol.ts.
    var description: String {
        guard online else { return "Offline" }
        switch status {
        case "ready": return "Ready"
        case "loading": return "Loading video"
        case "buffering": return reason == "ad" ? "Watching an ad" : "Buffering"
        case "blocked":
            switch reason {
            case "signin": return "Needs to sign in"
            case "region": return "Unavailable in this region"
            case "subscription": return "Subscription required"
            case "edition": return "Different version"
            default: return "Unable to play"
            }
        case "ended": return "Finished"
        default: return "Here"
        }
    }
}

struct ChatMessage: Decodable, Identifiable {
    let id: String
    let userId: String
    let text: String
    let at: Double
}

struct RoomSnapshot: Decodable {
    let revision: Int
    let generation: Int
    let mediaGeneration: Int
    let members: [RoomUser]
    let leaderId: String
    /// lobby (picking an activity), then browsing, closingShare and playback.
    let phase: String
    /// The service being browsed or watched.
    let provider: String?
    let share: ShareState
    let item: WatchItem?
    let timeline: RoomTimeline
    let players: [String: RoomPlayerState]
    let messages: [ChatMessage]
    /// Members a held film waits for: someone who dropped out mid-film.
    let awaiting: [String]?
    /// What each member's device can play.
    let devices: [String: DeviceInfo]?
    /// What each of you would watch, and the title you both picked. Older
    /// servers send none of these.
    let picks: [String: [PickedTitle]]?
    let match: PickedTitle?
    /// The film has played to its end. Your partner's rating stays out of
    /// `ratings` until you have rated; `rated` says who has.
    let finished: Bool?
    let ratings: [String: Int]?
    let rated: [String]?
}

struct RoomEvent: Decodable {
    let type: String
    let room: RoomSnapshot?
    let serverTime: Double?
    let at: Double?
    let error: String?
    let signal: RoomMediaSignal?
    let mediaGeneration: Int?
    let ownsShare: Bool?
}

/// A command to the room. Unset fields are left out of the JSON. Mirrors
/// RoomCommand in worker/room-state.ts.
struct RoomCommand: Encodable {
    let type: String
    var revision: Int? = nil
    var shareId: Int? = nil
    var generation: Int? = nil
    var status: String? = nil
    var reason: String? = nil
    var positionMs: Int? = nil
    var durationMs: Int? = nil
    var text: String? = nil
    var at: Double? = nil
    var signal: RoomMediaSignal? = nil
    var mediaGeneration: Int? = nil
    var platform: String? = nil
    var providers: [String]? = nil
    var activity: String? = nil
    var provider: String? = nil
    var url: String? = nil
    var title: String? = nil
    var hidden: Bool? = nil
    var connected: [String]? = nil
    var tz: String? = nil
    /// The catalog id of the title a choice came from, so it comes off the list.
    var titleId: String? = nil
    var id: String? = nil
    var kind: String? = nil
    var poster: String? = nil
    var picked: Bool? = nil
    var stars: Int? = nil
}
