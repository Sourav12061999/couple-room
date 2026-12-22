import SwiftUI

/// Home is the room: the two of you, your seats, and what to watch tonight.
/// Whoever picks a service becomes the chooser.
struct LobbyView: View {
    let model: RoomModel
    let account: AccountModel
    @Binding var showChat: Bool
    let signIn: (ProviderConfig) -> Void
    /// Opens the cards: search films and series and start one for both of you.
    let pick: () -> Void
    /// Opens your streaming services.
    let connect: () -> Void

    var body: some View {
        GeometryReader { window in
            let wide = window.size.width >= 1_100
            let roomy = window.size.height >= 720
            VStack(spacing: 0) {
                header
                    .padding(.horizontal, wide ? 32 : 22)
                    .padding(.top, 14)
                GeometryReader { stage in
                    ScrollView {
                        VStack(spacing: roomy ? 34 : 22) {
                            hero(wide: wide, roomy: roomy)
                            if let partner = model.partner, !notes.isEmpty { notesCard(partner) }
                            choices(roomy: roomy)
                            RoomAlerts(model: model, also: account.error)
                            if model.solo, let current = account.account {
                                InvitePanel(model: account, account: current).frame(maxWidth: 620)
                            }
                        }
                        .frame(maxWidth: 1_060)
                        .padding(.horizontal, wide ? 44 : 28)
                        .padding(.vertical, roomy ? 28 : 14)
                        .frame(maxWidth: .infinity, minHeight: stage.size.height)
                    }
                    .scrollBounceBehavior(.basedOnSize)
                }
            }
        }
    }

    private var header: some View {
        HStack(spacing: 8) {
            Brand(lit: model.partnerOnline)
            Spacer(minLength: 16)
            Button("Services", action: connect)
                .buttonStyle(RoomButton(.quiet, compact: true))
                .help("Sign in to the services you pay for")
                .accessibilityHint("Your streaming services, and which of you has signed in")
            RoomTools(model: model, showChat: $showChat, labelled: true)
            AccountMenu(model: account)
        }
    }

    private var title: String {
        guard let partner = model.partner else { return "Your room" }
        return "\(model.me.firstName) & \(partner.firstName)"
    }

    private var presence: String {
        guard model.connected, model.snapshot != nil else { return model.status }
        guard let partner = model.partner else { return "A seat is saved for your partner" }
        return model.partnerOnline ? "\(partner.firstName) is here" : "\(partner.firstName) isn’t here yet"
    }

    /// "Blake’s time in Dubai: 9:08 PM", from the zone their device reports.
    private var partnerTime: String? {
        guard let partner = model.partner, let zone = model.partnerDevice?.device?.tz,
              let time = LocalTime.time(in: zone) else { return nil }
        let place = LocalTime.place(in: zone).map { " in \($0)" } ?? ""
        return "\(partner.firstName)’s time\(place): \(time)"
    }

    /// Notes your partner left while you were away.
    private var notes: [ChatMessage] {
        guard !model.partnerOnline, let partner = model.partner, model.unread > 0 else { return [] }
        return Array((model.snapshot?.messages ?? []).filter { $0.userId == partner.id }.suffix(model.unread))
    }

    private func hero(wide: Bool, roomy: Bool) -> some View {
        VStack(spacing: roomy ? 12 : 8) {
            Text(title)
                .font(RoomTheme.display(wide ? 64 : roomy ? 56 : 48))
                .lineLimit(1).minimumScaleFactor(0.6)
                .accessibilityAddTraits(.isHeader)
            Text(presence)
                .font(RoomTheme.text(16, weight: .medium))
                .foregroundStyle(model.partnerOnline ? RoomTheme.marquee : RoomTheme.mauve)
                .accessibilityAddTraits(.updatesFrequently)
            if let partnerTime {
                Text(partnerTime).font(RoomTheme.text(14)).foregroundStyle(RoomTheme.mauve)
            }
            SeatsPair(model: model, labelled: roomy)
                .padding(.top, roomy ? 10 : 4)
        }
    }

