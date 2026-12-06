import React, { useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { AccountStore } from '../core/account-store.ts';
import { displayName, type Account } from '../core/protocol.ts';
import { Button, Field, LinkButton, Notice, Panel } from './components.tsx';
import { colors, text, title } from './theme.ts';
import { useObservable } from './useObservable.ts';

// Copies PartnerView in apple/Sources/AccountViews.swift. The account menu is
// an inline panel because an Android alert holds at most three buttons.
export function PartnerScreen({ store, account }: { store: AccountStore; account: Account }) {
  useObservable(store);
  const [email, setEmail] = useState('');
  const [menu, setMenu] = useState(false);
  const partner = account.partner;

  const confirmEndPairing = () => {
    setMenu(false);
    Alert.alert('End your pairing?', 'Your shared room will close for both of you.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'End pairing', style: 'destructive', onPress: () => { store.unpair(); } },
    ]);
  };
  const confirmDelete = () => {
    setMenu(false);
    Alert.alert('Delete your account?', 'Your shared room and account access will end.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete account', style: 'destructive', onPress: () => { store.deleteAccount(); } },
    ]);
  };
  const invite = async () => {
    await store.invite(email);
    if (store.error === null) setEmail('');
  };

  return (
    <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
      <View style={styles.column}>
        <View style={styles.header}>
          <View style={styles.heading}>
            <Text style={title(42)} accessibilityRole="header">Your room</Text>
            <Text style={text(15, colors.lavender)}>{account.user.email}</Text>
          </View>
          <Button title={menu ? 'Close' : 'Account'} label={menu ? 'Close account menu' : 'Account'} onPress={() => setMenu(!menu)} disabled={store.busy} />
        </View>
        {menu ? (
          <Panel style={styles.menu}>
            <Button title="Sign out" onPress={() => { setMenu(false); store.signOut(); }} disabled={store.busy} />
            {partner ? <Button title="End pairing" onPress={confirmEndPairing} disabled={store.busy} /> : null}
            <Button title="Delete account" onPress={confirmDelete} disabled={store.busy} />
          </Panel>
        ) : null}
        {partner ? (
          <Panel style={styles.card}>
            <Text style={title(26)}>{displayName(partner)}</Text>
            <Text style={text(16, colors.lavender)}>{partner.email}</Text>
            <Button title="Enter watch room" primary onPress={() => store.enterRoom()} style={styles.start} />
          </Panel>
        ) : (
          <Panel style={styles.card}>
            <Text style={title(25)}>Invite your partner</Text>
            <Text style={text(16, colors.lavender)}>They can accept after signing in with the email you enter.</Text>
            <Field
              label="Partner’s email"
              value={email}
              onChangeText={setEmail}
              keyboardType="email-address"
              autoComplete="email"
              autoCapitalize="none"
              autoCorrect={false}
            />
            <Button title="Send invitation" primary onPress={invite} disabled={!email.includes('@') || store.busy} style={styles.start} />
          </Panel>
        )}
        {account.invitations.map((invitation) => (
          <Panel key={invitation.id} style={styles.invitation}>
            <Text style={text()}>
              {invitation.direction === 'incoming' ? `Invitation from ${invitation.email}` : `Waiting for ${invitation.email}`}
            </Text>
            {invitation.direction === 'incoming' ? (
              <View style={styles.row}>
                <Button title="Accept" primary onPress={() => store.answer(invitation, true)} disabled={store.busy} />
                <Button title="Decline" onPress={() => store.answer(invitation, false)} disabled={store.busy} />
              </View>
            ) : null}
          </Panel>
        ))}
        <View style={styles.refresh}>
          <LinkButton title="Refresh invitations" onPress={() => store.refresh()} disabled={store.busy} />
        </View>
        {store.error ? <Notice message={store.error} /> : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { paddingHorizontal: 20, paddingVertical: 28 },
  column: { width: '100%', maxWidth: 620, alignSelf: 'center', gap: 18 },
  header: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 },
  heading: { flex: 1, gap: 5 },
  menu: { padding: 12, gap: 8 },
  card: { padding: 20, gap: 12 },
  start: { alignSelf: 'flex-start' },
  invitation: { padding: 16, gap: 10 },
  row: { flexDirection: 'row', gap: 8 },
  refresh: { alignItems: 'flex-start' },
});
