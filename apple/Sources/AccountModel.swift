import Foundation
import Observation

@MainActor @Observable
final class AccountModel {
    private let api = WatchAPI.configured()
    private var token: String?
    private(set) var account: Account?
    private(set) var room: RoomModel?
    private(set) var pendingEmail: String?
    private(set) var localCode: String?
    private(set) var busy = false
    private(set) var restoring = true
    var error: String?
    @ObservationIgnored private var reconnecting = false
    @ObservationIgnored private let pending = PendingSignIn.standard()

    /// A sign-in is saved on this Mac. Until the account loads, the app waits
    /// for the connection instead of asking for the email again.
    var hasSession: Bool { token != nil }

    /// Home is the room: once the account loads, the app opens it.
    func restore() async {
        defer { restoring = false }
        if token == nil { token = SessionStorage.read(api.base) }
        guard token != nil else {
            // Closed while reading the code in a mail app: pick up where they were.
            pendingEmail = pending.email(server: api.base)
            return
        }
        await refresh()
        if account != nil { enterRoom() }
    }

    /// Tries again after a saved sign-in couldn't reach the server, such as a
    /// launch with no connection. It stays quiet and never signs anyone out for
    /// being offline; only the server saying the session ended does that.
    func reconnect() async {
        guard let token, account == nil, !busy, !reconnecting else { return }
        reconnecting = true
        defer { reconnecting = false }
        do {
            let loaded: Account = try await api.request("v1/account", token: token)
            guard self.token == token, account == nil else { return }
            account = loaded
            error = nil
            enterRoom()
        } catch let failure as URLError where failure.code == .userAuthenticationRequired {
            guard self.token == token else { return }
            removeSession()
            error = "Your sign-in session ended. Enter your email to continue."
        } catch {
            // Still offline; the next try will find out.
        }
    }

    /// Drops the sign-in on this Mac without asking the server, for when the
    /// server can't be reached and there is no other way out of waiting.
    func forgetSession() {
        removeSession()
        error = nil
    }

    func sendCode(_ email: String) async {
        await perform {
            let cleaned = email.trimmingCharacters(in: .whitespacesAndNewlines)
            let reply: CodeResponse = try await api.request("v1/auth/code", method: "POST", body: ["email": cleaned])
            pendingEmail = cleaned
            pending.save(email: cleaned, server: api.base)
            #if DEBUG
            localCode = reply.debugCode
            #endif
        }
    }

    func changeEmail() {
        pendingEmail = nil
        localCode = nil
        error = nil
        pending.clear(server: api.base)
    }

    func confirmCode(_ code: String) async {
        guard let email = pendingEmail else { return }
        await perform {
            let signedIn: SignedIn = try await api.request("v1/auth/verify", method: "POST", body: ["email": email, "code": code])
            localCode = nil
            token = signedIn.token
            SessionStorage.save(signedIn.token, server: api.base)
            pendingEmail = nil
            pending.clear(server: api.base)
            try await loadAccount(using: signedIn.token)
        }
        if account != nil { enterRoom() }
    }

    func refresh() async {
        guard let token else { return }
        await perform { try await loadAccount(using: token) }
    }

    /// A background check for invitations and a partner accepting, without
    /// the busy state or error messages that a manual refresh shows.
    func refreshQuietly() async {
        guard let token, !busy else { return }
        try? await loadAccount(using: token)
    }

    private func loadAccount(using token: String) async throws {
        let updated: Account = try await api.request("v1/account", token: token)
        account = updated
        if let current = room, current.pairId != updated.pairId { moveRoom(from: current) }
    }

    func invite(_ email: String) async {
        await accountMutation("v1/pair/invite", body: ["email": email])
    }

    func answer(_ invitation: Invitation, accept: Bool) async {
        await accountMutation(accept ? "v1/pair/accept" : "v1/pair/decline", body: ["id": invitation.id])
    }

    func unpair() async {
        await accountMutation("v1/pair", method: "DELETE")
    }

    private func accountMutation(_ path: String, method: String = "POST", body: [String: String]? = nil) async {
        guard let token else { return }
        await perform {
            let _: EmptyResponse = try await api.request(path, method: method, token: token, body: body)
            try await loadAccount(using: token)
        }
    }

    func signOut() async {
        guard let token else { return }
        await perform {
            let _: EmptyResponse = try await api.request("v1/auth/sign-out", method: "POST", token: token)
            removeSession()
        }
    }

    func deleteAccount() async {
        guard let token else { return }
        await perform {
            let _: EmptyResponse = try await api.request("v1/account", method: "DELETE", token: token)
            removeSession()
        }
    }

    private func removeSession() {
        room?.close()
        room = nil
        account = nil
        token = nil
        SessionStorage.remove(api.base)
    }

    /// Opens the shared room, or a room of your own before your partner joins.
    func enterRoom() {
        guard let token, let account, room == nil else { return }
        let defaults = UserDefaults.standard
        let device = defaults.string(forKey: "roomDevice") ?? UUID().uuidString
        defaults.set(device, forKey: "roomDevice")
        let paired = account.partner != nil && account.pairId != nil
        let opened = RoomModel(api: api, token: token, pairId: paired ? account.pairId : nil, me: account.user,
                               partner: paired ? account.partner : nil, deviceId: device)
        let move: () -> Void = { [weak self, weak opened] in
            guard let self, let opened else { return }
            moveRoom(from: opened)
        }
        opened.onPaired = move
        opened.onEnded = move
        room = opened
        opened.open()
    }

    /// The pair changed (your partner accepted, or one of you ended it):
    /// leave this room for the one that matches the account now.
    private func moveRoom(from current: RoomModel) {
        guard room === current else { return }
        current.close()
        room = nil
        Task {
            guard let token else { return }
            do {
                account = try await api.request("v1/account", token: token)
            } catch let failure as URLError where failure.code == .userAuthenticationRequired {
                removeSession()
                error = "Your sign-in session ended. Enter your email to continue."
                return
            } catch {
                // enterRoom below opens the room again; its socket retries.
            }
            if room == nil { enterRoom() }
        }
    }

    /// Not part of the room's interface any more (home is the room); kept so
    /// a share can be stopped cleanly before leaving.
    func leaveRoom() {
        guard let current = room else { return }
        Task {
            guard await current.prepareToLeave(), room === current else { return }
            current.close()
            room = nil
            await refresh()
        }
    }

    private func perform(_ action: () async throws -> Void) async {
        guard !busy else { return }
        busy = true
        error = nil
        defer { busy = false }
        do {
            try await action()
        } catch let failure as URLError where failure.code == .userAuthenticationRequired {
            if token != nil {
                removeSession()
                error = "Your sign-in session ended. Enter your email to continue."
            } else {
                error = "That code didn’t work. Check it or request a new code."
            }
        } catch {
            self.error = error.localizedDescription
        }
    }
}
