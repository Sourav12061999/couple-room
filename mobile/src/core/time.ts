// The time where your partner is, from the time zone their app reports. Mirrors
// RoomClockFace in apple/Core/Time.swift.

// "9:08 PM" in an IANA time zone, or null when the zone isn't one this
// device knows.
export function timeIn(timeZone: string | undefined, at: Date = new Date()): string | null {
  if (!timeZone) return null;
  try {
    return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone }).format(at);
  } catch {
    return null;
  }
}

// "Asia/Dubai" is "Dubai"; "America/Argentina/Buenos_Aires" is "Buenos Aires".
export function placeIn(timeZone: string | undefined): string | null {
  const place = timeZone?.split('/').at(-1)?.replace(/_/g, ' ');
  return place && place !== 'UTC' && place !== 'GMT' ? place : null;
}

// "2 h 11 min", for how long you watched together.
export function lengthLabel(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours === 0) return `${minutes} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}
