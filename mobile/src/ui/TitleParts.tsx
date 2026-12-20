import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Image, Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { firstName } from '../core/protocol.ts';
import { availability, providerById } from '../core/providers.ts';
import type { RoomSession } from '../core/room-session.ts';
import { playableOn, type TitleCard, type TitleDetail, type TitleEpisode, type TitleService } from '../core/titles.ts';
import { Button, Notice, Tap } from './components.tsx';
import { alpha, colors, display, fonts, text } from './theme.ts';

// The pieces of the cards screen: filter chips, a poster card, and the sheet
// a card opens, with its seasons and episodes. Mirrors TitleViews.swift.

const serviceName = (id: string) => providerById(id)?.name ?? id;
const accentOf = (id: string) => providerById(id)?.accent ?? colors.mauve;

// A pill that filters the cards. Blush means it's on.
export function Chip({ title, selected, onPress, label, marks }: {
  title: string;
  selected: boolean;
  onPress: () => void;
  label?: string;
  // Who has this service: you, then your partner (null when they haven't said).
  marks?: { you: boolean; them: boolean | null };
}) {
  return (
    <Tap
      accessibilityRole="button"
      accessibilityLabel={label ?? title}
      accessibilityState={{ selected }}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [styles.chip, selected && styles.chipOn, pressed && styles.pressed]}
    >
      <View style={styles.chipRow}>
        <Text style={text(14, selected ? colors.night : colors.moonlight, 'semibold')}>{title}</Text>
        {marks ? (
          <View style={styles.marks} aria-hidden>
            <View style={[styles.mark, { backgroundColor: marks.you ? colors.blush : 'rgba(187, 174, 184, 0.3)' }]} />
            {marks.them === null ? null : <View style={[styles.mark, { backgroundColor: marks.them ? colors.ice : 'rgba(187, 174, 184, 0.3)' }]} />}
          </View>
        ) : null}
      </View>
    </Tap>
  );
}

function describe(card: TitleCard): string {
  const where = card.services.map(({ provider }) => serviceName(provider)).join(', ');
  return [card.title, card.kind === 'series' ? 'Series' : 'Movie', card.year ? String(card.year) : null, `on ${where}`].filter(Boolean).join(', ');
}

// A poster with the services that have it as small lit dots. A title without
// a picture gets its name on a lit panel instead.
export function PosterCard({ card, width, onPress, picked, onPick, marks }: {
  card: TitleCard;
  width: number | undefined;
  onPress: () => void;
  // Who would watch it: you, your partner, or both (a match).
  picked?: 'mine' | 'theirs' | 'both' | null;
  // Would you watch this? A heart on the poster; tap again to take it back.
  onPick?: () => void;
  // The two people's initials, for the marks on a picked poster.
  marks?: { you: string; them: string | null };
}) {
  const [failed, setFailed] = useState(false);
  const accent = accentOf(card.services[0]?.provider ?? '');
  const mine = picked === 'mine' || picked === 'both';
  const outline = picked === 'both' ? colors.marquee : picked === 'mine' ? colors.blush : picked === 'theirs' ? colors.ice : null;
  return (
    <View style={[styles.card, width !== undefined ? { width } : styles.cardFallback]}>
      <Tap
        accessibilityRole="button"
        accessibilityLabel={describe(card) + (picked === 'both' ? ', you both picked it' : picked === 'theirs' ? ', your partner picked it' : picked === 'mine' ? ', you picked it' : '')}
        onPress={onPress}
        ring={colors.blush}
        ringOffset={-3}
        style={({ pressed }) => [styles.poster, outline !== null && { borderColor: outline, borderWidth: 2 }, pressed && styles.pressed]}
      >
        {card.poster && !failed ? (
          <Image source={{ uri: card.poster }} style={styles.posterImage} resizeMode="cover" onError={() => setFailed(true)} accessibilityIgnoresInvertColors />
        ) : (
          <View style={[styles.posterImage, styles.posterBlank, { backgroundImage: `radial-gradient(ellipse at 50% 0%, ${alpha(accent, 0.38)} 0%, rgba(18, 11, 22, 0) 80%)` }]}>
            <Text style={display(20)} numberOfLines={4}>{card.title}</Text>
          </View>
        )}
        <View style={styles.dots} aria-hidden>
          {card.services.map(({ provider }) => <View key={provider} style={[styles.dot, { backgroundColor: accentOf(provider) }]} />)}
        </View>
        {marks && picked ? (
          <View style={styles.likes} aria-hidden>
            {picked === 'theirs' || picked === 'both' ? <Text style={[styles.like, { backgroundColor: colors.ice }]}>{marks.them ?? '?'}</Text> : null}
            {mine ? <Text style={[styles.like, { backgroundColor: colors.blush }]}>{marks.you}</Text> : null}
          </View>
        ) : null}
      </Tap>
      {onPick ? (
        <Tap
          accessibilityRole="button"
          accessibilityLabel={mine ? `Take back your pick of ${card.title}` : `Pick ${card.title}`}
          accessibilityState={{ selected: mine }}
          onPress={onPick}
          hitSlop={6}
          style={({ pressed }) => [styles.heart, mine && styles.heartOn, pressed && styles.pressed]}
        >
          <Text style={[styles.heartMark, { color: mine ? colors.night : colors.moonlight }]} aria-hidden>{mine ? '♥' : '♡'}</Text>
        </Tap>
      ) : null}
      <Text style={text(14, colors.moonlight, 'medium')} numberOfLines={2}>{card.title}</Text>
      <Text style={text(13, colors.mauve)} numberOfLines={1}>
        {[card.kind === 'series' ? 'Series' : 'Movie', card.year].filter(Boolean).join(' · ')}
      </Text>
    </View>
  );
}

