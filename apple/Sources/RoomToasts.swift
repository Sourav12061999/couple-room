import SwiftUI

/// What happens in the room while you look at something else: a message from
/// your partner, your partner arriving, and the hearts they send. Mirrors
/// RoomAlerts in mobile/src/ui/RoomAlerts.tsx (this Mac's RoomAlerts is the
/// room's problems, so these are the toasts).
struct RoomToasts: View {
    let model: RoomModel
    let reply: () -> Void

    var body: some View {
        if let partner = model.partner {
            let name = partner.firstName
            ZStack(alignment: .top) {
                VStack(spacing: 8) {
                    if model.arrival {
                        card {
                            Avatar(letter: name)
                            Text("\(name) is in the room").font(RoomTheme.text(15, weight: .semibold))
                        }
                        .accessibilityLabel("\(name) is in the room")
                    }
                    if let peek = model.peek {
                        card {
                            Avatar(letter: name)
                            VStack(alignment: .leading, spacing: 1) {
                                Text(name).font(RoomTheme.text(13, weight: .semibold)).foregroundStyle(RoomTheme.ice)
                                Text(peek.text).font(RoomTheme.text(15)).lineLimit(2)
                            }
                            .accessibilityElement(children: .combine)
                            .accessibilityLabel("\(name) says: \(peek.text)")
                            Spacer(minLength: 8)
                            Button { model.sendHeart(); model.dismissPeek() } label: { Image(systemName: "heart.fill") }
                                .buttonStyle(RoomToolButton(lit: false))
                                .help("Send \(name) a heart back")
                                .accessibilityLabel("Send \(name) a heart back")
                            Button("Reply") { model.dismissPeek(); reply() }
                                .buttonStyle(RoomButton(primary: true, compact: true))
                                .accessibilityLabel("Reply to \(name)")
                        }
                    }
                }
                .frame(maxWidth: 460)
                .padding(14)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                FloatingHearts(count: model.heartsReceived, label: "\(name) sent a heart")
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
                    .padding(.trailing, 48).padding(.bottom, 110)
            }
        }
    }

    private func card<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        HStack(spacing: 10) { content() }
            .padding(.vertical, 10).padding(.horizontal, 14)
            .background(RoomTheme.velvet.opacity(0.95), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(RoomTheme.line) }
            .shadow(color: .black.opacity(0.5), radius: 24, y: 10)
            .accessibilityElement(children: .contain)
            .accessibilityAddTraits(.updatesFrequently)
    }
}

private struct Avatar: View {
    let letter: String

    var body: some View {
        Circle().fill(RoomTheme.ice).frame(width: 28, height: 28)
            .overlay { Text(String(letter.prefix(1)).uppercased()).font(RoomTheme.text(13, weight: .semibold)).foregroundStyle(RoomTheme.night) }
            .accessibilityHidden(true)
    }
}

/// A heart floats up the screen for each one your partner sends. With
/// reduced motion it appears in place and fades, without travelling.
struct FloatingHearts: View {
    let count: Int
    let label: String
    @State private var hearts: [Heart] = []
    @State private var seen: Int
    @State private var next = 0
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    struct Heart: Identifiable { let id: Int; let drift: CGFloat; var risen = false }

    init(count: Int, label: String) {
        self.count = count
        self.label = label
        _seen = State(initialValue: count)
    }

    var body: some View {
        ZStack {
            ForEach(hearts) { heart in
                Image(systemName: "heart.fill")
                    .font(.system(size: 34))
                    .foregroundStyle(RoomTheme.blush)
                    .opacity(heart.risen ? 0 : 0.95)
                    .offset(x: heart.drift, y: heart.risen && !reduceMotion ? -220 : 0)
                    .accessibilityHidden(true)
            }
        }
        .frame(width: 60, height: 60)
        .allowsHitTesting(false)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(hearts.isEmpty ? "" : label)
        .onChange(of: count) { _, now in
            let fresh = now - seen
            seen = now
            guard fresh > 0 else { return }
            for index in 0..<min(fresh, 3) {
                next += 1
                let id = next
                hearts.append(Heart(id: id, drift: CGFloat(index - 1) * 26 + CGFloat((id * 37) % 40) - 20))
                withAnimation(.easeOut(duration: 2.4)) {
                    if let at = hearts.firstIndex(where: { $0.id == id }) { hearts[at].risen = true }
                }
                Task {
                    try? await Task.sleep(for: .seconds(2.5))
                    hearts.removeAll { $0.id == id }
                }
            }
        }
    }
}
