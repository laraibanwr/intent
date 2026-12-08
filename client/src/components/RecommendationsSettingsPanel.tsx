import {
  Check,
  ChevronDown,
  Globe,
  Languages,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  clearMutedSignals,
  clearRecommendationCache,
  clearWatchHistory,
  getMutedSignals,
  getWatchHistory,
} from "../db/repository";
import {
  COUNTRY_OPTIONS,
  getLanguageLabel,
  LANGUAGE_OPTIONS,
  normalizeLanguageCode,
  PRESET_LANGUAGE_CODES,
  PRESET_TOPICS,
} from "../services/recommendationEngine";
import { getSearchSuggestions } from "../services/youtubeAdapter";
import type { SettingsRecord } from "../types/intent";

const TOPIC_LOWER_CONNECTORS = new Set([
  "&",
  "and",
  "of",
  "in",
  "for",
  "to",
  "the",
  "on",
  "at",
  "vs",
]);

function normalizeTopicLabel(raw: string): string {
  const collapsed = raw.trim().replace(/\s+/g, " ");
  if (!collapsed) {
    return "";
  }
  const presetMatch = PRESET_TOPICS.find(
    (p) => p.toLowerCase() === collapsed.toLowerCase(),
  );
  if (presetMatch) {
    return presetMatch;
  }

  return collapsed
    .split(" ")
    .map((word, index) => {
      if (!word) return word;
      if (
        word.length >= 2 &&
        word === word.toUpperCase() &&
        /[A-Z]/.test(word)
      ) {
        return word;
      }
      const lower = word.toLowerCase();
      if (index > 0 && TOPIC_LOWER_CONNECTORS.has(lower)) {
        return lower;
      }
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(" ");
}

interface RecommendationsSettingsPanelProps {
  settings: SettingsRecord;
  onUpdateSettings: (
    patch: Partial<Omit<SettingsRecord, "id">>,
  ) => Promise<void>;
}

export function RecommendationsSettingsPanel({
  settings,
  onUpdateSettings,
}: RecommendationsSettingsPanelProps) {
  const [countryDropdownOpen, setCountryDropdownOpen] = useState(false);
  const [countryFilter, setCountryFilter] = useState("");

  const [topicQuery, setTopicQuery] = useState("");
  const [topicSuggestions, setTopicSuggestions] = useState<string[]>([]);
  const [showTopicDropdown, setShowTopicDropdown] = useState(false);

  const [languageQuery, setLanguageQuery] = useState('');
  const [showLanguageDropdown, setShowLanguageDropdown] = useState(false);

  const [historyCount, setHistoryCount] = useState(0);
  const [mutedCount, setMutedCount] = useState(0);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const countryBoxRef = useRef<HTMLDivElement>(null);

  // Load local counts asynchronously on mount / toggle
  useEffect(() => {
    if (!settings.recommendationsEnabled) {
      return;
    }
    let cancelled = false;
    void Promise.all([getWatchHistory(), getMutedSignals()]).then(
      ([history, muted]) => {
        if (cancelled) {
          return;
        }
        setHistoryCount(history.length);
        setMutedCount(muted.length);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [settings.recommendationsEnabled]);

  // Close country dropdown on outside click
  useEffect(() => {
    if (!countryDropdownOpen) {
      return;
    }
    const onPointerDown = (event: MouseEvent): void => {
      if (
        countryBoxRef.current &&
        !countryBoxRef.current.contains(event.target as Node)
      ) {
        setCountryDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [countryDropdownOpen]);

  // Debounced topic autocomplete from /suggestions?query=...
  useEffect(() => {
    const trimmed = topicQuery.trim();
    if (!trimmed) {
      return;
    }
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void getSearchSuggestions(trimmed, controller.signal)
        .then((items) => {
          if (!controller.signal.aborted) {
            setTopicSuggestions(items);
          }
        })
        .catch(() => {
          // Ignore transient suggestion errors quietly
        });
    }, 240);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [topicQuery]);

  const selectedCountry = useMemo(
    () =>
      COUNTRY_OPTIONS.find((c) => c.code === settings.contentCountry) ?? {
        code: settings.contentCountry || "US",
        name: settings.contentCountry || "United States",
      },
    [settings.contentCountry],
  );

  const filteredCountries = useMemo(() => {
    const needle = countryFilter.trim().toLowerCase();
    if (!needle) {
      return COUNTRY_OPTIONS;
    }
    return COUNTRY_OPTIONS.filter(
      (c) =>
        c.name.toLowerCase().includes(needle) ||
        c.code.toLowerCase().includes(needle),
    );
  }, [countryFilter]);

  const selectedLanguages = useMemo(() => {
    const raw = Array.isArray(settings.selectedLanguages)
      ? settings.selectedLanguages
      : [];
    return Array.from(
      new Set(
        raw
          .map((c) => normalizeLanguageCode(c))
          .filter((c): c is string => c !== null),
      ),
    );
  }, [settings.selectedLanguages]);

  const customSelectedLanguages = useMemo(() => {
    const presetSet = new Set(PRESET_LANGUAGE_CODES);
    return selectedLanguages.filter((code) => !presetSet.has(code));
  }, [selectedLanguages]);

  const filteredLanguageOptions = useMemo(() => {
    const selectedSet = new Set(selectedLanguages);
    const needle = languageQuery.trim().toLowerCase();
    return LANGUAGE_OPTIONS.filter((opt) => {
      if (selectedSet.has(opt.code)) {
        return false;
      }
      if (!needle) {
        return true;
      }
      return (
        opt.name.toLowerCase().includes(needle) ||
        opt.code.toLowerCase().includes(needle) ||
        Boolean(opt.nativeName?.toLowerCase().includes(needle)) ||
        Boolean(opt.aliases?.some((a) => a.toLowerCase().includes(needle)))
      );
    }).slice(0, 8);
  }, [languageQuery, selectedLanguages]);

  const customTopics = useMemo(() => {
    const presetLower = new Set(PRESET_TOPICS.map((t) => t.toLowerCase()));
    return settings.selectedTopics.filter(
      (topic) => !presetLower.has(topic.toLowerCase()),
    );
  }, [settings.selectedTopics]);

  const showStatus = (msg: string): void => {
    setStatusMessage(msg);
    window.setTimeout(() => {
      setStatusMessage((prev) => (prev === msg ? null : prev));
    }, 3000);
  };

  const handleToggleMaster = async (): Promise<void> => {
    const nextEnabled = !settings.recommendationsEnabled;
    await onUpdateSettings({ recommendationsEnabled: nextEnabled });
  };

  const handleSelectCountry = async (code: string): Promise<void> => {
    setCountryDropdownOpen(false);
    setCountryFilter("");
    if (code === settings.contentCountry) {
      return;
    }
    await clearRecommendationCache();
    await onUpdateSettings({ contentCountry: code });
  };

  const toggleTopic = async (topic: string): Promise<void> => {
    const lower = topic.toLowerCase();
    const exists = settings.selectedTopics.some(
      (t) => t.toLowerCase() === lower,
    );
    const next = exists
      ? settings.selectedTopics.filter((t) => t.toLowerCase() !== lower)
      : [...settings.selectedTopics, topic];

    await clearRecommendationCache();
    await onUpdateSettings({ selectedTopics: next });
  };

  const addTopic = async (rawTopic: string): Promise<void> => {
    const cleaned = normalizeTopicLabel(rawTopic);
    if (!cleaned) {
      return;
    }
    const alreadyExists = settings.selectedTopics.some(
      (t) => t.toLowerCase() === cleaned.toLowerCase(),
    );
    setTopicQuery("");
    setTopicSuggestions([]);
    setShowTopicDropdown(false);
    if (alreadyExists) {
      return;
    }
    await clearRecommendationCache();
    await onUpdateSettings({
      selectedTopics: [...settings.selectedTopics, cleaned],
    });
  };

  const toggleLanguage = async (code: string): Promise<void> => {
    const norm = normalizeLanguageCode(code);
    if (!norm) {
      return;
    }
    const exists = selectedLanguages.includes(norm);
    const next = exists
      ? selectedLanguages.filter((l) => l !== norm)
      : [...selectedLanguages, norm];

    await clearRecommendationCache();
    await onUpdateSettings({ selectedLanguages: next });
  };

  const addLanguageFromQuery = async (raw: string): Promise<void> => {
    const needle = raw.trim().toLowerCase();
    if (!needle) {
      return;
    }
    const matched =
      LANGUAGE_OPTIONS.find(
        (opt) =>
          opt.name.toLowerCase() === needle ||
          opt.code.toLowerCase() === needle ||
          Boolean(opt.aliases?.some((a) => a.toLowerCase() === needle)),
      ) ?? filteredLanguageOptions[0];

    if (!matched) {
      return;
    }

    setLanguageQuery('');
    setShowLanguageDropdown(false);
    if (!selectedLanguages.includes(matched.code)) {
      await clearRecommendationCache();
      await onUpdateSettings({
        selectedLanguages: [...selectedLanguages, matched.code],
      });
    }
  };

  const handleClearHistory = async (): Promise<void> => {
    await clearWatchHistory();
    await clearRecommendationCache();
    setHistoryCount(0);
    showStatus("Local watch history cleared.");
  };

  const handleResetMuted = async (): Promise<void> => {
    await clearMutedSignals();
    await clearRecommendationCache();
    setMutedCount(0);
    showStatus("Muted channels and keywords reset.");
  };

  return (
    <section className="space-y-2.5">
      <h2 className="px-1 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
        Recommendations
      </h2>

      <div className="divide-y divide-zinc-100 rounded-2xl border border-zinc-200/80 bg-white dark:divide-zinc-800/80 dark:border-zinc-800/80 dark:bg-zinc-900/60">
        {/* Master Toggle */}
        <div className="flex items-center justify-between gap-4 px-4 py-3.5">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 text-zinc-500 dark:text-zinc-400" />
              <p className="text-sm font-medium text-zinc-800 dark:text-zinc-200">
                Enable Home Recommendations
              </p>
            </div>
            <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
              Opt-in finite 24-video daily batch computed 100% locally in
              IndexedDB
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={settings.recommendationsEnabled}
            onClick={() => void handleToggleMaster()}
            className={`inline-flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 transition-colors ${
              settings.recommendationsEnabled
                ? "bg-zinc-900 dark:bg-zinc-100"
                : "bg-zinc-300 dark:bg-zinc-700"
            }`}
          >
            <span
              className={`h-5 w-5 rounded-full bg-white shadow transition-transform dark:bg-zinc-950 ${
                settings.recommendationsEnabled
                  ? "translate-x-5"
                  : "translate-x-0"
              }`}
            />
          </button>
        </div>

        {settings.recommendationsEnabled && (
          <div className="space-y-5 px-4 py-4">
            {/* Content Country Selector */}
            <div ref={countryBoxRef} className="relative space-y-2">
              <label className="flex items-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300">
                <Globe className="h-3.5 w-3.5 text-zinc-400" />
                <span>Content Country</span>
              </label>

              <button
                type="button"
                onClick={() => setCountryDropdownOpen((open) => !open)}
                className="flex w-full items-center justify-between rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-left text-xs font-medium text-zinc-800 transition hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-900"
              >
                <span>
                  {selectedCountry.name}{" "}
                  <span className="ml-1 font-mono text-[11px] text-zinc-400">
                    ({selectedCountry.code})
                  </span>
                </span>
                <ChevronDown
                  className={`h-4 w-4 text-zinc-400 transition-transform ${
                    countryDropdownOpen ? "rotate-180" : ""
                  }`}
                />
              </button>

              {countryDropdownOpen && (
                <div className="absolute inset-x-0 top-full z-30 mt-1.5 overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-zinc-950">
                  <div className="border-b border-zinc-100 p-2 dark:border-zinc-800">
                    <div className="relative flex items-center">
                      <Search className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-zinc-400" />
                      <input
                        type="text"
                        value={countryFilter}
                        onChange={(e) => setCountryFilter(e.target.value)}
                        placeholder="Search country or ISO code..."
                        autoFocus
                        className="w-full rounded-lg border border-zinc-200 bg-zinc-50 py-1.5 pl-8 pr-2.5 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100"
                      />
                    </div>
                  </div>
                  <div className="max-h-52 overflow-y-auto p-1">
                    {filteredCountries.length === 0 ? (
                      <p className="px-3 py-3 text-center text-xs text-zinc-400">
                        No matching countries
                      </p>
                    ) : (
                      filteredCountries.map((country) => {
                        const isSelected =
                          country.code === settings.contentCountry;
                        return (
                          <button
                            key={country.code}
                            type="button"
                            onClick={() =>
                              void handleSelectCountry(country.code)
                            }
                            className="flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left text-xs transition hover:bg-zinc-100 dark:hover:bg-zinc-900"
                          >
                            <span className="text-zinc-800 dark:text-zinc-200">
                              {country.name}{" "}
                              <span className="ml-1 font-mono text-[11px] text-zinc-400">
                                {country.code}
                              </span>
                            </span>
                            {isSelected && (
                              <Check className="h-3.5 w-3.5 text-zinc-900 dark:text-zinc-100" />
                            )}
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Audio Languages Picker */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5 text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  <Languages className="h-3.5 w-3.5 text-zinc-400" />
                  <span>Audio Languages</span>
                </span>
                <span className="text-[11px] text-zinc-400">
                  {selectedLanguages.length === 0
                    ? 'Any'
                    : `${selectedLanguages.length} selected`}
                </span>
              </div>
              <p className="text-[11px] leading-snug text-zinc-500 dark:text-zinc-400">
                Home recommendations match videos with spoken audio in these
                languages (or closely related ones).
              </p>

              <div className="flex flex-wrap gap-1.5">
                {PRESET_LANGUAGE_CODES.map((code) => {
                  const selected = selectedLanguages.includes(code);
                  return (
                    <button
                      key={code}
                      type="button"
                      onClick={() => void toggleLanguage(code)}
                      className={`inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium transition ${
                        selected
                          ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                          : 'border border-zinc-200 bg-zinc-50 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800'
                      }`}
                    >
                      <span>{getLanguageLabel(code)}</span>
                      {selected && <X className="h-3 w-3 opacity-80" />}
                    </button>
                  );
                })}

                {customSelectedLanguages.map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => void toggleLanguage(code)}
                    className="inline-flex items-center gap-1 rounded-full bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white transition hover:opacity-85 dark:bg-zinc-100 dark:text-zinc-950"
                  >
                    <span>{getLanguageLabel(code)}</span>
                    <X className="h-3 w-3 opacity-80" />
                  </button>
                ))}
              </div>

              <div className="relative">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void addLanguageFromQuery(languageQuery);
                  }}
                  className="relative flex items-center gap-1.5"
                >
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                    <input
                      type="text"
                      value={languageQuery}
                      onFocus={() => setShowLanguageDropdown(true)}
                      onBlur={() => {
                        window.setTimeout(
                          () => setShowLanguageDropdown(false),
                          160,
                        );
                      }}
                      onChange={(e) => {
                        setLanguageQuery(e.target.value);
                        setShowLanguageDropdown(true);
                      }}
                      placeholder="Add language (e.g. Urdu, Tamil, Italian)..."
                      maxLength={40}
                      className="h-9 w-full rounded-xl border border-zinc-200 bg-zinc-50 pl-8 pr-3 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-600"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={
                      !languageQuery.trim() ||
                      filteredLanguageOptions.length === 0
                    }
                    aria-label="Add language"
                    className="inline-flex h-9 shrink-0 items-center gap-1 rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-xs font-medium text-zinc-800 transition hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add</span>
                  </button>
                </form>

                {showLanguageDropdown &&
                  filteredLanguageOptions.length > 0 && (
                    <div className="absolute inset-x-0 top-full z-30 mt-1.5 overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-zinc-950">
                      {filteredLanguageOptions.map((lang) => (
                        <button
                          key={lang.code}
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            setLanguageQuery('');
                            setShowLanguageDropdown(false);
                            void toggleLanguage(lang.code);
                          }}
                          className="flex w-full items-center justify-between gap-2 border-b border-zinc-100 px-3 py-2 text-left text-xs text-zinc-800 transition last:border-b-0 hover:bg-zinc-100 dark:border-zinc-800/70 dark:text-zinc-200 dark:hover:bg-zinc-900"
                        >
                          <span className="truncate">
                            {lang.name}
                            {lang.nativeName ? (
                              <span className="ml-1.5 text-zinc-400">
                                {lang.nativeName}
                              </span>
                            ) : null}
                          </span>
                          <Plus className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                        </button>
                      ))}
                    </div>
                  )}
              </div>
            </div>

            {/* Interested Topics Picker */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                  Interested Topics
                </span>
                <span className="text-[11px] text-zinc-400">
                  {settings.selectedTopics.length} selected
                </span>
              </div>

              {/* 10 Preset Chips */}
              <div className="flex flex-wrap gap-1.5">
                {PRESET_TOPICS.map((topic) => {
                  const selected = settings.selectedTopics.some(
                    (t) => t.toLowerCase() === topic.toLowerCase(),
                  );
                  return (
                    <button
                      key={topic}
                      type="button"
                      onClick={() => void toggleTopic(topic)}
                      className={`inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium transition ${
                        selected
                          ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950"
                          : "border border-zinc-200 bg-zinc-50 text-zinc-700 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800"
                      }`}
                    >
                      <span>{topic}</span>
                      {selected && <X className="h-3 w-3 opacity-80" />}
                    </button>
                  );
                })}

                {/* Custom niche topic chips */}
                {customTopics.map((topic) => (
                  <button
                    key={topic}
                    type="button"
                    onClick={() => void toggleTopic(topic)}
                    className="inline-flex items-center gap-1 rounded-full bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white transition hover:opacity-85 dark:bg-zinc-100 dark:text-zinc-950"
                  >
                    <span>{normalizeTopicLabel(topic)}</span>
                    <X className="h-3 w-3 opacity-80" />
                  </button>
                ))}
              </div>

              {/* Topic Search Box with live autocomplete */}
              <div className="relative">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void addTopic(topicQuery);
                  }}
                  className="relative flex items-center gap-1.5"
                >
                  <div className="relative flex-1">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-400" />
                    <input
                      type="text"
                      value={topicQuery}
                      onFocus={() => setShowTopicDropdown(true)}
                      onBlur={() => {
                        window.setTimeout(
                          () => setShowTopicDropdown(false),
                          160,
                        );
                      }}
                      onChange={(e) => {
                        const val = e.target.value;
                        setTopicQuery(val);
                        if (!val.trim()) {
                          setTopicSuggestions([]);
                        }
                        setShowTopicDropdown(true);
                      }}
                      placeholder="Add niche topic (e.g. System Design, Formula 1)..."
                      maxLength={60}
                      className="h-9 w-full rounded-xl border border-zinc-200 bg-zinc-50 pl-8 pr-3 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-600"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={!topicQuery.trim()}
                    aria-label="Add custom topic"
                    className="inline-flex h-9 shrink-0 items-center gap-1 rounded-xl border border-zinc-200 bg-zinc-50 px-3 text-xs font-medium text-zinc-800 transition hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add</span>
                  </button>
                </form>

                {showTopicDropdown && topicSuggestions.length > 0 && (
                  <div className="absolute inset-x-0 top-full z-30 mt-1.5 overflow-hidden rounded-2xl border border-zinc-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-zinc-950">
                    {topicSuggestions.map((suggestion) => (
                      <button
                        key={suggestion}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => void addTopic(suggestion)}
                        className="flex w-full items-center justify-between gap-2 border-b border-zinc-100 px-3 py-2 text-left text-xs text-zinc-800 transition last:border-b-0 hover:bg-zinc-100 dark:border-zinc-800/70 dark:text-zinc-200 dark:hover:bg-zinc-900"
                      >
                        <span className="truncate">{suggestion}</span>
                        <Plus className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Clear Watch History / Reset Muted Signals */}
            <div className="border-t border-zinc-100 pt-4 dark:border-zinc-800/80">
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={historyCount === 0}
                  onClick={() => void handleClearHistory()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 disabled:opacity-45 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Clear Watch History ({historyCount})</span>
                </button>
                <button
                  type="button"
                  disabled={mutedCount === 0}
                  onClick={() => void handleResetMuted()}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs font-medium text-zinc-700 transition hover:bg-zinc-100 disabled:opacity-45 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800"
                >
                  <X className="h-3.5 w-3.5" />
                  <span>Reset Muted Signals ({mutedCount})</span>
                </button>
              </div>
              {statusMessage && (
                <p className="mt-2.5 text-xs text-emerald-600 dark:text-emerald-400">
                  {statusMessage}
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
