import XCTest
@testable import RoomCore

/// Netflix sends any browser whose Safari version has no minor part
/// ("Version/27") to its unsupported-browser page; real Safari always says
/// major.minor ("Version/27.2").
final class SafariIdentityTests: XCTestCase {
    func testMacFrom26ReportsTheOSVersionWithItsMinor() {
        XCTAssertEqual(SafariIdentity.applicationName(osMajor: 27, osMinor: 2, mac: true), "Version/27.2 Safari/605.1.15")
    }

    func testMinorIsKeptWhenZero() {
        XCTAssertEqual(SafariIdentity.applicationName(osMajor: 26, osMinor: 0, mac: true), "Version/26.0 Safari/605.1.15")
    }

    func testMacBefore26ReportsSafariThreeAhead() {
        XCTAssertEqual(SafariIdentity.applicationName(osMajor: 15, osMinor: 6, mac: true), "Version/18.6 Safari/605.1.15")
    }

    func testIPadReportsTheOSVersion() {
        XCTAssertEqual(SafariIdentity.applicationName(osMajor: 18, osMinor: 5, mac: false), "Version/18.5 Safari/605.1.15")
    }

    func testCurrentHasAMinorVersion() {
        XCTAssertNotNil(SafariIdentity.current.range(of: #"^Version/\d+\.\d+ Safari/605\.1\.15$"#, options: .regularExpression))
    }
}
