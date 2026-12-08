import type {
  BackupPayload,
  ChannelSummary,
  DefaultQuality,
  MutedSignalRecord,
  MutedSignalType,
  PlaybackSpeed,
  PlaylistItemRecord,
  PlaylistRecord,
  RecommendationCacheRecord,
  RecommendedVideo,
  SettingsRecord,
  SubscriptionRecord,
  ThemeMode,
  VideoSummary,
  WatchHistoryRecord,
} from '../types/intent';
import {
  DEFAULT_SETTINGS,
  MAX_WATCH_HISTORY_ITEMS,
  WATCH_LATER_PLAYLIST_ID,
  db,
  ensureDatabaseInitialized,
} from './database';

export async function getSettings(): Promise<SettingsRecord> {
  await ensureDatabaseInitialized();
  const record = await db.settings.get('default');
  return record
    ? {
        ...DEFAULT_SETTINGS,
        ...record,
        selectedTopics: Array.isArray(record.selectedTopics)
          ? record.selectedTopics
          : [],
      }
    : { ...DEFAULT_SETTINGS };
}

export async function updateSettings(
  patch: Partial<Omit<SettingsRecord, 'id'>>,
): Promise<SettingsRecord> {
  await ensureDatabaseInitialized();
  const current = await getSettings();
  const next: SettingsRecord = {
    ...current,
    ...patch,
    id: 'default',
  };
  await db.settings.put(next);
  return next;
}

export async function getPlaylists(): Promise<PlaylistRecord[]> {
  await ensureDatabaseInitialized();
  const all = await db.playlists.toArray();
  return all.sort((a, b) => {
    if (a.isBuiltIn !== b.isBuiltIn) {
      return a.isBuiltIn ? -1 : 1;
    }
    return a.createdAt - b.createdAt;
  });
}

export async function createPlaylist(name: string): Promise<PlaylistRecord> {
  await ensureDatabaseInitialized();
  const trimmed = name.trim();
  if (!trimmed) {
    throw new Error('Playlist name cannot be empty.');
  }
  const now = Date.now();
  const id =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `pl-${now}-${Math.random().toString(36).slice(2, 8)}`;

  const record: PlaylistRecord = {
    id,
    name: trimmed,
    isBuiltIn: false,
    createdAt: now,
    updatedAt: now,
  };
  await db.playlists.add(record);
  return record;
}

export async function deletePlaylist(playlistId: string): Promise<void> {
  await ensureDatabaseInitialized();
  if (playlistId === WATCH_LATER_PLAYLIST_ID) {
    throw new Error('Built-in Watch Later playlist cannot be deleted.');
  }
  await db.transaction('rw', db.playlists, db.playlistItems, async () => {
    await db.playlistItems.where('playlistId').equals(playlistId).delete();
    await db.playlists.delete(playlistId);
  });
}

export async function getPlaylistItems(
  playlistId: string,
): Promise<PlaylistItemRecord[]> {
  await ensureDatabaseInitialized();
  const items = await db.playlistItems
    .where('playlistId')
    .equals(playlistId)
    .toArray();
  return items.sort((a, b) => a.order - b.order);
}

export async function getPlaylistItemCounts(): Promise<Record<string, number>> {
  await ensureDatabaseInitialized();
  const items = await db.playlistItems.toArray();
  const counts: Record<string, number> = {};
  for (const item of items) {
    counts[item.playlistId] = (counts[item.playlistId] ?? 0) + 1;
  }
  return counts;
}

export async function getPlaylistsContainingVideo(
  videoId: string,
): Promise<string[]> {
  await ensureDatabaseInitialized();
  const matches = await db.playlistItems
    .where('videoId')
    .equals(videoId)
    .toArray();
  return matches.map((m) => m.playlistId);
}

