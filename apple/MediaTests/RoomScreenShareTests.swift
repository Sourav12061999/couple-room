import Testing
@testable import CoupleRoom

@MainActor
struct RoomScreenShareTests {
    @Test
    func stopWaitsForPendingStartAndNeverPublishesIt() async throws {
        let capture = ControlledCapture()
        let share = RoomScreenShare()
        let unpublished = Gate()
        var published = false
        var stopped = false

        let start = Task {
            try await share.start(capture, publish: { published = true }, unpublish: unpublished.open)
        }
        await capture.startEntered.wait()
        let stop = Task {
            try await share.stop()
            stopped = true
        }

        await unpublished.wait()
        #expect(capture.stopCount == 0)
        capture.allowStart.open()
        await capture.stopEntered.wait()
        #expect(!stopped)
        #expect(!published)
        capture.allowStop.open()
        try await stop.value

        await #expect(throws: CancellationError.self) { try await start.value }
        #expect(!published)
        #expect(!share.hasCapture)
    }

    @Test
    func failedStopKeepsTheCaptureForRetryAfterUnpublishing() async throws {
        let capture = ControlledCapture()
        let share = RoomScreenShare()
        var published = false
        capture.allowStart.open()
        capture.allowStop.open()
        capture.failStop = true

        try await share.start(capture, publish: { published = true }, unpublish: { published = false })
        #expect(published)

        await #expect(throws: CaptureFailure.self) { try await share.stop() }
        #expect(!published)
        #expect(share.hasCapture)

        capture.failStop = false
        try await share.stop()
        #expect(capture.stopCount == 2)
        #expect(!share.hasCapture)
    }

    @Test
    func concurrentStopsShareOneNativeRequest() async throws {
        let capture = ControlledCapture()
        let share = RoomScreenShare()
        capture.allowStart.open()
        try await share.start(capture, publish: {}, unpublish: {})

        let roomStop = Task { try await share.stop() }
        await capture.stopEntered.wait()

        let leavingRoom = Gate()
        let disconnectStop = Task {
            leavingRoom.open()
            try await share.stop()
        }
        await leavingRoom.wait()
        capture.allowStop.open()

        try await roomStop.value
        try await disconnectStop.value
        #expect(capture.stopCount == 1)
    }
}

private enum CaptureFailure: Error {
    case stop
}

@MainActor
private final class ControlledCapture: RoomScreenCapture {
    let startEntered = Gate()
    let stopEntered = Gate()
    let allowStart = Gate()
    let allowStop = Gate()
    private(set) var stopCount = 0
    var failStop = false

    func start() async throws {
        startEntered.open()
        await allowStart.wait()
    }

    func stop() async throws {
        stopCount += 1
        stopEntered.open()
        await allowStop.wait()
        if failStop { throw CaptureFailure.stop }
    }
}

@MainActor
private final class Gate {
    private var isOpen = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        if !isOpen {
            await withCheckedContinuation { waiters.append($0) }
        }
    }

    func open() {
        isOpen = true
        for waiter in waiters { waiter.resume() }
        waiters.removeAll()
    }
}
