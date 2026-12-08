import React, { useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { AccountStore } from '../core/account-store.ts';
import { Button, Field, LinkButton, Notice, Rings } from './components.tsx';
import { colors, display, text } from './theme.ts';
import { useObservable } from './useObservable.ts';

// Mirrors SignInView in apple/Sources/AccountViews.swift.
export function SignInScreen({ store }: { store: AccountStore }) {
  useObservable(store);
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const pending = store.pendingEmail;
  const cleanedCode = code.trim();

  const requestCode = () => {
    if (!email.includes('@')) return;
    return store.sendCode(email);
  };
  const verify = () => {
    if (cleanedCode.length !== 6) return;
    return store.confirmCode(cleanedCode);
  };

  return (
    <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
      <View style={styles.column}>
        <View style={styles.brand}>
          <Rings size={22} />
          <Text style={text(15, colors.mauve, 'medium')}>Couple Room</Text>
        </View>
        <View style={styles.heading}>
          <Text style={display(pending ? 46 : 54)} accessibilityRole="header">
            {pending ? 'Check your email' : 'Save me a seat.'}
          </Text>
          <Text style={text(17, colors.mauve)}>
            {pending
              ? `Enter the code sent to ${pending}.`
              : 'A private movie room for the two of you. Sign in with your email to open yours.'}
          </Text>
        </View>
        {pending ? (
          <View style={styles.form}>
            <Field
              key="code"
              label="Six-digit code"
              value={code}
              onChangeText={setCode}
              keyboardType="number-pad"
              autoComplete="one-time-code"
              textContentType="oneTimeCode"
              maxLength={6}
              returnKeyType="go"
              onSubmitEditing={verify}
              large
            />
            {store.localCode ? <Notice tone="calm" message={`Local test code ${store.localCode}`} /> : null}
            <Button title="Sign in" primary onPress={verify} disabled={cleanedCode.length !== 6 || store.busy} />
            <View style={styles.row}>
              <LinkButton title="Change email" disabled={store.busy} onPress={() => { setCode(''); store.changeEmail(); }} />
              <LinkButton title="Send a new code" disabled={store.busy} onPress={() => store.sendCode(pending)} />
            </View>
          </View>
        ) : (
          <View style={styles.form}>
            <Field
              key="email"
              label="Email address"
              value={email}
              onChangeText={setEmail}
              keyboardType="email-address"
              autoComplete="email"
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="send"
              onSubmitEditing={requestCode}
            />
            <Button title="Send sign-in code" primary onPress={requestCode} disabled={!email.includes('@') || store.busy} />
          </View>
        )}
        {store.error ? <Notice message={store.error} /> : null}
        {store.busy ? <ActivityIndicator color={colors.blush} style={styles.spinner} /> : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 28, paddingVertical: 48 },
  column: { width: '100%', maxWidth: 460, alignSelf: 'center', gap: 28 },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  heading: { gap: 12 },
  form: { gap: 16 },
  row: { flexDirection: 'row', justifyContent: 'space-between' },
  spinner: { alignSelf: 'flex-start' },
});
