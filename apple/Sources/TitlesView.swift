import SwiftUI

/// Pick something together: search the catalog, narrow it to a service or a
/// kind, open a card, and start it for both of you. Mirrors TitlesScreen in
/// mobile/src/ui/TitlesScreen.tsx.
struct TitlesView: View {
    let model: RoomModel
    let back: () -> Void
    /// Opens your streaming services.
    let connect: () -> Void
    @State private var search = ""
    @State private var open: TitleCard?

    /// The catalog covers these services; the rest only browse on their own site.
    private static let catalogServices: Set<String> = ["netflix", "prime", "crunchyroll", "sample"]

    var body: some View {
        let titles = model.titles
        let services = model.lobbyServices.filter { Self.catalogServices.contains($0.id) }
        let chosen = titles.service.flatMap { ProviderCatalog.bundled.provider($0) }
        VStack(spacing: 0) {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                HStack(spacing: 12) {
                    Button(action: back) { Image(systemName: "chevron.left") }
                        .buttonStyle(RoomToolButton(lit: false))
                        .help("Back to the room")
                        .accessibilityLabel("Back to the room")
                    Brand(lit: model.partnerOnline)
                    Spacer()
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text(model.partner == nil ? "Pick something to watch" : "Pick a movie together")
                        .font(RoomTheme.display(46))
                        .accessibilityAddTraits(.isHeader)
                    Text(model.partner.map { "Open a title and it starts for you and \($0.firstName)." } ?? "Open a title and it starts for you.")
                        .font(RoomTheme.text(16))
                        .foregroundStyle(RoomTheme.mauve)
                }
                RoomTextField(label: "Search titles", text: $search) { titles.setQuery(search) }
                    .frame(maxWidth: 480)
                    .task(id: search) {
                        // A pause after typing, so each letter isn't a request.
                        try? await Task.sleep(for: .milliseconds(350))
                        guard !Task.isCancelled else { return }
                        titles.setQuery(search)
                    }
                HStack(spacing: 8) {
                    Chip(title: "All services", selected: titles.service == nil) { titles.setService(nil) }
                    ForEach(services) { service in
                        Chip(title: chipTitle(service), selected: titles.service == service.id) { titles.setService(service.id) }
                    }
                }
                if let chosen, let missing = missing(chosen) {
                    HStack(spacing: 12) {
                        Text(missing).font(RoomTheme.text(14)).foregroundStyle(RoomTheme.mauve)
                        if !model.connectedTo(chosen.id) {
                            Button("Connect \(chosen.name)", action: connect).buttonStyle(RoomButton(compact: true))
                        }
                    }
                }
                HStack(spacing: 8) {
                    ForEach(TitleKindFilter.allCases, id: \.self) { kind in
                        Chip(title: kind.label, selected: titles.kind == kind) { titles.setKind(kind) }
                    }
                }
                RoomAlerts(model: model, also: titles.error)
                if titles.error != nil {
                    Button("Try again") { Task { await titles.load() } }.buttonStyle(RoomButton(compact: true))
                }
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 150, maximum: 210), spacing: 18, alignment: .top)], alignment: .leading, spacing: 22) {
                    ForEach(titles.titles) { card in
                        PosterCard(card: card, picked: model.partner == nil ? nil : model.picked(card.id),
                                   partnerInitial: model.partner.map { String($0.name.prefix(1)).uppercased() },
                                   toggle: { model.togglePick(card) }) { open = card }
                    }
                }
                if titles.loading { ProgressView().controlSize(.small).tint(RoomTheme.blush).accessibilityLabel("Loading titles") }
                if titles.loaded, !titles.loading, titles.error == nil, titles.titles.isEmpty {
                    Text("Nothing matches that. Try another search or service.")
                        .font(RoomTheme.text(16)).foregroundStyle(RoomTheme.mauve)
                }
                if titles.hasMore, !titles.loading {
                    Button(titles.loadingMore ? "Loading" : "Show more") { Task { await titles.more() } }
                        .buttonStyle(RoomButton(.secondary))
                        .disabled(titles.loadingMore)
                }
            }
            .frame(maxWidth: 1_100, alignment: .leading)
            .padding(.horizontal, 36)
            .padding(.vertical, 24)
            .frame(maxWidth: .infinity)
        }
        if model.partner != nil { MatchBar(model: model) { openMatch(titles) } }
        }
        .task { if !titles.loaded && !titles.loading { await titles.load() } }
        .sheet(item: $open) { card in
            TitleSheet(model: model, card: card, service: titles.service) { open = nil }
        }
    }

    /// The match, as a card: the one on screen if it's there, else from its name.
    private func openMatch(_ titles: TitleBrowser) {
        guard let match = model.match else { return }
        open = titles.titles.first { $0.id == match.id }
            ?? TitleCard(id: match.id, kind: match.kind, title: match.title, year: nil, overview: "", rating: nil,
                         genres: [], poster: match.poster, backdrop: nil, services: [])
    }

    /// A service one of you hasn't signed in to can't be watched together yet.
    private func missing(_ provider: ProviderConfig) -> String? {
        guard provider.account else { return nil }
        if !model.connectedTo(provider.id) { return "Connect your \(provider.name) account to watch it together." }
        if let name = model.partner?.firstName, model.partnerConnectedTo(provider.id) == false {
            return "\(name) hasn’t connected \(provider.name) yet. Ask \(name) in the call, or pick another service."
        }
        return nil
    }

    private func chipTitle(_ provider: ProviderConfig) -> String {
        guard provider.account, model.partner != nil else { return provider.name }
        let mine = model.connectedTo(provider.id)
        let theirs = model.partnerConnectedTo(provider.id)
        return provider.name + (mine && theirs != false ? " ✓" : "")
    }
}

