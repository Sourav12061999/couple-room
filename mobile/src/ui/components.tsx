import React from 'react';
import { Pressable, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type ViewStyle } from 'react-native';
import { colors, fonts, text } from './theme.ts';

// The shared pieces of RoomTheme.swift: RoomButton, roomPanel, RoomNotice, roomField.

export function Button({ title, onPress, primary = false, disabled = false, label, style }: {
  title: string;
  onPress: () => unknown;
  primary?: boolean;
  disabled?: boolean;
  label?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label ?? title}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        primary ? styles.primary : styles.secondary,
        { opacity: disabled ? 0.54 : pressed ? 0.82 : 1 },
        style,
      ]}
    >
      <Text style={[styles.buttonText, { color: primary ? colors.ink : colors.cream }]}>{title}</Text>
    </Pressable>
  );
}

export function LinkButton({ title, onPress, disabled = false }: { title: string; onPress: () => unknown; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={10}
      style={({ pressed }) => ({ opacity: disabled ? 0.54 : pressed ? 0.7 : 1 })}
    >
      <Text style={[text(14, colors.lilac), styles.link]}>{title}</Text>
    </Pressable>
  );
}

// Two offset screens: the app's mark, drawn instead of an SF Symbol.
export function Mark({ size = 34 }: { size?: number }) {
  const frame = { width: size, height: size * 0.68, borderRadius: size * 0.14, borderWidth: 1.5, borderColor: colors.lilac };
  return (
    <View style={{ width: size * 1.3, height: size }} aria-hidden>
      <View style={[frame, { position: 'absolute', left: 0, top: 0, opacity: 0.55 }]} />
      <View style={[frame, { position: 'absolute', left: size * 0.3, top: size * 0.3, backgroundColor: colors.ink }]} />
    </View>
  );
}

export function Panel({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.panel, style]}>{children}</View>;
}

export function Notice({ message }: { message: string }) {
  return (
    <View style={styles.notice} accessible accessibilityRole="alert" accessibilityLabel={message}>
      <Text style={text(14, colors.amber)} aria-hidden>ⓘ</Text>
      <Text style={[text(14, colors.amber), styles.noticeText]}>{message}</Text>
    </View>
  );
}

export function Field({ label, style, ...props }: TextInputProps & { label: string }) {
  return (
    <TextInput
      accessibilityLabel={label}
      placeholder={label}
      placeholderTextColor="rgba(189, 185, 212, 0.7)"
      selectionColor={colors.lilac}
      cursorColor={colors.lilac}
      style={[styles.field, style]}
      {...props}
    />
  );
}

const styles = StyleSheet.create({
  button: {
    paddingHorizontal: 16,
    paddingVertical: 11,
    minHeight: 44,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primary: { backgroundColor: colors.lilac },
  secondary: { backgroundColor: colors.slate },
  buttonText: { fontFamily: fonts.text, fontSize: 15, fontWeight: '600' },
  link: { paddingVertical: 6 },
  panel: {
    backgroundColor: colors.panel,
    borderRadius: 18,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  notice: { flexDirection: 'row', gap: 8, alignItems: 'flex-start' },
  noticeText: { flex: 1 },
  field: {
    fontFamily: fonts.text,
    fontSize: 16,
    color: colors.cream,
    padding: 12,
    backgroundColor: colors.field,
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
});
