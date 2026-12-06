import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { RTCView } from 'react-native-webrtc';
import { displayName, playerDescription, type RoomUser, type ShareState } from '../core/protocol.ts';
import type { RoomSession } from '../core/room-session.ts';
import type { WebRtcMedia } from '../native/webrtc-media.ts';
import { RoomVideo, type NativeVideoAdapter } from '../native/video.tsx';
import { ChatPanel } from './ChatPanel.tsx';
import { Button, Notice, Panel } from './components.tsx';
import { PlaybackControls } from './PlaybackControls.tsx';
import { colors, readableTime, text, title } from './theme.ts';
import { useObservable } from './useObservable.ts';

// Copies WatchRoomView in apple/Sources/WatchRoomView.swift. On Android the
// lead's share captures this screen, so the catalog stays inside the app.
export function RoomScreen({ room, video, media, onLeave }: {
  room: RoomSession;
  video: NativeVideoAdapter;
  media: WebRtcMedia;
  onLeave: () => void;
}) {
  useObservable(room);
  useObservable(media);
  const [showChat, setShowChat] = useState(false);
  const { width } = useWindowDimensions();
  const sideChat = width > 980 && showChat;
  const snapshot = room.snapshot;

  const mainColumn = (
    <View style={styles.main}>
      <Stage room={room} video={video} media={media} />
      <Seats room={room} />
      {snapshot && snapshot.phase === 'playback' && snapshot.item ? (
        <PlaybackControls room={room} snapshot={snapshot} item={snapshot.item} />
      ) : null}
      {room.error ? <Notice message={room.error} /> : null}
      {room.mediaNeedsReconnect ? <Button title="Reconnect live media" onPress={() => room.reconnectMedia()} style={styles.start} /> : null}
      {!room.connected ? (
        <View style={styles.row}>
          <Button title="Reconnect" onPress={() => room.open()} />
          <Button title="Use this device" onPress={() => { room.close(); room.open(true); }} />
        </View>
      ) : null}
    </View>
  );

  return (
    <ScrollView contentContainerStyle={[styles.scroll, { paddingHorizontal: width > 800 ? 32 : 18 }]} keyboardShouldPersistTaps="handled">
      <View style={styles.page}>
        <View style={styles.header}>
          <View style={styles.heading}>
            <Text style={title(34)} accessibilityRole="header">{snapshot?.item?.title ?? 'Your watch room'}</Text>
            <Text style={text(15, colors.lavender)} accessibilityLiveRegion="polite">{room.status}</Text>
          </View>
          <View style={styles.row}>
            <Button title={room.microphone ? 'Mute mic' : 'Turn on mic'} onPress={() => room.toggleMicrophone()} disabled={!room.partnerOnline} />
            <Button title={showChat ? 'Close chat' : 'Chat'} onPress={() => setShowChat(!showChat)} />
            <Button title="Leave" onPress={onLeave} />
          </View>
        </View>
        {sideChat ? (
          <View style={styles.split}>
            {mainColumn}
            <View style={styles.side}><ChatPanel room={room} /></View>
          </View>
        ) : (
          <>
            {mainColumn}
            {showChat ? <ChatPanel room={room} /> : null}
          </>
        )}
      </View>
    </ScrollView>
  );
}

function Stage({ room, video, media }: { room: RoomSession; video: NativeVideoAdapter; media: WebRtcMedia }) {
  const snapshot = room.snapshot;
  if (!snapshot) {
    return (
      <Panel style={styles.placeholder}>
        <ActivityIndicator color={colors.lilac} />
        <Text style={text(16, colors.lavender)}>Connecting to your room</Text>
      </Panel>
    );
  }
  const partnerName = displayName(room.partner);
  switch (snapshot.phase) {
    case 'playback':
      return <RoomVideo adapter={video} label="Your video" />;
    case 'closingShare':
      return (
        <Panel style={styles.placeholder}>
          <ActivityIndicator color={colors.lilac} />
          <Text style={title(25)}>Stopping screen share</Text>
          {room.isLead && !room.ownsShare && !snapshot.share.acknowledged.includes(room.me.id) ? (
            <Notice message="Stop sharing on the device that started the share." />
          ) : null}
          {room.error && room.ownsShare ? (
            <>
              <Notice message={room.error} />
              <Button title="Retry stopping share" onPress={() => room.stopSharing()} />
            </>
          ) : null}
        </Panel>
      );
    default:
      if (room.isLead) return <DiscoveryStage room={room} share={snapshot.share} />;
      if (snapshot.share.status === 'live') {
        return (
          <RemoteShare
            key={`${snapshot.mediaGeneration}:${snapshot.share.id}`}
            media={media}
            label={`${partnerName}’s shared browsing screen`}
          />
        );
      }
      return (
        <Panel style={styles.placeholder}>
          <ScreenGlyph />
          <Text style={[title(25), styles.center]}>
            {snapshot.share.status === 'starting' ? 'Connecting screen share' : `${partnerName} is choosing a video`}
          </Text>
        </Panel>
      );
  }
}

function RemoteShare({ media, label }: { media: WebRtcMedia; label: string }) {
  useObservable(media);
  useEffect(() => {
    media.attachRemoteVideo();
    return () => media.detachRemoteVideo();
  }, [media]);
  return (
    <View style={styles.frame} accessible accessibilityLabel={label}>
      {media.remoteStreamUrl ? (
        <RTCView streamURL={media.remoteStreamUrl} objectFit="contain" style={StyleSheet.absoluteFill} />
      ) : (
        <ActivityIndicator color={colors.lilac} style={styles.frameSpinner} />
      )}
    </View>
  );
}

