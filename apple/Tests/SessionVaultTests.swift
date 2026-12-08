import Foundation
import Testing
@testable import RoomCore

@Suite struct SessionVaultTests {
    private func vault() -> SessionVault {
        SessionVault(directory: FileManager.default.temporaryDirectory.appending(path: "vault-\(UUID().uuidString)", directoryHint: .isDirectory))
    }

    private let server = URL(string: "https://rooms.example")!

    @Test func keepsAndReadsTheTokenForAServer() {
        let vault = vault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        #expect(vault.read(server: server) == nil)
        #expect(vault.save("token-one", server: server))
        #expect(vault.read(server: server) == "token-one")
        // A new sign-in replaces the old one.
        #expect(vault.save("token-two", server: server))
        #expect(vault.read(server: server) == "token-two")
    }

    @Test func keepsServersApart() {
        let vault = vault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        let local = URL(string: "http://localhost:8787")!
        vault.save("hosted", server: server)
        vault.save("local", server: local)
        #expect(vault.read(server: server) == "hosted")
        #expect(vault.read(server: local) == "local")
        vault.remove(server: local)
        #expect(vault.read(server: local) == nil)
        #expect(vault.read(server: server) == "hosted")
    }

    @Test func theFileIsPrivateToTheUser() throws {
        let vault = vault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        vault.save("secret", server: server)
        let file = try #require(try FileManager.default.contentsOfDirectory(at: vault.directory, includingPropertiesForKeys: nil).first)
        let file0 = try FileManager.default.attributesOfItem(atPath: file.path)
        let folder = try FileManager.default.attributesOfItem(atPath: vault.directory.path)
        #expect((file0[.posixPermissions] as? Int) == 0o600)
        #expect((folder[.posixPermissions] as? Int) == 0o700)
    }

    @Test func aReleaseAfterAnUpdateStillFindsTheSavedSignIn() {
        // A new build is a new process over the same container: a fresh vault on the same folder.
        let vault = vault()
        defer { try? FileManager.default.removeItem(at: vault.directory) }
        vault.save("kept", server: server)
        #expect(SessionVault(directory: vault.directory).read(server: server) == "kept")
    }

    @Test func aFolderThatCannotBeWrittenReportsItAndSignsNoOneIn() {
        let vault = SessionVault(directory: URL(filePath: "/dev/null/never"))
        #expect(!vault.save("token", server: server))
        #expect(vault.read(server: server) == nil)
    }
}

@Suite struct PendingSignInTests {
    private let server = URL(string: "https://rooms.example")!

    private func pending() -> (PendingSignIn, UserDefaults, String) {
        let name = "pending-test-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        return (PendingSignIn(defaults: defaults), defaults, name)
    }

    @Test func bringsBackTheEmailWhileTheCodeIsStillGood() {
        let (pending, defaults, name) = pending()
        defer { defaults.removePersistentDomain(forName: name) }
        let sent = Date(timeIntervalSince1970: 1_000_000)
        pending.save(email: "alex@example.com", server: server, at: sent)
        #expect(pending.email(server: server, at: sent.addingTimeInterval(4 * 60)) == "alex@example.com")
    }

    @Test func forgetsAnEmailOnceItsCodeHasExpired() {
        let (pending, defaults, name) = pending()
        defer { defaults.removePersistentDomain(forName: name) }
        let sent = Date(timeIntervalSince1970: 1_000_000)
        pending.save(email: "alex@example.com", server: server, at: sent)
        #expect(pending.email(server: server, at: sent.addingTimeInterval(10 * 60 + 1)) == nil)
        #expect(pending.email(server: server, at: sent.addingTimeInterval(60)) == nil)
    }

    @Test func clearingRemovesIt() {
        let (pending, defaults, name) = pending()
        defer { defaults.removePersistentDomain(forName: name) }
        let sent = Date(timeIntervalSince1970: 1_000_000)
        pending.save(email: "alex@example.com", server: server, at: sent)
        pending.clear(server: server)
        #expect(pending.email(server: server, at: sent) == nil)
    }
}
