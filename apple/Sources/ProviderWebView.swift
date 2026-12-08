import SwiftUI
import WebKit

/// Hosts a ProviderBrowser's web view. The browser owns the view, so it
/// survives moving between stages (browsing, then watching); a different
/// service brings a different view, which replaces this one in place.
///
/// `onFrame` reports where the browsing area is, in the window's points from
/// its top-left corner, so the screen share can show only that part; nil once
/// it leaves the window.
#if os(macOS)
struct ProviderWebView: NSViewRepresentable {
    let webView: WKWebView?
    var onFrame: (@MainActor (CGRect?) -> Void)? = nil

    func makeNSView(context: Context) -> Host {
        let host = Host()
        host.onFrame = onFrame
        host.show(webView)
        return host
    }

    func updateNSView(_ host: Host, context: Context) {
        host.onFrame = onFrame
        host.show(webView)
    }

    static func dismantleNSView(_ host: Host, coordinator: ()) {
        host.onFrame?(nil)
        host.onFrame = nil
        host.show(nil)
    }

    final class Host: NSView {
        var onFrame: (@MainActor (CGRect?) -> Void)?
        private weak var hosted: WKWebView?
        private var observers: [NSObjectProtocol] = []

        override var isFlipped: Bool { true }

        func show(_ webView: WKWebView?) {
            guard hosted !== webView || webView?.superview !== self else { return }
            if let previous = hosted, previous.superview === self { previous.removeFromSuperview() }
            hosted = webView
            guard let webView else { return }
            webView.removeFromSuperview()
            webView.frame = bounds
            webView.autoresizingMask = [.width, .height]
            addSubview(webView)
        }

        override func layout() {
            super.layout()
            report()
        }

        override func setFrameOrigin(_ newOrigin: NSPoint) {
            super.setFrameOrigin(newOrigin)
            report()
        }

        override func setFrameSize(_ newSize: NSSize) {
            super.setFrameSize(newSize)
            report()
        }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            observers.forEach(NotificationCenter.default.removeObserver)
            observers = []
            if let window {
                for name in [NSWindow.didResizeNotification, NSWindow.didEnterFullScreenNotification, NSWindow.didExitFullScreenNotification] {
                    observers.append(NotificationCenter.default.addObserver(forName: name, object: window, queue: .main) { [weak self] _ in
                        MainActor.assumeIsolated { self?.report() }
                    })
                }
            }
            report()
        }

        private func report() {
            guard let onFrame else { return }
            guard let window else { return onFrame(nil) }
            let area = convert(bounds, to: nil)
            onFrame(CGRect(x: area.minX, y: window.frame.height - area.maxY, width: area.width, height: area.height))
        }
    }
}
#else
struct ProviderWebView: UIViewRepresentable {
    let webView: WKWebView?
    var onFrame: (@MainActor (CGRect?) -> Void)? = nil

    func makeUIView(context: Context) -> Host {
        let host = Host()
        host.onFrame = onFrame
        host.show(webView)
        return host
    }

    func updateUIView(_ host: Host, context: Context) {
        host.onFrame = onFrame
        host.show(webView)
    }

    static func dismantleUIView(_ host: Host, coordinator: ()) {
        host.onFrame?(nil)
        host.onFrame = nil
        host.show(nil)
    }

    final class Host: UIView {
        var onFrame: (@MainActor (CGRect?) -> Void)?
        private weak var hosted: WKWebView?

        func show(_ webView: WKWebView?) {
            guard hosted !== webView || webView?.superview !== self else { return }
            if let previous = hosted, previous.superview === self { previous.removeFromSuperview() }
            hosted = webView
            guard let webView else { return }
            webView.removeFromSuperview()
            webView.frame = bounds
            webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            addSubview(webView)
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            guard let onFrame else { return }
            onFrame(window == nil ? nil : convert(bounds, to: nil))
        }
    }
}
#endif
