import SwiftUI

struct WatchRoomView: View {
    let model: RoomModel
    let leave: () -> Void
    @State private var showChat = false

    var body: some View {
        GeometryReader { geometry in
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    header
                    if geometry.size.width > 980 && showChat {
                        HStack(alignment: .top, spacing: 18) {
                            mainColumn
                            RoomChat(model: model).frame(width: 290)
                        }
                    } else {
                        mainColumn
                        if showChat { RoomChat(model: model) }
                    }
                }
                .frame(maxWidth: 1_280)
                .padding(.horizontal, geometry.size.width > 800 ? 32 : 18)
                .padding(.vertical, 26)
                .frame(maxWidth: .infinity)
            }
        }
    }

    private var header: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 14) {
                heading
                Spacer(minLength: 20)
                roomActions
            }
            VStack(alignment: .leading, spacing: 12) {
                heading
                roomActions
            }
        }
    }

    private var heading: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(model.snapshot?.item?.title ?? "Your watch room").font(RoomTheme.title(38))
            Text(model.status).font(RoomTheme.text(15)).foregroundStyle(RoomTheme.lavender)
        }
    }

    private var roomActions: some View {
        HStack(spacing: 8) {
            Button { model.toggleMicrophone() } label: {
                Label(model.microphone ? "Mute mic" : "Turn on mic", systemImage: model.microphone ? "mic.fill" : "mic.slash")
            }.buttonStyle(RoomButton()).disabled(!model.partnerOnline)
            Button { showChat.toggle() } label: {
                Label(showChat ? "Close chat" : "Chat", systemImage: "bubble.left.and.bubble.right")
            }.buttonStyle(RoomButton())
            Button("Leave", action: leave).buttonStyle(RoomButton())
        }
    }

    private var mainColumn: some View {
        VStack(alignment: .leading, spacing: 12) {
            stage
            seats
            if let snapshot = model.snapshot, snapshot.phase == "playback", let item = snapshot.item {
                PlaybackControls(model: model, snapshot: snapshot, item: item)
            }
            if let error = model.error { RoomNotice(message: error) }
            if model.mediaNeedsReconnect {
                Button("Reconnect live media") { model.reconnectMedia() }.buttonStyle(RoomButton())
            }
            if !model.connected {
                HStack {
                    Button("Reconnect") { model.open() }.buttonStyle(RoomButton())
                    Button("Use this device") { model.close(); model.open(takeover: true) }.buttonStyle(RoomButton())
                }
            }
        }.frame(maxWidth: .infinity)
    }

    @ViewBuilder private var stage: some View {
        if let snapshot = model.snapshot {
            switch snapshot.phase {
            case "playback":
                NativeVideoView(player: model.playback.player)
                    .aspectRatio(16.0 / 9, contentMode: .fit)
                    .background(Color.black)
                    .clipShape(RoundedRectangle(cornerRadius: 18))
                    .accessibilityLabel("Your video")
            case "closingShare":
                VStack(spacing: 14) {
                    ProgressView()
                    Text("Stopping screen share").font(RoomTheme.title(25))
                    if model.isLead && !model.ownsShare && !snapshot.share.acknowledged.contains(model.me.id) {
                        RoomNotice(message: "Stop sharing on the device that started the share.")
                    }
                    if let error = model.error, model.ownsShare {
                        RoomNotice(message: error)
                        Button("Retry stopping share") { model.stopSharing() }.buttonStyle(RoomButton())
                    }
                }.padding(25).frame(maxWidth: .infinity, minHeight: 225).roomPanel()
            default:
                if model.isLead {
                    DiscoveryStage(model: model, share: snapshot.share)
                        .background(RoomCaptureWindow(media: model.media))
                } else if snapshot.share.status == "live" {
                    RoomRemoteVideo(media: model.media)
                        .aspectRatio(16.0 / 9, contentMode: .fit)
                        .clipShape(RoundedRectangle(cornerRadius: 18))
                        .accessibilityLabel("\(model.partner.name)’s shared browsing screen")
                } else {
                    VStack(spacing: 9) {
                        Image(systemName: "rectangle.on.rectangle").font(.system(size: 26, weight: .light)).accessibilityHidden(true)
                        Text(snapshot.share.status == "starting" ? "Connecting screen share" : "\(model.partner.name) is choosing a video")
                            .font(RoomTheme.title(25)).multilineTextAlignment(.center)
                    }.padding(24).frame(maxWidth: .infinity, minHeight: 225).roomPanel()
                }
            }
        } else {
            ProgressView("Connecting to your room").frame(maxWidth: .infinity, minHeight: 230).roomPanel()
        }
    }

    private var seats: some View {
        HStack(spacing: 8) {
            seat(model.me, own: true, trailing: false)
            if model.snapshot?.item != nil {
                Text(readableTime(model.playback.displayMs))
                    .font(RoomTheme.title(24).monospacedDigit())
                    .accessibilityLabel("Shared time \(readableTime(model.playback.displayMs))")
            } else {
                Image(systemName: "link").font(.system(size: 15, weight: .light)).foregroundStyle(RoomTheme.lavender)
                    .accessibilityHidden(true)
            }
            seat(model.partner, own: false, trailing: true)
        }.padding(.vertical, 11).padding(.horizontal, 13).roomPanel()
    }

    private func seat(_ user: RoomUser, own: Bool, trailing: Bool) -> some View {
        let player = model.snapshot?.players[user.id]
        let state = player?.description ?? "Connecting"
        return VStack(alignment: trailing ? .trailing : .leading, spacing: 3) {
            Text(own ? "You" : user.name).font(RoomTheme.text(16).weight(.semibold)).lineLimit(1)
            Text(state).font(RoomTheme.text(13))
                .foregroundStyle(player?.status == "buffering" || player?.status == "blocked" ? RoomTheme.amber : RoomTheme.lavender)
        }
        .frame(maxWidth: .infinity, alignment: trailing ? .trailing : .leading)
        .accessibilityElement(children: .combine)
    }
}

