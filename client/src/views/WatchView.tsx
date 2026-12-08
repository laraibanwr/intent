import {
  ArrowLeft,
  BookmarkPlus,
  Check,
  ChevronDown,
  ChevronUp,
  MessageSquare,
  Share2,
  ThumbsUp,
  UserCheck,
  UserPlus,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { MinimalPlayer } from "../components/MinimalPlayer";
import { PlayerLoadingOverlay } from "../components/PlayerLoadingOverlay";
import { PlaylistModal } from "../components/PlaylistModal";
import { SafeText } from "../components/SafeText";
import {
  isChannelSubscribed,
  recordWatchProgress,
  subscribeChannel,
  unsubscribeChannel,
} from "../db/repository";
import {
  getVideoComments,
  getVideoDetail,
  prepareVideoPlayback,
} from "../services/youtubeAdapter";
import type {
  CommentItem,
  DefaultQuality,
  PlaybackSpeed,
  VideoDetail,
  VideoSummary,
} from "../types/intent";
import { formatCompactNumber, formatViews } from "../utils/format";
import {
  patchSessionSection,
  readSessionState,
  type WatchTaskState,
} from "../utils/sessionState";
import { usePersistedScroll } from "../utils/usePersistedScroll";

interface WatchViewProps {
  videoId: string;
  initialThumbnailUrl?: string;
  initialSummary?: VideoSummary;
  defaultQuality: DefaultQuality;
  defaultSpeed: PlaybackSpeed;
  showCommentsByDefault: boolean;
  onBack: () => void;
  onOpenChannel: (channelId: string, channelName: string) => void;
}

export function WatchView({
  videoId,
  initialThumbnailUrl,
  initialSummary,
  defaultQuality,
  defaultSpeed,
  showCommentsByDefault,
  onBack,
  onOpenChannel,
}: WatchViewProps) {
  const [restoredWatch] = useState<WatchTaskState | undefined>(() => {
    const saved = readSessionState().watch;
    return saved?.videoId === videoId ? saved : undefined;
  });

  const [streamVideo, setStreamVideo] = useState<VideoDetail | null>(null);
  const [enrichedVideo, setEnrichedVideo] = useState<VideoDetail | null>(null);
  const [streamAttempt, setStreamAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const video = enrichedVideo ?? streamVideo;
  const summary: VideoSummary = {
    id: videoId,
    title: video?.title || initialSummary?.title || "",
    thumbnailUrl: video?.thumbnailUrl || initialSummary?.thumbnailUrl || initialThumbnailUrl || "",
    channelId: video?.channelId || initialSummary?.channelId || "",
    channelName: video?.channelName === "Unknown Channel"
      ? initialSummary?.channelName || video.channelName
      : video?.channelName || initialSummary?.channelName || "",
    channelAvatarUrl: video?.channelAvatarUrl || initialSummary?.channelAvatarUrl,
    durationSeconds: video?.durationSeconds ?? initialSummary?.durationSeconds ?? 0,
    uploadedDate: video?.uploadedDate || initialSummary?.uploadedDate || "",
    views: video?.views || initialSummary?.views || 0,
    isLive: video?.isLive ?? initialSummary?.isLive ?? false,
  };

  const [descriptionOpen, setDescriptionOpen] = useState(
    () => restoredWatch?.descriptionOpen ?? false,
  );
  const [playlistModalOpen, setPlaylistModalOpen] = useState(false);
  const [subscription, setSubscription] = useState<{ channelId: string; subscribed: boolean } | null>(null);
  const subscribed = subscription?.channelId === summary.channelId && subscription.subscribed;
  const [copiedShare, setCopiedShare] = useState(false);

  const [commentsVisible, setCommentsVisible] = useState(
    () => restoredWatch?.commentsVisible ?? showCommentsByDefault,
  );
  const [comments, setComments] = useState<CommentItem[]>([]);
  const [commentsNextPage, setCommentsNextPage] = useState<string | null>(null);
  const [commentsDisabled, setCommentsDisabled] = useState(false);
  const [commentsLoading, setCommentsLoading] = useState(false);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [commentsLoadedForId, setCommentsLoadedForId] = useState<string | null>(
    null,
  );

  const scrollRef = useRef<HTMLDivElement>(null);
  const commentsRequestRef = useRef<AbortController | null>(null);
  const scrollTopRef = useRef<number>(restoredWatch?.scrollTop ?? 0);
  const playbackRef = useRef<{
    currentTime: number;
    speed: WatchTaskState["speed"];
    quality: WatchTaskState["quality"];
  }>({
    currentTime: restoredWatch?.currentTime ?? 0,
    speed: restoredWatch?.speed,
    quality: restoredWatch?.quality,
  });
  const [playerStart, setPlayerStart] = useState(() => ({
    currentTime: restoredWatch?.currentTime ?? 0,
    speed: restoredWatch?.speed,
    quality: restoredWatch?.quality,
  }));

  const persistWatchTask = useCallback(
    (nextScrollTop?: number) => {
      if (typeof nextScrollTop === "number") {
        scrollTopRef.current = nextScrollTop;
      }
      patchSessionSection("watch", {
        videoId,
        currentTime: playbackRef.current.currentTime,
        speed: playbackRef.current.speed,
        quality: playbackRef.current.quality,
        scrollTop: scrollTopRef.current,
        descriptionOpen,
        commentsVisible,
      });
    },
    [videoId, descriptionOpen, commentsVisible],
  );

  useEffect(() => {
    persistWatchTask();
  }, [persistWatchTask]);

  usePersistedScroll(
    scrollRef,
    restoredWatch?.scrollTop ?? 0,
    Boolean(summary.title),
    `watch:${videoId}`,
    persistWatchTask,
  );

  const retryStream = () => {
    setPlayerStart(playbackRef.current);
    setLoading(true);
    setError(null);
    setStreamAttempt((attempt) => attempt + 1);
  };

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    void prepareVideoPlayback(videoId, streamAttempt > 0)
      .then((detail) => {
        if (signal.aborted) return;
        setStreamVideo(detail);
        if (!detail.metadataPending) {
          setEnrichedVideo(null);
        }
        setLoading(false);
        void recordWatchProgress({
          videoId: detail.id,
          title: detail.title,
          thumbnailUrl: detail.thumbnailUrl,
          channelId: detail.channelId,
          channelName: detail.channelName,
          uploadedDate: detail.uploadedDate,
          views: detail.views,
          durationSeconds: detail.durationSeconds,
          watchedSeconds: 0,
        }).catch(() => {});
      })
      .catch((err: unknown) => {
        if (signal.aborted) return;
        setError(
          err instanceof Error
            ? err.message
            : "Unable to load video from configured instances.",
        );
        setLoading(false);
      });

    return () => controller.abort();
  }, [videoId, streamAttempt]);

  const prevDefaultCommentsVideoRef = useRef(videoId);
  useEffect(() => {
    if (prevDefaultCommentsVideoRef.current === videoId) {
      return;
    }
    prevDefaultCommentsVideoRef.current = videoId;
    setCommentsVisible(showCommentsByDefault);
  }, [showCommentsByDefault, videoId]);

  useEffect(() => {
    if (!streamVideo?.metadataPending || enrichedVideo) {
      return;
    }
    const controller = new AbortController();
    void getVideoDetail(videoId, controller.signal)
      .then((detail) => {
        if (!controller.signal.aborted) setEnrichedVideo(detail);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [streamVideo, enrichedVideo, videoId]);

  const channelId = summary.channelId;
  useEffect(() => {
    if (!channelId) return;
    let active = true;
    void isChannelSubscribed(channelId).catch(() => false).then((sub) => {
      if (active) setSubscription({ channelId, subscribed: sub });
    });
    return () => {
      active = false;
    };
  }, [channelId]);

  useEffect(() => () => commentsRequestRef.current?.abort(), []);

  const fetchComments = useCallback(
    async (nextToken?: string | null) => {
      if (commentsRequestRef.current && !commentsRequestRef.current.signal.aborted) {
        return;
      }
      const controller = new AbortController();
      commentsRequestRef.current = controller;
      setCommentsLoading(true);
      setCommentsError(null);
      try {
        const page = await getVideoComments(videoId, nextToken, controller.signal);
        if (controller.signal.aborted) return;
        setCommentsDisabled(page.disabled);
        setCommentsNextPage(page.nextPage);
        setCommentsLoadedForId(videoId);
        if (nextToken) {
          setComments((prev) => [...prev, ...page.comments]);
        } else {
          setComments(page.comments);
        }
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        setCommentsError(
          err instanceof Error ? err.message : "Unable to load comments.",
        );
      } finally {
        if (commentsRequestRef.current === controller) {
          commentsRequestRef.current = null;
          if (!controller.signal.aborted) setCommentsLoading(false);
        }
      }
    },
    [videoId],
  );

  useEffect(() => {
    if (
      commentsVisible &&
      commentsLoadedForId !== videoId &&
      !commentsLoading &&
      !commentsError
    ) {
      let active = true;
      queueMicrotask(() => {
        if (active) void fetchComments(null);
      });
      return () => { active = false; };
    }
  }, [
    commentsVisible,
    commentsLoadedForId,
    videoId,
    commentsLoading,
    commentsError,
    fetchComments,
  ]);

  const handleToggleSubscribe = async (): Promise<void> => {
    if (!channelId) {
      return;
    }
    if (subscribed) {
      await unsubscribeChannel(channelId);
      setSubscription({ channelId, subscribed: false });
    } else {
      await subscribeChannel({
        id: channelId,
        name: summary.channelName,
        avatarUrl: summary.channelAvatarUrl,
      });
      setSubscription({ channelId, subscribed: true });
    }
  };

  const handleShare = async (): Promise<void> => {
    const shareUrl = `${window.location.origin}/?v=${encodeURIComponent(videoId)}`;
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({
          title: summary.title || undefined,
          url: shareUrl,
        });
        return;
      } catch {
        // User cancelled or share failed; fall back to clipboard if needed
      }
    }
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(shareUrl);
        setCopiedShare(true);
        window.setTimeout(() => setCopiedShare(false), 2000);
      } catch {
        // Clipboard permission denied
      }
    }
  };

  const thumbnailUrl =
    summary.thumbnailUrl ||
    (/^[\w-]{11}$/.test(videoId)
      ? `https://i.ytimg.com/vi/${encodeURIComponent(videoId)}/mqdefault.jpg`
      : undefined);
  const loadingPlayer = (
    <div className="relative aspect-video w-full overflow-hidden bg-black md:rounded-2xl md:ring-1 md:ring-zinc-900/10 dark:md:ring-white/10">
      <PlayerLoadingOverlay thumbnailUrl={thumbnailUrl} />
    </div>
  );
  const streamError = (
    <div className="mx-4 mt-4 rounded-2xl border border-zinc-200 bg-white p-8 text-center dark:border-zinc-800 dark:bg-zinc-900/50 md:mx-0 md:mt-0">
      <p className="text-sm text-zinc-600 dark:text-zinc-300">
        {error ?? "Video could not be loaded."}
      </p>
      <button
        type="button"
        onClick={retryStream}
        className="mt-4 rounded-full bg-zinc-900 px-5 py-2 text-xs font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950"
      >
        Retry
      </button>
    </div>
  );

  return (
    <div className="flex h-full flex-col">
      {/* Top minimal navigation bar */}
      <header className="shrink-0 border-b border-zinc-200/80 bg-zinc-50/90 px-4 py-2.5 backdrop-blur-xl dark:border-zinc-800/80 dark:bg-[#0a0a0b]/90">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBack}
            className="flex items-center gap-1.5 rounded-full py-1 pr-3 text-sm font-medium text-zinc-700 transition hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-zinc-50"
          >
            <ArrowLeft className="h-4 w-4" />
            <span>Back</span>
          </button>
          <span className="truncate text-xs font-medium text-zinc-400 dark:text-zinc-500">
            Intent Player
          </span>
        </div>
      </header>

      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto px-0 pb-4 pt-0 md:px-4 md:py-4"
      >
        <div className="mx-auto max-w-3xl space-y-5 pb-10">
          {error ? streamError : loading || !streamVideo ? loadingPlayer : (
            <MinimalPlayer
              video={streamVideo}
              thumbnailUrl={thumbnailUrl}
              defaultQuality={defaultQuality}
              defaultSpeed={defaultSpeed}
              initialTime={playerStart.currentTime}
              initialSpeed={playerStart.speed}
              initialQuality={playerStart.quality}
              onPlaybackStateChange={(state) => {
                playbackRef.current = state;
                persistWatchTask();
              }}
              onRetryStream={retryStream}
              onProgressUpdate={(watchedSeconds, durationSeconds) => {
                void recordWatchProgress({
                  videoId: summary.id,
                  title: summary.title,
                  thumbnailUrl: summary.thumbnailUrl,
                  channelId: summary.channelId,
                  channelName: summary.channelName,
                  uploadedDate: summary.uploadedDate,
                  views: summary.views,
                  durationSeconds:
                    durationSeconds > 0
                      ? durationSeconds
                      : summary.durationSeconds,
                  watchedSeconds,
                }).catch(() => {});
              }}
            />
          )}

          <div className="space-y-5 px-4 md:px-0">
              {/* Video title & channel metadata */}
            <div className="space-y-3">
              {summary.title ? (
                <h1 className="text-lg font-semibold leading-snug tracking-tight text-zinc-900 dark:text-zinc-50 sm:text-xl">
                  {summary.title}
                </h1>
              ) : (
                <div aria-hidden="true" className="h-6 w-3/4 animate-pulse rounded bg-zinc-200 dark:bg-zinc-800" />
              )}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  type="button"
                  disabled={!channelId}
                  onClick={() =>
                    onOpenChannel(summary.channelId, summary.channelName)
                  }
                  className="flex items-center gap-2.5 text-left transition hover:opacity-80 disabled:cursor-default"
                >
                  {summary.channelAvatarUrl ? (
                    <img
                      src={summary.channelAvatarUrl}
                      alt={summary.channelName}
                      className="h-9 w-9 rounded-full bg-zinc-200 object-cover dark:bg-zinc-800"
                    />
                  ) : (
                    <div className="flex h-9 w-9 items-center justify-center rounded-full bg-zinc-200 text-xs font-semibold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
                      {summary.channelName.slice(0, 1).toUpperCase()}
                    </div>
                  )}
                  <div>
                    {summary.channelName ? (
                      <p className="text-sm font-medium text-zinc-900 dark:text-zinc-100">
                        {summary.channelName}
                      </p>
                    ) : (
                      <div aria-hidden="true" className="h-4 w-28 animate-pulse rounded bg-zinc-200 dark:bg-zinc-800" />
                    )}
                    <p className="min-h-4 text-xs text-zinc-500 dark:text-zinc-400">
                      {[
                        video?.subscriberCount !== undefined
                          ? `${formatCompactNumber(video.subscriberCount)} subscribers`
                          : "",
                        summary.views > 0 ? formatViews(summary.views) : "",
                        summary.uploadedDate,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                </button>
              </div>

              {/* Action row */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={!summary.title}
                  onClick={() => setPlaylistModalOpen(true)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-800 transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <BookmarkPlus className="h-3.5 w-3.5" />
                  <span>Save to Playlist</span>
                </button>

                <button
                    type="button"
                    disabled={!channelId || subscription?.channelId !== channelId}
                    onClick={() => void handleToggleSubscribe()}
                    className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-medium transition disabled:opacity-50 ${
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

                <button
                  type="button"
                  onClick={() => void handleShare()}
                  className="inline-flex items-center gap-1.5 rounded-full border border-zinc-200 bg-white px-3.5 py-2 text-xs font-medium text-zinc-800 transition hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  {copiedShare ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      <span>Copied link</span>
                    </>
                  ) : (
                    <>
                      <Share2 className="h-3.5 w-3.5" />
                      <span>Share</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Optional expandable description */}
            {video && video.description.trim() && (
              <div className="rounded-2xl border border-zinc-200/80 bg-white dark:border-zinc-800/80 dark:bg-zinc-900/50">
                <button
                  type="button"
                  onClick={() => setDescriptionOpen((prev) => !prev)}
                  className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  <span>Description</span>
                  {descriptionOpen ? (
                    <ChevronUp className="h-4 w-4 text-zinc-400" />
                  ) : (
                    <ChevronDown className="h-4 w-4 text-zinc-400" />
                  )}
                </button>
                {descriptionOpen && (
                  <div className="border-t border-zinc-200/70 px-4 py-3 text-sm leading-relaxed text-zinc-700 whitespace-pre-wrap break-words dark:border-zinc-800/70 dark:text-zinc-300">
                    <SafeText text={video.description} />
                  </div>
                )}
              </div>
            )}

            {/* Comments Section (zero recommendations anywhere) */}
            <section
              aria-label="Comments"
              className="rounded-2xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800/80 dark:bg-zinc-900/50"
            >
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-sm font-medium text-zinc-900 dark:text-zinc-100">
                  <MessageSquare className="h-4 w-4 text-zinc-500" />
                  <span>Comments</span>
                </div>
                <button
                  type="button"
                  onClick={() => setCommentsVisible((prev) => !prev)}
                  className="rounded-full px-3 py-1 text-xs font-medium text-zinc-600 transition hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                >
                  {commentsVisible ? "Hide comments" : "Show comments"}
                </button>
              </div>

              {commentsVisible && (
                <div className="mt-4 space-y-4">
                  {commentsDisabled ? (
                    <p className="text-xs text-zinc-500">
                      Comments are disabled for this video.
                    </p>
                  ) : commentsError ? (
                    <div className="flex items-center justify-between rounded-xl bg-zinc-100 px-3 py-2 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                      <span>{commentsError}</span>
                      <button
                        type="button"
                        onClick={() => void fetchComments(null)}
                        className="font-medium underline"
                      >
                        Retry
                      </button>
                    </div>
                  ) : commentsLoadedForId !== videoId ? (
                    <div className="space-y-3">
                      {[0, 1, 2].map((i) => (
                        <div key={i} className="animate-pulse space-y-1.5">
                          <div className="h-3 w-28 rounded bg-zinc-200 dark:bg-zinc-800" />
                          <div className="h-4 w-full rounded bg-zinc-200 dark:bg-zinc-800" />
                        </div>
                      ))}
                    </div>
                  ) : comments.length === 0 ? (
                    <p className="text-xs text-zinc-500">
                      No comments found.
                    </p>
                  ) : (
                    <>
                      <div className="divide-y divide-zinc-100 dark:divide-zinc-800/70">
                        {comments.map((comment) => (
                          <article
                            key={comment.id}
                            className="py-3 first:pt-0 last:pb-0"
                          >
                            <div className="flex items-start gap-2.5">
                              {comment.authorAvatarUrl ? (
                                <img
                                  src={comment.authorAvatarUrl}
                                  alt={comment.author}
                                  loading="lazy"
                                  className="mt-0.5 h-7 w-7 shrink-0 rounded-full bg-zinc-200 object-cover dark:bg-zinc-800"
                                />
                              ) : (
                                <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-zinc-200 text-[11px] font-semibold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                                  {comment.author.slice(0, 1).toUpperCase()}
                                </div>
                              )}

                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
                                  <span className="font-medium text-zinc-900 dark:text-zinc-100">
                                    {comment.author}
                                  </span>
                                  {comment.commentedTime && (
                                    <span className="text-zinc-400 dark:text-zinc-500">
                                      {comment.commentedTime}
                                    </span>
                                  )}
                                  {comment.pinned && (
                                    <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[10px] font-medium text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                                      Pinned
                                    </span>
                                  )}
                                </div>

                                <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-zinc-700 dark:text-zinc-300">
                                  <SafeText text={comment.text} />
                                </p>

                                {comment.likes > 0 && (
                                  <div className="mt-1.5 flex items-center gap-1 text-xs text-zinc-400 dark:text-zinc-500">
                                    <ThumbsUp className="h-3 w-3" />
                                    <span>
                                      {formatCompactNumber(comment.likes)}
                                    </span>
                                  </div>
                                )}
                              </div>
                            </div>
                          </article>
                        ))}
                      </div>

                      {commentsNextPage && (
                        <div className="pt-2 text-center">
                          <button
                            type="button"
                            disabled={commentsLoading}
                            onClick={() =>
                              void fetchComments(commentsNextPage)
                            }
                            className="rounded-full border border-zinc-200 px-4 py-1.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800"
                          >
                            {commentsLoading
                              ? "Loading..."
                              : "Load more comments"}
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </section>
          </div>
        </div>
      </div>

      {summary.title && (
        <PlaylistModal
          video={summary}
          isOpen={playlistModalOpen}
          onClose={() => setPlaylistModalOpen(false)}
        />
      )}
    </div>
  );
}
