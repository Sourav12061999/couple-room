import SwiftUI
@preconcurrency import LiveKitWebRTC

#if os(macOS)
import AppKit

typealias RoomVideoSurface = LKRTCMTLVideoView

struct RoomCaptureWindow: NSViewRepresentable {
    let media: RoomMedia

    func makeNSView(context: Context) -> Anchor {
        let anchor = Anchor()
        anchor.media = media
        return anchor
    }

    func updateNSView(_ anchor: Anchor, context: Context) {}

    static func dismantleNSView(_ anchor: Anchor, coordinator: ()) {
        anchor.media?.unregisterDiscoveryWindow(anchor)
        anchor.media = nil
    }

    final class Anchor: NSView {
        weak var media: RoomMedia?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if window == nil {
                media?.unregisterDiscoveryWindow(self)
            } else {
                media?.registerDiscoveryWindow(self)
            }
        }
    }
}

struct RoomRemoteVideo: NSViewRepresentable {
    let media: RoomMedia

    func makeCoordinator() -> RoomVideoSurfaceBinding { RoomVideoSurfaceBinding(media: media) }

    func makeNSView(context: Context) -> RoomVideoSurface {
        let view = RoomVideoSurface()
        view.delegate = context.coordinator
        media.attachRemoteVideo(view)
        return view
    }

    func updateNSView(_ view: RoomVideoSurface, context: Context) {}

    static func dismantleNSView(_ view: RoomVideoSurface, coordinator: RoomVideoSurfaceBinding) {
        coordinator.media?.removeRemoteVideo(view)
    }
}
#else
import UIKit

typealias RoomVideoSurface = LKRTCMTLVideoView

struct RoomCaptureWindow: View {
    let media: RoomMedia
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        Color.clear
            .allowsHitTesting(false)
            .onDisappear { media.discoveryDidDisappear() }
            .onChange(of: scenePhase) { _, phase in
                if phase == .background { media.discoveryDidDisappear() }
            }
    }
}

struct RoomRemoteVideo: UIViewRepresentable {
    let media: RoomMedia

    func makeCoordinator() -> RoomVideoSurfaceBinding { RoomVideoSurfaceBinding(media: media) }

    func makeUIView(context: Context) -> RoomVideoSurface {
        let view = RoomVideoSurface()
        view.videoContentMode = .scaleAspectFit
        view.delegate = context.coordinator
        media.attachRemoteVideo(view)
        return view
    }

    func updateUIView(_ view: RoomVideoSurface, context: Context) {}

    static func dismantleUIView(_ view: RoomVideoSurface, coordinator: RoomVideoSurfaceBinding) {
        coordinator.media?.removeRemoteVideo(view)
    }
}
#endif

/// Ties a remote video view to the room's media, and tells it the shape of
/// the frames arriving, so the shared screen is shown undistorted.
@MainActor
final class RoomVideoSurfaceBinding: NSObject, LKRTCVideoViewDelegate {
    weak var media: RoomMedia?

    init(media: RoomMedia) { self.media = media }

    nonisolated func videoView(_ videoView: any LKRTCVideoRenderer, didChangeVideoSize size: CGSize) {
        Task { @MainActor [weak self] in self?.media?.remoteVideoChanged(size: size) }
    }
}
