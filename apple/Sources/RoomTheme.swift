import CoreText
import SwiftUI

enum RoomTheme {
    static let ink = Color(red: 23 / 255, green: 24 / 255, blue: 39 / 255)
    static let slate = Color(red: 37 / 255, green: 39 / 255, blue: 65 / 255)
    static let cream = Color(red: 248 / 255, green: 240 / 255, blue: 232 / 255)
    static let lavender = Color(red: 189 / 255, green: 185 / 255, blue: 212 / 255)
    static let lilac = Color(red: 220 / 255, green: 198 / 255, blue: 255 / 255)
    static let amber = Color(red: 245 / 255, green: 190 / 255, blue: 120 / 255)
    static let line = Color.white.opacity(0.12)

    static func registerFonts() {
        for url in Bundle.main.urls(forResourcesWithExtension: "ttf", subdirectory: nil) ?? [] {
            CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        }
    }

    static func title(_ size: CGFloat) -> Font { .custom("BricolageGrotesque-Regular", size: size, relativeTo: .title) }
    static func text(_ size: CGFloat = 16) -> Font { .custom("AtkinsonHyperlegibleNext-Regular", size: size, relativeTo: .body) }
}

struct RoomBackdrop: View {
    var body: some View {
        RoomTheme.ink.overlay(alignment: .topLeading) {
            RadialGradient(colors: [RoomTheme.slate, RoomTheme.ink.opacity(0)], center: .topLeading, startRadius: 30, endRadius: 650)
        }.ignoresSafeArea().accessibilityHidden(true)
    }
}

struct RoomButton: ButtonStyle {
    var primary = false
    @Environment(\.isEnabled) private var enabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isFocused) private var focused

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(RoomTheme.text(15).weight(.semibold))
            .padding(.horizontal, 16).padding(.vertical, 11)
            .foregroundStyle(primary ? RoomTheme.ink : RoomTheme.cream)
            .background(primary ? RoomTheme.lilac : RoomTheme.slate, in: RoundedRectangle(cornerRadius: 10))
            .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(focused ? RoomTheme.amber : RoomTheme.line) }
            .opacity(enabled ? (configuration.isPressed ? 0.82 : 1) : 0.54)
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.98 : 1)
    }
}

struct RoomNotice: View {
    let message: String
    var body: some View {
        Label(message, systemImage: "info.circle")
            .font(RoomTheme.text(14))
            .foregroundStyle(RoomTheme.amber)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
    }
}

extension View {
    func roomPanel() -> some View {
        background(RoomTheme.slate.opacity(0.56), in: RoundedRectangle(cornerRadius: 18))
            .overlay { RoundedRectangle(cornerRadius: 18).strokeBorder(RoomTheme.line) }
    }

    func roomField() -> some View {
        font(RoomTheme.text())
            .textFieldStyle(.plain)
            .padding(12)
            .background(RoomTheme.ink.opacity(0.9), in: RoundedRectangle(cornerRadius: 10))
            .overlay { RoundedRectangle(cornerRadius: 10).strokeBorder(RoomTheme.line) }
    }
}
