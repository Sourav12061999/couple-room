import React, { useEffect } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { RTCView } from 'react-native-webrtc';
import { displayName, firstName } from '../core/protocol.ts';
import { providerById } from '../core/providers.ts';
import type { RoomSession } from '../core/room-session.ts';
import type { WebRtcMedia } from '../native/webrtc-media.ts';
import { Button, LinkButton, Rings, RoundButton, Tap } from './components.tsx';
import { RoomTools, Seats } from './RoomParts.tsx';
import { alpha, colors, display, text } from './theme.ts';
import { useObservable } from './useObservable.ts';

// Choosing on a service. The chooser browses it full-bleed between a slim
// bar and a one-line hint (the browser itself sits in RoomScreen's stage, so
// the page carries on into the film). Their partner watches over their
// shoulder through the screen share. Mirrors apple/Sources/ServiceStage.swift.

export function ServiceBar({ room, chatOpen, onChat, onLeave }: {
  room: RoomSession;
  chatOpen: boolean;
  onChat: () => void;
  onLeave: (how: 'return' | 'pass') => void;
}) {
  const browser = room.browser;
  const provider = providerById(room.snapshot?.provider);
  const accent = provider?.accent ?? colors.blush;
  const partnerName = room.partner ? firstName(room.partner) : null;
  return (
    <View style={styles.bar}>
      <View style={styles.row}>
        <Button
          title="‹ Services"
          label="Back to services"
          kind="quiet"
          compact
          style={styles.services}
          onPress={() => { onLeave('return'); room.backToServices(); }}
        />
        <View style={styles.service}>
          <Text style={display(22)} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} accessibilityRole="header">
            {room.serviceName}
          </Text>
          <View style={[styles.accentLine, { backgroundColor: accent, boxShadow: `0 0 10px ${alpha(accent, 0.8)}` }]} aria-hidden />
        </View>
        <RoomTools room={room} chatOpen={chatOpen} onChat={onChat} tight />
      </View>
      <View style={[styles.row, styles.wrap]}>
        <RoundButton mark="‹" label="Go back a page" onPress={() => browser.goBack()} disabled={!browser.canGoBack} />
        <SharePill room={room} />
        <View style={styles.spacer} />
        {partnerName && room.partnerOnline ? (
          <Button
            title={`Let ${partnerName} choose`}
            compact
            hint={`${partnerName} browses instead, and you see their screen`}
            onPress={() => { onLeave('pass'); room.letPartnerChoose(); }}
          />
        ) : null}
      </View>
    </View>
  );
}

// What your partner can see of your screen right now.
function SharePill({ room }: { room: RoomSession }) {
  const partner = room.partner;
  const share = room.snapshot?.share;
  if (!partner || !share) return null;
  const name = firstName(partner);
  const sharing = share.status === 'live' || share.status === 'starting';
  if (sharing && share.hidden) {
    return <Pill dot={colors.ember} title="Hidden while you sign in" />;
  }
  if (share.status === 'live') {
    return (
      <Tap
        accessibilityRole="button"
        accessibilityLabel={`${name} can see this`}
        accessibilityHint="Stops sharing your screen"
        onPress={() => room.stopSharing()}
        hitSlop={4}
        style={({ pressed }) => [styles.pill, styles.pillLive, pressed && styles.pressed]}
      >
        <View style={[styles.dot, { backgroundColor: colors.marquee }]} aria-hidden />
        <Text style={text(13, colors.marquee, 'medium')} numberOfLines={1}>{name} can see this</Text>
      </Tap>
    );
  }
  if (share.status === 'starting') return <Pill dot={colors.mauve} title={`Showing ${name} your screen`} busy />;
  if (share.status === 'stopping') return <Pill dot={colors.mauve} title="Stopping the share" busy />;
  return (
    <View style={styles.offRow}>
      <Pill dot="transparent" title="Not sharing" />
      <LinkButton
        title="Share again"
        label={`Share your screen with ${name} again`}
        onPress={() => room.startSharing()}
        disabled={!room.partnerOnline}
      />
    </View>
  );
}

function Pill({ dot, title, busy = false }: { dot: string; title: string; busy?: boolean }) {
  return (
    <View style={styles.pill} accessible accessibilityLabel={title} accessibilityLiveRegion="polite">
      {busy ? <ActivityIndicator size="small" color={colors.mauve} /> : <View style={[styles.dot, { backgroundColor: dot }]} aria-hidden />}
      <Text style={text(13, colors.mauve, 'medium')} numberOfLines={1}>{title}</Text>
    </View>
  );
}

