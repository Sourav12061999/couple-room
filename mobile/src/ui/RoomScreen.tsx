import React, { useEffect, useState } from 'react';
import { ActivityIndicator, BackHandler, StatusBar, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import type { AccountStore } from '../core/account-store.ts';
import { firstName, type Account } from '../core/protocol.ts';
import { providerById, type ProviderConfig } from '../core/providers.ts';
import type { RoomSession } from '../core/room-session.ts';
import { CoupleWebView } from '../native/CoupleWebView.tsx';
import type { WebRtcMedia } from '../native/webrtc-media.ts';
import { AfterScreen } from './AfterScreen.tsx';
import { ChatPanel } from './ChatPanel.tsx';
import { Rings } from './components.tsx';
import { ConnectScreen } from './ConnectScreen.tsx';
import { LobbyScreen } from './LobbyScreen.tsx';
import { PlaybackControls } from './PlaybackControls.tsx';
import { RoomAlerts } from './RoomAlerts.tsx';
import { RoomBar, RoomNotices } from './RoomParts.tsx';
import { PartnerChoosing, ServiceBar, ServiceHint } from './ServiceStage.tsx';
import { SignInSheet } from './SignInSheet.tsx';
import { TitlesScreen } from './TitlesScreen.tsx';
import { colors, text } from './theme.ts';
import { useObservable } from './useObservable.ts';
import { FilmVeil, OpeningMoment, WatchBanner } from './WatchStage.tsx';

const checkEveryMs = 8_000;
const sideChatWidth = 980;

// The room, routed by phase: the lobby, choosing on a service, the moment
// the share closes, and the film. Mirrors WatchRoomView in
// apple/Sources/WatchRoomView.swift.
//
// The person's in-app browser has one fixed place in the tree (the stage),
// whatever the phase, so the chooser's page carries on from browsing into
// the film without reloading. It is keyed on the browser's session, which
// changes with the service.
export function RoomScreen({ room, media, apiBase, store, account }: {
  room: RoomSession;
  media: WebRtcMedia;
  apiBase: string;
  store?: AccountStore;
  account?: Account | null;
}) {
  useObservable(room);
  useObservable(room.browser);
  const browser = room.browser;
  const [chatOpen, setChatOpen] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  // The cards, opened from the lobby.
  const [picking, setPicking] = useState(false);
  // Your streaming services, opened from the lobby or the cards.
  const [connecting, setConnecting] = useState(false);
  // The service just signed in to, for the confirmation on that screen.
  const [justConnected, setJustConnected] = useState<string | null>(null);
  // What the chooser just asked for, while their share closes.
  const [leaving, setLeaving] = useState<'return' | 'pass' | null>(null);
  // The private sign-in browser outlives the lobby, so it stays open if the
  // room moves on while you sign in.
  const [signingIn, setSigningIn] = useState<ProviderConfig | null>(null);
  const { width } = useWindowDimensions();
  const snapshot = room.snapshot;
  const phase = snapshot?.phase ?? null;
  const lead = room.isLead;
  const partner = room.partner;
  const chatting = chatOpen && partner !== null;
  const sideChat = chatting && width >= sideChatWidth;
  const toggleChat = () => setChatOpen((open) => !open);

  // In a room of your own, keep an eye out for invitations and acceptance.
  useEffect(() => {
    if (!store || !room.solo) return;
    const timer = setInterval(() => { void store.refreshQuietly(); }, checkEveryMs);
    return () => clearInterval(timer);
  }, [store, room]);

  useEffect(() => { if (phase !== 'playback') setFullScreen(false); }, [phase]);
  useEffect(() => { if (phase !== 'lobby') { setPicking(false); setConnecting(false); } }, [phase]);
  // Opening the chat reads what's new; the pop-up for a message stops once it's open.
  useEffect(() => { room.setChatVisible(chatting); }, [room, chatting]);
  // The private sign-in sheet is never part of a share.
  useEffect(() => { room.setPrivateBrowsing(signingIn !== null); }, [room, signingIn]);
  useEffect(() => { if (phase !== 'closingShare') setLeaving(null); }, [phase, lead]);

  // Android's back button: the page's history first, then out of full
  // screen or chat.
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (phase === 'browsing' && lead && browser.canGoBack) {
        browser.goBack();
        return true;
      }
      if (fullScreen) {
        setFullScreen(false);
        return true;
      }
      if (connecting) {
        setConnecting(false);
        return true;
      }
      if (picking) {
        setPicking(false);
        return true;
      }
      if (chatting && !sideChat) {
        setChatOpen(false);
        return true;
      }
      return false;
    });
    return () => subscription.remove();
  }, [phase, lead, browser, fullScreen, picking, connecting, chatting, sideChat]);

  const names = partner ? `${firstName(room.me)} & ${firstName(partner)}` : 'Your room';
  const bar = (title: string, subtitle: string | null) => (
    <RoomBar room={room} title={title} subtitle={subtitle} chatOpen={chatting} onChat={toggleChat} />
  );

  let top: React.ReactNode = null;
  let banner: React.ReactNode = null;
  let overlay: React.ReactNode = null;
  let bottom: React.ReactNode = null;
  let notices = true;
  switch (phase) {
    case null:
      top = bar(names, room.status);
      if (!browser.provider) {
        overlay = (
          <View style={styles.curtain}>
            <Rings size={30} />
            <Text style={text(16, colors.mauve)} accessibilityLiveRegion="polite">{room.status}</Text>
            <ActivityIndicator color={colors.blush} />
          </View>
        );
      }
      break;
    case 'lobby':
      notices = false;
      overlay = (
        <View style={StyleSheet.absoluteFill}>
          {connecting ? (
            <ConnectScreen room={room} onBack={() => setConnecting(false)} onSignIn={setSigningIn} justConnected={justConnected} />
          ) : picking ? (
            <TitlesScreen room={room} onBack={() => setPicking(false)} onConnect={() => setConnecting(true)} />
          ) : (
            <LobbyScreen
              room={room}
              store={store}
              account={account}
              chatOpen={chatting}
              onChat={toggleChat}
              onSignIn={setSigningIn}
              onPick={() => setPicking(true)}
              onServices={() => setConnecting(true)}
            />
          )}
        </View>
      );
      break;
    case 'browsing':
      if (lead) {
        top = <ServiceBar room={room} chatOpen={chatting} onChat={toggleChat} onLeave={setLeaving} />;
        bottom = <ServiceHint room={room} />;
      } else {
        top = bar(names, null);
        overlay = <PartnerChoosing room={room} media={media} />;
      }
      break;
    case 'closingShare':
      top = bar(names, null);
      overlay = <OpeningMoment room={room} leaving={leaving} />;
      break;
    case 'playback': {
      const item = snapshot?.item;
      const service = providerById(item?.provider)?.name ?? room.serviceName;
      top = fullScreen ? null : bar(item?.title || service, `On ${service}`);
      banner = <WatchBanner room={room} />;
      // The film is over: rate it, and choose what's next.
      overlay = room.finished ? <AfterScreen room={room} onNext={() => { room.backToServices(); setPicking(true); }} /> : <FilmVeil room={room} />;
      if (snapshot && item && !room.finished) {
        bottom = (
          <PlaybackControls
            room={room}
            snapshot={snapshot}
            item={item}
            fullScreen={fullScreen}
            onFullScreen={() => setFullScreen((full) => !full)}
          />
        );
      }
      break;
    }
  }

  return (
    <View style={styles.room}>
      <StatusBar hidden={fullScreen} />
      <View style={styles.body}>
        <View style={styles.main}>
          {top}
          {notices ? <RoomNotices room={room} /> : null}
          {banner}
          <View style={styles.stage}>
            {browser.provider ? <CoupleWebView key={`web-${browser.session}`} browser={browser} /> : null}
            {overlay}
            {chatting && !sideChat ? (
              <View style={styles.dock}>
                <ChatPanel room={room} onClose={() => setChatOpen(false)} style={styles.docked} />
              </View>
            ) : null}
          </View>
          {bottom}
        </View>
        {sideChat ? (
          <View style={styles.side}>
            <ChatPanel room={room} onClose={() => setChatOpen(false)} />
          </View>
        ) : null}
      </View>
      <RoomAlerts room={room} onReply={() => setChatOpen(true)} />
      {signingIn ? (
        <SignInSheet
          provider={signingIn}
          apiBase={apiBase}
          onDone={(finished) => {
            // Finishing the service's own sign-in page is how you say you have it.
            if (finished) {
              room.setServiceConnected(signingIn.id, true);
              setJustConnected(signingIn.id);
            }
            setSigningIn(null);
          }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  room: { flex: 1 },
  body: { flex: 1, flexDirection: 'row' },
  main: { flex: 1, minWidth: 0 },
  stage: { flex: 1, overflow: 'hidden' },
  curtain: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center', gap: 16 },
  dock: { position: 'absolute', left: 0, right: 0, bottom: 0, maxHeight: '62%', padding: 10 },
  docked: { flexShrink: 1, backgroundColor: 'rgba(29, 19, 34, 0.97)', boxShadow: '0 -10px 40px rgba(18, 11, 22, 0.6)' },
  side: { width: 340, padding: 12, borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: colors.line },
});
