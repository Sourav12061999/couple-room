import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { displayName, firstName, playerDescription, type PlayerState } from '../core/protocol.ts';
import type { RoomSession } from '../core/room-session.ts';
import { Button, Notice, Rings, Seat } from './components.tsx';
import { colors, display, initial, readableTime, text } from './theme.ts';

// Pieces every phase of the room shares: the slim bar, voice and chat, the
// seats, and what went wrong.

// Voice and chat, once you have a partner. Blush means it's on.
export function RoomTools({ room, chatOpen, onChat, tight = false }: { room: RoomSession; chatOpen: boolean; onChat: () => void; tight?: boolean }) {
  if (!room.partner) return null;
  const mic = room.microphone;
  const unread = room.unread;
  return (
    <View style={styles.tools}>
      <Button
        title={mic ? 'Mic on' : 'Mic'}
        label={mic ? 'Mute your mic' : 'Turn on your mic'}
        kind={mic ? 'primary' : 'secondary'}
        compact
        style={tight && styles.tight}
        onPress={() => room.toggleMicrophone()}
        disabled={!room.partnerOnline}
      />
      <Button
        title={unread > 0 && !chatOpen ? `Chat ${unread}` : 'Chat'}
        label={chatOpen ? 'Close chat' : unread > 0 ? `Open chat, ${unread} new ${unread === 1 ? 'message' : 'messages'}` : 'Open chat'}
        kind={chatOpen ? 'primary' : 'secondary'}
        compact
        style={tight && styles.tight}
        onPress={onChat}
      />
      <Button
        title="♥"
        label={`Send ${firstName(room.partner)} a heart`}
        kind="secondary"
        compact
        style={tight && styles.tight}
        onPress={() => room.sendHeart()}
        disabled={!room.partnerOnline}
      />
    </View>
  );
}

// The slim bar above a browser or a film.
export function RoomBar({ room, title, subtitle, chatOpen, onChat }: {
  room: RoomSession;
  title: string;
  subtitle?: string | null;
  chatOpen: boolean;
  onChat: () => void;
}) {
  const together = room.partnerOnline;
  return (
    <View style={styles.bar}>
      <Rings size={16} lit={together} />
      <View style={styles.barText}>
        <Text style={display(22)} numberOfLines={1} accessibilityRole="header">{title}</Text>
        {subtitle ? (
          <Text style={text(13, together ? colors.marquee : colors.mauve)} numberOfLines={1} accessibilityLiveRegion="polite">{subtitle}</Text>
        ) : null}
      </View>
      <RoomTools room={room} chatOpen={chatOpen} onChat={onChat} />
    </View>
  );
}

// Errors, and the ways back when the connection dropped.
export function RoomNotices({ room, style }: { room: RoomSession; style?: object }) {
  const offline = !room.connected && room.error !== null;
  if (!room.error && !room.mediaNeedsReconnect) return null;
  return (
    <View style={[styles.notices, style]}>
      {room.error ? <Notice message={room.error} /> : null}
      <View style={styles.row}>
        {room.mediaNeedsReconnect ? <Button title="Reconnect voice and screen" compact onPress={() => room.reconnectMedia()} /> : null}
        {offline ? <Button title="Reconnect" compact onPress={() => { room.close(); room.open(); }} /> : null}
        {offline && room.openElsewhere ? <Button title="Use this device" compact onPress={() => { room.close(); room.open(true); }} /> : null}
      </View>
    </View>
  );
}

function seatState(player: PlayerState | undefined): string {
  if (!player?.online) return 'Not here yet';
  return playerDescription(player);
}