export function ServiceHint({ room }: { room: RoomSession }) {
  return (
    <View style={styles.hint}>
      <Text style={[text(14, colors.mauve), styles.center]}>
        {room.partner ? 'Start any film or episode and it opens for you both.' : 'Start any film or episode and it opens here.'}
      </Text>
    </View>
  );
}

// The partner's view while the other one chooses: their shared screen, or a
// calm stand-in while it connects or while they sign in.
export function PartnerChoosing({ room, media }: { room: RoomSession; media: WebRtcMedia }) {
  const snapshot = room.snapshot;
  if (!snapshot) return null;
  const share = snapshot.share;
  const chooser = snapshot.members.find((member) => member.id === snapshot.leaderId) ?? room.partner;
  const name = chooser ? firstName(chooser) : 'Your partner';
  let screen: React.ReactNode;
  if (share.hidden) {
    screen = <Standby line="Their screen stays private until they’re done." />;
  } else if (share.status === 'live') {
    screen = <RemoteShare key={`${snapshot.mediaGeneration}:${share.id}`} media={media} label={`${chooser ? displayName(chooser) : name}’s screen`} />;
  } else if (share.status === 'starting') {
    screen = <Standby line={`Connecting to ${name}’s screen`} busy />;
  } else {
    screen = <Standby line="It opens for you both as soon as they start something." />;
  }
  return (
    <View style={styles.partner}>
      <Text style={[display(30), styles.center]} accessibilityRole="header" accessibilityLiveRegion="polite" numberOfLines={2}>
        {room.status}
      </Text>
      <View style={styles.screen}>{screen}</View>
      <Seats room={room} />
      {room.partnerOnline ? null : (
        <Button title="Back to services" compact style={styles.centered} onPress={() => room.backToServices()} />
      )}
    </View>
  );
}

// The resting screen: dark, with the projector's glow falling on it.
function Standby({ line, busy = false }: { line: string; busy?: boolean }) {
  return (
    <View style={styles.standby}>
      {busy ? <ActivityIndicator color={colors.blush} /> : <Rings size={26} />}
      <Text style={[text(15, colors.mauve), styles.center]}>{line}</Text>
    </View>
  );
}

function RemoteShare({ media, label }: { media: WebRtcMedia; label: string }) {
  useObservable(media);
  useEffect(() => {
    media.attachRemoteVideo();
    return () => media.detachRemoteVideo();
  }, [media]);
  return (
    <View style={styles.remote} accessible accessibilityLabel={label}>
      {media.remoteStreamUrl ? (
        <RTCView streamURL={media.remoteStreamUrl} objectFit="contain" style={StyleSheet.absoluteFill} />
      ) : (
        <ActivityIndicator color={colors.blush} style={styles.flex} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
    backgroundColor: 'rgba(18, 11, 22, 0.55)',
  },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  wrap: { flexWrap: 'wrap' },
  services: { paddingHorizontal: 8 },
  service: { flex: 1, minWidth: 0, gap: 4, paddingRight: 4 },
  accentLine: { width: 28, height: 2, borderRadius: 1 },
  spacer: { flexGrow: 1 },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.line,
    flexShrink: 1,
  },
  pillLive: { minHeight: 44, borderColor: 'rgba(233, 201, 143, 0.45)', backgroundColor: 'rgba(233, 201, 143, 0.08)' },
  pressed: { opacity: 0.8 },
  dot: { width: 8, height: 8, borderRadius: 4, borderWidth: 1, borderColor: colors.mauve },
  offRow: { flexDirection: 'row', alignItems: 'center', gap: 10, flexShrink: 1 },
  hint: {
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.line,
    backgroundColor: 'rgba(18, 11, 22, 0.55)',
  },
  center: { textAlign: 'center' },
  centered: { alignSelf: 'center' },
  partner: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, padding: 16, gap: 16 },
  screen: { flex: 1, minHeight: 160 },
  standby: {
    flex: 1,
    padding: 28,
    gap: 14,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.night,
    backgroundImage: 'radial-gradient(ellipse at 50% 0%, rgba(244, 166, 160, 0.16) 0%, rgba(18, 11, 22, 0) 70%)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  remote: {
    flex: 1,
    borderRadius: 20,
    overflow: 'hidden',
    backgroundColor: '#000',
    boxShadow: '0 18px 60px rgba(244, 166, 160, 0.10)',
  },
  flex: { flex: 1 },
});
