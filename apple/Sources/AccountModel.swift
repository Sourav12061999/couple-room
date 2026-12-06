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

    func restore() async {
        defer { restoring = false }
        if token == nil { token = SessionKeychain.read(api.base) }
        await refresh()
    }

    func sendCode(_ email: String) async {
        await perform {
            let cleaned = email.trimmingCharacters(in: .whitespacesAndNewlines)
            let reply: CodeResponse = try await api.request("v1/auth/code", method: "POST", body: ["email": cleaned])
            pendingEmail = cleaned
            #if DEBUG
            localCode = reply.debugCode
            #endif
        }
    }

    func changeEmail() {
        pendingEmail = nil
        localCode = nil
        error = nil
    }

    func confirmCode(_ code: String) async {
        guard let email = pendingEmail else { return }
        await perform {
            let signedIn: SignedIn = try await api.request("v1/auth/verify", method: "POST", body: ["email": email, "code": code])
            localCode = nil
            token = signedIn.token
            SessionKeychain.save(signedIn.token, server: api.base)
            pendingEmail = nil
            try await loadAccount(using: signedIn.token)
        }
    }

    func refresh() async {
        guard let token else { return }
        await perform { try await loadAccount(using: token) }
    }

    private func loadAccount(using token: String) async throws {
        let updated: Account = try await api.request("v1/account", token: token)
        account = updated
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
        SessionKeychain.remove(api.base)
    }

    func enterRoom() {
        guard let token, let account, let partner = account.partner, let pairId = account.pairId else { return }
        let defaults = UserDefaults.standard
        let device = defaults.string(forKey: "roomDevice") ?? UUID().uuidString
        defaults.set(device, forKey: "roomDevice")
        room = RoomModel(api: api, token: token, pairId: pairId, me: account.user, partner: partner, deviceId: device)
        room?.open()
    }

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
