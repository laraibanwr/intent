import { db, ensureDatabaseInitialized } from '../db/database';
import {
  addMutedSignal,
  getMutedSignals,
  getRecommendationCache,
  getSettings,
  getSubscriptions,
  getWatchHistory,
  saveRecommendationCache,
} from '../db/repository';
import type {
  MutedSignalRecord,
  RecommendedVideo,
  SettingsRecord,
  VideoSummary,
  WatchHistoryRecord,
} from '../types/intent';
import { getChannelFeed, getVideosAudioLanguages, searchVideos } from './youtubeAdapter';

export const RECOMMENDATION_CACHE_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours
export const MAX_RECOMMENDED_FEED_SIZE = 24;

export const PRESET_TOPICS: readonly string[] = [
  'Technology',
  'Science',
  'Business',
  'Sports',
  'Study & Education',
  'History',
  'Design',
  'Music',
  'Health',
  'Documentaries',
];

export interface CountryOption {
  code: string;
  name: string;
}

export interface LanguageOption {
  code: string;
  name: string;
  nativeName?: string;
  aliases?: readonly string[];
}

export const LANGUAGE_OPTIONS: readonly LanguageOption[] = [
  { code: 'en', name: 'English' },
  { code: 'hi', name: 'Hindi', nativeName: 'हिन्दी', aliases: ['hinglish'] },
  { code: 'ur', name: 'Urdu', nativeName: 'اردو' },
  { code: 'es', name: 'Spanish', nativeName: 'Español', aliases: ['espanol'] },
  { code: 'fr', name: 'French', nativeName: 'Français', aliases: ['francais'] },
  { code: 'de', name: 'German', nativeName: 'Deutsch' },
  { code: 'pt', name: 'Portuguese', nativeName: 'Português', aliases: ['portugues'] },
  { code: 'ja', name: 'Japanese', nativeName: '日本語' },
  { code: 'ko', name: 'Korean', nativeName: '한국어' },
  { code: 'zh', name: 'Chinese', nativeName: '中文', aliases: ['mandarin', 'cantonese'] },
  { code: 'ar', name: 'Arabic', nativeName: 'العربية' },
  { code: 'ru', name: 'Russian', nativeName: 'Русский' },
  { code: 'it', name: 'Italian', nativeName: 'Italiano' },
  { code: 'nl', name: 'Dutch', nativeName: 'Nederlands' },
  { code: 'tr', name: 'Turkish', nativeName: 'Türkçe' },
  { code: 'id', name: 'Indonesian', nativeName: 'Bahasa Indonesia' },
  { code: 'ms', name: 'Malay', nativeName: 'Bahasa Melayu' },
  { code: 'bn', name: 'Bengali', nativeName: 'বাংলা', aliases: ['bangla'] },
  { code: 'ta', name: 'Tamil', nativeName: 'தமிழ்' },
  { code: 'te', name: 'Telugu', nativeName: 'తెలుగు' },
  { code: 'mr', name: 'Marathi', nativeName: 'मराठी' },
  { code: 'pa', name: 'Punjabi', nativeName: 'ਪੰਜਾਬੀ' },
  { code: 'gu', name: 'Gujarati', nativeName: 'ગુજરાતી' },
  { code: 'kn', name: 'Kannada', nativeName: 'ಕನ್ನಡ' },
  { code: 'ml', name: 'Malayalam', nativeName: 'മലയാളം' },
  { code: 'pl', name: 'Polish', nativeName: 'Polski' },
  { code: 'uk', name: 'Ukrainian', nativeName: 'Українська' },
  { code: 'sv', name: 'Swedish', nativeName: 'Svenska' },
  { code: 'vi', name: 'Vietnamese', nativeName: 'Tiếng Việt' },
  { code: 'th', name: 'Thai', nativeName: 'ไทย' },
];

export const PRESET_LANGUAGE_CODES: readonly string[] = [
  'en',
  'hi',
  'es',
  'fr',
  'de',
  'ja',
  'ko',
  'ar',
];

const CLOSE_LANGUAGE_MAP: Record<string, readonly string[]> = {
  hi: ['ur', 'pa'],
  ur: ['hi', 'pa'],
  pa: ['hi', 'ur'],
  mr: ['hi'],
  bn: ['as', 'hi'],
  gu: ['hi'],
  es: ['pt', 'ca', 'gl'],
  pt: ['es', 'gl'],
  it: ['es', 'ca'],
  fr: ['ca'],
  de: ['nl'],
  nl: ['de', 'af'],
  id: ['ms'],
  ms: ['id'],
  sv: ['no', 'nb', 'nn', 'da'],
  no: ['sv', 'nb', 'nn', 'da'],
  da: ['no', 'nb', 'sv'],
  cs: ['sk'],
  sk: ['cs'],
  hr: ['sr', 'bs'],
  sr: ['hr', 'bs'],
  bs: ['hr', 'sr'],
  ru: ['uk', 'be'],
  uk: ['ru', 'be'],
};

