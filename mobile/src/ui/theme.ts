// The private-screening look, shared with apple/Sources/RoomTheme.swift and
// the download site: a velvet room, one glowing screen, two seats. Blush
// marks your own actions; marquee gold appears only when you're together.
// Fonts load from android/app/src/main/assets/fonts by file name.
export const colors = {
  night: '#120B16',
  velvet: '#1D1322',
  curtain: '#3B2236',
  plush: '#2A1C31',
  blush: '#F4A6A0',
  marquee: '#E9C98F',
  moonlight: '#F5EDE3',
  mauve: '#BBAEB8',
  ember: '#FF9C93',
  // Your partner's colour: their picks, their marks and their messages' name.
  ice: '#9FCBF6',
  ok: '#9EE6B5',
  line: 'rgba(244, 166, 160, 0.16)',
  surface: 'rgba(42, 28, 49, 0.42)',
  field: 'rgba(18, 11, 22, 0.55)',
  bubbleMine: 'rgba(244, 166, 160, 0.16)',
  bubbleTheirs: 'rgba(233, 201, 143, 0.12)',
};

// Bodoni Moda italic for titles and names; Manrope for everything else. The
// design reads in Manrope Medium, with SemiBold and Bold for labels.
export const fonts = {
  display: 'BodoniModa-MediumItalic',
  text: 'Manrope-Medium',
  medium: 'Manrope-SemiBold',
  semibold: 'Manrope-Bold',
};

// The house lights are down; the screen's glow falls from the top.
export const backdrop = `radial-gradient(ellipse at 50% -10%, ${colors.curtain} 0%, rgba(29, 19, 34, 0) 62%)`;

export function display(size: number, color: string = colors.moonlight) {
  return { fontFamily: fonts.display, fontSize: size, lineHeight: Math.round(size * 1.08), color } as const;
}

export function text(size = 16, color: string = colors.moonlight, weight: 'regular' | 'medium' | 'semibold' = 'regular') {
  const fontFamily = weight === 'semibold' ? fonts.semibold : weight === 'medium' ? fonts.medium : fonts.text;
  return { fontFamily, fontSize: size, lineHeight: Math.round(size * 1.4), color } as const;
}

export function readableTime(ms: number): string {
  const count = Math.floor(Math.max(0, ms) / 1_000);
  const hours = Math.floor(count / 3_600);
  const minutes = Math.floor((count % 3_600) / 60);
  const seconds = String(count % 60).padStart(2, '0');
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}` : `${minutes}:${seconds}`;
}

// A colour from the palette (or a service accent) at the given opacity.
export function alpha(hex: string, opacity: number): string {
  const value = hex.replace('#', '');
  const channel = (index: number) => parseInt(value.slice(index, index + 2), 16);
  return `rgba(${channel(0)}, ${channel(2)}, ${channel(4)}, ${opacity})`;
}

export function initial(name: string): string {
  return (name.trim()[0] ?? '?').toUpperCase();
}
