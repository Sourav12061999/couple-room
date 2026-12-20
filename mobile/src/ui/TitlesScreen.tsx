import React, { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { displayName, firstName, type PickedTitle } from '../core/protocol.ts';
import { lobbyServices, providerById } from '../core/providers.ts';
import type { RoomSession } from '../core/room-session.ts';
import type { KindFilter, TitleCard } from '../core/titles.ts';
import { Button, Field, Notice, Rings, RoundButton } from './components.tsx';
import { Chip, PosterCard, TitleSheet } from './TitleParts.tsx';
import { colors, display, initial, text } from './theme.ts';
import { useObservable } from './useObservable.ts';

const gap = 14;
// A pause after typing before the search runs, so each letter isn't a request.
const typingPauseMs = 350;
// The catalog covers these services; the rest only browse on their own site.
const catalogServices = ['netflix', 'prime', 'crunchyroll', 'sample'];

const kinds: { id: KindFilter; title: string }[] = [
  { id: 'all', title: 'All' },
  { id: 'movie', title: 'Movies' },
  { id: 'series', title: 'Series' },
];

// Pick something together: search the catalog, narrow it to a service or a
// kind, open a card, and start it for both of you. Mirrors TitlesView in
// apple/Sources/TitlesView.swift.
export function TitlesScreen({ room, onBack, onConnect }: {
  room: RoomSession;
  onBack: () => void;
  // Opens the screen where you sign in to your services.
  onConnect: () => void;
}) {
  const titles = room.titles;
  useObservable(titles);
  useObservable(room);
  useObservable(room.memory);
  const [search, setSearch] = useState(titles.query);
  const [width, setWidth] = useState(0);
  const [open, setOpen] = useState<TitleCard | null>(null);
  const partner = room.partner;

  // The first page, once. A later visit shows what was there.
  useEffect(() => { if (!titles.loaded && !titles.loading) void titles.load(); }, [titles]);
  useEffect(() => {
    if (search.trim() === titles.query.trim()) return;
    const timer = setTimeout(() => titles.setQuery(search), typingPauseMs);
    return () => clearTimeout(timer);
  }, [search, titles]);

  const services = lobbyServices(room.catalog?.providers.map(({ id }) => id) ?? null).filter(({ id }) => catalogServices.includes(id));
  const columns = width >= 1000 ? 6 : width >= 720 ? 5 : width >= 520 ? 4 : 3;
  const cardWidth = width > 0 ? Math.floor((width - gap * (columns - 1)) / columns) : undefined;
  const marks = { you: initial(displayName(room.me)), them: partner ? initial(displayName(partner)) : null };
  const chosen = titles.service ? providerById(titles.service) : null;
  const partnerName = partner ? firstName(partner) : null;
  // A service one of you hasn't signed in to can't be watched together yet.
  const missing = chosen && chosen.account !== false
    ? !room.connectedTo(chosen.id) ? `Connect your ${chosen.name} account to watch it together.`
      : partnerName && room.partnerConnectedTo(chosen.id) === false ? `${partnerName} hasn’t connected ${chosen.name} yet. Ask ${partnerName} in the call, or pick another service.` : null
    : null;

  // The match, as a card: the one on screen if it's there, else from its name.
  const openMatch = () => {
    const match = room.match;
    if (!match) return;
    setOpen(titles.titles.find(({ id }) => id === match.id) ?? stub(match));
  };

  return (
    <View style={styles.screen}>
    <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
      <View style={styles.page}>
        <View style={styles.header}>
          <RoundButton mark="‹" label="Back to the room" onPress={onBack} />
          <Rings size={18} lit={room.partnerOnline} />
        </View>

        <View style={styles.hero}>
          <Text style={display(42)} accessibilityRole="header">{partner ? 'Pick a movie together' : 'Pick something to watch'}</Text>
          <Text style={text(16, colors.mauve)}>
            {partner ? `Open a title and it starts for you and ${firstName(partner)}.` : 'Open a title and it starts for you.'}
          </Text>
        </View>

        <Field label="Search titles" value={search} onChangeText={setSearch} returnKeyType="search" autoCorrect={false} autoCapitalize="none" />

        <View style={styles.chips} accessibilityLabel="Service">
          <Chip title="All services" selected={titles.service === null} onPress={() => titles.setService(null)} />
          {services.map((service) => (
            <Chip
              key={service.id}
              title={service.name}
              selected={titles.service === service.id}
              onPress={() => titles.setService(service.id)}
              marks={partner && service.account !== false ? { you: room.connectedTo(service.id), them: room.partnerConnectedTo(service.id) } : undefined}
              label={chipLabel(service.name, service.account !== false, room.connectedTo(service.id), room.partnerConnectedTo(service.id), partnerName)}
            />
          ))}
        </View>
        {missing ? (
          <View style={styles.failure}>
            <Notice message={missing} tone="calm" />
            {!room.connectedTo(chosen!.id) ? <Button title={`Connect ${chosen!.name}`} compact onPress={onConnect} /> : null}
          </View>
        ) : null}
        <View style={styles.chips} accessibilityLabel="Kind">
          {kinds.map(({ id, title }) => <Chip key={id} title={title} selected={titles.kind === id} onPress={() => titles.setKind(id)} />)}
        </View>

        {room.error ? <Notice message={room.error} /> : null}
        {titles.error ? (
          <View style={styles.failure}>
            <Notice message={titles.error} />
            <Button title="Try again" compact onPress={() => { void titles.load(); }} />
          </View>
        ) : null}

        <View style={styles.grid} onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
          {titles.titles.map((card) => (
            <PosterCard
              key={card.id}
              card={card}
              width={cardWidth}
              onPress={() => setOpen(card)}
              picked={partner ? room.picked(card.id) : undefined}
              onPick={partner ? () => room.togglePick(card) : undefined}
              marks={marks}
            />
          ))}
        </View>

        {titles.loading ? <ActivityIndicator color={colors.blush} accessibilityLabel="Loading titles" /> : null}
        {titles.loaded && !titles.loading && !titles.error && titles.titles.length === 0 ? (
          <Text style={[text(16, colors.mauve), styles.centre]}>Nothing matches that. Try another search or service.</Text>
        ) : null}
        {titles.hasMore && !titles.loading ? (
          <View style={styles.more}>
            <Button title={titles.loadingMore ? 'Loading' : 'Show more'} kind="secondary" disabled={titles.loadingMore} onPress={() => { void titles.more(); }} />
          </View>
        ) : null}
      </View>
      {open ? <TitleSheet room={room} card={open} service={titles.service} onClose={() => setOpen(null)} /> : null}
    </ScrollView>
    {partner ? <MatchBar room={room} onWatch={openMatch} /> : null}
    </View>
  );
}

function chipLabel(name: string, needsAccount: boolean, mine: boolean, theirs: boolean | null, partner: string | null): string {
  if (!needsAccount || !partner) return name;
  if (mine && theirs !== false) return `${name}, you both have it`;
  if (!mine) return `${name}, you haven’t connected it`;
  return `${name}, ${partner} hasn’t connected it`;
}

// A title we only know by name, until its details load in the sheet.
function stub(pick: PickedTitle): TitleCard {
  return { id: pick.id, kind: pick.kind, title: pick.title, year: null, overview: '', rating: null, genres: [], poster: pick.poster, backdrop: null, services: [] };
}

// The bar under the cards: a match to watch, or how the picking is going.
function MatchBar({ room, onWatch }: { room: RoomSession; onWatch: () => void }) {
  const partner = room.partner;
  if (!partner) return null;
  const name = firstName(partner);
  const match = room.match;
  const theirs = room.partnerPicks.length;
  return (
    <View style={styles.matchBar} accessibilityLiveRegion="polite">
      {match ? (
        <>
          <View style={styles.matchText}>
            <Text style={text(13, colors.marquee, 'semibold')}>It’s a match</Text>
            <Text style={display(22)} numberOfLines={1}>{match.title}</Text>
          </View>
          <Button title="Watch now" label={`Watch now: ${match.title}`} primary onPress={onWatch} />
        </>
      ) : (
        <>
          <View style={styles.matchAvatar} aria-hidden>
            <Text style={text(13, colors.night, 'semibold')}>{initial(displayName(partner))}</Text>
          </View>
          <Text style={[text(14, colors.mauve), styles.matchText]}>
            {theirs > 0
              ? `${name} has picked ${theirs}. Tap the heart on one of them for a match.`
              : 'Tap the heart on anything you’d watch. When you both pick the same one, it’s a match.'}
          </Text>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  matchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 16,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
    backgroundColor: colors.plush,
  },
  matchText: { flex: 1, minWidth: 0 },
  matchAvatar: { width: 28, height: 28, borderRadius: 14, backgroundColor: colors.ice, alignItems: 'center', justifyContent: 'center' },
  scroll: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 32 },
  page: { width: '100%', maxWidth: 1080, alignSelf: 'center', gap: 18 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 48 },
  hero: { gap: 6 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  failure: { gap: 10, alignItems: 'flex-start' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap, alignItems: 'flex-start' },
  more: { alignItems: 'center' },
  centre: { textAlign: 'center' },
});
