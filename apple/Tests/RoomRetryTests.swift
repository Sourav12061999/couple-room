import XCTest
@testable import RoomCore

final class RoomRetryTests: XCTestCase {
    func testWaitsDoubleUpToFifteenSeconds() {
        XCTAssertEqual((1...8).map { RoomRetry.waitMs(afterFailures: $0) }, [500, 1_000, 2_000, 4_000, 8_000, 15_000, 15_000, 15_000])
        XCTAssertEqual(RoomRetry.waitMs(afterFailures: 1_000), 15_000)
    }

    func testSaysItCantReachTheRoomFromTheFourthFailureAndKeepsTrying() {
        XCTAssertEqual((1...6).map { RoomRetry.notice(afterFailures: $0) },
                       [nil, nil, nil, RoomRetry.stillTrying, RoomRetry.stillTrying, RoomRetry.stillTrying])
        XCTAssertEqual(RoomRetry.stillTrying, "Can’t reach the room. Still trying to reconnect.")
    }

    func testOnlyARoomOpenOnYourOtherDeviceStopsTrying() {
        XCTAssertTrue(RoomRetry.refused(status: 409))
        for status in [nil, 401, 403, 426, 500, 503] { XCTAssertFalse(RoomRetry.refused(status: status), "\(String(describing: status))") }
        XCTAssertEqual(RoomRetry.openElsewhere, "The room is open on your other device.")
    }
}
