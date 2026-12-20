import SwiftUI

/// Watching: each of you in your own browser, signed in to your own account,
/// kept on one shared timeline. The player fills the window above the
/// controls.
struct WatchStage: View {
    let model: RoomModel
    @Binding var showChat: Bool
    @State private var loadingSince: Date?
    @State private var pausedSince: Date?
    @State private var fullScreen = false

    var body: some View {
        let browser = model.browser
        let snapshot = model.snapshot
        let accent = model.service.map(Color.init(accentOf:)) ?? RoomTheme.blush
        let mine = snapshot?.players[model.me.id]
        let loadingNow = mine?.status == "loading"
        let pausedNow = snapshot?.timeline.playing == true && browser.player?.paused != false
        VStack(spacing: 0) {
            ZStack(alignment: .top) {
                ProviderWebView(webView: browser.webView)
                    .background(Color.black)
                    .overlay {
                        if browser.webView == nil {
                            ProgressView().controlSize(.small).tint(accent)
                        }
                    }
                    .accessibilityLabel("\(model.service?.name ?? "The service")’s player")
                // While the film opens, the service's page is covered, so it
                // doesn't flash up before the player is shown alone. It lifts
                // by itself after a few seconds, and at once whenever the
                // person is needed on the page, pressing play on it included.
                TimelineView(.periodic(from: .now, by: 0.5)) { context in
                    if browser.veiledNow && !needsPress(at: context.date) { veil(accent: accent) }
                }
                banners(accent: accent)
                    .padding(.top, 16)
                    .padding(.horizontal, 16)
            }
            .clipShape(RoundedRectangle(cornerRadius: fullScreen ? 0 : 14, style: .continuous))
            // The film is over: say what you thought of it.
            .overlay { if model.finished { AfterView(model: model).transition(.opacity) } }
            .overlay {
                if !fullScreen {
                    RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(accent.opacity(0.22))
                }
            }
            .padding(.horizontal, fullScreen ? 0 : 12)
            .padding(.top, fullScreen ? 0 : 12)
            if let snapshot, let item = snapshot.item {
                PlaybackBar(model: model, snapshot: snapshot, item: item, showChat: $showChat, fullScreen: fullScreen)
            }
        }
        .onChange(of: loadingNow, initial: true) { _, now in loadingSince = now ? Date() : nil }
        .onChange(of: pausedNow, initial: true) { _, now in pausedSince = now ? Date() : nil }
        #if os(macOS)
        .onAppear { fullScreen = NSApp.windows.contains { $0.isKeyWindow && $0.styleMask.contains(.fullScreen) } }
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didEnterFullScreenNotification)) { _ in fullScreen = true }
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didExitFullScreenNotification)) { _ in fullScreen = false }
        #endif
    }

    private func veil(accent: Color) -> some View {
        let service = model.service?.name ?? model.serviceName
        let line = model.snapshot?.item.map { "\($0.title), on \(service)" } ?? "On \(service)"
        return Curtain(glow: accent) {
            Rings(size: 34)
            Text("Getting the film ready").font(RoomTheme.display(30))
                .accessibilityAddTraits(.isHeader)
            Text(line).font(RoomTheme.text(15)).foregroundStyle(RoomTheme.mauve)
        }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func banners(accent: Color) -> some View {
        let browser = model.browser
        let service = model.serviceName
        VStack(spacing: 10) {
            if browser.signin {
                Banner(accent: RoomTheme.blush) {
                    Text(model.partner.map { "Sign in to \(service) to join \($0.firstName)" } ?? "Sign in to \(service) to keep watching")
                        .font(RoomTheme.display(24))
                    Text("Only you can see this page. The film waits for you.")
                        .font(RoomTheme.text(14)).foregroundStyle(RoomTheme.mauve)
                }
            } else if browser.awayFromTitle {
                // The page wandered off the title: a profile picker, the
                // service's home page. The film is one tap away.
                Banner(accent: accent) {
                    Text("You’ve left the film").font(RoomTheme.display(24))
                    Text("\(service.prefix(1).uppercased() + service.dropFirst()) took you to another page.")
                        .font(RoomTheme.text(14)).foregroundStyle(RoomTheme.mauve)
                    Button("Back to the film") { browser.returnToTitle() }.buttonStyle(RoomButton(primary: true, compact: true))
                }
            } else if model.waitingForPartner, let partner = model.partner {
                Banner(accent: RoomTheme.ember) {
                    Text("\(partner.firstName) lost connection, so the film is waiting for them. They’ll rejoin at the same moment.")
                        .font(RoomTheme.text(15))
                    Button("Keep watching") { model.command("play") }.buttonStyle(RoomButton(primary: true, compact: true))
                }
            } else {
                // A service can need a press of its own play button: a page
                // that opens on a trailer, or a player that won't start by itself.
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    if needsPress(at: context.date) {
                        Banner(accent: accent) {
                            Text("Press play on your screen to join").font(RoomTheme.display(24))
                            Text("Use \(service)’s own play button. Couple Room keeps you both in step from there.")
                                .font(RoomTheme.text(14)).foregroundStyle(RoomTheme.mauve)
                        }
                    }
                }
            }
        }
        .frame(maxWidth: 560)
    }

    private func needsPress(at date: Date) -> Bool {
        if let loadingSince, date.timeIntervalSince(loadingSince) >= 6 { return true }
        if let pausedSince, date.timeIntervalSince(pausedSince) >= 4 { return true }
        return false
    }
}

