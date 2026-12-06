import React, { useEffect, useState } from 'react';
import { ActivityIndicator, AppState, KeyboardAvoidingView, StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { API_URL } from './src/config.ts';
import { AccountStore } from './src/core/account-store.ts';
import { WatchApi } from './src/core/api.ts';
import { PlaybackController, systemTimers } from './src/core/playback.ts';
import { RoomSession } from './src/core/room-session.ts';
import { keychainStore } from './src/native/secure-store.ts';
import { openNativeSocket } from './src/native/socket.ts';
import { systemPrompts } from './src/native/system-prompts.ts';
import { NativeVideoAdapter } from './src/native/video.tsx';
import { WebRtcMedia } from './src/native/webrtc-media.ts';
import { RoomLifecycle } from './src/ui/lifecycle.ts';
import { PartnerScreen } from './src/ui/PartnerScreen.tsx';
import { RoomScreen } from './src/ui/RoomScreen.tsx';
import { SignInScreen } from './src/ui/SignInScreen.tsx';
import { backdrop, colors, text } from './src/ui/theme.ts';
import { useObservable } from './src/ui/useObservable.ts';

// Mirrors CoupleRoomApp.swift: one account store, and the room screen while a
// room is open.

interface RoomViews { video: NativeVideoAdapter; media: WebRtcMedia }
const roomViews = new WeakMap<RoomSession, RoomViews>();

function newId(): string {
  const part = () => Math.floor(Math.random() * 0x10000).toString(16).padStart(4, '0');
  return `${part()}${part()}-${part()}-${part()}-${part()}-${part()}${part()}${part()}`;
}

function createAccountStore(): AccountStore {
  const api = new WatchApi(API_URL);
  return new AccountStore({
    api,
    store: keychainStore,
    showDebugCode: __DEV__,
    newId,
    createRoom: ({ token, pairId, me, partner, deviceId }) => {
      const media = new WebRtcMedia();
      const video = new NativeVideoAdapter();
      const playback = new PlaybackController(video, (path) => api.url(path));
      const room = new RoomSession({
        api, token, pairId, me, partner, deviceId, instanceId: newId(),
        openSocket: openNativeSocket, media, playback,
        now: () => performance.now(), timers: systemTimers,
      });
      roomViews.set(room, { video, media });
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
    screen = <RoomScreen room={room} video={views.video} media={views.media} onLeave={() => store.leaveRoom()} />;
  } else if (store.restoring) {
    screen = (
      <View style={styles.loading}>
        <ActivityIndicator color={colors.lilac} />
        <Text style={text(16, colors.lavender)}>Loading your account</Text>
      </View>
    );
  } else if (store.account) {
    screen = <PartnerScreen store={store} account={store.account} />;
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
  root: { flex: 1, backgroundColor: colors.ink, backgroundImage: backdrop },
  fill: { flex: 1 },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 },
});
