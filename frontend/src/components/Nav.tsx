import React from "react";
import { surfaces, surfaceEnabled } from "../surfaces";
import { useAddonSettings } from "../appMode";
import { Icon, type IconName } from "./Icon";

/** A registered surface's id widens this, so it is a string rather than the
 *  union it used to be. The built-in ids are still the only ones the baseline
 *  itself switches on. */
type View = string;

/** Where the built-ins sit, so a registered surface can ask for a place
 *  between two of them (25 → after Bucket, before Notes). Settings stays at
 *  the end; an extension asking for 100 still lands before it, because the
 *  sort is stable and Settings is appended last. */
// Time sits next to Plan: it is reached as often as the week is, and it
// was four tabs away. Custom surfaces order around these.
/** A registered surface declares its icon as a string (an emoji, today). Until
 *  the extension contract carries an icon name, the known surfaces are mapped
 *  here to a line icon; an unknown surface keeps the string it declared. */
const SURFACE_ICON: Record<string, IconName> = { relay: "relay" };
const ICON_NAMES = new Set<string>(["plan", "bucket", "notes", "habits", "time", "settings", "relay"]);
const isIconName = (s: string): s is IconName => ICON_NAMES.has(s);

const BUILT_IN_ORDER = { week: 10, time: 15, bucket: 20, notes: 30, habits: 40, settings: 90 } as const;

export default function Nav({
  current,
  onChange,
  hideCoach = false,
  onSearch,
}: {
  current: View;
  onChange: (v: View) => void;
  hideCoach?: boolean;
  /** Search sits inside the bar, just before Settings — the header's right
      edge had run out of room on a 360px phone. */
  onSearch?: () => void;
}) {
  const addonSettings = useAddonSettings();

  const builtIn: { id: View; icon: IconName | string; name: string; order: number }[] = [
    { id: "week", icon: "plan", name: "Plan", order: BUILT_IN_ORDER.week },
    { id: "bucket", icon: "bucket", name: "Bucket", order: BUILT_IN_ORDER.bucket },
    // The Slate has no tab — it opens from the Nowspace logo (App.tsx),
    // keeping the ambient surface out of the working navigation.
    { id: "notes", icon: "notes", name: "Notes", order: BUILT_IN_ORDER.notes },
    { id: "habits", icon: "habits", name: "Habits", order: BUILT_IN_ORDER.habits },
    { id: "time", icon: "time", name: "Time", order: BUILT_IN_ORDER.time },
    // Coach + Dashboard are parked (hidden even with an API key configured);
    // re-enable by restoring their entries here and the panels in App.tsx:
    // { id: "coaching", icon: "🧭", name: "Coach", order: 60 },
    // { id: "dashboard", icon: "📊", name: "Dashboard", order: 70 },
    { id: "settings", icon: "settings", name: "Settings", order: BUILT_IN_ORDER.settings },
  ];

  // Registered surfaces whose switch is on. Empty in the baseline, which is
  // why every one of these lines is a no-op until an extension is installed.
  const extra = surfaces()
    .filter((s) => surfaceEnabled(s, addonSettings))
    .map((s) => ({ id: s.id as View, icon: SURFACE_ICON[s.id] ?? s.icon, name: s.name, order: s.order ?? 80 }));

  const tabs = [...builtIn, ...extra].sort((a, b) => a.order - b.order);

  return (
    <nav className="flex flex-1 gap-1 p-1 rounded-lg" style={{ backgroundColor: "var(--bg-secondary)" }}>
      {tabs.filter((tab) => !(hideCoach && (tab.id === "coaching" || tab.id === "dashboard"))).map((tab) => (
        <React.Fragment key={`slot-${tab.id}`}>
        {tab.id === "settings" && onSearch && (
          <button
            onClick={onSearch}
            title="Search tasks — Plan week + Bucket (⌘K)"
            aria-label="Search tasks"
            className="flex-1 py-1 sm:py-2 px-1 sm:px-2 rounded-md leading-none transition-colors text-theme-secondary hover:text-theme"
          >
            <span className="flex flex-col items-center gap-0.5">
              <Icon name="search" size={18} />
              <span className="nav-label text-[9px] leading-none sm:hidden" style={{ color: "var(--text-secondary)" }}>Search</span>
            </span>
          </button>
        )}
        <button
          data-tour={tab.id}
          onClick={() => onChange(tab.id)}
          title={tab.name}
          aria-label={tab.name}
          aria-current={current === tab.id ? "page" : undefined}
          className={`flex-1 py-1 sm:py-2 px-1 sm:px-2 rounded-md leading-none transition-colors ${
            current === tab.id ? "text-theme-active" : "text-theme-secondary hover:text-theme"
          }`}
          style={
            current === tab.id
              ? { backgroundColor: "var(--accent-bg)", boxShadow: "inset 0 0 0 2px var(--accent)" }
              : undefined
          }
        >
          <span className="flex flex-col items-center gap-0.5">
            {isIconName(tab.icon)
              ? <Icon name={tab.icon} size={18} />
              : <span className="text-base leading-none">{tab.icon}</span>}
            <span className="nav-label text-[9px] leading-none sm:hidden" style={{ color: "var(--text-secondary)" }}>{tab.name}</span>
          </span>
        </button>
        </React.Fragment>
      ))}
    </nav>
  );
}
