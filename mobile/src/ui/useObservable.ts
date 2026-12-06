import { useCallback, useSyncExternalStore } from 'react';
import type { Observable } from '../core/observable.ts';

// Re-render when a store reports a change. Returns the store's version so a
// component can pass it to memoized children.
export function useObservable(store: Observable | null): number {
  const subscribe = useCallback((listener: () => void) => (store ? store.subscribe(listener) : () => undefined), [store]);
  const version = useCallback(() => store?.version ?? 0, [store]);
  return useSyncExternalStore(subscribe, version, version);
}