const TEXT_LANGUAGE_HINTS: ReadonlyArray<{ code: string; pattern: RegExp }> = [
  { code: 'te', pattern: /[\u0C00-\u0C7F]|\btelugu\b|intelugu/i },
  { code: 'ta', pattern: /[\u0B80-\u0BFF]|\btamil\b|intamil/i },
  { code: 'ml', pattern: /[\u0D00-\u0D7F]|\bmalayalam\b|inmalayalam/i },
  { code: 'kn', pattern: /[\u0C80-\u0CFF]|\bkannada\b|inkannada/i },
  { code: 'bn', pattern: /[\u0980-\u09FF]|\b(bengali|bangla)\b/i },
  { code: 'pa', pattern: /[\u0A00-\u0A7F]|\bpunjabi\b/i },
  { code: 'gu', pattern: /[\u0A80-\u0AFF]|\bgujarati\b/i },
  { code: 'mr', pattern: /\bmarathi\b/i },
  { code: 'hi', pattern: /[\u0900-\u097F]|\b(hindi|hinglish)\b|inhindi/i },
  { code: 'ur', pattern: /[\u0679\u0688\u0691\u06BA\u06BE\u06C1\u06D2]|\burdu\b/i },
  { code: 'ja', pattern: /[\u3040-\u30FF]|\bjapanese\b/i },
  { code: 'ko', pattern: /[\uAC00-\uD7AF\u1100-\u11FF]|\bkorean\b/i },
  { code: 'zh', pattern: /[\u4E00-\u9FFF]|\b(chinese|mandarin|cantonese)\b/i },
  { code: 'ar', pattern: /[\u0600-\u06FF]|\barabic\b/i },
  { code: 'ru', pattern: /[\u0400-\u04FF]|\brussian\b/i },
  { code: 'th', pattern: /[\u0E00-\u0E7F]|\bthai\b/i },
  { code: 'es', pattern: /\b(spanish|espa[ñn]ol)\b/i },
  { code: 'fr', pattern: /\b(french|fran[çc]ais)\b/i },
  { code: 'de', pattern: /\b(german|deutsch)\b/i },
  { code: 'pt', pattern: /\b(portuguese|portugu[êe]s)\b/i },
  { code: 'it', pattern: /\b(italian|italiano)\b/i },
  { code: 'tr', pattern: /\b(turkish|t[üu]rk[çc]e)\b/i },
  { code: 'id', pattern: /\b(indonesian|bahasa indonesia)\b/i },
];

export function normalizeLanguageCode(raw?: string | null): string | null {
  if (!raw) {
    return null;
  }
  const base = raw
    .trim()
    .toLowerCase()
    .split(/[-_.]/)[0]
    ?.replace(/[^a-z]/g, '');
  if (!base || base === 'und' || base === 'zxx' || base === 'unknown') {
    return null;
  }
  if (base === 'iw') return 'he';
  if (base === 'in') return 'id';
  if (base === 'ji') return 'yi';
  if (base === 'cmn' || base === 'yue' || base === 'zh') return 'zh';
  return base;
}

export function getLanguageLabel(code: string): string {
  const norm = normalizeLanguageCode(code) ?? code.toLowerCase();
  const found = LANGUAGE_OPTIONS.find((l) => l.code === norm);
  return found ? found.name : code.toUpperCase();
}

function inferLanguageFromText(title: string, channelName: string): string | null {
  const combined = `${title} ${channelName}`;
  for (const hint of TEXT_LANGUAGE_HINTS) {
    if (hint.pattern.test(combined)) {
      return hint.code;
    }
  }
  return null;
}

type LanguageMatchTier = 'exact' | 'close' | 'unknown' | 'mismatch';

function classifyLanguageMatch(
  detectedLang: string | null,
  selectedLanguages: string[],
): LanguageMatchTier {
  if (selectedLanguages.length === 0) {
    return 'exact';
  }
  if (!detectedLang) {
    return 'unknown';
  }
  const norm = normalizeLanguageCode(detectedLang);
  if (!norm) {
    return 'unknown';
  }
  if (selectedLanguages.includes(norm)) {
    return 'exact';
  }
  for (const selected of selectedLanguages) {
    const closeList = CLOSE_LANGUAGE_MAP[selected];
    if (closeList?.includes(norm)) {
      return 'close';
    }
  }
  return 'mismatch';
}