/// The bar under the cards: a match to watch, or how the picking is going.
private struct MatchBar: View {
    let model: RoomModel
    let watch: () -> Void

    var body: some View {
        let name = model.partner?.firstName ?? "Your partner"
        let theirs = model.partnerPicks.count
        HStack(spacing: 14) {
            if let match = model.match {
                VStack(alignment: .leading, spacing: 1) {
                    Text("It’s a match").font(RoomTheme.text(13, weight: .semibold)).foregroundStyle(RoomTheme.marquee)
                    Text(match.title).font(RoomTheme.display(24)).lineLimit(1)
                }
                Spacer(minLength: 12)
                Button("Watch now", action: watch)
                    .buttonStyle(RoomButton(primary: true))
                    .accessibilityLabel("Watch now: \(match.title)")
            } else {
                Circle().fill(RoomTheme.ice).frame(width: 28, height: 28)
                    .overlay { Text(String(name.prefix(1)).uppercased()).font(RoomTheme.text(13, weight: .semibold)).foregroundStyle(RoomTheme.night) }
                    .accessibilityHidden(true)
                Text(theirs > 0
                     ? "\(name) has picked \(theirs). Tap the heart on one of them for a match."
                     : "Tap the heart on anything you’d watch. When you both pick the same one, it’s a match.")
                    .font(RoomTheme.text(14)).foregroundStyle(RoomTheme.mauve)
                Spacer(minLength: 0)
            }
        }
        .padding(.horizontal, 36).padding(.vertical, 14)
        .frame(maxWidth: .infinity)
        .background(RoomTheme.velvet.opacity(0.96))
        .overlay(alignment: .top) { Rectangle().fill(model.match == nil ? RoomTheme.line : RoomTheme.marquee.opacity(0.5)).frame(height: 1) }
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.updatesFrequently)
    }
}

/// A pill that filters the cards. Blush means it's on.
private struct Chip: View {
    let title: String
    let selected: Bool
    let action: () -> Void

    var body: some View {
        Button(title, action: action)
            .buttonStyle(ChipStyle(selected: selected))
            .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct ChipStyle: ButtonStyle {
    let selected: Bool
    @Environment(\.isFocused) private var focused

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(RoomTheme.text(14, weight: .semibold))
            .foregroundStyle(selected ? RoomTheme.night : RoomTheme.moonlight)
            .padding(.horizontal, 16)
            .frame(minHeight: 36)
            .background { Capsule().fill(selected ? RoomTheme.blush : RoomTheme.velvet.opacity(0.35)) }
            .overlay { Capsule().strokeBorder(focused ? RoomTheme.marquee : RoomTheme.blush.opacity(selected ? 1 : 0.32), lineWidth: focused ? 2 : 1) }
            .opacity(configuration.isPressed ? 0.82 : 1)
            .contentShape(Capsule())
    }
}

/// A poster with the services that have it as small lit dots. A title
/// without a picture gets its name on a lit panel instead.
private struct PosterCard: View {
    let card: TitleCard
    /// Who would watch it: you, your partner, or both (a match). Nil alone.
    let picked: PickState?
    let partnerInitial: String?
    let toggle: () -> Void
    let open: () -> Void
    private let catalog = ProviderCatalog.bundled

