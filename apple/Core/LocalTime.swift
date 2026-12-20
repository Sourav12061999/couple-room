import Foundation

// The time where your partner is, from the time zone their app reports, and
// how long you watched. Mirrors mobile/src/core/time.ts.
enum LocalTime {
    /// "9:08 PM" in an IANA time zone, or nil when it isn't one this Mac knows.
    static func time(in zone: String?, at date: Date = Date()) -> String? {
        guard let zone, let timeZone = TimeZone(identifier: zone) else { return nil }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = timeZone
        formatter.dateFormat = "h:mm a"
        return formatter.string(from: date)
    }

    /// "Asia/Dubai" is "Dubai"; "America/Argentina/Buenos_Aires" is "Buenos Aires".
    static func place(in zone: String?) -> String? {
        guard let last = zone?.split(separator: "/").last else { return nil }
        let place = last.replacingOccurrences(of: "_", with: " ")
        return place == "UTC" || place == "GMT" ? nil : place
    }

    /// "2 h 11 min", for how long you watched together.
    static func length(ms: Double) -> String {
        let minutes = max(1, Int((ms / 60_000).rounded()))
        let hours = minutes / 60
        let rest = minutes % 60
        if hours == 0 { return "\(minutes) min" }
        return rest == 0 ? "\(hours) h" : "\(hours) h \(rest) min"
    }
}