function steerQueryForLanguages(
  baseQuery: string,
  selectedLanguages: string[],
  forceSteer = false,
): string {
  if (selectedLanguages.length === 0) {
    return baseQuery;
  }
  const nonEnglish = selectedLanguages.filter((l) => l !== 'en');
  if (nonEnglish.length === 0) {
    return baseQuery;
  }
  const includesEnglish = selectedLanguages.includes('en');
  // When user picks both English + non-English, steer ~half of search queries to non-English
  // unless forced; when user excludes English, steer every query so results match target audio.
  if (includesEnglish && !forceSteer && Math.random() < 0.5) {
    return baseQuery;
  }
  const pickedCode =
    nonEnglish[Math.floor(Math.random() * nonEnglish.length)];
  const langName = getLanguageLabel(pickedCode);
  if (baseQuery.toLowerCase().includes(langName.toLowerCase())) {
    return baseQuery;
  }
  return `${baseQuery} ${langName}`;
}

export const COUNTRY_OPTIONS: readonly CountryOption[] = [
  { code: 'IN', name: 'India' },
  { code: 'US', name: 'United States' },
  { code: 'GB', name: 'United Kingdom' },
  { code: 'CA', name: 'Canada' },
  { code: 'AU', name: 'Australia' },
  { code: 'DE', name: 'Germany' },
  { code: 'FR', name: 'France' },
  { code: 'JP', name: 'Japan' },
  { code: 'KR', name: 'South Korea' },
  { code: 'SG', name: 'Singapore' },
  { code: 'AE', name: 'United Arab Emirates' },
  { code: 'NL', name: 'Netherlands' },
  { code: 'SE', name: 'Sweden' },
  { code: 'CH', name: 'Switzerland' },
  { code: 'BR', name: 'Brazil' },
  { code: 'MX', name: 'Mexico' },
  { code: 'ES', name: 'Spain' },
  { code: 'IT', name: 'Italy' },
  { code: 'ID', name: 'Indonesia' },
  { code: 'PH', name: 'Philippines' },
  { code: 'ZA', name: 'South Africa' },
  { code: 'NZ', name: 'New Zealand' },
  { code: 'IE', name: 'Ireland' },
];

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'being', 'by', 'can',
  'could', 'did', 'do', 'does', 'doing', 'done', 'down', 'for', 'from', 'get',
  'got', 'had', 'has', 'have', 'having', 'he', 'her', 'here', 'hers', 'him',
  'his', 'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its', 'just', 'like',
  'make', 'made', 'many', 'may', 'me', 'more', 'most', 'much', 'must', 'my',
  'no', 'not', 'now', 'of', 'off', 'on', 'one', 'only', 'or', 'other', 'our',
  'out', 'over', 're', 'said', 'say', 'see', 'she', 'should', 'so', 'some',
  'still', 'such', 'take', 'than', 'that', 'the', 'their', 'them', 'then',
  'there', 'these', 'they', 'this', 'those', 'through', 'to', 'too', 'under',
  'up', 'us', 'use', 'using', 'very', 'want', 'was', 'way', 'we', 'well',
  'were', 'what', 'when', 'where', 'which', 'while', 'who', 'why', 'will',
  'with', 'would', 'you', 'your', 'about', 'after', 'all', 'also', 'always',
  'because', 'before', 'between', 'both', 'but', 'every', 'first', 'need',
  'really', 'right', 'same', 'things', 'time', 'today', 'two', 'work', 'year',
  'years',
]);

const YOUTUBE_FILLER_WORDS = new Set([
  'official', 'video', 'videos', 'full', 'episode', 'episodes', 'ep', 'part',
  'hd', '4k', '8k', '1080p', 'live', 'stream', 'audio', 'lyrics', 'lyric',
  'trailer', 'teaser', 'promo', 'feat', 'ft', 'new', 'best', 'top', 'clip',
  'clips', 'review', 'reviews', 'explained', 'tutorial', 'guide', 'vs',
  'podcast', 'interview', 'highlights', 'highlight', 'watch', 'channel',
  'subscribe', 'shorts', 'short', 'reel', 'day', 'hours', 'minutes',
]);

interface RankedKeyword {
  phrase: string;
  source: 'playlist' | 'history';
  weight: number;
}

interface CandidateEntry {
  video: VideoSummary;
  reasonTag: string;
  isSubscribedChannel: boolean;
}

function shuffleInPlace<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    const tmp = items[i];
    items[i] = items[j];
    items[j] = tmp;
  }
  return items;
}

function tokenizeTitle(title: string): string[] {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(
      (token) =>
        token.length >= 3 &&
        !/^\d+$/.test(token) &&
        !STOPWORDS.has(token) &&
        !YOUTUBE_FILLER_WORDS.has(token),
    );
}

/**
 * Lightweight zero-dependency keyword/phrase extractor prioritizing
 * recurring terms across high-completion watch history and saved playlists.
 */