    private func notesCard(_ partner: RoomUser) -> some View {
        let count = notes.count
        return VStack(alignment: .leading, spacing: 6) {
            Text("\(count) \(count == 1 ? "note" : "notes") from \(partner.firstName)")
                .font(RoomTheme.text(15, weight: .semibold))
            ForEach(notes) { note in
                Text(note.text).font(RoomTheme.text(14)).foregroundStyle(RoomTheme.mauve).lineLimit(2)
            }
            Button("Reply") { showChat = true }.buttonStyle(RoomButton(primary: true, compact: true)).padding(.top, 4)
        }
        .padding(16)
        .frame(maxWidth: 520, alignment: .leading)
        .background(RoomTheme.velvet, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(RoomTheme.line) }
        .accessibilityElement(children: .contain)
    }

    private func choices(roomy: Bool) -> some View {
        let offered = model.lobbyServices
        let services = offered.filter { !$0.sample }
        let sample = offered.first { $0.sample }
        let ready = model.connected && model.snapshot != nil
        return VStack(spacing: roomy ? 20 : 14) {
            Text(model.partner == nil ? "What are you watching tonight?" : "What are we watching tonight?")
                .font(RoomTheme.display(roomy ? 32 : 27))
                .accessibilityAddTraits(.isHeader)
            Button(model.partner == nil ? "Pick something to watch" : "Pick a movie together", action: pick)
                .buttonStyle(RoomButton(primary: true))
                .disabled(!ready)
                .accessibilityHint("Search films and series, and start one for both of you")
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 16), count: max(1, min(4, services.count))), spacing: 16) {
                ForEach(services) { provider in
                    ServiceTicket(
                        provider: provider,
                        caption: model.partner == nil ? "Start watching" : "Choose together",
                        reason: model.availability(provider).reason,
                        ready: ready,
                        together: model.partnerOnline,
                        canSignIn: provider.plays(on: model.platform) && !model.connectedTo(provider.id),
                        stubNote: provider.account ? "Connected" : "Plays without signing in",
                        height: roomy ? 172 : 150,
                        open: { model.openService(provider.id) },
                        signIn: { signIn(provider) }
                    )
                }
            }
            HStack(spacing: 16) {
                if let sample {
                    SampleCard(provider: sample, reason: model.availability(sample).reason, ready: ready) {
                        model.openService(sample.id)
                    }
                }
                GamesCard()
            }
            .frame(maxWidth: sample == nil ? 520 : .infinity)
        }
    }
}

/// A service as a lit ticket: its name, a marquee line and glow in the
/// service's colour, and a stub with a private way to sign in.
private struct ServiceTicket: View {
    let provider: ProviderConfig
    let caption: String
    let reason: String?
    let ready: Bool
    let together: Bool
    let canSignIn: Bool
    /// What the stub says when there's nothing to sign in to. Mirrors
    /// LobbyScreen.tsx.
    let stubNote: String
    let height: CGFloat
    let open: () -> Void
    let signIn: () -> Void

    private let stub: CGFloat = 44

    var body: some View {
        let accent = Color(accentOf: provider)
        let available = ready && reason == nil
        ZStack(alignment: .bottom) {
            Button(action: open) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(provider.name)
                        .font(RoomTheme.display(height > 170 ? 32 : 28))
                        .foregroundStyle(available ? RoomTheme.moonlight : RoomTheme.mauve)
                        .lineLimit(1).minimumScaleFactor(0.7)
                    Text(reason ?? caption)
                        .font(RoomTheme.text(14, weight: reason == nil ? .regular : .medium))
                        .foregroundStyle(reason == nil ? RoomTheme.mauve : RoomTheme.ember)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 20)
                .padding(.top, 28)
                .padding(.bottom, stub + 10)
            }
            .buttonStyle(TicketStyle(accent: accent, stub: stub))
            .disabled(!available)
            .accessibilityLabel(provider.name)
            .accessibilityValue(reason ?? caption)
            .accessibilityHint(available ? "Opens \(provider.name) with you as the chooser" : "")

