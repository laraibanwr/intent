import { useEffect, useRef, useState, type ReactNode } from "react";
import { warmVideoPlayback } from "../services/youtubeAdapter";
import type { VideoSummary } from "../types/intent";
import { formatDuration, formatViews } from "../utils/format";

interface VideoCardProps {
  video: VideoSummary;
  onSelect: (video: VideoSummary) => void;
  reasonTag?: string;
  actions?: ReactNode;
}

export function VideoCard({
  video,
  onSelect,
  reasonTag,
  actions,
}: VideoCardProps) {
  const [failedAvatarUrl, setFailedAvatarUrl] = useState<string | null>(null);
  const warmupTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(warmupTimer.current), [video.id]);
  const avatarFailed = Boolean(
    video.channelAvatarUrl && failedAvatarUrl === video.channelAvatarUrl,
  );
  const metaParts: string[] = [];
  if (video.views > 0) {
    metaParts.push(formatViews(video.views));
  }
  if (video.uploadedDate) {
    metaParts.push(video.uploadedDate);
  }

  return (
    <div
      onPointerEnter={(event) => {
        if (event.pointerType === "mouse") {
          warmupTimer.current = window.setTimeout(() => warmVideoPlayback(video.id), 200);
        }
      }}
      onPointerLeave={() => window.clearTimeout(warmupTimer.current)}
      className="group flex flex-col bg-transparent transition md:flex-row md:items-start md:gap-4 md:rounded-2xl md:border md:border-zinc-200/70 md:bg-white md:p-3 md:hover:border-zinc-300 dark:md:border-zinc-800/80 dark:md:bg-zinc-900/50 dark:md:hover:border-zinc-700"
    >
      <button
        type="button"
        onClick={() => onSelect(video)}
        className="relative aspect-video w-full shrink-0 overflow-hidden rounded-none bg-zinc-200 text-left dark:bg-zinc-800 md:w-48 md:rounded-xl"
      >
        {video.thumbnailUrl ? (
          <img
            src={video.thumbnailUrl}
            alt={video.title}
            loading="lazy"
            className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.02]"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center text-xs text-zinc-400">
            No thumbnail
          </div>
        )}
        <span className="absolute bottom-2 right-2 rounded-md bg-black/80 px-1.5 py-0.5 font-mono text-[11px] font-medium text-white backdrop-blur-sm">
          {video.isLive ? "LIVE" : formatDuration(video.durationSeconds)}
        </span>
      </button>

      <div className="flex min-w-0 flex-1 flex-col px-4 pb-3 pt-3 md:px-0 md:pb-0 md:pt-0.5">
        <div className="flex items-start justify-between gap-2">
          <button
            type="button"
            onClick={() => onSelect(video)}
            className="block min-w-0 flex-1 text-left focus:outline-none"
          >
            <h3 className="line-clamp-2 text-[15px] font-semibold leading-[1.3] text-zinc-900 transition-colors group-hover:text-zinc-600 dark:text-zinc-100 dark:group-hover:text-zinc-300 md:min-h-[42px] md:text-base">
              {video.title}
            </h3>
          </button>

          {actions && (
            <div className="-mb-4 -mr-2 -mt-1.5 shrink-0 md:mb-0 md:-mr-1 md:-mt-1">
              {actions}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => onSelect(video)}
          className="mt-2.5 flex min-w-0 items-center gap-2.5 text-left focus:outline-none md:mt-2"
        >
          {video.channelAvatarUrl && !avatarFailed ? (
            <img
              src={video.channelAvatarUrl}
              alt={video.channelName}
              loading="lazy"
              onError={() => setFailedAvatarUrl(video.channelAvatarUrl ?? null)}
              className="h-9 w-9 shrink-0 rounded-full bg-zinc-200 object-cover dark:bg-zinc-800"
            />
          ) : (
            <span
              aria-hidden="true"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-200 text-xs font-semibold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
            >
              {(video.channelName || "?").slice(0, 1).toUpperCase()}
            </span>
          )}

          <div className="flex min-w-0 flex-1 flex-col justify-center">
            <p className="truncate text-sm font-medium leading-tight text-zinc-700 dark:text-zinc-300">
              {video.channelName}
            </p>
            {(metaParts.length > 0 || reasonTag) && (
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                {metaParts.length > 0 && (
                  <p className="truncate text-[13px] leading-tight text-zinc-500 dark:text-zinc-400">
                    {metaParts.join(" · ")}
                  </p>
                )}
                {reasonTag && (
                  <span className="inline-block max-w-full truncate rounded-md bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                    {reasonTag}
                  </span>
                )}
              </div>
            )}
          </div>
        </button>
      </div>
    </div>
  );
}
