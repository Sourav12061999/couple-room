import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet, Text, View } from 'react-native';
import { firstName } from '../core/protocol.ts';
import { providerById } from '../core/providers.ts';
import type { RoomSession } from '../core/room-session.ts';
import { Button, Notice, Rings, useReducedMotion } from './components.tsx';
import { colors, display, text } from './theme.ts';

// Watching: each of you in your own browser, signed in to your own account,
// which RoomScreen's stage shows large. This adds what the person may need
// to do on that page. Mirrors apple/Sources/WatchStage.swift.

// The page is still loading the title this long: the service may want a tap.
const loadingHintMs = 6_000;
// The room is playing but this page isn't, for this long.
const pausedHintMs = 4_000;

// What may need the person's own tap on the service's page. Streaming pages
// sometimes won't start by themselves (Prime Video plays a trailer until the
// film's own Play is pressed).
export function pressPlayConditions(room: RoomSession): { loading: boolean; held: boolean } {
  const snapshot = room.snapshot;
  const browser = room.browser;
  if (!snapshot || snapshot.phase !== 'playback' || !snapshot.item || browser.signin) return { loading: false, held: false };
  const mine = snapshot.players[room.me.id];
  const video = browser.video;
  const ad = video?.ad === true || mine?.reason === 'ad';
  const stopped = !video || (video.paused && !video.ended);
  return {
    loading: mine?.status === 'loading',
    held: stopped && !ad && (snapshot.timeline.playing || mine?.status === 'buffering'),
  };
}

export function usePressPlayHint(room: RoomSession): boolean {
  const watching = room.snapshot?.phase === 'playback';
  const [now, setNow] = useState(() => Date.now());
  const since = useRef<{ loading: number | null; held: number | null }>({ loading: null, held: null });
  useEffect(() => {
    if (!watching) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [watching]);
  const { loading, held } = pressPlayConditions(room);
  const marks = since.current;
  marks.loading = loading ? marks.loading ?? now : null;
  marks.held = held ? marks.held ?? now : null;
  return (marks.loading !== null && now - marks.loading >= loadingHintMs)
    || (marks.held !== null && now - marks.held >= pausedHintMs);
}

// While the film opens, the service's page is covered, so it doesn't flash
// up before the player is shown alone. It lifts by itself after a few
// seconds, and at once whenever the person is needed on the page, pressing
// play on it included.
export function FilmVeil({ room }: { room: RoomSession }) {
  const browser = room.browser;
  const pressPlay = usePressPlayHint(room);
  const veiled = room.snapshot?.phase === 'playback' && browser.veiledNow && !pressPlay;
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!veiled) return;
    const timer = setInterval(() => setTick((tick) => tick + 1), 500);
    return () => clearInterval(timer);
  }, [veiled]);
  if (!veiled) return null;
  const item = room.snapshot?.item;
  const service = providerById(item?.provider)?.name ?? room.serviceName;
  return (
    <View style={styles.veil}>
      <Rings size={34} />
      <Text style={[display(30), styles.center]} accessibilityRole="header" accessibilityLiveRegion="polite">Getting the film ready</Text>
      <Text style={[text(15, colors.mauve), styles.center]}>{item?.title ? `${item.title}, on ${service}` : `On ${service}`}</Text>
    </View>
  );
}

// A strip above the film: sign in to join, back to the film, or press play
// to join.
export function WatchBanner({ room }: { room: RoomSession }) {
  const hint = usePressPlayHint(room);
  const snapshot = room.snapshot;
  if (!snapshot || snapshot.phase !== 'playback' || !snapshot.item) return null;
  const service = providerById(snapshot.item.provider)?.name ?? room.serviceName;
  const partner = room.partner ? firstName(room.partner) : null;
  if (room.browser.signin) {
    return (
      <Strip
        tone={colors.ember}
        title={partner ? `Sign in to ${service} to join ${partner}` : `Sign in to ${service} to keep watching`}
        line="The film waits for you, and opens again once you’re in."
      />
    );
  }
  if (room.browser.awayFromTitle) {
    return (
      <Strip
        tone={colors.mauve}
        title="You’ve left the film"
        line={`${service} took you to another page.`}
        action={{ title: 'Back to the film', onPress: () => room.browser.returnToTitle() }}
      />
    );
  }
  if (hint) {
    return (
      <Strip
        tone={colors.blush}
        title="Press play on your screen to join"
        line={`${service} needs a tap from you to start.`}
      />
    );
  }
  return null;
}

