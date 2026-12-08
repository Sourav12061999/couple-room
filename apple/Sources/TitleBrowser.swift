import Foundation
import Observation

/// What the cards screen shows: the current page of titles for a search, a
/// service and a kind. Each change starts again from the first page; an
/// answer to an earlier question never replaces a later one. Mirrors
/// TitleBrowser in mobile/src/core/titles.ts.
@MainActor @Observable
final class TitleBrowser {
    private(set) var titles: [TitleCard] = []
    private(set) var query = ""
    private(set) var service: String?
    private(set) var kind: TitleKindFilter = .all
    private(set) var loading = false
    private(set) var loadingMore = false
    private(set) var error: String?
    /// Set once a first page has arrived, so an empty result can say so.
    private(set) var loaded = false

    @ObservationIgnored private var cursor: String?
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private let api: WatchAPI
    @ObservationIgnored private let token: String

    init(api: WatchAPI, token: String) {
        self.api = api
        self.token = token
    }

    var hasMore: Bool { cursor != nil }

    func setQuery(_ value: String) {
        guard value != query else { return }
        query = value
        Task { await load() }
    }

    func setService(_ value: String?) {
        guard value != service else { return }
        service = value
        Task { await load() }
    }

    func setKind(_ value: TitleKindFilter) {
        guard value != kind else { return }
        kind = value
        Task { await load() }
    }

    private func page(after cursor: String?) async throws -> TitlePage {
        try await api.request("v1/titles", query: TitleQuery.items(search: query, service: service, kind: kind, cursor: cursor), token: token)
    }

    /// The first page for the current search and filters.
    func load() async {
        generation += 1
        let mine = generation
        loading = true
        loadingMore = false
        error = nil
        defer { if mine == generation { loading = false } }
        do {
            let first = try await page(after: nil)
            guard mine == generation else { return }
            titles = first.titles
            cursor = first.nextCursor
            loaded = true
        } catch {
            guard mine == generation else { return }
            titles = []
            cursor = nil
            self.error = error.localizedDescription
        }
    }

    /// The next page, added after the titles already shown.
    func more() async {
        guard let next = cursor, !loading, !loadingMore else { return }
        let mine = generation
        loadingMore = true
        defer { if mine == generation { loadingMore = false } }
        do {
            let following = try await page(after: next)
            guard mine == generation else { return }
            let known = Set(titles.map(\.id))
            titles += following.titles.filter { !known.contains($0.id) }
            cursor = following.nextCursor
        } catch {
            guard mine == generation else { return }
            self.error = error.localizedDescription
        }
    }

    /// A title with its seasons and episodes.
    func detail(_ id: String) async throws -> TitleDetail {
        let envelope: TitleEnvelope = try await api.request("v1/titles/\(id)", token: token)
        return envelope.title
    }
}