export async function addVideoToPlaylist(
  playlistId: string,
  video: VideoSummary,
): Promise<void> {
  await ensureDatabaseInitialized();
  await db.transaction('rw', db.playlists, db.playlistItems, async () => {
    const existing = await db.playlistItems
      .where('[playlistId+videoId]')
      .equals([playlistId, video.id])
      .first();
    if (existing) {
      return;
    }
    const currentItems = await db.playlistItems
      .where('playlistId')
      .equals(playlistId)
      .toArray();
    const maxOrder = currentItems.reduce(
      (max, item) => (item.order > max ? item.order : max),
      -1,
    );
    const now = Date.now();
    await db.playlistItems.add({
      playlistId,
      videoId: video.id,
      title: video.title,
      thumbnailUrl: video.thumbnailUrl,
      channelId: video.channelId,
      channelName: video.channelName,
      durationSeconds: video.durationSeconds,
      uploadedDate: video.uploadedDate,
      views: video.views,
      order: maxOrder + 1,
      addedAt: now,
    });
    await db.playlists.update(playlistId, { updatedAt: now });
  });
}

export async function removeVideoFromPlaylist(
  playlistId: string,
  videoId: string,
): Promise<void> {
  await ensureDatabaseInitialized();
  await db.transaction('rw', db.playlists, db.playlistItems, async () => {
    await db.playlistItems
      .where('[playlistId+videoId]')
      .equals([playlistId, videoId])
      .delete();

    const remaining = await db.playlistItems
      .where('playlistId')
      .equals(playlistId)
      .toArray();
    remaining.sort((a, b) => a.order - b.order);
    for (let i = 0; i < remaining.length; i += 1) {
      const item = remaining[i];
      if (item.id !== undefined && item.order !== i) {
        await db.playlistItems.update(item.id, { order: i });
      }
    }
    await db.playlists.update(playlistId, { updatedAt: Date.now() });
  });
}

export async function movePlaylistItem(
  playlistId: string,
  itemId: number,
  direction: 'up' | 'down',
): Promise<PlaylistItemRecord[]> {
  await ensureDatabaseInitialized();
  return db.transaction('rw', db.playlists, db.playlistItems, async () => {
    const items = await db.playlistItems
      .where('playlistId')
      .equals(playlistId)
      .toArray();
    items.sort((a, b) => a.order - b.order);

    const idx = items.findIndex((i) => i.id === itemId);
    if (idx === -1) {
      return items;
    }
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= items.length) {
      return items;
    }

    const swapped = [...items];
    const currentItem = swapped[idx];
    const targetItem = swapped[targetIdx];
    swapped[idx] = targetItem;
    swapped[targetIdx] = currentItem;

    for (let i = 0; i < swapped.length; i += 1) {
      const entry = swapped[i];
      entry.order = i;
      if (entry.id !== undefined) {
        await db.playlistItems.update(entry.id, { order: i });
      }
    }
    await db.playlists.update(playlistId, { updatedAt: Date.now() });
    return swapped;
  });
}

export async function getSubscriptions(): Promise<SubscriptionRecord[]> {
  await ensureDatabaseInitialized();
  const subs = await db.subscriptions.toArray();
  return subs.sort((a, b) => a.channelName.localeCompare(b.channelName));
}

export async function isChannelSubscribed(channelId: string): Promise<boolean> {
  await ensureDatabaseInitialized();
  const found = await db.subscriptions.get(channelId);
  return Boolean(found);
}

export async function subscribeChannel(
  channel: Pick<ChannelSummary, 'id' | 'name' | 'avatarUrl'>,
): Promise<void> {
  await ensureDatabaseInitialized();
  await db.subscriptions.put({
    channelId: channel.id,
    channelName: channel.name,
    avatarUrl: channel.avatarUrl,
    subscribedAt: Date.now(),
  });
}

export async function unsubscribeChannel(channelId: string): Promise<void> {
  await ensureDatabaseInitialized();
  await db.subscriptions.delete(channelId);
}

