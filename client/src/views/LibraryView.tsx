import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Bookmark,
  ChevronRight,
  Clock,
  FolderPlus,
  History,
  ListVideo,
  Trash2,
  UserMinus,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { VideoCard } from "../components/VideoCard";
import {
  MAX_WATCH_HISTORY_ITEMS,
  WATCH_LATER_PLAYLIST_ID,
} from "../db/database";
import {
  clearWatchHistory,
  createPlaylist,
  deletePlaylist,
  getPlaylistItemCounts,
  getPlaylistItems,
  getPlaylists,
  getSubscriptions,
  getWatchHistory,
  movePlaylistItem,
  removeVideoFromPlaylist,
  removeWatchHistoryItem,
  unsubscribeChannel,
} from "../db/repository";
import type {
  PlaylistItemRecord,
  PlaylistRecord,
  SubscriptionRecord,
  VideoSummary,
  WatchHistoryRecord,
} from "../types/intent";
import {
  patchSessionSection,
  readSessionState,
  type LibrarySegment,
  type LibraryTaskState,
} from "../utils/sessionState";
import { usePersistedScroll } from "../utils/usePersistedScroll";

interface LibraryViewProps {
  onSelectVideo: (video: VideoSummary) => void;
  onOpenChannel: (channelId: string, channelName: string) => void;
}

function formatWatchedRelative(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return new Date(ts).toLocaleDateString();
}

