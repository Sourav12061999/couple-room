import React, { useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View, type ScrollViewInstance, type StyleProp, type ViewStyle } from 'react-native';
import { firstName } from '../core/protocol.ts';
import type { RoomSession } from '../core/room-session.ts';
import { Button, Field, Surface } from './components.tsx';
import { colors, display, text } from './theme.ts';

const messageLimit = 500;

// Mirrors RoomChat in apple/Sources/WatchRoomView.swift: your messages on the
// right in blush, your partner's on the left in gold.
export function ChatPanel({ room, onClose, style }: { room: RoomSession; onClose?: () => void; style?: StyleProp<ViewStyle> }) {
  const [draft, setDraft] = useState('');
  const scroll = useRef<ScrollViewInstance>(null);
  const messages = room.snapshot?.messages ?? [];
  const canSend = room.connected && draft.length <= messageLimit && draft.trim().length > 0;
  const partnerName = room.partner ? firstName(room.partner) : 'Your partner';

  const send = () => {
    if (!canSend) return;
    room.sendMessage(draft);
    setDraft('');
  };

  return (
    <Surface style={[styles.panel, style]}>
      <View style={styles.header}>
        <Text style={display(28)} accessibilityRole="header">Chat</Text>
        {onClose ? <Button title="Close" label="Close chat" kind="quiet" compact onPress={onClose} /> : null}
      </View>
      <ScrollView
        ref={scroll}
        style={styles.list}
        contentContainerStyle={styles.messages}
        nestedScrollEnabled
        onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
      >
        {messages.length === 0 ? (
          <Text style={text(14, colors.mauve)}>Only the two of you can see these messages.</Text>
        ) : null}
        {messages.map((message) => {
          const mine = message.userId === room.me.id;
          return (
            <View key={message.id} style={[styles.message, mine ? styles.mine : styles.theirs]} accessible>
              <Text style={text(12, mine ? colors.blush : colors.marquee, 'medium')}>{mine ? 'You' : partnerName}</Text>
              <Text style={text(15)} selectable>{message.text}</Text>
            </View>
          );
        })}
      </ScrollView>
      <View style={styles.compose}>
        <Field
          label="Message"
          value={draft}
          onChangeText={setDraft}
          maxLength={messageLimit}
          returnKeyType="send"
          submitBehavior="submit"
          onSubmitEditing={send}
          style={styles.input}
        />
        <Button title="Send" label="Send message" primary compact onPress={send} disabled={!canSend} />
      </View>
    </Surface>
  );
}

const styles = StyleSheet.create({
  panel: { padding: 18, gap: 12 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  list: { minHeight: 120, maxHeight: 300, flexShrink: 1 },
  messages: { gap: 8 },
  message: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 18, gap: 2, maxWidth: '86%' },
  mine: { alignSelf: 'flex-end', backgroundColor: colors.bubbleMine, borderBottomRightRadius: 6 },
  theirs: { alignSelf: 'flex-start', backgroundColor: colors.bubbleTheirs, borderBottomLeftRadius: 6 },
  compose: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  input: { flex: 1, paddingVertical: 11 },
});
