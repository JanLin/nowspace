import { useEffect, useRef, useState } from "react";
import { surfaces, surfaceEnabled } from "../surfaces";
import { useAddonSettings } from "../appMode";
import type { Theme } from "../useTheme";
import { Icon, type IconName } from "./Icon";

/** A registered surface's id widens this, so it is a string rather than the
 *  union it used to be. The built-in ids are still the only ones the baseline
 *  itself switches on. */
type View = string;

/** A registered surface declares its icon as a string (an emoji, today). Until
 *  the extension contract carries an icon name, the known surfaces are mapped
 *  here to a line icon; an unknown surface keeps the string it declared. */
const SURFACE_ICON: Record<string, IconName> = { relay: "relay" };
const ICON_NAMES = new Set<string>(["plan", "bucket", "notes", "habits", "time", "relay"]);
const isIconName = (s: string): s is IconName => ICON_NAMES.has(s);

/** Where the built-in views sit, so a registered surface can ask for a place
 *  between two of them. The order is Plan, Bucket, Time, Notes, Habits:
 *  planning first, then the bucket it draws from, then the time it took
 *  (owner, 19 Dec 2026, revising the guide's Plan, Time, Bucket). An
 *  extension that is an activity of its own goes after all of them — Relay
 *  asks for 60 — so without it installed there is no gap to notice. Search
 *  and Settings are utilities, not places, and sit outside the bar. */
const BUILT_IN_ORDER = { week: 10, bucket: 20, time: 22, notes: 30, habits: 40 } as const;

/** Below this the header is the phone header: the compass, five views,
 *  Search and More. The same 768px the rest of the layout uses. */
const PHONE_MAX = 767;

function useIsPhone() {
  const q = `(max-width: ${PHONE_MAX}px)`;
  const [phone, setPhone] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setPhone(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [q]);
  return phone;
}

const THEME_LABEL: Record<Theme, string> = { system: "System", light: "Light", dark: "Dark" };
const NEXT_THEME: Record<Theme, Theme> = { system: "light", light: "dark", dark: "system" };

type Tab = { id: View; icon: IconName | string; name: string; order: number };

function TabIcon({ icon, size }: { icon: IconName | string; size: number }) {
  return isIconName(icon)
    ? <Icon name={icon} size={size} />
    : <span className="text-base leading-none" aria-hidden>{icon}</span>;
}

export default function Nav({
  current,
  onChange,
  hideCoach = false,
  onSearch,
  onSettings,
  theme,
  dark,
  onThemeChange,
}: {
  /** The view to light, or null for none — the Plan on today belongs to
   *  the compass, not the Plan tab. */
  current: View | null;
  onChange: (v: View) => void;
  hideCoach?: boolean;
  onSearch?: () => void;
  onSettings: () => void;
  theme: Theme;
  /** What the theme comes to right now: the switch shows the moon when dark
   *  is on and the sun when light is. */
  dark: boolean;
  onThemeChange: (t: Theme) => void;
}) {
  const addonSettings = useAddonSettings();
  const phone = useIsPhone();

  const builtIn: Tab[] = [
    { id: "week", icon: "plan", name: "Plan", order: BUILT_IN_ORDER.week },
    { id: "bucket", icon: "bucket", name: "Bucket", order: BUILT_IN_ORDER.bucket },
    { id: "time", icon: "time", name: "Time", order: BUILT_IN_ORDER.time },
    // The Slate has no tab — it opens from the Nowspace logo (App.tsx),
    // keeping the ambient surface out of the working navigation.
    { id: "notes", icon: "notes", name: "Notes", order: BUILT_IN_ORDER.notes },
    { id: "habits", icon: "habits", name: "Habits", order: BUILT_IN_ORDER.habits },
    // Coach + Dashboard are parked (hidden even with an API key configured);
    // re-enable by restoring their entries here and the panels in App.tsx.
  ];

  // Registered surfaces whose switch is on. Empty in the baseline, which is
  // why every one of these lines is a no-op until an extension is installed.
  const extra: Tab[] = surfaces()
    .filter((s) => surfaceEnabled(s, addonSettings))
    .map((s) => ({ id: s.id as View, icon: SURFACE_ICON[s.id] ?? s.icon, name: s.name, order: s.order ?? 80 }));

  const tabs = [...builtIn, ...extra]
    .sort((a, b) => a.order - b.order)
    .filter((tab) => !(hideCoach && (tab.id === "coaching" || tab.id === "dashboard")));

  return phone
    ? <PhoneNav tabs={tabs} current={current} onChange={onChange} onSearch={onSearch}
        onSettings={onSettings} theme={theme} onThemeChange={onThemeChange} />
    : <DesktopNav tabs={tabs} current={current} onChange={onChange} onSearch={onSearch}
        onSettings={onSettings} theme={theme} dark={dark} onThemeChange={onThemeChange} />;
}

