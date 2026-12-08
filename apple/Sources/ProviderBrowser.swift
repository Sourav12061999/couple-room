import Foundation
import Observation
import WebKit

/// How the bridge treats the page's main video. In `browse` it tells the
/// app when a title starts; in `watch` the room drives it; `private` (the
/// sign-in sheet) only reports and never acts.
enum BridgeMode: String {
    case browse, watch
    case `private`
}

/// Which frame a bridge message came from, as the web view knows it.
struct MessageSource: Equatable {
    let mainFrame: Bool
    /// scheme://host, plus :port when it isn't the scheme's default. Empty
    /// when the frame has no address of its own.
    let origin: String
}

/// Why the video can't play right now, when it's the service's doing.
enum PlayerInterruption {
    case ad, signin
}

struct VideoState: Equatable {
    var frame: String
    var positionMs: Double
    var durationMs: Double
    var paused: Bool
    var waiting: Bool
    var ended: Bool
    var muted: Bool
    var rate: Double
    var ad: Bool
    var ready: Bool
    /// Local time the report arrived, for extrapolating the position.
    var at: Double
}

/// The parts of the main video the interface shows. They change rarely, so
/// they're observed; the position, which moves every report, isn't.
struct PlayerFlags: Equatable {
    let paused: Bool
    let ad: Bool
    let ready: Bool
    let ended: Bool
}

struct StartedTitle: Equatable {
    let url: String
    let title: String
    let positionMs: Double
    let durationMs: Double
}

/// A play, pause or seek the person made with the service's own controls.
struct PageAction: Equatable {
    enum Operation: String { case play, pause, seek }
    let op: Operation
    let positionMs: Double
}

/// One person's in-app browser on a streaming service, as the room sees it.
/// It owns the web view, runs providers/bridge.js in every frame, turns the
/// bridge's messages into state, and turns the sync engine's play, pause and
/// seek into bridge commands. Mirrors mobile/src/core/browser.ts.
@MainActor @Observable
final class ProviderBrowser {
    private(set) var provider: ProviderConfig?
    private(set) var mode: BridgeMode = .browse
    /// Changes whenever a fresh web view is made (a different service).
    private(set) var session = 0
    private(set) var webView: WKWebView?
    private(set) var url = ""
    private(set) var title = ""
    private(set) var signin = false
    private(set) var canGoBack = false
    private(set) var loading = false
    private(set) var player: PlayerFlags?
    /// While watching, the bridge shows the service's player alone. The
    /// person can ask for the whole page (to pick the next episode on it, say),
    /// and a dialog of the service's own keeps the page on show until it closes.
    private(set) var playerShown = false
    private(set) var pageShown = false
    private(set) var serviceDialog = false

    @ObservationIgnored private(set) var video: VideoState?
    @ObservationIgnored var onStarted: ((StartedTitle) -> Void)?
    @ObservationIgnored var onUserAction: ((PageAction) -> Void)?
    @ObservationIgnored var onSignin: ((Bool) -> Void)?
    /// While watching, the service went on to another of its titles by
    /// itself (the next episode) or because you picked one on its page.
    @ObservationIgnored var onMovedOn: ((_ url: String, _ title: String) -> Void)?

    @ObservationIgnored private let platform: String
    @ObservationIgnored private let apiOrigin: String
    @ObservationIgnored private let catalog: ProviderCatalog
    @ObservationIgnored let now: () -> Double
    @ObservationIgnored private var frames: [VideoState] = []
    /// The title the room wants on screen, while watching. Observed, since
    /// `awayFromTitle` reads it.
    private var target: String?
    @ObservationIgnored private var pendingLoad: CheckedContinuation<Bool, Never>?
    @ObservationIgnored private var pendingSeek: (ms: Double, continuation: CheckedContinuation<Bool, Never>, timer: Task<Void, Never>)?
    @ObservationIgnored private var events: WebEvents?
    /// The page has shown the target title since it was asked for, so a
    /// different title after that is the service moving on, not a stale page.
    @ObservationIgnored private var reachedTarget = false
    @ObservationIgnored private var movedOnKey: String?
    /// When the page now opening started to, for the veil. Observed, since
    /// `veiled(now:)` reads it.
    private var openingSince = 0.0

    /// A frame that hasn't reported for this long has gone (navigated away).
    private static let frameStaleMs = 2_000.0
    private static let seekToleranceMs = 1_000.0
    private static let seekGiveUp = Duration.seconds(5)

