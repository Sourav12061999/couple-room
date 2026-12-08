import SwiftUI

/// One of you choosing on a service. The chooser browses it in their own
/// in-app browser; their partner watches that browsing as a shared screen.
struct ServiceStage: View {
    let model: RoomModel
    @Binding var showChat: Bool

    var body: some View {
        if model.isLead {
            ChooserStage(model: model, showChat: $showChat)
        } else {
            WatcherStage(model: model, showChat: $showChat)
        }
    }
}

private struct ServiceMark: View {
    let provider: ProviderConfig?

    var body: some View {
        let accent = provider.map(Color.init(accentOf:)) ?? RoomTheme.blush
        HStack(spacing: 9) {
            Circle().fill(accent).frame(width: 8, height: 8).shadow(color: accent.opacity(0.9), radius: 5)
            Text(provider?.name ?? "Service").font(RoomTheme.display(24)).lineLimit(1)
        }
        .accessibilityElement(children: .combine)
    }
}

private struct ChooserStage: View {
    let model: RoomModel
    @Binding var showChat: Bool

    var body: some View {
        let browser = model.browser
        let provider = model.service
        let accent = provider.map(Color.init(accentOf:)) ?? RoomTheme.blush
        VStack(spacing: 0) {
            bar(browser: browser, provider: provider)
                .padding(.horizontal, 16)
                .frame(minHeight: 58)
            ProviderWebView(webView: browser.webView) { model.media.setCaptureRect($0) }
                .background(RoomTheme.night)
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay { RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(accent.opacity(0.3)) }
                .overlay {
                    if browser.webView == nil || (browser.loading && browser.url.isEmpty) {
                        ProgressView().controlSize(.small).tint(accent)
                    }
                }
                .shadow(color: accent.opacity(0.16), radius: 28)
                .background(RoomCaptureWindow(media: model.media))
                .padding(.horizontal, 14)
                .accessibilityLabel("\(provider?.name ?? "The service"), where you choose")
            footer
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
        }
    }

    private func bar(browser: ProviderBrowser, provider: ProviderConfig?) -> some View {
        HStack(spacing: 10) {
            Button { model.backToServices() } label: { Label("Services", systemImage: "chevron.left") }
                .buttonStyle(RoomToolButton())
                .labelStyle(BarLabel())
                .help("Back to the services")
            Button { browser.goBack() } label: { Image(systemName: "arrow.left").font(.system(size: 12, weight: .semibold)) }
                .buttonStyle(RoomToolButton())
                .disabled(!browser.canGoBack)
                .help("Back a page")
                .accessibilityLabel("Back a page")
            ServiceMark(provider: provider).padding(.leading, 4)
            if browser.loading { ProgressView().controlSize(.mini).tint(RoomTheme.mauve) }
            Spacer(minLength: 12)
            SharePill(model: model)
            if model.partnerOnline, let partner = model.partner {
                Button("Let \(partner.firstName) choose") { model.letPartnerChoose() }
                    .buttonStyle(RoomButton(compact: true))
                    .help("Hand the choice to \(partner.firstName)")
            }
            RoomTools(model: model, showChat: $showChat)
        }
    }

    private var footer: some View {
        VStack(spacing: 8) {
            RoomAlerts(model: model)
            Text(model.partner == nil ? "Start any film or episode and it opens for you." : "Start any film or episode and it opens for you both.")
                .font(RoomTheme.text(13))
                .foregroundStyle(RoomTheme.mauve)
        }
        .frame(maxWidth: .infinity)
    }
}

/// Whether your partner can see your browsing, and the way to change it.
private struct SharePill: View {
    let model: RoomModel

    var body: some View {
        if let partner = model.partner, let share = model.snapshot?.share {
            let hidden = share.hidden || model.browser.signin
            switch share.status {
            case "live" where hidden, "starting" where hidden:
                pill(symbol: "eye.slash", text: "Hidden while you sign in", ink: RoomTheme.mauve)
            case "live":
                Button { model.stopSharing() } label: {
                    pill(dot: RoomTheme.marquee, text: "\(partner.firstName) can see this", ink: RoomTheme.moonlight)
                }
                .buttonStyle(.plain)
                .help("Stop sharing your screen")
                .accessibilityHint("Stops sharing your screen")
            case "starting":
                pill(dot: RoomTheme.mauve, text: "Starting the share", ink: RoomTheme.mauve)
            case "stopping":
                pill(dot: RoomTheme.mauve, text: "Stopping the share", ink: RoomTheme.mauve)
            default:
                if model.partnerOnline {
                    Button { model.startSharing() } label: {
                        pill(symbol: "eye", text: "Share with \(partner.firstName)", ink: RoomTheme.blush)
                    }
                    .buttonStyle(.plain)
                    .help("Let \(partner.firstName) see what you’re browsing")
                } else {
                    pill(dot: RoomTheme.mauve.opacity(0.5), text: "\(partner.firstName) isn’t here yet", ink: RoomTheme.mauve)
                }
            }
        }
    }

