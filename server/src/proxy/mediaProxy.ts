import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { TtlCache } from '../lib/cache.ts';

const ALLOWED_MEDIA_HOST_SUFFIXES = [
  '.googlevideo.com',
  '.ytimg.com',
  '.ggpht.com',
];

const ALLOWED_EXACT_TIMEDTEXT_HOSTS = new Set([
  'www.youtube.com',
  'youtube.com',
]);

// YouTube IOS googlevideo URLs return 403 for unbounded/missing Range headers,
// and audio/smaller streams cap single Range requests around 256 KiB.
const VIDEO_CHUNK_BYTES = 1024 * 1024; // 1 MiB
const AUDIO_CHUNK_BYTES = 256 * 1024; // 256 KiB
const smallerRangeCache = new TtlCache<boolean>(5 * 60 * 1000, 256);

function getChunkSizeForUrl(targetUrl: string): number {
  if (smallerRangeCache.get(targetUrl)) return AUDIO_CHUNK_BYTES;
  try {
    const mime = new URL(targetUrl).searchParams.get('mime') ?? '';
    if (mime.startsWith('audio/')) {
      return AUDIO_CHUNK_BYTES;
    }
  } catch {
    // ignore
  }
  return VIDEO_CHUNK_BYTES;
}

const UPSTREAM_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function isAllowedUpstreamMediaUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  if (ALLOWED_MEDIA_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return true;
  }

  if (
    ALLOWED_EXACT_TIMEDTEXT_HOSTS.has(host) &&
    parsed.pathname === '/api/timedtext'
  ) {
    return true;
  }

  return false;
}

function needsBoundedRangeSplit(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (!parsed.hostname.toLowerCase().endsWith('.googlevideo.com')) {
      return false;
    }
    // HLS playlists and TS/fMP4 segment URLs must stream directly without byte-range rewriting
    const pathLower = parsed.pathname.toLowerCase();
    if (
      pathLower.includes('/file/seg.') ||
      pathLower.includes('/playlist/') ||
      pathLower.endsWith('.m3u8') ||
      pathLower.endsWith('.ts')
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

interface ParsedByteRange {
  start: number;
  end: number | null;
}

function parseRangeHeader(header: string | undefined): ParsedByteRange | null {
  if (!header) {
    return null;
  }
  const match = header.trim().match(/^bytes=(\d+)-(\d*)$/i);
  if (!match) {
    return null;
  }
  const start = Number.parseInt(match[1], 10);
  if (!Number.isFinite(start) || start < 0) {
    return null;
  }
  if (!match[2]) {
    return { start, end: null };
  }
  const end = Number.parseInt(match[2], 10);
  if (!Number.isFinite(end) || end < start) {
    return null;
  }
  return { start, end };
}

function parseContentRangeTotal(header: string | null): number | null {
  if (!header) {
    return null;
  }
  const match = header.match(/bytes\s+\d+-\d+\/(\d+)/i);
  if (!match) {
    return null;
  }
  const total = Number.parseInt(match[1], 10);
  return Number.isFinite(total) && total > 0 ? total : null;
}

function buildCorsHeaders(corsOrigin: string): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': corsOrigin,
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Range, Content-Type',
    'Access-Control-Expose-Headers':
      'Content-Length, Content-Range, Accept-Ranges, Content-Type',
    'Cross-Origin-Resource-Policy': 'cross-origin',
  };
}

const FORWARDED_UPSTREAM_HEADERS = [
  'content-type',
  'content-length',
  'content-range',
  'accept-ranges',
  'cache-control',
  'etag',
  'last-modified',
] as const;

