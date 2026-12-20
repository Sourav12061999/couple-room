import Foundation

/// One streaming service from providers/providers.json, the single list the
/// Worker, the Android app and this app share. Mirrors
/// mobile/src/core/providers.ts.
struct ProviderConfig: Decodable, Identifiable, Equatable, Sendable {
    struct Android: Decodable, Equatable, Sendable {
        let userAgent: String?
        let home: String?
    }

    let id: String
    let name: String
    /// "#RRGGBB". Only ever drawn as a glow or an accent line, never a logo.
    let accent: String
    /// An absolute https address, or a path on the room server ("/sample/").
    let home: String
    /// The service's hosts; any subdomain of one counts.
    let hosts: [String]
    /// Regular expression sources tested against pathname + search. The first
    /// capture group is the title's id.
    let watch: [String]
    /// Sign-in steps beyond the usual login addresses, as path patterns
    /// (Prime Video's "/ap/" pages). Empty when the service has none.
    let signin: [String]
    let platforms: [String]
    let android: Android?
    /// The address doesn't change when a title starts (Prime Video), so only a
    /// feature-length video counts as the choice.
    let selectOnPlay: Bool
    /// The room server's own sample film.
    let sample: Bool
    /// False when it plays without signing in (YouTube, the sample), so it is
    /// always connected.
    let account: Bool

    private enum CodingKeys: String, CodingKey {
        case id, name, accent, home, hosts, watch, signin, platforms, android, selectOnPlay, sample, account
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        id = try container.decode(String.self, forKey: .id)
        name = try container.decode(String.self, forKey: .name)
        accent = try container.decode(String.self, forKey: .accent)
        home = try container.decode(String.self, forKey: .home)
        hosts = try container.decode([String].self, forKey: .hosts)
        watch = try container.decode([String].self, forKey: .watch)
        signin = try container.decodeIfPresent([String].self, forKey: .signin) ?? []
        platforms = try container.decode([String].self, forKey: .platforms)
        android = try container.decodeIfPresent(Android.self, forKey: .android)
        selectOnPlay = try container.decodeIfPresent(Bool.self, forKey: .selectOnPlay) ?? false
        sample = try container.decodeIfPresent(Bool.self, forKey: .sample) ?? false
        account = try container.decodeIfPresent(Bool.self, forKey: .account) ?? true
    }

    /// The accent as 0xRRGGBB, for a colour.
    var accentRGB: UInt32 {
        UInt32(accent.trimmingCharacters(in: CharacterSet(charactersIn: "#")), radix: 16) ?? 0xE9C98F
    }

    var macOnly: Bool { platforms == ["mac"] }

    func plays(on platform: String) -> Bool { platforms.contains(platform) }

    /// The title's id on the service (the first capture of its watch
    /// pattern), or nil when the address isn't a title. The sample lives on
    /// the room server, so only its path is checked.
    func watchKey(_ url: String) -> String? {
        guard let parts = URLComponents(string: url), let scheme = parts.scheme?.lowercased(),
              let host = parts.host?.lowercased(), !host.isEmpty else { return nil }
        if !sample && (scheme != "https" || !Self.onHost(host, hosts)) { return nil }
        let path = parts.percentEncodedPath.split(separator: "/", omittingEmptySubsequences: false)
            .filter { !$0.hasPrefix("ref=") }
            .joined(separator: "/")
        let query = parts.percentEncodedQuery.map { $0.isEmpty ? "" : "?\($0)" } ?? ""
        let subject = path + query
        let range = NSRange(subject.startIndex..., in: subject)
        for pattern in watch {
            guard let expression = try? NSRegularExpression(pattern: pattern),
                  let match = expression.firstMatch(in: subject, range: range), match.numberOfRanges > 1,
                  let capture = Range(match.range(at: 1), in: subject) else { continue }
            let key = String(subject[capture])
            if !key.isEmpty { return key }
        }
        return nil
    }

    func matchesWatch(_ url: String) -> Bool { watchKey(url) != nil }

    /// Where browsing starts. The phone site is Android's alone.
    func homeURL(apiBase: String, platform: String) -> String {
        let start = platform == "android" ? android?.home ?? home : home
        guard start.hasPrefix("/") else { return start }
        var base = apiBase
        while base.hasSuffix("/") { base.removeLast() }
        return base + start
    }

    /// Whether this service can be opened for both of you right now, and if
    /// not, the short reason its card shows.
    func availability(on platform: String, partner: PartnerDevice?) -> Availability {
        guard plays(on: platform) else { return .unavailable(macOnly ? "On Mac for now" : "Not on this device yet") }
        guard let partner, partner.online, let device = partner.device, !device.providers.contains(id) else { return .available }
        return .unavailable(macOnly && device.platform != "mac" ? "Not on \(partner.firstName)’s phone yet" : "\(partner.firstName) can’t play this yet")
    }

    private static func onHost(_ hostname: String, _ hosts: [String]) -> Bool {
        hosts.contains { hostname == $0 || hostname.hasSuffix(".\($0)") }
    }
}

/// What a member's device can play, as the room reports it.
struct DeviceInfo: Codable, Equatable, Sendable {
    let platform: String
    let providers: [String]
    /// The services its owner has signed in to. Nil from an app that doesn't say.
    let connected: [String]?
    /// Where they are, as an IANA time zone.
    let tz: String?

    init(platform: String, providers: [String], connected: [String]? = nil, tz: String? = nil) {
        self.platform = platform
        self.providers = providers
        self.connected = connected
        self.tz = tz
    }
}

/// Your partner as the lobby sees them, for `availability`.
struct PartnerDevice: Equatable, Sendable {
    let firstName: String
    let online: Bool
    let device: DeviceInfo?
}

enum Availability: Equatable, Sendable {
    case available
    case unavailable(String)

    var reason: String? {
        if case .unavailable(let reason) = self { return reason }
        return nil
    }
}

/// The bundled provider list, and the questions the app asks of it.
struct ProviderCatalog: Sendable {
    let all: [ProviderConfig]

    init(_ providers: [ProviderConfig]) {
        all = providers
    }

    init(contentsOf url: URL) throws {
        struct File: Decodable { let providers: [ProviderConfig] }
        all = try JSONDecoder().decode(File.self, from: Data(contentsOf: url)).providers
    }

    /// providers/providers.json, bundled with the app.
    static let bundled: ProviderCatalog = {
        guard let url = Bundle.main.url(forResource: "providers", withExtension: "json"),
              let catalog = try? ProviderCatalog(contentsOf: url) else { return ProviderCatalog([]) }
        return catalog
    }()

    func provider(_ id: String?) -> ProviderConfig? {
        all.first { $0.id == id }
    }

    /// The services this kind of device can play.
    func servicesFor(_ platform: String) -> [ProviderConfig] {
        all.filter { $0.plays(on: platform) }
    }

    /// The lobby's cards: every service the server offers, in the bundled
    /// order, including ones this device can't play (they explain why).
    /// Before the server answers, the real services show.
    func lobbyServices(_ enabled: [String]?) -> [ProviderConfig] {
        all.filter { provider in enabled.map { $0.contains(provider.id) } ?? !provider.sample }
    }
}
