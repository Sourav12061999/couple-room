import React, { useEffect, useRef, useState } from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { displayName, firstName } from '../core/protocol.ts';
import type { RoomSession } from '../core/room-session.ts';
import { Button, RoundButton, useReducedMotion } from './components.tsx';
import { colors, initial, text } from './theme.ts';

// What happens in the room while you look at something else: a message from
// your partner, your partner arriving, and the hearts they send. Mirrors
// RoomAlerts in apple/Sources/RoomToasts.swift.

export function RoomAlerts({ room, onReply }: { room: RoomSession; onReply: () => void }) {
  const partner = room.partner;
  if (!partner) return null;
  const name = firstName(partner);
  const peek = room.peek;
  const arrival = room.arrival;
  return (
    <View style={styles.layer} pointerEvents="box-none">
      {arrival ? (
        <View style={styles.card} accessible accessibilityLiveRegion="polite" accessibilityLabel={`${name} is in the room`}>
          <Avatar letter={initial(displayName(partner))} />
          <Text style={[text(15, colors.moonlight, 'semibold'), styles.grow]}>{name} is in the room</Text>
        </View>
      ) : null}
      {peek ? (
        <View style={styles.card} accessible={false}>
          <Avatar letter={initial(displayName(partner))} />
          <View style={styles.grow} accessible accessibilityLiveRegion="polite" accessibilityLabel={`${name} says: ${peek.text}`}>
            <Text style={text(13, colors.ice, 'semibold')}>{name}</Text>
            <Text style={text(15, colors.moonlight)} numberOfLines={2}>{peek.text}</Text>
          </View>
          <RoundButton mark="♥" label={`Send ${name} a heart back`} size={40} onPress={() => { room.sendHeart(); room.dismissPeek(); }} />
          <Button title="Reply" label={`Reply to ${name}`} primary compact onPress={onReply} />
        </View>
      ) : null}
      <FloatingHearts count={room.heartsReceived} label={`${name} sent a heart`} />
    </View>
  );
}

function Avatar({ letter }: { letter: string }) {
  return (
    <View style={styles.avatar} aria-hidden>
      <Text style={text(13, colors.night, 'semibold')}>{letter}</Text>
    </View>
  );
}

interface Heart { id: number; rise: Animated.Value; drift: number }

// A heart floats up the screen for each one your partner sends. With reduced
// motion it appears in place and fades, without travelling.
export function FloatingHearts({ count, label }: { count: number; label: string }) {
  const reduced = useReducedMotion();
  const [hearts, setHearts] = useState<Heart[]>([]);
  const seen = useRef(count);
  const next = useRef(0);

  useEffect(() => {
    const fresh = count - seen.current;
    seen.current = count;
    if (fresh <= 0) return;
    const added: Heart[] = Array.from({ length: Math.min(fresh, 3) }, (_, index) => ({
      id: (next.current += 1),
      rise: new Animated.Value(0),
      drift: (index - 1) * 26 + ((next.current * 37) % 40) - 20,
    }));
    setHearts((current) => [...current, ...added]);
    for (const heart of added) {
      Animated.timing(heart.rise, { toValue: 1, duration: 2_400, useNativeDriver: true }).start(() => {
        setHearts((current) => current.filter(({ id }) => id !== heart.id));
      });
    }
  }, [count]);

  if (hearts.length === 0) return null;
  return (
    <View style={styles.hearts} pointerEvents="none" accessible accessibilityLiveRegion="polite" accessibilityLabel={label}>
      {hearts.map((heart) => (
        <Animated.Text
          key={heart.id}
          aria-hidden
          style={[
            styles.heart,
            {
              opacity: heart.rise.interpolate({ inputRange: [0, 0.15, 1], outputRange: [0, 0.95, 0] }),
              transform: [
                { translateY: heart.rise.interpolate({ inputRange: [0, 1], outputRange: [0, reduced ? 0 : -220] }) },
                { translateX: heart.drift },
              ],
            },
          ]}
        >
          ♥
        </Animated.Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  layer: { position: 'absolute', top: 0, right: 0, left: 0, bottom: 0, zIndex: 20, padding: 10, gap: 8 },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 20,
    backgroundColor: 'rgba(29, 19, 34, 0.94)',
    borderWidth: 1,
    borderColor: colors.line,
    boxShadow: '0 12px 30px rgba(8, 4, 10, 0.55)',
  },
  grow: { flex: 1, minWidth: 0 },
  avatar: { width: 28, height: 28, borderRadius: 14, backgroundColor: colors.ice, alignItems: 'center', justifyContent: 'center' },
  hearts: { position: 'absolute', right: 40, bottom: 120, width: 60, height: 60, alignItems: 'center' },
  heart: { position: 'absolute', bottom: 0, fontSize: 34, color: colors.blush },
});
