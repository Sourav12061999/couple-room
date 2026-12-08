import Foundation
import Security

struct ServiceError: LocalizedError, Decodable {
    let error: String
    var errorDescription: String? { error }
}

struct CodeResponse: Decodable {
    let sent: Bool
    let debugCode: String?
}

struct SignedIn: Decodable {
    let token: String
    let user: RoomUser
}

struct RelayResponse: Decodable {
    let iceServers: [RoomIceServer]
}

struct EmptyResponse: Decodable {}

struct WatchAPI {
    let base: URL

    static func configured() -> WatchAPI {
        let configured = Bundle.main.object(forInfoDictionaryKey: "CoupleAPIURL") as? String
        let safeFallback = URL(string: "https://couple-room.example.invalid")!
        guard let value = configured, let url = URL(string: value), url.host != nil else { return WatchAPI(base: safeFallback) }
        #if DEBUG
        if url.scheme == "http", ["localhost", "127.0.0.1", "::1"].contains(url.host ?? "") { return WatchAPI(base: url) }
        #endif
        return WatchAPI(base: url.scheme == "https" ? url : safeFallback)
    }

    func url(_ path: String, query: [URLQueryItem] = []) -> URL {
        let address = base.appending(path: path.trimmingCharacters(in: CharacterSet(charactersIn: "/")))
        guard !query.isEmpty, var parts = URLComponents(url: address, resolvingAgainstBaseURL: false) else { return address }
        parts.queryItems = query
        return parts.url ?? address
    }

    func request<Value: Decodable>(_ path: String, query: [URLQueryItem] = [], method: String = "GET", token: String? = nil, body: [String: String]? = nil) async throws -> Value {
        var request = URLRequest(url: url(path, query: query), timeoutInterval: 15)
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let token { request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization") }
        if let body {
            request.httpBody = try JSONEncoder().encode(body)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let (data, response) = try await URLSession.shared.data(for: request)
        guard let status = (response as? HTTPURLResponse)?.statusCode else { throw URLError(.badServerResponse) }
        guard (200..<300).contains(status) else {
            if status == 401 { throw URLError(.userAuthenticationRequired) }
            throw (try? JSONDecoder().decode(ServiceError.self, from: data)) ?? ServiceError(error: "The service is unavailable. Try again.")
        }
        if data.isEmpty, let empty = EmptyResponse() as? Value { return empty }
        return try JSONDecoder().decode(Value.self, from: data)
    }

    func roomSocket(token: String, device: String, instance: String, takeover: Bool) -> URLSessionWebSocketTask {
        var components = URLComponents(url: url("v1/room"), resolvingAgainstBaseURL: false)!
        components.scheme = base.scheme == "https" ? "wss" : "ws"
        // v names the room protocol; the server tells older apps to update.
        components.queryItems = [URLQueryItem(name: "v", value: "2"), URLQueryItem(name: "deviceId", value: device),
                                 URLQueryItem(name: "instanceId", value: instance)]
        if takeover { components.queryItems?.append(URLQueryItem(name: "takeover", value: "1")) }
        var request = URLRequest(url: components.url!, timeoutInterval: 15)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        return URLSession.shared.webSocketTask(with: request)
    }
}

/// The saved sign-in. On a Mac it lives in the app's own container (see
/// SessionVault for why the Keychain isn't used there); elsewhere it is in the
/// Keychain.
enum SessionStorage {
    #if os(macOS)
    static func read(_ server: URL) -> String? { SessionVault.standard().read(server: server) }
    static func save(_ token: String, server: URL) { SessionVault.standard().save(token, server: server) }
    static func remove(_ server: URL) { SessionVault.standard().remove(server: server) }
    #else
    private static func query(_ server: URL) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "dev.coupleroom.session",
         kSecAttrAccount as String: server.absoluteString]
    }

    static func read(_ server: URL) -> String? {
        var lookup = query(server)
        lookup[kSecReturnData as String] = true
        lookup[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        guard SecItemCopyMatching(lookup as CFDictionary, &value) == errSecSuccess, let data = value as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    static func save(_ token: String, server: URL) {
        let lookup = query(server)
        let data = Data(token.utf8)
        if SecItemUpdate(lookup as CFDictionary, [kSecValueData as String: data] as CFDictionary) == errSecItemNotFound {
            var item = lookup
            item[kSecValueData as String] = data
            SecItemAdd(item as CFDictionary, nil)
        }
    }

    static func remove(_ server: URL) {
        SecItemDelete(query(server) as CFDictionary)
    }
    #endif
}