    #if os(macOS)
    nonisolated static let devicePlatform = "mac"
    #else
    nonisolated static let devicePlatform = "ios"
    #endif

    /// `apiBase` is the room server, where the sample's pages live.
    init(apiBase: String, platform: String = ProviderBrowser.devicePlatform, catalog: ProviderCatalog = .bundled,
         now: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime * 1_000 }) {
        self.platform = platform
        self.apiOrigin = Self.origin(of: apiBase)
        self.catalog = catalog
        self.now = now
    }

    var providerId: String? { provider?.id }

    /// Services pick FairPlay for Safari, so the web view says it is one.
    static var safariApplicationName: String { SafariIdentity.current }

    /// Injected before the bridge at document start in every frame. The keys
    /// are written in browser.ts's order (provider, mode, watch, selectOnPlay,
    /// hosts, signin), whatever order the encoder would pick.
    var setupScript: String {
        let fields: [(String, String)] = [
            ("provider", Self.json(provider?.id ?? "")),
            ("mode", Self.json(mode.rawValue)),
            ("watch", Self.json(provider?.watch ?? [])),
            ("selectOnPlay", Self.json(provider?.selectOnPlay == true)),
            ("hosts", Self.json(provider?.hosts ?? [])),
            ("signin", Self.json(provider?.signin ?? [])),
        ]
        let json = "{" + fields.map { "\"\($0.0)\":\($0.1)" }.joined(separator: ",") + "}"
        return "window.__coupleRoomSetup = \(json);"
    }

    /// One value as JSON.stringify writes it: slashes left alone.
    private static func json<Value: Encodable>(_ value: Value) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        return (try? encoder.encode(value)).flatMap { String(data: $0, encoding: .utf8) } ?? "null"
    }

    private static let bridgeSource: String = {
        guard let url = Bundle.main.url(forResource: "bridge", withExtension: "js"),
              let source = try? String(contentsOf: url, encoding: .utf8) else { return "" }
        return source
    }()

    /// Shows a page of `provider`. A different service gets a fresh web view;
    /// the same one navigates in place.
    func open(_ provider: ProviderConfig, url address: String, mode: BridgeMode) {
        if self.provider?.id != provider.id {
            clear()
            self.provider = provider
            self.mode = mode
            session += 1
            makeWebView()
            navigate(address)
        } else {
            setMode(mode)
            navigate(address)
        }
        target = mode == .watch ? address : nil
        reachedTarget = false
    }

    func setMode(_ mode: BridgeMode) {
        guard self.mode != mode else { return }
        self.mode = mode
        if let webView { installScripts(webView) }
        evaluate(op: "mode", mode: mode.rawValue)
        backToFilm()
        if mode == .watch { openingSince = now() }
    }

    /// The playback bar's Show page and Hide page.
    var canShowPage: Bool { mode == .watch && (playerShown || pageShown) }

    func showPage(_ show: Bool) {
        guard pageShown != show else { return }
        pageShown = show
        evaluate(op: "view", page: show)
    }

    /// The page is covered while the film opens on it (see FilmVeil).
    func veiled(now: Double) -> Bool {
        FilmVeil.covers(FilmVeil.Page(
            watching: mode == .watch, playerShown: playerShown, pageShown: pageShown, serviceDialog: serviceDialog,
            signin: signin, awayFromTitle: awayFromTitle, startsOnServicePlay: provider?.selectOnPlay == true,
            openingForMs: now - openingSince))
    }

    var veiledNow: Bool { veiled(now: now()) }

    func close() {
        guard provider != nil else { return }
        clear()
        provider = nil
        session += 1
        mode = .browse
    }

    func goBack() {
        webView?.goBack()
    }

    /// While watching, the page has wandered off the title: a profile
    /// picker, the service's home page. The room's title is one tap away.
    var awayFromTitle: Bool {
        mode == .watch && target != nil && !signin && !loading && !url.isEmpty && !onTarget()
    }

    func returnToTitle() {
        guard let target else { return }
        backToFilm()
        navigate(target)
    }

    /// From the web view's own navigation state.
    fileprivate func navigated(_ view: WKWebView) {
        guard view === webView else { return }
        if canGoBack != view.canGoBack { canGoBack = view.canGoBack }
        if view.isLoading && !loading { pageOpening() }
        if loading != view.isLoading { loading = view.isLoading }
        if let address = view.url?.absoluteString, !address.isEmpty, address != url { url = address }
    }

    /// A bridge message: a JSON string from any frame of the page. Only the
    /// top frame speaks for the page and its sign-in; videos and choices count
    /// only from the service's own frames, never an ad's or anyone else's.
    /// With no source given, the message is the top frame's.
    func receive(_ json: String, localNow: Double, source: MessageSource = MessageSource(mainFrame: true, origin: "")) {
        guard let data = json.data(using: .utf8),
              let message = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
        let kind = message["t"] as? String
        let topOnly = kind == "page" || kind == "signin" || kind == "view"
        if topOnly ? !source.mainFrame : !source.mainFrame && !serviceFrame(source.origin) { return }
        switch kind {
        case "page":
            url = Self.text(message["url"])
            title = Self.text(message["title"])
            // A page whose bridge started before a mode change hears it again,
            // and a new page that the person wants whole.
            evaluate(op: "mode", mode: mode.rawValue)
            if pageShown { evaluate(op: "view", page: true) }
            checkMovedOn()
            checkLoad()
        case "view":
            let shown = Self.flag(message["player"])
            let dialog = Self.flag(message["dialog"])
            if playerShown != shown { playerShown = shown }
            if serviceDialog != dialog { serviceDialog = dialog }
        case "signin":
            let active = Self.flag(message["active"])
            guard active != signin else { return }
            signin = active
            // Services land on their home page after sign-in: go back to the title.
            if !active, mode == .watch, let target, !onTarget() { navigate(target) }
            onSignin?(active)
        case "video":
            let frame = Self.text(message["frame"]).isEmpty ? "main" : Self.text(message["frame"])
            let state = VideoState(
                frame: frame,
                positionMs: Self.number(message["positionMs"]),
                durationMs: Self.number(message["durationMs"]),
                paused: Self.flag(message["paused"]),
                waiting: Self.flag(message["waiting"]),
                ended: Self.flag(message["ended"]),
                muted: Self.flag(message["muted"]),
                rate: Self.number(message["rate"]) == 0 ? 1 : Self.number(message["rate"]),
                ad: Self.flag(message["ad"]),
                ready: Self.flag(message["ready"]),
                at: localNow
            )
            if let index = frames.firstIndex(where: { $0.frame == frame }) { frames[index] = state } else { frames.append(state) }
            pickMain(localNow)
            checkLoad()
            checkSeek()
        case "gone":
            if let frame = message["frame"] as? String { frames.removeAll { $0.frame == frame } } else { frames.removeAll() }
            pickMain(localNow)
        case "started":
            let address = Self.text(message["url"])
            // The choice is the title the page is showing.
            guard mode == .browse, let provider, let key = provider.watchKey(address), key == provider.watchKey(url) else { return }
            onStarted?(StartedTitle(url: address, title: Self.text(message["title"]),
                                    positionMs: Self.number(message["positionMs"]), durationMs: Self.number(message["durationMs"])))
        case "user":
            guard mode == .watch, let op = (message["op"] as? String).flatMap(PageAction.Operation.init(rawValue:)) else { return }
            onUserAction?(PageAction(op: op, positionMs: Self.number(message["positionMs"])))
        default:
            return
        }
    }

    // MARK: The sync engine drives the service's own player (VideoAdapter).

    /// Opens the title's page in watch mode and answers once its video is ready.
    func load(_ address: String) async -> Bool {
        pendingLoad?.resume(returning: false)
        pendingLoad = nil
        setMode(.watch)
        if target != address {
            backToFilm()
            openingSince = now()
        }
        target = address
        reachedTarget = onTarget()
        movedOnKey = nil
        if !onTarget() {
            frames.removeAll()
            setVideo(nil)
            navigate(address)
        }
        return await withCheckedContinuation { continuation in
            pendingLoad = continuation
            checkLoad()
        }
    }

    func unload() {
        pendingLoad?.resume(returning: false)
        pendingLoad = nil
        target = nil
        reachedTarget = false
        finishSeek(false)
    }

    func seek(_ ms: Double) async -> Bool {
        finishSeek(true)
        evaluate(op: "seek", ms: Int(ms.rounded()))
        return await withCheckedContinuation { continuation in
            let timer = Task { @MainActor [weak self] in
                try? await Task.sleep(for: Self.seekGiveUp)
                guard !Task.isCancelled else { return }
                self?.finishSeek(true)
            }
            pendingSeek = (ms, continuation, timer)
            checkSeek()
        }
    }

    func play() { evaluate(op: "play") }
    func pause() { evaluate(op: "pause") }
    func setRate(_ rate: Double) { evaluate(op: "rate", rate: rate) }

    func positionMs() -> Double {
        guard let video else { return 0 }
        guard moving(video) else { return video.positionMs }
        let position = video.positionMs + max(0, now() - video.at) * video.rate
        return video.durationMs > 0 ? min(video.durationMs, position) : position
    }

    func isPlaying() -> Bool { video.map(moving) ?? false }
    func failed() -> Bool { false }
    func canPlay(_ provider: String) -> Bool { catalog.servicesFor(platform).contains { $0.id == provider } }
    func durationMs() -> Double { video?.durationMs ?? 0 }

    func interruption() -> PlayerInterruption? {
        if signin { return .signin }
        return video?.ad == true ? .ad : nil
    }

    // MARK: Private

    private func moving(_ video: VideoState) -> Bool {
        !video.paused && !video.waiting && !video.ended && !video.ad
    }

    private func onTarget() -> Bool {
        guard let provider, let target, !url.isEmpty, let key = provider.watchKey(target) else { return false }
        return key == provider.watchKey(url)
    }

    private func serviceFrame(_ origin: String) -> Bool {
        guard let provider else { return false }
        if provider.sample { return !origin.isEmpty && origin == apiOrigin }
        let host = URLComponents(string: origin)?.host?.lowercased() ?? ""
        return !host.isEmpty && provider.hosts.contains { host == $0 || host.hasSuffix(".\($0)") }
    }

    private func checkMovedOn() {
        guard mode == .watch, let provider, target != nil else { return }
        if onTarget() {
            reachedTarget = true
            return
        }
        guard reachedTarget, let key = provider.watchKey(url), key != movedOnKey else { return }
        movedOnKey = key
        onMovedOn?(url, title)
    }

    private func checkLoad() {
        guard let pending = pendingLoad, video?.ready == true, onTarget() else { return }
        pendingLoad = nil
        pending.resume(returning: true)
    }

    private func checkSeek() {
        guard let seek = pendingSeek, let video, abs(video.positionMs - seek.ms) <= Self.seekToleranceMs else { return }
        finishSeek(true)
    }

    private func finishSeek(_ ok: Bool) {
        guard let seek = pendingSeek else { return }
        pendingSeek = nil
        seek.timer.cancel()
        seek.continuation.resume(returning: ok)
    }

    private func pickMain(_ localNow: Double) {
        frames.removeAll { localNow - $0.at > Self.frameStaleMs }
        var best: VideoState?
        for state in frames where best == nil || state.durationMs > best!.durationMs { best = state }
        setVideo(best)
    }

    private func setVideo(_ state: VideoState?) {
        video = state
        let flags = state.map { PlayerFlags(paused: $0.paused, ad: $0.ad, ready: $0.ready, ended: $0.ended) }
        if flags != player { player = flags }
    }

    private func navigate(_ address: String) {
        pageOpening()
        guard let webView, let destination = URL(string: address) else { return }
        webView.load(URLRequest(url: destination))
    }

    /// A new page starts covered, until its bridge says how it's shown.
    private func pageOpening() {
        openingSince = now()
        if playerShown { playerShown = false }
        if serviceDialog { serviceDialog = false }
    }

    /// A new title, or a new turn at watching, starts with the film alone.
    private func backToFilm() {
        if pageShown { showPage(false) }
    }

    private struct Command: Encodable {
        let op: String
        var mode: String?
        var ms: Int?
        var rate: Double?
        var page: Bool?
    }

    private func evaluate(op: String, mode: String? = nil, ms: Int? = nil, rate: Double? = nil, page: Bool? = nil) {
        guard let webView, let data = try? JSONEncoder().encode(Command(op: op, mode: mode, ms: ms, rate: rate, page: page)),
              let json = String(data: data, encoding: .utf8) else { return }
        webView.evaluateJavaScript("window.__coupleRoom&&window.__coupleRoom.command(\(json))", completionHandler: nil)
    }

    private func makeWebView() {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.applicationNameForUserAgent = Self.safariApplicationName
        configuration.preferences.isElementFullscreenEnabled = true
        #if os(iOS)
        configuration.allowsInlineMediaPlayback = true
        #endif
        let events = WebEvents()
        events.owner = self
        configuration.userContentController.add(events, name: "coupleRoom")
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = events
        view.uiDelegate = events
        #if os(macOS)
        view.allowsBackForwardNavigationGestures = true
        view.underPageBackgroundColor = NSColor(red: 0x12 / 255, green: 0x06 / 255, blue: 0x0C / 255, alpha: 1)
        #else
        view.underPageBackgroundColor = UIColor(red: 0x12 / 255, green: 0x06 / 255, blue: 0x0C / 255, alpha: 1)
        #endif
        #if DEBUG
        view.isInspectable = true
        #endif
        installScripts(view)
        events.watch(view)
        self.events = events
        webView = view
    }

    private func installScripts(_ view: WKWebView) {
        let controller = view.configuration.userContentController
        controller.removeAllUserScripts()
        controller.addUserScript(WKUserScript(source: setupScript, injectionTime: .atDocumentStart, forMainFrameOnly: false))
        controller.addUserScript(WKUserScript(source: Self.bridgeSource, injectionTime: .atDocumentStart, forMainFrameOnly: false))
    }

    private func clear() {
        unload()
        frames.removeAll()
        setVideo(nil)
        url = ""
        title = ""
        signin = false
        canGoBack = false
        loading = false
        playerShown = false
        pageShown = false
        serviceDialog = false
        if let view = webView {
            events?.stop()
            events = nil
            view.configuration.userContentController.removeAllScriptMessageHandlers()
            view.navigationDelegate = nil
            view.uiDelegate = nil
            view.stopLoading()
            view.pauseAllMediaPlayback(completionHandler: nil)
            view.loadHTMLString("", baseURL: nil)
            view.removeFromSuperview()
            webView = nil
        }
    }

    /// scheme://host, plus :port when it isn't the scheme's default (0, as
    /// WebKit gives it, or 80 and 443): what URL.origin gives in browser.ts.
    nonisolated static func origin(scheme: String, host: String, port: Int) -> String {
        let scheme = scheme.lowercased()
        var host = host.lowercased()
        guard !scheme.isEmpty, !host.isEmpty else { return "" }
        if host.contains(":") && !host.hasPrefix("[") { host = "[\(host)]" }
        let standard = (scheme == "https" && port == 443) || (scheme == "http" && port == 80)
        return port == 0 || standard ? "\(scheme)://\(host)" : "\(scheme)://\(host):\(port)"
    }

    nonisolated static func origin(of address: String) -> String {
        guard let parts = URLComponents(string: address) else { return "" }
        return origin(scheme: parts.scheme ?? "", host: parts.host ?? "", port: parts.port ?? 0)
    }

    private static func text(_ value: Any?) -> String { value as? String ?? "" }

    private static func number(_ value: Any?) -> Double {
        guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return 0 }
        return number.doubleValue.isFinite ? number.doubleValue : 0
    }

    private static func flag(_ value: Any?) -> Bool {
        guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return false }
        return number.boolValue
    }
}