    private var outline: Color {
        switch picked {
        case .both: RoomTheme.marquee
        case .mine: RoomTheme.blush
        case .theirs: RoomTheme.ice
        case nil: RoomTheme.line
        }
    }

    private func accent(_ provider: String) -> Color {
        catalog.provider(provider).map(Color.init(accentOf:)) ?? RoomTheme.mauve
    }

    private var summary: String {
        let where_ = card.services.map { catalog.provider($0.provider)?.name ?? $0.provider }.joined(separator: ", ")
        let who = picked == .both ? "you both picked it" : picked == .theirs ? "your partner picked it" : picked == .mine ? "you picked it" : nil
        return [card.title, card.isSeries ? "Series" : "Movie", card.year.map(String.init), "on \(where_)", who]
            .compactMap { $0 }.joined(separator: ", ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button(action: open) {
                ZStack(alignment: .bottomLeading) {
                    poster
                    HStack(spacing: 4) {
                        ForEach(card.services, id: \.provider) { service in
                            Circle().fill(accent(service.provider)).frame(width: 8, height: 8)
                                .shadow(color: RoomTheme.night.opacity(0.9), radius: 3)
                        }
                    }
                    .padding(10)
                    .accessibilityHidden(true)
                }
                .aspectRatio(2.0 / 3.0, contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: 14))
                .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(outline, lineWidth: picked == nil ? 1 : 2) }
            }
            .buttonStyle(.plain)
            .padding(.bottom, 6)
            .accessibilityLabel(summary)
            .overlay(alignment: .topTrailing) {
                if picked != nil || partnerInitial != nil {
                    VStack(alignment: .trailing, spacing: 6) {
                        if partnerInitial != nil {
                            Button(action: toggle) {
                                Image(systemName: picked?.isMine == true ? "heart.fill" : "heart")
                                    .font(.system(size: 15, weight: .semibold))
                                    .foregroundStyle(picked?.isMine == true ? RoomTheme.night : RoomTheme.moonlight)
                                    .frame(width: 34, height: 34)
                                    .background(Circle().fill(picked?.isMine == true ? RoomTheme.blush : RoomTheme.night.opacity(0.72)))
                                    .contentShape(Circle())
                            }
                            .buttonStyle(.plain)
                            .help(picked?.isMine == true ? "Take back your pick" : "Pick this for the two of you")
                            .accessibilityLabel(picked?.isMine == true ? "Take back your pick of \(card.title)" : "Pick \(card.title)")
                            .accessibilityAddTraits(picked?.isMine == true ? .isSelected : [])
                        }
                        if picked?.isTheirs == true, let partnerInitial {
                            Text(partnerInitial).font(RoomTheme.text(12, weight: .semibold)).foregroundStyle(RoomTheme.night)
                                .frame(width: 22, height: 22).background(Circle().fill(RoomTheme.ice))
                                .accessibilityHidden(true)
                        }
                    }
                    .padding(8)
                }
            }
            Text(card.title).font(RoomTheme.text(14, weight: .medium)).foregroundStyle(RoomTheme.moonlight).lineLimit(2)
            Text([card.isSeries ? "Series" : "Movie", card.year.map(String.init)].compactMap { $0 }.joined(separator: " · "))
                .font(RoomTheme.text(13)).foregroundStyle(RoomTheme.mauve).lineLimit(1)
        }
    }

    @ViewBuilder private var poster: some View {
        let blank = ZStack(alignment: .bottomLeading) {
            RoomTheme.plush
            RadialGradient(colors: [accent(card.services.first?.provider ?? "").opacity(0.38), .clear], center: .top, startRadius: 0, endRadius: 220)
            Text(card.title).font(RoomTheme.display(20)).foregroundStyle(RoomTheme.moonlight).lineLimit(4).padding(12)
        }
        if let poster = card.poster.flatMap(URL.init(string:)) {
            AsyncImage(url: poster) { phase in
                if case .success(let image) = phase { image.resizable().scaledToFill() } else { blank }
            }
        } else {
            blank
        }
    }
}

