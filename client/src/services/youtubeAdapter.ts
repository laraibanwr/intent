import {
  type AudioStreamOption,
  type ChannelFeed,
  type ChannelSortOrder,
  type ChannelSummary,
  type ChannelTabKind,
  type CommentItem,
  type CommentsPage,
  type SearchPage,
  type StreamOption,
  type SubtitleTrack,
  type VideoDetail,
  type VideoSummary,
} from '../types/intent';
import { isSafeHttpUrl, sanitizePlainText } from '../utils/sanitize';

const REQUEST_TIMEOUT_MS = 10000;
const STREAM_REQUEST_TIMEOUT_MS = 30000;
const PLAYBACK_CACHE_TTL_MS = 120000;
const MAX_PLAYBACK_CACHE_ENTRIES = 12;
const playbackCache = new Map<string, { expiresAt: number; detail: Promise<VideoDetail> }>();
let pendingPlaybackWarmup: Promise<VideoDetail> | null = null;

function resolveBackendBaseUrl(): string {
  const envUrl =
    typeof import.meta !== 'undefined' &&
    typeof import.meta.env?.VITE_API_BASE_URL === 'string'
      ? import.meta.env.VITE_API_BASE_URL.trim().replace(/\/+$/, '')
      : '';

  if (envUrl && isSafeHttpUrl(envUrl)) {
    return envUrl;
  }

  if (typeof window !== 'undefined') {
    const { hostname, origin } = window.location;
    const isLocalHost =
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname.endsWith('.local') ||
      /^192\.168\./.test(hostname) ||
      /^10\./.test(hostname);

    if (import.meta.env?.DEV || isLocalHost) {
      return `http://${hostname}:3001`;
    }

    return origin;
  }

  return 'http://localhost:3001';
}

const BACKEND_BASE_URL = resolveBackendBaseUrl();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : fallback;
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function extractVideoIdFromUrl(url: string): string {
  if (!url) {
    return '';
  }
  try {
    const parsed = new URL(url, 'https://youtube.com');
    const vParam = parsed.searchParams.get('v');
    if (vParam) {
      return vParam;
    }
    const shortsMatch = parsed.pathname.match(/\/shorts\/([a-zA-Z0-9_-]+)/);
    if (shortsMatch?.[1]) {
      return shortsMatch[1];
    }
  } catch {
    // Fall through to regex extraction
  }
  const match = url.match(/[?&]v=([a-zA-Z0-9_-]+)/);
  return match?.[1] ?? '';
}

function extractChannelIdFromUrl(url: string): string {
  if (!url) {
    return '';
  }
  const match = url.match(/\/channel\/([^/?#]+)/);
  if (match?.[1]) {
    return match[1];
  }
  return url.replace(/^\/+/, '');
}

function isShortStream(raw: Record<string, unknown>): boolean {
  if (asBoolean(raw.isShort)) {
    return true;
  }
  const url = asString(raw.url);
  if (url.toLowerCase().includes('/shorts/')) {
    return true;
  }
  const duration = asNumber(raw.duration, -1);
  const isLive = duration < 0 || asBoolean(raw.livestream);
  if (!isLive && duration <= 60) {
    return true;
  }
  return false;
}

function normalizeVideoSummary(raw: unknown): VideoSummary | null {
  if (!isRecord(raw)) {
    return null;
  }
  const type = asString(raw.type);
  if (type && type !== 'stream') {
    return null;
  }
  if (isShortStream(raw)) {
    return null;
  }

  const rawUrl = asString(raw.url);
  const id = extractVideoIdFromUrl(rawUrl);
  if (!id) {
    return null;
  }

  const duration = asNumber(raw.duration, 0);
  const isLive = duration < 0 || asBoolean(raw.livestream);
  const title = sanitizePlainText(asString(raw.title)).trim();
  if (!title) {
    return null;
  }

  const thumbnail = asString(raw.thumbnail);
  const channelUrl = asString(raw.uploaderUrl);
  const channelAvatar = asString(raw.uploaderAvatar);

  return {
    id,
    title,
    thumbnailUrl: isSafeHttpUrl(thumbnail) ? thumbnail : '',
    channelId: extractChannelIdFromUrl(channelUrl),
    channelName: sanitizePlainText(asString(raw.uploaderName, 'Unknown')),
    channelAvatarUrl: isSafeHttpUrl(channelAvatar) ? channelAvatar : undefined,
    durationSeconds: isLive ? 0 : Math.max(0, duration),
    uploadedDate: sanitizePlainText(asString(raw.uploadedDate)),
    views: Math.max(0, asNumber(raw.views, 0)),
    isLive,
  };
}

async function fetchWithTimeout(
  url: string,
  externalSignal?: AbortSignal,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort(new Error('Request timed out'));
  }, timeoutMs);

  const handleExternalAbort = (): void => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timeoutId);
      throw new DOMException('Aborted', 'AbortError');
    }
    externalSignal.addEventListener('abort', handleExternalAbort, {
      once: true,
    });
  }

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    return response;
  } finally {
    clearTimeout(timeoutId);
    externalSignal?.removeEventListener('abort', handleExternalAbort);
  }
}

