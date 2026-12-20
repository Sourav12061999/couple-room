import SwiftUI

/// Signing in to a service, privately. It's a browser of its own on the
/// service's home page, never connected to the room or the screen share.
/// The sign-in is remembered for watching together.
struct SignInSheet: View {
    let provider: ProviderConfig
    let partnerName: String?
    let apiBase: String
    /// Called when Done is pressed, so the room can mark the service connected.
    let onDone: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var browser: ProviderBrowser

    init(provider: ProviderConfig, partnerName: String?, apiBase: String, onDone: @escaping () -> Void = {}) {
        self.provider = provider
        self.partnerName = partnerName
        self.apiBase = apiBase
        self.onDone = onDone
        _browser = State(initialValue: ProviderBrowser(apiBase: apiBase))
    }

    var body: some View {
        let accent = Color(accentOf: provider)
        VStack(spacing: 0) {
            HStack(spacing: 12) {
                Button { browser.goBack() } label: { Image(systemName: "arrow.left").font(.system(size: 12, weight: .semibold)) }
                    .buttonStyle(RoomToolButton())
                    .disabled(!browser.canGoBack)
                    .help("Back a page")
                    .accessibilityLabel("Back a page")
                Circle().fill(accent).frame(width: 8, height: 8).shadow(color: accent.opacity(0.9), radius: 5)
                VStack(alignment: .leading, spacing: 1) {
                    Text("Sign in to \(provider.name)").font(RoomTheme.display(24)).accessibilityAddTraits(.isHeader)
                    Text(partnerName.map { "Private to you. \($0) never sees this." } ?? "Private to you.")
                        .font(RoomTheme.text(13)).foregroundStyle(RoomTheme.mauve)
                }
                Spacer(minLength: 12)
                if browser.loading { ProgressView().controlSize(.small).tint(RoomTheme.mauve) }
                Button("Done") { onDone(); dismiss() }.buttonStyle(RoomButton(primary: true, compact: true))
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            ProviderWebView(webView: browser.webView)
                .background(RoomTheme.night)
                .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay { RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(accent.opacity(0.3)) }
                .padding([.horizontal, .bottom], 12)
        }
        .frame(minWidth: 820, idealWidth: 1_000, minHeight: 560, idealHeight: 720)
        .background(RoomTheme.velvet)
        .foregroundStyle(RoomTheme.moonlight)
        .preferredColorScheme(.dark)
        .onAppear {
            browser.open(provider, url: provider.homeURL(apiBase: apiBase, platform: ProviderBrowser.devicePlatform), mode: .private)
        }
        .onDisappear { browser.close() }
    }
}
