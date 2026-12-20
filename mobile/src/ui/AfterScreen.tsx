import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { firstName } from '../core/protocol.ts';
import type { RoomSession } from '../core/room-session.ts';
import { lengthLabel } from '../core/time.ts';
import { Button, LinkButton, Tap } from './components.tsx';
import { colors, display, text } from './theme.ts';

// The film is over: say what you thought, see what your partner thought once
// you have, and choose what comes next. Mirrors AfterView in
// apple/Sources/AfterView.swift.
export function AfterScreen({ room, onNext }: { room: RoomSession; onNext: () => void }) {
  const item = room.snapshot?.item;
  if (!item) return null;
  const partner = room.partner;
  const name = partner ? firstName(partner) : null;
  const mine = room.myRating;
  const theirs = room.partnerRating;

  let reveal: string | null = null;
  if (name) {
    if (mine === 0) reveal = room.partnerRated ? `${name} has rated it. Rate it to see theirs.` : `Rate it, and you’ll see ${name}’s once they have too.`;
    else if (theirs !== null) reveal = `${name} gave it ${theirs} ${theirs === 1 ? 'star' : 'stars'}`;
    else reveal = `You’ll see ${name}’s rating when they rate it.`;
  }

  return (
    <View style={styles.scrim}>
      <View style={styles.card}>
        <View style={styles.heading}>
          {item.durationMs > 0 ? <Text style={text(13, colors.mauve, 'medium')}>{lengthLabel(item.durationMs)} together</Text> : null}
          <Text style={display(34)} accessibilityRole="header" accessibilityLiveRegion="polite">{item.title}, done.</Text>
        </View>

        <View style={styles.block}>
          <Text style={text(15, colors.moonlight, 'semibold')}>Your rating</Text>
          <View style={styles.stars} accessibilityRole="radiogroup" accessibilityLabel="Your rating">
            {[1, 2, 3, 4, 5].map((stars) => (
              <Tap
                key={stars}
                accessibilityRole="radio"
                accessibilityLabel={`${stars} ${stars === 1 ? 'star' : 'stars'}`}
                accessibilityState={{ selected: mine === stars, checked: mine === stars }}
                hitSlop={2}
                onPress={() => room.rate(stars)}
                style={styles.star}
              >
                <Text style={[styles.starMark, { color: stars <= mine ? colors.marquee : 'rgba(187, 174, 184, 0.45)' }]} aria-hidden>★</Text>
              </Tap>
            ))}
          </View>
          {reveal ? <Text style={text(14, theirs !== null && mine > 0 ? colors.moonlight : colors.mauve)} accessibilityLiveRegion="polite">{reveal}</Text> : null}
        </View>

        <View style={styles.block}>
          <Text style={text(15, colors.moonlight, 'semibold')}>What next?</Text>
          <View style={styles.next}>
            <Button title="Another movie" primary onPress={onNext} hint="Back to the room to pick again" style={styles.nextItem} />
            <View style={[styles.game, styles.nextItem]} accessible accessibilityLabel="A game, coming soon" accessibilityState={{ disabled: true }}>
              <Text style={text(15, colors.mauve, 'semibold')}>A game</Text>
              <Text style={text(12, colors.mauve)}>Soon</Text>
            </View>
          </View>
          <LinkButton title="Watch it again" onPress={() => room.command('play')} color={colors.mauve} />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  scrim: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, justifyContent: 'flex-end', padding: 14, backgroundColor: 'rgba(18, 11, 22, 0.72)' },
  card: {
    gap: 18,
    padding: 20,
    borderRadius: 28,
    backgroundColor: colors.velvet,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    width: '100%',
    maxWidth: 560,
    alignSelf: 'center',
  },
  heading: { gap: 4 },
  block: { gap: 8 },
  stars: { flexDirection: 'row', gap: 2, marginLeft: -6 },
  star: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
  starMark: { fontSize: 34, lineHeight: 40 },
  next: { flexDirection: 'row', gap: 10 },
  nextItem: { flex: 1 },
  game: {
    minHeight: 52,
    borderRadius: 999,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: 'rgba(187, 174, 184, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
});