export function LibraryView({
  onSelectVideo,
  onOpenChannel,
}: LibraryViewProps) {
  const [restoredLibrary] = useState<LibraryTaskState | undefined>(
    () => readSessionState().library,
  );
  const [segment, setSegment] = useState<LibrarySegment>(
    () => restoredLibrary?.segment ?? "playlists",
  );
  const [playlists, setPlaylists] = useState<PlaylistRecord[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [watchHistory, setWatchHistory] = useState<WatchHistoryRecord[]>([]);
  const [subscriptions, setSubscriptions] = useState<SubscriptionRecord[]>([]);

  const [selectedPlaylist, setSelectedPlaylist] =
    useState<PlaylistRecord | null>(null);
  const [playlistItems, setPlaylistItems] = useState<PlaylistItemRecord[]>([]);
  const [overviewLoaded, setOverviewLoaded] = useState(false);

  const [newPlaylistName, setNewPlaylistName] = useState("");
  const [showCreateForm, setShowCreateForm] = useState(false);

  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollTopRef = useRef<number>(restoredLibrary?.scrollTop ?? 0);
  const pendingRestorePlaylistIdRef = useRef<string | null>(
    restoredLibrary?.selectedPlaylistId ?? null,
  );

  const persistLibraryTask = useCallback(
    (nextScrollTop?: number) => {
      if (typeof nextScrollTop === "number") {
        scrollTopRef.current = nextScrollTop;
      }
      patchSessionSection("library", {
        segment,
        selectedPlaylistId:
          selectedPlaylist?.id ?? pendingRestorePlaylistIdRef.current,
        scrollTop: scrollTopRef.current,
      });
    },
    [segment, selectedPlaylist?.id],
  );

  useEffect(() => {
    persistLibraryTask();
  }, [persistLibraryTask]);

  usePersistedScroll(
    scrollRef,
    restoredLibrary?.scrollTop ?? 0,
    overviewLoaded,
    selectedPlaylist ? `playlist:${selectedPlaylist.id}` : `seg:${segment}`,
    persistLibraryTask,
  );

  const refreshOverview = useCallback(async () => {
    const [pls, itemCounts, history, subs] = await Promise.all([
      getPlaylists(),
      getPlaylistItemCounts(),
      getWatchHistory(),
      getSubscriptions(),
    ]);
    setPlaylists(pls);
    setCounts(itemCounts);
    setWatchHistory(history);
    setSubscriptions(subs);

    const restoreId = pendingRestorePlaylistIdRef.current;
    if (restoreId) {
      pendingRestorePlaylistIdRef.current = null;
      const target = pls.find((pl) => pl.id === restoreId);
      if (target) {
        const items = await getPlaylistItems(target.id);
        setSelectedPlaylist(target);
        setPlaylistItems(items);
      }
    }
    setOverviewLoaded(true);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (!cancelled) {
        return refreshOverview();
      }
      return undefined;
    });
    return () => {
      cancelled = true;
    };
  }, [refreshOverview]);

  const openPlaylist = async (playlist: PlaylistRecord): Promise<void> => {
    pendingRestorePlaylistIdRef.current = null;
    scrollTopRef.current = 0;
    setSelectedPlaylist(playlist);
    const items = await getPlaylistItems(playlist.id);
    setPlaylistItems(items);
  };

  const handleCreatePlaylist = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    const trimmed = newPlaylistName.trim();
    if (!trimmed) {
      return;
    }
    await createPlaylist(trimmed);
    setNewPlaylistName("");
    setShowCreateForm(false);
    await refreshOverview();
  };

  const handleDeletePlaylist = async (playlistId: string): Promise<void> => {
    if (playlistId === WATCH_LATER_PLAYLIST_ID) {
      return;
    }
    await deletePlaylist(playlistId);
    if (selectedPlaylist?.id === playlistId) {
      setSelectedPlaylist(null);
      setPlaylistItems([]);
    }
    await refreshOverview();
  };

  const handleRemoveItem = async (videoId: string): Promise<void> => {
    if (!selectedPlaylist) {
      return;
    }
    await removeVideoFromPlaylist(selectedPlaylist.id, videoId);
    const updated = await getPlaylistItems(selectedPlaylist.id);
    setPlaylistItems(updated);
    await refreshOverview();
  };

  const handleMoveItem = async (
    itemId: number | undefined,
    direction: "up" | "down",
  ): Promise<void> => {
    if (!selectedPlaylist || itemId === undefined) {
      return;
    }
    const updated = await movePlaylistItem(
      selectedPlaylist.id,
      itemId,
      direction,
    );
    setPlaylistItems(updated);
  };

  const handleRemoveHistoryItem = async (videoId: string): Promise<void> => {
    await removeWatchHistoryItem(videoId);
    setWatchHistory((prev) => prev.filter((item) => item.videoId !== videoId));
  };

  const handleClearHistory = async (): Promise<void> => {
    await clearWatchHistory();
    setWatchHistory([]);
  };

  const handleUnsubscribe = async (channelId: string): Promise<void> => {
    await unsubscribeChannel(channelId);
    await refreshOverview();
  };

  // Detail view for an open playlist
  if (selectedPlaylist) {
    return (
      <div className="flex h-full flex-col">
        <header className="shrink-0 border-b border-zinc-200/80 bg-zinc-50/90 px-4 py-3 backdrop-blur-xl dark:border-zinc-800/80 dark:bg-[#0a0a0b]/90">
          <div className="mx-auto flex max-w-2xl items-center justify-between gap-3">
            <button
              type="button"
              onClick={() => {
                pendingRestorePlaylistIdRef.current = null;
                scrollTopRef.current = 0;
                setSelectedPlaylist(null);
                setPlaylistItems([]);
                void refreshOverview();
              }}
              className="flex items-center gap-1.5 text-sm font-medium text-zinc-700 transition hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-zinc-50"
            >
              <ArrowLeft className="h-4 w-4" />
              <span>Playlists</span>
            </button>

            <h1 className="truncate text-sm font-semibold text-zinc-900 dark:text-zinc-100">
              {selectedPlaylist.name}
            </h1>

            {!selectedPlaylist.isBuiltIn ? (
              <button
                type="button"
                aria-label="Delete playlist"
                onClick={() => void handleDeletePlaylist(selectedPlaylist.id)}
                className="rounded-full p-1.5 text-zinc-400 transition hover:bg-zinc-200/70 hover:text-red-600 dark:hover:bg-zinc-800 dark:hover:text-red-400"
              >
                <Trash2 className="h-4 w-4" />
              </button>
            ) : (
              <span className="w-7" />
            )}
          </div>
        </header>

        <div
          ref={scrollRef}
          className="flex-1 overflow-y-auto px-0 py-0 md:px-4 md:py-4"
        >
          <div className="mx-auto max-w-2xl space-y-2 pb-8 md:space-y-3">
            {playlistItems.length === 0 ? (
              <div className="mx-4 mt-4 rounded-2xl border border-dashed border-zinc-300/80 py-14 text-center dark:border-zinc-800 md:mx-0 md:mt-0">
                <p className="text-sm text-zinc-500 dark:text-zinc-400">
                  No videos saved in {selectedPlaylist.name} yet.
                </p>
              </div>
            ) : (
              playlistItems.map((item, idx) => {
                const videoSummary: VideoSummary = {
                  id: item.videoId,
                  title: item.title,
                  thumbnailUrl: item.thumbnailUrl,
                  channelId: item.channelId,
                  channelName: item.channelName,
                  durationSeconds: item.durationSeconds,
                  uploadedDate: item.uploadedDate,
                  views: item.views,
                  isLive: false,
                };
                return (
                  <VideoCard
                    key={`${item.playlistId}-${item.videoId}`}
                    video={videoSummary}
                    onSelect={onSelectVideo}
                    actions={
                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          disabled={idx === 0}
                          aria-label="Move up"
                          onClick={() => void handleMoveItem(item.id, "up")}
                          className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-800 disabled:opacity-25 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                        >
                          <ArrowUp className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === playlistItems.length - 1}
                          aria-label="Move down"
                          onClick={() => void handleMoveItem(item.id, "down")}
                          className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-800 disabled:opacity-25 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                        >
                          <ArrowDown className="h-4 w-4" />
                        </button>
                        <button
                          type="button"
                          aria-label="Remove from playlist"
                          onClick={() => void handleRemoveItem(item.videoId)}
                          className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-red-600 dark:hover:bg-zinc-800 dark:hover:text-red-400"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    }
                  />
                );
              })
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      {/* Header & segmented control */}
      <header className="shrink-0 border-b border-zinc-200/80 bg-zinc-50/90 px-4 pb-3 pt-4 backdrop-blur-xl dark:border-zinc-800/80 dark:bg-[#0a0a0b]/90">
        <div className="mx-auto max-w-2xl space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h1 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
                Library
              </h1>
              <p className="max-w-[195px] text-[11px] leading-snug text-zinc-500 dark:text-zinc-400 sm:max-w-none">
                Saved playlists, recent watches, and local channels
              </p>
            </div>

            {segment === "playlists" && (
              <button
                type="button"
                onClick={() => setShowCreateForm((prev) => !prev)}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-zinc-200 bg-white px-3.5 py-1.5 text-xs font-medium text-zinc-800 shadow-sm transition hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
              >
                <FolderPlus className="h-3.5 w-3.5 shrink-0" />
                <span>New Playlist</span>
              </button>
            )}

            {segment === "history" && watchHistory.length > 0 && (
              <button
                type="button"
                onClick={() => void handleClearHistory()}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-zinc-200 bg-white px-3 py-1.5 text-xs font-medium text-zinc-600 transition hover:bg-zinc-100 hover:text-red-600 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-red-400"
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                <span>Clear All</span>
              </button>
            )}
          </div>

          <div className="grid grid-cols-3 rounded-xl bg-zinc-200/70 p-1 dark:bg-zinc-900">
            <button
              type="button"
              onClick={() => {
                scrollTopRef.current = 0;
                setSegment("playlists");
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition ${
                segment === "playlists"
                  ? "bg-white text-zinc-950 shadow-sm dark:bg-zinc-800 dark:text-zinc-50"
                  : "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200"
              }`}
            >
              <Bookmark className="h-3.5 w-3.5" />
              <span>Playlists</span>
            </button>

            <button
              type="button"
              onClick={() => {
                scrollTopRef.current = 0;
                setSegment("history");
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition ${
                segment === "history"
                  ? "bg-white text-zinc-950 shadow-sm dark:bg-zinc-800 dark:text-zinc-50"
                  : "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200"
              }`}
            >
              <History className="h-3.5 w-3.5" />
              <span>History</span>
            </button>

            <button
              type="button"
              onClick={() => {
                scrollTopRef.current = 0;
                setSegment("subscriptions");
              }}
              className={`inline-flex items-center justify-center gap-1.5 rounded-lg py-1.5 text-xs font-medium transition ${
                segment === "subscriptions"
                  ? "bg-white text-zinc-950 shadow-sm dark:bg-zinc-800 dark:text-zinc-50"
                  : "text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200"
              }`}
            >
              <Users className="h-3.5 w-3.5" />
              <span>Channels</span>
            </button>
          </div>
        </div>
      </header>

      <div
        ref={scrollRef}
        className={`flex-1 overflow-y-auto ${
          segment === "history" && watchHistory.length > 0
            ? "px-0 py-3 md:px-4 md:py-4"
            : "px-4 py-4"
        }`}
      >
        <div
          className={`mx-auto max-w-2xl pb-8 ${
            segment === "history" && watchHistory.length > 0
              ? "space-y-2 md:space-y-3"
              : "space-y-3"
          }`}
        >
          {segment === "playlists" ? (
            <>
              {showCreateForm && (
                <form
                  onSubmit={(e) => void handleCreatePlaylist(e)}
                  className="flex items-center gap-2 rounded-2xl border border-zinc-200 bg-white p-3 shadow-sm dark:border-zinc-800 dark:bg-zinc-900/60"
                >
                  <input
                    type="text"
                    autoFocus
                    value={newPlaylistName}
                    onChange={(e) => setNewPlaylistName(e.target.value)}
                    placeholder="Playlist title..."
                    maxLength={60}
                    className="min-w-0 flex-1 bg-transparent px-1 text-sm text-zinc-900 placeholder:text-zinc-400 focus:outline-none dark:text-zinc-100"
                  />
                  <button
                    type="submit"
                    disabled={!newPlaylistName.trim()}
                    className="rounded-xl bg-zinc-900 px-3.5 py-1.5 text-xs font-medium text-white disabled:opacity-40 dark:bg-zinc-100 dark:text-zinc-950"
                  >
                    Create
                  </button>
                </form>
              )}

              {playlists.map((playlist) => {
                const count = counts[playlist.id] ?? 0;
                return (
                  <div
                    key={playlist.id}
                    className="group flex items-center justify-between rounded-2xl border border-zinc-200/80 bg-white p-3.5 transition hover:border-zinc-300 dark:border-zinc-800/80 dark:bg-zinc-900/50 dark:hover:border-zinc-700"
                  >
                    <button
                      type="button"
                      onClick={() => void openPlaylist(playlist)}
                      className="flex min-w-0 flex-1 items-center gap-3.5 text-left"
                    >
                      <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-zinc-100 text-zinc-700 transition group-hover:bg-zinc-200/80 dark:bg-zinc-800 dark:text-zinc-300 dark:group-hover:bg-zinc-700/70">
                        {playlist.isBuiltIn ? (
                          <Clock className="h-4 w-4" />
                        ) : (
                          <ListVideo className="h-4 w-4" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                          {playlist.name}
                        </p>
                        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                          {count} {count === 1 ? "video" : "videos"}
                        </p>
                      </div>
                    </button>

                    <div className="flex items-center gap-1">
                      {!playlist.isBuiltIn && (
                        <button
                          type="button"
                          aria-label={`Delete ${playlist.name}`}
                          onClick={() => void handleDeletePlaylist(playlist.id)}
                          className="rounded-lg p-2 text-zinc-400 transition hover:bg-zinc-100 hover:text-red-600 dark:hover:bg-zinc-800 dark:hover:text-red-400"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label={`Open ${playlist.name}`}
                        onClick={() => void openPlaylist(playlist)}
                        className="rounded-lg p-1.5 text-zinc-400 transition group-hover:text-zinc-600 dark:group-hover:text-zinc-300"
                      >
                        <ChevronRight className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </>
          ) : segment === "history" ? (
            watchHistory.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-zinc-300/80 py-14 text-center dark:border-zinc-800">
                <History className="mx-auto mb-2.5 h-6 w-6 text-zinc-400" />
                <p className="text-sm text-zinc-500 dark:text-zinc-400">
                  No watch history yet. Videos you watch appear here (up to{" "}
                  {MAX_WATCH_HISTORY_ITEMS} latest).
                </p>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between px-4 pb-1 md:px-1 md:pb-0.5">
                  <span className="text-xs text-zinc-500 dark:text-zinc-400">
                    Recent watches ({watchHistory.length} /{" "}
                    {MAX_WATCH_HISTORY_ITEMS})
                  </span>
                </div>

                {watchHistory.map((item) => {
                  const pct = Math.round(
                    Math.min(1, Math.max(0, item.completionRatio)) * 100,
                  );
                  const videoSummary: VideoSummary = {
                    id: item.videoId,
                    title: item.title,
                    thumbnailUrl:
                      item.thumbnailUrl ||
                      `https://i.ytimg.com/vi/${encodeURIComponent(item.videoId)}/mqdefault.jpg`,
                    channelId: item.channelId,
                    channelName: item.channelName,
                    durationSeconds: item.durationSeconds,
                    uploadedDate: item.uploadedDate || "",
                    views: item.views ?? 0,
                    isLive: false,
                  };
                  const watchedLabel =
                    pct > 0
                      ? `Watched ${formatWatchedRelative(item.watchedAt)} · ${pct}%`
                      : `Opened ${formatWatchedRelative(item.watchedAt)}`;

                  return (
                    <VideoCard
                      key={`${item.videoId}-${item.watchedAt}`}
                      video={videoSummary}
                      reasonTag={watchedLabel}
                      onSelect={onSelectVideo}
                      actions={
                        <button
                          type="button"
                          aria-label={`Remove ${item.title} from history`}
                          onClick={() =>
                            void handleRemoveHistoryItem(item.videoId)
                          }
                          className="rounded-lg p-1.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-red-600 dark:hover:bg-zinc-800 dark:hover:text-red-400"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      }
                    />
                  );
                })}
              </>
            )
          ) : subscriptions.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-zinc-300/80 py-14 text-center dark:border-zinc-800">
              <Users className="mx-auto mb-2.5 h-6 w-6 text-zinc-400" />
              <p className="text-sm text-zinc-500 dark:text-zinc-400">
                No subscriptions yet. Subscribe to a channel while watching a
                video.
              </p>
            </div>
          ) : (
            subscriptions.map((sub) => (
              <div
                key={sub.channelId}
                className="group flex items-center justify-between rounded-2xl border border-zinc-200/80 bg-white p-3.5 transition hover:border-zinc-300 dark:border-zinc-800/80 dark:bg-zinc-900/50 dark:hover:border-zinc-700"
              >
                <button
                  type="button"
                  onClick={() => onOpenChannel(sub.channelId, sub.channelName)}
                  className="flex min-w-0 flex-1 items-center gap-3.5 text-left"
                >
                  {sub.avatarUrl ? (
                    <img
                      src={sub.avatarUrl}
                      alt={sub.channelName}
                      className="h-11 w-11 shrink-0 rounded-full bg-zinc-200 object-cover dark:bg-zinc-800"
                    />
                  ) : (
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-zinc-200 text-xs font-semibold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
                      {sub.channelName.slice(0, 1).toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                      {sub.channelName}
                    </p>
                    <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                      Open channel uploads
                    </p>
                  </div>
                </button>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    aria-label={`Unsubscribe from ${sub.channelName}`}
                    onClick={() => void handleUnsubscribe(sub.channelId)}
                    className="rounded-lg p-2 text-zinc-400 transition hover:bg-zinc-100 hover:text-red-600 dark:hover:bg-zinc-800 dark:hover:text-red-400"
                  >
                    <UserMinus className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    aria-label={`Open ${sub.channelName}`}
                    onClick={() =>
                      onOpenChannel(sub.channelId, sub.channelName)
                    }
                    className="rounded-lg p-1.5 text-zinc-400 transition group-hover:text-zinc-600 dark:group-hover:text-zinc-300"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
