import XCTest
@testable import RoomCore

/// Mirrors mobile/__tests__/core/providers.test.ts, against the real
/// providers/providers.json.
final class ProvidersTests: XCTestCase {
    private static let catalog: ProviderCatalog = {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("providers/providers.json")
        return try! ProviderCatalog(contentsOf: file)
    }()

    private var catalog: ProviderCatalog { Self.catalog }
    private var youtube: ProviderConfig { catalog.provider("youtube")! }
    private var netflix: ProviderConfig { catalog.provider("netflix")! }
    private var prime: ProviderConfig { catalog.provider("prime")! }
    private var sample: ProviderConfig { catalog.provider("sample")! }

    private let onPhone = DeviceInfo(platform: "android", providers: ["youtube", "crunchyroll", "prime", "sample"])

    func testDecodesEveryService() {
        XCTAssertEqual(catalog.all.map(\.id), ["netflix", "youtube", "crunchyroll", "prime", "sample"])
        XCTAssertEqual(netflix.accentRGB, 0xE50914)
        XCTAssertTrue(prime.selectOnPlay)
        XCTAssertFalse(youtube.selectOnPlay)
        XCTAssertTrue(sample.sample)
        XCTAssertEqual(youtube.android?.home, "https://m.youtube.com/")
    }

    func testMatchWatchAcceptsTitlesOnTheServicesOwnHosts() {
        XCTAssertTrue(youtube.matchesWatch("https://m.youtube.com/watch?v=dQw4w9WgXcQ"))
        XCTAssertFalse(youtube.matchesWatch("https://www.youtube.com/"))
        XCTAssertFalse(youtube.matchesWatch("https://youtube.com.evil.example/watch?v=dQw4w9WgXcQ"))
        XCTAssertFalse(youtube.matchesWatch("http://www.youtube.com/watch?v=dQw4w9WgXcQ"))
        XCTAssertTrue(sample.matchesWatch("http://localhost:8787/sample/watch/sync-test"))
        XCTAssertEqual(netflix.watchKey("https://www.netflix.com/watch/80100172?trackId=1#x"), "80100172")
        XCTAssertNil(netflix.watchKey("not a url"))
        XCTAssertEqual(youtube.watchKey("https://www.youtube.com/watch?list=x&v=dQw4w9WgXcQ&t=42s"), "dQw4w9WgXcQ")
    }

    func testPrimeIgnoresRefSegmentsAndAcceptsAmazonDetailPages() {
        XCTAssertEqual(prime.watchKey("https://www.amazon.com/gp/video/detail/B0ABCDEFGH/ref=atv_hm"), "B0ABCDEFGH")
        XCTAssertEqual(prime.watchKey("https://www.primevideo.com/region/eu/detail/0ABCDEF/ref=x"), "0ABCDEF")
        XCTAssertNil(prime.watchKey("https://www.primevideo.com/"))
    }

    func testPrimeNamesItsSignInStepsAndOthersHaveNone() {
        XCTAssertEqual(prime.signin, ["^/ap/"])
        for provider in catalog.all where provider.id != "prime" {
            XCTAssertEqual(provider.signin, [], provider.id)
        }
    }

    /// Mirrors "prime titles named by their long amzn1 ids are accepted" in
    /// tests/providers.test.ts.
    func testPrimeTitlesNamedByTheirLongAmzn1IdsAreAccepted() {
        let id = "amzn1.dv.gti.8eb6c4a4-1c4c-4f8e-9c2b-3f1f2a7d9e01"
        XCTAssertEqual(prime.watchKey("https://www.primevideo.com/detail/\(id)/ref=atv_hm_hom_c_9zZ8D2_1_1"), id)
        XCTAssertEqual(prime.watchKey("https://www.primevideo.com/dp/\(id)?autoplay=0&ref_=atv_cf_strg_wb"), id)
        XCTAssertEqual(prime.watchKey("https://www.primevideo.com/region/eu/detail/\(id)"), id)
        XCTAssertNil(prime.watchKey("https://www.primevideo.com/detail/amzn1.evil/"))
    }

    func testServicesForLeavesNetflixOutOnAndroid() {
        XCTAssertEqual(catalog.servicesFor("android").map(\.id), ["youtube", "crunchyroll", "prime", "sample"])
        XCTAssertEqual(catalog.servicesFor("mac").map(\.id), ["netflix", "youtube", "crunchyroll", "prime", "sample"])
        XCTAssertEqual(catalog.servicesFor("ios").map(\.id), [])
    }

    func testLobbyShowsTheServicesTheServerOffersNetflixIncluded() {
        XCTAssertEqual(catalog.lobbyServices(nil).map(\.id), ["netflix", "youtube", "crunchyroll", "prime"])
        XCTAssertEqual(catalog.lobbyServices(["youtube", "sample", "netflix"]).map(\.id), ["netflix", "youtube", "sample"])
    }

    func testHomeURLUsesThePhoneSiteOnlyOnAndroidAndTheServerForTheSample() {
        XCTAssertEqual(youtube.homeURL(apiBase: "https://rooms.example", platform: "android"), "https://m.youtube.com/")
        XCTAssertEqual(youtube.homeURL(apiBase: "https://rooms.example", platform: "mac"), "https://www.youtube.com/")
        XCTAssertEqual(sample.homeURL(apiBase: "https://rooms.example/", platform: "mac"), "https://rooms.example/sample/")
        XCTAssertEqual(sample.homeURL(apiBase: "http://localhost:8787", platform: "android"), "http://localhost:8787/sample/")
    }

    func testAvailabilityExplainsDeviceLimitsOnEitherSide() {
        let blake = { (online: Bool, device: DeviceInfo?) in PartnerDevice(firstName: "Blake", online: online, device: device) }
        XCTAssertEqual(netflix.availability(on: "android", partner: blake(true, nil)), .unavailable("On Mac for now"))
        XCTAssertEqual(youtube.availability(on: "android", partner: blake(true, nil)), .available)
        XCTAssertEqual(youtube.availability(on: "ios", partner: nil), .unavailable("Not on this device yet"))
        XCTAssertEqual(netflix.availability(on: "mac", partner: blake(true, onPhone)), .unavailable("Not on Blake’s phone yet"))
        XCTAssertEqual(netflix.availability(on: "mac", partner: blake(false, onPhone)), .available)
        XCTAssertEqual(netflix.availability(on: "mac", partner: nil), .available)
        let oldMac = DeviceInfo(platform: "mac", providers: ["youtube"])
        XCTAssertEqual(prime.availability(on: "mac", partner: blake(true, oldMac)), .unavailable("Blake can’t play this yet"))
        XCTAssertEqual(netflix.availability(on: "mac", partner: blake(true, oldMac)).reason, "Blake can’t play this yet")
    }
}
