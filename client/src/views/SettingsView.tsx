import { Download, Monitor, Moon, Sun, Upload } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { RecommendationsSettingsPanel } from '../components/RecommendationsSettingsPanel';
import { exportBackupJson, importBackupJson } from '../db/repository';
import {
  PLAYBACK_SPEEDS,
  type DefaultQuality,
  type PlaybackSpeed,
  type SettingsRecord,
  type ThemeMode,
} from "../types/intent";
import { patchSessionSection, readSessionState } from '../utils/sessionState';
import { usePersistedScroll } from '../utils/usePersistedScroll';

interface SettingsViewProps {
  settings: SettingsRecord;
  onUpdateSettings: (
    patch: Partial<Omit<SettingsRecord, "id">>,
  ) => Promise<void>;
  onDataImported: () => Promise<void>;
}

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemeMode;
  label: string;
  Icon: typeof Monitor;
}> = [
  { value: "system", label: "System", Icon: Monitor },
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
];

const QUALITY_OPTIONS: readonly DefaultQuality[] = ["auto", "720p", "1080p"];

export function SettingsView({
  settings,
  onUpdateSettings,
  onDataImported,
}: SettingsViewProps) {
  const [restoredScrollTop] = useState(
    () => readSessionState().settings?.scrollTop ?? 0,
  );
  const [backupMessage, setBackupMessage] = useState<{
    type: "ok" | "error";
    text: string;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const saveSettingsScroll = useCallback((scrollTop: number) => {
    patchSessionSection('settings', { scrollTop });
  }, []);

  usePersistedScroll(
    scrollRef,
    restoredScrollTop,
    true,
    'settings',
    saveSettingsScroll,
  );

  const handleExport = async (): Promise<void> => {
    try {
      const json = await exportBackupJson();
      const blob = new Blob([json], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const dateStamp = new Date().toISOString().slice(0, 10);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `intent-backup-${dateStamp}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setBackupMessage({
        type: "ok",
        text: "Backup exported to JSON.",
      });
    } catch {
      setBackupMessage({
        type: "error",
        text: "Failed to export backup.",
      });
    }
  };

  const handleImportFile = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) {
      return;
    }
    try {
      const raw = await file.text();
      const summary = await importBackupJson(raw);
      await onDataImported();
      setBackupMessage({
        type: "ok",
        text: `Imported ${summary.playlistsCount} playlists, ${summary.itemsCount} videos, and ${summary.subscriptionsCount} subscriptions.`,
      });
    } catch (err: unknown) {
      setBackupMessage({
        type: "error",
        text:
          err instanceof Error ? err.message : "Unable to import backup file.",
      });
    }
  };

  return (
    <div className="flex h-full flex-col">
      <header className="shrink-0 border-b border-zinc-200/80 bg-zinc-50/90 px-4 py-4 backdrop-blur-xl dark:border-zinc-800/80 dark:bg-[#0a0a0b]/90">
        <div className="mx-auto max-w-2xl">
          <h1 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
            Settings
          </h1>
        </div>
      </header>

      <div ref={scrollRef} className="flex-1 overflow-y-auto px-4 py-5">
        <div className="mx-auto max-w-2xl space-y-6 pb-10">
          {/* Appearance */}
          <section className="space-y-2.5">
            <h2 className="px-1 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
              Appearance
            </h2>
            <div className="grid grid-cols-3 gap-1.5 rounded-2xl border border-zinc-200/80 bg-white p-1.5 dark:border-zinc-800/80 dark:bg-zinc-900/60">
              {THEME_OPTIONS.map(({ value, label, Icon }) => {
                const active = settings.theme === value;
                return (
                  <button
                    key={value}
                    type="button"
                    onClick={() => void onUpdateSettings({ theme: value })}
                    className={`flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-medium transition ${
                      active
                        ? "bg-zinc-900 text-white shadow-sm dark:bg-zinc-100 dark:text-zinc-950"
                        : "text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800/70"
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Playback Defaults */}
          <section className="space-y-2.5">
            <h2 className="px-1 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
              Playback Defaults
            </h2>
            <div className="divide-y divide-zinc-100 rounded-2xl border border-zinc-200/80 bg-white dark:divide-zinc-800/80 dark:border-zinc-800/80 dark:bg-zinc-900/60">
              <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                <span className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                  Default Quality
                </span>
                <div className="flex gap-1">
                  {QUALITY_OPTIONS.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() =>
                        void onUpdateSettings({ defaultQuality: q })
                      }
                      className={`rounded-lg px-2.5 py-1 text-xs font-medium uppercase transition ${
                        settings.defaultQuality === q
                          ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950"
                          : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-700"
                      }`}
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                <span className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                  Default Speed
                </span>
                <div className="flex flex-wrap justify-end gap-1">
                  {PLAYBACK_SPEEDS.map((spd: PlaybackSpeed) => (
                    <button
                      key={spd}
                      type="button"
                      onClick={() =>
                        void onUpdateSettings({ defaultSpeed: spd })
                      }
                      className={`rounded-lg px-2 py-1 text-xs font-medium transition ${
                        settings.defaultSpeed === spd
                          ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950"
                          : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-700"
                      }`}
                    >
                      {spd}x
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </section>

          {/* Focus Toggles */}
          <section className="space-y-2.5">
            <h2 className="px-1 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
              Focus Toggles
            </h2>
            <div className="divide-y divide-zinc-100 rounded-2xl border border-zinc-200/80 bg-white dark:divide-zinc-800/80 dark:border-zinc-800/80 dark:bg-zinc-900/60">
              <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                <div>
                  <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                    Home Focus Quotes
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Display subtle reflections below greeting
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.showQuotes}
                  onClick={() =>
                    void onUpdateSettings({ showQuotes: !settings.showQuotes })
                  }
                  className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                    settings.showQuotes
                      ? "bg-zinc-900 dark:bg-zinc-100"
                      : "bg-zinc-300 dark:bg-zinc-700"
                  }`}
                >
                  <span
                    className={`h-5 w-5 rounded-full bg-white shadow transition-transform dark:bg-zinc-950 ${
                      settings.showQuotes ? "translate-x-5" : "translate-x-0"
                    }`}
                  />
                </button>
              </div>

              <div className="flex items-center justify-between gap-4 px-4 py-3.5">
                <div>
                  <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                    Show Comments by Default
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Auto-expand comments on watch view
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.showCommentsByDefault}
                  onClick={() =>
                    void onUpdateSettings({
                      showCommentsByDefault: !settings.showCommentsByDefault,
                    })
                  }
                  className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
                    settings.showCommentsByDefault
                      ? "bg-zinc-900 dark:bg-zinc-100"
                      : "bg-zinc-300 dark:bg-zinc-700"
                  }`}
                >
                  <span
                    className={`h-5 w-5 rounded-full bg-white shadow transition-transform dark:bg-zinc-950 ${
                      settings.showCommentsByDefault
                        ? "translate-x-5"
                        : "translate-x-0"
                    }`}
                  />
                </button>
              </div>
            </div>
          </section>

          {/* Recommendations (Opt-in, Local) */}
          <RecommendationsSettingsPanel
            settings={settings}
            onUpdateSettings={onUpdateSettings}
          />

          {/* Local Data Backup */}
          <section className="space-y-2.5">
            <h2 className="px-1 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
              Local Data Backup
            </h2>
            <div className="rounded-2xl border border-zinc-200/80 bg-white p-4 dark:border-zinc-800/80 dark:bg-zinc-900/60">
              <p className="mb-3 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                All playlists, subscriptions, and preferences live 100% on your
                device in IndexedDB. Export or restore a JSON snapshot anytime.
              </p>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleExport()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-xs font-medium text-zinc-800 transition hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Export Data (JSON)</span>
                </button>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2.5 text-xs font-medium text-zinc-800 transition hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>Import Data (JSON)</span>
                </button>
              </div>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                onChange={(e) => void handleImportFile(e)}
                className="hidden"
              />
              {backupMessage && (
                <p
                  className={`mt-3 text-xs ${
                    backupMessage.type === "ok"
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-red-500 dark:text-red-400"
                  }`}
                >
                  {backupMessage.text}
                </p>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
