import SwiftUI

/// The rings and the name, lit gold when you're both in the room.
struct Brand: View {
    var lit = false

    var body: some View {
        HStack(spacing: 4) {
            Rings(size: 22, lit: lit)
            Text("Couple Room").font(RoomTheme.text(15, weight: .medium)).foregroundStyle(RoomTheme.mauve)
        }
        .accessibilityElement(children: .combine)
    }
}

struct SignInView: View {
    let model: AccountModel
    @State private var email = ""
    @State private var code = ""

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                Brand()
                VStack(alignment: .leading, spacing: 12) {
                    Text(model.pendingEmail == nil ? "Save me a seat." : "Check your email")
                        .font(RoomTheme.display(model.pendingEmail == nil ? 60 : 50))
                        .accessibilityAddTraits(.isHeader)
                    Text(model.pendingEmail.map { "Enter the code sent to \($0)." }
                         ?? "A private movie room for the two of you. Sign in with your email to open yours.")
                        .font(RoomTheme.text(18)).foregroundStyle(RoomTheme.mauve)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let pending = model.pendingEmail {
                    VStack(alignment: .leading, spacing: 16) {
                        RoomTextField(label: "Six-digit code", text: $code, large: true, submit: verify)
                            .textContentType(.oneTimeCode)
                            #if os(iOS)
                            .keyboardType(.numberPad)
                            #endif
                        if let local = model.localCode {
                            RoomNotice(message: "Local test code \(local)", calm: true)
                        }
                        Button("Sign in", action: verify).buttonStyle(RoomButton(primary: true))
                            .disabled(code.trimmingCharacters(in: .whitespaces).count != 6 || model.busy)
                        HStack {
                            Button("Change email") { code = ""; model.changeEmail() }
                            Spacer()
                            Button("Send a new code") { Task { await model.sendCode(pending) } }
                        }
                        .buttonStyle(RoomButton(.quiet, compact: true))
                        .disabled(model.busy)
                    }
                } else {
                    VStack(alignment: .leading, spacing: 16) {
                        RoomTextField(label: "Email address", text: $email, submit: requestCode)
                            .textContentType(.emailAddress)
                            #if os(iOS)
                            .keyboardType(.emailAddress).textInputAutocapitalization(.never)
                            #endif
                            .autocorrectionDisabled()
                        Button("Send sign-in code", action: requestCode).buttonStyle(RoomButton(primary: true))
                            .disabled(!email.contains("@") || model.busy)
                    }
                }
                if let error = model.error { RoomNotice(message: error) }
                if model.busy { ProgressView().controlSize(.small).tint(RoomTheme.blush) }
            }
            .frame(maxWidth: 460, alignment: .leading)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 28)
            .padding(.vertical, 80)
        }
        .scrollBounceBehavior(.basedOnSize)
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

/// The account menu in the room's header: who you're signed in as, and the
/// pairing and account actions. Home is the room, so these live here.
struct AccountMenu: View {
    let model: AccountModel
    @State private var endPair = false
    @State private var delete = false

    var body: some View {
        if let account = model.account {
            Menu {
                Text("Signed in as \(account.user.email)")
                if let partner = account.partner {
                    Text("Paired with \(partner.email)")
                } else {
                    Button("Check for invitations") { Task { await model.refresh() } }
                }
                Divider()
                Button("Sign out") { Task { await model.signOut() } }
                if account.partner != nil { Button("End pairing", role: .destructive) { endPair = true } }
                Button("Delete account", role: .destructive) { delete = true }
            } label: {
                HStack(spacing: 6) {
                    Text("Account")
                    Image(systemName: "chevron.down").font(.system(size: 9, weight: .bold)).accessibilityHidden(true)
                }
            }
            .menuStyle(.button)
            .buttonStyle(RoomToolButton())
            .menuIndicator(.hidden)
            .fixedSize()
            .disabled(model.busy)
            .accessibilityLabel("Account")
            .confirmationDialog("End your pairing?", isPresented: $endPair) {
                Button("End pairing", role: .destructive) { Task { await model.unpair() } }
            } message: { Text("Your shared room will close for both of you.") }
            .confirmationDialog("Delete your account?", isPresented: $delete) {
                Button("Delete account", role: .destructive) { Task { await model.deleteAccount() } }
            } message: { Text("Your shared room and account access will end.") }
        }
    }
}

/// Invitations in and out, and the form to invite your partner. Shown in
/// the lobby of a room of your own. Mirrors mobile/src/ui/InvitePanel.tsx.
struct InvitePanel: View {
    let model: AccountModel
    let account: Account
    @State private var email = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            ForEach(account.invitations.filter { $0.direction == "incoming" }) { invitation in
                VStack(alignment: .leading, spacing: 12) {
                    Text("\(RoomUser(id: invitation.id, email: invitation.email).name) saved you a seat").font(RoomTheme.display(34))
                    Text("Accept to share a room with \(invitation.email).").font(RoomTheme.text(15)).foregroundStyle(RoomTheme.mauve)
                    HStack(spacing: 10) {
                        Button("Accept") { Task { await model.answer(invitation, accept: true) } }.buttonStyle(RoomButton(primary: true))
                        Button("Decline") { Task { await model.answer(invitation, accept: false) } }.buttonStyle(RoomButton(.quiet))
                    }.disabled(model.busy)
                }
                .padding(22)
                .frame(maxWidth: .infinity, alignment: .leading)
                .roomPanel()
                .overlay { RoundedRectangle(cornerRadius: 24).strokeBorder(RoomTheme.marquee.opacity(0.5)) }
                .shadow(color: RoomTheme.marquee.opacity(0.12), radius: 20)
            }
            VStack(alignment: .leading, spacing: 14) {
                Text("Invite your partner").font(RoomTheme.display(34)).accessibilityAddTraits(.isHeader)
                Text("Enter the email they’ll sign in with. Once they accept, you’ll both have the same room.")
                    .font(RoomTheme.text(15)).foregroundStyle(RoomTheme.mauve)
                    .fixedSize(horizontal: false, vertical: true)
                RoomTextField(label: "Partner’s email", text: $email, submit: invite)
                    #if os(iOS)
                    .keyboardType(.emailAddress).textInputAutocapitalization(.never)
                    #endif
                    .autocorrectionDisabled()
                Button("Send invitation", action: invite).buttonStyle(RoomButton(primary: true))
                    .disabled(!email.contains("@") || model.busy)
                ForEach(account.invitations.filter { $0.direction == "outgoing" }) { invitation in
                    HStack(spacing: 10) {
                        Circle().strokeBorder(RoomTheme.blush, lineWidth: 1.5).frame(width: 8, height: 8)
                        Text("Waiting for \(invitation.email) to accept").font(RoomTheme.text(15))
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .padding(22)
            .frame(maxWidth: .infinity, alignment: .leading)
            .roomPanel()
        }
    }

    private func invite() {
        guard email.contains("@") else { return }
        Task {
            await model.invite(email)
            if model.error == nil { email = "" }
        }
    }
}