            HStack {
                if canSignIn {
                    Button("Sign in", action: signIn)
                        .buttonStyle(QuietLink())
                        .help("Sign in to \(provider.name) privately. Your partner never sees this.")
                        .accessibilityLabel("Sign in to \(provider.name)")
                } else {
                    Text(stubNote).font(RoomTheme.text(13)).foregroundStyle(RoomTheme.mauve)
                }
                Spacer()
                // Admit two.
                Rings(size: 11, lit: together).opacity(together ? 1 : 0.55)
            }
            .padding(.horizontal, 20)
            .frame(height: stub)
        }
        .frame(height: height)
    }
}

/// A ticket's outline: rounded corners and a notch on each side where the
/// stub tears off.
private struct TicketShape: Shape {
    let stub: CGFloat
    var corner: CGFloat = 18
    var notch: CGFloat = 8

    func path(in rect: CGRect) -> Path {
        let y = rect.maxY - stub
        var notches = Path()
        notches.addEllipse(in: CGRect(x: rect.minX - notch, y: y - notch, width: notch * 2, height: notch * 2))
        notches.addEllipse(in: CGRect(x: rect.maxX - notch, y: y - notch, width: notch * 2, height: notch * 2))
        return Path(roundedRect: rect, cornerRadius: corner, style: .continuous).subtracting(notches)
    }
}

private struct Perforation: Shape {
    let stub: CGFloat

    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: rect.minX + 14, y: rect.maxY - stub))
        path.addLine(to: CGPoint(x: rect.maxX - 14, y: rect.maxY - stub))
        return path
    }
}

private struct TicketStyle: ButtonStyle {
    let accent: Color
    let stub: CGFloat
    @Environment(\.isEnabled) private var enabled
    @Environment(\.isFocused) private var focused
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var hovering = false

    func makeBody(configuration: Configuration) -> some View {
        let shape = TicketShape(stub: stub)
        let lit = enabled && (hovering || focused || configuration.isPressed)
        return configuration.label
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .background {
                ZStack {
                    shape.fill(LinearGradient(colors: [RoomTheme.plush.opacity(0.7), RoomTheme.night.opacity(0.92)],
                                              startPoint: .top, endPoint: .bottom))
                    shape.fill(RadialGradient(colors: [accent.opacity(enabled ? (lit ? 0.46 : 0.3) : 0.07), accent.opacity(0)],
                                              center: .top, startRadius: 0, endRadius: 200))
                    Perforation(stub: stub)
                        .stroke(RoomTheme.mauve.opacity(0.28), style: StrokeStyle(lineWidth: 1, dash: [3, 5]))
                }
            }
            .overlay {
                shape.stroke(focused ? RoomTheme.marquee : accent.opacity(enabled ? (lit ? 0.7 : 0.38) : 0.14),
                             lineWidth: focused ? 2 : 1)
            }
            // The marquee: a lit line in the service's colour along the top.
            .overlay(alignment: .top) {
                Capsule()
                    .fill(accent.opacity(enabled ? 1 : 0.28))
                    .frame(height: 3)
                    .padding(.horizontal, 24)
                    .shadow(color: accent.opacity(enabled ? 0.95 : 0), radius: lit ? 12 : 7)
                    .offset(y: -1)
            }
            .shadow(color: accent.opacity(lit ? 0.28 : 0), radius: 26, y: 10)
            .contentShape(shape)
            .offset(y: lit && !reduceMotion ? -3 : 0)
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.985 : 1)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.18), value: lit)
            .onHover { hovering = $0 }
    }
}