export async function recordWatchProgress(entry: {
  videoId: string;
  title: string;
  thumbnailUrl?: string;
  channelId: string;
  channelName: string;
  uploadedDate?: string;
  views?: number;
  durationSeconds: number;
  watchedSeconds: number;
}): Promise<void> {
  await ensureDatabaseInitialized();
  if (!entry.videoId) {
    return;
  }

  await db.transaction('rw', db.watchHistory, async () => {
    const existing = await db.watchHistory.get(entry.videoId);
    const effectiveDuration =
      entry.durationSeconds > 0
        ? entry.durationSeconds
        : (existing?.durationSeconds ?? 0);
    const maxWatched = Math.max(
      0,
      entry.watchedSeconds,
      existing?.watchedSeconds ?? 0,
    );
    const completionRatio =
      effectiveDuration > 0
        ? Math.min(1, maxWatched / effectiveDuration)
        : (existing?.completionRatio ?? 0);

    await db.watchHistory.put({
      videoId: entry.videoId,
      title: entry.title || existing?.title || 'Untitled Video',
      thumbnailUrl: entry.thumbnailUrl || existing?.thumbnailUrl || '',
      channelId: entry.channelId || existing?.channelId || '',
      channelName: entry.channelName || existing?.channelName || 'Unknown',
      uploadedDate: entry.uploadedDate || existing?.uploadedDate || '',
      views:
        typeof entry.views === 'number' && entry.views > 0
          ? entry.views
          : existing?.views,
      watchedAt: Date.now(),
      durationSeconds: effectiveDuration,
      watchedSeconds: maxWatched,
      completionRatio: Math.max(
        completionRatio,
        existing?.completionRatio ?? 0,
      ),
    });

    const totalCount = await db.watchHistory.count();
    if (totalCount > MAX_WATCH_HISTORY_ITEMS) {
      const oldest = await db.watchHistory
        .orderBy('watchedAt')
        .limit(totalCount - MAX_WATCH_HISTORY_ITEMS)
        .toArray();
      const staleIds = oldest.map((h) => h.videoId);
      if (staleIds.length > 0) {
        await db.watchHistory.bulkDelete(staleIds);
      }
    }
  });
}

export async function getWatchHistory(): Promise<WatchHistoryRecord[]> {
  await ensureDatabaseInitialized();
  return db.watchHistory.orderBy('watchedAt').reverse().toArray();
}

export async function removeWatchHistoryItem(videoId: string): Promise<void> {
  await ensureDatabaseInitialized();
  await db.watchHistory.delete(videoId);
}

export async function clearWatchHistory(): Promise<void> {
  await ensureDatabaseInitialized();
  await db.watchHistory.clear();
}

export async function getMutedSignals(): Promise<MutedSignalRecord[]> {
  await ensureDatabaseInitialized();
  return db.mutedSignals.orderBy('createdAt').reverse().toArray();
}

export async function addMutedSignal(
  type: MutedSignalType,
  value: string,
  label?: string,
): Promise<void> {
  await ensureDatabaseInitialized();
  const normalized = value.trim();
  if (!normalized) {
    return;
  }
  const existing = await db.mutedSignals
    .where('[type+value]')
    .equals([type, normalized])
    .first();
  if (existing) {
    return;
  }
  await db.mutedSignals.add({
    type,
    value: normalized,
    label: label?.trim() || undefined,
    createdAt: Date.now(),
  });
}

export async function removeMutedSignal(id: number): Promise<void> {
  await ensureDatabaseInitialized();
  await db.mutedSignals.delete(id);
}

export async function clearMutedSignals(): Promise<void> {
  await ensureDatabaseInitialized();
  await db.mutedSignals.clear();
}

const REC_SNAPSHOT_KEY = 'intent-rec-snapshot';

export function readRecommendationSnapshot(): RecommendedVideo[] {
  try {
    const raw = window.localStorage.getItem(REC_SNAPSHOT_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as RecommendedVideo[]) : [];
  } catch {
    return [];
  }
}

