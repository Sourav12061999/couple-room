import React from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { firstName } from '../core/protocol.ts';
import { servicesFor, type ProviderConfig } from '../core/providers.ts';
import type { RoomSession } from '../core/room-session.ts';
import { Button, RoundButton } from './components.tsx';
import { alpha, colors, display, text } from './theme.ts';
import { useObservable } from './useObservable.ts';

// Your streaming services: which you've signed in to, and which your partner
// has. Signing in happens on each service's own page, in a private browser
// only you can see. Mirrors ConnectView in apple/Sources/ConnectView.swift.
export function ConnectScreen({ room, onBack, onSignIn, justConnected }: {
  room: RoomSession;
  onBack: () => void;
  // Opens the service's own sign-in page.
  onSignIn: (provider: ProviderConfig) => void;
  // The service that was just signed in to, for the confirmation.
  justConnected: string | null;
}) {
  useObservable(room.memory);
  const partner = room.partner;
  const name = partner ? firstName(partner) : null;
  const services = servicesFor('android');
  const done = services.find(({ id }) => id === justConnected && room.connectedTo(id)) ?? null;

  return (
    <ScrollView contentContainerStyle={styles.scroll}>
      <View style={styles.page}>
        <View style={styles.header}>
          <RoundButton mark="‹" label="Back to the room" onPress={onBack} />
        </View>
        <View style={styles.heading}>
          <Text style={display(38)} accessibilityRole="header">Your streaming services</Text>
          <Text style={text(15, colors.mauve)}>
            Sign in to the ones you pay for, on each service’s own page. Couple Room never sees your password.
          </Text>
        </View>

        <View style={styles.list}>
          {services.map((provider, index) => {
            const needsAccount = provider.account !== false;
            const mine = room.connectedTo(provider.id);
            const theirs = room.partnerConnectedTo(provider.id);
            const status = !needsAccount ? 'No sign-in needed'
              : mine ? (provider.id === justConnected ? 'Connected just now' : 'Connected')
              : name && theirs ? `${name} has it` : 'Not connected';
            const canSignIn = needsAccount && provider.android?.privateSignin !== false;
            return (
              <View key={provider.id} style={[styles.row, index > 0 && styles.divided]}>
                <View style={[styles.logo, { backgroundColor: alpha(provider.accent, 0.22), borderColor: alpha(provider.accent, 0.5) }]} aria-hidden>
                  <Text style={text(15, colors.moonlight, 'semibold')}>{provider.name.slice(0, 1)}</Text>
                </View>
                <View style={styles.rowText}>
                  <Text style={text(16, colors.moonlight, 'semibold')}>{provider.name}</Text>
                  <Text style={text(13, mine || !needsAccount ? colors.ok : colors.mauve)}>{status}</Text>
                </View>
                {needsAccount && mine ? (
                  <Text style={text(20, colors.ok)} accessibilityLabel={`${provider.name} is connected`}>✓</Text>
                ) : canSignIn ? (
                  <Button
                    title="Connect"
                    label={`Connect ${provider.name}`}
                    kind={name && theirs ? 'primary' : 'secondary'}
                    compact
                    onPress={() => onSignIn(provider)}
                  />
                ) : needsAccount ? (
                  <Text style={text(13, colors.mauve)}>Sign in on its page</Text>
                ) : null}
              </View>
            );
          })}
        </View>

        {done ? (
          <View style={styles.toast} accessible accessibilityLiveRegion="polite">
            <Text style={text(15, colors.moonlight)}>
              {done.name} connected.{name && room.partnerConnectedTo(done.id) ? ` You and ${name} can watch it together now.` : ''}
            </Text>
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 20, paddingTop: 12, paddingBottom: 32 },
  page: { width: '100%', maxWidth: 720, alignSelf: 'center', gap: 20 },
  header: { flexDirection: 'row', alignItems: 'center', minHeight: 48 },
  heading: { gap: 8 },
  list: {
    borderRadius: 24,
    backgroundColor: colors.velvet,
    borderWidth: 1,
    borderColor: colors.line,
    paddingHorizontal: 16,
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 80 },
  divided: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.line },
  logo: { width: 44, height: 44, borderRadius: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  rowText: { flex: 1, gap: 2 },
  toast: { padding: 16, borderRadius: 18, backgroundColor: 'rgba(158, 230, 181, 0.1)', borderWidth: 1, borderColor: 'rgba(158, 230, 181, 0.3)' },
});
