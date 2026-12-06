import SwiftUI

@main
struct CoupleRoomApp: App {
    @State private var model = AccountModel()
    @Environment(\.scenePhase) private var scenePhase

    init() { RoomTheme.registerFonts() }

    var body: some Scene {
        WindowGroup {
            ZStack {
                RoomBackdrop()
                if let room = model.room {
                    WatchRoomView(model: room, leave: model.leaveRoom)
                } else if model.restoring {
                    ProgressView("Loading your account")
                } else if let account = model.account {
                    PartnerView(model: model, account: account)
                } else {
                    SignInView(model: model)
                }
            }
            .foregroundStyle(RoomTheme.cream)
            .tint(RoomTheme.lilac)
            .preferredColorScheme(.dark)
            .task { await model.restore() }
            .onChange(of: scenePhase) { _, phase in
                if phase == .background { model.room?.close() }
                if phase == .active { model.room?.open() }
            }
            #if os(macOS)
            .frame(minWidth: 680, minHeight: 520)
            #endif
        }
        #if os(macOS)
        .defaultSize(width: 1180, height: 770)
        #endif
    }
}
