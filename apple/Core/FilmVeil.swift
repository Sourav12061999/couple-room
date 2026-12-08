import Foundation

/// While the film opens, the service's page is covered, so it doesn't flash
/// up before the player bridge shows the player alone. Mirrors veiled() in
/// mobile/src/core/browser.ts.
enum FilmVeil {
    static let maximumMs = 8_000.0

    struct Page: Equatable {
        var watching: Bool
        var playerShown: Bool
        var pageShown: Bool
        var serviceDialog: Bool
        var signin: Bool
        var awayFromTitle: Bool
        var startsOnServicePlay: Bool
        var openingForMs: Double
    }

    static func covers(_ page: Page) -> Bool {
        page.watching && !page.playerShown && !page.pageShown && !page.serviceDialog && !page.signin
            && !page.awayFromTitle && !page.startsOnServicePlay && page.openingForMs < maximumMs
    }
}
