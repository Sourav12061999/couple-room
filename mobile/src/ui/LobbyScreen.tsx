import React, { useEffect, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { AccountStore } from '../core/account-store.ts';
import { firstName, type Account } from '../core/protocol.ts';
import { placeIn, timeIn } from '../core/time.ts';
import { availability, lobbyServices, type ProviderConfig } from '../core/providers.ts';
import type { RoomSession } from '../core/room-session.ts';
import { AccountSheet } from './AccountSheet.tsx';
import { Button, LinkButton, Rings, Tap } from './components.tsx';
import { InvitePanel } from './InvitePanel.tsx';
import { RoomNotices, RoomTools, Seats } from './RoomParts.tsx';
import { alpha, colors, display, text } from './theme.ts';

const gap = 14;
// A tapped card says it's opening until the room moves on (or says no).
const openingForMs = 8_000;

// Home is the room: the two of you, your seats, and the services to pick
// from. Mirrors LobbyView in apple/Sources/LobbyView.swift.
export function LobbyScreen({ room, store, account, chatOpen, onChat, onSignIn, onPick, onServices }: {
  room: RoomSession;
  store?: AccountStore;
  account?: Account | null;
  chatOpen: boolean;
  onChat: () => void;
  // Opens the private sign-in browser for a service.
  onSignIn: (provider: ProviderConfig) => void;
  // Opens the cards: search films and series and start one for both of you.
  onPick: () => void;
  // Opens the screen where you sign in to your services.
  onServices: () => void;
}) {
  const [accountOpen, setAccountOpen] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const [gridWidth, setGridWidth] = useState(0);
  const partner = room.partner;
  const together = room.partnerOnline;
  const snapshot = room.snapshot;

  useEffect(() => { if (room.error) setOpening(null); }, [room.error]);
  useEffect(() => {
    if (opening === null) return;
    const timer = setTimeout(() => setOpening(null), openingForMs);
    return () => clearTimeout(timer);
  }, [opening]);

  const services = lobbyServices(room.catalog?.providers.map(({ id }) => id) ?? null);
  const real = services.filter((provider) => !provider.sample);
  const sample = services.find((provider) => provider.sample) ?? null;
  const columns = gridWidth >= 720 ? 4 : 2;
  const cardWidth = gridWidth > 0 ? Math.floor((gridWidth - gap * (columns - 1)) / columns) : undefined;
  const wideWidth = cardWidth !== undefined && columns === 4 ? cardWidth * 2 + gap : cardWidth;
  const action = partner ? 'Choose together' : 'Browse';
  const hint = partner ? `Opens it here, and ${firstName(partner)} sees what you choose` : 'Opens it here';

  const open = (provider: ProviderConfig) => {
    setOpening(provider.id);
    room.openService(provider.id);
  };
  const reasonFor = (provider: ProviderConfig) => {
    const result = availability(snapshot, room.me, provider, 'android');
    return result.ok ? null : result.reason;
  };

  // Where your partner is, and what time it is for them.
  const device = partner ? snapshot?.devices?.[partner.id] : undefined;
  const theirTime = timeIn(device?.tz);
  const theirPlace = placeIn(device?.tz);
  const notes = !together && partner ? (snapshot?.messages ?? []).filter((message) => message.userId === partner.id).slice(-room.unread) : [];

  const presence = !room.connected
    ? room.status
    : partner ? (together ? `${firstName(partner)} is here` : `${firstName(partner)} isn’t here yet`) : 'Just you for now';
  const incoming = account?.invitations.some((invitation) => invitation.direction === 'incoming') ?? false;
  const invite = room.solo && store && account ? <InvitePanel store={store} account={account} /> : null;

  return (
    <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
      <View style={styles.page}>
        <View style={styles.header}>
          <View style={styles.brand}>
            <Rings size={18} lit={together} />
            <Text style={text(15, colors.mauve, 'medium')}>Couple Room</Text>
          </View>
          {store && account ? (
            <Button title="Account" kind="quiet" compact onPress={() => setAccountOpen(true)} hint="Pairing, sign out and your account" />
          ) : null}
        </View>

        <View style={styles.hero}>
          <Text style={[display(46), styles.center]} accessibilityRole="header" numberOfLines={2}>
            {partner ? `${firstName(room.me)} & ${firstName(partner)}` : 'Your room'}
          </Text>
          <Text style={[text(16, together ? colors.marquee : colors.mauve, 'medium'), styles.center]} accessibilityLiveRegion="polite">
            {presence}
          </Text>
          {partner && theirTime ? (
            <Text style={[text(14, colors.mauve), styles.center]} accessibilityLabel={`${firstName(partner)}’s time${theirPlace ? ` in ${theirPlace}` : ''} is ${theirTime}`}>
              {firstName(partner)}’s time{theirPlace ? ` in ${theirPlace}` : ''}: {theirTime}
            </Text>
          ) : null}
          <Seats room={room} />
          <RoomTools room={room} chatOpen={chatOpen} onChat={onChat} />
        </View>

        {partner && notes.length > 0 ? (
          <View style={styles.notes} accessible accessibilityLabel={`${notes.length} ${notes.length === 1 ? 'note' : 'notes'} from ${firstName(partner)}`}>
            <Text style={text(15, colors.moonlight, 'semibold')}>{notes.length} {notes.length === 1 ? 'note' : 'notes'} from {firstName(partner)}</Text>
            {notes.map((note) => <Text key={note.id} style={text(14, colors.mauve)} numberOfLines={2}>{note.text}</Text>)}
            <Button title="Reply" compact primary onPress={onChat} style={styles.noteReply} />
          </View>
        ) : null}

        <RoomNotices room={room} style={styles.flush} />
        {incoming ? invite : null}

        <View style={styles.section}>
          <Text style={display(30)} accessibilityRole="header">
            {partner ? 'What are we watching tonight?' : 'What are you watching tonight?'}
          </Text>
          <View style={styles.pick}>
            <Button
              title={partner ? 'Pick a movie together' : 'Pick something to watch'}
              primary
              onPress={onPick}
              hint="Search films and series, and start one for both of you"
            />
            <LinkButton title="Your streaming services" onPress={onServices} color={colors.mauve} />
          </View>
          <View style={styles.grid} onLayout={(event) => setGridWidth(event.nativeEvent.layout.width)}>
            {real.map((provider) => (
              <ServiceTicket
                key={provider.id}
                provider={provider}
                width={cardWidth}
                action={action}
                hint={hint}
                reason={reasonFor(provider)}
                opening={opening === provider.id}
                onOpen={() => open(provider)}
                onSignIn={(provider.platforms as string[]).includes('android') && provider.android?.privateSignin !== false && !room.connectedTo(provider.id) ? () => onSignIn(provider) : null}
                stub={!(provider.platforms as string[]).includes('android') ? 'Sign in on your Mac' : provider.account === false ? 'Plays without signing in' : 'Connected'}
              />
            ))}
          </View>
          <View style={styles.grid}>
            {sample ? (
              <ServiceTicket
                provider={sample}
                width={wideWidth}
                action={action}
                hint={hint}
                reason={reasonFor(sample)}
                opening={opening === sample.id}
                onOpen={() => open(sample)}
                onSignIn={null}
                note="Try it without a subscription"
              />
            ) : null}
            <GamesCard width={wideWidth} />
          </View>
        </View>

        {incoming ? null : invite}
      </View>

      {accountOpen && store && account ? <AccountSheet store={store} account={account} onClose={() => setAccountOpen(false)} /> : null}
    </ScrollView>
  );
}

// A lit ticket for one service: tap the ticket to start choosing; the stub
// holds a private sign-in. A service this device (or your partner's) can't
// play shows why instead.
function ServiceTicket({ provider, width, action, hint, reason, opening, onOpen, onSignIn, note, stub = '' }: {
  provider: ProviderConfig;
  width: number | undefined;
  action: string;
  hint: string;
  reason: string | null;
  opening: boolean;
  onOpen: () => void;
  onSignIn: (() => void) | null;
  // What the stub says when there's no private sign-in here.
  stub?: string;
  note?: string;
}) {
  const accent = provider.accent;
  const available = reason === null;
  const lit = available ? 1 : 0.35;
  return (
    <View
      style={[
        styles.ticket,
        width !== undefined ? { width } : styles.ticketFallback,
        { borderColor: available ? alpha(accent, 0.34) : colors.line },
      ]}
    >
      <Tap
        accessibilityRole="button"
        accessibilityLabel={`${provider.name}, ${available ? action : reason}`}
        accessibilityHint={available ? hint : undefined}
        accessibilityState={{ disabled: !available, busy: opening }}
        disabled={!available || opening}
        onPress={onOpen}
        ring={accent}
        ringOffset={-3}
        style={({ pressed }) => [
          styles.ticketMain,
          { backgroundImage: `radial-gradient(ellipse at 50% 0%, ${alpha(accent, (pressed ? 0.34 : 0.22) * lit)} 0%, rgba(18, 11, 22, 0) 72%)` },
          pressed && styles.ticketPressed,
        ]}
      >
        <View style={[styles.marquee, { backgroundColor: alpha(accent, lit), boxShadow: available ? `0 0 16px ${alpha(accent, 0.85)}` : undefined }]} aria-hidden />
        <View style={styles.ticketText}>
          <Text style={display(28, available ? colors.moonlight : colors.mauve)} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>
            {provider.name}
          </Text>
          {note ? <Text style={text(14, colors.mauve)}>{note}</Text> : null}
        </View>
        {available ? (
          <View style={styles.action}>
            {opening ? <ActivityIndicator size="small" color={colors.night} /> : null}
            <Text style={text(14, colors.night, 'semibold')}>{opening ? 'Opening' : action}</Text>
          </View>
        ) : (
          <View style={styles.reason}>
            <View style={styles.reasonDot} aria-hidden />
            <Text style={[text(14, colors.moonlight, 'medium'), styles.flex]}>{reason}</Text>
          </View>
        )}
      </Tap>
      {note ? null : (
        <>
          <View style={styles.perforation} aria-hidden>
            <View style={[styles.notch, styles.notchLeft]} />
            <View style={styles.dashes} />
            <View style={[styles.notch, styles.notchRight]} />
          </View>
          <View style={styles.stub}>
            {onSignIn ? (
              <LinkButton title="Sign in" label={`Sign in to ${provider.name}, privately`} onPress={onSignIn} color={colors.mauve} />
            ) : (
              <Text style={text(13, colors.mauve)}>{stub}</Text>
            )}
          </View>
        </>
      )}
    </View>
  );
}

// Where games will go.
function GamesCard({ width }: { width: number | undefined }) {
  return (
    <View
      style={[styles.ticket, styles.games, width !== undefined ? { width } : styles.ticketFallback]}
      accessible
      accessibilityLabel="Games for two, coming soon"
      accessibilityState={{ disabled: true }}
    >
      <View style={styles.ticketMain}>
        <View style={styles.ticketText}>
          <Text style={display(28, colors.mauve)} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8}>Games for two</Text>
          <Text style={text(14, colors.mauve)}>Something to play between films</Text>
        </View>
        <View style={styles.soon}>
          <Text style={text(13, colors.mauve, 'medium')}>Coming soon</Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 32 },
  page: { width: '100%', maxWidth: 1080, alignSelf: 'center', gap: 26 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 48 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  hero: { alignItems: 'center', gap: 14 },
  center: { textAlign: 'center' },
  flush: { paddingHorizontal: 0, paddingVertical: 0 },
  section: { gap: 16 },
  pick: { alignItems: 'flex-start', gap: 4 },
  notes: { gap: 6, padding: 16, borderRadius: 20, backgroundColor: colors.velvet, borderWidth: 1, borderColor: colors.line },
  noteReply: { alignSelf: 'flex-start', marginTop: 4 },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap },
  flex: { flex: 1 },
  ticket: {
    borderRadius: 18,
    borderWidth: 1,
    backgroundColor: 'rgba(18, 11, 22, 0.72)',
    overflow: 'hidden',
  },
  ticketFallback: { flexBasis: '46%', flexGrow: 1 },
  ticketMain: { flexGrow: 1, minHeight: 136, paddingHorizontal: 16, paddingTop: 24, paddingBottom: 16, gap: 16, justifyContent: 'space-between' },
  ticketPressed: { transform: [{ scale: 0.985 }] },
  ticketText: { gap: 4 },
  marquee: { position: 'absolute', top: 0, left: 18, right: 18, height: 3, borderBottomLeftRadius: 3, borderBottomRightRadius: 3 },
  action: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    alignSelf: 'flex-start',
    minHeight: 36,
    paddingHorizontal: 14,
    borderRadius: 999,
    backgroundColor: colors.blush,
  },
  reason: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36 },
  reasonDot: { width: 7, height: 7, borderRadius: 4, borderWidth: 1.5, borderColor: colors.mauve },
  perforation: { height: 16, justifyContent: 'center' },
  dashes: { marginHorizontal: 14, borderTopWidth: 1.5, borderStyle: 'dashed', borderColor: colors.line },
  notch: {
    position: 'absolute',
    top: 0,
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: colors.velvet,
    borderWidth: 1,
    borderColor: colors.line,
  },
  notchLeft: { left: -9 },
  notchRight: { right: -9 },
  stub: { minHeight: 48, paddingHorizontal: 16, paddingBottom: 4, justifyContent: 'center', alignItems: 'flex-start' },
  games: { borderStyle: 'dashed', borderColor: 'rgba(187, 174, 184, 0.3)', backgroundColor: 'rgba(18, 11, 22, 0.4)' },
  soon: {
    alignSelf: 'flex-start',
    minHeight: 32,
    justifyContent: 'center',
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(187, 174, 184, 0.35)',
  },
});