    private func pill(dot: Color? = nil, symbol: String? = nil, text: String, ink: Color) -> some View {
        HStack(spacing: 7) {
            if let dot { Circle().fill(dot).frame(width: 7, height: 7).shadow(color: dot.opacity(0.7), radius: 4) }
            if let symbol { Image(systemName: symbol).font(.system(size: 11, weight: .semibold)) }
            Text(text).font(RoomTheme.text(13, weight: .medium)).lineLimit(1)
        }
        .foregroundStyle(ink)
        .padding(.horizontal, 12)
        .frame(minHeight: 30)
        .background(RoomTheme.night.opacity(0.5), in: Capsule())
        .overlay { Capsule().strokeBorder(RoomTheme.line) }
        .contentShape(Capsule())
    }
}

private struct BarLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 5) {
            configuration.icon.font(.system(size: 11, weight: .bold))
            configuration.title
        }
    }
}

/// The partner's side: the chooser's shared browsing, or a calm placeholder
/// while it connects or while they sign in.
private struct WatcherStage: View {
    let model: RoomModel
    @Binding var showChat: Bool

    var body: some View {
        let provider = model.service
        let accent = provider.map(Color.init(accentOf:)) ?? RoomTheme.blush
        let chooser = model.chooser?.firstName ?? model.partner?.firstName ?? "Your partner"
        let chooserHere = model.snapshot?.players[model.snapshot?.leaderId ?? ""]?.online == true
        // While a curtain says what's happening, the header names the service
        // instead of repeating it.
        let share = model.snapshot?.share
        let showing = share?.status == "live" && share?.hidden != true
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Circle().fill(accent).frame(width: 8, height: 8).shadow(color: accent.opacity(0.9), radius: 5)
                Text(showing ? model.status : provider?.name ?? model.status).font(RoomTheme.display(26)).lineLimit(1).minimumScaleFactor(0.7)
                    .accessibilityAddTraits([.isHeader, .updatesFrequently])
                Spacer(minLength: 12)
                RoomTools(model: model, showChat: $showChat)
            }
            .padding(.horizontal, 20)
            .frame(minHeight: 60)
            screen(chooser: chooser, provider: provider, accent: accent)
                .padding(.horizontal, 20)
            HStack(alignment: .center, spacing: 16) {
                SeatsPair(model: model, labelled: false)
                Spacer()
                RoomAlerts(model: model)
                if !chooserHere {
                    Button("Back to services") { model.backToServices() }.buttonStyle(RoomButton(.quiet, compact: true))
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 14)
        }
    }

    @ViewBuilder
    private func screen(chooser: String, provider: ProviderConfig?, accent: Color) -> some View {
        let share = model.snapshot?.share
        if share?.status == "live" && share?.hidden != true {
            let size = model.media.remoteVideoSize ?? CGSize(width: 16, height: 9)
            RoomRemoteVideo(media: model.media)
                .aspectRatio(size.width / max(1, size.height), contentMode: .fit)
                .background(RoomTheme.night)
                .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))
                .overlay { RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(accent.opacity(0.3)) }
                .shadow(color: accent.opacity(0.16), radius: 28)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityLabel("\(chooser)’s screen")
        } else if share?.hidden == true {
            Curtain(glow: accent) {
                Image(systemName: "lock").font(.system(size: 22, weight: .light)).foregroundStyle(RoomTheme.mauve)
                    .accessibilityHidden(true)
                Text("\(chooser) is signing in").font(RoomTheme.display(34))
                Text("Their screen comes back when they’re done.").font(RoomTheme.text(15)).foregroundStyle(RoomTheme.mauve)
            }
        } else if share?.status == "starting" {
            Curtain(glow: accent) {
                ProgressView().controlSize(.small).tint(accent)
                Text("Connecting to \(chooser)’s screen").font(RoomTheme.display(34))
            }
        } else {
            Curtain(glow: accent) {
                Text("\(chooser) is choosing on \(provider?.name ?? "a service")").font(RoomTheme.display(34))
                Text("It opens for you both when they start a film or episode.").font(RoomTheme.text(15)).foregroundStyle(RoomTheme.mauve)
            }
        }
    }
}
