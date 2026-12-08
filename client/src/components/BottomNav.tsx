import { Bookmark, Home, Settings } from "lucide-react";

export type AppTab = "home" | "library" | "settings";

interface BottomNavProps {
  activeTab: AppTab;
  onSelectTab: (tab: AppTab) => void;
}

const NAV_ITEMS: ReadonlyArray<{
  id: AppTab;
  label: string;
  Icon: typeof Home;
}> = [
  { id: "home", label: "Home", Icon: Home },
  { id: "library", label: "Library", Icon: Bookmark },
  { id: "settings", label: "Settings", Icon: Settings },
];

export function BottomNav({ activeTab, onSelectTab }: BottomNavProps) {
  return (
    <nav
      aria-label="Primary navigation"
      className="pb-safe shrink-0 border-t border-zinc-200/80 bg-white/85 backdrop-blur-xl dark:border-zinc-800/80 dark:bg-zinc-950/85"
    >
      <div className="mx-auto grid h-[60px] max-w-2xl grid-cols-3">
        {NAV_ITEMS.map(({ id, label, Icon }) => {
          const isActive = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => onSelectTab(id)}
              aria-current={isActive ? "page" : undefined}
              className={`flex flex-col items-center justify-center gap-1 text-xs font-medium transition-colors ${
                isActive
                  ? "text-zinc-950 dark:text-zinc-50"
                  : "text-zinc-400 hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-300"
              }`}
            >
              <Icon
                className="h-[22px] w-[22px]"
                strokeWidth={isActive ? 2.35 : 1.9}
              />
              <span>{label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
