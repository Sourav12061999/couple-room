import SwiftUI

/// The film is over: say what you thought, see what your partner thought once
/// you have, and choose what comes next. Mirrors AfterScreen in
/// mobile/src/ui/AfterScreen.tsx.
struct AfterView: View {
    let model: RoomModel

    var body: some View {
        if let item = model.snapshot?.item {
            let mine = model.myRating
            let reveal = RatingReveal.line(partnerName: model.partner?.firstName, mine: mine,
                                           theirs: model.partnerRating, partnerRated: model.partnerRated)
            ZStack {
                RoomTheme.night.opacity(0.72)
                VStack(alignment: .leading, spacing: 20) {
                    VStack(alignment: .leading, spacing: 4) {
                        if item.durationMs > 0 {
                            Text("\(LocalTime.length(ms: item.durationMs)) together")
                                .font(RoomTheme.text(13, weight: .medium)).foregroundStyle(RoomTheme.mauve)
                        }
                        Text("\(item.title), done.").font(RoomTheme.display(36))
                            .accessibilityAddTraits(.isHeader)
                    }
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Your rating").font(RoomTheme.text(15, weight: .semibold))
                        HStack(spacing: 4) {
                            ForEach(1...5, id: \.self) { stars in
                                Button { model.rate(stars) } label: {
                                    Image(systemName: stars <= mine ? "star.fill" : "star")
                                        .font(.system(size: 30))
                                        .foregroundStyle(stars <= mine ? RoomTheme.marquee : RoomTheme.mauve.opacity(0.55))
                                        .frame(width: 44, height: 44)
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("\(stars) \(stars == 1 ? "star" : "stars")")
                                .accessibilityAddTraits(mine == stars ? .isSelected : [])
                                .help("\(stars) \(stars == 1 ? "star" : "stars")")
                            }
                        }
                        .accessibilityElement(children: .contain)
                        .accessibilityLabel("Your rating")
                        if let reveal {
                            Text(reveal).font(RoomTheme.text(14))
                                .foregroundStyle(model.partnerRating != nil && mine > 0 ? RoomTheme.moonlight : RoomTheme.mauve)
                                .accessibilityAddTraits(.updatesFrequently)
                        }
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        Text("What next?").font(RoomTheme.text(15, weight: .semibold))
                        HStack(spacing: 10) {
                            Button("Another movie") { model.backToServices() }
                                .buttonStyle(RoomButton(primary: true))
                                .accessibilityHint("Back to the room to pick again")
                            Text("A game · soon").font(RoomTheme.text(14, weight: .medium)).foregroundStyle(RoomTheme.mauve)
                                .padding(.horizontal, 18).frame(minHeight: 46)
                                .overlay { Capsule().strokeBorder(RoomTheme.mauve.opacity(0.35), style: StrokeStyle(lineWidth: 1, dash: [4, 4])) }
                                .accessibilityLabel("A game, coming soon")
                        }
                        Button("Watch it again") { model.command("play") }.buttonStyle(RoomButton(.quiet, compact: true))
                    }
                }
                .padding(28)
                .frame(maxWidth: 560, alignment: .leading)
                .background(RoomTheme.velvet, in: RoundedRectangle(cornerRadius: 28, style: .continuous))
                .overlay { RoundedRectangle(cornerRadius: 28, style: .continuous).strokeBorder(RoomTheme.line) }
                .shadow(color: .black.opacity(0.5), radius: 30, y: 12)
                .padding(24)
            }
        }
    }
}
