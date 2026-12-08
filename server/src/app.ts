import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ServerConfig } from './config.ts';
import { handleMediaProxy } from './proxy/mediaProxy.ts';
import { fetchAndRewriteUpstreamPlaylist } from './services/hlsPlaylist.ts';
import { YouTubeBackendService } from './services/youtubeService.ts';

function resolveCorsOrigin(
  req: IncomingMessage,
  configured: string,
): string {
  if (configured === '*') {
    return '*';
  }
  const reqOrigin = req.headers.origin;
  const allowed = configured
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (reqOrigin && allowed.includes(reqOrigin)) {
    return reqOrigin;
  }
  return allowed[0] ?? '*';
}

function resolveProxyOrigin(
  req: IncomingMessage,
  config: ServerConfig,
): string {
  if (config.publicBaseUrl) {
    return config.publicBaseUrl;
  }
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto =
    typeof protoHeader === 'string' && protoHeader.length > 0
      ? protoHeader.split(',')[0].trim()
      : 'http';
  const hostHeader = req.headers['x-forwarded-host'] ?? req.headers.host;
  const host =
    typeof hostHeader === 'string' && hostHeader.length > 0
      ? hostHeader.split(',')[0].trim()
      : `localhost:${config.port}`;
  return `${proto}://${host}`;
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  corsOrigin: string,
): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': corsOrigin,
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Range, Authorization',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

