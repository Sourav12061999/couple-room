import Slider from '@react-native-community/slider';
import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { firstName, type RoomSnapshot, type WatchItem } from '../core/protocol.ts';
import type { RoomSession } from '../core/room-session.ts';
import { Button, RoundButton, Surface, Tap } from './components.tsx';
import { SeatsBadge } from './RoomParts.tsx';
import { colors, readableTime, text } from './theme.ts';

const jumpMs = 10_000;

// The room's own controls, for both of you. Mirrors PlaybackControls in
// apple/Sources/WatchStage.swift: dragging previews the position, and
// releasing seeks both players once. A title whose length nobody knows yet
// shows the time watched only.
export function PlaybackControls({ room, snapshot, item, fullScreen, onFullScreen }: {
  room: RoomSession;
  snapshot: RoomSnapshot;
  item: WatchItem;
  fullScreen: boolean;
  onFullScreen: () => void;
}) {
  const [seekPosition, setSeekPosition] = useState<number | null>(null);
  const duration = item.durationMs > 0 ? item.durationMs : room.browser.durationMs();
  const known = duration > 0;
  const intent = snapshot.timeline.intent;
  const blocked = snapshot.players[room.me.id]?.status === 'blocked';
  const together = room.partnerOnline;
  const playLabel = intent ? (together ? 'Pause both' : 'Pause') : (together ? 'Play together' : 'Play');
  const shown = seekPosition ?? room.playback.displayMs;
  const position = known ? Math.min(shown, duration) : shown;
  const jump = (delta: number) => {
    const target = Math.max(0, room.playback.displayMs + delta);
    room.seek(known ? Math.min(target, duration) : target);
  };

  return (
    <View style={styles.panel}>
      {room.waitingForPartner && room.partner ? (
        <Surface style={styles.held}>
          <Text style={text(15, colors.moonlight)}>
            {firstName(room.partner)} lost connection, so the film is waiting for them. They’ll rejoin at the same moment.
          </Text>
          <Button title="Keep watching" primary compact onPress={() => room.command('play')} style={styles.start} />
        </Surface>
      ) : null}
      <View style={styles.transport}>
        <Tap
          accessibilityRole="button"
          accessibilityLabel={playLabel}
          onPress={() => room.command(intent ? 'pause' : 'play')}
          style={({ pressed }) => [styles.play, pressed && styles.pressed]}
        >
          {intent ? (
            <View style={styles.pauseGlyph} aria-hidden>
              <View style={styles.pauseBar} />
              <View style={styles.pauseBar} />
            </View>
          ) : (
            <View style={styles.playGlyph} aria-hidden />
          )}
        </Tap>
        <RoundButton mark="−10" label="Back 10 seconds" onPress={() => jump(-jumpMs)} />
        <RoundButton mark="+10" label="Forward 10 seconds" onPress={() => jump(jumpMs)} />
        {known ? (
          <View style={styles.track}>
            <Slider
              accessibilityLabel="Shared playback position"
              value={position}
              minimumValue={0}
              maximumValue={duration}
              onSlidingStart={(value) => setSeekPosition(value)}
              onValueChange={(value) => setSeekPosition((current) => (current === null ? current : value))}
              onSlidingComplete={(value) => { setSeekPosition(null); room.seek(value); }}
              minimumTrackTintColor={together ? colors.marquee : colors.blush}
              maximumTrackTintColor="rgba(187, 174, 184, 0.4)"
              thumbTintColor={together ? colors.marquee : colors.blush}
              style={styles.slider}
            />
            <View style={styles.times}>
              <Text style={[text(13, colors.mauve), styles.digits]} accessibilityLabel={`Shared time ${readableTime(position)}`}>{readableTime(position)}</Text>
              <Text style={[text(13, colors.mauve), styles.digits]} accessibilityLabel={`Length ${readableTime(duration)}`}>{readableTime(duration)}</Text>
            </View>
          </View>
        ) : (
          <View style={styles.track}>
            <Text style={[text(18, together ? colors.marquee : colors.moonlight, 'medium'), styles.digits]} accessibilityLabel={`Shared time ${readableTime(position)}`}>
              {readableTime(position)}
            </Text>
          </View>
        )}
      </View>
      <View style={styles.footer}>
        <View style={styles.status}>
          <SeatsBadge room={room} />
          <Text style={[text(14, together ? colors.marquee : colors.mauve, 'medium'), styles.flex]} numberOfLines={2} accessibilityLiveRegion="polite">
            {room.status}
          </Text>
        </View>
        <View style={styles.row}>
          {blocked ? <Button title="Retry playback" compact onPress={() => room.seek(snapshot.timeline.positionMs)} /> : null}
          {room.browser.canShowPage ? (
            <Button
              title={room.browser.pageShown ? 'Hide page' : 'Show page'}
              kind="quiet"
              compact
              onPress={() => room.browser.showPage(!room.browser.pageShown)}
            />
          ) : null}
          <Button title="Back to services" kind="quiet" compact onPress={() => room.backToServices()} />
          <Button title={fullScreen ? 'Exit full screen' : 'Full screen'} kind="quiet" compact onPress={onFullScreen} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    gap: 10,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
    backgroundColor: 'rgba(18, 11, 22, 0.6)',
  },
  held: { padding: 16, gap: 10, borderColor: 'rgba(255, 156, 147, 0.4)' },
  start: { alignSelf: 'flex-start' },
  transport: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  play: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: colors.blush,
    alignItems: 'center',
    justifyContent: 'center',
    boxShadow: '0 8px 26px rgba(244, 166, 160, 0.28)',
  },
  pressed: { opacity: 0.85, transform: [{ scale: 0.96 }] },
  playGlyph: { width: 0, height: 0, marginLeft: 5, borderTopWidth: 10, borderBottomWidth: 10, borderLeftWidth: 16, borderTopColor: 'transparent', borderBottomColor: 'transparent', borderLeftColor: colors.night },
  pauseGlyph: { flexDirection: 'row', gap: 6 },
  pauseBar: { width: 6, height: 20, borderRadius: 2, backgroundColor: colors.night },
  track: { flex: 1, minWidth: 0, justifyContent: 'center' },
  slider: { width: '100%', height: 36 },
  times: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 4 },
  footer: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 10 },
  status: { flexDirection: 'row', alignItems: 'center', gap: 10, flexGrow: 1, flexShrink: 1, minWidth: 180 },
  flex: { flex: 1 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4 },
  digits: { fontVariant: ['tabular-nums'] },
});
