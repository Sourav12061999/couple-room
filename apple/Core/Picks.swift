import Foundation

// Picking what to watch together, and saying what you thought of it. Mirrors
// PickedTitle in worker/room-state.ts and mobile/src/core/protocol.ts.

/// A title one of you would watch, by its catalog id so a series can be
/// picked too. Picking the same one is a match.
struct PickedTitle: Codable, Equatable, Sendable, Identifiable {
    let id: String
    let title: String
    /// "movie" or "series".
    let kind: String
    let poster: String?
}

/// Who has picked a title.
enum PickState: Equatable, Sendable {
    case mine, theirs, both

    var isMine: Bool { self == .mine || self == .both }
    var isTheirs: Bool { self == .theirs || self == .both }
}

enum Picks {
    static func state(of id: String, mine: [PickedTitle], theirs: [PickedTitle]) -> PickState? {
        let me = mine.contains { $0.id == id }
        let them = theirs.contains { $0.id == id }
        switch (me, them) {
        case (true, true): return .both
        case (true, false): return .mine
        case (false, true): return .theirs
        case (false, false): return nil
        }
    }
}

/// What the "after the film" card says about the two ratings. Your partner's
/// stays hidden until you've rated, as the room keeps it.
enum RatingReveal {
    static func line(partnerName: String?, mine: Int, theirs: Int?, partnerRated: Bool) -> String? {
        guard let name = partnerName else { return nil }
        if mine == 0 {
            return partnerRated ? "\(name) has rated it. Rate it to see theirs." : "Rate it, and you’ll see \(name)’s once they have too."
        }
        if let theirs { return "\(name) gave it \(theirs) \(theirs == 1 ? "star" : "stars")" }
        return "You’ll see \(name)’s rating when they rate it."
    }
}
