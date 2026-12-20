import { lengthLabel, placeIn, timeIn } from '../../src/core/time.ts';

describe('your partner’s time', () => {
  it('formats the time in their zone', () => {
    const noonUtc = new Date('2026-12-08T12:00:00Z');
    expect(timeIn('Asia/Dubai', noonUtc)).toBe('4:00 PM');
    expect(timeIn('Asia/Kolkata', noonUtc)).toBe('5:30 PM');
  });

  it('says nothing for a missing or unknown zone', () => {
    expect(timeIn(undefined)).toBeNull();
    expect(timeIn('Nowhere/Land')).toBeNull();
  });

  it('names the place from the zone', () => {
    expect(placeIn('Asia/Dubai')).toBe('Dubai');
    expect(placeIn('America/Argentina/Buenos_Aires')).toBe('Buenos Aires');
    expect(placeIn('UTC')).toBeNull();
    expect(placeIn(undefined)).toBeNull();
  });

  it('says how long a film was', () => {
    expect(lengthLabel(131 * 60_000)).toBe('2 h 11 min');
    expect(lengthLabel(120 * 60_000)).toBe('2 h');
    expect(lengthLabel(42 * 60_000)).toBe('42 min');
    expect(lengthLabel(0)).toBe('1 min');
  });
});