private struct DiscoveryStage: View {
    let model: RoomModel
    let share: ShareState

    var body: some View {
        VStack(alignment: .leading, spacing: 15) {
            ViewThatFits(in: .horizontal) {
                HStack { title; Spacer(); controls }
                VStack(alignment: .leading, spacing: 9) { title; controls }
            }
            if let catalog = model.catalog {
                ForEach(catalog.items) { item in
                    Button { model.choose(item) } label: {
                        HStack(spacing: 14) {
                            ZStack {
                                RoundedRectangle(cornerRadius: 9).fill(RoomTheme.ink)
                                Image(systemName: "play.rectangle").font(.system(size: 24, weight: .light)).foregroundStyle(RoomTheme.lilac)
                            }.frame(width: 78, height: 52).accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 4) {
                                Text(item.title).font(RoomTheme.title(22)).foregroundStyle(RoomTheme.cream)
                                Text("Test video · \(readableTime(item.durationMs))").font(RoomTheme.text(14)).foregroundStyle(RoomTheme.lavender)
                            }
                            Spacer()
                            Image(systemName: "arrow.right").foregroundStyle(RoomTheme.lilac).accessibilityHidden(true)
                        }.padding(10).contentShape(Rectangle())
                    }.buttonStyle(.plain).roomPanel().accessibilityHint("Loads this video on both devices")
                }
                ForEach(catalog.providers) { provider in
                    HStack {
                        Text(provider.name).font(RoomTheme.text(15))
                        Spacer()
                        if provider.status == "approval-required" {
                            Text("Awaiting provider access").font(RoomTheme.text(13)).foregroundStyle(RoomTheme.lavender)
                        }
                    }.padding(.horizontal, 2)
                }
            } else {
                Button("Load videos") { Task { await model.refreshCatalog() } }.buttonStyle(RoomButton())
            }
        }.padding(20).frame(maxWidth: .infinity, alignment: .leading).roomPanel()
    }

    private var title: some View {
        VStack(alignment: .leading, spacing: 3) {
            Text("Choose a video").font(RoomTheme.title(26))
            if share.status != "off" {
                Text(share.status == "live" ? "Your screen is live" : "Starting screen share")
                    .font(RoomTheme.text(14)).foregroundStyle(RoomTheme.amber)
            }
        }
    }

    private var controls: some View {
        HStack(spacing: 8) {
            if share.status == "off" {
                Button("Share screen") { model.startSharing() }.buttonStyle(RoomButton(primary: true)).disabled(!model.partnerOnline)
                Button("Pass control") { model.command("pass") }.buttonStyle(RoomButton()).disabled(!model.partnerOnline)
            } else {
                Button("Stop sharing") { model.stopSharing() }.buttonStyle(RoomButton())
            }
        }
    }
}

