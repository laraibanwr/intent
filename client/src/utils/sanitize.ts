export type SafeTextSegment =
  | { type: 'text'; content: string }
  | { type: 'link'; href: string; label: string };

const HTML_ENTITY_MAP: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#x27;': "'",
  '&apos;': "'",
  '&nbsp;': ' ',
};

function decodeBasicEntities(input: string): string {
  return input
    .replace(
      /&(?:amp|lt|gt|quot|apos|nbsp|#39|#x27);/gi,
      (entity) => HTML_ENTITY_MAP[entity.toLowerCase()] ?? entity,
    )
    .replace(/&#(\d+);/g, (_match, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return code >= 32 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

export function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function sanitizePlainText(raw: string): string {
  if (!raw) {
    return '';
  }
  const withNewlines = raw.replace(/<br\s*\/?>/gi, '\n');
  const withoutTags = withNewlines.replace(/<[^>]*>/g, '');
  return decodeBasicEntities(withoutTags);
}

function linkifyPlainSegment(text: string): SafeTextSegment[] {
  const urlRegex = /(https?:\/\/[^\s<>"']+)/gi;
  const segments: SafeTextSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null = urlRegex.exec(text);

  while (match !== null) {
    const matchStart = match.index;
    let rawUrl = match[0];

    if (matchStart > lastIndex) {
      segments.push({
        type: 'text',
        content: text.slice(lastIndex, matchStart),
      });
    }

    let trailing = '';
    while (rawUrl.length > 0 && /[.,!?;:)\]]$/.test(rawUrl)) {
      trailing = rawUrl.slice(-1) + trailing;
      rawUrl = rawUrl.slice(0, -1);
    }

    if (isSafeHttpUrl(rawUrl)) {
      segments.push({
        type: 'link',
        href: rawUrl,
        label: rawUrl,
      });
    } else {
      segments.push({
        type: 'text',
        content: rawUrl,
      });
    }

    if (trailing) {
      segments.push({ type: 'text', content: trailing });
    }

    lastIndex = matchStart + match[0].length;
    match = urlRegex.exec(text);
  }

  if (lastIndex < text.length) {
    segments.push({
      type: 'text',
      content: text.slice(lastIndex),
    });
  }

  return segments;
}

/**
 * Converts API descriptions and comments into plain-text and safe HTTP(S) link tokens
 * without ever evaluating or injecting HTML via DOM/innerHTML.
 */
export function parseSafeTextSegments(raw: string): SafeTextSegment[] {
  if (!raw) {
    return [];
  }

  const normalized = raw.replace(/<br\s*\/?>/gi, '\n');
  const anchorRegex =
    /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi;

  const segments: SafeTextSegment[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null = anchorRegex.exec(normalized);

  while (match !== null) {
    if (match.index > lastIndex) {
      const before = sanitizePlainText(normalized.slice(lastIndex, match.index));
      segments.push(...linkifyPlainSegment(before));
    }

    const hrefCandidate = decodeBasicEntities(match[1] ?? match[2] ?? '').trim();
    const innerLabel = sanitizePlainText(match[3] ?? '').trim();

    if (isSafeHttpUrl(hrefCandidate)) {
      segments.push({
        type: 'link',
        href: hrefCandidate,
        label: innerLabel || hrefCandidate,
      });
    } else if (innerLabel) {
      segments.push(...linkifyPlainSegment(innerLabel));
    }

    lastIndex = match.index + match[0].length;
    match = anchorRegex.exec(normalized);
  }

  if (lastIndex < normalized.length) {
    const tail = sanitizePlainText(normalized.slice(lastIndex));
    segments.push(...linkifyPlainSegment(tail));
  }

  return segments;
}
