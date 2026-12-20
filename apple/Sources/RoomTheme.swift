import CoreText
import SwiftUI

/// The private-screening look, shared with mobile/src/ui/theme.ts and the
/// download site: a velvet room, one glowing screen, two seats. Blush marks
/// your own actions; marquee gold appears only when you're together.
enum RoomTheme {
    static let night = Color(hex: 0x120B16)
    static let velvet = Color(hex: 0x1D1322)
    static let curtain = Color(hex: 0x3B2236)
    static let plush = Color(hex: 0x2A1C31)
    static let blush = Color(hex: 0xF4A6A0)
    static let marquee = Color(hex: 0xE9C98F)
    static let moonlight = Color(hex: 0xF5EDE3)
    static let mauve = Color(hex: 0xBBAEB8)
    static let ember = Color(hex: 0xFF9C93)
    /// Your partner's colour in picks and messages, and "connected" in green.
    static let ice = Color(hex: 0x9FCBF6)
    static let ok = Color(hex: 0x9EE6B5)
    static let line = blush.opacity(0.16)
    static let surface = plush.opacity(0.42)

    enum Weight { case regular, medium, semibold }

    static func registerFonts() {
        for url in Bundle.main.urls(forResourcesWithExtension: "ttf", subdirectory: nil) ?? [] {
            CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        }
    }

    /// Bodoni Moda italic: titles, film names and your names.
    static func display(_ size: CGFloat) -> Font {
        .custom("BodoniModa-MediumItalic", size: size, relativeTo: .largeTitle)
    }

    /// Manrope: controls, status and everything you read at a glance. The
    /// design reads in Medium, with SemiBold and Bold for labels.
    static func text(_ size: CGFloat = 16, weight: Weight = .regular) -> Font {
        let name = switch weight {
        case .regular: "Manrope-Medium"
        case .medium: "Manrope-SemiBold"
        case .semibold: "Manrope-Bold"
        }
        return .custom(name, size: size, relativeTo: .body)
    }
}

extension Color {
    init(hex: UInt32) {
        self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }

    /// A service's accent, for glows and accent lines only.
    init(accentOf provider: ProviderConfig) {
        self.init(hex: provider.accentRGB)
    }
}

/// A small control in the room's bars: icon, or icon and label, in a quiet
/// capsule. Lit (blush) while the thing it controls is on.
struct RoomToolButton: ButtonStyle {
    var lit = false
    @Environment(\.isEnabled) private var enabled
    @Environment(\.isFocused) private var focused
    @State private var hovering = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(RoomTheme.text(13, weight: .medium))
            .foregroundStyle(lit ? RoomTheme.night : RoomTheme.moonlight)
            .padding(.horizontal, 11)
            .frame(minWidth: 34, minHeight: 34)
            .background {
                Capsule().fill(lit ? RoomTheme.blush : RoomTheme.moonlight.opacity(hovering || configuration.isPressed ? 0.12 : 0.06))
            }
            .overlay { Capsule().strokeBorder(focused ? RoomTheme.marquee : RoomTheme.line, lineWidth: focused ? 2 : 1) }
            .contentShape(Capsule())
            .opacity(enabled ? 1 : 0.4)
            .onHover { hovering = $0 && enabled }
    }
}

/// The house lights are down; the screen's glow falls from the top.
struct RoomBackdrop: View {
    var body: some View {
        RoomTheme.velvet
            .overlay {
                EllipticalGradient(colors: [RoomTheme.curtain, RoomTheme.velvet.opacity(0)],
                                   center: UnitPoint(x: 0.5, y: -0.1), startRadiusFraction: 0, endRadiusFraction: 0.62)
            }
            .ignoresSafeArea()
            .accessibilityHidden(true)
    }
}

struct RoomButton: ButtonStyle {
    enum Kind { case primary, secondary, quiet, danger }

    var kind: Kind
    var compact: Bool
    @Environment(\.isEnabled) private var enabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.isFocused) private var focused

    init(primary: Bool = false, compact: Bool = false) {
        self.kind = primary ? .primary : .secondary
        self.compact = compact
    }

    init(_ kind: Kind, compact: Bool = false) {
        self.kind = kind
        self.compact = compact
    }

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(RoomTheme.text(compact ? 14 : 16, weight: .semibold))
            .labelStyle(.titleOnly)
            .padding(.horizontal, kind == .quiet ? 10 : compact ? 16 : 22)
            .padding(.vertical, compact ? 8 : 13)
            .frame(minHeight: compact ? 36 : 46)
            .foregroundStyle(ink)
            .background { Capsule().fill(fill) }
            .overlay { Capsule().strokeBorder(focused ? RoomTheme.marquee : border, lineWidth: focused ? 2 : 1) }
            .shadow(color: kind == .primary ? RoomTheme.blush.opacity(0.22) : .clear, radius: 14, y: 6)
            .contentShape(Capsule())
            .opacity(enabled ? (configuration.isPressed ? 0.82 : 1) : 0.42)
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.98 : 1)
    }

    private var ink: Color {
        switch kind {
        case .primary: RoomTheme.night
        case .secondary: RoomTheme.moonlight
        case .quiet: RoomTheme.blush
        case .danger: RoomTheme.ember
        }
    }

    private var fill: Color {
        switch kind {
        case .primary: RoomTheme.blush
        case .secondary: RoomTheme.velvet.opacity(0.35)
        case .quiet, .danger: .clear
        }
    }

    private var border: Color {
        switch kind {
        case .primary, .quiet: .clear
        case .secondary: RoomTheme.blush.opacity(0.42)
        case .danger: RoomTheme.ember.opacity(0.45)
        }
    }
}