export function createRequestHandler(config: ServerConfig) {
  const youtube = new YouTubeBackendService(config);

  return async (
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> => {
    const corsOrigin = resolveCorsOrigin(req, config.corsOrigin);

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': corsOrigin,
        'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Range, Authorization',
        'Access-Control-Max-Age': '86400',
      });
      res.end();
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 405, { error: 'Method not allowed' }, corsOrigin);
      return;
    }

    const parsedUrl = new URL(
      req.url ?? '/',
      `http://${req.headers.host ?? 'localhost'}`,
    );
    const pathname = parsedUrl.pathname;

    try {
      if (pathname === '/health') {
        sendJson(res, 200, { ok: true, service: 'intent-server' }, corsOrigin);
        return;
      }

      if (pathname === '/proxy') {
        const target = parsedUrl.searchParams.get('url') ?? '';
        const isSubtitle = parsedUrl.searchParams.get('kind') === 'vtt';
        await handleMediaProxy(req, res, target, corsOrigin, isSubtitle);
        return;
      }

      if (pathname === '/hls/playlist') {
        const target = parsedUrl.searchParams.get('url') ?? '';
        const proxyOrigin = resolveProxyOrigin(req, config);
        const rewritten = await fetchAndRewriteUpstreamPlaylist(
          target,
          proxyOrigin,
        );
        if (rewritten.status !== 200) {
          sendJson(
            res,
            rewritten.status,
            { error: 'Upstream HLS playlist unavailable' },
            corsOrigin,
          );
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
          'Access-Control-Allow-Origin': corsOrigin,
          'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Range, Authorization',
          'Cache-Control': 'no-store',
        });
        res.end(req.method === 'HEAD' ? undefined : rewritten.body);
        return;
      }

      if (pathname.startsWith('/hls/') && pathname.endsWith('/master.m3u8')) {
        const videoId = decodeURIComponent(
          pathname.slice('/hls/'.length, -'/master.m3u8'.length),
        ).trim();
        if (!videoId) {
          sendJson(res, 400, { error: 'Missing video id' }, corsOrigin);
          return;
        }
        const proxyOrigin = resolveProxyOrigin(req, config);
        const manifest = await youtube.getHlsMasterPlaylist(
          videoId,
          proxyOrigin,
        );
        if (!manifest) {
          sendJson(
            res,
            404,
            { error: 'No HLS manifest available for this video' },
            corsOrigin,
          );
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
          'Access-Control-Allow-Origin': corsOrigin,
          'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Range, Authorization',
          'Cache-Control': 'no-store',
        });
        res.end(req.method === 'HEAD' ? undefined : manifest);
        return;
      }

      if (pathname === '/suggestions') {
        const query = parsedUrl.searchParams.get('query') ?? '';
        const suggestions = await youtube.getSuggestions(query);
        sendJson(res, 200, suggestions, corsOrigin);
        return;
      }

      if (pathname === '/search') {
        const query = parsedUrl.searchParams.get('q') ?? '';
        const region = parsedUrl.searchParams.get('region') ?? undefined;
        const result = await youtube.searchVideos(query, null, region);
        sendJson(res, 200, result, corsOrigin);
        return;
      }

      if (pathname === '/nextpage/search') {
        const query = parsedUrl.searchParams.get('q') ?? '';
        const nextpage = parsedUrl.searchParams.get('nextpage');
        const region = parsedUrl.searchParams.get('region') ?? undefined;
        const result = await youtube.searchVideos(query, nextpage, region);
        sendJson(res, 200, result, corsOrigin);
        return;
      }

      if (pathname === '/audio-languages') {
        const idsParam = parsedUrl.searchParams.get('ids') ?? '';
        const ids = idsParam
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
        const languages = await youtube.getVideosAudioLanguages(ids);
        sendJson(res, 200, { languages }, corsOrigin);
        return;
      }

      if (pathname.startsWith('/streams/')) {
        const videoId = decodeURIComponent(
          pathname.slice('/streams/'.length),
        ).trim();
        if (!videoId) {
          sendJson(res, 400, { error: 'Missing video id' }, corsOrigin);
          return;
        }
        const proxyOrigin = resolveProxyOrigin(req, config);
        const detail = await youtube.getVideoStreams(
          videoId,
          proxyOrigin,
          parsedUrl.searchParams.get('metadata') === 'deferred',
        );
        sendJson(res, 200, detail, corsOrigin);
        return;
      }

      if (pathname.startsWith('/comments/')) {
        const videoId = decodeURIComponent(
          pathname.slice('/comments/'.length),
        ).trim();
        if (!videoId) {
          sendJson(res, 400, { error: 'Missing video id' }, corsOrigin);
          return;
        }
        const comments = await youtube.getComments(videoId, null);
        sendJson(res, 200, comments, corsOrigin);
        return;
      }

      if (pathname.startsWith('/nextpage/comments/')) {
        const videoId = decodeURIComponent(
          pathname.slice('/nextpage/comments/'.length),
        ).trim();
        const nextpage = parsedUrl.searchParams.get('nextpage');
        if (!videoId || !nextpage) {
          sendJson(
            res,
            400,
            { error: 'Missing video id or nextpage token' },
            corsOrigin,
          );
          return;
        }
        const comments = await youtube.getComments(videoId, nextpage);
        sendJson(res, 200, comments, corsOrigin);
        return;
      }

      if (pathname.startsWith('/channel/')) {
        const channelId = decodeURIComponent(
          pathname.slice('/channel/'.length),
        ).trim();
        if (!channelId) {
          sendJson(res, 400, { error: 'Missing channel id' }, corsOrigin);
          return;
        }
        const region = parsedUrl.searchParams.get('region') ?? undefined;
        const rawTab = parsedUrl.searchParams.get('tab');
        const tab = rawTab === 'live' ? 'live' : 'videos';
        const rawSort = parsedUrl.searchParams.get('sort');
        const sort =
          rawSort === 'popular' || rawSort === 'oldest' ? rawSort : 'latest';
        const feed = await youtube.getChannel(
          channelId,
          null,
          region,
          tab,
          sort,
        );
        sendJson(res, 200, feed, corsOrigin);
        return;
      }

      if (pathname.startsWith('/nextpage/channel/')) {
        const channelId = decodeURIComponent(
          pathname.slice('/nextpage/channel/'.length),
        ).trim();
        const nextpage = parsedUrl.searchParams.get('nextpage');
        if (!channelId || !nextpage) {
          sendJson(
            res,
            400,
            { error: 'Missing channel id or nextpage token' },
            corsOrigin,
          );
          return;
        }
        const region = parsedUrl.searchParams.get('region') ?? undefined;
        const feed = await youtube.getChannel(channelId, nextpage, region);
        sendJson(res, 200, feed, corsOrigin);
        return;
      }

      sendJson(res, 404, { error: 'Not found' }, corsOrigin);
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : 'Internal server error';
      if (!res.headersSent) {
        sendJson(res, 500, { error: message, message }, corsOrigin);
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  };
}
