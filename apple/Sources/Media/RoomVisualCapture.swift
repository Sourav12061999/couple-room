import CoreMedia
import Foundation
@preconcurrency import LiveKitWebRTC

#if os(macOS)
@preconcurrency import ScreenCaptureKit
#else
import ImageIO
@preconcurrency import ReplayKit
#endif

final class RoomVideoFrames: @unchecked Sendable {
    private let source: LKRTCVideoSource
    private let capturer: LKRTCVideoCapturer
    private let lock = NSLock()
    private var forwarding = false
    private var lastTimestamp: Int64?

    static let frameRate: Int32 = 12

    init(source: LKRTCVideoSource) {
        self.source = source
        capturer = LKRTCVideoCapturer(delegate: source)
    }

    func setForwarding(_ forwarding: Bool) {
        lock.withLock { self.forwarding = forwarding }
    }

    func send(_ sample: CMSampleBuffer, rotation: LKRTCVideoRotation = ._0) {
        lock.withLock {
            guard forwarding, let pixelBuffer = sample.imageBuffer else { return }
            let timestamp = sample.presentationTimeStamp
            guard timestamp.isNumeric else { return }
            let nanoseconds = timestamp.convertScale(1_000_000_000, method: .default).value
            let minimumInterval = 1_000_000_000 / Int64(Self.frameRate)
            if let lastTimestamp, nanoseconds >= lastTimestamp,
               nanoseconds - lastTimestamp < minimumInterval { return }
            lastTimestamp = nanoseconds

            let width = CVPixelBufferGetWidth(pixelBuffer)
            let height = CVPixelBufferGetHeight(pixelBuffer)
            let size = Self.videoSize(width: Double(width), height: Double(height))
            let buffer = LKRTCCVPixelBuffer(
                pixelBuffer: pixelBuffer,
                adaptedWidth: Int32(size.width), adaptedHeight: Int32(size.height),
                cropWidth: Int32(width), cropHeight: Int32(height), cropX: 0, cropY: 0
            )
            let frame = LKRTCVideoFrame(buffer: buffer, rotation: rotation, timeStampNs: nanoseconds)
            source.capturer(capturer, didCapture: frame)
        }
    }

    static func videoSize(width: Double, height: Double) -> (width: Int, height: Int) {
        let scale = min(1, 1440 / max(width, height))
        return (max(2, Int(width * scale) / 2 * 2), max(2, Int(height * scale) / 2 * 2))
    }
}

#if os(macOS)
@MainActor
final class RoomVisualCapture: NSObject, RoomScreenCapture, SCStreamOutput, SCStreamDelegate {
    private let windowNumber: Int
    private let frames: RoomVideoFrames
    private let onEnded: (String?) -> Void
    private var stream: SCStream?

    init(windowNumber: Int, frames: RoomVideoFrames, onEnded: @escaping (String?) -> Void) {
        self.windowNumber = windowNumber
        self.frames = frames
        self.onEnded = onEnded
    }

    func start() async throws {
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        guard let window = content.windows.first(where: {
            Int($0.windowID) == windowNumber && $0.owningApplication?.processID == getpid()
        }) else { throw RoomMediaError.windowUnavailable }

        let filter = SCContentFilter(desktopIndependentWindow: window)
        let pixelsPerPoint = Double(filter.pointPixelScale)
        let size = RoomVideoFrames.videoSize(
            width: filter.contentRect.width * pixelsPerPoint, height: filter.contentRect.height * pixelsPerPoint
        )
        let configuration = SCStreamConfiguration()
        configuration.width = size.width
        configuration.height = size.height
        configuration.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarFullRange
        configuration.minimumFrameInterval = CMTime(value: 1, timescale: RoomVideoFrames.frameRate)
        configuration.capturesAudio = false
        configuration.showsCursor = false
        if #available(macOS 15, *) {
            configuration.captureMicrophone = false
        }

        let stream = SCStream(filter: filter, configuration: configuration, delegate: self)
        try stream.addStreamOutput(self, type: .screen, sampleHandlerQueue: DispatchQueue(label: "room.browsing-video"))
        self.stream = stream
        do {
            try await stream.startCapture()
        } catch {
            self.stream = nil
            throw error
        }
    }

    func stop() async throws {
        guard let stream else { return }
        do {
            try await stream.stopCapture()
        } catch {
            if self.stream != nil, (error as? SCStreamError)?.code != .attemptToStopStreamState {
                throw error
            }
        }
        self.stream = nil
    }

    nonisolated func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
              let status = attachments.first?[.status] as? Int,
              SCFrameStatus(rawValue: status) == .complete else { return }
        frames.send(sample)
    }

    nonisolated func stream(_ stream: SCStream, didStopWithError error: Error) {
        let id = ObjectIdentifier(stream)
        let message = (error as? SCStreamError)?.code == .userStopped ? nil : error.localizedDescription
        Task { @MainActor [weak self] in
            guard let self, self.stream.map(ObjectIdentifier.init) == id else { return }
            self.stream = nil
            onEnded(message)
        }
    }
}
#else
@MainActor
final class RoomVisualCapture: NSObject, RoomScreenCapture, RPScreenRecorderDelegate {
    private let recorder = RPScreenRecorder.shared()
    private let frames: RoomVideoFrames
    private let onEnded: (String?) -> Void
    private var ownsCapture = false

    init(frames: RoomVideoFrames, onEnded: @escaping (String?) -> Void) {
        self.frames = frames
        self.onEnded = onEnded
    }

    func start() async throws {
        guard recorder.isAvailable, !recorder.isRecording else { throw RoomMediaError.captureUnavailable }
        recorder.delegate = self
        recorder.isMicrophoneEnabled = false
        recorder.isCameraEnabled = false
        ownsCapture = true

        do {
            try await recorder.startCapture { [weak self, frames] sample, type, error in
                if let error {
                    self?.reportCaptureFailure(error.localizedDescription)
                } else if type == .video {
                    let value = CMGetAttachment(sample, key: RPVideoSampleOrientationKey as CFString, attachmentModeOut: nil)
                    let orientation = (value as? NSNumber).flatMap { CGImagePropertyOrientation(rawValue: $0.uint32Value) }
                    let rotation: LKRTCVideoRotation = switch orientation {
                    case .right: ._90
                    case .down: ._180
                    case .left: ._270
                    default: ._0
                    }
                    frames.send(sample, rotation: rotation)
                }
            }
        } catch {
            releaseRecorder()
            throw error
        }
    }

    func stop() async throws {
        guard ownsCapture else { return }
        do {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                recorder.stopCapture(handler: { error in
                    if let error {
                        continuation.resume(throwing: error)
                    } else {
                        continuation.resume()
                    }
                })
            }
        } catch {
            if ownsCapture { throw error }
        }
        releaseRecorder()
    }

    nonisolated func screenRecorder(
        _ screenRecorder: RPScreenRecorder, didStopRecordingWith previewViewController: RPPreviewViewController?, error: Error?
    ) {
        let message = error?.localizedDescription
        Task { @MainActor [weak self] in
            guard let self, ownsCapture else { return }
            releaseRecorder()
            onEnded(message)
        }
    }

    private func releaseRecorder() {
        ownsCapture = false
        if recorder.delegate === self { recorder.delegate = nil }
    }

    private nonisolated func reportCaptureFailure(_ message: String) {
        Task { @MainActor [weak self] in
            guard let self, ownsCapture else { return }
            onEnded(message)
        }
    }
}
#endif
