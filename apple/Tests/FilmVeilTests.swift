import XCTest
@testable import RoomCore

/// Mirrors the veil tests in mobile/__tests__/core/browser.test.ts.
final class FilmVeilTests: XCTestCase {
    private let opening = FilmVeil.Page(watching: true, playerShown: false, pageShown: false, serviceDialog: false,
                                        signin: false, awayFromTitle: false, startsOnServicePlay: false, openingForMs: 0)

    func testCoversTheOpeningPageForEightSecondsAtMost() {
        XCTAssertTrue(FilmVeil.covers(opening))
        var page = opening
        page.openingForMs = 7_999
        XCTAssertTrue(FilmVeil.covers(page))
        page.openingForMs = 8_000
        XCTAssertFalse(FilmVeil.covers(page))
    }

    func testLiftsOnceThePlayerIsShownAlone() {
        var page = opening
        page.playerShown = true
        XCTAssertFalse(FilmVeil.covers(page))
    }

    func testLiftsWheneverThePersonIsNeededOnThePage() {
        for change in [\FilmVeil.Page.pageShown, \.serviceDialog, \.signin, \.awayFromTitle] {
            var page = opening
            page[keyPath: change] = true
            XCTAssertFalse(FilmVeil.covers(page))
        }
    }

    func testNeverWhileBrowsingOrWhereTheFilmStartsWithTheServicesOwnPlay() {
        var browsing = opening
        browsing.watching = false
        XCTAssertFalse(FilmVeil.covers(browsing))
        var prime = opening
        prime.startsOnServicePlay = true
        XCTAssertFalse(FilmVeil.covers(prime))
    }
}
