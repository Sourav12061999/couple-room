import React, { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { firstName } from '../core/protocol.ts';
import { lobbyServices } from '../core/providers.ts';
import type { RoomSession } from '../core/room-session.ts';
import type { KindFilter, TitleCard } from '../core/titles.ts';
import { Button, Field, Notice, Rings, RoundButton } from './components.tsx';
import { Chip, PosterCard, TitleSheet } from './TitleParts.tsx';
import { colors, display, text } from './theme.ts';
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
export function TitlesScreen({ room, onBack }: { room: RoomSession; onBack: () => void }) {
  const titles = room.titles;
  useObservable(titles);
  useObservable(room);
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

  return (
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
            <Chip key={service.id} title={service.name} selected={titles.service === service.id} onPress={() => titles.setService(service.id)} />
          ))}
        </View>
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
          {titles.titles.map((card) => <PosterCard key={card.id} card={card} width={cardWidth} onPress={() => setOpen(card)} />)}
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
  );
}

const styles = StyleSheet.create({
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
