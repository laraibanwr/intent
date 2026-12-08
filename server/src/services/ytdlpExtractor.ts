import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import {
  access,
  chmod,
  copyFile,
  mkdtemp,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type {
  PipedAudioStream,
  PipedSubtitle,
  PipedVideoStream,
} from './youtubeService.ts';

const execFileAsync = promisify(execFile);

const VIDEO_ID_PATTERN = /^[a-zA-Z0-9_-]{6,20}$/;
const YTDLP_TIMEOUT_MS = 25_000;
const YTDLP_MAX_BUFFER_BYTES = 32 * 1024 * 1024;
const VERCEL_YTDLP_PATH = '/tmp/yt-dlp_linux';
const VERCEL_YTDLP_URL =
  'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux';

let vercelYtdlpDownload: Promise<void> | undefined;

async function prepareVercelYtdlp(): Promise<void> {
  try {
    await access(VERCEL_YTDLP_PATH, constants.X_OK);
    return;
  } catch (error) {
    if (!isRecord(error) || (error.code !== 'ENOENT' && error.code !== 'EACCES')) {
      throw error;
    }
  }

  const response = await fetch(VERCEL_YTDLP_URL, {
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error(`yt-dlp download failed with HTTP ${response.status}`);
  }

  const temporaryDirectory = await mkdtemp('/tmp/intent-ytdlp-download-');
  try {
    const temporaryBinary = join(temporaryDirectory, 'yt-dlp_linux');
    await writeFile(temporaryBinary, Buffer.from(await response.arrayBuffer()));
    await chmod(temporaryBinary, 0o755);
    await rename(temporaryBinary, VERCEL_YTDLP_PATH);
  } finally {
    await rm(temporaryDirectory, { recursive: true, force: true });
  }
}

async function resolveYtdlpExecutable(): Promise<string> {
  if (!process.env.VERCEL) {
    return 'yt-dlp';
  }

  vercelYtdlpDownload ??= prepareVercelYtdlp().finally(() => {
    vercelYtdlpDownload = undefined;
  });
  await vercelYtdlpDownload;
  return VERCEL_YTDLP_PATH;
}

interface RawYtdlpFormat {
  format_id?: unknown;
  format_note?: unknown;
  ext?: unknown;
  protocol?: unknown;
  url?: unknown;
  manifest_url?: unknown;
  vcodec?: unknown;
  acodec?: unknown;
  width?: unknown;
  height?: unknown;
  fps?: unknown;
  tbr?: unknown;
  abr?: unknown;
  vbr?: unknown;
  language?: unknown;
  language_preference?: unknown;
}

interface RawYtdlpSubtitleTrack {
  ext?: unknown;
  url?: unknown;
  name?: unknown;
}

interface RawYtdlpInfo {
  id?: unknown;
  title?: unknown;
  description?: unknown;
  thumbnail?: unknown;
  channel?: unknown;
  uploader?: unknown;
  channel_id?: unknown;
  uploader_id?: unknown;
  channel_is_verified?: unknown;
  channel_follower_count?: unknown;
  upload_date?: unknown;
  view_count?: unknown;
  like_count?: unknown;
  duration?: unknown;
  is_live?: unknown;
  language?: unknown;
  manifest_url?: unknown;
  formats?: unknown;
  subtitles?: unknown;
  automatic_captions?: unknown;
}

export interface HlsVideoVariant {
  formatId: string;
  url: string;
  width: number;
  height: number;
  normalizedHeight: number;
  fps: number;
  vcodec: string;
  bandwidth: number;
}

export interface HlsAudioVariant {
  formatId: string;
  url: string;
  acodec: string;
  language: string;
  name: string;
  bandwidth: number;
}

export interface ExtractedVideoData {
  title: string;
  description: string;
  thumbnailUrl: string;
  uploader: string;
  uploaderUrl: string;
  uploaderVerified: boolean;
  subscriberCount?: number;
  uploadDate: string;
  views: number;
  likes: number;
  duration: number;
  livestream: boolean;
  liveMasterManifestUrl: string | null;
  hlsAudio: HlsAudioVariant | null;
  hlsVideos: HlsVideoVariant[];
  rawVideoStreams: PipedVideoStream[];
  rawAudioStreams: PipedAudioStream[];
  rawSubtitles: PipedSubtitle[];
}

export interface YtdlpExtractOptions {
  potProviderUrl: string | null;
  youtubeCookie: string | undefined;
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeHeightBucket(width: number, height: number): number {
  const effective = Math.max(
    height,
    width > 0 ? Math.round((width * 9) / 16) : 0,
  );
  if (effective >= 1000) return 1080;
  if (effective >= 680) return 720;
  if (effective >= 450) return 480;
  if (effective >= 340) return 360;
  if (effective >= 220) return 240;
  return 144;
}

function formatUploadDate(rawDate: string): string {
  if (/^\d{8}$/.test(rawDate)) {
    return `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`;
  }
  return rawDate;
}

function isDubbedFormat(fmt: RawYtdlpFormat): boolean {
  const note = asString(fmt.format_note);
  if (/dubbed/i.test(note)) {
    return true;
  }
  const url = asString(fmt.url);
  if (url) {
    try {
      if (decodeURIComponent(url).toLowerCase().includes('acont=dubbed')) {
        return true;
      }
    } catch {
      const lower = url.toLowerCase();
      if (lower.includes('acont%3ddubbed') || lower.includes('acont=dubbed')) {
        return true;
      }
    }
  }
  return false;
}

function isExplicitOriginalFormat(fmt: RawYtdlpFormat): boolean {
  const note = asString(fmt.format_note);
  const langPref = asNumber(fmt.language_preference, -999);
  if (/original|default/i.test(note) || langPref > 0) {
    return true;
  }
  const url = asString(fmt.url);
  if (url) {
    try {
      if (decodeURIComponent(url).toLowerCase().includes('acont=original')) {
        return true;
      }
    } catch {
      const lower = url.toLowerCase();
      if (lower.includes('acont%3doriginal') || lower.includes('acont=original')) {
        return true;
      }
    }
  }
  return false;
}

function filterOriginalAudioOnly(
  candidates: RawYtdlpFormat[],
  videoLanguage: string,
): RawYtdlpFormat[] {
  const nonDubbed = candidates.filter((fmt) => !isDubbedFormat(fmt));
  const pool = nonDubbed.length > 0 ? nonDubbed : candidates;

  const explicitOriginals = pool.filter(isExplicitOriginalFormat);
  if (explicitOriginals.length > 0) {
    return explicitOriginals;
  }

  const baseVideoLang = videoLanguage.toLowerCase().split('-')[0];
  if (baseVideoLang) {
    const langMatched = pool.filter((fmt) => {
      const lang = asString(fmt.language).toLowerCase().split('-')[0];
      return !lang || lang === baseVideoLang;
    });
    if (langMatched.length > 0) {
      return langMatched;
    }
  }

  return pool;
}

function scoreHlsAudioFormat(
  fmt: RawYtdlpFormat,
  videoLanguage: string,
): number {
  const note = asString(fmt.format_note);
  const lang = asString(fmt.language);
  const formatId = asString(fmt.format_id);
  const langPref = asNumber(fmt.language_preference, -999);
  const tbr = asNumber(fmt.tbr, asNumber(fmt.abr, 0));

  let score = 0;
  if (!isDubbedFormat(fmt)) {
    score += 1000;
  } else {
    score -= 1000;
  }

  if (isExplicitOriginalFormat(fmt)) {
    score += 500 + Math.max(0, langPref);
  }

  if (
    videoLanguage &&
    lang &&
    lang.toLowerCase().startsWith(videoLanguage.toLowerCase().split('-')[0])
  ) {
    score += 200;
  }

  if (formatId.startsWith('234')) {
    score += 120;
  } else if (formatId.startsWith('233')) {
    score += 60;
  }

  if (!formatId.includes('drc') && !/\bdrc\b/i.test(note)) {
    score += 20;
  }

  return score + tbr / 1000;
}

function scoreDirectAudioFormat(
  fmt: RawYtdlpFormat,
  videoLanguage: string,
): number {
  const note = asString(fmt.format_note);
  const lang = asString(fmt.language);
  const ext = asString(fmt.ext).toLowerCase();
  const formatId = asString(fmt.format_id);
  const langPref = asNumber(fmt.language_preference, -999);
  const abr = asNumber(fmt.abr, asNumber(fmt.tbr, 0));

  let score = 0;
  if (!isDubbedFormat(fmt)) {
    score += 1000;
  } else {
    score -= 1000;
  }
  if (isExplicitOriginalFormat(fmt)) {
    score += 500 + Math.max(0, langPref);
  }
  if (
    videoLanguage &&
    lang &&
    lang.toLowerCase().startsWith(videoLanguage.toLowerCase().split('-')[0])
  ) {
    score += 200;
  }
  if (ext === 'm4a' || formatId.startsWith('140') || formatId.startsWith('139')) {
    score += 100;
  }
  if (!formatId.includes('drc') && !/\bdrc\b/i.test(note)) {
    score += 20;
  }
  return score + abr / 1000;
}

function extractSubtitles(
  info: RawYtdlpInfo,
  videoLanguage: string,
): PipedSubtitle[] {
  const results: PipedSubtitle[] = [];
  const seenKeys = new Set<string>();

  const collectGroup = (group: unknown, autoGenerated: boolean): void => {
    if (!isRecord(group)) {
      return;
    }

    const keys = Object.keys(group);
    const baseVideoLang = videoLanguage.toLowerCase().split('-')[0];
    // Keep all manual subtitles; for auto-captions keep original, English, or top entries
    const filteredKeys = autoGenerated
      ? keys.filter((k) => {
          const lower = k.toLowerCase();
          return (
            lower === 'en' ||
            lower.startsWith('en-') ||
            (baseVideoLang.length > 0 && lower.startsWith(baseVideoLang))
          );
        })
      : keys;

    for (const langCode of filteredKeys) {
      const dedupeKey = `${langCode}:${autoGenerated ? 'asr' : 'manual'}`;
      if (seenKeys.has(dedupeKey)) {
        continue;
      }
      const tracks = group[langCode];
      if (!Array.isArray(tracks)) {
        continue;
      }
      const vttTrack = tracks.find(
        (t): t is RawYtdlpSubtitleTrack =>
          isRecord(t) &&
          asString(t.ext).toLowerCase() === 'vtt' &&
          typeof t.url === 'string' &&
          t.url.length > 0,
      );
      if (!vttTrack) {
        continue;
      }
      seenKeys.add(dedupeKey);
      results.push({
        url: asString(vttTrack.url),
        code: langCode,
        name: asString(vttTrack.name, langCode),
        autoGenerated,
        mimeType: 'text/vtt',
      });
    }
  };

  collectGroup(info.subtitles, false);
  collectGroup(info.automatic_captions, true);
  return results;
}

export async function extractVideoWithYtdlp(
  videoId: string,
  options: YtdlpExtractOptions,
): Promise<ExtractedVideoData> {
  if (!VIDEO_ID_PATTERN.test(videoId)) {
    throw new Error('Invalid YouTube video identifier.');
  }

  const args: string[] = [
    '-J',
    '--ignore-config',
    '--no-cache-dir',
    '--skip-download',
    '--no-playlist',
    '--no-warnings',
    '--no-check-formats',
    '--js-runtimes',
    `node:${process.execPath}`,
  ];

  if (options.potProviderUrl) {
    args.push(
      '--extractor-args',
      `youtubepot-bgutilhttp:base_url=${options.potProviderUrl}`,
    );
  }

  let temporaryDirectory: string | undefined;
  let stdout: string;
  try {
    const executable = await resolveYtdlpExecutable();
    if (options.youtubeCookie?.endsWith('.txt')) {
      // yt-dlp saves the updated cookie jar back to the supplied path.
      temporaryDirectory = await mkdtemp(join(tmpdir(), 'intent-ytdlp-'));
      const cookiePath = join(temporaryDirectory, 'cookies.txt');
      await copyFile(options.youtubeCookie, cookiePath);
      args.push('--cookies', cookiePath);
    } else if (options.youtubeCookie) {
      args.push('--add-header', `Cookie:${options.youtubeCookie}`);
    }

    args.push('--', `https://www.youtube.com/watch?v=${videoId}`);
    const result = await execFileAsync(executable, args, {
      timeout: YTDLP_TIMEOUT_MS,
      maxBuffer: YTDLP_MAX_BUFFER_BYTES,
      encoding: 'utf8',
    });
    stdout = result.stdout;
  } catch (err: unknown) {
    const detail =
      isRecord(err) && typeof err.stderr === 'string' && err.stderr.trim()
        ? err.stderr.trim().split('\n').pop()
        : err instanceof Error
          ? err.message
          : 'yt-dlp execution failed.';
    throw new Error(detail || 'Failed to extract video streams.');
  } finally {
    if (temporaryDirectory) {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  }

  const parsed: unknown = JSON.parse(stdout);
  if (!isRecord(parsed)) {
    throw new Error('Invalid metadata payload returned by yt-dlp.');
  }
  const info = parsed as RawYtdlpInfo;
  const formats: RawYtdlpFormat[] = Array.isArray(info.formats)
    ? info.formats.filter((f): f is RawYtdlpFormat => isRecord(f))
    : [];

  const videoLanguage = asString(info.language);
  const isLive = Boolean(info.is_live);

  // Select best original HLS audio track (m3u8_native, audio-only, strictly non-dubbed)
  const hlsAudioRaw = formats.filter((f) => {
    const protocol = asString(f.protocol);
    const vcodec = asString(f.vcodec, 'none');
    return (
      protocol === 'm3u8_native' &&
      vcodec === 'none' &&
      typeof f.url === 'string' &&
      f.url.length > 0
    );
  });
  const hlsAudioCandidates = filterOriginalAudioOnly(hlsAudioRaw, videoLanguage);

  hlsAudioCandidates.sort(
    (a, b) =>
      scoreHlsAudioFormat(b, videoLanguage) -
      scoreHlsAudioFormat(a, videoLanguage),
  );

  const pickedAudio = hlsAudioCandidates[0];
  const hlsAudio: HlsAudioVariant | null = pickedAudio
    ? {
        formatId: asString(pickedAudio.format_id),
        url: asString(pickedAudio.url),
        acodec:
          asString(pickedAudio.acodec) && asString(pickedAudio.acodec) !== 'none'
            ? asString(pickedAudio.acodec)
            : 'mp4a.40.2',
        language: asString(pickedAudio.language, videoLanguage || 'und'),
        name:
          asString(pickedAudio.format_note) ||
          asString(pickedAudio.language) ||
          'Original',
        bandwidth: Math.round(
          asNumber(
            pickedAudio.tbr,
            asString(pickedAudio.format_id).startsWith('234') ? 128 : 48,
          ) * 1000,
        ),
      }
    : null;

  // Select H.264 (avc1) HLS video variants, deduplicated by quality bucket
  const hlsVideoByBucket = new Map<number, HlsVideoVariant>();
  for (const fmt of formats) {
    if (asString(fmt.protocol) !== 'm3u8_native') {
      continue;
    }
    const vcodec = asString(fmt.vcodec, 'none');
    if (vcodec === 'none' || !vcodec.toLowerCase().startsWith('avc1')) {
      continue;
    }
    const url = asString(fmt.url);
    if (!url) {
      continue;
    }
    const width = asNumber(fmt.width);
    const height = asNumber(fmt.height);
    if (height <= 0) {
      continue;
    }
    const normalizedHeight = normalizeHeightBucket(width, height);
    const fps = asNumber(fmt.fps, 30);
    const tbr = asNumber(fmt.tbr, normalizedHeight * 4);
    const variant: HlsVideoVariant = {
      formatId: asString(fmt.format_id),
      url,
      width: width > 0 ? width : Math.round((normalizedHeight * 16) / 9),
      height,
      normalizedHeight,
      fps,
      vcodec,
      bandwidth: Math.round(tbr * 1000),
    };

    const existing = hlsVideoByBucket.get(normalizedHeight);
    if (
      !existing ||
      variant.fps > existing.fps ||
      (variant.fps === existing.fps && variant.bandwidth > existing.bandwidth)
    ) {
      hlsVideoByBucket.set(normalizedHeight, variant);
    }
  }

  const hlsVideos = Array.from(hlsVideoByBucket.values()).sort(
    (a, b) => a.normalizedHeight - b.normalizedHeight,
  );

  // Also collect direct HTTPS fallback streams (progressive muxed + direct adaptive)
  const rawVideoStreams: PipedVideoStream[] = [];
  const rawAudioFormats: RawYtdlpFormat[] = [];

  for (const fmt of formats) {
    const protocol = asString(fmt.protocol);
    if (protocol !== 'https') {
      continue;
    }
    const url = asString(fmt.url);
    if (!url) {
      continue;
    }
    const vcodec = asString(fmt.vcodec, 'none');
    const acodec = asString(fmt.acodec, 'none');
    const ext = asString(fmt.ext).toLowerCase();
    const tbr = asNumber(fmt.tbr, 0);

    if (vcodec !== 'none' && acodec !== 'none') {
      const width = asNumber(fmt.width);
      const height = asNumber(fmt.height);
      const norm = normalizeHeightBucket(width, height);
      rawVideoStreams.push({
        url,
        quality: `${norm}p`,
        format: ext === 'mp4' ? 'MPEG_4' : ext.toUpperCase(),
        mimeType: `video/mp4; codecs="${vcodec}, ${acodec}"`,
        videoOnly: false,
        bitrate: Math.round(tbr * 1000),
        width: width || undefined,
        height: norm,
      });
    } else if (vcodec !== 'none' && vcodec.toLowerCase().startsWith('avc1')) {
      const width = asNumber(fmt.width);
      const height = asNumber(fmt.height);
      const norm = normalizeHeightBucket(width, height);
      rawVideoStreams.push({
        url,
        quality: `${norm}p`,
        format: 'MPEG_4',
        mimeType: `video/mp4; codecs="${vcodec}"`,
        videoOnly: true,
        bitrate: Math.round(asNumber(fmt.vbr, tbr) * 1000),
        width: width || undefined,
        height: norm,
      });
    } else if (vcodec === 'none' && acodec !== 'none') {
      rawAudioFormats.push(fmt);
    }
  }

  // Strictly keep only original-language direct audio tracks (no dubbed tracks, no switching)
  const originalAudioFormats = filterOriginalAudioOnly(
    rawAudioFormats,
    videoLanguage,
  );
  originalAudioFormats.sort(
    (a, b) =>
      scoreDirectAudioFormat(b, videoLanguage) -
      scoreDirectAudioFormat(a, videoLanguage),
  );
  const topOriginalAudios = originalAudioFormats.slice(0, 3);
  const rawAudioStreams: PipedAudioStream[] = topOriginalAudios.map((fmt) => {
    const ext = asString(fmt.ext).toLowerCase();
    const acodec = asString(fmt.acodec);
    const isM4a = ext === 'm4a' || acodec.startsWith('mp4a');
    const tbr = asNumber(fmt.tbr, 0);
    return {
      url: asString(fmt.url),
      format: isM4a ? 'M4A' : 'WEBM',
      mimeType: `${isM4a ? 'audio/mp4' : 'audio/webm'}; codecs="${acodec}"`,
      bitrate: Math.round(asNumber(fmt.abr, tbr) * 1000),
    };
  });

  const liveMasterManifestUrl =
    isLive
      ? asString(
          formats.find((f) => typeof f.manifest_url === 'string')?.manifest_url ??
            info.manifest_url,
        ) || null
      : null;

  const channelName =
    asString(info.channel) || asString(info.uploader) || 'Unknown Channel';
  const channelId = asString(info.channel_id) || asString(info.uploader_id);
  const followerCount = asNumber(info.channel_follower_count, -1);

  return {
    title: asString(info.title, 'Untitled Video'),
    description: asString(info.description),
    thumbnailUrl: asString(info.thumbnail),
    uploader: channelName,
    uploaderUrl: channelId ? `/channel/${channelId}` : '',
    uploaderVerified: Boolean(info.channel_is_verified),
    subscriberCount: followerCount >= 0 ? followerCount : undefined,
    uploadDate: formatUploadDate(asString(info.upload_date)),
    views: asNumber(info.view_count, 0),
    likes: asNumber(info.like_count, 0),
    duration: isLive ? -1 : asNumber(info.duration, 0),
    livestream: isLive,
    liveMasterManifestUrl,
    hlsAudio,
    hlsVideos,
    rawVideoStreams,
    rawAudioStreams,
    rawSubtitles: extractSubtitles(info, videoLanguage),
  };
}
