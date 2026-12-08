import Foundation

// The title cards: films and series from the catalog the Worker serves
// (worker/titles.ts, which these types mirror; mobile/src/core/titles.ts is
// the Android twin). The catalog only says what exists and where it streams.
// Choosing a title hands its watch address to the room, and each of you plays
// it in your own browser, on your own account.

struct TitleService: Decodable, Equatable, Sendable {
    let provider: String
    /// "subscription" or "free".
    let kind: String
    /// Nil when the catalog has no address this room can open.
    let url: String?
}

struct TitleEpisode: Decodable, Equatable, Sendable, Identifiable {
    let number: Int
    let title: String
    let overview: String
    let services: [TitleService]

    var id: Int { number }
}

struct TitleSeason: Decodable, Equatable, Sendable, Identifiable {
    let number: Int
    let title: String
    let episodes: [TitleEpisode]

    var id: Int { number }
}

struct TitleCard: Decodable, Equatable, Sendable, Identifiable {
    let id: String
    /// "movie" or "series".
    let kind: String
    let title: String
    let year: Int?
    let overview: String
    /// 0 to 100, the average of ratings found online.
    let rating: Int?
    let genres: [String]
    let poster: String?
    let backdrop: String?
    let services: [TitleService]

    var isSeries: Bool { kind == "series" }
}

struct TitleDetail: Decodable, Equatable, Sendable {
    let card: TitleCard
    let runtimeMin: Int?
    let cast: [String]
    let seasons: [TitleSeason]

    private enum Extra: String, CodingKey { case runtimeMin, cast, seasons }

    init(from decoder: Decoder) throws {
        card = try TitleCard(from: decoder)
        let container = try decoder.container(keyedBy: Extra.self)
        runtimeMin = try container.decodeIfPresent(Int.self, forKey: .runtimeMin)
        cast = try container.decodeIfPresent([String].self, forKey: .cast) ?? []
        seasons = try container.decodeIfPresent([TitleSeason].self, forKey: .seasons) ?? []
    }
}

struct TitlePage: Decodable, Equatable, Sendable {
    let titles: [TitleCard]
    let nextCursor: String?
}

struct TitleEnvelope: Decodable, Sendable {
    let title: TitleDetail
}

enum TitleKindFilter: String, CaseIterable, Sendable {
    case all, movie, series

    var label: String {
        switch self {
        case .all: return "All"
        case .movie: return "Movies"
        case .series: return "Series"
        }
    }
}

enum TitleQuery {
    /// The query for a page of cards: only what narrows the search is sent.
    static func items(search: String, service: String?, kind: TitleKindFilter, cursor: String?) -> [URLQueryItem] {
        var items: [URLQueryItem] = []
        let words = search.trimmingCharacters(in: .whitespacesAndNewlines)
        if !words.isEmpty { items.append(URLQueryItem(name: "q", value: words)) }
        if let service, !service.isEmpty { items.append(URLQueryItem(name: "service", value: service)) }
        if kind != .all { items.append(URLQueryItem(name: "type", value: kind.rawValue)) }
        if let cursor, !cursor.isEmpty { items.append(URLQueryItem(name: "cursor", value: cursor)) }
        return items
    }

    /// The way to play a title that suits what the person asked for: their
    /// chosen service if it has the title, otherwise the first that can be
    /// opened.
    static func playable(_ services: [TitleService], preferring provider: String? = nil) -> TitleService? {
        let openable = services.filter { $0.url != nil }
        return openable.first { $0.provider == provider } ?? openable.first
    }
}