/// A small text button in blush: quiet, but plainly a link.
private struct QuietLink: ButtonStyle {
    @Environment(\.isFocused) private var focused
    @State private var hovering = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(RoomTheme.text(13, weight: .medium))
            .foregroundStyle(RoomTheme.blush.opacity(configuration.isPressed ? 0.7 : 1))
            .underline(hovering || focused, color: RoomTheme.blush.opacity(0.6))
            .padding(.horizontal, 6).padding(.vertical, 4)
            .overlay { if focused { Capsule().strokeBorder(RoomTheme.marquee, lineWidth: 2) } }
            .padding(.horizontal, -6)
            .contentShape(Rectangle())
            .onHover { hovering = $0 }
    }
}

/// The sample: the whole flow without a subscription, quieter than the
/// services.
private struct SampleCard: View {
    let provider: ProviderConfig
    let reason: String?
    let ready: Bool
    let open: () -> Void

    var body: some View {
        let accent = Color(accentOf: provider)
        Button(action: open) {
            HStack(spacing: 14) {
                Capsule().fill(accent).frame(width: 3, height: 30).shadow(color: accent.opacity(0.8), radius: 6)
                VStack(alignment: .leading, spacing: 1) {
                    Text(provider.name).font(RoomTheme.display(24)).foregroundStyle(RoomTheme.moonlight)
                    Text(reason ?? "Try it without a subscription").font(RoomTheme.text(13))
                        .foregroundStyle(reason == nil ? RoomTheme.mauve : RoomTheme.ember)
                }
                Spacer(minLength: 8)
            }
            .padding(.horizontal, 18)
            .frame(maxWidth: .infinity, minHeight: 66)
        }
        .buttonStyle(QuietCard(accent: accent))
        .disabled(!ready || reason != nil)
        .accessibilityLabel(provider.name)
        .accessibilityValue(reason ?? "Try it without a subscription")
    }
}

/// Where games will go.
private struct GamesCard: View {
    var body: some View {
        HStack(spacing: 14) {
            Capsule().fill(RoomTheme.mauve.opacity(0.3)).frame(width: 3, height: 30)
            Text("Games for two").font(RoomTheme.display(24)).foregroundStyle(RoomTheme.mauve)
            Spacer(minLength: 8)
            Text("Coming soon")
                .font(RoomTheme.text(12, weight: .medium))
                .foregroundStyle(RoomTheme.mauve)
                .padding(.horizontal, 10).padding(.vertical, 4)
                .overlay { Capsule().strokeBorder(RoomTheme.mauve.opacity(0.35)) }
        }
        .padding(.horizontal, 18)
        .frame(maxWidth: .infinity, minHeight: 66)
        .background(RoomTheme.night.opacity(0.35), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 16, style: .continuous)
                .strokeBorder(RoomTheme.mauve.opacity(0.22), style: StrokeStyle(lineWidth: 1, dash: [4, 4]))
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Games for two, coming soon")
    }
}

private struct QuietCard: ButtonStyle {
    let accent: Color
    @Environment(\.isEnabled) private var enabled
    @Environment(\.isFocused) private var focused
    @State private var hovering = false

    func makeBody(configuration: Configuration) -> some View {
        let lit = enabled && (hovering || focused)
        configuration.label
            .background {
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .fill(RoomTheme.night.opacity(configuration.isPressed ? 0.7 : 0.45))
                    .overlay {
                        LinearGradient(colors: [accent.opacity(lit ? 0.16 : 0.08), .clear], startPoint: .leading, endPoint: .trailing)
                            .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                    }
            }
            .overlay {
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .strokeBorder(focused ? RoomTheme.marquee : accent.opacity(lit ? 0.45 : 0.22), lineWidth: focused ? 2 : 1)
            }
            .contentShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
            .opacity(enabled ? 1 : 0.5)
            .onHover { hovering = $0 }
    }
}
