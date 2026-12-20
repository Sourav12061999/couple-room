import type { SecureStore } from '../../src/core/account-store.ts';
import { DeviceMemory } from '../../src/core/device-memory.ts';

function memoryStore(initial: Record<string, string> = {}) {
  const data = { ...initial };
  const writes: string[] = [];
  const store: SecureStore = {
    read: async (key) => data[key] ?? null,
    write: async (key, value) => { data[key] = value; writes.push(value); },
    remove: async (key) => { delete data[key]; },
  };
  return { store, data, writes };
}

describe('what this device remembers', () => {
  it('starts empty and loads what was saved', async () => {
    const { store } = memoryStore({ deviceMemory: JSON.stringify({ connected: ['prime'], read: { 'pair-1': 'm9' } }) });
    const memory = new DeviceMemory(store);
    expect(memory.isConnected('prime')).toBe(false);
    await memory.load();
    expect(memory.loaded).toBe(true);
    expect(memory.isConnected('prime')).toBe(true);
    expect(memory.connectedIds).toEqual(['prime']);
    expect(memory.lastRead('pair-1')).toBe('m9');
    expect(memory.lastRead('pair-2')).toBeNull();
  });

  it('keeps going when nothing was saved, the saved text is damaged, or the store breaks', async () => {
    const damaged = new DeviceMemory(memoryStore({ deviceMemory: '{nope' }).store);
    await damaged.load();
    expect(damaged.loaded).toBe(true);
    expect(damaged.connectedIds).toEqual([]);

    const odd = new DeviceMemory(memoryStore({ deviceMemory: JSON.stringify({ connected: [3, 'netflix'], read: { a: 4 } }) }).store);
    await odd.load();
    expect(odd.connectedIds).toEqual(['netflix']);
    expect(odd.lastRead('a')).toBeNull();

    const broken = new DeviceMemory({ read: async () => { throw new Error('keystore'); }, write: async () => { throw new Error('keystore'); }, remove: async () => undefined });
    await broken.load();
    expect(broken.loaded).toBe(true);
    expect(() => broken.setConnected('prime', true)).not.toThrow();
    expect(broken.isConnected('prime')).toBe(true);
  });

  it('saves a connection once, and tells listeners only when something changed', async () => {
    const { store, writes } = memoryStore();
    const memory = new DeviceMemory(store);
    await memory.load();
    const seen = jest.fn();
    memory.subscribe(seen);
    expect(memory.setConnected('prime', true)).toBe(true);
    expect(memory.setConnected('prime', true)).toBe(false);
    await Promise.resolve();
    expect(seen).toHaveBeenCalledTimes(1);
    expect(writes).toHaveLength(1);
    expect(JSON.parse(writes[0]).connected).toEqual(['prime']);
    expect(memory.setConnected('prime', false)).toBe(true);
    expect(memory.connectedIds).toEqual([]);
  });

  it('remembers the last message read in each room', async () => {
    const { store, data } = memoryStore();
    const memory = new DeviceMemory(store);
    await memory.load();
    memory.markRead('pair-1', 'm1');
    memory.markRead('pair-1', 'm1');
    memory.markRead('pair-2', 'x1');
    await Promise.resolve();
    expect(JSON.parse(data.deviceMemory).read).toEqual({ 'pair-1': 'm1', 'pair-2': 'x1' });
  });
});
