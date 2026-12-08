import React from 'react';
import { Alert, Modal, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { AccountStore } from '../core/account-store.ts';
import { firstName, type Account } from '../core/protocol.ts';
import { Button, LinkButton, Notice, Surface } from './components.tsx';
import { InvitePanel } from './InvitePanel.tsx';
import { colors, display, text } from './theme.ts';
import { useObservable } from './useObservable.ts';

// Your account: who you're paired with, invitations, signing out. Opened
// from the lobby. Mirrors the account menu in apple/Sources/AccountViews.swift;
// a sheet because an Android alert holds at most three buttons.
export function AccountSheet({ store, account, onClose }: { store: AccountStore; account: Account; onClose: () => void }) {
  useObservable(store);
  const insets = useSafeAreaInsets();
  const partner = account.partner;

  // Leaving the room first stops a screen share cleanly.
  const leaveThen = (action: () => Promise<void>) => {
    onClose();
    void store.leaveRoom().then(action);
  };
  const confirmEndPairing = () => {
    Alert.alert('End your pairing?', 'Your shared room will close for both of you.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'End pairing', style: 'destructive', onPress: () => { onClose(); void store.unpair(); } },
    ]);
  };
  const confirmDelete = () => {
    Alert.alert('Delete your account?', 'Your shared room and account access will end.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Delete account', style: 'destructive', onPress: () => leaveThen(() => store.deleteAccount()) },
    ]);
  };

  return (
    <Modal visible transparent animationType="slide" onRequestClose={onClose}>
      <View style={styles.scrim}>
        <View style={[styles.sheet, { paddingBottom: insets.bottom + 16, marginTop: insets.top + 40 }]}>
          <View style={styles.header}>
            <Text style={display(32)} accessibilityRole="header">Your account</Text>
            <Button title="Close" kind="quiet" compact label="Close account" onPress={onClose} />
          </View>
          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            <Surface style={styles.card}>
              <Text style={text(14, colors.mauve)}>Signed in as</Text>
              <Text style={text(17, colors.moonlight, 'medium')} selectable>{account.user.email}</Text>
              {partner ? (
                <>
                  <Text style={[text(14, colors.mauve), styles.gapAbove]}>Paired with {firstName(partner)}</Text>
                  <Text style={text(17, colors.moonlight, 'medium')} selectable>{partner.email}</Text>
                </>
              ) : null}
            </Surface>
            {partner ? null : <InvitePanel store={store} account={account} />}
            {store.error ? <Notice message={store.error} /> : null}
            <View style={styles.actions}>
              {partner ? null : <LinkButton title="Check for invitations" onPress={() => store.refresh()} disabled={store.busy} />}
              <Button title="Sign out" onPress={() => leaveThen(() => store.signOut())} disabled={store.busy} />
              {partner ? <Button title="End pairing" kind="danger" onPress={confirmEndPairing} disabled={store.busy} /> : null}
              <Button title="Delete account" kind="danger" onPress={confirmDelete} disabled={store.busy} />
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  scrim: { flex: 1, backgroundColor: 'rgba(18, 11, 22, 0.72)', justifyContent: 'flex-end' },
  sheet: {
    flexShrink: 1,
    width: '100%',
    maxWidth: 620,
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
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  body: { gap: 18, paddingBottom: 8 },
  card: { padding: 18, gap: 2 },
  gapAbove: { marginTop: 12 },
  actions: { gap: 10 },
});
