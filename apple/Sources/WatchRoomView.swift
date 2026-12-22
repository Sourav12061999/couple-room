import SwiftUI

/// The room, routed by phase: the lobby, one of you choosing on a service,
/// the share stopping, and watching. Chat docks on the trailing edge.
struct WatchRoomView: View {
    let model: RoomModel
    let account: AccountModel
    @State private var showChat = false
    @State private var signingIn: ProviderConfig?
    /// The cards, opened from the lobby.
    @State private var picking = false
    /// Your streaming services, opened from the lobby or the cards, and the
    /// one you just signed in to.
    @State private var connecting = false
    @State private var justConnected: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        HStack(spacing: 0) {
            stage
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            if showChat && !model.solo {
                RoomChat(model: model) { showChat = false }
                    .frame(width: 310)
                    .transition(reduceMotion ? .opacity : .move(edge: .trailing).combined(with: .opacity))
            }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.22), value: showChat)
        .overlay { RoomToasts(model: model) { showChat = true } }
        .onChange(of: showChat && !model.solo, initial: true) { _, open in model.setChatVisible(open) }
        // Choosing a title takes the room out of the lobby, and the cards with it.
        .onChange(of: model.snapshot?.phase) { _, phase in if phase != nil && phase != "lobby" { picking = false; connecting = false } }
        .sheet(item: $signingIn) { provider in
            // The sheet is never shared: a share that runs meanwhile is hidden.
            SignInSheet(provider: provider, partnerName: model.partner?.firstName, apiBase: model.apiBase) {
                model.setServiceConnected(provider.id, true)
                justConnected = provider.id
            }
                .onAppear { model.setPrivateBrowsing(true) }
                .onDisappear { model.setPrivateBrowsing(false) }
        }
        // In a room of your own, keep an eye out for invitations and acceptance.
        .task(id: model.solo) {
            guard model.solo else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(8))
                await account.refreshQuietly()
            }
        }
    }

    @ViewBuilder private var stage: some View {
        switch model.snapshot?.phase {
        case "browsing": ServiceStage(model: model, showChat: $showChat)
        case "closingShare": ClosingShareStage(model: model)
        case "playback": WatchStage(model: model, showChat: $showChat)
        default:
            if connecting {
                ConnectView(model: model, back: { connecting = false }, signIn: { signingIn = $0 }, justConnected: justConnected)
            } else if picking {
                TitlesView(model: model, back: { picking = false }, connect: { connecting = true })
            } else {
                LobbyView(model: model, account: account, showChat: $showChat, signIn: { signingIn = $0 },
                          pick: { picking = true }, connect: { connecting = true })
            }
        }
    }
}

/// Mic and chat, in every bar of the room. Labelled in the lobby's header,
/// icons alone in the slimmer bars.
struct RoomTools: View {
    let model: RoomModel
    @Binding var showChat: Bool
    var labelled = false

    var body: some View {
        if model.partner != nil {
            HStack(spacing: 8) {
                Button { model.toggleMicrophone() } label: {
                    Label("Mic", systemImage: model.microphone ? "mic.fill" : "mic.slash")
                }
                .buttonStyle(RoomToolButton(lit: model.microphone))
                .disabled(!model.partnerOnline)
                .help(model.microphone ? "Mute your mic" : "Turn on your mic")
                .accessibilityLabel(model.microphone ? "Mute your mic" : "Turn on your mic")
                Button { model.sendHeart() } label: {
                    Label("Heart", systemImage: "heart")
                }
                .buttonStyle(RoomToolButton(lit: false))
                .disabled(!model.partnerOnline)
                .help("Send \(model.partner?.firstName ?? "your partner") a heart")
                .accessibilityLabel("Send \(model.partner?.firstName ?? "your partner") a heart")
                Button { showChat.toggle() } label: {
                    Label("Chat", systemImage: "bubble.left.and.bubble.right")
                }
                .buttonStyle(RoomToolButton(lit: showChat))
                .overlay(alignment: .topTrailing) {
                    if model.unread > 0 && !showChat {
                        Text(model.unread > 9 ? "9+" : "\(model.unread)")
                            .font(RoomTheme.text(11, weight: .semibold)).foregroundStyle(RoomTheme.night)
                            .padding(.horizontal, 5).frame(minWidth: 18, minHeight: 18)
                            .background(RoomTheme.ice, in: Capsule())
                            .offset(x: 6, y: -6)
                            .accessibilityHidden(true)
                    }
                }
                .help(showChat ? "Close chat" : "Open chat")
                .accessibilityLabel(showChat ? "Close chat" : "Open chat")
                .accessibilityValue(model.unread > 0 && !showChat ? "\(model.unread) new" : "")
            }
            .labelStyle(ToolLabelStyle(labelled: labelled))
        }
    }

