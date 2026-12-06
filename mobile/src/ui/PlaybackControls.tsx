import Slider from '@react-native-community/slider';
import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { CatalogItem, RoomSnapshot } from '../core/protocol.ts';
import type { RoomSession } from '../core/room-session.ts';
import { Button, Panel } from './components.tsx';
import { colors, readableTime, text } from './theme.ts';

// Copies PlaybackControls in apple/Sources/WatchRoomView.swift: dragging
// previews the position, and releasing seeks both players once.
export function PlaybackControls({ room, snapshot, item }: { room: RoomSession; snapshot: RoomSnapshot; item: CatalogItem }) {
  const [seekPosition, setSeekPosition] = useState<number | null>(null);
  const duration = Math.max(1, item.durationMs);
  const intent = snapshot.timeline.intent;
  const blocked = snapshot.players[room.me.id]?.status === 'blocked';

  return (
    <Panel style={styles.panel}>
      <Slider
        accessibilityLabel="Shared playback position"
        value={Math.min(seekPosition ?? room.playback.displayMs, duration)}
        minimumValue={0}
        maximumValue={duration}
        onSlidingStart={(value) => setSeekPosition(value)}
        onValueChange={(value) => setSeekPosition((current) => (current === null ? current : value))}
        onSlidingComplete={(value) => { setSeekPosition(null); room.seek(value); }}
        minimumTrackTintColor={colors.lilac}
        maximumTrackTintColor={colors.lavender}
        thumbTintColor={colors.lilac}
        style={styles.slider}
      />
      <View style={styles.row}>
        <Button title={intent ? 'Pause both' : 'Play together'} primary onPress={() => room.command(intent ? 'pause' : 'play')} />
        <Text style={[text(14, colors.lavender), styles.digits]}>{readableTime(item.durationMs)}</Text>
        <View style={styles.spacer} />
        {blocked ? <Button title="Retry playback" onPress={() => room.seek(snapshot.timeline.positionMs)} /> : null}
        {room.isLead ? <Button title="Choose another video" onPress={() => room.command('return')} /> : null}
      </View>
    </Panel>
  );
}

const styles = StyleSheet.create({
  panel: { padding: 12, gap: 6 },
  slider: { width: '100%', height: 40 },
  row: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 },
  digits: { fontVariant: ['tabular-nums'] },
  spacer: { flexGrow: 1 },
});
