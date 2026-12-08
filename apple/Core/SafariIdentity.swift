import Foundation

/// What the in-app browser adds to WebKit's user agent so services treat it
/// as Safari and pick FairPlay. Safari's version is the OS version from 26
/// on; before that, the Mac's Safari major was three ahead of macOS's.
/// It is always major.minor, like Safari's own: Netflix turns away a bare
/// major ("Version/27") as an unsupported browser.
enum SafariIdentity {
    static func applicationName(osMajor: Int, osMinor: Int, mac: Bool) -> String {
        let safari = mac && osMajor < 26 ? osMajor + 3 : osMajor
        return "Version/\(safari).\(osMinor) Safari/605.1.15"
    }

    static var current: String {
        let os = ProcessInfo.processInfo.operatingSystemVersion
        #if os(macOS)
        return applicationName(osMajor: os.majorVersion, osMinor: os.minorVersion, mac: true)
        #else
        return applicationName(osMajor: os.majorVersion, osMinor: os.minorVersion, mac: false)
        #endif
    }
}