export function extractInterestKeywords(
  highEngagementHistory: WatchHistoryRecord[],
  playlistTitles: string[],
  limit = 10,
): RankedKeyword[] {
  const scores = new Map<
    string,
    { weight: number; playlistWeight: number; historyWeight: number }
  >();

  const accumulate = (
    title: string,
    baseWeight: number,
    source: 'playlist' | 'history',
  ): void => {
    const tokens = tokenizeTitle(title);
    const seenInTitle = new Set<string>();

    for (let i = 0; i < tokens.length; i += 1) {
      const uni = tokens[i];
      if (!seenInTitle.has(uni)) {
        seenInTitle.add(uni);
        const cur = scores.get(uni) ?? {
          weight: 0,
          playlistWeight: 0,
          historyWeight: 0,
        };
        cur.weight += baseWeight;
        if (source === 'playlist') cur.playlistWeight += baseWeight;
        else cur.historyWeight += baseWeight;
        scores.set(uni, cur);
      }

      if (i + 1 < tokens.length) {
        const bi = `${tokens[i]} ${tokens[i + 1]}`;
        if (!seenInTitle.has(bi)) {
          seenInTitle.add(bi);
          // Slight boost for meaningful 2-word topical phrases
          const biWeight = baseWeight * 1.35;
          const cur = scores.get(bi) ?? {
            weight: 0,
            playlistWeight: 0,
            historyWeight: 0,
          };
          cur.weight += biWeight;
          if (source === 'playlist') cur.playlistWeight += biWeight;
          else cur.historyWeight += biWeight;
          scores.set(bi, cur);
        }
      }
    }
  };

  for (const title of playlistTitles) {
    accumulate(title, 1.4, 'playlist');
  }
  for (const record of highEngagementHistory) {
    const ratioBoost = 0.8 + record.completionRatio * 0.6;
    accumulate(record.title, ratioBoost, 'history');
  }

  return Array.from(scores.entries())
    .map(([phrase, entry]) => ({
      phrase,
      source: (entry.playlistWeight >= entry.historyWeight
        ? 'playlist'
        : 'history') as 'playlist' | 'history',
      weight: entry.weight,
    }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, limit);
}

/**
 * Estimates age in days from ISO dates (`YYYY-MM-DD`) or YouTube relative strings
 * (`"3 days ago"`, `"2 weeks ago"`, `"5 months ago"`, `"1 year ago"`).
 */
function parseUploadedAgeDays(uploadedDate: string): number {
  const trimmed = uploadedDate.trim().toLowerCase();
  if (!trimmed) {
    return 180;
  }

  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed)) {
      return Math.max(0, (Date.now() - parsed) / 86_400_000);
    }
  }

  const relMatch = trimmed.match(
    /(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago/,
  );
  if (relMatch) {
    const num = Number.parseInt(relMatch[1], 10);
    const unit = relMatch[2];
    if (Number.isFinite(num)) {
      if (unit === 'second' || unit === 'minute' || unit === 'hour') return 0.5;
      if (unit === 'day') return num;
      if (unit === 'week') return num * 7;
      if (unit === 'month') return num * 30;
      if (unit === 'year') return num * 365;
    }
  }

  return 120;
}

function computeFreshnessScore(uploadedDate: string): number {
  const ageDays = parseUploadedAgeDays(uploadedDate);
  // Smooth hyperbola decay: today ~1.0, 1 week ~0.86, 1 month ~0.60, 6 months ~0.20, 1 year ~0.11
  return 1 / (1 + ageDays / 45);
}

function computeAffinityScore(
  candidate: CandidateEntry,
  selectedTopics: string[],
  keywords: RankedKeyword[],
): number {
  let score = 0;
  if (candidate.isSubscribedChannel) {
    score += 0.5;
  }

  const titleLower = candidate.video.title.toLowerCase();
  const topicMatched = selectedTopics.some((topic) =>
    titleLower.includes(topic.toLowerCase()),
  );
  if (topicMatched || candidate.reasonTag.startsWith('Topic:')) {
    score += 0.25;
  }

  const keywordMatched = keywords.some((kw) =>
    titleLower.includes(kw.phrase.toLowerCase()),
  );
  if (
    keywordMatched ||
    candidate.reasonTag.startsWith('Based on your')
  ) {
    score += 0.25;
  }

  if (score === 0) {
    score = 0.2;
  }
  return Math.min(1, score);
}

function isMutedCandidate(
  video: VideoSummary,
  mutedSignals: MutedSignalRecord[],
): boolean {
  const channelIdLower = video.channelId.toLowerCase();
  const channelNameLower = video.channelName.toLowerCase();
  const titleLower = video.title.toLowerCase();

  for (const signal of mutedSignals) {
    const val = signal.value.toLowerCase();
    if (!val) {
      continue;
    }
    if (signal.type === 'channel') {
      if (
        (channelIdLower && channelIdLower === val) ||
        channelNameLower === val ||
        (signal.label && channelNameLower === signal.label.toLowerCase())
      ) {
        return true;
      }
    } else if (signal.type === 'keyword') {
      if (titleLower.includes(val) || channelNameLower.includes(val)) {
        return true;
      }
    }
  }
  return false;
}

