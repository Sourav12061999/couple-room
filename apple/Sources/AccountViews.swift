import SwiftUI

struct SignInView: View {
    let model: AccountModel
    @State private var email = ""
    @State private var code = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                Image(systemName: "rectangle.on.rectangle.angled")
                    .font(.system(size: 30, weight: .light)).foregroundStyle(RoomTheme.lilac)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 8) {
                    Text("Watch together").font(RoomTheme.title(44))
                    Text(model.pendingEmail.map { "Enter the code sent to \($0)." } ?? "Sign in with your email to open a private room for two.")
                        .font(RoomTheme.text(17)).foregroundStyle(RoomTheme.lavender)
                }
                if let pending = model.pendingEmail {
                    TextField("Six-digit code", text: $code)
                        .textContentType(.oneTimeCode)
                        .roomField().onSubmit { verify() }
                    if let local = model.localCode {
                        RoomNotice(message: "Local test code \(local)")
                    }
                    Button("Sign in", action: verify).buttonStyle(RoomButton(primary: true))
                        .disabled(code.count != 6 || model.busy)
                    HStack {
                        Button("Change email") { code = ""; model.changeEmail() }
                        Spacer()
                        Button("Send a new code") { Task { await model.sendCode(pending) } }
                    }.font(RoomTheme.text(14)).disabled(model.busy)
                } else {
                    TextField("Email address", text: $email)
                        .textContentType(.emailAddress)
                        #if os(iOS)
                        .keyboardType(.emailAddress).textInputAutocapitalization(.never)
                        #endif
                        .autocorrectionDisabled().roomField().onSubmit { requestCode() }
                    Button("Send sign-in code", action: requestCode).buttonStyle(RoomButton(primary: true))
                        .disabled(!email.contains("@") || model.busy)
                }
                if let error = model.error { RoomNotice(message: error) }
                if model.busy { ProgressView().controlSize(.small) }
            }
            .padding(30).frame(maxWidth: 495).roomPanel()
            .frame(maxWidth: .infinity).padding(.horizontal, 24).padding(.vertical, 72)
        }
    }

    private func requestCode() {
        guard email.contains("@") else { return }
        Task { await model.sendCode(email) }
    }

    private func verify() {
        let cleaned = code.trimmingCharacters(in: .whitespacesAndNewlines)
        guard cleaned.count == 6 else { return }
        Task { await model.confirmCode(cleaned) }
    }
}

struct PartnerView: View {
    let model: AccountModel
    let account: Account
    @State private var email = ""
    @State private var endPair = false
    @State private var delete = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 5) {
                        Text("Your room").font(RoomTheme.title(42))
                        Text(account.user.email).font(RoomTheme.text(15)).foregroundStyle(RoomTheme.lavender)
                    }
                    Spacer()
                    Menu {
                        Button("Sign out") { Task { await model.signOut() } }
                        if account.partner != nil { Button("End pairing", role: .destructive) { endPair = true } }
                        Button("Delete account", role: .destructive) { delete = true }
                    } label: {
                        Label("Account", systemImage: "person.crop.circle")
                    }.disabled(model.busy)
                }
                if let partner = account.partner {
                    VStack(alignment: .leading, spacing: 12) {
                        Text(partner.name).font(RoomTheme.title(26))
                        Text(partner.email).font(RoomTheme.text()).foregroundStyle(RoomTheme.lavender)
                        Button("Enter watch room", action: model.enterRoom).buttonStyle(RoomButton(primary: true))
                    }.padding(20).frame(maxWidth: .infinity, alignment: .leading).roomPanel()
                } else {
                    VStack(alignment: .leading, spacing: 12) {
                        Text("Invite your partner").font(RoomTheme.title(25))
                        Text("They can accept after signing in with the email you enter.")
                            .font(RoomTheme.text()).foregroundStyle(RoomTheme.lavender)
                        TextField("Partner’s email", text: $email)
                            #if os(iOS)
                            .keyboardType(.emailAddress).textInputAutocapitalization(.never)
                            #endif
                            .autocorrectionDisabled().roomField()
                        Button("Send invitation") {
                            Task { await model.invite(email); if model.error == nil { email = "" } }
                        }.buttonStyle(RoomButton(primary: true)).disabled(!email.contains("@") || model.busy)
                    }.padding(20).roomPanel()
                }
                ForEach(account.invitations) { invitation in
                    VStack(alignment: .leading, spacing: 8) {
                        Text(invitation.direction == "incoming" ? "Invitation from \(invitation.email)" : "Waiting for \(invitation.email)")
                            .font(RoomTheme.text())
                        if invitation.direction == "incoming" {
                            HStack {
                                Button("Accept") { Task { await model.answer(invitation, accept: true) } }.buttonStyle(RoomButton(primary: true))
                                Button("Decline") { Task { await model.answer(invitation, accept: false) } }.buttonStyle(RoomButton())
                            }.disabled(model.busy)
                        }
                    }.frame(maxWidth: .infinity, alignment: .leading).padding(16).roomPanel()
                }
                Button("Refresh invitations") { Task { await model.refresh() } }.font(RoomTheme.text(15)).disabled(model.busy)
                if let message = model.error { RoomNotice(message: message) }
            }
            .frame(maxWidth: 620).frame(maxWidth: .infinity).padding(30)
        }
        .confirmationDialog("End your pairing?", isPresented: $endPair) {
            Button("End pairing", role: .destructive) { Task { await model.unpair() } }
        } message: { Text("Your shared room will close for both of you.") }
        .confirmationDialog("Delete your account?", isPresented: $delete) {
            Button("Delete account", role: .destructive) { Task { await model.deleteAccount() } }
        } message: { Text("Your shared room and account access will end.") }
    }
}
