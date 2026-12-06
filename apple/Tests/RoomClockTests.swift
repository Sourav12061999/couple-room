import XCTest
@testable import RoomCore

final class RoomClockTests: XCTestCase {
    func testTimedRoundTripSupersedesSnapshotEstimate() {
        var clock = RoomClock()
        clock.seed(server: 10_000, received: 2_020)
        clock.observe(server: 10_100, sent: 2_080, received: 2_120)
        XCTAssertEqual(clock.serverTime(at: 2_200), 10_200)
    }

    func testHighLatencySampleDoesNotDisplaceBetterSample() {
        var clock = RoomClock()
        clock.observe(server: 10_100, sent: 2_080, received: 2_120)
        clock.observe(server: 10_400, sent: 2_200, received: 2_900)
        XCTAssertEqual(clock.serverTime(at: 3_000), 11_000)
    }

    func testPositionRespectsFutureStartAndEnd() {
        let timeline = RoomTimeline(positionMs: 2_000, anchorMs: 10_000, playing: true, intent: true)
        XCTAssertEqual(timeline.position(at: 9_500, duration: 3_000), 2_000)
        XCTAssertEqual(timeline.position(at: 10_800, duration: 3_000), 2_800)
        XCTAssertEqual(timeline.position(at: 15_000, duration: 3_000), 3_000)
    }
}