    private struct ToolLabelStyle: LabelStyle {
        let labelled: Bool

        func makeBody(configuration: Configuration) -> some View {
            HStack(spacing: 6) {
                configuration.icon.font(.system(size: 12, weight: .semibold))
                if labelled { configuration.title }
            }
        }
    }
}

/// Room problems and the ways out of them.
struct RoomAlerts: View {
    let model: RoomModel
    var also: String? = nil

    var body: some View {
        let offline = !model.connected && model.error != nil
        if model.error != nil || also != nil || model.mediaNeedsReconnect || offline {
            VStack(alignment: .leading, spacing: 10) {
                if let error = model.error { RoomNotice(message: error) }
                if let also { RoomNotice(message: also) }
                if model.mediaNeedsReconnect || offline {
                    HStack(spacing: 8) {
                        if model.mediaNeedsReconnect && model.connected {
                            Button("Reconnect voice and screen") { model.reconnectMedia() }
                        }
                        if offline {
                            Button("Reconnect") { model.close(); model.open() }
                            if model.openElsewhere {
                                Button("Use this device") { model.close(); model.open(takeover: true) }
                            }
                        }
                    }
                    .buttonStyle(RoomButton(compact: true))
                }
            }
            .frame(maxWidth: 640, alignment: .leading)
        }
    }
}

/// Your seat and your partner's, with the rings between them. Both glow gold
/// only while you're together.
struct SeatsPair: View {
    let model: RoomModel
    var labelled = true

    var body: some View {
        let together = model.partnerOnline
        let partnerName = model.partner?.firstName ?? "Your partner"
        HStack(alignment: .top, spacing: 18) {
            seat(name: model.me.name, label: "You", present: model.connected, together: together)
            Rings(size: 18, lit: together).padding(.top, 20)
            seat(name: model.partner?.name, label: model.partner == nil ? "Saved for your partner" : partnerName,
                 present: together, together: together)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(together ? "You and \(partnerName) are both here" : model.partner == nil ? "A seat is saved for your partner" : "\(partnerName) isn’t here yet")
    }

    private func seat(name: String?, label: String, present: Bool, together: Bool) -> some View {
        VStack(spacing: 6) {
            SeatView(name: name, present: present, together: together)
            if labelled {
                Text(label).font(RoomTheme.text(13, weight: .medium)).foregroundStyle(RoomTheme.mauve).lineLimit(1)
            }
        }
        .frame(width: labelled ? 132 : 84)
    }
}

/// Two small seats for the slim bars.
struct MiniSeats: View {
    let model: RoomModel

    var body: some View {
        let together = model.partnerOnline
        HStack(spacing: -6) {
            mini(model.me.name, present: true, together: together)
            mini(model.partner?.name, present: together, together: together)
        }
        .accessibilityHidden(true)
    }

    private func mini(_ name: String?, present: Bool, together: Bool) -> some View {
        let edge = together ? RoomTheme.marquee : present ? RoomTheme.blush : RoomTheme.mauve.opacity(0.4)
        return Circle()
            .fill(present ? RoomTheme.plush : RoomTheme.night)
            .overlay { Circle().strokeBorder(edge, lineWidth: 1.5) }
            .overlay {
                if present, let name {
                    Text(String(name.prefix(1)).uppercased()).font(RoomTheme.display(16))
                        .foregroundStyle(together ? RoomTheme.marquee : RoomTheme.moonlight)
                }
            }
            .frame(width: 28, height: 28)
            .shadow(color: together ? RoomTheme.marquee.opacity(0.35) : .clear, radius: 6)
    }
}

/// The resting stage: a dark screen with the glow of a projector on it.
struct Curtain<Content: View>: View {
    var glow: Color = RoomTheme.blush
    @ViewBuilder let content: Content