export async function getRecommendationCache(): Promise<RecommendationCacheRecord | null> {
  await ensureDatabaseInitialized();
  const cached = await db.recommendationCache.get('singleton');
  return cached ?? null;
}

export async function saveRecommendationCache(
  items: RecommendedVideo[],
): Promise<RecommendationCacheRecord> {
  await ensureDatabaseInitialized();
  const record: RecommendationCacheRecord = {
    id: 'singleton',
    items,
    generatedAt: Date.now(),
  };
  await db.recommendationCache.put(record);
  try {
    window.localStorage.setItem(REC_SNAPSHOT_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota errors
  }
  return record;
}

export async function clearRecommendationCache(): Promise<void> {
  await ensureDatabaseInitialized();
  await db.recommendationCache.delete('singleton');
  try {
    window.localStorage.removeItem(REC_SNAPSHOT_KEY);
  } catch {
    // Ignore storage errors
  }
}

export async function exportBackupJson(): Promise<string> {
  await ensureDatabaseInitialized();
  const [playlists, playlistItems, subscriptions, settings] = await Promise.all([
    db.playlists.toArray(),
    db.playlistItems.toArray(),
    db.subscriptions.toArray(),
    getSettings(),
  ]);

  const { id: _ignoredId, ...settingsWithoutId } = settings;
  void _ignoredId;

  const payload: BackupPayload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    playlists,
    playlistItems,
    subscriptions,
    settings: settingsWithoutId,
  };

  return JSON.stringify(payload, null, 2);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isBoolean(value: unknown): value is boolean {
  return typeof value === 'boolean';
}

function parseTheme(value: unknown): ThemeMode {
  if (value === 'system' || value === 'light' || value === 'dark') {
    return value;
  }
  return 'system';
}

function parseDefaultQuality(value: unknown): DefaultQuality {
  if (value === 'auto' || value === '720p' || value === '1080p') {
    return value;
  }
  return 'auto';
}

function parsePlaybackSpeed(value: unknown): PlaybackSpeed {
  if (
    value === 0.75 ||
    value === 1 ||
    value === 1.25 ||
    value === 1.5 ||
    value === 2
  ) {
    return value;
  }
  return 1;
}

export async function importBackupJson(rawJson: string): Promise<{
  playlistsCount: number;
  itemsCount: number;
  subscriptionsCount: number;
}> {
  await ensureDatabaseInitialized();

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('Invalid JSON file.');
  }

  if (!isRecord(parsed) || parsed.version !== 1) {
    throw new Error('Unsupported or invalid Intent backup format.');
  }

  if (
    !Array.isArray(parsed.playlists) ||
    !Array.isArray(parsed.playlistItems) ||
    !Array.isArray(parsed.subscriptions)
  ) {
    throw new Error('Backup is missing required playlists or subscriptions.');
  }

  const playlists: PlaylistRecord[] = [];
  for (const item of parsed.playlists) {
    if (!isRecord(item) || !isString(item.id) || !isString(item.name)) {
      continue;
    }
    playlists.push({
      id: item.id,
      name: item.name.trim() || 'Untitled Playlist',
      isBuiltIn: item.id === WATCH_LATER_PLAYLIST_ID || item.isBuiltIn === true,
      createdAt: isNumber(item.createdAt) ? item.createdAt : Date.now(),
      updatedAt: isNumber(item.updatedAt) ? item.updatedAt : Date.now(),
    });
  }

  if (!playlists.some((p) => p.id === WATCH_LATER_PLAYLIST_ID)) {
    const now = Date.now();
    playlists.unshift({
      id: WATCH_LATER_PLAYLIST_ID,
      name: 'Watch Later',
      isBuiltIn: true,
      createdAt: now,
      updatedAt: now,
    });
  }

  const validPlaylistIds = new Set(playlists.map((p) => p.id));
  const playlistItems: PlaylistItemRecord[] = [];
  for (const entry of parsed.playlistItems) {
    if (
      !isRecord(entry) ||
      !isString(entry.playlistId) ||
      !validPlaylistIds.has(entry.playlistId) ||
      !isString(entry.videoId) ||
      !isString(entry.title)
    ) {
      continue;
    }
    playlistItems.push({
      playlistId: entry.playlistId,
      videoId: entry.videoId,
      title: entry.title,
      thumbnailUrl: isString(entry.thumbnailUrl) ? entry.thumbnailUrl : '',
      channelId: isString(entry.channelId) ? entry.channelId : '',
      channelName: isString(entry.channelName) ? entry.channelName : 'Unknown',
      durationSeconds: isNumber(entry.durationSeconds)
        ? entry.durationSeconds
        : 0,
      uploadedDate: isString(entry.uploadedDate) ? entry.uploadedDate : '',
      views: isNumber(entry.views) ? entry.views : 0,
      order: isNumber(entry.order) ? entry.order : playlistItems.length,
      addedAt: isNumber(entry.addedAt) ? entry.addedAt : Date.now(),
    });
  }

  const subscriptions: SubscriptionRecord[] = [];
  for (const sub of parsed.subscriptions) {
    if (
      !isRecord(sub) ||
      !isString(sub.channelId) ||
      !isString(sub.channelName)
    ) {
      continue;
    }
    subscriptions.push({
      channelId: sub.channelId,
      channelName: sub.channelName,
      avatarUrl: isString(sub.avatarUrl) ? sub.avatarUrl : undefined,
      subscribedAt: isNumber(sub.subscribedAt) ? sub.subscribedAt : Date.now(),
    });
  }

  let restoredSettings: SettingsRecord | null = null;
  if (isRecord(parsed.settings)) {
    const s = parsed.settings;
    restoredSettings = {
      id: 'default',
      theme: parseTheme(s.theme),
      defaultQuality: parseDefaultQuality(s.defaultQuality),
      defaultSpeed: parsePlaybackSpeed(s.defaultSpeed),
      showQuotes: isBoolean(s.showQuotes) ? s.showQuotes : true,
      showCommentsByDefault: isBoolean(s.showCommentsByDefault)
        ? s.showCommentsByDefault
        : true,
      recommendationsEnabled: isBoolean(s.recommendationsEnabled)
        ? s.recommendationsEnabled
        : false,
      contentCountry:
        isString(s.contentCountry) && /^[A-Z]{2}$/i.test(s.contentCountry.trim())
          ? s.contentCountry.trim().toUpperCase()
          : DEFAULT_SETTINGS.contentCountry,
      selectedTopics: Array.isArray(s.selectedTopics)
        ? s.selectedTopics.filter(
            (t): t is string => typeof t === 'string' && t.trim().length > 0,
          )
        : [],
      selectedLanguages: Array.isArray(s.selectedLanguages)
        ? Array.from(
            new Set(
              s.selectedLanguages
                .filter(
                  (l): l is string =>
                    typeof l === 'string' && l.trim().length > 0,
                )
                .map((l) => l.trim().toLowerCase()),
            ),
          )
        : [],
    };
  }

  await db.transaction(
    'rw',
    db.playlists,
    db.playlistItems,
    db.subscriptions,
    db.settings,
    async () => {
      await db.playlists.clear();
      await db.playlistItems.clear();
      await db.subscriptions.clear();

      await db.playlists.bulkPut(playlists);
      if (playlistItems.length > 0) {
        await db.playlistItems.bulkAdd(playlistItems);
      }
      if (subscriptions.length > 0) {
        await db.subscriptions.bulkPut(subscriptions);
      }
      if (restoredSettings) {
        await db.settings.put(restoredSettings);
      }
    },
  );

  return {
    playlistsCount: playlists.length,
    itemsCount: playlistItems.length,
    subscriptionsCount: subscriptions.length,
  };
}
