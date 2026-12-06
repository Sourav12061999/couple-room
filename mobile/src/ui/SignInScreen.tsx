import React, { useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { AccountStore } from '../core/account-store.ts';
import { Button, Field, LinkButton, Mark, Notice, Panel } from './components.tsx';
import { colors, text, title } from './theme.ts';
import { useObservable } from './useObservable.ts';

// Copies SignInView in apple/Sources/AccountViews.swift.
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
      <Panel style={styles.panel}>
        <Mark />
        <View style={styles.heading}>
          <Text style={title(44)} accessibilityRole="header">Watch together</Text>
          <Text style={text(17, colors.lavender)}>
            {pending ? `Enter the code sent to ${pending}.` : 'Sign in with your email to open a private room for two.'}
          </Text>
        </View>
        {pending ? (
          <>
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
            />
            {store.localCode ? <Notice message={`Local test code ${store.localCode}`} /> : null}
            <Button title="Sign in" primary onPress={verify} disabled={cleanedCode.length !== 6 || store.busy} />
            <View style={styles.row}>
              <LinkButton title="Change email" disabled={store.busy} onPress={() => { setCode(''); store.changeEmail(); }} />
              <LinkButton title="Send a new code" disabled={store.busy} onPress={() => store.sendCode(pending)} />
            </View>
          </>
        ) : (
          <>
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
          </>
        )}
        {store.error ? <Notice message={store.error} /> : null}
        {store.busy ? <ActivityIndicator color={colors.lilac} style={styles.spinner} /> : null}
      </Panel>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 20, paddingVertical: 48 },
  panel: { width: '100%', maxWidth: 495, alignSelf: 'center', padding: 26, gap: 22 },
  heading: { gap: 8 },
  row: { flexDirection: 'row', justifyContent: 'space-between' },
  spinner: { alignSelf: 'flex-start' },
});
