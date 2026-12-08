export interface ServerConfig {
  port: number;
  host: string;
  corsOrigins: '*' | ReadonlySet<string>;
  publicBaseUrl: string | null;
  potProviderUrl: string | null;
  youtubeCookie: string | undefined;
  searchCacheTtlMs: number;
  streamCacheTtlMs: number;
  channelCacheTtlMs: number;
  commentsCacheTtlMs: number;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function loadConfig(): ServerConfig {
  const publicBase = process.env.PUBLIC_BASE_URL?.trim().replace(/\/+$/, '');
  const potProvider = process.env.POT_PROVIDER_URL?.trim().replace(/\/+$/, '');
  const cookie = process.env.YOUTUBE_COOKIE?.trim();
  const corsOrigin = process.env.CORS_ORIGIN?.trim() || '*';
  const corsOrigins =
    corsOrigin === '*'
      ? '*'
      : new Set(
          corsOrigin.split(',')
            .map((origin) => origin.trim().replace(/\/+$/, ''))
            .filter(Boolean),
        );

  return {
    port: parsePositiveInt(process.env.PORT, 3001),
    host: process.env.HOST?.trim() || '0.0.0.0',
    corsOrigins,
    publicBaseUrl: publicBase || null,
    potProviderUrl: potProvider || null,
    youtubeCookie: cookie || undefined,
    searchCacheTtlMs: parsePositiveInt(
      process.env.SEARCH_CACHE_TTL_MS,
      120_000,
    ),
    streamCacheTtlMs: parsePositiveInt(
      process.env.STREAM_CACHE_TTL_MS,
      900_000,
    ),
    channelCacheTtlMs: parsePositiveInt(
      process.env.CHANNEL_CACHE_TTL_MS,
      180_000,
    ),
    commentsCacheTtlMs: parsePositiveInt(
      process.env.COMMENTS_CACHE_TTL_MS,
      120_000,
    ),
  };
}