/// A title opened: what it is, where it plays, and the button to start it
/// for both of you. A series lists its seasons and episodes; each starts on
/// its own.
private struct TitleSheet: View {
    let model: RoomModel
    let card: TitleCard
    /// The service the cards were filtered to, if any.
    let service: String?
    let close: () -> Void

    @State private var detail: TitleDetail?
    @State private var failure: String?
    @State private var season = 0
    @State private var picked: String?
    @State private var opening: String?
    private let catalog = ProviderCatalog.bundled

    private var shown: TitleCard { detail?.card ?? card }
    private var way: TitleService? { TitleQuery.playable(shown.services, preferring: picked ?? service) }
    private var hint: String { model.partner.map { "Starts for you and \($0.firstName)" } ?? "Starts for you" }

    private func name(_ provider: String) -> String { catalog.provider(provider)?.name ?? provider }

    /// Why this way of watching can't start, or nil when it can.
    private func reason(_ entry: TitleService?) -> String? {
        guard let entry else { return "Not on a service you can open yet" }
        guard let provider = catalog.provider(entry.provider) else { return "Not on this device yet" }
        return model.availability(provider).reason
    }

    private func start(_ entry: TitleService?, _ label: String) {
        guard let entry, let url = entry.url else { return }
        opening = label
        model.chooseTitle(provider: entry.provider, url: url, title: label)
    }

