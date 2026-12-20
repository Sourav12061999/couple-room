import SwiftUI

/// Your streaming services: which you've signed in to, and which your
/// partner has. Signing in happens on each service's own page, in a private
/// browser only you can see. Mirrors ConnectScreen in
/// mobile/src/ui/ConnectScreen.tsx.
struct ConnectView: View {
    let model: RoomModel
    let back: () -> Void
    let signIn: (ProviderConfig) -> Void
    /// The service that was just signed in to, for the confirmation.
    let justConnected: String?

    var body: some View {
        let name = model.partner?.firstName
        let services = ProviderCatalog.bundled.servicesFor(model.platform).filter { !$0.sample }
        let done = services.first { $0.id == justConnected && model.connectedTo($0.id) }
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                HStack(spacing: 12) {
                    Button(action: back) { Image(systemName: "chevron.left") }
                        .buttonStyle(RoomToolButton(lit: false))
                        .help("Back to the room")
                        .accessibilityLabel("Back to the room")
                    Brand(lit: model.partnerOnline)
                    Spacer()
                }
                VStack(alignment: .leading, spacing: 8) {
                    Text("Your streaming services").font(RoomTheme.display(46)).accessibilityAddTraits(.isHeader)
                    Text("Sign in to the ones you pay for, on each service’s own page. Couple Room never sees your password.")
                        .font(RoomTheme.text(16)).foregroundStyle(RoomTheme.mauve)
                }
                VStack(spacing: 0) {
                    ForEach(Array(services.enumerated()), id: \.element.id) { index, provider in
                        if index > 0 { Divider().overlay(RoomTheme.line) }
                        row(provider, partnerName: name)
                    }
                }
                .padding(.horizontal, 18)
                .background(RoomTheme.velvet, in: RoundedRectangle(cornerRadius: 24, style: .continuous))
                .overlay { RoundedRectangle(cornerRadius: 24, style: .continuous).strokeBorder(RoomTheme.line) }
                if let done {
                    let both = name != nil && model.partnerConnectedTo(done.id) == true
                    Text("\(done.name) connected.\(both ? " You and \(name ?? "") can watch it together now." : "")")
                        .font(RoomTheme.text(15)).foregroundStyle(RoomTheme.moonlight)
                        .padding(16)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(RoomTheme.ok.opacity(0.1), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                        .overlay { RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(RoomTheme.ok.opacity(0.3)) }
                        .accessibilityAddTraits(.updatesFrequently)
                }
                RoomAlerts(model: model)
            }
            .frame(maxWidth: 720, alignment: .leading)
            .padding(.horizontal, 36)
            .padding(.vertical, 24)
            .frame(maxWidth: .infinity)
        }
    }

    private func row(_ provider: ProviderConfig, partnerName: String?) -> some View {
        let needsAccount = provider.account
        let mine = model.connectedTo(provider.id)
        let theirs = model.partnerConnectedTo(provider.id) == true
        let status = !needsAccount ? "No sign-in needed"
            : mine ? (provider.id == justConnected ? "Connected just now" : "Connected")
            : partnerName != nil && theirs ? "\(partnerName ?? "") has it" : "Not connected"
        let accent = Color(accentOf: provider)
        return HStack(spacing: 14) {
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .fill(accent.opacity(0.22))
                .overlay { RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(accent.opacity(0.5)) }
                .overlay { Text(String(provider.name.prefix(1))).font(RoomTheme.text(15, weight: .semibold)) }
                .frame(width: 44, height: 44)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(provider.name).font(RoomTheme.text(16, weight: .semibold))
                Text(status).font(RoomTheme.text(13)).foregroundStyle(mine || !needsAccount ? RoomTheme.ok : RoomTheme.mauve)
            }
            Spacer(minLength: 8)
            if needsAccount && mine {
                Image(systemName: "checkmark").foregroundStyle(RoomTheme.ok).accessibilityLabel("\(provider.name) is connected")
            } else if needsAccount {
                Button("Connect") { signIn(provider) }
                    .buttonStyle(RoomButton(partnerName != nil && theirs ? .primary : .secondary, compact: true))
                    .accessibilityLabel("Connect \(provider.name)")
            }
        }
        .frame(minHeight: 80)
        .accessibilityElement(children: .contain)
    }
}