struct RoomNotice: View {
    let message: String
    var calm = false

    var body: some View {
        HStack(alignment: .top, spacing: 10) {
            Circle().fill(color).frame(width: 7, height: 7).padding(.top, 8)
            Text(message).font(RoomTheme.text(15)).foregroundStyle(color)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private var color: Color { calm ? RoomTheme.mauve : RoomTheme.ember }
}

/// A text field on the velvet: dark, rounded, with a blush edge when focused.
struct RoomTextField: View {
    let label: String
    @Binding var text: String
    var large = false
    var submit: () -> Void = {}
    @FocusState private var focused: Bool

    var body: some View {
        TextField(label, text: $text, prompt: Text(label).foregroundStyle(RoomTheme.mauve.opacity(0.62)))
            .font(large ? RoomTheme.text(28, weight: .medium) : RoomTheme.text(17))
            .tracking(large ? 10 : 0)
            .multilineTextAlignment(large ? .center : .leading)
            .textFieldStyle(.plain)
            .foregroundStyle(RoomTheme.moonlight)
            .focused($focused)
            .padding(.horizontal, 18)
            .padding(.vertical, large ? 16 : 14)
            .background(RoomTheme.night.opacity(0.55), in: RoundedRectangle(cornerRadius: 16))
            .overlay { RoundedRectangle(cornerRadius: 16).strokeBorder(focused ? RoomTheme.blush : RoomTheme.line) }
            .onSubmit(submit)
    }
}

/// Two rings, one for each of you. Lit when you're both in the room.
struct Rings: View {
    var size: CGFloat = 28
    var lit = false

    var body: some View {
        let width = max(1.5, size / 14)
        ZStack(alignment: .leading) {
            Circle().strokeBorder(lit ? RoomTheme.marquee : RoomTheme.blush, lineWidth: width)
                .background(Circle().fill(lit ? RoomTheme.marquee.opacity(0.14) : .clear))
                .frame(width: size, height: size)
            Circle().strokeBorder(lit ? RoomTheme.marquee : RoomTheme.mauve, lineWidth: width)
                .background(Circle().fill(lit ? RoomTheme.marquee.opacity(0.14) : .clear))
                .frame(width: size, height: size)
                .offset(x: size * 0.6)
        }
        .frame(width: size * 1.6, height: size, alignment: .leading)
        .shadow(color: lit ? RoomTheme.marquee.opacity(0.55) : .clear, radius: 8)
        .accessibilityHidden(true)
    }
}

/// A cinema seat: a backrest with the person's initial over its cushion.
/// Empty until they arrive; both seats glow gold when you're together.
struct SeatView: View {
    let name: String?
    let present: Bool
    let together: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let edge = together ? RoomTheme.marquee : present ? RoomTheme.blush : RoomTheme.mauve.opacity(0.35)
        let backrest = UnevenRoundedRectangle(topLeadingRadius: 24, bottomLeadingRadius: 10, bottomTrailingRadius: 10, topTrailingRadius: 24)
        VStack(spacing: 4) {
            backrest.fill(present ? RoomTheme.plush : .clear)
                .overlay { backrest.stroke(edge, lineWidth: 1.5) }
                .overlay {
                    if present, let name {
                        Text(String(name.prefix(1)).uppercased())
                            .font(RoomTheme.display(28))
                            .foregroundStyle(together ? RoomTheme.marquee : RoomTheme.moonlight)
                    }
                }
                .frame(width: 66, height: 54)
                .shadow(color: together ? RoomTheme.marquee.opacity(0.35) : .clear, radius: 12)
            Capsule().fill(present ? edge : RoomTheme.mauve.opacity(0.18)).frame(width: 80, height: 10)
        }
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.8), value: together)
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.5), value: present)
        .accessibilityHidden(true)
    }
}

extension View {
    func roomPanel(_ radius: CGFloat = 24) -> some View {
        background(RoomTheme.surface, in: RoundedRectangle(cornerRadius: radius))
            .overlay { RoundedRectangle(cornerRadius: radius).strokeBorder(RoomTheme.line) }
    }
}