// A title opened: what it is, where it plays, and the button to start it for
// both of you. A series lists its seasons and episodes; each starts on its own.
export function TitleSheet({ room, card, service: preferred, onClose }: {
  room: RoomSession;
  card: TitleCard;
  // The service the cards were filtered to, if any.
  service: string | null;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const [detail, setDetail] = useState<TitleDetail | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [season, setSeason] = useState(0);
  const [picked, setPicked] = useState<string | null>(preferred);
  const [opening, setOpening] = useState<string | null>(null);
  const partner = room.partner;

  useEffect(() => {
    let live = true;
    room.titles.detail(card.id).then(
      (loaded) => { if (live) setDetail(loaded); },
      (error: unknown) => { if (live) setFailure(error instanceof Error ? error.message : 'Titles are unavailable right now.'); },
    );
    return () => { live = false; };
  }, [room, card.id]);
  useEffect(() => { if (room.error) setOpening(null); }, [room.error]);
  useEffect(() => {
    if (opening === null) return;
    const timer = setTimeout(() => setOpening(null), 8_000);
    return () => clearTimeout(timer);
  }, [opening]);

  const shown = detail ?? card;
  const openable = shown.services.filter((entry) => entry.url !== null);
  const way = playableOn(shown.services, picked);
  const seasons = detail?.seasons ?? [];
  const current = seasons[Math.min(season, Math.max(0, seasons.length - 1))];
  const whole = shown.kind === 'movie' || (detail !== null && seasons.length === 0);

  const reasonFor = (entry: TitleService | null): string | null => {
    if (!entry) return 'Not on a service you can open yet';
    const provider = providerById(entry.provider);
    if (!provider) return 'Not on this device yet';
    const result = availability(room.snapshot, room.me, provider, 'android');
    return result.ok ? null : result.reason;
  };
  const start = (entry: TitleService | null, label: string) => {
    if (!entry?.url) return;
    setOpening(label);
    room.chooseTitle(entry.provider, entry.url, label, card.id);
  };
  const facts = [shown.kind === 'series' ? 'Series' : 'Movie', shown.year, detail?.runtimeMin ? `${detail.runtimeMin} min` : null, shown.rating ? `${shown.rating}% liked` : null]
    .filter((part) => part !== null && part !== '').join(' · ');
  const hint = partner ? `Starts for you and ${firstName(partner)}` : 'Starts for you';

  const episodeRow = (episode: TitleEpisode) => {
    const entry = playableOn(episode.services, picked);
    const reason = reasonFor(entry);
    const label = `${card.title}, season ${current.number} episode ${episode.number}`;
    return (
      <View key={episode.number} style={styles.episode}>
        <Text style={text(16, colors.marquee, 'semibold')} aria-hidden>{episode.number}</Text>
        <View style={styles.episodeText}>
          <Text style={text(16, colors.moonlight, 'medium')} numberOfLines={2}>{episode.title}</Text>
          {episode.overview ? <Text style={text(13, colors.mauve)} numberOfLines={2}>{episode.overview}</Text> : null}
          {reason ? <Text style={text(13, colors.ember)}>{reason}</Text> : null}
        </View>
        <Button
          title={opening === label ? 'Opening' : 'Watch'}
          label={`Watch ${episode.title}, season ${current.number} episode ${episode.number}, together`}
          kind="primary"
          compact
          disabled={reason !== null || opening !== null}
          onPress={() => start(entry, label)}
        />
      </View>
    );
  };

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.scrim}>
        <View style={[styles.sheet, { paddingBottom: insets.bottom + 16, marginTop: insets.top + 24 }]}>
          <View style={styles.sheetHeader}>
            <View style={styles.sheetTitle}>
              <Text style={display(32)} accessibilityRole="header">{shown.title}</Text>
              {facts ? <Text style={text(14, colors.mauve)}>{facts}</Text> : null}
            </View>
            <Button title="Close" kind="quiet" compact label={`Close ${shown.title}`} onPress={onClose} />
          </View>
          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            {shown.backdrop || shown.poster ? (
              <Image source={{ uri: shown.backdrop ?? shown.poster! }} style={styles.backdrop} resizeMode="cover" accessibilityIgnoresInvertColors />
            ) : null}
            {shown.genres.length > 0 ? <Text style={text(14, colors.marquee, 'medium')}>{shown.genres.join(' · ')}</Text> : null}
            {shown.overview ? <Text style={text(16, colors.moonlight)}>{shown.overview}</Text> : null}
            {detail && detail.cast.length > 0 ? <Text style={text(14, colors.mauve)}>With {detail.cast.join(', ')}</Text> : null}

            {openable.length > 1 ? (
              <View style={styles.wrap} accessibilityLabel="Where to watch">
                {openable.map(({ provider }) => (
                  <Chip key={provider} title={serviceName(provider)} selected={way?.provider === provider} onPress={() => setPicked(provider)} label={`Watch on ${serviceName(provider)}`} />
                ))}
              </View>
            ) : null}

            {failure && !detail ? <Notice message={failure} tone="calm" /> : null}
            {whole ? (
              <View style={styles.watch}>
                <Button
                  title={opening === shown.title ? 'Opening' : 'Watch together'}
                  label={`Watch ${shown.title} together`}
                  kind="primary"
                  hint={hint}
                  disabled={reasonFor(way) !== null || opening !== null}
                  onPress={() => start(way, shown.title)}
                />
                <Text style={text(14, reasonFor(way) ? colors.ember : colors.mauve)} accessibilityLiveRegion="polite">
                  {reasonFor(way) ?? `${hint}, on ${serviceName(way?.provider ?? '')}`}
                </Text>
              </View>
            ) : null}

            {shown.kind === 'series' && !detail && !failure ? <ActivityIndicator color={colors.blush} /> : null}
            {current ? (
              <View style={styles.seasons}>
                {seasons.length > 1 ? (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.wrap}>
                    {seasons.map((entry, index) => (
                      <Chip key={entry.number} title={entry.title} selected={entry === current} onPress={() => setSeason(index)} label={`Show ${entry.title}`} />
                    ))}
                  </ScrollView>
                ) : (
                  <Text style={display(24)} accessibilityRole="header">{current.title}</Text>
                )}
                <Text style={text(14, colors.mauve)}>{hint}</Text>
                {current.episodes.length === 0 ? <Text style={text(15, colors.mauve)}>No episodes listed for this season yet.</Text> : current.episodes.map(episodeRow)}
              </View>
            ) : null}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  chip: {
    minHeight: 40,
    paddingHorizontal: 16,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(244, 166, 160, 0.32)',
    backgroundColor: 'rgba(29, 19, 34, 0.35)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipOn: { backgroundColor: colors.blush, borderColor: colors.blush },
  chipRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  marks: { flexDirection: 'row', gap: 3 },
  mark: { width: 7, height: 7, borderRadius: 4 },
  likes: { position: 'absolute', right: 8, bottom: 8, flexDirection: 'row', gap: 3 },
  like: { width: 20, height: 20, borderRadius: 10, overflow: 'hidden', textAlign: 'center', lineHeight: 20, fontSize: 10, fontFamily: fonts.semibold, color: colors.night },
  heart: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(18, 11, 22, 0.62)',
  },
  heartOn: { backgroundColor: colors.blush },
  heartMark: { fontSize: 20, lineHeight: 24 },
  pressed: { opacity: 0.8, transform: [{ scale: 0.98 }] },
  card: { gap: 4 },
  cardFallback: { flexBasis: '30%', flexGrow: 1 },
  poster: { borderRadius: 14, overflow: 'hidden', marginBottom: 6, borderWidth: 1, borderColor: colors.line },
  posterImage: { width: '100%', aspectRatio: 2 / 3, backgroundColor: colors.plush },
  posterBlank: { padding: 12, justifyContent: 'flex-end' },
  dots: { position: 'absolute', left: 10, bottom: 10, flexDirection: 'row', gap: 4 },
  dot: { width: 8, height: 8, borderRadius: 4, boxShadow: '0 0 6px rgba(18, 11, 22, 0.9)' },
  scrim: { flex: 1, backgroundColor: 'rgba(18, 11, 22, 0.72)', justifyContent: 'flex-end' },
  sheet: {
    flexShrink: 1,
    width: '100%',
    maxWidth: 720,
    alignSelf: 'center',
    paddingTop: 20,
    paddingHorizontal: 22,
    gap: 16,
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    backgroundColor: colors.velvet,
    backgroundImage: `radial-gradient(ellipse at 50% -20%, ${colors.curtain} 0%, rgba(29, 19, 34, 0) 70%)`,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  sheetHeader: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 },
  sheetTitle: { flex: 1, gap: 4 },
  body: { gap: 16, paddingBottom: 8 },
  backdrop: { width: '100%', aspectRatio: 16 / 9, borderRadius: 18, backgroundColor: colors.plush },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  watch: { gap: 8, alignItems: 'flex-start' },
  seasons: { gap: 12 },
  episode: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 10, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  episodeText: { flex: 1, gap: 2 },
});