function Strip({ tone, title, line, action }: {
  tone: string;
  title: string;
  line: string;
  action?: { title: string; onPress: () => void };
}) {
  return (
    <View style={[styles.strip, styles.stripRow, { borderLeftColor: tone }]}>
      <View style={styles.stripText} accessible accessibilityRole="alert" accessibilityLabel={`${title}. ${line}`}>
        <Text style={text(16, colors.moonlight, 'semibold')}>{title}</Text>
        <Text style={text(14, colors.mauve)}>{line}</Text>
      </View>
      {action ? <Button title={action.title} primary compact onPress={action.onPress} /> : null}
    </View>
  );
}

// The share closes before the film opens on both screens. The two rings
// come together once; with reduced motion they're simply together.
export function OpeningMoment({ room, leaving }: { room: RoomSession; leaving: 'return' | 'pass' | null }) {
  const reduced = useReducedMotion();
  const [progress] = useState(() => new Animated.Value(0));
  const snapshot = room.snapshot;
  const together = room.partnerOnline;
  const partner = room.partner ? firstName(room.partner) : 'your partner';

  useEffect(() => {
    if (reduced) {
      progress.setValue(1);
      return;
    }
    const animation = Animated.timing(progress, { toValue: 1, duration: 900, easing: Easing.out(Easing.cubic), useNativeDriver: true });
    animation.start();
    return () => animation.stop();
  }, [reduced, progress]);

  const mine = room.isLead ? leaving : null;
  const title = mine === 'return' ? 'Back to the services' : mine === 'pass' ? `Handing the choice to ${partner}` : 'Opening it for you both';
  const ownsElsewhere = room.isLead && !room.ownsShare && !!snapshot && !snapshot.share.acknowledged.includes(room.me.id);
  const apart = (distance: number) => progress.interpolate({ inputRange: [0, 1], outputRange: [distance, 0] });

  return (
    <View style={styles.moment}>
      <View style={styles.rings} aria-hidden>
        <Animated.View style={[styles.ring, { borderColor: together ? colors.marquee : colors.blush, transform: [{ translateX: apart(-22) }] }, together && styles.ringLit]} />
        <Animated.View style={[styles.ring, styles.ringRight, { borderColor: together ? colors.marquee : colors.mauve, transform: [{ translateX: apart(22) }] }, together && styles.ringLit]} />
      </View>
      <Text style={[display(34), styles.center]} accessibilityRole="header" accessibilityLiveRegion="polite">{title}</Text>
      {ownsElsewhere ? <Notice message="Stop sharing on the device that started the share." /> : null}
      {room.error && room.ownsShare ? (
        <>
          <Notice message={room.error} />
          <Button title="Try stopping the share again" compact onPress={() => room.stopSharing()} />
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  strip: {
    gap: 2,
    marginHorizontal: 12,
    marginVertical: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 14,
    borderLeftWidth: 3,
    backgroundColor: colors.surface,
  },
  stripRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  stripText: { flex: 1, gap: 2 },
  moment: {
    position: 'absolute', top: 0, right: 0, bottom: 0, left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 18,
    padding: 28,
    backgroundColor: colors.night,
    backgroundImage: 'radial-gradient(ellipse at 50% 30%, rgba(233, 201, 143, 0.12) 0%, rgba(18, 11, 22, 0) 65%)',
  },
  veil: {
    position: 'absolute', top: 0, right: 0, bottom: 0, left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
    padding: 28,
    backgroundColor: colors.night,
    backgroundImage: 'radial-gradient(ellipse at 50% 42%, rgba(244, 166, 160, 0.10) 0%, rgba(18, 11, 22, 0) 62%)',
  },
  rings: { width: 74, height: 46 },
  ring: { position: 'absolute', top: 0, left: 0, width: 46, height: 46, borderRadius: 23, borderWidth: 3 },
  ringRight: { left: 28 },
  ringLit: { boxShadow: '0 0 18px rgba(233, 201, 143, 0.5)' },
  center: { textAlign: 'center' },
});