function interleaveByChannelDiversity(
  sorted: RecommendedVideo[],
  maxItems: number,
): RecommendedVideo[] {
  const remaining = [...sorted];
  const ordered: RecommendedVideo[] = [];

  while (remaining.length > 0 && ordered.length < maxItems) {
    const lastChannelKey =
      ordered.length > 0
        ? ordered[ordered.length - 1].channelId ||
          ordered[ordered.length - 1].channelName
        : null;

    let pickIdx = remaining.findIndex((item) => {
      const key = item.channelId || item.channelName;
      return !lastChannelKey || key !== lastChannelKey;
    });

    if (pickIdx === -1) {
      pickIdx = 0;
    }

    ordered.push(remaining[pickIdx]);
    remaining.splice(pickIdx, 1);
  }

  return ordered;
}

function filterValidCachedItems(
  items: RecommendedVideo[],
  watchedIds: Set<string>,
  mutedSignals: MutedSignalRecord[],
  selectedLanguages: string[],
): RecommendedVideo[] {
  const normSelected = selectedLanguages
    .map((l) => normalizeLanguageCode(l))
    .filter((l): l is string => l !== null);

  return items.filter((video) => {
    if (!video.isLive && video.durationSeconds <= 60) {
      return false;
    }
    if (watchedIds.has(video.id)) {
      return false;
    }
    if (isMutedCandidate(video, mutedSignals)) {
      return false;
    }
    if (normSelected.length > 0) {
      const resolvedLang =
        normalizeLanguageCode(video.detectedAudioLanguage) ??
        inferLanguageFromText(video.title, video.channelName);
      const tier = classifyLanguageMatch(resolvedLang, normSelected);
      if (tier === 'mismatch') {
        return false;
      }
    }
    return true;
  });
}

function buildSerendipityQuery(
  settings: SettingsRecord,
  keywords: RankedKeyword[],
): string {
  const serendipitySuffixes = [
    'deep dive',
    'documentary',
    'video essay',
    'explained',
  ];
  const suffix =
    serendipitySuffixes[
      Math.floor(Math.random() * serendipitySuffixes.length)
    ];

  if (settings.selectedTopics.length > 0) {
    const randomTopic =
      settings.selectedTopics[
        Math.floor(Math.random() * settings.selectedTopics.length)
      ];
    return `${randomTopic} ${suffix}`;
  }

  if (keywords.length > 0) {
    const kw = keywords[Math.floor(Math.random() * keywords.length)];
    return `${kw.phrase} ${suffix}`;
  }

  const countryName =
    COUNTRY_OPTIONS.find((c) => c.code === settings.contentCountry)?.name ?? '';
  return countryName
    ? `${countryName} documentary science technology`
    : 'science technology documentary';
}

export interface RecommendationsLoadResult {
  items: RecommendedVideo[];
  fromCache: boolean;
  generatedAt: number;
}

/**
 * Generates or loads a cached 24-video distraction-free batch using
 * 100% local IndexedDB signals and at most 5 upstream requests per refresh.
 */
