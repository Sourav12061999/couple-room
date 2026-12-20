import Foundation
import Testing
@testable import RoomCore

@Suite struct PicksTests {
    private func pick(_ id: String) -> PickedTitle { PickedTitle(id: id, title: "Title \(id)", kind: "movie", poster: nil) }

    @Test func saysWhoPickedATitle() {
        let mine = [pick("a"), pick("b")]
        let theirs = [pick("b"), pick("c")]
        #expect(Picks.state(of: "a", mine: mine, theirs: theirs) == .mine)
        #expect(Picks.state(of: "c", mine: mine, theirs: theirs) == .theirs)
        #expect(Picks.state(of: "b", mine: mine, theirs: theirs) == .both)
        #expect(Picks.state(of: "z", mine: mine, theirs: theirs) == nil)
        #expect(PickState.both.isMine && PickState.both.isTheirs)
        #expect(PickState.mine.isMine && !PickState.mine.isTheirs)
    }

    @Test func decodesWhatTheRoomSends() throws {
        let json = #"{"id":"tt1","title":"Monsoon Letters","kind":"series","poster":null}"#
        let decoded = try JSONDecoder().decode(PickedTitle.self, from: Data(json.utf8))
        #expect(decoded == PickedTitle(id: "tt1", title: "Monsoon Letters", kind: "series", poster: nil))
    }

    @Test func keepsYourPartnersRatingHiddenUntilYouHaveRated() {
        #expect(RatingReveal.line(partnerName: nil, mine: 0, theirs: nil, partnerRated: false) == nil)
        #expect(RatingReveal.line(partnerName: "Blake", mine: 0, theirs: nil, partnerRated: true) == "Blake has rated it. Rate it to see theirs.")
        #expect(RatingReveal.line(partnerName: "Blake", mine: 0, theirs: nil, partnerRated: false) == "Rate it, and you’ll see Blake’s once they have too.")
        #expect(RatingReveal.line(partnerName: "Blake", mine: 4, theirs: 5, partnerRated: true) == "Blake gave it 5 stars")
        #expect(RatingReveal.line(partnerName: "Blake", mine: 4, theirs: 1, partnerRated: true) == "Blake gave it 1 star")
        #expect(RatingReveal.line(partnerName: "Blake", mine: 4, theirs: nil, partnerRated: false) == "You’ll see Blake’s rating when they rate it.")
    }
}

@Suite struct LocalTimeTests {
    @Test func formatsTheTimeInTheirZone() {
        let noonUTC = Date(timeIntervalSince1970: 1_796_731_200) // 2026-12-08 12:00 UTC
        #expect(LocalTime.time(in: "Asia/Dubai", at: noonUTC) == "4:00 PM")
        #expect(LocalTime.time(in: "Asia/Kolkata", at: noonUTC) == "5:30 PM")
        #expect(LocalTime.time(in: nil) == nil)
        #expect(LocalTime.time(in: "Nowhere/Land") == nil)
    }

    @Test func namesThePlace() {
        #expect(LocalTime.place(in: "Asia/Dubai") == "Dubai")
        #expect(LocalTime.place(in: "America/Argentina/Buenos_Aires") == "Buenos Aires")
        #expect(LocalTime.place(in: "UTC") == nil)
        #expect(LocalTime.place(in: nil) == nil)
    }

    @Test func saysHowLongAFilmWas() {
        #expect(LocalTime.length(ms: 131 * 60_000) == "2 h 11 min")
        #expect(LocalTime.length(ms: 120 * 60_000) == "2 h")
        #expect(LocalTime.length(ms: 42 * 60_000) == "42 min")
        #expect(LocalTime.length(ms: 0) == "1 min")
    }
}

@Suite struct DeviceMemoryTests {
    private func memory() -> DeviceMemory {
        let suite = "device-memory-\(UUID().uuidString)"
        return DeviceMemory(defaults: UserDefaults(suiteName: suite)!)
    }

    @Test func remembersWhichServicesYouHaveConnected() {
        let memory = memory()
        #expect(memory.connected.isEmpty)
        #expect(memory.setConnected("prime", true))
        #expect(!memory.setConnected("prime", true))
        #expect(memory.isConnected("prime"))
        #expect(memory.setConnected("prime", false))
        #expect(!memory.isConnected("prime"))
    }

    @Test func remembersTheLastMessageReadInEachRoom() {
        let memory = memory()
        #expect(memory.lastRead(room: "pair-1") == nil)
        memory.markRead(room: "pair-1", messageId: "m1")
        memory.markRead(room: "pair-2", messageId: "x1")
        #expect(memory.lastRead(room: "pair-1") == "m1")
        #expect(memory.lastRead(room: "pair-2") == "x1")
    }
}

@Suite struct MessageAlertsTests {
    private func note(_ id: String, _ user: String = "b") -> AlertMessage { AlertMessage(id: id, userId: user) }

    @Test func countsNotesLeftSinceTheLastOneYouRead() {
        let messages = [note("m0"), note("m1"), note("m2"), note("m3", "a"), note("m4")]
        #expect(MessageAlerts.waiting(in: messages, me: "a", lastRead: "m1") == 2)
        // The one you read has scrolled out of the room: everything is new.
        #expect(MessageAlerts.waiting(in: messages, me: "a", lastRead: "gone") == 4)
        // This Mac has never read any: old history isn't new.
        #expect(MessageAlerts.waiting(in: messages, me: "a", lastRead: nil) == nil)
    }

    @Test func findsYourPartnersNewMessages() {
        let before = [note("m1")]
        let after = [note("m1"), note("m2"), note("m3", "a")]
        #expect(MessageAlerts.fresh(previous: before, current: after, me: "a") == [note("m2")])
        #expect(MessageAlerts.fresh(previous: after, current: after, me: "a").isEmpty)
    }
}

@Suite struct ServiceAccountTests {
    @Test func providersNeedingNoAccountSaySo() throws {
        let json = """
        {"providers":[
          {"id":"youtube","name":"YouTube","accent":"#FF3B30","home":"https://www.youtube.com/","hosts":["youtube.com"],"watch":[],"platforms":["mac"],"account":false},
          {"id":"prime","name":"Prime Video","accent":"#1A98FF","home":"https://www.primevideo.com/","hosts":["primevideo.com"],"watch":[],"platforms":["mac"]}
        ]}
        """
        struct File: Decodable { let providers: [ProviderConfig] }
        let file = try JSONDecoder().decode(File.self, from: Data(json.utf8))
        #expect(file.providers[0].account == false)
        #expect(file.providers[1].account == true)
    }

    @Test func aDeviceMayOrMayNotSayWhatItHasConnected() throws {
        let said = try JSONDecoder().decode(DeviceInfo.self, from: Data(#"{"platform":"android","providers":["prime"],"connected":["prime"],"tz":"Asia/Dubai"}"#.utf8))
        #expect(said == DeviceInfo(platform: "android", providers: ["prime"], connected: ["prime"], tz: "Asia/Dubai"))
        let old = try JSONDecoder().decode(DeviceInfo.self, from: Data(#"{"platform":"mac","providers":["youtube"]}"#.utf8))
        #expect(old.connected == nil && old.tz == nil)
    }
}
