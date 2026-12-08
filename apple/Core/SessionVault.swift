import Foundation

/// Where the Mac app keeps the sign-in token for a server.
///
/// The Mac app is signed ad hoc, so every release has its own code identity. A
/// Keychain item can only be read by the identity that made it, so after an
/// update the saved sign-in couldn't be read, and a new one couldn't replace it:
/// people were asked for their email again after every update. A file in the
/// app's own sandbox container belongs to the app's bundle, not to one build,
/// so the sign-in carries over. The container is readable only by this app and
/// the signed-in user, and the file is left out of backups.
struct SessionVault {
    let directory: URL

    /// The folder inside the app's container: `Application Support/CoupleRoom`.
    static func standard() -> SessionVault {
        let support = (try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true))
            ?? FileManager.default.temporaryDirectory
        return SessionVault(directory: support.appending(path: "CoupleRoom", directoryHint: .isDirectory))
    }

    private func file(for server: URL) -> URL {
        let name = server.absoluteString.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "server"
        return directory.appending(path: "session-\(name)")
    }

    func read(server: URL) -> String? {
        guard let data = try? Data(contentsOf: file(for: server)),
              let token = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
              !token.isEmpty else { return nil }
        return token
    }

    /// Returns whether the token was kept, so a caller can say so when it wasn't.
    @discardableResult
    func save(_ token: String, server: URL) -> Bool {
        let manager = FileManager.default
        do {
            try manager.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            var target = file(for: server)
            // Created private from the start, never readable by anyone else.
            guard manager.createFile(atPath: target.path, contents: Data(token.utf8), attributes: [.posixPermissions: 0o600]) else { return false }
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? target.setResourceValues(values)
            return true
        } catch {
            return false
        }
    }

    func remove(server: URL) {
        try? FileManager.default.removeItem(at: file(for: server))
    }
}

/// The email a sign-in code was sent to. A code lasts ten minutes, so if the
/// app is closed while someone reads it in their mail app, the code screen
/// comes back with the email already filled in instead of starting over.
struct PendingSignIn {
    static let lifetime: TimeInterval = 10 * 60

    let defaults: UserDefaults

    static func standard() -> PendingSignIn { PendingSignIn(defaults: .standard) }

    private func key(_ server: URL) -> String { "pendingSignIn:\(server.absoluteString)" }

    func save(email: String, server: URL, at now: Date = Date()) {
        defaults.set(["email": email, "at": now.timeIntervalSince1970], forKey: key(server))
    }

    func email(server: URL, at now: Date = Date()) -> String? {
        guard let saved = defaults.dictionary(forKey: key(server)),
              let email = saved["email"] as? String, let at = saved["at"] as? Double,
              now.timeIntervalSince1970 - at < Self.lifetime, now.timeIntervalSince1970 >= at else {
            clear(server: server)
            return nil
        }
        return email
    }

    func clear(server: URL) {
        defaults.removeObject(forKey: key(server))
    }
}
