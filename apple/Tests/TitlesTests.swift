import XCTest
@testable import RoomCore

/// Mirrors mobile/__tests__/core/titles.test.ts, against the shape
/// worker/titles.ts sends.
final class TitlesTests: XCTestCase {
    private func decode<Value: Decodable>(_ json: String, as type: Value.Type = Value.self) throws -> Value {
        try JSONDecoder().decode(Value.self, from: Data(json.utf8))
    }

    func testDecodesAPageOfCards() throws {
        let page: TitlePage = try decode("""
        {"titles":[{"id":"155","kind":"movie","title":"Monsoon Letters","year":2019,"overview":"A letter.","rating":82,
          "genres":["Drama"],"poster":"https://img.example.com/p.jpg","backdrop":null,
          "services":[{"provider":"netflix","kind":"subscription","url":"https://www.netflix.com/watch/80057281"}]}],
         "nextCursor":"abc"}
        """)
        XCTAssertEqual(page.nextCursor, "abc")
        let card = try XCTUnwrap(page.titles.first)
        XCTAssertEqual(card.title, "Monsoon Letters")
        XCTAssertEqual(card.year, 2019)
        XCTAssertFalse(card.isSeries)
        XCTAssertNil(card.backdrop)
        XCTAssertEqual(card.services.first?.url, "https://www.netflix.com/watch/80057281")
    }

    func testDecodesASeriesWithItsSeasonsAndEpisodes() throws {
        let envelope: TitleEnvelope = try decode("""
        {"title":{"id":"tv/87108","kind":"series","title":"Letters","year":2021,"overview":"","rating":null,"genres":[],
          "poster":null,"backdrop":null,"services":[{"provider":"sample","kind":"free","url":null}],
          "runtimeMin":null,"cast":["A","B"],
          "seasons":[{"number":1,"title":"Season 1","episodes":[
            {"number":1,"title":"Pilot","overview":"","services":[{"provider":"sample","kind":"free","url":"https://rooms.example/sample/watch/letters-1x01"}]},
            {"number":2,"title":"The letter","overview":"x","services":[]}]}]}}
        """)
        let detail = envelope.title
        XCTAssertTrue(detail.card.isSeries)
        XCTAssertEqual(detail.cast, ["A", "B"])
        XCTAssertEqual(detail.seasons.map(\.episodes.count), [2])
        XCTAssertEqual(detail.seasons[0].episodes[1].title, "The letter")
        XCTAssertNil(detail.card.services.first?.url)
        XCTAssertNil(detail.runtimeMin)
    }

    func testAMovieWithoutSeasonsStillDecodes() throws {
        let envelope: TitleEnvelope = try decode("""
        {"title":{"id":"1","kind":"movie","title":"A","year":null,"overview":"","rating":null,"genres":[],"poster":null,"backdrop":null,
          "services":[],"runtimeMin":96}}
        """)
        XCTAssertEqual(envelope.title.runtimeMin, 96)
        XCTAssertEqual(envelope.title.seasons, [])
    }

    func testOnlyWhatNarrowsTheSearchIsSent() {
        XCTAssertEqual(TitleQuery.items(search: "  ", service: nil, kind: .all, cursor: nil), [])
        XCTAssertEqual(
            TitleQuery.items(search: " monsoon letters ", service: "netflix", kind: .series, cursor: "c1")
                .map { "\($0.name)=\($0.value ?? "")" },
            ["q=monsoon letters", "service=netflix", "type=series", "cursor=c1"])
        XCTAssertEqual(TitleQuery.items(search: "", service: "", kind: .movie, cursor: "").map(\.name), ["type"])
    }

    func testPrefersTheServiceAskedForButOnlyOneThatCanBeOpened() {
        let services = [
            TitleService(provider: "prime", kind: "subscription", url: nil),
            TitleService(provider: "netflix", kind: "subscription", url: "https://www.netflix.com/watch/1"),
            TitleService(provider: "crunchyroll", kind: "subscription", url: "https://www.crunchyroll.com/watch/GRX"),
        ]
        XCTAssertEqual(TitleQuery.playable(services, preferring: "crunchyroll")?.provider, "crunchyroll")
        XCTAssertEqual(TitleQuery.playable(services, preferring: "prime")?.provider, "netflix")
        XCTAssertEqual(TitleQuery.playable(services)?.provider, "netflix")
        XCTAssertNil(TitleQuery.playable([services[0]]))
    }
}
