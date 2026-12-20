import React, { useEffect, useState } from 'react';
import { Modal, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ProviderBrowser } from '../core/browser.ts';
import { homeUrl, type ProviderConfig } from '../core/providers.ts';
import { CoupleWebView } from '../native/CoupleWebView.tsx';
import { Button, RoundButton } from './components.tsx';
import { colors, display, text } from './theme.ts';
import { useObservable } from './useObservable.ts';

// A private browser for signing in to a service ahead of time. It has its
// own ProviderBrowser, not the room's, so nothing here reaches the room or
// your partner. The service remembers the sign-in for the room's browser.
// Mirrors SignInSheet in apple/Sources/SignInSheet.swift.
export function SignInSheet({ provider, apiBase, onDone }: {
  provider: ProviderConfig;
  apiBase: string;
  // `finished` is true when Done was pressed, false when the person backed out.
  onDone: (finished: boolean) => void;
}) {
  const insets = useSafeAreaInsets();
  const [browser] = useState(() => {
    const created = new ProviderBrowser({ platform: 'android', apiBase, now: () => performance.now() });
    // Private: nothing on these pages is chosen, held or reported.
    created.open(provider, homeUrl(provider, apiBase, 'android'), 'private');
    return created;
  });
  useObservable(browser);
  useEffect(() => {
    if (!browser.provider) browser.open(provider, homeUrl(provider, apiBase, 'android'), 'private');
    return () => browser.close();
  }, [browser, provider, apiBase]);

  return (
    <Modal
      visible
      animationType="slide"
      onRequestClose={() => { if (browser.canGoBack) browser.goBack(); else onDone(false); }}
    >
      <View style={[styles.sheet, { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
        <View style={styles.bar}>
          <RoundButton mark="‹" label="Go back a page" onPress={() => browser.goBack()} disabled={!browser.canGoBack} />
          <View style={styles.title}>
            <Text style={display(22)} numberOfLines={1} accessibilityRole="header">Sign in to {provider.name}</Text>
            <Text style={text(13, colors.mauve)} numberOfLines={1}>Only you can see this</Text>
          </View>
          <Button title="Done" primary compact onPress={() => onDone(true)} />
        </View>
        <View style={styles.page}>
          {browser.provider ? (
            <CoupleWebView key={browser.session} browser={browser} />
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  sheet: { flex: 1, backgroundColor: colors.night },
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  title: { flex: 1, minWidth: 0 },
  page: { flex: 1 },
});