/// The web view's delegate and the bridge's message handler. The content
/// controller keeps it alive, so it holds the browser weakly.
@MainActor
private final class WebEvents: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    weak var owner: ProviderBrowser?
    private var observations: [NSKeyValueObservation] = []

    func watch(_ view: WKWebView) {
        let changed: (WKWebView) -> Void = { [weak self] view in
            MainActor.assumeIsolated { self?.owner?.navigated(view) }
        }
        observations = [
            view.observe(\.canGoBack) { view, _ in changed(view) },
            view.observe(\.isLoading) { view, _ in changed(view) },
            view.observe(\.url) { view, _ in changed(view) },
        ]
    }

    func stop() {
        observations.forEach { $0.invalidate() }
        observations = []
        owner = nil
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let owner, let text = message.body as? String, text.utf8.count < 20_000 else { return }
        let frame = message.frameInfo
        let origin = frame.securityOrigin
        let source = MessageSource(mainFrame: frame.isMainFrame,
                                   origin: ProviderBrowser.origin(scheme: origin.protocol, host: origin.host, port: origin.port))
        owner.receive(text, localNow: owner.now(), source: source)
    }

    /// Links that open a new window (target=_blank, window.open) open in place.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if navigationAction.targetFrame == nil, let destination = navigationAction.request.url, Self.isWeb(destination) {
            webView.load(navigationAction.request)
        }
        return nil
    }

    /// Only web pages: nothing on the page can open another app or a file.
    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        guard let destination = navigationAction.request.url else { return decisionHandler(.cancel) }
        decisionHandler(Self.isWeb(destination) || ["about", "blob", "data"].contains(destination.scheme?.lowercased() ?? "") ? .allow : .cancel)
    }

    /// A crashed page comes back by itself.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        webView.reload()
    }

    private static func isWeb(_ url: URL) -> Bool {
        ["http", "https"].contains(url.scheme?.lowercased() ?? "")
    }
}