    var body: some View {
        VStack(spacing: 12) { content }
            .multilineTextAlignment(.center)
            .padding(28)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background {
                RoundedRectangle(cornerRadius: 18, style: .continuous).fill(RoomTheme.night)
                    .overlay {
                        EllipticalGradient(colors: [glow.opacity(0.16), RoomTheme.night.opacity(0)],
                                           center: .top, startRadiusFraction: 0, endRadiusFraction: 0.7)
                            .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
                    }
            }
            .overlay { RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(RoomTheme.line) }
    }
}

/// Between choosing and watching, while both devices stop the share.
private struct ClosingShareStage: View {
    let model: RoomModel

    var body: some View {
        let share = model.snapshot?.share
        Curtain(glow: model.service.map(Color.init(accentOf:)) ?? RoomTheme.blush) {
            ProgressView().controlSize(.small).tint(RoomTheme.blush)
            Text("Stopping screen share").font(RoomTheme.display(32))
            if model.isLead && !model.ownsShare && !(share?.acknowledged.contains(model.me.id) ?? true) {
                RoomNotice(message: "Stop sharing on the device that started the share.").fixedSize()
            }
            if let error = model.error, model.ownsShare {
                RoomNotice(message: error).fixedSize()
                Button("Retry stopping share") { model.stopSharing() }.buttonStyle(RoomButton(compact: true))
            }
        }
        .padding(24)
    }
}

private struct RoomChat: View {
    let model: RoomModel
    let close: () -> Void
    @State private var draft = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Chat").font(RoomTheme.display(28)).accessibilityAddTraits(.isHeader)
                Spacer()
                Button(action: close) { Image(systemName: "xmark").font(.system(size: 11, weight: .bold)) }
                    .buttonStyle(RoomToolButton())
                    .help("Close chat")
                    .accessibilityLabel("Close chat")
            }
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 8) {
                        if messages.isEmpty {
                            Text("Only the two of you can see these messages.").font(RoomTheme.text(14)).foregroundStyle(RoomTheme.mauve)
                        }
                        ForEach(messages) { message in
                            let mine = message.userId == model.me.id
                            VStack(alignment: .leading, spacing: 2) {
                                Text(mine ? "You" : model.partner?.firstName ?? "Your partner")
                                    .font(RoomTheme.text(12, weight: .medium))
                                    .foregroundStyle(mine ? RoomTheme.blush : RoomTheme.marquee)
                                Text(message.text).font(RoomTheme.text(15)).textSelection(.enabled)
                            }
                            .padding(.horizontal, 14).padding(.vertical, 9)
                            .background((mine ? RoomTheme.blush : RoomTheme.marquee).opacity(mine ? 0.16 : 0.12),
                                        in: UnevenRoundedRectangle(topLeadingRadius: 18, bottomLeadingRadius: mine ? 18 : 6,
                                                                   bottomTrailingRadius: mine ? 6 : 18, topTrailingRadius: 18))
                            .frame(maxWidth: 240, alignment: .leading)
                            .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
                            .accessibilityElement(children: .combine)
                        }
                        Color.clear.frame(height: 1).id("latestMessage")
                    }
                }
                .frame(maxHeight: .infinity)
                .onChange(of: messages.last?.id, initial: true) { _, _ in
                    proxy.scrollTo("latestMessage", anchor: .bottom)
                }
            }
            HStack(spacing: 8) {
                RoomTextField(label: "Message", text: $draft, submit: send)
                Button(action: send) {
                    Image(systemName: "arrow.up").font(.system(size: 15, weight: .bold)).accessibilityLabel("Send message")
                }
                .buttonStyle(RoomButton(primary: true, compact: true)).disabled(!canSend)
            }
        }
        .padding(16)
        .frame(maxHeight: .infinity)
        .background(RoomTheme.night.opacity(0.6))
        .overlay(alignment: .leading) { Rectangle().fill(RoomTheme.line).frame(width: 1) }
    }

    private var messages: [ChatMessage] { model.snapshot?.messages ?? [] }
    private var canSend: Bool { model.connected && draft.count <= 500 && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    private func send() {
        guard canSend else { return }
        model.sendMessage(draft)
        draft = ""
    }
}

func readableTime(_ ms: Double) -> String {
    let count = Int(max(0, ms.isFinite ? ms : 0) / 1_000)
    let hours = count / 3_600
    if hours > 0 { return String(format: "%d:%02d:%02d", hours, (count % 3_600) / 60, count % 60) }
    return String(format: "%d:%02d", count / 60, count % 60)
}