/* ── Desktop: one bar of views, utilities on the right ─────────── */

function DesktopNav({ tabs, current, onChange, onSearch, onSettings, theme, dark, onThemeChange }: {
  tabs: Tab[]; current: View | null; onChange: (v: View) => void; onSearch?: () => void;
  onSettings: () => void; theme: Theme; dark: boolean; onThemeChange: (t: Theme) => void;
}) {
  const utility = "h-8 px-2.5 rounded-md inline-flex items-center justify-center transition-colors";
  const idle = "text-theme-secondary hover:text-theme hover:bg-theme-tertiary";
  const on = "text-theme-active bg-theme-active";
  return (
    <>
      {/* The bar shrinks rather than push Search, Settings and the theme
          switch off the right edge, and below the width six labelled tabs
          need it shows icons only (each keeps its tooltip). Asked of the
          bar itself, so a narrow window and a larger text size both count. */}
      <nav className="@container flex flex-1 min-w-0 gap-1 p-1 rounded-lg" aria-label="Views" style={{ backgroundColor: "var(--bg-secondary)" }}>
        {tabs.map((tab) => {
          const active = current === tab.id;
          return (
            <button
              key={tab.id}
              data-tour={tab.id}
              onClick={() => onChange(tab.id)}
              aria-label={tab.name}
              title={tab.name}
              aria-current={active ? "page" : undefined}
              className={`flex-1 min-w-0 h-8 px-2 rounded-md inline-flex items-center justify-center gap-[7px] text-[13px] leading-none transition-colors ${
                active ? "text-theme-active font-semibold" : "font-medium text-theme-secondary hover:text-theme"
              }`}
              style={active ? { backgroundColor: "var(--bg-active)", boxShadow: "inset 0 0 0 2px var(--accent)" } : undefined}
            >
              <TabIcon icon={tab.icon} size={18} />
              <span className={`nav-label truncate hidden ${tabs.length > 5 ? "@[36rem]:inline" : "@[30rem]:inline"}`}>{tab.name}</span>
            </button>
          );
        })}
      </nav>
      <div className="flex items-center gap-1 shrink-0">
        {onSearch && (
          <button onClick={onSearch} className={`${utility} ${idle}`}
            title="Search tasks — Plan week + Bucket (⌘K)" aria-label="Search tasks">
            <Icon name="search" size={18} />
          </button>
        )}
        <button onClick={onSettings} data-tour="settings"
          className={`${utility} ${current === "settings" ? on : idle}`}
          aria-current={current === "settings" ? "page" : undefined}
          title="Settings" aria-label="Settings">
          <Icon name="settings" size={18} />
        </button>
        <button onClick={() => onThemeChange(dark ? "light" : "dark")}
          className={`${utility} ${idle}`}
          title={`${dark ? "Dark" : "Light"} is on${theme === "system" ? ", following the device" : ""} — switch to ${dark ? "light" : "dark"}. Settings can follow the device again.`}
          aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}>
          <Icon name={dark ? "theme-dark" : "theme-light"} size={18} />
        </button>
      </div>
    </>
  );
}

/* ── Phone: five views, Search and More ───────────────────────── */

/** Views that live in More on a phone rather than in the bar. Habits stays
 *  one tap away on the Plan view through its chip. */
const IN_MORE = new Set(["habits"]);

