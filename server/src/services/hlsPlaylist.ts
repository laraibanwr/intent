import { isAllowedUpstreamMediaUrl } from '../proxy/mediaProxy.ts';
import type { HlsAudioVariant, HlsVideoVariant } from './ytdlpExtractor.ts';

const UPSTREAM_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function buildHlsPlaylistProxyUrl(proxyOrigin: string, targetUrl: string): string {
  const params = new URLSearchParams({ url: targetUrl });
  return `${proxyOrigin}/hls/playlist?${params.toString()}`;
}

function buildMediaProxyUrl(proxyOrigin: string, targetUrl: string): string {
  const params = new URLSearchParams({ url: targetUrl });
  return `${proxyOrigin}/proxy?${params.toString()}`;
}

function escapeQuotedAttr(value: string): string {
  return value.replace(/"/g, '');
}

export function buildMasterHlsPlaylist(
  proxyOrigin: string,
  audio: HlsAudioVariant | null,
  videos: HlsVideoVariant[],
): string | null {
  if (videos.length === 0) {
    return null;
  }

  const lines: string[] = [
    '#EXTM3U',
    '#EXT-X-VERSION:4',
    '#EXT-X-INDEPENDENT-SEGMENTS',
  ];

  const audioBw = audio?.bandwidth ?? 0;
  const hasAudioGroup = Boolean(audio);

  if (audio) {
    const audioPlaylistUrl = buildHlsPlaylistProxyUrl(proxyOrigin, audio.url);
    lines.push(
      `#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="${escapeQuotedAttr(audio.name)}",LANGUAGE="${escapeQuotedAttr(audio.language)}",DEFAULT=YES,AUTOSELECT=YES,URI="${audioPlaylistUrl}"`,
    );
  }

  for (const variant of videos) {
    const totalBw = Math.max(100_000, variant.bandwidth + audioBw);
    const codecs = audio
      ? `${variant.vcodec},${audio.acodec}`
      : variant.vcodec;
    const attrs = [
      `BANDWIDTH=${totalBw}`,
      `RESOLUTION=${variant.width}x${variant.height}`,
      `FRAME-RATE=${variant.fps.toFixed(3).replace(/\.000$/, '')}`,
      `CODECS="${codecs}"`,
    ];
    if (hasAudioGroup) {
      attrs.push('AUDIO="audio"');
    }
    lines.push(`#EXT-X-STREAM-INF:${attrs.join(',')}`);
    lines.push(buildHlsPlaylistProxyUrl(proxyOrigin, variant.url));
  }

  return `${lines.join('\n')}\n`;
}

function isPlaylistUrl(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).pathname.toLowerCase().endsWith('.m3u8');
  } catch {
    return false;
  }
}

export function rewriteUpstreamM3u8(
  rawManifest: string,
  manifestBaseUrl: string,
  proxyOrigin: string,
): string {
  const rawLines = rawManifest.split(/\r?\n/);
  const rewrittenLines: string[] = [];
  let prevWasStreamInf = false;

  for (const line of rawLines) {
    const trimmed = line.trim();
    if (!trimmed) {
      rewrittenLines.push(line);
      continue;
    }

    if (trimmed.startsWith('#')) {
      const isStreamInf = trimmed.startsWith('#EXT-X-STREAM-INF:');
      const rewrittenTag = line.replace(
        /URI="([^"]+)"/g,
        (_match, rawUri: string) => {
          try {
            const abs = new URL(rawUri, manifestBaseUrl).toString();
            const wrapped = isPlaylistUrl(abs)
              ? buildHlsPlaylistProxyUrl(proxyOrigin, abs)
              : buildMediaProxyUrl(proxyOrigin, abs);
            return `URI="${wrapped}"`;
          } catch {
            return `URI="${rawUri}"`;
          }
        },
      );
      rewrittenLines.push(rewrittenTag);
      prevWasStreamInf = isStreamInf;
      continue;
    }

    try {
      const absUrl = new URL(trimmed, manifestBaseUrl).toString();
      const isNestedPlaylist = prevWasStreamInf || isPlaylistUrl(absUrl);
      rewrittenLines.push(
        isNestedPlaylist
          ? buildHlsPlaylistProxyUrl(proxyOrigin, absUrl)
          : buildMediaProxyUrl(proxyOrigin, absUrl),
      );
    } catch {
      rewrittenLines.push(line);
    }
    prevWasStreamInf = false;
  }

  return rewrittenLines.join('\n');
}

export async function fetchAndRewriteUpstreamPlaylist(
  targetUrl: string,
  proxyOrigin: string,
): Promise<{ status: number; body: string }> {
  if (!isAllowedUpstreamMediaUrl(targetUrl)) {
    throw new Error('Upstream playlist URL host is not permitted.');
  }

  const upstreamRes = await fetch(targetUrl, {
    headers: { 'User-Agent': UPSTREAM_USER_AGENT },
    signal: AbortSignal.timeout(12_000),
  });

  if (!upstreamRes.ok) {
    return {
      status: upstreamRes.status,
      body: '',
    };
  }

  const text = await upstreamRes.text();
  return {
    status: 200,
    body: rewriteUpstreamM3u8(text, targetUrl, proxyOrigin),
  };
}