export async function getOrGenerateRecommendations(options?: {
  forceRefresh?: boolean;
  signal?: AbortSignal;
}): Promise<RecommendationsLoadResult> {
  await ensureDatabaseInitialized();
  const forceRefresh = Boolean(options?.forceRefresh);
  const signal = options?.signal;

  const [
    settings,
    watchHistory,
    mutedSignals,
    subscriptions,
    playlistItems,
    cached,
  ] = await Promise.all([
    getSettings(),
    getWatchHistory(),
    getMutedSignals(),
    getSubscriptions(),
    db.playlistItems.toArray(),
    getRecommendationCache(),
  ]);

  const watchedIds = new Set(watchHistory.map((h) => h.videoId));

  const normLanguages = (settings.selectedLanguages ?? [])
    .map((l) => normalizeLanguageCode(l))
    .filter((l): l is string => l !== null);

  if (
    !forceRefresh &&
    cached &&
    cached.items.length > 0 &&
    Date.now() - cached.generatedAt < RECOMMENDATION_CACHE_TTL_MS
  ) {
    const cleanCached = filterValidCachedItems(
      cached.items,
      watchedIds,
      mutedSignals,
      normLanguages,
    ).slice(0, MAX_RECOMMENDED_FEED_SIZE);

    if (cleanCached.length > 0) {
      return {
        items: cleanCached,
        fromCache: true,
        generatedAt: cached.generatedAt,
      };
    }
  }

  const region = settings.contentCountry || 'US';
  const highEngagement = watchHistory.filter((h) => h.completionRatio >= 0.5);
  const playlistTitles = playlistItems.map((p) => p.title);
  const keywords = extractInterestKeywords(highEngagement, playlistTitles, 10);

  const subscribedIds = new Set(subscriptions.map((s) => s.channelId));

  // Build channel pool from subscriptions + high-completion watch history
  const channelPool = new Map<string, { channelId: string; isSubscribed: boolean }>();
  for (const sub of subscriptions) {
    if (sub.channelId) {
      channelPool.set(sub.channelId, {
        channelId: sub.channelId,
        isSubscribed: true,
      });
    }
  }
  for (const hist of highEngagement) {
    if (hist.channelId && !channelPool.has(hist.channelId)) {
      channelPool.set(hist.channelId, {
        channelId: hist.channelId,
        isSubscribed: subscribedIds.has(hist.channelId),
      });
    }
  }

  const sampledChannels = shuffleInPlace(Array.from(channelPool.values())).slice(
    0,
    2,
  );

  const tasks: Array<Promise<CandidateEntry[]>> = [];

  // 50% (max 2 queries) — Subscriptions & Favorite Channels
  for (const ch of sampledChannels) {
    tasks.push(
      getChannelFeed(ch.channelId, null, signal, region).then((feed) =>
        feed.videos.slice(0, 12).map((video) => ({
          video,
          reasonTag: ch.isSubscribed ? 'Subscribed' : 'From your history',
          isSubscribedChannel: ch.isSubscribed,
        })),
      ),
    );
  }

  // 30% (max 2 queries) — Topic & History/Playlist Relevance
  const topicPool = shuffleInPlace([...settings.selectedTopics]);
  if (topicPool.length > 0) {
    const pickedTopic = topicPool[0];
    const queryText = steerQueryForLanguages(
      pickedTopic,
      normLanguages,
      normLanguages.length > 0 && !normLanguages.includes('en'),
    );
    tasks.push(
      searchVideos(queryText, null, signal, region).then((page) =>
        page.items.slice(0, 12).map((video) => ({
          video,
          reasonTag: `Topic: ${pickedTopic}`,
          isSubscribedChannel: subscribedIds.has(video.channelId),
        })),
      ),
    );
  }

  if (keywords.length > 0) {
    const pickedKeyword =
      keywords[Math.floor(Math.random() * Math.min(keywords.length, 5))];
    const queryText = steerQueryForLanguages(
      pickedKeyword.phrase,
      normLanguages,
      false,
    );
    tasks.push(
      searchVideos(queryText, null, signal, region).then((page) =>
        page.items.slice(0, 12).map((video) => ({
          video,
          reasonTag:
            pickedKeyword.source === 'playlist'
              ? 'Based on your playlists'
              : 'Based on watch history',
          isSubscribedChannel: subscribedIds.has(video.channelId),
        })),
      ),
    );
  } else if (topicPool.length > 1) {
    const secondTopic = topicPool[1];
    const queryText = steerQueryForLanguages(
      secondTopic,
      normLanguages,
      true,
    );
    tasks.push(
      searchVideos(queryText, null, signal, region).then((page) =>
        page.items.slice(0, 12).map((video) => ({
          video,
          reasonTag: `Topic: ${secondTopic}`,
          isSubscribedChannel: subscribedIds.has(video.channelId),
        })),
      ),
    );
  }

  // 20% (1 query) — Controlled Serendipity
  const serendipityQuery = steerQueryForLanguages(
    buildSerendipityQuery(settings, keywords),
    normLanguages,
    true,
  );
  tasks.push(
    searchVideos(serendipityQuery, null, signal, region).then((page) =>
      page.items.slice(0, 12).map((video) => ({
        video,
        reasonTag: 'Explore',
        isSubscribedChannel: subscribedIds.has(video.channelId),
      })),
    ),
  );

  // If cold start (very few signals and < 2 tasks), add 1 broad evergreen query
  if (tasks.length < 2) {
    const coldTopic = steerQueryForLanguages(
      topicPool[0] || 'Technology Science History documentary',
      normLanguages,
      true,
    );
    tasks.push(
      searchVideos(coldTopic, null, signal, region).then((page) =>
        page.items.slice(0, 12).map((video) => ({
          video,
          reasonTag: topicPool[0] ? `Topic: ${topicPool[0]}` : 'Explore',
          isSubscribedChannel: subscribedIds.has(video.channelId),
        })),
      ),
    );
  }

  const settled = await Promise.allSettled(tasks.slice(0, 5));
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const allRejected =
    settled.length > 0 && settled.every((o) => o.status === 'rejected');
  if (allRejected) {
    const firstErr = settled.find((o) => o.status === 'rejected')?.reason;
    throw firstErr instanceof Error
      ? firstErr
      : new Error('Unable to fetch recommendations from server.');
  }

  const candidatesById = new Map<string, CandidateEntry>();

  for (const outcome of settled) {
    if (outcome.status !== 'fulfilled') {
      continue;
    }
    for (const candidate of outcome.value) {
      const { video } = candidate;
      if (!video.id) continue;
      if (!video.isLive && video.durationSeconds <= 60) continue;
      if (watchedIds.has(video.id)) continue;
      if (isMutedCandidate(video, mutedSignals)) continue;

      if (!candidatesById.has(video.id)) {
        candidatesById.set(video.id, candidate);
      }
    }
  }

  const candidateList = Array.from(candidatesById.values());
  const detectedLangMap =
    normLanguages.length > 0 && candidateList.length > 0
      ? await getVideosAudioLanguages(
          candidateList.slice(0, 48).map((c) => c.video.id),
          signal,
        )
      : {};

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const rankedEntries = candidateList.map((candidate) => {
    const serverLang = normalizeLanguageCode(
      detectedLangMap[candidate.video.id],
    );
    const textLang = inferLanguageFromText(
      candidate.video.title,
      candidate.video.channelName,
    );
    // Trust text hint if server returned null; also if title/channel explicitly declares
    // another regional language while server returned null, catch it.
    const resolvedLang = serverLang ?? textLang;
    const tier = classifyLanguageMatch(resolvedLang, normLanguages);

    const affinity = computeAffinityScore(
      candidate,
      settings.selectedTopics,
      keywords,
    );
    const freshness = computeFreshnessScore(candidate.video.uploadedDate);
    const jitter = Math.random();
    const langBoost = tier === 'exact' ? 0.35 : tier === 'close' ? 0.15 : 0;
    const score =
      0.4 * affinity + 0.35 * freshness + 0.25 * jitter + langBoost;

    return {
      tier,
      item: {
        ...candidate.video,
        reasonTag: candidate.reasonTag,
        score,
        detectedAudioLanguage: resolvedLang,
      } satisfies RecommendedVideo,
    };
  });

  const nonMismatch = rankedEntries.filter((e) => e.tier !== 'mismatch');
  const poolToSort =
    normLanguages.length === 0
      ? rankedEntries
      : nonMismatch.length >= 4
        ? nonMismatch
        : rankedEntries;

  const tierPriority: Record<LanguageMatchTier, number> = {
    exact: 3,
    close: 2,
    unknown: 1,
    mismatch: 0,
  };

  const scored: RecommendedVideo[] = poolToSort
    .sort((a, b) => {
      if (normLanguages.length > 0) {
        const tierDiff = tierPriority[b.tier] - tierPriority[a.tier];
        if (tierDiff !== 0) {
          return tierDiff;
        }
      }
      return b.item.score - a.item.score;
    })
    .map((e) => e.item);

  const diversified = interleaveByChannelDiversity(
    scored,
    MAX_RECOMMENDED_FEED_SIZE,
  );

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  if (diversified.length > 0) {
    const saved = await saveRecommendationCache(diversified);
    return {
      items: saved.items,
      fromCache: false,
      generatedAt: saved.generatedAt,
    };
  }

  return {
    items: [],
    fromCache: false,
    generatedAt: Date.now(),
  };
}