function PhoneNav({ tabs, current, onChange, onSearch, onSettings, theme, onThemeChange }: {
  tabs: Tab[]; current: View | null; onChange: (v: View) => void; onSearch?: () => void;
  onSettings: () => void; theme: Theme; onThemeChange: (t: Theme) => void;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const barTabs = tabs.filter((t) => !IN_MORE.has(t.id));
  const moreTabs = tabs.filter((t) => IN_MORE.has(t.id));
  const moreActive = current === "settings" || moreTabs.some((t) => t.id === current);

  useEffect(() => {
    if (!moreOpen) return;
    const outside = (e: PointerEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setMoreOpen(false); };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", esc); };
  }, [moreOpen]);

  const item = (active: boolean) =>
    `flex-1 min-w-0 min-h-[44px] px-0.5 rounded-md flex flex-col items-center justify-center gap-0.5 leading-none transition-colors ${
      active ? "text-theme-active" : "text-theme-secondary hover:text-theme"
    }`;
  const ring = { backgroundColor: "var(--bg-active)", boxShadow: "inset 0 0 0 2px var(--accent)" };
  const row = "w-full min-h-[44px] px-3 flex items-center gap-2.5 text-sm text-left transition-colors hover:bg-theme-tertiary";

  return (
    <nav className="flex flex-1 gap-0.5 p-0.5 rounded-lg min-w-0" aria-label="Views" style={{ backgroundColor: "var(--bg-secondary)" }}>
      {barTabs.map((tab) => {
        const active = current === tab.id;
        return (
          <button key={tab.id} data-tour={tab.id} onClick={() => onChange(tab.id)}
            aria-current={active ? "page" : undefined} aria-label={tab.name}
            className={item(active)} style={active ? ring : undefined}>
            <TabIcon icon={tab.icon} size={18} />
            <span className="nav-label text-[9px] max-w-full truncate">{tab.name}</span>
          </button>
        );
      })}
      {onSearch && (
        <button onClick={onSearch} className={item(false)} aria-label="Search tasks" title="Search tasks">
          <Icon name="search" size={18} />
          <span className="nav-label text-[9px] max-w-full truncate">Search</span>
        </button>
      )}
      <div className="relative flex flex-1 min-w-0" ref={moreRef}>
        <button data-tour="more" onClick={() => setMoreOpen((o) => !o)}
          aria-haspopup="menu" aria-expanded={moreOpen} aria-label="More"
          className={item(moreActive)} style={moreActive ? ring : undefined}>
          <Icon name="more" size={18} />
          <span className="nav-label text-[9px] max-w-full truncate">More</span>
        </button>
        {moreOpen && (
          <div role="menu" className="absolute right-0 top-full mt-1 z-50 w-48 py-1 rounded-lg shadow-lg overflow-hidden"
            style={{ backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border-strong)" }}>
            {moreTabs.map((tab) => (
              <button key={tab.id} role="menuitem" data-tour={tab.id}
                onClick={() => { onChange(tab.id); setMoreOpen(false); }}
                className={`${row} ${current === tab.id ? "text-theme-active" : "text-theme"}`}>
                <TabIcon icon={tab.icon} size={18} />{tab.name}
              </button>
            ))}
            <button role="menuitem" data-tour="settings" onClick={() => { onSettings(); setMoreOpen(false); }}
              className={`${row} ${current === "settings" ? "text-theme-active" : "text-theme"}`}>
              <Icon name="settings" size={18} />Settings
            </button>
            {/* Theme cycles System, Light, Dark and says where it is now.
                The menu stays open, so the change can be seen and undone. */}
            <button role="menuitem" onClick={() => onThemeChange(NEXT_THEME[theme])}
              className={`${row} text-theme`} aria-label={`Theme: ${THEME_LABEL[theme]} — change`}>
              <Icon name={theme === "dark" ? "theme-dark" : "theme-light"} size={18} />
              <span className="flex-1">Theme</span>
              <span className="text-xs text-theme-secondary">{THEME_LABEL[theme]}</span>
            </button>
          </div>
        )}
      </div>
    </nav>
  );
}