function extractApiErrorMessage(data: unknown): string | null {
  if (!isRecord(data)) {
    return null;
  }
  const msg = asString(data.message);
  const err = asString(data.error);
  const combined = msg || err;
  if (!combined) {
    return null;
  }
  if (
    combined.includes('SignInConfirmNotBotException') ||
    combined.includes('LOGIN_REQUIRED') ||
    combined.includes('confirm that you')
  ) {
    return 'YouTube temporarily blocked anonymous playback on this public instance (bot verification). Try another instance or configure a self-hosted backend in Settings.';
  }
  return combined.split('\n')[0].slice(0, 200);
}

async function requestBackend(
  pathAndQuery: string,
  externalSignal?: AbortSignal,
  timeoutMs?: number,
): Promise<unknown> {
  if (externalSignal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const fullUrl = `${BACKEND_BASE_URL}${pathAndQuery}`;
  try {
    const response = await fetchWithTimeout(fullUrl, externalSignal, timeoutMs);
    let data: unknown = null;
    try {
      data = await response.json();
    } catch {
      data = null;
    }

    if (!response.ok) {
      const apiMessage = extractApiErrorMessage(data);
      throw new Error(
        apiMessage ?? `Backend returned HTTP ${response.status}`,
      );
    }

    const apiMessage = extractApiErrorMessage(data);
    if (apiMessage) {
      throw new Error(apiMessage);
    }

    return data;
  } catch (err: unknown) {
    if (externalSignal?.aborted) {
      throw err;
    }
    if (err instanceof TypeError) {
      throw new Error(
        'Unable to reach the Intent backend. Ensure the server is running and try again.',
      );
    }
    throw err instanceof Error ? err : new Error('Backend request failed.');
  }
}

export async function getSearchSuggestions(
  query: string,
  signal?: AbortSignal,
): Promise<string[]> {
  const trimmed = query.trim();
  if (!trimmed) {
    return [];
  }
  const encoded = encodeURIComponent(trimmed);
  const data = await requestBackend(`/suggestions?query=${encoded}`, signal);
  if (!Array.isArray(data)) {
    return [];
  }
  return data
    .filter((item): item is string => typeof item === 'string')
    .map((item) => sanitizePlainText(item).trim())
    .filter((item) => item.length > 0)
    .slice(0, 8);
}

export async function searchVideos(
  query: string,
  nextPageToken?: string | null,
  signal?: AbortSignal,
  region?: string,
): Promise<SearchPage> {
  const trimmed = query.trim();
  if (!trimmed) {
    return { items: [], nextPage: null };
  }
  const encodedQuery = encodeURIComponent(trimmed);
  const regionParam =
    region && /^[A-Z]{2}$/i.test(region.trim())
      ? `&region=${encodeURIComponent(region.trim().toUpperCase())}`
      : '';
  const path = nextPageToken
    ? `/nextpage/search?nextpage=${encodeURIComponent(nextPageToken)}&q=${encodedQuery}&filter=videos${regionParam}`
    : `/search?q=${encodedQuery}&filter=videos${regionParam}`;

  const data = await requestBackend(path, signal);
  if (!isRecord(data)) {
    return { items: [], nextPage: null };
  }

  const rawItems = Array.isArray(data.items) ? data.items : [];
  const items: VideoSummary[] = [];
  for (const entry of rawItems) {
    const normalized = normalizeVideoSummary(entry);
    if (normalized) {
      items.push(normalized);
    }
  }

  const nextPage =
    typeof data.nextpage === 'string' && data.nextpage.length > 0
      ? data.nextpage
      : null;

  return { items, nextPage };
}

function normalizeVideoStreams(rawList: unknown): StreamOption[] {
  if (!Array.isArray(rawList)) {
    return [];
  }
  const streams: StreamOption[] = [];
  for (const item of rawList) {
    if (!isRecord(item)) {
      continue;
    }
    const url = asString(item.url);
    if (!isSafeHttpUrl(url)) {
      continue;
    }
    streams.push({
      url,
      quality: sanitizePlainText(asString(item.quality, 'Unknown')),
      format: asString(item.format, ''),
      mimeType: asString(item.mimeType, ''),
      videoOnly: asBoolean(item.videoOnly, false),
      bitrate: asNumber(item.bitrate, 0),
      width: typeof item.width === 'number' ? item.width : undefined,
      height: typeof item.height === 'number' ? item.height : undefined,
    });
  }
  return streams;
}

function normalizeAudioStreams(rawList: unknown): AudioStreamOption[] {
  if (!Array.isArray(rawList)) {
    return [];
  }
  const streams: AudioStreamOption[] = [];
  for (const item of rawList) {
    if (!isRecord(item)) {
      continue;
    }
    const url = asString(item.url);
    if (!isSafeHttpUrl(url)) {
      continue;
    }
    streams.push({
      url,
      format: asString(item.format, ''),
      mimeType: asString(item.mimeType, ''),
      bitrate: asNumber(item.bitrate, 0),
    });
  }
  return streams.sort((a, b) => b.bitrate - a.bitrate);
}

function normalizeSubtitles(rawList: unknown): SubtitleTrack[] {
  if (!Array.isArray(rawList)) {
    return [];
  }
  const tracks: SubtitleTrack[] = [];
  for (const item of rawList) {
    if (!isRecord(item)) {
      continue;
    }
    const url = asString(item.url);
    if (!isSafeHttpUrl(url)) {
      continue;
    }
    tracks.push({
      url,
      code: asString(item.code, 'en'),
      name: sanitizePlainText(asString(item.name, 'Subtitles')),
      autoGenerated: asBoolean(item.autoGenerated, false),
      mimeType: asString(item.mimeType, 'text/vtt'),
    });
  }
  return tracks;
}

export async function getVideoDetail(
  videoId: string,
  signal?: AbortSignal,
  deferMetadata = false,
): Promise<VideoDetail> {
  const safeId = encodeURIComponent(videoId.trim());
  const metadataQuery = deferMetadata ? '?metadata=deferred' : '';
  const data = await requestBackend(
    `/streams/${safeId}${metadataQuery}`,
    signal,
    deferMetadata ? STREAM_REQUEST_TIMEOUT_MS : undefined,
  );

  if (!isRecord(data)) {
    throw new Error('Unexpected response when loading video.');
  }

  // Deliberately omit data.relatedStreams — never read, store, or surface recommendations.
  const hlsCandidate = asString(data.hls);
  const thumbnail = asString(data.thumbnailUrl);
  const channelAvatar = asString(data.uploaderAvatar);
  const channelUrl = asString(data.uploaderUrl);
  const duration = asNumber(data.duration, 0);
  const isLive = duration < 0 || asBoolean(data.livestream);

  return {
    id: videoId,
    title: sanitizePlainText(asString(data.title, 'Untitled Video')),
    description: asString(data.description, ''),
    thumbnailUrl: isSafeHttpUrl(thumbnail) ? thumbnail : '',
    channelId: extractChannelIdFromUrl(channelUrl),
    channelName: sanitizePlainText(asString(data.uploader, 'Unknown Channel')),
    channelAvatarUrl: isSafeHttpUrl(channelAvatar) ? channelAvatar : undefined,
    channelVerified: asBoolean(data.uploaderVerified, false),
    subscriberCount:
      typeof data.subscriberCount === 'number' && data.subscriberCount >= 0
        ? data.subscriberCount
        : undefined,
    durationSeconds: isLive ? 0 : Math.max(0, duration),
    uploadedDate: sanitizePlainText(asString(data.uploadDate)),
    views: Math.max(0, asNumber(data.views, 0)),
    likes: Math.max(0, asNumber(data.likes, 0)),
    isLive,
    hlsUrl: isSafeHttpUrl(hlsCandidate) ? hlsCandidate : null,
    videoStreams: normalizeVideoStreams(data.videoStreams),
    audioStreams: normalizeAudioStreams(data.audioStreams),
    subtitles: normalizeSubtitles(data.subtitles),
    metadataPending: asBoolean(data.metadataPending),
  };
}

export function prepareVideoPlayback(videoId: string, forceRefresh = false): Promise<VideoDetail> {
  const cached = playbackCache.get(videoId);
  if (!forceRefresh && cached && cached.expiresAt > Date.now()) {
    playbackCache.delete(videoId);
    playbackCache.set(videoId, cached);
    return cached.detail;
  }

  const detail = getVideoDetail(videoId, undefined, true).catch((error: unknown) => {
    if (playbackCache.get(videoId)?.detail === detail) playbackCache.delete(videoId);
    throw error;
  });
  playbackCache.delete(videoId);
  if (playbackCache.size >= MAX_PLAYBACK_CACHE_ENTRIES) {
    const oldest = playbackCache.keys().next().value;
    if (oldest !== undefined) playbackCache.delete(oldest);
  }
  playbackCache.set(videoId, { detail, expiresAt: Date.now() + PLAYBACK_CACHE_TTL_MS });
  return detail;
}

export function warmVideoPlayback(videoId: string): void {
  if (pendingPlaybackWarmup) return;
  const request = prepareVideoPlayback(videoId);
  pendingPlaybackWarmup = request;
  void request.catch(() => {}).finally(() => {
    pendingPlaybackWarmup = null;
  });
}

export async function getVideoComments(
  videoId: string,
  nextPageToken?: string | null,
  signal?: AbortSignal,
): Promise<CommentsPage> {
  const safeId = encodeURIComponent(videoId.trim());
  const path = nextPageToken
    ? `/nextpage/comments/${safeId}?nextpage=${encodeURIComponent(nextPageToken)}`
    : `/comments/${safeId}`;

  const data = await requestBackend(path, signal);
  if (!isRecord(data)) {
    return { comments: [], nextPage: null, disabled: false };
  }

  const rawComments = Array.isArray(data.comments) ? data.comments : [];
  const comments: CommentItem[] = [];

  for (let i = 0; i < rawComments.length; i += 1) {
    const item = rawComments[i];
    if (!isRecord(item)) {
      continue;
    }
    const avatar = asString(item.thumbnail);
    comments.push({
      id: asString(item.commentId, `comment-${i}-${comments.length}`),
      author: sanitizePlainText(asString(item.author, 'Anonymous')),
      authorAvatarUrl: isSafeHttpUrl(avatar) ? avatar : undefined,
      authorVerified: asBoolean(item.verified, false),
      text: asString(item.commentText, ''),
      likes: Math.max(0, asNumber(item.likeCount, 0)),
      commentedTime: sanitizePlainText(asString(item.commentedTime)),
      pinned: asBoolean(item.pinned, false),
      hearted: asBoolean(item.hearted, false),
    });
  }

  const nextPage =
    typeof data.nextpage === 'string' && data.nextpage.length > 0
      ? data.nextpage
      : null;

  return {
    comments,
    nextPage,
    disabled: asBoolean(data.disabled, false),
  };
}

export async function getChannelFeed(
  channelId: string,
  nextPageToken?: string | null,
  signal?: AbortSignal,
  region?: string,
  tab: ChannelTabKind = 'videos',
  sort: ChannelSortOrder = 'latest',
): Promise<ChannelFeed> {
  const safeId = encodeURIComponent(channelId.trim());
  const params = new URLSearchParams();
  if (nextPageToken) {
    params.set('nextpage', nextPageToken);
  } else {
    params.set('tab', tab);
    params.set('sort', sort);
  }
  if (region && /^[A-Z]{2}$/i.test(region.trim())) {
    params.set('region', region.trim().toUpperCase());
  }
  const queryStr = params.toString();
  const path = nextPageToken
    ? `/nextpage/channel/${safeId}?${queryStr}`
    : `/channel/${safeId}?${queryStr}`;

  const data = await requestBackend(path, signal);
  if (!isRecord(data)) {
    throw new Error('Unexpected response when loading channel.');
  }

  const avatar = asString(data.avatarUrl);
  const banner = asString(data.bannerUrl);
  const channel: ChannelSummary = {
    id: asString(data.id, channelId),
    name: sanitizePlainText(asString(data.name, 'Channel')),
    avatarUrl: isSafeHttpUrl(avatar) ? avatar : undefined,
    bannerUrl: isSafeHttpUrl(banner) ? banner : undefined,
    description: sanitizePlainText(asString(data.description)),
    subscriberCount:
      typeof data.subscriberCount === 'number' && data.subscriberCount >= 0
        ? data.subscriberCount
        : undefined,
    verified: asBoolean(data.verified, false),
    hasLiveStreams: asBoolean(data.hasLiveStreams, false),
  };

  // In Piped's /channel/:id response, the channel's uploads live in `relatedStreams`.
  // We strictly filter out all Shorts here.
  const rawUploads = Array.isArray(data.relatedStreams)
    ? data.relatedStreams
    : [];
  const videos: VideoSummary[] = [];
  for (const entry of rawUploads) {
    const normalized = normalizeVideoSummary(entry);
    if (normalized) {
      videos.push({
        ...normalized,
        channelId: normalized.channelId || channel.id,
        channelName:
          normalized.channelName === 'Unknown'
            ? channel.name
            : normalized.channelName,
      });
    }
  }

  const nextPage =
    typeof data.nextpage === 'string' && data.nextpage.length > 0
      ? data.nextpage
      : null;

  return { channel, videos, nextPage };
}

export async function getVideosAudioLanguages(
  videoIds: string[],
  signal?: AbortSignal,
): Promise<Record<string, string | null>> {
  const cleaned = Array.from(
    new Set(videoIds.map((id) => id.trim()).filter(Boolean)),
  ).slice(0, 50);

  if (cleaned.length === 0) {
    return {};
  }

  try {
    const data = await requestBackend(
      `/audio-languages?ids=${encodeURIComponent(cleaned.join(','))}`,
      signal,
    );
    if (!isRecord(data) || !isRecord(data.languages)) {
      return {};
    }
    const result: Record<string, string | null> = {};
    for (const [vid, lang] of Object.entries(data.languages)) {
      result[vid] =
        typeof lang === 'string' && lang.trim().length > 0
          ? lang.trim().toLowerCase()
          : null;
    }
    return result;
  } catch (err: unknown) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw err;
    }
    return {};
  }
}