private struct PlaybackControls: View {
    let model: RoomModel
    let snapshot: RoomSnapshot
    let item: CatalogItem
    @State private var seekPosition: Double?
    @State private var dragging = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Slider(value: Binding(get: { min(seekPosition ?? model.playback.displayMs, item.durationMs) }, set: { value in
                if dragging { seekPosition = value } else { model.seek(value) }
            }),
                   in: 0...max(1, item.durationMs), onEditingChanged: { editing in
                dragging = editing
                if !editing, let value = seekPosition { model.seek(value); seekPosition = nil }
            }).accessibilityLabel("Shared playback position")
            HStack(spacing: 10) {
                Button(snapshot.timeline.intent ? "Pause both" : "Play together") {
                    model.command(snapshot.timeline.intent ? "pause" : "play")
                }.buttonStyle(RoomButton(primary: true))
                Text(readableTime(item.durationMs)).font(RoomTheme.text(14).monospacedDigit()).foregroundStyle(RoomTheme.lavender)
                Spacer()
                if snapshot.players[model.me.id]?.status == "blocked" {
                    Button("Retry playback") { model.seek(snapshot.timeline.positionMs) }.buttonStyle(RoomButton())
                }
                if model.isLead {
                    Button("Choose another video") { model.command("return") }.buttonStyle(RoomButton())
                }
            }
        }.padding(12).roomPanel()
    }
}

private struct RoomChat: View {
    let model: RoomModel
    @State private var draft = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Chat").font(RoomTheme.title(24))
            ScrollViewReader { proxy in
                ScrollView {
                    VStack(alignment: .leading, spacing: 8) {
                        if messages.isEmpty { Text("Messages you send here are visible to both of you.").font(RoomTheme.text(14)).foregroundStyle(RoomTheme.lavender) }
                        ForEach(messages) { message in
                            VStack(alignment: .leading, spacing: 3) {
                                Text(message.userId == model.me.id ? "You" : model.partner.name)
                                    .font(RoomTheme.text(13).weight(.semibold)).foregroundStyle(RoomTheme.lilac)
                                Text(message.text).font(RoomTheme.text(15)).textSelection(.enabled)
                            }.frame(maxWidth: .infinity, alignment: .leading).padding(8)
                                .background(RoomTheme.ink.opacity(0.62), in: RoundedRectangle(cornerRadius: 8))
                        }
                        Color.clear.frame(height: 1).id("latestMessage")
                    }
                }.frame(minHeight: 150, maxHeight: 290).onChange(of: messages.last?.id, initial: true) { _, _ in
                    proxy.scrollTo("latestMessage", anchor: .bottom)
                }
            }
            HStack(spacing: 7) {
                TextField("Message", text: $draft).roomField().onSubmit(send)
                Button(action: send) { Image(systemName: "arrow.up").accessibilityLabel("Send message") }
                    .buttonStyle(RoomButton(primary: true)).disabled(!canSend)
            }
        }.padding(15).roomPanel()
    }

    private var messages: [ChatMessage] { model.snapshot?.messages ?? [] }
    private var canSend: Bool { model.connected && draft.count <= 500 && !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    private func send() {
        guard canSend else { return }
        model.sendMessage(draft)
        draft = ""
    }
}

private func readableTime(_ ms: Double) -> String {
    let count = Int(max(0, ms) / 1_000)
    return String(format: "%d:%02d", count / 60, count % 60)
}
