import React, { useEffect, useState } from 'react';
import { ActivityIndicator, AppState, KeyboardAvoidingView, StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { API_URL } from './src/config.ts';
import { AccountStore } from './src/core/account-store.ts';
import { WatchApi } from './src/core/api.ts';
import { ProviderBrowser } from './src/core/browser.ts';
import { DeviceMemory } from './src/core/device-memory.ts';
import { PlaybackController, systemTimers } from './src/core/playback.ts';
import { RoomSession } from './src/core/room-session.ts';
import { keychainStore } from './src/native/secure-store.ts';
import { openNativeSocket } from './src/native/socket.ts';
import { systemPrompts } from './src/native/system-prompts.ts';
import { WebRtcMedia } from './src/native/webrtc-media.ts';
import { Button, LinkButton, Notice, Rings } from './src/ui/components.tsx';
import { RoomLifecycle } from './src/ui/lifecycle.ts';
import { RoomScreen } from './src/ui/RoomScreen.tsx';
import { SignInScreen } from './src/ui/SignInScreen.tsx';
import { backdrop, colors, text } from './src/ui/theme.ts';
import { useObservable } from './src/ui/useObservable.ts';

// Mirrors CoupleRoomApp.swift: one account store, and the room as home once
// you're signed in.

interface RoomViews { media: WebRtcMedia; apiBase: string }
const roomViews = new WeakMap<RoomSession, RoomViews>();

function newId(): string {
  const part = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
  return `${part()}${part()}-${part()}-${part()}-${part()}-${part()}${part()}${part()}`;
}

function createAccountStore(): AccountStore {
  const api = new WatchApi(API_URL);
  // The services you've signed in to and the messages you've read, kept on
  // this device between launches.
  const memory = new DeviceMemory(keychainStore);
  void memory.load();
  return new AccountStore({
    api,
    store: keychainStore,
    showDebugCode: __DEV__,
    newId,
    createRoom: ({ token, pairId, me, partner, deviceId }) => {
      const media = new WebRtcMedia();
      // This person's in-app browser: the service while choosing, their own
      // player while watching.
      const browser = new ProviderBrowser({ platform: 'android', apiBase: api.base, now: () => performance.now() });
      const playback = new PlaybackController(browser);
      const room = new RoomSession({
        api, token, pairId, me, partner, deviceId, instanceId: newId(), platform: 'android',
        openSocket: openNativeSocket, media, playback, browser, memory,
        now: () => performance.now(), timers: systemTimers,
      });
      roomViews.set(room, { media, apiBase: api.base });
      return room;
    },
  });
}

export default function App() {
  return (
    <SafeAreaProvider>
      <StatusBar barStyle="light-content" />
      <Root />
    </SafeAreaProvider>
  );
}

function Root() {
  const [store] = useState(createAccountStore);
  useObservable(store);
  const insets = useSafeAreaInsets();

  useEffect(() => { store.restore(); }, [store]);
  // Signed in on this device but the server couldn't be reached at launch:
  // keep trying quietly, so an open app finds its way in once there's a signal.
  const waiting = store.hasSession && store.account === null && !store.restoring;
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setInterval(() => { void store.reconnect(); }, 6_000);
    return () => clearInterval(timer);
  }, [store, waiting]);
  useEffect(() => {
    const lifecycle = new RoomLifecycle(() => store.room, systemPrompts, systemTimers, AppState.currentState ?? 'active');
    const subscription = AppState.addEventListener('change', (state) => lifecycle.change(state));
    return () => {
      subscription.remove();
      lifecycle.dispose();
    };
  }, [store]);

  const room = store.room;
  const views = room ? roomViews.get(room) : undefined;
  let screen: React.ReactNode;
  if (room && views) {
    screen = <RoomScreen room={room} media={views.media} apiBase={views.apiBase} store={store} account={store.account} />;
  } else if (store.account || store.restoring || store.hasSession) {
    // Signed in: the room opens by itself. If it couldn't, say so here.
    const stuck = !store.restoring && !store.busy && store.error !== null;
    screen = (
      <View style={styles.loading}>
        <Rings size={30} />
        <Text style={text(16, colors.mauve)}>
          {store.restoring ? 'Opening Couple Room' : waiting ? 'Waiting for a connection' : 'Opening your room'}
        </Text>
        {stuck ? (
          <View style={styles.stuck}>
            {waiting ? <Text style={text(15, colors.mauve)}>You’re still signed in. Couple Room opens as soon as it can connect.</Text> : null}
            <Notice message={store.error!} />
            <Button title="Try again" primary onPress={() => (waiting ? store.reconnect() : store.enterRoom())} />
            {waiting
              ? <LinkButton title="Use a different account" onPress={() => store.forgetSession()} />
              : <LinkButton title="Sign out" onPress={() => store.signOut()} />}
          </View>
        ) : (
          <ActivityIndicator color={colors.blush} />
        )}
      </View>
    );
  } else {
    screen = <SignInScreen store={store} />;
  }

  return (
    <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
      {/* KeyboardAvoidingView owns its paddingBottom (the keyboard height), so the navigation bar inset sits on the parent. */}
      <KeyboardAvoidingView behavior="padding" style={styles.fill}>
        {screen}
      </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.velvet, backgroundImage: backdrop },
  fill: { flex: 1 },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, paddingHorizontal: 28 },
  stuck: { width: '100%', maxWidth: 420, gap: 14, alignItems: 'center' },
});