// Two cinema seats side by side, with the shared time between them when
// there is a film.
export function Seats({ room, showTime = false }: { room: RoomSession; showTime?: boolean }) {
  const snapshot = room.snapshot;
  const together = room.partnerOnline;
  const mine = snapshot?.players[room.me.id];
  const partner = room.partner;
  const theirs = partner ? snapshot?.players[partner.id] : undefined;
  const warn = (player?: PlayerState) => player?.status === 'buffering' || player?.status === 'blocked';
  const myState = seatState(mine);
  const theirState = partner ? seatState(theirs) : 'Saved for your partner';
  const partnerLabel = partner ? firstName(partner) : 'Your partner';
  const time = readableTime(room.playback.displayMs);

  return (
    <View style={styles.seats}>
      <View style={styles.seatColumn}>
        <Seat name={displayName(room.me)} present={mine?.online === true} together={together} label={`You, ${myState}`} />
        <Text style={text(15, colors.moonlight, 'medium')} numberOfLines={1} aria-hidden>You</Text>
        <Text style={[text(13, warn(mine) ? colors.ember : colors.mauve), styles.center]} numberOfLines={2} aria-hidden>{myState}</Text>
      </View>
      <View style={styles.between}>
        <Rings size={20} lit={together} />
        {showTime && snapshot?.item ? (
          <Text style={[text(20, together ? colors.marquee : colors.moonlight, 'medium'), styles.digits]} accessibilityLabel={`Shared time ${time}`}>{time}</Text>
        ) : null}
      </View>
      <View style={styles.seatColumn}>
        <Seat name={partner ? displayName(partner) : null} present={theirs?.online === true} together={together} label={`${partnerLabel}, ${theirState}`} />
        <Text style={text(15, colors.moonlight, 'medium')} numberOfLines={1} aria-hidden>{partnerLabel}</Text>
        <Text style={[text(13, warn(theirs) ? colors.ember : colors.mauve), styles.center]} numberOfLines={2} aria-hidden>{theirState}</Text>
      </View>
    </View>
  );
}

// The two of you, small: initials in rings, gold when you're together.
export function SeatsBadge({ room }: { room: RoomSession }) {
  const partner = room.partner;
  const together = room.partnerOnline;
  const label = together && partner
    ? `You and ${firstName(partner)} are both here`
    : partner ? `${firstName(partner)} isn’t here right now` : 'Just you for now';
  const edge = (present: boolean) => (together ? colors.marquee : present ? colors.blush : 'rgba(187, 174, 184, 0.35)');
  return (
    <View style={styles.badge} accessible accessibilityLabel={label}>
      <View style={[styles.badgeSeat, { borderColor: edge(true) }, together && styles.badgeGlow]}>
        <Text style={[display(17, together ? colors.marquee : colors.moonlight), styles.badgeInitial]}>{initial(displayName(room.me))}</Text>
      </View>
      <View style={[styles.badgeSeat, styles.badgeSecond, { borderColor: edge(together) }, together ? styles.badgeGlow : styles.badgeEmpty]}>
        {partner && together ? (
          <Text style={[display(17, colors.marquee), styles.badgeInitial]}>{initial(displayName(partner))}</Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  tools: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  tight: { paddingHorizontal: 12 },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
    minHeight: 60,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
    backgroundColor: 'rgba(18, 11, 22, 0.55)',
  },
  barText: { flex: 1, minWidth: 0 },
  notices: { gap: 10, paddingHorizontal: 16, paddingVertical: 10 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  seats: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'center', gap: 6, alignSelf: 'stretch' },
  seatColumn: { flex: 1, maxWidth: 150, alignItems: 'center', gap: 6 },
  between: { minWidth: 80, alignItems: 'center', justifyContent: 'center', gap: 8, paddingTop: 18 },
  center: { textAlign: 'center' },
  digits: { fontVariant: ['tabular-nums'] },
  badge: { flexDirection: 'row', alignItems: 'center' },
  badgeSeat: {
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.plush,
  },
  badgeSecond: { marginLeft: -8 },
  badgeGlow: { boxShadow: '0 0 12px rgba(233, 201, 143, 0.45)' },
  badgeEmpty: { backgroundColor: colors.night },
  badgeInitial: { marginTop: 1 },
});
