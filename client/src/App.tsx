import { useCallback, useEffect, useRef, useState } from "react";
import { BottomNav, type AppTab } from "./components/BottomNav";
import { DEFAULT_SETTINGS } from "./db/database";
import { getSettings, updateSettings } from "./db/repository";
import type { SettingsRecord, ThemeMode, VideoSummary } from "./types/intent";
import { prepareVideoPlayback } from "./services/youtubeAdapter";
import {
  patchSessionSection,
  readSessionState,
  type OverlayRoute,
} from "./utils/sessionState";
import { ChannelView } from "./views/ChannelView";
import { HomeView, type HomeViewHandle } from "./views/HomeView";
import { LibraryView } from "./views/LibraryView";
import { SettingsView } from "./views/SettingsView";
import { WatchView } from "./views/WatchView";

const SETTINGS_SNAPSHOT_KEY = "intent-settings-snapshot";

function readSettingsSnapshot(): SettingsRecord | null {
  try {
    const raw = window.localStorage.getItem(SETTINGS_SNAPSHOT_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as Partial<SettingsRecord>;
    if (typeof parsed !== "object" || parsed === null) {
      return null;
    }
    return {
      ...DEFAULT_SETTINGS,
      ...parsed,
      id: "default",
      selectedTopics: Array.isArray(parsed.selectedTopics)
        ? parsed.selectedTopics
        : DEFAULT_SETTINGS.selectedTopics,
      selectedLanguages: Array.isArray(parsed.selectedLanguages)
        ? parsed.selectedLanguages
        : DEFAULT_SETTINGS.selectedLanguages,
    };
  } catch {
    return null;
  }
}

function saveSettingsSnapshot(record: SettingsRecord): void {
  try {
    window.localStorage.setItem(SETTINGS_SNAPSHOT_KEY, JSON.stringify(record));
  } catch {
    // Ignore storage quota / restriction errors
  }
}

function applyThemeToDocument(mode: ThemeMode): void {
  try {
    window.localStorage.setItem("intent-theme", mode);
  } catch {
    // Ignore storage restriction errors
  }
  const root = document.documentElement;
  const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const shouldBeDark = mode === "dark" || (mode === "system" && prefersDark);
  root.classList.toggle("dark", shouldBeDark);
  root.classList.toggle("light", !shouldBeDark);
}

function getInitialVideoIdFromUrl(): string | null {
  const params = new URLSearchParams(window.location.search);
  const v = params.get("v");
  return v && v.trim().length > 0 ? v.trim() : null;
}

export function App() {
  const [initialSnapshot] = useState<SettingsRecord | null>(() =>
    readSettingsSnapshot(),
  );
  const [settings, setSettings] = useState<SettingsRecord>(
    () => initialSnapshot ?? DEFAULT_SETTINGS,
  );
  const [hydrated, setHydrated] = useState(() => initialSnapshot !== null);

  const [initialUrlVideoId] = useState<string | null>(() =>
    getInitialVideoIdFromUrl(),
  );
  const [activeTab, setActiveTab] = useState<AppTab>(() => {
    if (initialUrlVideoId) {
      return "home";
    }
    return readSessionState().nav?.activeTab ?? "home";
  });
  const homeRef = useRef<HomeViewHandle>(null);

  const [homeOverlayStack, setHomeOverlayStack] = useState<OverlayRoute[]>(
    () => {
      if (initialUrlVideoId) {
        return [{ kind: "video", videoId: initialUrlVideoId }];
      }
      return readSessionState().nav?.homeOverlayStack ?? [];
    },
  );
  const [libraryOverlayStack, setLibraryOverlayStack] = useState<
    OverlayRoute[]
  >(() => {
    if (initialUrlVideoId) {
      return [];
    }
    return readSessionState().nav?.libraryOverlayStack ?? [];
  });
  const [libraryRefreshKey, setLibraryRefreshKey] = useState(0);

  const activeTabRef = useRef(activeTab);
  useEffect(() => {
    activeTabRef.current = activeTab;
  }, [activeTab]);

  useEffect(() => {
    patchSessionSection("nav", {
      activeTab,
      homeOverlayStack,
      libraryOverlayStack,
    });
  }, [activeTab, homeOverlayStack, libraryOverlayStack]);

  const loadSettings = useCallback(async () => {
    const loaded = await getSettings();
    setSettings(loaded);
    saveSettingsSnapshot(loaded);
    applyThemeToDocument(loaded.theme);
    setHydrated(true);
  }, []);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  // Keep system theme synced when theme === 'system'
  useEffect(() => {
    applyThemeToDocument(settings.theme);
    if (settings.theme !== "system") {
      return;
    }
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (): void => applyThemeToDocument("system");
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [settings.theme]);

  // Sync browser back button with active tab's overlay stack
  useEffect(() => {
    const onPopState = (): void => {
      if (activeTabRef.current === "library") {
        setLibraryOverlayStack((prev) =>
          prev.length > 0 ? prev.slice(0, -1) : prev,
        );
      } else {
        setHomeOverlayStack((prev) =>
          prev.length > 0 ? prev.slice(0, -1) : prev,
        );
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const handleUpdateSettings = useCallback(
    async (patch: Partial<Omit<SettingsRecord, "id">>) => {
      const updated = await updateSettings(patch);
      setSettings(updated);
      saveSettingsSnapshot(updated);
      applyThemeToDocument(updated.theme);
    },
    [],
  );

  const handleDataImported = useCallback(async () => {
    await loadSettings();
    setLibraryRefreshKey((k) => k + 1);
  }, [loadSettings]);

  const pushVideoForTab = useCallback(
    (tab: "home" | "library", video: VideoSummary) => {
      const route: OverlayRoute = {
        kind: "video",
        videoId: video.id,
        summary: video,
      };
      void prepareVideoPlayback(video.id).catch(() => {});
      window.history.pushState({ intentOverlay: "video", id: video.id }, "");
      if (tab === "library") {
        setLibraryOverlayStack((prev) => [...prev, route]);
      } else {
        setHomeOverlayStack((prev) => [...prev, route]);
      }
    },
    [],
  );

  const pushChannelForTab = useCallback(
    (tab: "home" | "library", channelId: string, channelName: string) => {
      window.history.pushState({ intentOverlay: "channel", id: channelId }, "");
      if (tab === "library") {
        setLibraryOverlayStack((prev) => [
          ...prev,
          { kind: "channel", channelId, channelName },
        ]);
      } else {
        setHomeOverlayStack((prev) => [
          ...prev,
          { kind: "channel", channelId, channelName },
        ]);
      }
    },
    [],
  );

  const popOverlayForTab = useCallback((tab: "home" | "library") => {
    const state: unknown = window.history.state;
    if (
      typeof state === "object" &&
      state !== null &&
      "intentOverlay" in state
    ) {
      window.history.back();
      return;
    }
    if (tab === "library") {
      setLibraryOverlayStack((prev) =>
        prev.length > 0 ? prev.slice(0, -1) : prev,
      );
    } else {
      setHomeOverlayStack((prev) =>
        prev.length > 0 ? prev.slice(0, -1) : prev,
      );
    }
  }, []);

  const handleSelectTab = useCallback((tab: AppTab) => {
    if (tab === "home") {
      setHomeOverlayStack([]);
      setLibraryOverlayStack([]);
      homeRef.current?.resetToHome();
      setActiveTab("home");
      return;
    }

    setActiveTab(tab);
    if (tab === "library") {
      setLibraryRefreshKey((k) => k + 1);
    }
  }, []);

  const homeTopOverlay =
    homeOverlayStack.length > 0
      ? homeOverlayStack[homeOverlayStack.length - 1]
      : null;

  const libraryTopOverlay =
    libraryOverlayStack.length > 0
      ? libraryOverlayStack[libraryOverlayStack.length - 1]
      : null;

  return (
    <div className="intent-shell pt-safe px-safe flex w-full flex-col bg-zinc-50 text-zinc-900 transition-colors dark:bg-[#0a0a0b] dark:text-zinc-100">
      <main className="relative min-h-0 flex-1 overflow-hidden">
        {!hydrated ? (
          <div className="h-full" />
        ) : (
          <>
            {/* Persistent Home stack: keeps Search Results & active Player alive across Settings/Library switches */}
            <div
              className={`h-full ${activeTab === "home" ? "block" : "hidden"}`}
            >
              <div className={`h-full ${!homeTopOverlay ? "block" : "hidden"}`}>
                <HomeView
                  ref={homeRef}
                  settings={settings}
                  onSelectVideo={(video) => pushVideoForTab("home", video)}
                />
              </div>

              {homeTopOverlay?.kind === "video" && (
                <WatchView
                  key={`home-${homeTopOverlay.videoId}`}
                  videoId={homeTopOverlay.videoId}
                  initialThumbnailUrl={homeTopOverlay.thumbnailUrl}
                  initialSummary={homeTopOverlay.summary}
                  defaultQuality={settings.defaultQuality}
                  defaultSpeed={settings.defaultSpeed}
                  showCommentsByDefault={settings.showCommentsByDefault}
                  onBack={() => popOverlayForTab("home")}
                  onOpenChannel={(cid, cname) =>
                    pushChannelForTab("home", cid, cname)
                  }
                />
              )}

              {homeTopOverlay?.kind === "channel" && (
                <ChannelView
                  key={`home-${homeTopOverlay.channelId}`}
                  channelId={homeTopOverlay.channelId}
                  initialChannelName={homeTopOverlay.channelName}
                  onBack={() => popOverlayForTab("home")}
                  onSelectVideo={(video) => pushVideoForTab("home", video)}
                />
              )}
            </div>

            {activeTab === "library" && (
              <div className="h-full">
                {libraryTopOverlay?.kind === "video" ? (
                  <WatchView
                    key={`lib-${libraryTopOverlay.videoId}`}
                    videoId={libraryTopOverlay.videoId}
                    initialThumbnailUrl={libraryTopOverlay.thumbnailUrl}
                    initialSummary={libraryTopOverlay.summary}
                    defaultQuality={settings.defaultQuality}
                    defaultSpeed={settings.defaultSpeed}
                    showCommentsByDefault={settings.showCommentsByDefault}
                    onBack={() => popOverlayForTab("library")}
                    onOpenChannel={(cid, cname) =>
                      pushChannelForTab("library", cid, cname)
                    }
                  />
                ) : libraryTopOverlay?.kind === "channel" ? (
                  <ChannelView
                    key={`lib-${libraryTopOverlay.channelId}`}
                    channelId={libraryTopOverlay.channelId}
                    initialChannelName={libraryTopOverlay.channelName}
                    onBack={() => popOverlayForTab("library")}
                    onSelectVideo={(video) => pushVideoForTab("library", video)}
                  />
                ) : (
                  <LibraryView
                    key={libraryRefreshKey}
                    onSelectVideo={(video) => pushVideoForTab("library", video)}
                    onOpenChannel={(cid, cname) =>
                      pushChannelForTab("library", cid, cname)
                    }
                  />
                )}
              </div>
            )}

            {activeTab === "settings" && (
              <SettingsView
                settings={settings}
                onUpdateSettings={handleUpdateSettings}
                onDataImported={handleDataImported}
              />
            )}
          </>
        )}
      </main>

      <BottomNav activeTab={activeTab} onSelectTab={handleSelectTab} />
    </div>
  );
}

export default App;
