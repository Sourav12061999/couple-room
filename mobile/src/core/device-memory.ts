import type { SecureStore } from './account-store.ts';
import { Observable } from './observable.ts';

const storeKey = 'deviceMemory';

interface Saved { connected: string[]; read: Record<string, string> }

// What this device remembers between launches, apart from your sign-in: the
// services you've signed in to (so your partner can see which of you has
// what), and the last message you read in each room (so notes left while you
// were away show up as new). Nothing here is secret, and losing it costs
// only a tap, so a store that fails is quietly skipped.
export class DeviceMemory extends Observable {
  loaded = false;
  private connected = new Set<string>();
  private read: Record<string, string> = {};
  private readonly store: SecureStore;

  constructor(store: SecureStore) {
    super();
    this.store = store;
  }

  async load(): Promise<void> {
    try {
      const raw = await this.store.read(storeKey);
      const saved = raw ? (JSON.parse(raw) as Partial<Saved>) : null;
      if (saved && Array.isArray(saved.connected)) this.connected = new Set(saved.connected.filter((id): id is string => typeof id === 'string'));
      if (saved && saved.read && typeof saved.read === 'object') {
        this.read = Object.fromEntries(Object.entries(saved.read).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
      }
    } catch {
      // Start empty.
    }
    this.loaded = true;
    this.changed();
  }

  get connectedIds(): string[] {
    return [...this.connected];
  }

  isConnected(id: string): boolean {
    return this.connected.has(id);
  }

  setConnected(id: string, on: boolean): boolean {
    if (this.connected.has(id) === on) return false;
    if (on) this.connected.add(id);
    else this.connected.delete(id);
    this.save();
    this.changed();
    return true;
  }

  lastRead(room: string): string | null {
    return this.read[room] ?? null;
  }

  markRead(room: string, messageId: string): void {
    if (this.read[room] === messageId) return;
    this.read[room] = messageId;
    this.save();
  }

  private save(): void {
    const saved: Saved = { connected: [...this.connected], read: this.read };
    try {
      void Promise.resolve(this.store.write(storeKey, JSON.stringify(saved))).catch(() => undefined);
    } catch {
      // Losing this costs only a tap.
    }
  }
}
