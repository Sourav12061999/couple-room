import React, { useEffect, useState } from 'react';
import {
  AccessibilityInfo, Pressable, StyleSheet, Text, TextInput, View,
  type PressableProps, type StyleProp, type TextInputProps, type ViewStyle,
} from 'react-native';
import { colors, display, fonts, initial, text } from './theme.ts';

// The shared pieces of RoomTheme.swift: buttons, surfaces, fields, notices,
// the two-rings mark and the seats.

type ButtonKind = 'primary' | 'secondary' | 'quiet' | 'danger';
type TapStyle = StyleProp<ViewStyle> | ((state: { pressed: boolean; focused: boolean }) => StyleProp<ViewStyle>);

// A Pressable with a visible focus ring for keyboards, remotes and switch
// access. Every tappable thing in the app goes through it.
export function Tap({ style, onFocus, onBlur, ring = colors.blush, ringOffset = 3, ...props }: Omit<PressableProps, 'style'> & {
  style?: TapStyle;
  ring?: string;
  // Negative draws the ring inside, for things that clip their edges.
  ringOffset?: number;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <Pressable
      {...props}
      onFocus={(event) => { setFocused(true); onFocus?.(event); }}
      onBlur={(event) => { setFocused(false); onBlur?.(event); }}
      style={({ pressed }) => [
        typeof style === 'function' ? style({ pressed, focused }) : style,
        focused && [styles.focusRing, { outlineColor: ring, outlineOffset: ringOffset }],
      ]}
    />
  );
}

export function Button({ title, onPress, kind, primary = false, disabled = false, label, hint, style, compact = false }: {
  title: string;
  onPress: () => unknown;
  kind?: ButtonKind;
  primary?: boolean;
  disabled?: boolean;
  label?: string;
  hint?: string;
  style?: StyleProp<ViewStyle>;
  compact?: boolean;
}) {
  const variant: ButtonKind = kind ?? (primary ? 'primary' : 'secondary');
  return (
    <Tap
      accessibilityRole="button"
      accessibilityLabel={label ?? title}
      accessibilityHint={hint}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={compact ? 4 : 0}
      style={({ pressed }) => [
        styles.button,
        compact && styles.compact,
        styles[variant],
        pressed && !disabled && styles.pressed,
        disabled && styles.disabled,
        style,
      ]}
    >
      <Text style={[text(compact ? 14 : 16, buttonInk[variant], 'semibold'), styles.buttonText]}>{title}</Text>
    </Tap>
  );
}

const buttonInk: Record<ButtonKind, string> = {
  primary: colors.night,
  secondary: colors.moonlight,
  quiet: colors.blush,
  danger: colors.ember,
};

export function LinkButton({ title, onPress, disabled = false, label, color = colors.blush }: {
  title: string;
  onPress: () => unknown;
  disabled?: boolean;
  label?: string;
  color?: string;
}) {
  return (
    <Tap
      accessibilityRole="button"
      accessibilityLabel={label ?? title}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={10}
      style={({ pressed }) => [styles.linkBox, { opacity: disabled ? 0.45 : pressed ? 0.7 : 1 }]}
    >
      <Text style={[text(15, color, 'medium'), styles.link]}>{title}</Text>
    </Tap>
  );
}

// A round button for a single mark, like ‹ or −10.
export function RoundButton({ mark, label, onPress, disabled = false, size = 44 }: {
  mark: string;
  label: string;
  onPress: () => unknown;
  disabled?: boolean;
  size?: number;
}) {
  return (
    <Tap
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => [
        styles.round,
        { width: size, height: size, borderRadius: size / 2 },
        pressed && !disabled && styles.pressed,
        disabled && styles.disabled,
      ]}
    >
      <Text style={[text(mark.length > 1 ? 14 : 22, colors.moonlight, 'medium'), styles.roundMark]} aria-hidden>{mark}</Text>
    </Tap>
  );
}

// Two rings, one for each of you. Lit when you're both in the room.
export function Rings({ size = 28, lit = false }: { size?: number; lit?: boolean }) {
  const ring = { width: size, height: size, borderRadius: size / 2, borderWidth: Math.max(1.5, size / 14) };
  return (
    <View style={{ width: size * 1.6, height: size }} aria-hidden>
      <View style={[ring, styles.ring, { left: 0, borderColor: lit ? colors.marquee : colors.blush }, lit && styles.ringLit]} />
      <View style={[ring, styles.ring, { left: size * 0.6, borderColor: lit ? colors.marquee : colors.mauve }, lit && styles.ringLit]} />
    </View>
  );
}

export function Surface({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.surface, style]}>{children}</View>;
}

