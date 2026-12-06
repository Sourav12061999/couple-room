import { StyleSheet } from 'react-native';

// Mirrors apple/Sources/RoomTheme.swift. Fonts load from android/app/src/main/assets/fonts.
export const colors = {
  ink: '#171827',
  slate: '#252741',
  cream: '#F8F0E8',
  lavender: '#BDB9D4',
  lilac: '#DCC6FF',
  amber: '#F5BE78',
  line: 'rgba(255, 255, 255, 0.12)',
  panel: 'rgba(37, 39, 65, 0.56)',
  field: 'rgba(23, 24, 39, 0.9)',
  bubble: 'rgba(23, 24, 39, 0.62)',
};

export const fonts = {
  title: 'BricolageGrotesque',
  text: 'AtkinsonHyperlegibleNext',
};

export const backdrop = `radial-gradient(circle at 0% 0%, ${colors.slate} 0%, rgba(23, 24, 39, 0) 70%)`;

export const type = StyleSheet.create({
  text: { fontFamily: fonts.text, fontSize: 16, color: colors.cream },
  muted: { fontFamily: fonts.text, fontSize: 16, color: colors.lavender },
});

export function title(size: number) {
  return { fontFamily: fonts.title, fontSize: size, lineHeight: Math.round(size * 1.12), color: colors.cream } as const;
}

export function text(size = 16, color: string = colors.cream) {
  return { fontFamily: fonts.text, fontSize: size, color } as const;
}

export function readableTime(ms: number): string {
  const count = Math.floor(Math.max(0, ms) / 1_000);
  return `${Math.floor(count / 60)}:${String(count % 60).padStart(2, '0')}`;
}
