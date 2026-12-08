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
                // Home is the room: signed-in people go straight in.
                if let room = model.room {
                    WatchRoomView(model: room, account: model)
                } else if model.restoring || model.account != nil || model.hasSession {
                    // Signed in on this Mac but the server couldn't be reached: keep
                    // trying, so the window finds its way in once there's a connection.
                    let waiting = !model.restoring && model.account == nil
                    VStack(spacing: 16) {
                        Rings(size: 30)
                        Text(waiting ? "Waiting for a connection" : "Opening your room").font(RoomTheme.text(16)).foregroundStyle(RoomTheme.mauve)
                        ProgressView().controlSize(.small).tint(RoomTheme.blush)
                        if waiting {
                            Text("You’re still signed in. Couple Room opens as soon as it can connect.")
                                .font(RoomTheme.text(15)).foregroundStyle(RoomTheme.mauve).multilineTextAlignment(.center).frame(maxWidth: 380)
                        }
                        if let error = model.error, !model.restoring {
                            RoomNotice(message: error).fixedSize()
                        }
                        if waiting {
                            HStack(spacing: 12) {
                                Button("Try again") { Task { await model.reconnect() } }.buttonStyle(RoomButton(primary: true))
                                Button("Use a different account") { model.forgetSession() }.buttonStyle(RoomButton(.quiet))
                            }
                        }
                    }
                    .task(id: waiting) {
                        guard waiting else { return }
                        while !Task.isCancelled {
                            try? await Task.sleep(for: .seconds(6))
                            if Task.isCancelled { break }
                            await model.reconnect()
                        }
                    }
                } else {
                    SignInView(model: model)
                }
            }
            .foregroundStyle(RoomTheme.moonlight)
            .tint(RoomTheme.blush)
            .preferredColorScheme(.dark)
            .task { await model.restore() }
            .onChange(of: scenePhase) { _, phase in
                if phase == .background { model.room?.close() }
                if phase == .active { model.room?.open() }
            }
            #if os(macOS)
            .frame(minWidth: 900, minHeight: 600)
            #endif
        }
        #if os(macOS)
        .defaultSize(width: 1_180, height: 770)
        #endif
    }
}