function DiscoveryStage({ room, share }: { room: RoomSession; share: ShareState }) {
  const catalog = room.catalog;
  return (
    <Panel style={styles.discovery}>
      <View style={styles.discoveryHeader}>
        <View style={styles.heading}>
          <Text style={title(26)}>Choose a video</Text>
          {share.status !== 'off' ? (
            <Text style={text(14, colors.amber)}>{share.status === 'live' ? 'Your screen is live' : 'Starting screen share'}</Text>
          ) : null}
        </View>
        <View style={styles.row}>
          {share.status === 'off' ? (
            <>
              <Button title="Share screen" primary onPress={() => room.startSharing()} disabled={!room.partnerOnline} />
              <Button title="Pass control" onPress={() => room.command('pass')} disabled={!room.partnerOnline} />
            </>
          ) : (
            <Button title="Stop sharing" onPress={() => room.stopSharing()} />
          )}
        </View>
      </View>
      {catalog ? (
        <>
          {catalog.items.map((item) => (
            <Pressable
              key={item.id}
              accessibilityRole="button"
              accessibilityLabel={`${item.title}, test video, ${readableTime(item.durationMs)}`}
              accessibilityHint="Loads this video on both devices"
              onPress={() => room.choose(item)}
              style={({ pressed }) => [styles.item, { opacity: pressed ? 0.82 : 1 }]}
            >
              <View style={styles.thumbnail}><View style={styles.play} /></View>
              <View style={styles.heading}>
                <Text style={title(22)}>{item.title}</Text>
                <Text style={text(14, colors.lavender)}>Test video · {readableTime(item.durationMs)}</Text>
              </View>
              <Text style={text(18, colors.lilac)} aria-hidden>→</Text>
            </Pressable>
          ))}
          {catalog.providers.map((provider) => (
            <View key={provider.id} style={styles.provider}>
              <Text style={text(15)}>{provider.name}</Text>
              {provider.status === 'approval-required' ? (
                <Text style={text(13, colors.lavender)}>Awaiting provider access</Text>
              ) : null}
            </View>
          ))}
        </>
      ) : (
        <Button title="Load videos" onPress={() => room.refreshCatalog()} style={styles.start} />
      )}
    </Panel>
  );
}

function Seats({ room }: { room: RoomSession }) {
  const item = room.snapshot?.item;
  const time = readableTime(room.playback.displayMs);
  return (
    <Panel style={styles.seats}>
      <Seat room={room} user={room.me} own />
      {item ? (
        <Text style={[title(24), styles.digits]} accessibilityLabel={`Shared time ${time}`}>{time}</Text>
      ) : (
        <View style={styles.link} aria-hidden />
      )}
      <Seat room={room} user={room.partner} own={false} />
    </Panel>
  );
}

function Seat({ room, user, own }: { room: RoomSession; user: RoomUser; own: boolean }) {
  const player = room.snapshot?.players[user.id];
  const warn = player?.status === 'buffering' || player?.status === 'blocked';
  const align = own ? 'flex-start' : 'flex-end';
  return (
    <View style={[styles.seat, { alignItems: align }]} accessible>
      <Text style={[text(16), styles.seatName]} numberOfLines={1}>{own ? 'You' : displayName(user)}</Text>
      <Text style={text(13, warn ? colors.amber : colors.lavender)}>{playerDescription(player)}</Text>
    </View>
  );
}

function ScreenGlyph() {
  return <View style={styles.glyph} aria-hidden />;
}

const styles = StyleSheet.create({
  scroll: { paddingVertical: 22 },
  page: { width: '100%', maxWidth: 1280, alignSelf: 'center', gap: 18 },
  header: { gap: 12 },
  heading: { flex: 1, gap: 4 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  split: { flexDirection: 'row', alignItems: 'flex-start', gap: 18 },
  side: { width: 290 },
  main: { flex: 1, gap: 12 },
  start: { alignSelf: 'flex-start' },
  center: { textAlign: 'center' },
  placeholder: { padding: 24, minHeight: 225, alignItems: 'center', justifyContent: 'center', gap: 12 },
  frame: { width: '100%', aspectRatio: 16 / 9, backgroundColor: '#000', borderRadius: 18, overflow: 'hidden' },
  frameSpinner: { flex: 1 },
  discovery: { padding: 18, gap: 15 },
  discoveryHeader: { gap: 10 },
  item: { flexDirection: 'row', alignItems: 'center', gap: 14, padding: 10, borderRadius: 18, backgroundColor: colors.panel, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  thumbnail: { width: 78, height: 52, borderRadius: 9, backgroundColor: colors.ink, alignItems: 'center', justifyContent: 'center' },
  play: { width: 0, height: 0, marginLeft: 4, borderTopWidth: 9, borderBottomWidth: 9, borderLeftWidth: 15, borderTopColor: 'transparent', borderBottomColor: 'transparent', borderLeftColor: colors.lilac },
  provider: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 2 },
  seats: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 11, paddingHorizontal: 13 },
  seat: { flex: 1, gap: 3 },
  seatName: { fontWeight: '600' },
  digits: { fontVariant: ['tabular-nums'] },
  link: { width: 18, height: 1.5, backgroundColor: colors.lavender },
  glyph: { width: 34, height: 24, borderRadius: 5, borderWidth: 1.5, borderColor: colors.cream },
});
