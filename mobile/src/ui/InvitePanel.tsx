import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { AccountStore } from '../core/account-store.ts';
import { displayName, type Account } from '../core/protocol.ts';
import { Button, Field, Surface } from './components.tsx';
import { colors, display, text } from './theme.ts';

// Invitations in and out, and the form to invite your partner. Shown on the
// home screen and in a room of your own. Mirrors InvitePanel in AccountViews.swift.
export function InvitePanel({ store, account }: { store: AccountStore; account: Account }) {
  const [email, setEmail] = useState('');
  const incoming = account.invitations.filter((invitation) => invitation.direction === 'incoming');
  const outgoing = account.invitations.filter((invitation) => invitation.direction === 'outgoing');

  const invite = async () => {
    await store.invite(email);
    if (store.error === null) setEmail('');
  };

  return (
    <View style={styles.stack}>
      {incoming.map((invitation) => {
        const name = displayName({ id: invitation.id, email: invitation.email });
        return (
          <Surface key={invitation.id} style={[styles.card, styles.incoming]}>
            <Text style={display(30)}>{name} saved you a seat</Text>
            <Text style={text(15, colors.mauve)}>Accept to share a room with {invitation.email}.</Text>
            <View style={styles.row}>
              <Button title="Accept" primary onPress={() => store.answer(invitation, true)} disabled={store.busy} />
              <Button title="Decline" kind="quiet" onPress={() => store.answer(invitation, false)} disabled={store.busy} />
            </View>
          </Surface>
        );
      })}
      <Surface style={styles.card}>
        <Text style={display(30)} accessibilityRole="header">Invite your partner</Text>
        <Text style={text(15, colors.mauve)}>
          Enter the email they’ll sign in with. Once they accept, you’ll both have the same room.
        </Text>
        <Field
          label="Partner’s email"
          value={email}
          onChangeText={setEmail}
          keyboardType="email-address"
          autoComplete="email"
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="send"
          onSubmitEditing={() => { if (email.includes('@')) void invite(); }}
        />
        <Button title="Send invitation" primary onPress={invite} disabled={!email.includes('@') || store.busy} style={styles.start} />
        {outgoing.map((invitation) => (
          <View key={invitation.id} style={styles.sent} accessible>
            <View style={styles.sentDot} aria-hidden />
            <Text style={[text(15, colors.moonlight), styles.flex]}>Waiting for {invitation.email} to accept</Text>
          </View>
        ))}
      </Surface>
    </View>
  );
}

const styles = StyleSheet.create({
  stack: { gap: 16 },
  card: { padding: 22, gap: 14 },
  incoming: { borderColor: 'rgba(233, 201, 143, 0.5)', boxShadow: '0 0 28px rgba(233, 201, 143, 0.12)' },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  start: { alignSelf: 'flex-start' },
  sent: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  sentDot: { width: 8, height: 8, borderRadius: 4, borderWidth: 1.5, borderColor: colors.blush },
  flex: { flex: 1 },
});
