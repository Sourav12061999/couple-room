import React, { useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View, type ScrollViewInstance } from 'react-native';
import { displayName } from '../core/protocol.ts';
import type { RoomSession } from '../core/room-session.ts';
import { Button, Field, Panel } from './components.tsx';
import { colors, text, title } from './theme.ts';

const messageLimit = 500;

// Copies RoomChat in apple/Sources/WatchRoomView.swift.
export function ChatPanel({ room }: { room: RoomSession }) {
  const [draft, setDraft] = useState('');
  const scroll = useRef<ScrollViewInstance>(null);
  const messages = room.snapshot?.messages ?? [];
  const canSend = room.connected && draft.length <= messageLimit && draft.trim().length > 0;

  const send = () => {
    if (!canSend) return;
    room.sendMessage(draft);
    setDraft('');
  };

  return (
    <Panel style={styles.panel}>
      <Text style={title(24)} accessibilityRole="header">Chat</Text>
      <ScrollView
        ref={scroll}
        style={styles.list}
        contentContainerStyle={styles.messages}
        nestedScrollEnabled
        onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: false })}
      >
        {messages.length === 0 ? (
          <Text style={text(14, colors.lavender)}>Messages you send here are visible to both of you.</Text>
        ) : null}
        {messages.map((message) => (
          <View key={message.id} style={styles.message} accessible>
            <Text style={[text(13, colors.lilac), styles.author]}>{message.userId === room.me.id ? 'You' : displayName(room.partner)}</Text>
            <Text style={text(15)} selectable>{message.text}</Text>
          </View>
        ))}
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
        <Button title="Send" label="Send message" primary onPress={send} disabled={!canSend} />
      </View>
    </Panel>
  );
}

const styles = StyleSheet.create({
  panel: { padding: 15, gap: 12 },
  list: { minHeight: 150, maxHeight: 290 },
  messages: { gap: 8 },
  message: { padding: 8, borderRadius: 8, backgroundColor: colors.bubble, gap: 3 },
  author: { fontWeight: '600' },
  compose: { flexDirection: 'row', gap: 7, alignItems: 'center' },
  input: { flex: 1 },
});
