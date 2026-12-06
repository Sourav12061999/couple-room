import Foundation

struct RoomUser: Decodable, Identifiable {
    let id: String
    let email: String

    var name: String { String(email.split(separator: "@").first ?? "Partner") }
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

struct CatalogItem: Decodable, Identifiable {
    let id: String
    let provider: String
    let title: String
    let durationMs: Double
    let mediaPath: String
}

struct SubscriptionProvider: Decodable, Identifiable {
    let id: String
    let name: String
    let status: String
}

struct Catalog: Decodable {
    let items: [CatalogItem]
    let providers: [SubscriptionProvider]
}

struct ShareState: Decodable {
    let id: Int
    let status: String
    let acknowledged: [String]
}

struct RoomPlayerState: Decodable {
    let online: Bool
    let status: String
    let reason: String?

    var description: String {
        guard online else { return "Offline" }
        switch status {
        case "ready": return "Ready"
        case "loading": return "Loading video"
        case "buffering": return "Buffering"
        case "blocked":
            switch reason {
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
    let phase: String
    let share: ShareState
    let item: CatalogItem?
    let timeline: RoomTimeline
    let players: [String: RoomPlayerState]
    let messages: [ChatMessage]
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

struct RoomCommand: Encodable {
    let type: String
    var revision: Int? = nil
    var itemId: String? = nil
    var shareId: Int? = nil
    var generation: Int? = nil
    var status: String? = nil
    var reason: String? = nil
    var positionMs: Int? = nil
    var text: String? = nil
    var at: Double? = nil
    var signal: RoomMediaSignal? = nil
    var mediaGeneration: Int? = nil
}
