import type {
  ChannelSortOrder,
  ChannelTabKind,
  PlaybackSpeed,
  VideoQualityOption,
  VideoSummary,
} from '../types/intent';
import type { AppTab } from '../components/BottomNav';
import { isSafeHttpUrl } from './sanitize';

export type OverlayRoute =
  | { kind: 'video'; videoId: string; thumbnailUrl?: string; summary?: VideoSummary }
  | { kind: 'channel'; channelId: string; channelName: string };

export type LibrarySegment = 'playlists' | 'history' | 'subscriptions';

export interface AppNavState {
  activeTab: AppTab;
  homeOverlayStack: OverlayRoute[];
  libraryOverlayStack: OverlayRoute[];
}

export interface HomeTaskState {
  query: string;
  submittedQuery: string;
  hasSearched: boolean;
  results: VideoSummary[];
  nextPage: string | null;
  recSearchExpanded: boolean;
  scrollTop: number;
}

export interface LibraryTaskState {
  segment: LibrarySegment;
  selectedPlaylistId: string | null;
  scrollTop: number;
}

export interface ChannelTaskState {
  channelId: string;
  activeTab: ChannelTabKind;
  sortOrder: ChannelSortOrder;
  scrollTop: number;
}

export interface WatchTaskState {
  videoId: string;
  currentTime: number;
  speed?: PlaybackSpeed;
  quality?: VideoQualityOption;
  scrollTop: number;
  descriptionOpen: boolean;
  commentsVisible: boolean;
}

export interface SettingsTaskState {
  scrollTop: number;
}

export interface PersistedSessionState {
  nav?: AppNavState;
  home?: HomeTaskState;
  library?: LibraryTaskState;
  channel?: ChannelTaskState;
  watch?: WatchTaskState;
  settings?: SettingsTaskState;
}

const SESSION_STATE_KEY = 'intent-app-session-v1';
const MAX_PERSISTED_SEARCH_RESULTS = 40;

let memoryCache: PersistedSessionState | null = null;

function isValidTab(value: unknown): value is AppTab {
  return value === 'home' || value === 'library' || value === 'settings';
}

function readVideoSummary(value: unknown, videoId: string): VideoSummary | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const summary = value as Partial<VideoSummary>;
  if (summary.id !== videoId || typeof summary.title !== 'string') return undefined;

  return {
    id: videoId,
    title: summary.title,
    thumbnailUrl: typeof summary.thumbnailUrl === 'string' && isSafeHttpUrl(summary.thumbnailUrl)
      ? summary.thumbnailUrl : '',
    channelId: typeof summary.channelId === 'string' ? summary.channelId : '',
    channelName: typeof summary.channelName === 'string' ? summary.channelName : '',
    channelAvatarUrl: typeof summary.channelAvatarUrl === 'string' && isSafeHttpUrl(summary.channelAvatarUrl)
      ? summary.channelAvatarUrl : undefined,
    durationSeconds: typeof summary.durationSeconds === 'number' && Number.isFinite(summary.durationSeconds)
      ? summary.durationSeconds : 0,
    uploadedDate: typeof summary.uploadedDate === 'string' ? summary.uploadedDate : '',
    views: typeof summary.views === 'number' && Number.isFinite(summary.views) ? summary.views : 0,
    isLive: summary.isLive === true,
  };
}

function sanitizeOverlayStack(value: unknown): OverlayRoute[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const clean: OverlayRoute[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) {
      continue;
    }
    const candidate = item as Record<string, unknown>;
    if (
      candidate.kind === 'video' &&
      typeof candidate.videoId === 'string' &&
      candidate.videoId.length > 0
    ) {
      clean.push({
        kind: 'video',
        videoId: candidate.videoId,
        summary: readVideoSummary(candidate.summary, candidate.videoId),
        thumbnailUrl:
          typeof candidate.thumbnailUrl === 'string' &&
          isSafeHttpUrl(candidate.thumbnailUrl)
            ? candidate.thumbnailUrl
            : undefined,
      });
    } else if (
      candidate.kind === 'channel' &&
      typeof candidate.channelId === 'string' &&
      candidate.channelId.length > 0
    ) {
      clean.push({
        kind: 'channel',
        channelId: candidate.channelId,
        channelName:
          typeof candidate.channelName === 'string'
            ? candidate.channelName
            : 'Channel',
      });
    }
  }
  return clean;
}

/** Reads the persisted app session state from localStorage, returning `{}` if unavailable. */
export function readSessionState(): PersistedSessionState {
  if (memoryCache) {
    return memoryCache;
  }
  try {
    const raw = window.localStorage.getItem(SESSION_STATE_KEY);
    if (!raw) {
      memoryCache = {};
      return memoryCache;
    }
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null) {
      memoryCache = {};
      return memoryCache;
    }
    const obj = parsed as PersistedSessionState;
    if (obj.nav) {
      obj.nav = {
        activeTab: isValidTab(obj.nav.activeTab) ? obj.nav.activeTab : 'home',
        homeOverlayStack: sanitizeOverlayStack(obj.nav.homeOverlayStack),
        libraryOverlayStack: sanitizeOverlayStack(obj.nav.libraryOverlayStack),
      };
    }
    memoryCache = obj;
    return obj;
  } catch {
    memoryCache = {};
    return memoryCache;
  }
}

function writeSessionState(next: PersistedSessionState): void {
  memoryCache = next;
  try {
    window.localStorage.setItem(SESSION_STATE_KEY, JSON.stringify(next));
  } catch {
    // Retry once without bulky search results if quota is tight
    if (next.home?.results && next.home.results.length > 0) {
      try {
        const trimmed: PersistedSessionState = {
          ...next,
          home: { ...next.home, results: next.home.results.slice(0, 12) },
        };
        window.localStorage.setItem(SESSION_STATE_KEY, JSON.stringify(trimmed));
      } catch {
        // Ignore storage quota / restriction errors
      }
    }
  }
}

/** Merges a section update into persisted session state. */
export function patchSessionSection<K extends keyof PersistedSessionState>(
  section: K,
  value: PersistedSessionState[K],
): void {
  const current = readSessionState();
  let nextValue = value;
  if (section === 'home' && value) {
    const homeVal = value as HomeTaskState;
    nextValue = {
      ...homeVal,
      results: homeVal.results.slice(0, MAX_PERSISTED_SEARCH_RESULTS),
    } as PersistedSessionState[K];
  }
  writeSessionState({
    ...current,
    [section]: nextValue,
  });
}