export function Notice({ message, tone = 'warning' }: { message: string; tone?: 'warning' | 'calm' }) {
  const color = tone === 'warning' ? colors.ember : colors.mauve;
  return (
    <View style={styles.notice} accessible accessibilityRole="alert" accessibilityLabel={message}>
      <View style={[styles.noticeDot, { backgroundColor: color }]} aria-hidden />
      <Text style={[text(15, color), styles.noticeText]}>{message}</Text>
    </View>
  );
}

export function Field({ label, style, onFocus, onBlur, large = false, ...props }: TextInputProps & { label: string; large?: boolean }) {
  const [focused, setFocused] = useState(false);
  return (
    <TextInput
      accessibilityLabel={label}
      placeholder={label}
      placeholderTextColor="rgba(187, 174, 184, 0.62)"
      selectionColor={colors.blush}
      cursorColor={colors.blush}
      onFocus={(event) => { setFocused(true); onFocus?.(event); }}
      onBlur={(event) => { setFocused(false); onBlur?.(event); }}
      style={[styles.field, large && styles.fieldLarge, focused && styles.fieldFocused, style]}
      {...props}
    />
  );
}

// A cinema seat: a backrest with the person's initial over its cushion.
// Empty until they arrive; both seats glow gold when you're together.
export function Seat({ name, present, together, label }: { name: string | null; present: boolean; together: boolean; label: string }) {
  const edge = together ? colors.marquee : present ? colors.blush : 'rgba(187, 174, 184, 0.35)';
  return (
    <View style={styles.seat} accessible accessibilityLabel={label}>
      <View style={[styles.backrest, { borderColor: edge }, present ? styles.backrestFilled : null, together && styles.seatGlow]}>
        {present && name ? <Text style={[display(26, together ? colors.marquee : colors.moonlight), styles.seatInitial]}>{initial(name)}</Text> : null}
      </View>
      <View style={[styles.cushion, { backgroundColor: present ? edge : 'rgba(187, 174, 184, 0.18)' }]} />
    </View>
  );
}

// Whether the person asked the system for less motion.
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    let live = true;
    AccessibilityInfo.isReduceMotionEnabled().then((value) => { if (live) setReduced(value); }, () => undefined);
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => {
      live = false;
      subscription.remove();
    };
  }, []);
  return reduced;
}

const styles = StyleSheet.create({
  focusRing: { outlineWidth: 2, outlineStyle: 'solid' },
  button: {
    minHeight: 50,
    paddingHorizontal: 22,
    paddingVertical: 12,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  compact: { minHeight: 44, paddingHorizontal: 16, paddingVertical: 8 },
  primary: { backgroundColor: colors.blush, boxShadow: '0 6px 22px rgba(244, 166, 160, 0.22)' },
  secondary: { borderColor: 'rgba(244, 166, 160, 0.42)', backgroundColor: 'rgba(29, 19, 34, 0.35)' },
  quiet: { paddingHorizontal: 10 },
  danger: { borderColor: 'rgba(255, 156, 147, 0.45)' },
  pressed: { opacity: 0.8, transform: [{ scale: 0.98 }] },
  disabled: { opacity: 0.42 },
  buttonText: { textAlign: 'center' },
  linkBox: { minHeight: 44, justifyContent: 'center', borderRadius: 8 },
  link: { paddingVertical: 6 },
  round: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(244, 166, 160, 0.32)',
    backgroundColor: 'rgba(18, 11, 22, 0.5)',
  },
  roundMark: { textAlign: 'center', includeFontPadding: false },
  ring: { position: 'absolute', top: 0 },
  ringLit: { backgroundColor: 'rgba(233, 201, 143, 0.14)', boxShadow: '0 0 14px rgba(233, 201, 143, 0.55)' },
  surface: {
    backgroundColor: colors.surface,
    borderRadius: 24,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
  },
  notice: { flexDirection: 'row', gap: 10, alignItems: 'flex-start' },
  noticeDot: { width: 7, height: 7, borderRadius: 4, marginTop: 8 },
  noticeText: { flex: 1 },
  field: {
    fontFamily: fonts.text,
    fontSize: 17,
    color: colors.moonlight,
    paddingHorizontal: 18,
    paddingVertical: 14,
    backgroundColor: colors.field,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.line,
  },
  fieldLarge: { fontFamily: fonts.medium, fontSize: 28, letterSpacing: 10, textAlign: 'center', paddingVertical: 16 },
  fieldFocused: { borderColor: colors.blush },
  seat: { alignItems: 'center', width: 84 },
  backrest: {
    width: 66,
    height: 54,
    borderWidth: 1.5,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderBottomLeftRadius: 10,
    borderBottomRightRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backrestFilled: { backgroundColor: colors.plush },
  seatGlow: { boxShadow: '0 0 22px rgba(233, 201, 143, 0.35)' },
  seatInitial: { marginTop: 2 },
  cushion: { width: 80, height: 10, borderRadius: 5, marginTop: 4 },
});
