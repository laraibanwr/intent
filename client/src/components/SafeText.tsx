import { Fragment } from 'react';
import { parseSafeTextSegments } from '../utils/sanitize';

interface SafeTextProps {
  text: string;
  className?: string;
}

export function SafeText({ text, className }: SafeTextProps) {
  const segments = parseSafeTextSegments(text);

  return (
    <span className={className}>
      {segments.map((segment, index) => {
        if (segment.type === 'link') {
          return (
            <a
              key={`${index}-${segment.href}`}
              href={segment.href}
              target="_blank"
              rel="noopener noreferrer"
              className="underline decoration-zinc-400/70 underline-offset-2 transition-colors hover:text-zinc-900 dark:decoration-zinc-500/70 dark:hover:text-zinc-100"
              onClick={(e) => e.stopPropagation()}
            >
              {segment.label}
            </a>
          );
        }
        return <Fragment key={index}>{segment.content}</Fragment>;
      })}
    </span>
  );
}
