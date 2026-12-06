import Foundation

@MainActor
protocol RoomScreenCapture: AnyObject {
    func start() async throws
    func stop() async throws
}

@MainActor
final class RoomScreenShare {
    private final class Session {
        let capture: RoomScreenCapture
        let startup: Task<Void, Error>
        let unpublish: () -> Void
        var stopRequested = false

        init(capture: RoomScreenCapture, startup: Task<Void, Error>, unpublish: @escaping () -> Void) {
            self.capture = capture
            self.startup = startup
            self.unpublish = unpublish
        }
    }

    private var session: Session?
    private var stopping: Task<Void, Error>?

    var hasCapture: Bool { session != nil }
    var stopInProgress: Bool { stopping != nil }

    func start(
        _ capture: RoomScreenCapture,
        publish: () throws -> Void,
        unpublish: @escaping () -> Void
    ) async throws {
        guard session == nil else { throw ShareError.alreadyActive }
        let startup = Task { try await capture.start() }
        let session = Session(capture: capture, startup: startup, unpublish: unpublish)
        self.session = session

        do {
            try await startup.value
            try Task.checkCancellation()
            guard !session.stopRequested else { throw CancellationError() }
            try publish()
        } catch {
            if !session.stopRequested { try await stop() }
            throw error
        }
    }

    func unpublish() {
        guard let session, !session.stopRequested else { return }
        session.stopRequested = true
        session.unpublish()
    }

    func stop() async throws {
        if let stopping { return try await stopping.value }
        guard let session else { return }
        unpublish()

        let stopping = Task {
            defer { self.stopping = nil }
            _ = await session.startup.result
            try await session.capture.stop()
            self.session = nil
        }
        self.stopping = stopping
        try await stopping.value
    }

    enum ShareError: LocalizedError {
        case alreadyActive

        var errorDescription: String? { "Stop the current screen share before starting another." }
    }
}