    var body: some View {
        let seasons = detail?.seasons ?? []
        let current = seasons.indices.contains(season) ? seasons[season] : seasons.first
        let whole = !shown.isSeries || (detail != nil && seasons.isEmpty)
        let openable = shown.services.filter { $0.url != nil }
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .top, spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(shown.title).font(RoomTheme.display(36)).accessibilityAddTraits(.isHeader)
                    Text(facts).font(RoomTheme.text(14)).foregroundStyle(RoomTheme.mauve)
                }
                Spacer()
                Button("Close", action: close).buttonStyle(RoomButton(.quiet, compact: true)).keyboardShortcut(.cancelAction)
                    .accessibilityLabel("Close \(shown.title)")
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let backdrop = (shown.backdrop ?? shown.poster).flatMap(URL.init(string:)) {
                        AsyncImage(url: backdrop) { phase in
                            if case .success(let image) = phase { image.resizable().scaledToFill() } else { RoomTheme.plush }
                        }
                        .aspectRatio(16.0 / 9.0, contentMode: .fit)
                        .clipShape(RoundedRectangle(cornerRadius: 18))
                        .accessibilityHidden(true)
                    }
                    if !shown.genres.isEmpty {
                        Text(shown.genres.joined(separator: " · ")).font(RoomTheme.text(14, weight: .medium)).foregroundStyle(RoomTheme.marquee)
                    }
                    if !shown.overview.isEmpty { Text(shown.overview).font(RoomTheme.text(16)).foregroundStyle(RoomTheme.moonlight) }
                    if let cast = detail?.cast, !cast.isEmpty {
                        Text("With \(cast.joined(separator: ", "))").font(RoomTheme.text(14)).foregroundStyle(RoomTheme.mauve)
                    }
                    if openable.count > 1 {
                        HStack(spacing: 8) {
                            ForEach(openable, id: \.provider) { entry in
                                Button("Watch on \(name(entry.provider))") { picked = entry.provider }
                                    .buttonStyle(SheetChip(selected: way?.provider == entry.provider))
                                    .accessibilityAddTraits(way?.provider == entry.provider ? .isSelected : [])
                            }
                        }
                    }
                    if let failure, detail == nil { RoomNotice(message: failure, calm: true) }
                    if whole {
                        VStack(alignment: .leading, spacing: 8) {
                            Button(opening == shown.title ? "Opening" : "Watch together") { start(way, shown.title) }
                                .buttonStyle(RoomButton(primary: true))
                                .disabled(reason(way) != nil || opening != nil)
                                .accessibilityLabel("Watch \(shown.title) together")
                                .accessibilityHint(hint)
                            Text(reason(way) ?? "\(hint), on \(name(way?.provider ?? ""))")
                                .font(RoomTheme.text(14)).foregroundStyle(reason(way) == nil ? RoomTheme.mauve : RoomTheme.ember)
                        }
                    }
                    if shown.isSeries && detail == nil && failure == nil { ProgressView().controlSize(.small).tint(RoomTheme.blush) }
                    if let current { seasonsView(seasons, current) }
                    if let error = model.error { RoomNotice(message: error) }
                }
            }
        }
        .padding(28)
        .frame(minWidth: 620, idealWidth: 700, minHeight: 560, idealHeight: 720)
        .background(RoomTheme.velvet)
        .task(id: card.id) {
            do { detail = try await model.titles.detail(card.id) }
            catch { failure = error.localizedDescription }
        }
        .onChange(of: model.error) { _, new in if new != nil { opening = nil } }
        .task(id: opening) {
            guard opening != nil else { return }
            try? await Task.sleep(for: .seconds(8))
            opening = nil
        }
    }

    private var facts: String {
        [shown.isSeries ? "Series" : "Movie", shown.year.map(String.init), detail?.runtimeMin.map { "\($0) min" },
         shown.rating.map { "\($0)% liked" }].compactMap { $0 }.joined(separator: " · ")
    }

    @ViewBuilder private func seasonsView(_ seasons: [TitleSeason], _ current: TitleSeason) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            if seasons.count > 1 {
                HStack(spacing: 8) {
                    ForEach(Array(seasons.enumerated()), id: \.element.id) { index, entry in
                        Button(entry.title) { season = index }
                            .buttonStyle(SheetChip(selected: entry.id == current.id))
                            .accessibilityAddTraits(entry.id == current.id ? .isSelected : [])
                    }
                }
            } else {
                Text(current.title).font(RoomTheme.display(26)).accessibilityAddTraits(.isHeader)
            }
            Text(hint).font(RoomTheme.text(14)).foregroundStyle(RoomTheme.mauve)
            if current.episodes.isEmpty {
                Text("No episodes listed for this season yet.").font(RoomTheme.text(15)).foregroundStyle(RoomTheme.mauve)
            }
            ForEach(current.episodes) { episode in
                let entry = TitleQuery.playable(episode.services, preferring: picked ?? service)
                let why = reason(entry)
                let label = "\(card.title), season \(current.number) episode \(episode.number)"
                Divider().overlay(RoomTheme.line)
                HStack(alignment: .center, spacing: 14) {
                    Text("\(episode.number)").font(RoomTheme.text(16, weight: .semibold)).foregroundStyle(RoomTheme.marquee).frame(width: 28)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(episode.title).font(RoomTheme.text(16, weight: .medium)).foregroundStyle(RoomTheme.moonlight).lineLimit(2)
                        if !episode.overview.isEmpty {
                            Text(episode.overview).font(RoomTheme.text(13)).foregroundStyle(RoomTheme.mauve).lineLimit(2)
                        }
                        if let why { Text(why).font(RoomTheme.text(13)).foregroundStyle(RoomTheme.ember) }
                    }
                    Spacer(minLength: 8)
                    Button(opening == label ? "Opening" : "Watch") { start(entry, label) }
                        .buttonStyle(RoomButton(primary: true, compact: true))
                        .disabled(why != nil || opening != nil)
                        .accessibilityLabel("Watch \(episode.title), season \(current.number) episode \(episode.number), together")
                }
            }
        }
    }
}

private struct SheetChip: ButtonStyle {
    let selected: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(RoomTheme.text(14, weight: .semibold))
            .foregroundStyle(selected ? RoomTheme.night : RoomTheme.moonlight)
            .padding(.horizontal, 16)
            .frame(minHeight: 36)
            .background { Capsule().fill(selected ? RoomTheme.blush : RoomTheme.velvet.opacity(0.35)) }
            .overlay { Capsule().strokeBorder(RoomTheme.blush.opacity(selected ? 1 : 0.32)) }
            .opacity(configuration.isPressed ? 0.82 : 1)
    }
}
