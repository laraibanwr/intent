import {
  ArrowLeft,
  ArrowUp,
  BookmarkPlus,
  EyeOff,
  MoreVertical,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { PlaylistModal } from "../components/PlaylistModal";
import { VideoCard } from "../components/VideoCard";
import { readRecommendationSnapshot } from "../db/repository";
import {
  getOrGenerateRecommendations,
  hideChannelFromRecommendations,
  loadMoreRecommendations,
} from "../services/recommendationEngine";
import { getSearchSuggestions, searchVideos } from "../services/youtubeAdapter";
import type {
  RecommendedVideo,
  SettingsRecord,
  VideoSummary,
} from "../types/intent";
import { getGreetingForLocalHour } from "../utils/format";
import {
  patchSessionSection,
  readSessionState,
  type HomeTaskState,
} from "../utils/sessionState";
import { usePersistedScroll } from "../utils/usePersistedScroll";

const MINIMAL_QUOTES: readonly string[] = [
  "Attention is your scarcest resource. Spend it deliberately.",
  "Watch with purpose, then return to what matters.",
  "Silence the feed. Keep only what you came for.",
  "Depth begins the moment distraction ends.",
  "Choose your focus before something else chooses it for you.",
];

const HOME_HEADER_BUTTON_CLASS =
  "flex h-10 w-10 items-center justify-center rounded-full border border-zinc-200/80 bg-white text-zinc-800 transition hover:bg-zinc-100 hover:text-zinc-950 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800 dark:hover:text-white";

export interface HomeViewHandle {
  resetToHome: () => void;
}

interface HomeViewProps {
  settings: SettingsRecord;
  onSelectVideo: (video: VideoSummary) => void;
}

export const HomeView = forwardRef<HomeViewHandle, HomeViewProps>(
  function HomeView({ settings, onSelectVideo }, ref) {
    const [restoredHome] = useState<HomeTaskState | undefined>(
      () => readSessionState().home,
    );

    const [query, setQuery] = useState(() => restoredHome?.query ?? "");
    const [submittedQuery, setSubmittedQuery] = useState(
      () => restoredHome?.submittedQuery ?? "",
    );
    const [hasSearched, setHasSearched] = useState(
      () => restoredHome?.hasSearched ?? false,
    );

    const [suggestions, setSuggestions] = useState<string[]>([]);
    const [showSuggestions, setShowSuggestions] = useState(false);

    const [results, setResults] = useState<VideoSummary[]>(
      () => restoredHome?.results ?? [],
    );
    const [nextPage, setNextPage] = useState<string | null>(
      () => restoredHome?.nextPage ?? null,
    );
    const [isLoading, setIsLoading] = useState(false);
    const [isLoadingMore, setIsLoadingMore] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const [recommendedItems, setRecommendedItems] = useState<
      RecommendedVideo[]
    >(() =>
      settings.recommendationsEnabled ? readRecommendationSnapshot() : [],
    );
    const [recLoading, setRecLoading] = useState(
      () =>
        settings.recommendationsEnabled &&
        readRecommendationSnapshot().length === 0,
    );
    const [recRefreshing, setRecRefreshing] = useState(false);
    const [recLoadingMore, setRecLoadingMore] = useState(false);
    const [recError, setRecError] = useState<string | null>(null);
    const [openMenuVideoId, setOpenMenuVideoId] = useState<string | null>(null);
    const [playlistTarget, setPlaylistTarget] = useState<VideoSummary | null>(
      null,
    );
    const [recSearchExpanded, setRecSearchExpanded] = useState(
      () => restoredHome?.recSearchExpanded ?? false,
    );

    const [quoteIndex, setQuoteIndex] = useState(() =>
      Math.floor(Math.random() * MINIMAL_QUOTES.length),
    );
    const [greeting, setGreeting] = useState(() => getGreetingForLocalHour());

    const inputRef = useRef<HTMLInputElement>(null);
    const scrollRef = useRef<HTMLDivElement>(null);
    const scrollTopRef = useRef<number>(restoredHome?.scrollTop ?? 0);
    const searchAbortRef = useRef<AbortController | null>(null);
    const recAbortRef = useRef<AbortController | null>(null);

    const persistHomeTask = useCallback(
      (nextScrollTop?: number) => {
        if (typeof nextScrollTop === "number") {
          scrollTopRef.current = nextScrollTop;
        }
        patchSessionSection("home", {
          query,
          submittedQuery,
          hasSearched,
          results,
          nextPage,
          recSearchExpanded,
          scrollTop: scrollTopRef.current,
        });
      },
      [
        query,
        submittedQuery,
        hasSearched,
        results,
        nextPage,
        recSearchExpanded,
      ],
    );

    useEffect(() => {
      persistHomeTask();
    }, [persistHomeTask]);

    const homeScrollMode = hasSearched
      ? "search"
      : settings.recommendationsEnabled
        ? "recs"
        : "calm";
    const homeScrollReady = hasSearched
      ? !isLoading
      : settings.recommendationsEnabled && recommendedItems.length > 0;

    usePersistedScroll(
      scrollRef,
      restoredHome?.scrollTop ?? 0,
      homeScrollReady,
      `${homeScrollMode}:${submittedQuery}`,
      persistHomeTask,
    );

    const topicSignature = settings.selectedTopics.join("|");
    const languageSignature = (settings.selectedLanguages ?? []).join("|");
    const prevRecConfigRef = useRef<string | null>(null);

    // Refresh greeting periodically
    useEffect(() => {
      const id = window.setInterval(() => {
        setGreeting(getGreetingForLocalHour());
      }, 60_000);
      return () => window.clearInterval(id);
    }, []);

    // Rotate minimalist quote subtly when on calm home screen
    useEffect(() => {
      if (
        !settings.showQuotes ||
        hasSearched ||
        settings.recommendationsEnabled
      ) {
        return;
      }
      const id = window.setInterval(() => {
        setQuoteIndex((prev) => (prev + 1) % MINIMAL_QUOTES.length);
      }, 12_000);
      return () => window.clearInterval(id);
    }, [settings.showQuotes, settings.recommendationsEnabled, hasSearched]);

    // Close card action menu on outside click
    useEffect(() => {
      if (!openMenuVideoId) {
        return;
      }
      const onPointerDown = (): void => {
        setOpenMenuVideoId(null);
      };
      document.addEventListener("mousedown", onPointerDown);
      return () => document.removeEventListener("mousedown", onPointerDown);
    }, [openMenuVideoId]);

    // Load cached or initial 24-video batch when recommendations are enabled
    useEffect(() => {
      if (!settings.recommendationsEnabled) {
        return;
      }
      const configKey = `${settings.contentCountry}|${topicSignature}|${languageSignature}`;
      const configChanged =
        prevRecConfigRef.current !== null &&
        prevRecConfigRef.current !== configKey;
      prevRecConfigRef.current = configKey;

      const controller = new AbortController();
      recAbortRef.current?.abort();
      recAbortRef.current = controller;

      void Promise.resolve()
        .then(() => {
          if (!controller.signal.aborted) {
            if (recommendedItems.length === 0) {
              setRecLoading(true);
            } else if (configChanged) {
              setRecRefreshing(true);
            }
            setRecError(null);
          }
          return getOrGenerateRecommendations({
            forceRefresh: false,
            signal: controller.signal,
          });
        })
        .then((res) => {
          if (!controller.signal.aborted) {
            setRecommendedItems((prev) => {
              if (
                prev.length === res.items.length &&
                prev.every((item, idx) => item.id === res.items[idx]?.id)
              ) {
                return prev;
              }
              return res.items;
            });
          }
        })
        .catch((err: unknown) => {
          if (!controller.signal.aborted) {
            setRecError(
              err instanceof Error
                ? err.message
                : "Unable to load recommendations.",
            );
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) {
            setRecLoading(false);
            setRecRefreshing(false);
          }
        });

      return () => {
        controller.abort();
      };
      // Re-run whenever opt-in toggle, country, topics, or languages change
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
      settings.recommendationsEnabled,
      settings.contentCountry,
      topicSignature,
      languageSignature,
    ]);

    const handleRefreshRecommendations = useCallback(async () => {
      if (recRefreshing) {
        return;
      }
      recAbortRef.current?.abort();
      const controller = new AbortController();
      recAbortRef.current = controller;

      setRecRefreshing(true);
      setRecError(null);
      try {
        const res = await getOrGenerateRecommendations({
          forceRefresh: true,
          signal: controller.signal,
        });
        if (!controller.signal.aborted) {
          setRecommendedItems(res.items);
        }
      } catch (err: unknown) {
        if (!controller.signal.aborted) {
          setRecError(
            err instanceof Error
              ? err.message
              : "Unable to refresh recommendations.",
          );
        }
      } finally {
        if (!controller.signal.aborted) {
          setRecRefreshing(false);
          setRecLoading(false);
        }
      }
    }, [recRefreshing]);

    const handleLoadMoreRecommendations = useCallback(async () => {
      if (recLoadingMore || recRefreshing || recommendedItems.length === 0) {
        return;
      }
      setRecLoadingMore(true);
      try {
        const nextItems = await loadMoreRecommendations(recommendedItems);
        setRecommendedItems(nextItems);
      } catch (err: unknown) {
        setRecError(
          err instanceof Error
            ? err.message
            : "Unable to load more recommendations.",
        );
      } finally {
        setRecLoadingMore(false);
      }
    }, [recLoadingMore, recRefreshing, recommendedItems]);

    const handleHideChannel = async (video: VideoSummary): Promise<void> => {
      setOpenMenuVideoId(null);
      const remaining = await hideChannelFromRecommendations(video);
      setRecommendedItems(remaining);
    };

    // Debounced autocomplete suggestions
    useEffect(() => {
      const trimmed = query.trim();
      if (!trimmed || (hasSearched && trimmed === submittedQuery)) {
        return;
      }

      const controller = new AbortController();
      const timer = window.setTimeout(() => {
        void getSearchSuggestions(trimmed, controller.signal)
          .then((items) => {
            if (!controller.signal.aborted) {
              setSuggestions(items);
            }
          })
          .catch(() => {
            // Ignore transient suggestion failures silently
          });
      }, 240);

      return () => {
        window.clearTimeout(timer);
        controller.abort();
      };
    }, [query, hasSearched, submittedQuery]);

    const executeSearch = useCallback(
      async (searchText: string) => {
        const trimmed = searchText.trim();
        if (!trimmed) {
          return;
        }

        searchAbortRef.current?.abort();
        const controller = new AbortController();
        searchAbortRef.current = controller;

        setQuery(trimmed);
        setSubmittedQuery(trimmed);
        setHasSearched(true);
        setRecSearchExpanded(false);
        setShowSuggestions(false);
        setSuggestions([]);
        setIsLoading(true);
        setError(null);
        scrollTopRef.current = 0;
        inputRef.current?.blur();

        try {
          const page = await searchVideos(
            trimmed,
            null,
            controller.signal,
            settings.contentCountry,
          );
          setResults(page.items);
          setNextPage(page.nextPage);
        } catch (err: unknown) {
          if (controller.signal.aborted) {
            return;
          }
          setError(
            err instanceof Error
              ? err.message
              : "Unable to fetch search results. Check your connection or backend server.",
          );
          setResults([]);
          setNextPage(null);
        } finally {
          if (!controller.signal.aborted) {
            setIsLoading(false);
          }
        }
      },
      [settings.contentCountry],
    );

    const resumedSearchRef = useRef(false);
    useEffect(() => {
      if (
        resumedSearchRef.current ||
        !restoredHome?.hasSearched ||
        !restoredHome.submittedQuery ||
        restoredHome.results.length > 0
      ) {
        return;
      }
      resumedSearchRef.current = true;
      void Promise.resolve().then(() =>
        executeSearch(restoredHome.submittedQuery),
      );
    }, [restoredHome, executeSearch]);

    const handleLoadMore = async (): Promise<void> => {
      if (!nextPage || isLoadingMore || !submittedQuery) {
        return;
      }
      setIsLoadingMore(true);
      setError(null);
      try {
        const page = await searchVideos(
          submittedQuery,
          nextPage,
          undefined,
          settings.contentCountry,
        );
        setResults((prev) => {
          const seen = new Set(prev.map((v) => v.id));
          const uniqueNew = page.items.filter((v) => !seen.has(v.id));
          return [...prev, ...uniqueNew];
        });
        setNextPage(page.nextPage);
      } catch (err: unknown) {
        setError(
          err instanceof Error ? err.message : "Failed to load more results.",
        );
      } finally {
        setIsLoadingMore(false);
      }
    };

    const resetToHome = useCallback((): void => {
      searchAbortRef.current?.abort();
      scrollTopRef.current = 0;
      if (scrollRef.current) {
        scrollRef.current.scrollTop = 0;
      }
      setHasSearched(false);
      setRecSearchExpanded(false);
      setSubmittedQuery("");
      setQuery("");
      setResults([]);
      setNextPage(null);
      setError(null);
      setSuggestions([]);
      setShowSuggestions(false);
    }, []);

    useImperativeHandle(
      ref,
      () => ({
        resetToHome,
      }),
      [resetToHome],
    );

    const handleSubmit = (e: React.FormEvent): void => {
      e.preventDefault();
      void executeSearch(query);
    };

    if (hasSearched) {
      return (
        <div className="relative flex h-full flex-col">
          {/* Sticky top search header in Results view */}
          <div className="relative z-40 shrink-0 border-b border-zinc-200/80 bg-zinc-50/95 px-4 py-3 backdrop-blur-xl dark:border-zinc-800/80 dark:bg-[#0a0a0b]/95">
            <div className="mx-auto flex max-w-2xl items-center gap-2">
              <button
                type="button"
                onClick={resetToHome}
                aria-label="Return to calm home"
                className="-ml-1.5 flex h-11 w-9 shrink-0 items-center justify-start rounded-full pl-1.5 text-zinc-700 transition hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-zinc-50"
              >
                <ArrowLeft className="h-5 w-5" strokeWidth={2.2} />
              </button>

              <form onSubmit={handleSubmit} className="relative flex-1">
                <input
                  ref={inputRef}
                  type="text"
                  inputMode="search"
                  enterKeyHint="search"
                  value={query}
                  onFocus={() => setShowSuggestions(true)}
                  onBlur={() => {
                    window.setTimeout(() => setShowSuggestions(false), 160);
                  }}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setQuery(nextVal);
                    if (!nextVal.trim()) {
                      setSuggestions([]);
                    }
                    setShowSuggestions(true);
                  }}
                  placeholder="Search intentionally..."
                  className="h-11 w-full rounded-full border border-zinc-200 bg-white pl-4 pr-20 text-[15px] text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-600"
                />
                {query && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => {
                      setQuery("");
                      setSuggestions([]);
                      inputRef.current?.focus();
                    }}
                    className="absolute right-11 top-1/2 -translate-y-1/2 rounded-full p-1.5 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
                  >
                    <X className="h-4 w-4" strokeWidth={2.2} />
                  </button>
                )}
                <button
                  type="submit"
                  aria-label="Search"
                  className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-zinc-900 text-white transition hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-300"
                >
                  <Search className="h-4 w-4" strokeWidth={2.2} />
                </button>
              </form>
            </div>
          </div>

          {showSuggestions && suggestions.length > 0 && (
            <div
              onClick={() => setShowSuggestions(false)}
              className="absolute inset-0 z-30 overflow-y-auto bg-zinc-50/85 pt-[76px] backdrop-blur-xl dark:bg-[#0a0a0b]/85"
            >
              <div
                onClick={(e) => e.stopPropagation()}
                className="mx-auto max-w-2xl px-4 py-2"
              >
                {suggestions.map((item) => (
                  <button
                    key={item}
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => void executeSearch(item)}
                    className="flex w-full items-center gap-3.5 border-b border-zinc-200/60 py-3.5 text-left text-[15px] font-medium text-zinc-800 transition last:border-b-0 hover:text-zinc-950 dark:border-zinc-800/60 dark:text-zinc-200 dark:hover:text-white"
                  >
                    <Search
                      className="h-4 w-4 shrink-0 text-zinc-400"
                      strokeWidth={2.1}
                    />
                    <span className="truncate">{item}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Results list */}
          <div
            ref={scrollRef}
            className="relative z-0 flex-1 overflow-y-auto px-0 py-0 md:px-4 md:py-4"
          >
            <div className="mx-auto max-w-2xl space-y-2 pb-6 md:space-y-3">
              {isLoading ? (
                <div className="space-y-2 md:space-y-3">
                  {[0, 1, 2, 3].map((idx) => (
                    <div
                      key={idx}
                      className="flex animate-pulse flex-col md:flex-row md:gap-4 md:rounded-2xl md:border md:border-zinc-200/70 md:bg-white md:p-3 dark:md:border-zinc-800/70 dark:md:bg-zinc-900/40"
                    >
                      <div className="aspect-video w-full rounded-none bg-zinc-200 dark:bg-zinc-800 md:w-48 md:rounded-xl" />
                      <div className="flex-1 space-y-2.5 px-4 pb-3 pt-3 md:px-0 md:py-1">
                        <div className="h-4 w-4/5 rounded bg-zinc-200 dark:bg-zinc-800" />
                        <div className="h-3 w-1/3 rounded bg-zinc-200 dark:bg-zinc-800" />
                        <div className="h-3 w-1/2 rounded bg-zinc-200 dark:bg-zinc-800" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : error ? (
                <div className="mx-4 mt-4 rounded-2xl border border-zinc-200 bg-white p-6 text-center dark:border-zinc-800 dark:bg-zinc-900/50 md:mx-0 md:mt-0">
                  <p className="text-sm text-zinc-600 dark:text-zinc-300">
                    {error}
                  </p>
                  <button
                    type="button"
                    onClick={() => void executeSearch(submittedQuery)}
                    className="mt-4 rounded-full bg-zinc-900 px-4 py-2 text-xs font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950"
                  >
                    Retry Search
                  </button>
                </div>
              ) : results.length === 0 ? (
                <div className="px-4 py-16 text-center md:px-0">
                  <p className="text-sm text-zinc-500 dark:text-zinc-400">
                    No long-form videos matched &ldquo;{submittedQuery}&rdquo;.
                  </p>
                </div>
              ) : (
                <>
                  {results.map((video) => (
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
                        disabled={isLoadingMore}
                        onClick={() => void handleLoadMore()}
                        className="rounded-full border border-zinc-200 bg-white px-5 py-2.5 text-xs font-medium text-zinc-800 transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                      >
                        {isLoadingMore ? "Loading..." : "Load more"}
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      );
    }

    // Opt-in Recommendations Home Screen (Finite daily batch + expandable top search header)
    if (settings.recommendationsEnabled) {
      return (
        <div className="relative flex h-full flex-col">
          {/* Compact home header or expanded search */}
          <div className="relative z-40 shrink-0 border-b border-zinc-200/80 bg-zinc-50/95 px-4 py-3 backdrop-blur-xl dark:border-zinc-800/80 dark:bg-[#0a0a0b]/95">
            <div className="mx-auto max-w-2xl">
              {!recSearchExpanded ? (
                <div className="flex h-11 items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-zinc-200/80 bg-zinc-950 shadow-sm dark:border-zinc-800">
                      <svg
                        viewBox="0 0 24 24"
                        aria-hidden="true"
                        className="h-4 w-4 fill-white"
                      >
                        <path d="M8.5 6.8c0-.9.98-1.45 1.75-.98l8.1 4.98c.73.45.73 1.51 0 1.96l-8.1 4.98c-.77.47-1.75-.08-1.75-.98V6.8Z" />
                      </svg>
                    </div>
                    <span className="flex h-9 items-center text-[32px] font-bold leading-none tracking-tight text-zinc-900 dark:text-zinc-100">
                      Intent
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      aria-label="Refresh recommendations"
                      aria-busy={recRefreshing}
                      disabled={recRefreshing || recLoading}
                      onClick={() => void handleRefreshRecommendations()}
                      className={HOME_HEADER_BUTTON_CLASS}
                    >
                      <RefreshCw
                        className={`h-5 w-5 ${recRefreshing ? "animate-spin" : ""}`}
                        strokeWidth={2.2}
                      />
                    </button>
                    <button
                      type="button"
                      aria-label="Open search"
                      onClick={() => {
                        setRecSearchExpanded(true);
                        setShowSuggestions(true);
                        window.setTimeout(() => {
                          inputRef.current?.focus();
                        }, 0);
                      }}
                      className={HOME_HEADER_BUTTON_CLASS}
                    >
                      <Search className="h-5 w-5" strokeWidth={2.2} />
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    aria-label="Close search"
                    onClick={() => {
                      setRecSearchExpanded(false);
                      setShowSuggestions(false);
                      inputRef.current?.blur();
                    }}
                    className="-ml-1.5 flex h-11 w-9 shrink-0 items-center justify-start rounded-full pl-1.5 text-zinc-700 transition hover:text-zinc-950 dark:text-zinc-300 dark:hover:text-white"
                  >
                    <ArrowLeft className="h-5 w-5" strokeWidth={2.2} />
                  </button>

                  <form onSubmit={handleSubmit} className="relative flex-1">
                    <Search
                      className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400"
                      strokeWidth={2.1}
                    />
                    <input
                      ref={inputRef}
                      type="text"
                      inputMode="search"
                      enterKeyHint="search"
                      value={query}
                      onFocus={() => setShowSuggestions(true)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          setRecSearchExpanded(false);
                          setShowSuggestions(false);
                        }
                      }}
                      onChange={(e) => {
                        const nextVal = e.target.value;
                        setQuery(nextVal);
                        if (!nextVal.trim()) {
                          setSuggestions([]);
                        }
                        setShowSuggestions(true);
                      }}
                      placeholder="What do you want to watch?"
                      aria-label="Search YouTube intentionally"
                      className="h-11 w-full rounded-full border border-zinc-300 bg-white pl-10 pr-20 text-[15px] text-zinc-900 shadow-sm placeholder:text-zinc-400 focus:border-zinc-500 focus:outline-none dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-500"
                    />
                    {query && (
                      <button
                        type="button"
                        aria-label="Clear search"
                        onClick={() => {
                          setQuery("");
                          setSuggestions([]);
                          inputRef.current?.focus();
                        }}
                        className="absolute right-11 top-1/2 -translate-y-1/2 rounded-full p-1.5 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200"
                      >
                        <X className="h-4 w-4" strokeWidth={2.2} />
                      </button>
                    )}
                    <button
                      type="submit"
                      aria-label="Search"
                      className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full bg-zinc-900 text-white transition hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-300"
                    >
                      <ArrowUp className="h-4 w-4" strokeWidth={2.3} />
                    </button>
                  </form>
                </div>
              )}
            </div>
          </div>

          {/* Blurred full-page search canvas with left-aligned phone-friendly suggestions */}
          {recSearchExpanded && (
            <div
              onClick={() => {
                setRecSearchExpanded(false);
                setShowSuggestions(false);
              }}
              className="absolute inset-0 z-30 overflow-y-auto bg-zinc-50/85 pt-[72px] backdrop-blur-xl transition-opacity dark:bg-[#0a0a0b]/85"
            >
              {showSuggestions && suggestions.length > 0 && (
                <div
                  onClick={(e) => e.stopPropagation()}
                  className="mx-auto max-w-2xl px-4 py-2"
                >
                  {suggestions.map((item) => (
                    <button
                      key={item}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => void executeSearch(item)}
                      className="flex w-full items-center gap-3.5 border-b border-zinc-200/60 py-3.5 text-left text-[15px] font-medium text-zinc-800 transition last:border-b-0 hover:text-zinc-950 dark:border-zinc-800/60 dark:text-zinc-200 dark:hover:text-white"
                    >
                      <Search
                        className="h-4 w-4 shrink-0 text-zinc-400"
                        strokeWidth={2.1}
                      />
                      <span className="truncate">{item}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Finite 24-video feed */}
          <div
            ref={scrollRef}
            className="relative z-0 flex-1 overflow-y-auto px-0 py-3 md:px-4 md:py-4"
          >
            <div className="mx-auto max-w-2xl space-y-2 pb-8 md:space-y-3">
              {recLoading && recommendedItems.length === 0 ? (
                <div className="space-y-2 md:space-y-3">
                  {[0, 1, 2, 3].map((idx) => (
                    <div
                      key={idx}
                      className="flex animate-pulse flex-col md:flex-row md:gap-4 md:rounded-2xl md:border md:border-zinc-200/70 md:bg-white md:p-3 dark:md:border-zinc-800/70 dark:md:bg-zinc-900/40"
                    >
                      <div className="aspect-video w-full rounded-none bg-zinc-200 dark:bg-zinc-800 md:w-48 md:rounded-xl" />
                      <div className="flex-1 space-y-2.5 px-4 pb-3 pt-3 md:px-0 md:py-1">
                        <div className="h-4 w-4/5 rounded bg-zinc-200 dark:bg-zinc-800" />
                        <div className="h-3 w-1/3 rounded bg-zinc-200 dark:bg-zinc-800" />
                        <div className="h-5 w-24 rounded-md bg-zinc-200 dark:bg-zinc-800" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : recError && recommendedItems.length === 0 ? (
                <div className="mx-4 rounded-2xl border border-zinc-200 bg-white p-6 text-center dark:border-zinc-800 dark:bg-zinc-900/50 md:mx-0">
                  <p className="text-sm text-zinc-600 dark:text-zinc-300">
                    {recError}
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleRefreshRecommendations()}
                    className="mt-4 rounded-full bg-zinc-900 px-4 py-2 text-xs font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950"
                  >
                    Retry
                  </button>
                </div>
              ) : recommendedItems.length === 0 ? (
                <div className="mx-4 rounded-2xl border border-zinc-200/80 bg-white p-8 text-center dark:border-zinc-800 dark:bg-zinc-900/40 md:mx-0">
                  <p className="text-sm text-zinc-600 dark:text-zinc-300">
                    No matching videos in your current batch. Try picking topics
                    in Settings or tapping Refresh.
                  </p>
                  <button
                    type="button"
                    onClick={() => void handleRefreshRecommendations()}
                    className="mt-4 rounded-full bg-zinc-900 px-4 py-2 text-xs font-medium text-white transition hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950"
                  >
                    Generate Batch
                  </button>
                </div>
              ) : (
                <>
                  {recommendedItems.map((video) => {
                    const menuOpen = openMenuVideoId === video.id;
                    return (
                      <VideoCard
                        key={video.id}
                        video={video}
                        onSelect={onSelectVideo}
                        actions={
                          <div
                            className="relative"
                            onMouseDown={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              aria-label={`More actions for ${video.title}`}
                              onClick={() =>
                                setOpenMenuVideoId((cur) =>
                                  cur === video.id ? null : video.id,
                                )
                              }
                              className="rounded-full p-2 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                            >
                              <MoreVertical
                                className="h-[18px] w-[18px]"
                                strokeWidth={2.1}
                              />
                            </button>

                            {menuOpen && (
                              <div className="absolute right-0 top-full z-30 mt-1.5 w-56 overflow-hidden rounded-xl border border-zinc-200 bg-white p-1.5 shadow-xl dark:border-zinc-800 dark:bg-zinc-950">
                                <button
                                  type="button"
                                  onClick={() => void handleHideChannel(video)}
                                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-[13px] font-medium text-zinc-700 transition hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-900"
                                >
                                  <EyeOff
                                    className="h-4 w-4 shrink-0 text-zinc-400"
                                    strokeWidth={2}
                                  />
                                  <span>Not interested (Hide channel)</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOpenMenuVideoId(null);
                                    setPlaylistTarget(video);
                                  }}
                                  className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left text-[13px] font-medium text-zinc-700 transition hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-900"
                                >
                                  <BookmarkPlus
                                    className="h-4 w-4 shrink-0 text-zinc-400"
                                    strokeWidth={2}
                                  />
                                  <span>Save to playlist</span>
                                </button>
                              </div>
                            )}
                          </div>
                        }
                      />
                    );
                  })}

                  {/* Bottom Load more button */}
                  <div className="pt-3 text-center">
                    <button
                      type="button"
                      disabled={recLoadingMore || recRefreshing}
                      onClick={() => void handleLoadMoreRecommendations()}
                      className="rounded-full border border-zinc-200 bg-white px-5 py-2.5 text-xs font-medium text-zinc-800 transition hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                    >
                      {recLoadingMore ? "Loading..." : "Load more"}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>

          {playlistTarget && (
            <PlaylistModal
              video={playlistTarget}
              isOpen
              onClose={() => setPlaylistTarget(null)}
            />
          )}
        </div>
      );
    }

    // Calm Search-First Home Screen (default when recommendationsEnabled === false)
    return (
      <div className="flex h-full flex-col justify-between px-4 pb-4 pt-6 sm:pb-8">
        <div aria-hidden="true" className="h-4" />

        {/* Centered calm greeting & subtle quote */}
        <div className="mx-auto flex max-w-lg flex-col items-center text-center">
          <div className="mb-5 flex h-11 w-11 items-center justify-center rounded-2xl border border-zinc-200/80 bg-white shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
            <span className="h-2.5 w-2.5 rounded-full bg-zinc-900 dark:bg-zinc-100" />
          </div>

          <h1 className="text-2xl font-medium tracking-tight text-zinc-900 dark:text-zinc-100 sm:text-3xl">
            {greeting}
          </h1>

          {settings.showQuotes && (
            <button
              type="button"
              onClick={() =>
                setQuoteIndex((prev) => (prev + 1) % MINIMAL_QUOTES.length)
              }
              className="mt-3 max-w-md text-sm leading-relaxed text-zinc-500 transition-opacity duration-500 hover:text-zinc-700 dark:text-zinc-400 dark:hover:text-zinc-300"
              title="Tap for another reflection"
            >
              {MINIMAL_QUOTES[quoteIndex]}
            </button>
          )}
        </div>

        {/* Bottom-Anchored Search Bar with suggestions popping cleanly above */}
        <div className="relative mx-auto w-full max-w-2xl">
          {showSuggestions && suggestions.length > 0 && (
            <div className="mb-2.5 overflow-hidden rounded-2xl border border-zinc-200/90 bg-white/95 shadow-lg backdrop-blur-xl dark:border-zinc-800 dark:bg-zinc-900/95">
              {suggestions.map((item) => (
                <button
                  key={item}
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void executeSearch(item)}
                  className="flex w-full items-center gap-3 border-b border-zinc-100 px-4 py-3 text-left text-sm text-zinc-800 transition last:border-b-0 hover:bg-zinc-100/80 dark:border-zinc-800/70 dark:text-zinc-200 dark:hover:bg-zinc-800/70"
                >
                  <Search className="h-4 w-4 shrink-0 text-zinc-400" />
                  <span className="truncate">{item}</span>
                </button>
              ))}
            </div>
          )}

          <form
            onSubmit={handleSubmit}
            className="relative flex items-center rounded-2xl border border-zinc-200/90 bg-white p-1.5 shadow-sm transition focus-within:border-zinc-400 focus-within:shadow-md dark:border-zinc-800 dark:bg-zinc-900/90 dark:focus-within:border-zinc-600"
          >
            <Search className="ml-3 h-4 w-4 shrink-0 text-zinc-400" />
            <input
              ref={inputRef}
              type="text"
              inputMode="search"
              enterKeyHint="search"
              value={query}
              onFocus={() => setShowSuggestions(true)}
              onBlur={() => {
                window.setTimeout(() => setShowSuggestions(false), 160);
              }}
              onChange={(e) => {
                const nextVal = e.target.value;
                setQuery(nextVal);
                if (!nextVal.trim()) {
                  setSuggestions([]);
                }
                setShowSuggestions(true);
              }}
              placeholder="What do you want to watch?"
              aria-label="Search YouTube intentionally"
              className="min-w-0 flex-1 bg-transparent px-3 py-2.5 text-[15px] text-zinc-900 placeholder:text-zinc-400 focus:outline-none dark:text-zinc-100 dark:placeholder:text-zinc-500"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear input"
                onClick={() => {
                  setQuery("");
                  setSuggestions([]);
                  inputRef.current?.focus();
                }}
                className="mr-1 rounded-full p-1.5 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
              >
                <X className="h-4 w-4" />
              </button>
            )}
            <button
              type="submit"
              disabled={!query.trim()}
              aria-label="Submit search"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-zinc-900 text-white transition hover:bg-zinc-800 disabled:opacity-30 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200"
            >
              <ArrowUp className="h-4 w-4" />
            </button>
          </form>
        </div>
      </div>
    );
  },
);
