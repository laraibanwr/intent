import Dexie, { type Table } from 'dexie';
import type {
  MutedSignalRecord,
  PlaylistItemRecord,
  PlaylistRecord,
  RecommendationCacheRecord,
  SettingsRecord,
  SubscriptionRecord,
  WatchHistoryRecord,
} from '../types/intent';

export const WATCH_LATER_PLAYLIST_ID = 'watch-later';
export const MAX_WATCH_HISTORY_ITEMS = 100;

export const DEFAULT_SETTINGS: SettingsRecord = {
  id: 'default',
  theme: 'system',
  defaultQuality: 'auto',
  defaultSpeed: 1,
  showQuotes: true,
  showCommentsByDefault: true,
  recommendationsEnabled: false,
  contentCountry: 'US',
  selectedTopics: [],
  selectedLanguages: [],
};

class IntentDatabase extends Dexie {
  playlists!: Table<PlaylistRecord, string>;
  playlistItems!: Table<PlaylistItemRecord, number>;
  subscriptions!: Table<SubscriptionRecord, string>;
  settings!: Table<SettingsRecord, string>;
  watchHistory!: Table<WatchHistoryRecord, string>;
  mutedSignals!: Table<MutedSignalRecord, number>;
  recommendationCache!: Table<RecommendationCacheRecord, string>;

  constructor() {
    super('intent-db');
    this.version(1).stores({
      playlists: 'id, name, createdAt',
      playlistItems:
        '++id, playlistId, videoId, [playlistId+videoId], [playlistId+order], addedAt',
      subscriptions: 'channelId, channelName, subscribedAt',
      settings: 'id',
    });

    this.version(2)
      .stores({
        playlists: 'id, name, createdAt',
        playlistItems:
          '++id, playlistId, videoId, [playlistId+videoId], [playlistId+order], addedAt',
        subscriptions: 'channelId, channelName, subscribedAt',
        settings: 'id',
        watchHistory: 'videoId, channelId, watchedAt, completionRatio',
        mutedSignals: '++id, type, value, [type+value], createdAt',
        recommendationCache: 'id, generatedAt',
      })
      .upgrade(async (tx) => {
        const settingsTable = tx.table<SettingsRecord, string>('settings');
        const current = await settingsTable.get('default');
        if (current) {
          await settingsTable.put({
            ...DEFAULT_SETTINGS,
            ...current,
            id: 'default',
          });
        }
      });
  }
}

export const db = new IntentDatabase();

let initPromise: Promise<void> | null = null;

export async function ensureDatabaseInitialized(): Promise<void> {
  if (!initPromise) {
    initPromise = (async () => {
      await db.transaction(
        'rw',
        db.playlists,
        db.settings,
        async () => {
          const watchLater = await db.playlists.get(WATCH_LATER_PLAYLIST_ID);
          if (!watchLater) {
            const now = Date.now();
            await db.playlists.put({
              id: WATCH_LATER_PLAYLIST_ID,
              name: 'Watch Later',
              isBuiltIn: true,
              createdAt: now,
              updatedAt: now,
            });
          }

          const existingSettings = await db.settings.get('default');
          if (!existingSettings) {
            await db.settings.put({ ...DEFAULT_SETTINGS });
          } else {
            await db.settings.put({
              ...DEFAULT_SETTINGS,
              ...existingSettings,
              id: 'default',
            });
          }
        },
      );
    })().catch((err: unknown) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}
