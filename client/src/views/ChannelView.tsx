import {
  ArrowLeft,
  CheckCircle2,
  Radio,
  UserCheck,
  UserPlus,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { SafeText } from "../components/SafeText";
import { VideoCard } from "../components/VideoCard";
import {
  isChannelSubscribed,
  subscribeChannel,
  unsubscribeChannel,
} from "../db/repository";
import { getChannelFeed } from "../services/youtubeAdapter";
import type {
  ChannelSortOrder,
  ChannelSummary,
  ChannelTabKind,
  VideoSummary,
} from "../types/intent";
import { formatCompactNumber } from "../utils/format";
import {
  patchSessionSection,
  readSessionState,
  type ChannelTaskState,
} from "../utils/sessionState";
import { usePersistedScroll } from "../utils/usePersistedScroll";

interface ChannelViewProps {
  channelId: string;
  initialChannelName: string;
  onBack: () => void;
  onSelectVideo: (video: VideoSummary) => void;
}

const SORT_OPTIONS: ReadonlyArray<{ id: ChannelSortOrder; label: string }> = [
  { id: "latest", label: "Latest" },
  { id: "popular", label: "Popular" },
  { id: "oldest", label: "Oldest" },
];

export function ChannelView({
  channelId,
  initialChannelName,
  onBack,
  onSelectVideo,
}: ChannelViewProps) {
  const [restoredChannel] = useState<ChannelTaskState | undefined>(() => {
    const saved = readSessionState().channel;
    return saved?.channelId === channelId ? saved : undefined;
  });

  const [channel, setChannel] = useState<ChannelSummary | null>(null);
  const [videos, setVideos] = useState<VideoSummary[]>([]);
  const [nextPage, setNextPage] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<ChannelTabKind>(
    () => restoredChannel?.activeTab ?? "videos",
  );
  const [sortOrder, setSortOrder] = useState<ChannelSortOrder>(
    () => restoredChannel?.sortOrder ?? "latest",
  );
  const [descriptionExpanded, setDescriptionExpanded] = useState(false);

  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [subscribed, setSubscribed] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollTopRef = useRef<number>(restoredChannel?.scrollTop ?? 0);

  const persistChannelTask = useCallback(
    (nextScrollTop?: number) => {
      if (typeof nextScrollTop === "number") {
        scrollTopRef.current = nextScrollTop;
      }
      patchSessionSection("channel", {
        channelId,
        activeTab,
        sortOrder,
        scrollTop: scrollTopRef.current,
      });
    },
    [channelId, activeTab, sortOrder],
  );

  useEffect(() => {
    persistChannelTask();
  }, [persistChannelTask]);

  usePersistedScroll(
    scrollRef,
    restoredChannel?.scrollTop ?? 0,
    !loading,
    `channel:${channelId}:${activeTab}:${sortOrder}`,
    persistChannelTask,
  );

  const loadFeed = useCallback(
    async (
      id: string,
      tab: ChannelTabKind,
      sort: ChannelSortOrder,
      signal?: AbortSignal,
    ) => {
      setLoading(true);
      setError(null);
      try {
        const [feed, sub] = await Promise.all([
          getChannelFeed(id, null, signal, undefined, tab, sort),
          isChannelSubscribed(id),
        ]);
        if (signal?.aborted) {
          return;
        }
        setChannel(feed.channel);
        setVideos(feed.videos);
        setNextPage(feed.nextPage);
        setSubscribed(sub);
      } catch (err: unknown) {
        if (signal?.aborted) {
          return;
        }
        setError(
          err instanceof Error
            ? err.message
            : "Unable to load channel uploads.",
        );
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    const controller = new AbortController();
    void Promise.resolve().then(() =>
      loadFeed(channelId, activeTab, sortOrder, controller.signal),
    );
    return () => controller.abort();
  }, [channelId, activeTab, sortOrder, loadFeed]);

  const handleSelectTab = (nextTab: ChannelTabKind): void => {
    if (nextTab === activeTab) {
      return;
    }
    scrollTopRef.current = 0;
    setActiveTab(nextTab);
    setSortOrder("latest");
  };

  const handleLoadMore = async (): Promise<void> => {
    if (!nextPage || loadingMore) {
      return;
    }
    setLoadingMore(true);
    try {
      const feed = await getChannelFeed(
        channelId,
        nextPage,
        undefined,
        undefined,
        activeTab,
        sortOrder,
      );
      setVideos((prev) => {
        const seen = new Set(prev.map((v) => v.id));
        return [...prev, ...feed.videos.filter((v) => !seen.has(v.id))];
      });
      setNextPage(feed.nextPage);
    } catch (err: unknown) {
      setError(
        err instanceof Error ? err.message : "Failed to load more uploads.",
      );
    } finally {
      setLoadingMore(false);
    }
  };

  const handleToggleSubscribe = async (): Promise<void> => {
    const targetName = channel?.name ?? initialChannelName;
    if (subscribed) {
      await unsubscribeChannel(channelId);
      setSubscribed(false);
    } else {
      await subscribeChannel({
        id: channelId,
        name: targetName,
        avatarUrl: channel?.avatarUrl,
      });
      setSubscribed(true);
    }
  };

  const descriptionText = channel?.description?.trim() ?? "";
  const hasLongDescription =
    descriptionText.length > 130 || descriptionText.includes("\n");

  return (
    <div className="flex h-full flex-col">
      <header className="shrink-0 border-b border-zinc-200/80 bg-zinc-50/90 px-4 py-2.5 backdrop-blur-xl dark:border-zinc-800/80 dark:bg-[#0a0a0b]/90">
        <div className="mx-auto flex max-w-2xl items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBack}
            className="flex items-center gap-1.5 rounded-full py-1 pr-3 text-sm font-medium text-zinc-700 transition hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-zinc-50"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back</span>
          </button>

          <button
            type="button"
            onClick={() => void handleToggleSubscribe()}
            className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition ${
              subscribed
                ? "bg-zinc-900 text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
                : "border border-zinc-200 bg-white text-zinc-800 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
            }`}
          >
            {subscribed ? (
              <>
                <UserCheck className="h-3.5 w-3.5" />
                <span>Subscribed</span>
              </>
            ) : (
              <>
                <UserPlus className="h-3.5 w-3.5" />
                <span>Subscribe</span>
              </>
            )}
          </button>
        </div>
      </header>

      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto max-w-2xl space-y-4 pb-8">
          {/* Channel summary card */}
          <div className="space-y-3 rounded-2xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800/80 dark:bg-zinc-900/50">
            <div className="flex items-center gap-3.5">
              {channel?.avatarUrl ? (
                <img
                  src={channel.avatarUrl}
                  alt={channel.name}
                  className="h-14 w-14 shrink-0 rounded-full bg-zinc-200 object-cover dark:bg-zinc-800"
                />
              ) : (
                <div className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-zinc-200 text-lg font-semibold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
                  {(channel?.name ?? initialChannelName)
                    .slice(0, 1)
                    .toUpperCase()}
                </div>
              )}

              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <h1 className="truncate text-base font-semibold text-zinc-900 dark:text-zinc-100 sm:text-lg">
                    {channel?.name ?? initialChannelName}
                  </h1>
                  {channel?.verified && (
                    <CheckCircle2
                      aria-label="Verified channel"
                      className="h-4 w-4 shrink-0 text-zinc-500 dark:text-zinc-400"
                    />
                  )}
                </div>

                <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                  {channel?.subscriberCount !== undefined
                    ? `${formatCompactNumber(channel.subscriberCount)} subscribers`
                    : "Channel uploads"}
                </p>
              </div>
            </div>

            {descriptionText && (
              <div className="border-t border-zinc-100 pt-3 dark:border-zinc-800/80">
                <div
                  className={`text-xs leading-relaxed text-zinc-600 dark:text-zinc-400 ${
                    descriptionExpanded ? "" : "line-clamp-2"
                  }`}
                >
                  <SafeText text={descriptionText} />
                </div>
                {hasLongDescription && (
                  <button
                    type="button"
                    onClick={() => setDescriptionExpanded((e) => !e)}
                    className="mt-1.5 text-[11px] font-medium text-zinc-800 hover:underline dark:text-zinc-200"
                  >
                    {descriptionExpanded ? "Show less" : "Show more"}
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Channel Sections (Videos + Live only if available) & Sort Filter */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {channel?.hasLiveStreams ? (
              <div className="inline-flex rounded-xl bg-zinc-200/70 p-1 dark:bg-zinc-900">
                <button
                  type="button"
                  onClick={() => handleSelectTab("videos")}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    activeTab === "videos"
                      ? "bg-white text-zinc-950 shadow-sm dark:bg-zinc-800 dark:text-zinc-50"
                      : "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200"
                  }`}
                >
                  Videos
                </button>
                <button
                  type="button"
                  onClick={() => handleSelectTab("live")}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
                    activeTab === "live"
                      ? "bg-white text-zinc-950 shadow-sm dark:bg-zinc-800 dark:text-zinc-50"
                      : "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200"
                  }`}
                >
                  <Radio className="h-3.5 w-3.5" />
                  <span>Live</span>
                </button>
              </div>
            ) : (
              <span className="px-1 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                Videos
              </span>
            )}

            <div className="flex items-center gap-1.5">
              {SORT_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setSortOrder(opt.id)}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                    sortOrder === opt.id
                      ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950"
                      : "border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800"
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          {loading ? (
            <div className="-mx-4 space-y-2 md:mx-0 md:space-y-3">
              {[0, 1, 2].map((idx) => (
                <div
                  key={idx}
                  className="flex animate-pulse flex-col md:flex-row md:gap-4 md:rounded-2xl md:border md:border-zinc-200/70 md:bg-white md:p-3 dark:md:border-zinc-800/70 dark:md:bg-zinc-900/40"
                >
                  <div className="aspect-video w-full rounded-none bg-zinc-200 dark:bg-zinc-800 md:w-48 md:rounded-xl" />
                  <div className="flex-1 space-y-2 px-4 pb-3 pt-3 md:px-0 md:py-1">
                    <div className="h-4 w-4/5 rounded bg-zinc-200 dark:bg-zinc-800" />
                    <div className="h-3 w-1/3 rounded bg-zinc-200 dark:bg-zinc-800" />
                  </div>
                </div>
              ))}
            </div>
          ) : error ? (
            <div className="rounded-2xl border border-zinc-200 bg-white p-6 text-center dark:border-zinc-800 dark:bg-zinc-900/50">
              <p className="text-sm text-zinc-600 dark:text-zinc-300">
                {error}
              </p>
              <button
                type="button"
                onClick={() => void loadFeed(channelId, activeTab, sortOrder)}
                className="mt-4 rounded-full bg-zinc-900 px-4 py-2 text-xs font-medium text-white dark:bg-zinc-100 dark:text-zinc-950"
              >
                Retry
              </button>
            </div>
          ) : videos.length === 0 ? (
            <p className="py-12 text-center text-sm text-zinc-500">
              No {activeTab === "live" ? "live streams" : "long-form uploads"}{" "}
              found for this channel.
            </p>
          ) : (
            <div className="-mx-4 space-y-2 md:mx-0 md:space-y-3">
              {videos.map((video) => (
                <VideoCard
                  key={video.id}
                  video={video}
                  onSelect={onSelectVideo}
                />
              ))}

              {nextPage && (
                <div className="pt-2 text-center">
                  <button
                    type="button"
                    disabled={loadingMore}
                    onClick={() => void handleLoadMore()}
                    className="rounded-full border border-zinc-200 bg-white px-5 py-2.5 text-xs font-medium text-zinc-800 transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    {loadingMore ? "Loading..." : "Load more"}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