async function handleBoundedRangeGoogleVideo(
  req: IncomingMessage,
  res: ServerResponse,
  targetUrl: string,
  corsOrigin: string,
  signal: AbortSignal,
): Promise<void> {
  const maxChunkBytes = getChunkSizeForUrl(targetUrl);
  const clientRange = parseRangeHeader(
    typeof req.headers.range === 'string' ? req.headers.range : undefined,
  );

  // Case 1: Client sent a Range header (e.g. "bytes=0-" or "bytes=0-1023")
  if (clientRange) {
    const chunkEnd =
      clientRange.end !== null
        ? Math.min(clientRange.end, clientRange.start + maxChunkBytes - 1)
        : clientRange.start + maxChunkBytes - 1;

    let upstreamRes = await fetch(targetUrl, {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: {
        Range: `bytes=${clientRange.start}-${chunkEnd}`,
        'User-Agent': UPSTREAM_USER_AGENT,
      },
      signal,
    });

    // If upstream rejects a larger chunk with 403, automatically fall back to 256 KiB
    if (
      upstreamRes.status === 403 &&
      chunkEnd - clientRange.start + 1 > AUDIO_CHUNK_BYTES
    ) {
      await upstreamRes.body?.cancel();
      const safeEnd = clientRange.start + AUDIO_CHUNK_BYTES - 1;
      upstreamRes = await fetch(targetUrl, {
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        headers: {
          Range: `bytes=${clientRange.start}-${safeEnd}`,
          'User-Agent': UPSTREAM_USER_AGENT,
        },
        signal,
      });
      if (upstreamRes.ok) smallerRangeCache.set(targetUrl, true);
    }

    const headers: Record<string, string> = {
      ...buildCorsHeaders(corsOrigin),
      'accept-ranges': 'bytes',
    };
    for (const name of FORWARDED_UPSTREAM_HEADERS) {
      const value = upstreamRes.headers.get(name);
      if (value) {
        headers[name] = value;
      }
    }

    res.writeHead(upstreamRes.status, headers);
    if (req.method === 'HEAD' || !upstreamRes.body) {
      await upstreamRes.body?.cancel();
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(
      upstreamRes.body as Parameters<typeof Readable.fromWeb>[0],
    );
    await pipeline(nodeStream, res);
    return;
  }

  // Case 2: Client sent GET/HEAD with NO Range header -> fetch chunk 0 to get total size,
  // respond 200 OK with Content-Length, and stream chunk-by-chunk seamlessly.
  let chunkBytes = maxChunkBytes;
  const firstEnd = chunkBytes - 1;
  let firstRes = await fetch(targetUrl, {
    method: 'GET',
    headers: {
      Range: `bytes=0-${firstEnd}`,
      'User-Agent': UPSTREAM_USER_AGENT,
    },
    signal,
  });

  if (firstRes.status === 403 && chunkBytes > AUDIO_CHUNK_BYTES) {
    await firstRes.body?.cancel();
    chunkBytes = AUDIO_CHUNK_BYTES;
    firstRes = await fetch(targetUrl, {
      method: 'GET',
      headers: {
        Range: `bytes=0-${chunkBytes - 1}`,
        'User-Agent': UPSTREAM_USER_AGENT,
      },
      signal,
    });
    if (firstRes.ok) smallerRangeCache.set(targetUrl, true);
  }

  if (!firstRes.ok) {
    const errHeaders: Record<string, string> = {
      ...buildCorsHeaders(corsOrigin),
    };
    const ct = firstRes.headers.get('content-type');
    if (ct) errHeaders['content-type'] = ct;
    res.writeHead(firstRes.status, errHeaders);
    await firstRes.body?.cancel();
    res.end();
    return;
  }

  const totalSize = parseContentRangeTotal(
    firstRes.headers.get('content-range'),
  );
  const headers: Record<string, string> = {
    ...buildCorsHeaders(corsOrigin),
    'accept-ranges': 'bytes',
    'content-type': firstRes.headers.get('content-type') || 'video/mp4',
  };
  if (totalSize !== null) {
    headers['content-length'] = String(totalSize);
  }

  res.writeHead(200, headers);

  if (req.method === 'HEAD' || !firstRes.body) {
    await firstRes.body?.cancel();
    res.end();
    return;
  }

  let offset = 0;
  let currentRes: Response | null = firstRes;

  while (currentRes !== null) {
    if (signal.aborted || res.writableEnded) {
      await currentRes.body?.cancel();
      break;
    }

    const contentRange = currentRes.headers.get('content-range');
    const rangeMatch = contentRange?.match(/bytes\s+\d+-(\d+)\/(\d+)/i);
    const receivedEnd = rangeMatch
      ? Number.parseInt(rangeMatch[1], 10)
      : offset + chunkBytes - 1;
    const total = rangeMatch
      ? Number.parseInt(rangeMatch[2], 10)
      : totalSize;

    if (currentRes.body) {
      const nodeStream = Readable.fromWeb(
        currentRes.body as Parameters<typeof Readable.fromWeb>[0],
      );
      await pipeline(nodeStream, res, { end: false });
    }

    offset = receivedEnd + 1;
    if (total === null || offset >= total) {
      break;
    }

    const nextEnd = Math.min(offset + chunkBytes - 1, total - 1);
    currentRes = await fetch(targetUrl, {
      method: 'GET',
      headers: {
        Range: `bytes=${offset}-${nextEnd}`,
        'User-Agent': UPSTREAM_USER_AGENT,
      },
      signal,
    });
    if (!currentRes.ok) {
      await currentRes.body?.cancel();
      break;
    }
  }

  if (!res.writableEnded) {
    res.end();
  }
}

export async function handleMediaProxy(
  req: IncomingMessage,
  res: ServerResponse,
  targetUrl: string,
  corsOrigin: string,
  isSubtitle: boolean,
): Promise<void> {
  if (!isAllowedUpstreamMediaUrl(targetUrl)) {
    res.writeHead(400, {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': corsOrigin,
    });
    res.end(JSON.stringify({ error: 'Upstream URL host is not permitted.' }));
    return;
  }

  const abortController = new AbortController();
  const onClose = (): void => {
    abortController.abort();
  };
  req.once('close', onClose);

  try {
    if (needsBoundedRangeSplit(targetUrl) && !isSubtitle) {
      await handleBoundedRangeGoogleVideo(
        req,
        res,
        targetUrl,
        corsOrigin,
        abortController.signal,
      );
      return;
    }

    const upstreamHeaders = new Headers();
    const rangeHeader = req.headers.range;
    if (typeof rangeHeader === 'string' && rangeHeader.length > 0) {
      upstreamHeaders.set('Range', rangeHeader);
    }
    upstreamHeaders.set('User-Agent', UPSTREAM_USER_AGENT);

    const upstreamResponse = await fetch(targetUrl, {
      method: req.method === 'HEAD' ? 'HEAD' : 'GET',
      headers: upstreamHeaders,
      signal: abortController.signal,
    });

    const responseHeaders: Record<string, string> = {
      ...buildCorsHeaders(corsOrigin),
    };

    for (const headerName of FORWARDED_UPSTREAM_HEADERS) {
      const value = upstreamResponse.headers.get(headerName);
      if (value) {
        responseHeaders[headerName] = value;
      }
    }

    if (isSubtitle && upstreamResponse.ok) {
      responseHeaders['content-type'] = 'text/vtt; charset=utf-8';
    }

    if (!responseHeaders['accept-ranges'] && !isSubtitle) {
      responseHeaders['accept-ranges'] = 'bytes';
    }

    res.writeHead(upstreamResponse.status, responseHeaders);

    if (req.method === 'HEAD' || !upstreamResponse.body) {
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(
      upstreamResponse.body as Parameters<typeof Readable.fromWeb>[0],
    );
    await pipeline(nodeStream, res);
  } catch (err: unknown) {
    if (abortController.signal.aborted || res.writableEnded) {
      return;
    }
    const message =
      err instanceof Error ? err.message : 'Media proxy request failed.';
    if (!res.headersSent) {
      res.writeHead(502, {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': corsOrigin,
      });
    }
    res.end(JSON.stringify({ error: message }));
  } finally {
    req.off('close', onClose);
  }
}