export async function loadMoreRecommendations(
  existingItems: RecommendedVideo[],
  signal?: AbortSignal,
): Promise<RecommendedVideo[]> {
  await ensureDatabaseInitialized();
  const [settings, watchHistory, mutedSignals, subscriptions, playlistItems] =
    await Promise.all([
      getSettings(),
      getWatchHistory(),
      getMutedSignals(),
      getSubscriptions(),
      db.playlistItems.toArray(),
    ]);

  const region = settings.contentCountry || 'US';
  const watchedIds = new Set(watchHistory.map((h) => h.videoId));
  const existingIds = new Set(existingItems.map((v) => v.id));
  const subscribedIds = new Set(subscriptions.map((s) => s.channelId));
  const highEngagement = watchHistory.filter((h) => h.completionRatio >= 0.5);
  const keywords = extractInterestKeywords(
    highEngagement,
    playlistItems.map((p) => p.title),
    10,
  );

  const normLanguages = (settings.selectedLanguages ?? [])
    .map((l) => normalizeLanguageCode(l))
    .filter((l): l is string => l !== null);

  const queries: Array<{ query: string; tag: string }> = [];
  if (settings.selectedTopics.length > 0) {
    const topic =
      settings.selectedTopics[
        Math.floor(Math.random() * settings.selectedTopics.length)
      ];
    const modifiers = ['deep dive', 'explained', 'analysis', 'documentary'];
    const mod = modifiers[Math.floor(Math.random() * modifiers.length)];
    queries.push({
      query: steerQueryForLanguages(`${topic} ${mod}`, normLanguages, true),
      tag: `Topic: ${topic}`,
    });
  }
  if (keywords.length > 0) {
    const kw = keywords[Math.floor(Math.random() * Math.min(keywords.length, 6))];
    queries.push({
      query: steerQueryForLanguages(kw.phrase, normLanguages, false),
      tag:
        kw.source === 'playlist'
          ? 'Based on your playlists'
          : 'Based on watch history',
    });
  }
  if (queries.length < 2) {
    queries.push({
      query: steerQueryForLanguages(
        buildSerendipityQuery(settings, keywords),
        normLanguages,
        true,
      ),
      tag: 'Explore',
    });
  }

  const settled = await Promise.allSettled(
    queries.slice(0, 2).map((q) =>
      searchVideos(q.query, null, signal, region).then((page) =>
        page.items.map((video) => ({
          video,
          reasonTag: q.tag,
          isSubscribedChannel: subscribedIds.has(video.channelId),
        })),
      ),
    ),
  );

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const additionsById = new Map<string, CandidateEntry>();
  for (const outcome of settled) {
    if (outcome.status !== 'fulfilled') continue;
    for (const candidate of outcome.value) {
      const { video } = candidate;
      if (!video.id) continue;
      if (!video.isLive && video.durationSeconds <= 60) continue;
      if (existingIds.has(video.id) || watchedIds.has(video.id)) continue;
      if (isMutedCandidate(video, mutedSignals)) continue;
      if (!additionsById.has(video.id)) {
        additionsById.set(video.id, candidate);
      }
    }
  }

  const additionList = Array.from(additionsById.values());
  const detectedLangMap =
    normLanguages.length > 0 && additionList.length > 0
      ? await getVideosAudioLanguages(
          additionList.slice(0, 30).map((c) => c.video.id),
          signal,
        )
      : {};

  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const rankedAdditions = additionList.map((candidate) => {
    const serverLang = normalizeLanguageCode(
      detectedLangMap[candidate.video.id],
    );
    const textLang = inferLanguageFromText(
      candidate.video.title,
      candidate.video.channelName,
    );
    const resolvedLang = serverLang ?? textLang;
    const tier = classifyLanguageMatch(resolvedLang, normLanguages);
    const affinity = computeAffinityScore(
      candidate,
      settings.selectedTopics,
      keywords,
    );
    const freshness = computeFreshnessScore(candidate.video.uploadedDate);
    const jitter = Math.random();
    const langBoost = tier === 'exact' ? 0.35 : tier === 'close' ? 0.15 : 0;
    return {
      tier,
      item: {
        ...candidate.video,
        reasonTag: candidate.reasonTag,
        score: 0.4 * affinity + 0.35 * freshness + 0.25 * jitter + langBoost,
        detectedAudioLanguage: resolvedLang,
      } satisfies RecommendedVideo,
    };
  });

  const nonMismatchAdditions = rankedAdditions.filter(
    (e) => e.tier !== 'mismatch',
  );
  const filteredAdditions =
    normLanguages.length === 0
      ? rankedAdditions
      : nonMismatchAdditions.length > 0
        ? nonMismatchAdditions
        : rankedAdditions;

  const tierPriority: Record<LanguageMatchTier, number> = {
    exact: 3,
    close: 2,
    unknown: 1,
    mismatch: 0,
  };

  const scored = filteredAdditions
    .sort((a, b) => {
      if (normLanguages.length > 0) {
        const tierDiff = tierPriority[b.tier] - tierPriority[a.tier];
        if (tierDiff !== 0) {
          return tierDiff;
        }
      }
      return b.item.score - a.item.score;
    })
    .map((e) => e.item);

  const nextBatch = interleaveByChannelDiversity(scored, 12);
  if (nextBatch.length === 0) {
    return existingItems;
  }

  const merged = [...existingItems, ...nextBatch];
  await saveRecommendationCache(merged);
  return merged;
}

export async function hideChannelFromRecommendations(
  video: Pick<VideoSummary, 'channelId' | 'channelName'>,
): Promise<RecommendedVideo[]> {
  const channelKey = video.channelId || video.channelName;
  if (channelKey) {
    await addMutedSignal('channel', channelKey, video.channelName);
  }

  const cached = await getRecommendationCache();
  if (!cached) {
    return [];
  }

  const filtered = cached.items.filter((item) => {
    if (video.channelId && item.channelId === video.channelId) {
      return false;
    }
    if (
      video.channelName &&
      item.channelName.toLowerCase() === video.channelName.toLowerCase()
    ) {
      return false;
    }
    return true;
  });

  await saveRecommendationCache(filtered);
  return filtered;
}
