export interface CatalogItem {
  id: string;
  provider: string;
  title: string;
  durationMs: number;
  mediaPath: string;
}

export const testItem: CatalogItem = {
  id: 'sync-test',
  provider: 'test',
  title: 'Sync test',
  durationMs: 90_000,
  mediaPath: '/media/sync-test.mp4',
};

export const subscriptions = [
  { id: 'netflix', name: 'Netflix' },
  { id: 'disney', name: 'Disney+' },
  { id: 'prime', name: 'Prime Video' },
  { id: 'crunchyroll', name: 'Crunchyroll' },
].map((provider) => ({ ...provider, status: 'approval-required' }));

export function catalog(env: { APP_ENV?: string; TEST_MEDIA_ENABLED?: string }): CatalogItem[] {
  return env.APP_ENV === 'local' || env.TEST_MEDIA_ENABLED === 'true' ? [testItem] : [];
}