/// A message floating over the player.
private struct Banner<Content: View>: View {
    let accent: Color
    @ViewBuilder let content: Content

    var body: some View {
        VStack(spacing: 8) { content }
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 22)
            .padding(.vertical, 16)
            .background(RoomTheme.velvet.opacity(0.94), in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(accent.opacity(0.45)) }
            .shadow(color: .black.opacity(0.45), radius: 24, y: 10)
            .accessibilityElement(children: .combine)
    }
}

/// Play and pause for both of you, ten seconds either way, the shared time,
/// and the way back.
private struct PlaybackBar: View {
    let model: RoomModel
    let snapshot: RoomSnapshot
    let item: WatchItem
    @Binding var showChat: Bool
    let fullScreen: Bool
    @State private var seekPosition: Double?
    @State private var dragging = false

    var body: some View {
        let intent = snapshot.timeline.intent
        let together = model.partnerOnline
        let known = item.durationMs > 0
        let position = known ? min(seekPosition ?? model.playback.displayMs, item.durationMs) : model.playback.displayMs
        VStack(spacing: 10) {
            HStack(spacing: 14) {
                Button { model.command(intent ? "pause" : "play") } label: {
                    Image(systemName: intent ? "pause.fill" : "play.fill")
                        .font(.system(size: 19, weight: .bold))
                        .foregroundStyle(RoomTheme.night)
                        .frame(width: 50, height: 50)
                        .background(Circle().fill(RoomTheme.blush))
                        .shadow(color: RoomTheme.blush.opacity(0.28), radius: 12, y: 6)
                        .contentShape(Circle())
                }
                .buttonStyle(FocusRing(shape: Circle()))
                .accessibilityLabel(intent ? (together ? "Pause both" : "Pause") : (together ? "Play together" : "Play"))
                .help(intent ? (together ? "Pause for both of you" : "Pause") : (together ? "Play for both of you" : "Play"))
                Button { skip(-10_000) } label: { Image(systemName: "gobackward.10").font(.system(size: 15, weight: .semibold)) }
                    .buttonStyle(RoomToolButton())
                    .help("Back 10 seconds")
                    .accessibilityLabel("Back 10 seconds")
                Button { skip(10_000) } label: { Image(systemName: "goforward.10").font(.system(size: 15, weight: .semibold)) }
                    .buttonStyle(RoomToolButton())
                    .help("Forward 10 seconds")
                    .accessibilityLabel("Forward 10 seconds")
                Text(readableTime(position))
                    .font(RoomTheme.text(14, weight: .medium).monospacedDigit())
                    .foregroundStyle(together ? RoomTheme.marquee : RoomTheme.moonlight)
                    .frame(minWidth: 52, alignment: .trailing)
                    .accessibilityLabel("Shared time \(readableTime(position))")
                if known {
                    Slider(value: Binding(get: { position }, set: { value in
                        if dragging { seekPosition = value } else { model.seek(value) }
                    }), in: 0...item.durationMs, onEditingChanged: { editing in
                        dragging = editing
                        if !editing, let value = seekPosition { model.seek(value); seekPosition = nil }
                    })
                    .tint(together ? RoomTheme.marquee : RoomTheme.blush)
                    .accessibilityLabel("Shared playback position")
                    Text(readableTime(item.durationMs))
                        .font(RoomTheme.text(14).monospacedDigit())
                        .foregroundStyle(RoomTheme.mauve)
                        .accessibilityLabel("Length \(readableTime(item.durationMs))")
                } else {
                    // The length isn't known until a player reports it.
                    Capsule().fill(RoomTheme.mauve.opacity(0.18)).frame(height: 3).frame(maxWidth: .infinity)
                        .accessibilityHidden(true)
                }
            }
            HStack(spacing: 12) {
                MiniSeats(model: model)
                VStack(alignment: .leading, spacing: 1) {
                    Text(item.title).font(RoomTheme.display(19)).lineLimit(1)
                    Text(model.status).font(RoomTheme.text(13, weight: .medium))
                        .foregroundStyle(together && snapshot.timeline.playing ? RoomTheme.marquee : RoomTheme.mauve)
                        .lineLimit(1)
                        .accessibilityAddTraits(.updatesFrequently)
                }
                .layoutPriority(1)
                Spacer(minLength: 12)
                if let mine = snapshot.players[model.me.id], mine.status == "blocked", mine.reason != "signin" {
                    Button("Retry playback") { model.seek(snapshot.timeline.positionMs) }.buttonStyle(RoomButton(compact: true))
                }
                if model.browser.canShowPage {
                    let pageShown = model.browser.pageShown
                    Button(pageShown ? "Hide page" : "Show page") { model.browser.showPage(!pageShown) }
                        .buttonStyle(RoomButton(.quiet, compact: true))
                        .help(pageShown ? "Show only the film" : "Show \(model.serviceName)’s whole page")
                }
                Button("Back to services") { model.backToServices() }.buttonStyle(RoomButton(.quiet, compact: true))
                #if os(macOS)
                Button(fullScreen ? "Exit full screen" : "Full screen") { toggleFullScreen() }
                    .buttonStyle(RoomButton(.quiet, compact: true))
                #endif
                RoomTools(model: model, showChat: $showChat)
            }
            if let error = model.error {
                RoomNotice(message: error)
            }
        }
        .padding(.horizontal, 20)
        .padding(.top, 12)
        .padding(.bottom, 14)
    }

    private func skip(_ ms: Double) {
        let target = max(0, model.playback.displayMs + ms)
        model.seek(item.durationMs > 0 ? min(item.durationMs, target) : target)
    }

    #if os(macOS)
    private func toggleFullScreen() {
        (NSApp.keyWindow ?? NSApp.mainWindow)?.toggleFullScreen(nil)
    }
    #endif
}

/// A plain button that shows the keyboard focus ring in marquee gold.
private struct FocusRing<S: Shape>: ButtonStyle {
    let shape: S
    @Environment(\.isFocused) private var focused
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .overlay { if focused { shape.stroke(RoomTheme.marquee, lineWidth: 2).padding(-3) } }
            .opacity(configuration.isPressed ? 0.85 : 1)
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.96 : 1)
    }
}
