import React, { useState, useRef, useMemo, useEffect, useLayoutEffect } from "react";
import type { RefObject } from "react";
import { api, isOffline, SYNCED_EVENT, type WeekPlanResponse, type DayTasks, type Task, type TaskLink, type Habit, type TimeEntry } from "../api";
import { OFFLINE_MTIME } from "../offline";
import NotesPanel from "./NotesPanel";
import DiaryPanel from "./DiaryPanel";
import NoteFilePicker from "./NoteFilePicker";
import WeekPicker from "./WeekPicker";
import TaskCheck from "./TaskCheck";
import { Icon, Disclosure } from "./Icon";
import { Cluster, CLUSTER_LABEL, useFoldedClusters, useOneRowClusters, useWide } from "../clusters";
import VaultBrowser, { type VaultBrowserState } from "./VaultBrowser";
import HabitStrip, { type HabitTime } from "./HabitStrip";
import { shiftTime } from "../timefmt";
import { markDone as markAPDone, markHarvested, markOpen, canonicalGroup } from "../actionPoints";
import { weekSources, externalRef, WEEK_CHANGED_EVENT } from "../surfaces";
import { resolveLink, longPressProps } from "../links";
import EditInput, { rememberPress } from "./EditInput";
import { sameWeek } from "../samePlan";
import { visibleViewportBottom } from "../caretView";
import { useAppMode } from "../appMode";
import {
  type CtxName, type CtxMap, type CtxTags, type CtxSelection, CTX_TOKEN_RE, DEFAULT_CTX_TAGS,
  ctxTokenOf, ctxEdgeColor, ctxChipClass, allContextNames,
  stripCtxTokens, stripGroupCtxTag, stripBucketMeta, linksToKeep, BUCKET_META_RE, isPinnedText, isEpicText, resolveContext, ctxFeatureEnabled,
  taskVisibleInCtxSelection, loadCtxSelection, saveCtxSelection, dueHorizon, parseSub,
} from "../contexts";
import { PLAN_HOME_EVENT, PLAN_OPEN_EVENT, PLAN_AT_HOME_EVENT, LAST_MULTIDAY_KEY } from "../planEvents";

/** Whether the habit strip is unfolded. Per device, like the text size —
 *  it is about this screen, not something the vault should carry to every
 *  other installation. */
const HABITS_OPEN_KEY = "nowspace-habits-open";

const PRIORITY_BADGE: Record<string, string> = {
  A: "bg-[var(--pri-a-bg)] text-[var(--pri-a-text)]",
  B: "bg-[var(--pri-b-bg)] text-[var(--pri-b-text)]",
  C: "bg-[var(--pri-c-bg)] text-[var(--pri-c-text)]",
  D: "bg-[var(--pri-d-bg)] text-[var(--pri-d-text)] ring-1 ring-inset ring-[var(--pri-d-border)]",
};

const PRIORITIES = ["A", "B", "C", "D"] as const;

const DAY_SHORT = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** How much a row has had to give up to stay on one line: 0 is nothing,
 *  and each step up is one more thing the caller drops.
 *
 *  Measured, not guessed from the window. The day's info bar lives in a
 *  column the notes panel halves, so the window can be a comfortable
 *  1100px while the row itself has 509 — and whether that is enough
 *  depends on what the row is carrying: a Diary button, two digits of
 *  task count, how many habits are on track. The row knows. The same
 *  wrap test the toolbar clusters use: compare the row's height to its
 *  tallest child, because the row centres them and a short child sits at
 *  a different offsetTop on the very same line. */
function useRowCuts(ref: RefObject<HTMLElement | null>, max: number): number {
  const [cuts, setCuts] = useState(0);
  // The width at which each cut was made, so growing back can be tried
  // once and only once per width. Without it the row gives a cut back,
  // wraps, cuts again, and does it on every render for ever.
  const cutAt = useRef<number[]>([]);
  useLayoutEffect(() => {
    const row = ref.current;
    if (!row) return;
    const fit = () => {
      const kids = (Array.from(row.children) as HTMLElement[])
        .filter((el) => el.offsetParent !== null && el.offsetWidth > 0);
      if (kids.length < 2) return;
      const tallest = Math.max(...kids.map((el) => el.offsetHeight));
      const w = row.clientWidth;
      // The pinned bar has padding of its own; that is not a second line.
      const cs = getComputedStyle(row);
      const inner = row.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
      if (inner > tallest + 2) {
        setCuts((c) => { if (c >= max) return c; cutAt.current[c] = w; return c + 1; });
      } else if (cuts > 0 && w > (cutAt.current[cuts - 1] ?? Infinity)) {
        setCuts((c) => Math.max(0, c - 1));
      }
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(row);
    return () => ro.disconnect();
  });
  return cuts;
}

/** Slide an open menu left until it clears the right edge of the screen: the
 *  button it hangs from can sit anywhere on a phone's row. Used as a ref, so
 *  it measures again whenever the menu's content changes. */
function keepOnScreen(el: HTMLElement | null) {
  if (!el) return;
  el.style.transform = "";
  const zoom = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ui-zoom")) || 1;
  const over = el.getBoundingClientRect().right + 8 - document.documentElement.getBoundingClientRect().right;
  if (over > 0) el.style.transform = `translateX(${-Math.ceil(over / zoom)}px)`;
}

// Lowercase day names, the form the week file and the carry-forward route use.
const DAY_NAMES = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

const DAY_LABELS: Record<string, string> = {
  monday: "Mon", tuesday: "Tue", wednesday: "Wed", thursday: "Thu",
  friday: "Fri", saturday: "Sat", sunday: "Sun",
};

const PILLAR_ICONS: Record<string, { symbol: string; title: string }> = {
  social: { symbol: "\u{1F91D}", title: "Social connection" },
  recovery: { symbol: "\u{1F9D8}", title: "Recovery" },
  play: { symbol: "\u{1F3AE}", title: "Purposeful play / tinkering" },
  progress: { symbol: "\u{1F4CA}", title: "Structured progress" },
  longterm: { symbol: "\u{1F3AF}", title: "Long term goals" },
};

type ViewMode = "day" | "2day" | "3day" | "5day" | "7day" | "weekend";

/** How many day columns each view shows. A span (Mon-Fri, Full week,
 *  Weekend) always shows this many and scrolls if it must; a window
 *  (2 Day, 3 Day) may show fewer — see the `columns` calculation. */
const VIEW_COLUMNS: Record<ViewMode, number> = { day: 1, "2day": 2, "3day": 3, "5day": 5, "7day": 7, weekend: 2 };

const VIEW_LABELS: Record<ViewMode, string> = {
  day: "Day", "2day": "2 Day", "3day": "3 Day", "5day": "Mon-Fri", "7day": "Full week", weekend: "Weekend",
};

/** Below this a column is down to a word or two per line, and a day view
 *  that can't show a task's text isn't showing the day. */
const MIN_COLUMN_PX = 120;

/** The Plan toolbar's parts, and the order they move into the More menu
 *  when the row is out of room: the pin first, View last. */
type ToolbarId = "goals" | "tag" | "filter" | "view" | "pin";
const TOOLBAR_OVERFLOW_ORDER: ToolbarId[] = ["pin", "filter", "tag", "goals", "view"];
const TOOLBAR_LABEL: Record<ToolbarId, string> = { goals: "Goals", tag: "Tag", filter: "Filter", view: "View", pin: "Pin" };

/** Below this a multi-day column clamps task text to two lines. */
const CLAMP_BELOW_PX = 240;

/** Usable width in the app's own pixels. Text size is applied as CSS zoom, so
 *  the room a column actually has is the screen divided by that — which is why
 *  turning the text up has to take a column away rather than squeeze three. */
function useContentWidth(): number {
  const read = () => {
    const zoom = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ui-zoom")) || 1;
    return window.innerWidth / zoom;
  };
  const [width, setWidth] = useState(read);
  useEffect(() => {
    const update = () => setWidth(read());
    window.addEventListener("resize", update);
    window.addEventListener("ui-scale-changed", update);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("ui-scale-changed", update);
    };
  }, []);
  return width;
}

const GRID_COLS: Record<number, string> = {
  1: "grid-cols-1", 2: "grid-cols-2", 3: "grid-cols-3",
  4: "grid-cols-4", 5: "grid-cols-5", 6: "grid-cols-6", 7: "grid-cols-7",
};

const MD_LINK_RE = /\[([^\]]+)\]\(([^)]+)\)/g;

/** Render text with markdown links as clickable <a> elements */
function renderLinkedText(text: string) {
  const parts: React.ReactNode[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  const re = new RegExp(MD_LINK_RE);
  while ((match = re.exec(text)) !== null) {
    if (match.index > lastIdx) parts.push(text.slice(lastIdx, match.index));
    parts.push(
      <a
        key={match.index}
        href={match[2]}
        target="_blank"
        rel="noopener noreferrer"
        onClick={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.stopPropagation()}
        className="text-theme-active underline hover:text-theme-active"
      >
        {match[1]}
      </a>
    );
    lastIdx = re.lastIndex;
  }
  if (lastIdx < text.length) parts.push(text.slice(lastIdx));
  if (parts.length === 1 && typeof parts[0] === "string") return <>{text}</>;
  return <>{parts}</>;
}

/** Parse group prefix from task text. "Rotary: do X" => { group: "Rotary", label: "do X" }.
    Inline group teaching tags are transparent: "wallet@w: do X" groups as "wallet". */
function parseGroup(rawText: string): { group: string; label: string } {
  const text = stripGroupCtxTag(rawText);
  const idx = text.indexOf(":");
  if (idx > 1 && idx < 30) {
    const group = text.slice(0, idx).trim();
    const label = text.slice(idx + 1).trim();
    if (group && group.length > 1 && label && !/^[A-Da-d]\d*$/.test(group) && !group.includes("[") && !group.endsWith("http") && !group.endsWith("https")) return { group, label };
  }
  return { group: "", label: text };
}

/** Get display text for a task, stripping [[wiki links]] if clean_text is available */
/** What the backend would have parsed out of a task's text. A task made in
    the browser has to carry the same two fields, or its [[note]] shows as
    raw brackets with no 🔗 until the next reload re-reads the file: the row
    renders clean_text and takes its link icon from links. Mirrors
    _extract_wiki_links in obsidian_reader.py. */
function withWikiLinks(text: string): { clean_text: string; links: TaskLink[] } {
  const links: TaskLink[] = [];
  for (const m of text.matchAll(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g)) {
    links.push({ name: m[1].trim(), display_text: m[2]?.trim() || undefined });
  }
  return { clean_text: links.length ? text.replace(/\[\[[^\]]+\]\]/g, "").trim() : "", links };
}

function getDisplayText(task: Task): string {
  // clean_text has [[...]] stripped; fall back to parsing the label from group prefix
  const base = task.clean_text || task.text;
  // stripBucketMeta: scheduled items carry their size as a ~es/~em/~el token
  // (it survives the round trip back to the bucket) — never shown
  return stripBucketMeta(stripCtxTokens(parseGroup(base).label));
}

/** Collect all unique group names across all days */
function collectGroups(days: DayTasks[]): string[] {
  const groups = new Set<string>();
  for (const day of days) {
    for (const task of day.tasks) {
      const { group } = parseGroup(task.text);
      if (group) groups.add(group);
    }
  }
  return Array.from(groups).sort();
}

/** Reorder tasks within a day: move all tasks of moveGroup before targetGroup */
/** Lift every task of `groupName` out of the day and put it back at `targetIdx`
 *  — an index into the day with those tasks removed. Nothing else moves.
 *
 *  This used to rebuild the whole day from a name-keyed map, which quietly
 *  merged every run of every name — including the ungrouped ones, whose key is
 *  "". Loose tasks scattered through the day all collected at the first one
 *  the moment any group was dragged, which is not what dragging a group says.
 *  Only the dragged group gathers now; every other task keeps its neighbours. */
function moveGroupTo(tasks: Task[], groupName: string, targetIdx: number): Task[] {
  const isMoving = (t: Task) => parseGroup(t.text).group === groupName;
  const moved = tasks.filter(isMoving);
  if (!moved.length) return tasks;
  const rest = tasks.filter((t) => !isMoving(t));
  const at = Math.max(0, Math.min(targetIdx, rest.length));
  return [...rest.slice(0, at), ...moved, ...rest.slice(at)];
}

function reorderGroups(tasks: Task[], moveGroup: string, targetGroup: string, before: boolean): Task[] {
  const isMoving = (t: Task) => parseGroup(t.text).group === moveGroup;
  const rest = tasks.filter((t) => !isMoving(t));
  const hits = rest
    .map((t, i) => (parseGroup(t.text).group === targetGroup ? i : -1))
    .filter((i) => i >= 0);
  if (!hits.length) return tasks;
  return moveGroupTo(tasks, moveGroup, before ? hits[0] : hits[hits.length - 1] + 1);
}

/** Compute per-priority sequence numbers, e.g. A1, A2, B1, C1, C2 */
function computeSeqNumbers(tasks: Task[]): Map<number, number> {
  const counters: Record<string, number> = {};
  const result = new Map<number, number>();
  tasks.forEach((task, i) => {
    const p = task.priority || "C";
    counters[p] = (counters[p] || 0) + 1;
    result.set(i, counters[p]);
  });
  return result;
}

const PRIORITY_ORDER_MAP: Record<string, number> = { A: 0, B: 1, C: 2, D: 3 };

/** Sort tasks by priority (A > B > C > D), active before done */
function sortTasksByPriority(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => {
    const pa = PRIORITY_ORDER_MAP[a.priority] ?? 4;
    const pb = PRIORITY_ORDER_MAP[b.priority] ?? 4;
    if (pa !== pb) return pa - pb;
    if (a.done !== b.done) return a.done ? 1 : -1;
    return 0;
  });
}

/** Move a group to the start or end position within a day */
function moveGroupToPosition(tasks: Task[], groupName: string, position: 'start' | 'end'): Task[] {
  // "end" means after everything else, ungrouped tasks included — that is what
  // the bar at the foot of the list points at.
  return moveGroupTo(tasks, groupName, position === 'start' ? 0 : tasks.length);
}

/** Auto-focus input when it appears */
/** ISO date of the viewed day: Monday of the current real week + offset weeks + day index */
function viewedDateISO(weekOffset: number, dayIdx: number): string {
  const now = new Date();
  const d = new Date(now);
  d.setDate(now.getDate() - ((now.getDay() + 6) % 7) + weekOffset * 7 + dayIdx);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function AutoFocusInput({
  onSubmit,
  onCancel,
  placeholder,
  className,
}: {
  onSubmit: (text: string) => void;
  onCancel: () => void;
  placeholder?: string;
  className?: string;
}) {
  // Uncontrolled on purpose: Samsung/GBoard keyboards type through an IME
  // composition, and React writing `value` back each keystroke desyncs it —
  // insertions survive but backspace gets swallowed. The DOM owns the text;
  // we only read it on submit. The autocomplete/correct attrs keep the
  // keyboard out of composition mode where possible.
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    ref.current?.focus();
  }, []);

  const submit = () => {
    const trimmed = (ref.current?.value || "").trim();
    if (trimmed) {
      onSubmit(trimmed);
      if (ref.current) ref.current.value = "";
    } else {
      onCancel();
    }
  };

  return (
    <input
      ref={ref}
      type="text"
      defaultValue=""
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) submit();
        if (e.key === "Escape") onCancel();
      }}
      onBlur={submit}
      placeholder={placeholder || "New task... (prefix: for group)"}
      className={className || "w-full text-[11px] px-1.5 py-1 border border-[var(--accent)]/40 rounded bg-card outline-none focus:ring-1 focus:ring-[var(--accent)]"}
    />
  );
}

export default function WeekPlan({ onOpenNote }: { onOpenNote: (path: string, name: string) => void }) {
  const [data, setData] = useState<WeekPlanResponse | null>(null);
  // Latest week for listeners registered once (the reveal below): the
  // reveal effect has no deps, so `data` in its closure is the mount's.
  const weekDataRef = useRef<WeekPlanResponse | null>(null);
  weekDataRef.current = data;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  // A link added while the notes panel is closed lands somewhere you can't
  // see. Saying so briefly is the difference between "it went in" and "did
  // that do anything?" — it is not a notification about work, and nothing
  // counts it.
  const [linkAdded, setLinkAdded] = useState("");
  useEffect(() => {
    if (!linkAdded) return;
    const t = setTimeout(() => setLinkAdded(""), 2600);
    return () => clearTimeout(t);
  }, [linkAdded]);
  /** How much is selected in the day's notes right now.
   *
   *  The sidebar offers to file text away only while there is text to
   *  file, so it has to know. The notes panel says so as the selection
   *  changes; nothing here reads the text itself. */
  const [notesSelection, setNotesSelection] = useState(0);
  const [movedTo, setMovedTo] = useState<{ path: string; name: string } | null>(null);
  useEffect(() => {
    const onSel = (e: Event) => setNotesSelection(((e as CustomEvent).detail?.chars as number) || 0);
    const onMoved = (e: Event) => {
      setMovedTo((e as CustomEvent).detail as { path: string; name: string });
      setNotesSelection(0);
    };
    const onFailed = (e: Event) => {
      const d = (e as CustomEvent).detail as { name: string };
      setError(`Couldn't move that into ${d?.name || "the note"} — it is still in the day's notes`);
    };
    window.addEventListener("scratchpad-selection", onSel);
    window.addEventListener("vault-moved", onMoved);
    window.addEventListener("vault-move-failed", onFailed);
    return () => {
      window.removeEventListener("scratchpad-selection", onSel);
      window.removeEventListener("vault-moved", onMoved);
      window.removeEventListener("vault-move-failed", onFailed);
    };
  }, []);
  useEffect(() => {
    if (!movedTo) return;
    const t = setTimeout(() => setMovedTo(null), 6000);
    return () => clearTimeout(t);
  }, [movedTo]);
  const [weekOffset, setWeekOffset] = useState(0);
  const { funnel: funnelOn } = useAppMode();
  const [viewMode, setViewMode] = useState<ViewMode>("day");
  const contentWidth = useContentWidth();
  const [selectedDayIdx, setSelectedDayIdx] = useState<number>(() => {
    const jsDay = new Date().getDay();
    return jsDay === 0 ? 6 : jsDay - 1;
  });
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [autoSavePaused, setAutoSavePaused] = useState(false);
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [priorityMenu, setPriorityMenu] = useState<{ day: number; task: number } | null>(null);
  // While this is on, the badge menu's weekday row targets the week next door
  // instead of this one — one toggle rather than a second row of seven
  // buttons. Always off when a menu opens: moving a week is deliberate.
  const [crossWeek, setCrossWeek] = useState(false);
  // Bucket-panel badge menu (keyed by full-bucket index)
  const [panelPrioMenu, setPanelPrioMenu] = useState<number | null>(null);
  // Carry-panel badge menu (keyed by carry index)
  const [carryPrioMenu, setCarryPrioMenu] = useState<number | null>(null);
  // Which group header has its move-to-day picker open
  const [groupDayMenu, setGroupDayMenu] = useState<{ dayIdx: number; group: string } | null>(null);
  // Which task has its ⋯ actions open (narrow rows only — wide ones show the
  // strip and never need it)
  const [actionMenu, setActionMenu] = useState<{ dayIdx: number; taskIdx: number } | null>(null);
  const [groupPicker, setGroupPicker] = useState<{ dayIdx: number; taskIdx: number } | null>(null);
  /** The week calendar, opened from the week label. The toolbar arrows are
   *  for the week next door; this is for a week in March. */
  const [weekPickerOpen, setWeekPickerOpen] = useState(false);
  /** Week labels that have a file, so the calendar can grey out the rest.
   *  null until asked, and after an older backend that has no such route. */
  const [availableWeeks, setAvailableWeeks] = useState<Set<string> | null>(null);
  /** The View chip's menu (Plan top row). */
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  /** Toolbar items that did not fit on the row, and the More menu that
   *  holds them (Plan top row: one line at every width). */
  const [toolbarMoved, setToolbarMoved] = useState<ToolbarId[]>([]);
  const [toolbarMoreOpen, setToolbarMoreOpen] = useState(false);
  // Any click outside the badge/menu dismisses the pickers (same pattern as
  // the Bucket tab) — wrappers carry .plan-pop so in-menu clicks survive
  useEffect(() => {
    if (!priorityMenu && panelPrioMenu === null && carryPrioMenu === null && !groupDayMenu && !actionMenu && !groupPicker && !weekPickerOpen && !viewMenuOpen && !toolbarMoreOpen) return;
    const closeAll = () => {
      setPriorityMenu(null);
      setPanelPrioMenu(null);
      setCarryPrioMenu(null);
      setGroupDayMenu(null);
      setActionMenu(null);
      setGroupPicker(null);
      setWeekPickerOpen(false);
      setViewMenuOpen(false);
      setToolbarMoreOpen(false);
    };
    const close = (e: MouseEvent) => {
      if (!(e.target as Element | null)?.closest?.(".plan-pop")) closeAll();
    };
    // Escape closes them too. Opening one of these by mistake — the 🏷 group
    // list especially — left no way out but picking something.
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") closeAll(); };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", onKey);
    };
  }, [priorityMenu, panelPrioMenu, carryPrioMenu, groupDayMenu, actionMenu, groupPicker, weekPickerOpen, viewMenuOpen, toolbarMoreOpen]);
  const [groupView, setGroupView] = useState(true);
  const [filterGroup, setFilterGroup] = useState<string | null>(null);
  const [showCompleted, setShowCompleted] = useState(false);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());

  // Contexts: group→context mapping from config; empty = feature off
  const [ctxMap, setCtxMap] = useState<CtxMap>({});
  // Tag letters → context names (@w → work, plus user-defined like @f → fun)
  const [ctxTags, setCtxTags] = useState<CtxTags>(DEFAULT_CTX_TAGS);
  // Selection is a set of contexts (multi-select); empty = show everything
  const [ctxSel, setCtxSelState] = useState<CtxSelection>(loadCtxSelection);
  const ctxEnabled = ctxFeatureEnabled(ctxMap);
  const setCtxSel = (sel: CtxSelection) => {
    setCtxSelState(sel);
    saveCtxSelection(sel);
  };
  // Functional update so rapid successive toggles never work from stale state
  const toggleCtx = (name: CtxName) => {
    setCtxSelState((prev) => {
      const next = prev.includes(name) ? prev.filter((c) => c !== name) : [...prev, name];
      saveCtxSelection(next);
      return next;
    });
  };

  // A task is visible when its context is selected (empty selection = all);
  // pinned personal/volunteer tasks also surface while Work is selected
  const taskVisibleInMode = (text: string): boolean => taskVisibleInCtxSelection(text, ctxSel, ctxMap, ctxTags);

  // Habits: gentle chips above the day/grid (current week only)
  const [habits, setHabits] = useState<Habit[]>([]);
  const refreshHabits = () => {
    // Paused habits leave the Plan tab entirely: no chip, not in "on track"
    api.getHabits().then((r) => setHabits(r.found ? r.habits.filter((h) => !h.paused) : [])).catch(() => {});
  };

  // Time tracking: one running entry, surfaced as a status-bar chip
  const [runningTime, setRunningTime] = useState<TimeEntry | null>(null);
  const [timeAdjustOpen, setTimeAdjustOpen] = useState(false);
  const [timeAdjustVal, setTimeAdjustVal] = useState("");
  const [timeAdjustText, setTimeAdjustText] = useState("");
  const [, setTimeTick] = useState(0);
  const refreshTime = () => {
    api.getTimeLog().then((r) => setRunningTime(r.running)).catch(() => {});
  };
  /** A task, as the time log should record it.
   *
   *  The two tabs name the same idea with different punctuation, because
   *  each grew to fit its own storage. A task carries its sub-group inside
   *  its label — "Acme: /onboarding: call Sam" — so that the group heading in
   *  the week file stays untouched. A time entry has no heading to work
   *  with, so it carries both in the prefix: "Acme/onboarding: call Sam".
   *
   *  Passed through verbatim the task form reads as no sub-project at all —
   *  "Acme" with a label that happens to start with a slash — so the
   *  hours never reach the sub-project they were worked on. Translating here
   *  keeps each tab's own grammar intact: this is the one place a task
   *  becomes a time entry. */
  const trackedTextOf = (task: Task): string => {
    const raw = stripBucketMeta(stripCtxTokens(task.text));
    const { group, label } = parseGroup(raw);
    const { sub, label: bare } = parseSub(label);
    return group && sub ? `${group}/${sub}: ${bare}` : raw;
  };
  const startTrackingText = async (text: string) => {
    try {
      const r = await api.startTime(text);
      setRunningTime(r.running);
      window.dispatchEvent(new CustomEvent("time-changed"));
    } catch { /* backend down — chip stays as-is */ }
  };
  const startTracking = (task: Task) => startTrackingText(trackedTextOf(task));

  /** A group's own clock, for the hour that belongs to the whole of Rotary
   *  rather than to one task in it.
   *
   *  Time entries are nothing but text, and the Time tab only attributes one
   *  to a company when it reads "Company: label" — so the group needs a
   *  label. "general" is the one that was already being typed by hand, as a
   *  dummy TASK, which is what this replaces. Writing a real label rather
   *  than a bare "Rotary:" also means an OLD installation across a Syncthing
   *  skew still counts the hour against Rotary instead of filing it as
   *  uncategorised. */
  const GROUP_TRACK_LABEL = "general";
  const groupTrackText = (groupName: string) => `${groupName}: ${GROUP_TRACK_LABEL}`;
  const stopTracking = async () => {
    try {
      await api.stopTime();
      setRunningTime(null);
      setTimeAdjustOpen(false);
      window.dispatchEvent(new CustomEvent("time-changed"));
    } catch { /* ignore */ }
  };
  const adjustTracking = async (patch: { start?: string; text?: string }) => {
    try {
      const r = await api.adjustTime(patch);
      setRunningTime(r.running);
      setTimeAdjustOpen(false);
      window.dispatchEvent(new CustomEvent("time-changed"));
    } catch { /* invalid time — leave popover open */ }
  };

  // Inline add state
  // atTop: the input belongs ABOVE a group's first row rather than below the
  // row named by afterIdx. It needs its own flag because afterIdx alone is
  // ambiguous — the top of the first group in a day is afterIdx -1, which is
  // also the day's own "+ Add task" row.
  const [addingAt, setAddingAt] = useState<{ dayIdx: number; afterIdx: number; group?: string | null; atTop?: boolean } | null>(null);
  // The task just added stays selected — its row keeps its actions showing, so
  // the priority it deserves is one tap away instead of a hunt back down the
  // list. Held by text rather than index: sorting moves the row immediately.
  const [selectedTask, setSelectedTask] = useState<{ dayIdx: number; text: string } | null>(null);

  // Drag state — supports both task and group dragging
  const dragRef = useRef<{ fromDay: number; fromIdx: number; group: string | null } | null>(null);
  const dragGroupRef = useRef<{ fromDay: number; groupName: string } | null>(null);
  // zone disambiguates indicators that share the same raw index: "task" lights a
  // row's top border, "gap" lights a standalone between-groups bar, "end" the
  // end-of-list bar. Exactly one indicator may render for a given dropTarget.
  type DropTarget = { day: number; idx: number; zone?: "task" | "gap" | "end" } | null;
  const [dropTarget, setDropTargetState] = useState<DropTarget>(null);
  // The same value in a ref, and the ref is what the DROP reads. A real drag
  // fires its last dragover and the drop back to back, in one frame: the state
  // set by that dragover has not committed yet, so the drop handler still
  // closes over the previous one and the task lands where the pointer WAS —
  // usually one row short, which reads as "it refuses to move". Group drags
  // never had this because they carry their target in a ref already.
  const dropTargetRef = useRef<DropTarget>(null);
  const setDropTarget = (v: DropTarget) => { dropTargetRef.current = v; setDropTargetState(v); };
  const [dropGroupTarget, setDropGroupTarget] = useState<{ day: number; groupName: string } | null>(null);
  const [editingTask, setEditingTask] = useState<{ dayIdx: number; taskIdx: number } | null>(null);
  const [expandedSubtasks, setExpandedSubtasks] = useState<Set<string>>(new Set());
  const [editingSubtask, setEditingSubtask] = useState<{ dayIdx: number; taskIdx: number; subIdx: number } | null>(null);
  const [addingSubtask, setAddingSubtask] = useState<{ dayIdx: number; taskIdx: number } | null>(null);
  const [addSubAfter, setAddSubAfter] = useState<number | null>(null); // insert after this sub-task index
  const [subDropTarget, setSubDropTarget] = useState<{ dayIdx: number; taskIdx: number; subIdx: number } | null>(null);

  // Desktop notifications
  const notifPermission = useRef<NotificationPermission>(
    typeof Notification !== "undefined" ? Notification.permission : "denied"
  );
  useEffect(() => {
    if (typeof Notification !== "undefined" && Notification.permission === "default") {
      Notification.requestPermission().then((p) => { notifPermission.current = p; });
    }
  }, []);
  const sendNotification = (title: string, body: string, tag?: string) => {
    if (notifPermission.current !== "granted") return;
    try {
      const n = new Notification(title, { body, icon: "🍅", tag: tag ?? title, requireInteraction: true });
      n.onclick = () => { window.focus(); n.close(); };
    } catch { /* Safari/iOS fallback — ignore */ }
  };

  // Pomodoro state
  const [pomodoroPrompt, setPomodoroPrompt] = useState<{ dayIdx: number; taskIdx: number; taskText: string } | null>(null);
  const [pomodoro, setPomodoro] = useState<{
    taskIdx: number;
    dayIdx: number;
    taskText: string;
    duration: number;
    remaining: number;
    graceUsed: boolean;
    graceRemaining: number;
    state: "running" | "grace" | "break" | "breakRunning" | "done";
    startedAt: number;
  } | null>(null);
  const [pomodoroPos, setPomodoroPos] = useState<{ x: number; y: number } | null>(null);
  // Ultra focus: cover every other task with a redaction curtain. It holds
  // the task it is covering FOR, rather than reading it off the pomodoro —
  // a curtain and a timer are two different answers to "I can't settle", and
  // needing the timer to get the curtain meant picking a length you didn't
  // want. Lifts on any navigation, and with the pomodoro when it was that
  // task's timer that ended.
  const [ultraFocus, setUltraFocus] = useState<{ dayIdx: number; taskIdx: number; taskText: string } | null>(null);
  const pomodoroDragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null);

  // Bucket state
  const [bucketCount, setBucketCount] = useState(0);
  const [bucketHighlight, setBucketHighlight] = useState(false);
  const [bucketOpen, setBucketOpen] = useState(false);
  const [bucketTasks, setBucketTasks] = useState<import("../api").BucketTask[]>([]);
  // Collapsed rather than expanded: the panel is for finding something to
  // schedule, and a list of group names with the tasks hidden behind them
  // means opening every one to see what's there. Groups start open; what
  // you fold away stays folded.
  const [bucketCollapsedGroups, setBucketCollapsedGroups] = useState<Set<string>>(new Set());
  // Horizon lens for the bucket sheet. Opens on "n" — planning this week
  // means this week's shelf; nw/m/– are one tap away, never hidden.
  const [bucketHz, setBucketHz] = useState<"" | "n" | "nw" | "m" | "none">("n");
  const bucketQuickAddRef = useRef<HTMLInputElement>(null);
  const [bucketAddingGroup, setBucketAddingGroup] = useState<string | null>(null);
  const bucketDragRef = useRef<{ bucketIdx: number } | null>(null);

  // Carry forward
  const [carryForwardOpen, setCarryForwardOpen] = useState(false);
  const [carryTasks, setCarryTasks] = useState<{ text: string; from_day: string; subtasks: { text: string; done: boolean }[]; focused: boolean; waiting: boolean; priority: string; selected: boolean; targetDay: string }[]>([]);
  const [carryLabel, setCarryLabel] = useState("");
  const [carryLoading, setCarryLoading] = useState(false);
  const [carryExpandedGroups, setCarryExpandedGroups] = useState<Set<string>>(new Set());
  const [dailyCarryOpen, setDailyCarryOpen] = useState(false);
  const carryDragRef = useRef<{ carryIdx: number } | null>(null);
  const carryGroupDragRef = useRef<{ groupName: string } | null>(null);
  // Day-nav buttons double as drop targets (carry/bucket → that day)
  const [dayNavDropTarget, setDayNavDropTarget] = useState<number | null>(null);
  // Mobile bottom sheets: collapsed "peek" mode keeps the panel reachable
  // while the page content above stays visible and scrollable.
  const [sheetPeek, setSheetPeek] = useState(false);
  const sheetClass = (width: string) =>
    `fixed inset-x-0 bottom-0 z-40 rounded-t-xl border-t shadow-2xl ${
      sheetPeek ? "max-h-12 overflow-hidden" : "max-h-[45vh] overflow-y-auto"
    } md:sticky md:inset-x-auto md:bottom-auto md:z-auto md:top-[80px] md:max-h-[calc(100vh-260px)] md:overflow-y-auto md:shrink-0 md:border-l md:border-t-0 md:rounded-none md:shadow-none md:self-start ${width}`;
  const SheetGrip = () => (
    <button
      onClick={() => setSheetPeek((v) => !v)}
      className="md:hidden sticky top-0 z-10 w-full flex items-center justify-center py-1.5"
      style={{ backgroundColor: "var(--bg-secondary)" }}
      aria-label={sheetPeek ? "Expand panel" : "Collapse panel"}
      title={sheetPeek ? "Expand panel" : "Collapse panel"}
    >
      <span className="w-10 h-1 rounded-full" style={{ backgroundColor: "var(--border-strong)" }} />
    </button>
  );
  // "Carry all" destination — follows the viewed day, still user-overridable
  const [carryDaySel, setCarryDaySel] = useState("monday");
  const [carryHighlight] = useState(false);

  // Vault browser
  const [vaultBrowserOpen, setVaultBrowserOpen] = useState(false);
  useEffect(() => {
    if (bucketOpen || carryForwardOpen || dailyCarryOpen || vaultBrowserOpen) setSheetPeek(false);
  }, [bucketOpen, carryForwardOpen, dailyCarryOpen, vaultBrowserOpen]);
  const vaultBrowserStateRef = useRef<VaultBrowserState | null>(null);

  // Bottom bar visibility
  const [showBottomBar, setShowBottomBar] = useState(true);
  // Pinned keeps the toolbar and the day's header row in view while the
  // tasks scroll; unpinned lets them scroll away for room. A phone starts
  // unpinned — there the two rows are a fifth of the screen.
  const [pinFilters, setPinFilters] = useState(true);
  /** Set once the pin has been pressed: from then on it is the owner's
   *  choice, and a change of screen width no longer overrides it. */
  const pinChosen = useRef(false);
  /** Where a day header sticks: just under the pinned toolbar. */
  const [toolbarEl, setToolbarEl] = useState<HTMLDivElement | null>(null);
  const [stickTop, setStickTop] = useState(0);
  useEffect(() => {
    if (!toolbarEl) return;
    const measure = () => setStickTop(toolbarEl.offsetHeight + (parseFloat(getComputedStyle(toolbarEl).top) || 0));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(toolbarEl);
    return () => ro.disconnect();
  }, [toolbarEl]);

  // Goals banner
  const [goalsExpanded, setGoalsExpanded] = useState(false);
  const [goalsEditing, setGoalsEditing] = useState(false);
  const [goalsDraft, setGoalsDraft] = useState("");
  const [goalsSaving, setGoalsSaving] = useState(false);
  const [goalsSaved, setGoalsSaved] = useState(false);

  // Undo / Redo
  type UndoEntry = {
    type: "tasks" | "goals" | "both";
    days: DayTasks[];
    goals: string[];
    // Work this change also did outside the week file, which undo has to
    // put back and redo has to do again. Booking an action point marks
    // AP→ in a call note; restoring the day without restoring the note
    // would leave the action in neither place.
    side?: { undo: () => Promise<void>; redo: () => Promise<void> };
  };
  const undoStack = useRef<UndoEntry[]>([]);
  const redoStack = useRef<UndoEntry[]>([]);
  const MAX_UNDO = 40;
  const [, setUndoCount] = useState(0); // triggers re-render for indicator

  const pushUndo = (type: UndoEntry["type"] = "tasks", side?: UndoEntry["side"]) => {
    if (!data) return;
    undoStack.current.push({
      type,
      days: JSON.parse(JSON.stringify(data.days)),
      goals: [...(data.goals || [])],
      side,
    });
    if (undoStack.current.length > MAX_UNDO) undoStack.current.shift();
    redoStack.current = []; // clear redo on new action
    setUndoCount(undoStack.current.length);
  };

  const performUndo = async () => {
    if (!data || undoStack.current.length === 0) return;
    const entry = undoStack.current.pop()!;
    // Save current state to redo
    redoStack.current.push({
      type: entry.type,
      days: JSON.parse(JSON.stringify(data.days)),
      goals: [...(data.goals || [])],
      side: entry.side,
    });
    // Restore
    const restoredData = { ...data, days: entry.days, goals: entry.goals };
    setData(restoredData);
    setUndoCount(undoStack.current.length);

    // Persist to disk based on what changed
    if (entry.type === "tasks" || entry.type === "both") {
      setDirty(true);
      // Immediate save for undo (don't wait for debounce)
      try {
        const res = await api.saveWeekPlan(entry.days, dataOffsetRef.current, lastKnownMtime.current, isArchive, editedFrom());
        if (res.mtime) lastKnownMtime.current = res.mtime;
        baseDays.current = entry.days;
      } catch {
        // Auto-save retries, and sorts out a file that changed meanwhile
      }
    }
    if (entry.type === "goals" || entry.type === "both") {
      try {
        await api.saveGoals(entry.goals, weekOffset);
      } catch { /* silent */ }
    }
    await entry.side?.undo();
  };

  const performRedo = async () => {
    if (!data || redoStack.current.length === 0) return;
    const entry = redoStack.current.pop()!;
    // Save current state to undo
    undoStack.current.push({
      type: entry.type,
      days: JSON.parse(JSON.stringify(data.days)),
      goals: [...(data.goals || [])],
      side: entry.side,
    });
    // Restore
    const restoredData = { ...data, days: entry.days, goals: entry.goals };
    setData(restoredData);
    setUndoCount(undoStack.current.length);

    // Persist
    if (entry.type === "tasks" || entry.type === "both") {
      setDirty(true);
      try {
        const res = await api.saveWeekPlan(entry.days, dataOffsetRef.current, lastKnownMtime.current, isArchive, editedFrom());
        if (res.mtime) lastKnownMtime.current = res.mtime;
        baseDays.current = entry.days;
      } catch {
        // Auto-save retries, and sorts out a file that changed meanwhile
      }
    }
    if (entry.type === "goals" || entry.type === "both") {
      try {
        await api.saveGoals(entry.goals, weekOffset);
      } catch { /* silent */ }
    }
    await entry.side?.redo();
  };

  // Ctrl+Z / Ctrl+Shift+Z keyboard listener
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Skip if user is typing in an input/textarea
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;

      if ((e.metaKey || e.ctrlKey) && e.key === "z") {
        e.preventDefault();
        if (e.shiftKey) {
          performRedo();
        } else {
          performUndo();
        }
      }
      if ((e.metaKey || e.ctrlKey) && e.key === "y") {
        e.preventDefault();
        performRedo();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [data, weekOffset]);

  // Clear undo/redo when switching weeks
  useEffect(() => {
    undoStack.current = [];
    redoStack.current = [];
    setUndoCount(0);
  }, [weekOffset]);

  // External file change detection
  const lastKnownMtime = useRef<number | null>(null);
  const [externalChange, setExternalChange] = useState(false);
  // Disk snapshot fetched for the conflict compare panel (null = closed)
  const [weekCompare, setWeekCompare] = useState<{
    days: DayTasks[];
  } | null>(null);

  // The offset the currently displayed data was loaded for — saves and
  // freshness checks must use THIS, never the live weekOffset state, or a
  // mid-navigation save/compare can hit the wrong week's file.
  const dataOffsetRef = useRef(0);
  const fetchSeq = useRef(0);
  /** The last read that finished; behind fetchSeq while one is on its way. */
  const fetchDone = useRef(0);
  // The calendar day the displayed week was loaded on. The week file's mtime
  // cannot show the calendar moving on, so an app left open across midnight
  // goes on believing last week is this week — and the week it then offers
  // to look BACK at is the one Plan Week.md is still holding, which is why
  // the archive reported it missing. Nothing rolls the week over but a read
  // of it, so the read has to happen.
  const loadedOn = useRef(new Date().toDateString());
  /** The tasks as last read from or written to the file: what tells a change
   *  made elsewhere from one made here. */
  const baseDays = useRef<DayTasks[] | null>(null);
  /** Sent along with a save: should it have to wait on this device, the
   *  server merges it by what changed since `base`. */
  const editedFrom = () => data ? { label: data.week_label, base: baseDays.current } : undefined;

  /** The file is newer than the last read. If its tasks are the ones we
   *  started from, the change was to something else in it (notes, goals): take
   *  that, keep the edits made here, and carry on. If they already are what is
   *  on screen, there is nothing left to save. Only when both sides changed
   *  the tasks is there a choice to make, and then this says false. */
  const settleWeek = async (): Promise<boolean> => {
    const ofs = dataOffsetRef.current;
    const seq = fetchSeq.current;
    try {
      // Timestamp first: a write landing in between is then still noticed
      const { mtime } = await api.getWeekModified(ofs);
      const disk = await api.getWeekPlan(ofs);
      const mine = weekDataRef.current;
      // A cached answer says nothing about the file as it is now
      if (isOffline() || seq !== fetchSeq.current || !mine || !mtime || disk.week_label !== mine.week_label) return false;
      const saved = sameWeek(disk.days, mine.days);
      if (!saved && !(baseDays.current && sameWeek(disk.days, baseDays.current))) return false;
      // The same tasks as on disk, with this device's handles on them
      if (saved) baseDays.current = mine.days;
      lastKnownMtime.current = mtime;
      setData((d) => (d ? { ...d, goals: disk.goals } : d));
      if (saved) setDirty(false);
      setExternalChange(false);
      setWeekCompare(null);
      window.dispatchEvent(new CustomEvent("week-external-reload"));
      return true;
    } catch {
      return false;
    }
  };

  // Record mtime after every save or fetch
  const recordMtime = async (ofs: number = dataOffsetRef.current) => {
    try {
      const r = await api.getWeekModified(ofs);
      lastKnownMtime.current = r.mtime;
    } catch { /* ignore */ }
  };

  // The notes scratchpad writes to the same week file — its saves are not
  // "external changes"; just refresh the baseline so the poll stays quiet.
  useEffect(() => {
    const onNotesSaved = () => { recordMtime(); };
    window.addEventListener("notes-saved", onNotesSaved);
    return () => window.removeEventListener("notes-saved", onNotesSaved);
  }, []);

  // While the notes editor is focused, phones hide the floating corner
  // buttons and the bottom bar — they overlapped the text being typed
  // (the on-screen keyboard already crowds the viewport)
  const [notesEditing, setNotesEditing] = useState(false);
  // Typing anywhere in the week: on a phone the pinned toolbar and the
  // floating buttons are a third of the screen, and the field you're typing
  // into is what's left. They stand down until you're done.
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const check = () => {
      const el = document.activeElement as HTMLElement | null;
      setTyping(!!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable));
    };
    const later = () => setTimeout(check, 0);   // focusout fires before the next focus lands
    document.addEventListener("focusin", check);
    document.addEventListener("focusout", later);
    return () => {
      document.removeEventListener("focusin", check);
      document.removeEventListener("focusout", later);
    };
  }, []);
  useEffect(() => {
    const onEdit = (e: Event) => setNotesEditing(!!(e as CustomEvent).detail?.active);
    window.addEventListener("notes-editing", onEdit);
    return () => window.removeEventListener("notes-editing", onEdit);
  }, []);

  // Detect external changes (another device via Syncthing/the mini, or
  // Obsidian) on focus AND on a 30s poll. Clean tab → reload silently;
  // unsaved local edits → show the banner and let the save guard arbitrate.
  useEffect(() => {
    const check = async () => {
      if (document.hidden || !data || isOffline()) return;
      // A week is on its way: checking the one being left would bring it back
      const seq = fetchSeq.current;
      if (fetchDone.current !== seq) return;
      // A day has passed since this week was loaded: the highlighted day is
      // wrong, and if a week boundary went with it the whole view is a week
      // behind. Re-read the current week — that read is also what archives
      // the finished one. Only for the live week: an archived week is a
      // fixed thing and the calendar has no bearing on it.
      if (dataOffsetRef.current === 0 && new Date().toDateString() !== loadedOn.current) {
        const el = document.activeElement as HTMLElement | null;
        const typing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
        if (dirty || addingAt || typing) setExternalChange(true);
        else {
          fetchWeek(0);
          window.dispatchEvent(new CustomEvent("week-external-reload"));
        }
        return;
      }
      try {
        const r = await api.getWeekModified(dataOffsetRef.current);
        if (seq !== fetchSeq.current || isOffline()) return;
        // Read or saved without a connection, and there is one now. Edits
        // still in hand go in by way of the merge; then read what came of it.
        if (lastKnownMtime.current === OFFLINE_MTIME) {
          const el = document.activeElement as HTMLElement | null;
          const typing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
          if (dirty) saveWeek();
          else if (!addingAt && !typing) {
            fetchWeek(dataOffsetRef.current);
            window.dispatchEvent(new CustomEvent("week-external-reload"));
          }
          return;
        }
        // Same rule as the bucket: an unknown baseline means recordMtime
        // failed, and treating that as "unchanged" left the view frozen
        // until a reload. Adopt the reading, then re-read once.
        if (r.mtime && !lastKnownMtime.current) {
          lastKnownMtime.current = r.mtime;
          fetchWeek(dataOffsetRef.current);
          return;
        }
        if (r.mtime && lastKnownMtime.current && r.mtime > lastKnownMtime.current) {
          // A reload mid-keystroke resets the input under the user's fingers
          // (eaten backspaces, garbled text on mobile IMEs) — if any text
          // field is active, fall back to the banner.
          const el = document.activeElement as HTMLElement | null;
          const typing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
          if (dirty || addingAt || typing) {
            if (!(await settleWeek())) setExternalChange(true);
          } else {
            fetchWeek();
            // Let the notes scratchpad refresh too — it reads the same file
            window.dispatchEvent(new CustomEvent("week-external-reload"));
          }
        }
      } catch { /* ignore */ }
    };
    const onVisChange = () => { if (!document.hidden) check(); };
    const onFocus = () => check();
    // An in-app writer (an extension scheduling through /plan/schedule-item)
    // announces itself with this event — the same check, now, instead of at
    // the next poll tick. The poll stays as the net for outside writers.
    const onWeekChanged = () => check();
    document.addEventListener("visibilitychange", onVisChange);
    window.addEventListener("focus", onFocus);
    window.addEventListener(WEEK_CHANGED_EVENT, onWeekChanged);
    window.addEventListener(SYNCED_EVENT, onWeekChanged);
    const poll = setInterval(check, 30000);
    return () => {
      document.removeEventListener("visibilitychange", onVisChange);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(WEEK_CHANGED_EVENT, onWeekChanged);
      window.removeEventListener(SYNCED_EVENT, onWeekChanged);
      clearInterval(poll);
    };
  }, [data, weekOffset, dirty, addingAt]);

  /** Mutate week data with undo tracking. Call instead of setData+setDirty. */
  const applyTaskChange = (newDays: DayTasks[], side?: UndoEntry["side"]) => {
    if (!data) return;
    pushUndo("tasks", side);
    setData({ ...data, days: newDays });
    setDirty(true);
  };

  // Open the note picker for a task's links — every 🔗 in this component
  // routes here, so detaching and re-pointing live in one popup.
  const openNotePicker = (el: HTMLElement, dayIdx: number, taskIdx: number, group: string | null, links: TaskLink[]) => {
    const rect = el.getBoundingClientRect();
    const taskGroup = group || parseGroup(data?.days[dayIdx]?.tasks[taskIdx]?.text || "").group;
    setNotePicker({ dayIdx, taskIdx, group: taskGroup, links, pos: { top: rect.bottom + 4, left: rect.left - 100 } });
  };

  // 🔗 does both jobs: a tap opens the single linked note, a hold (or
  // right-click) opens the manager. Several links, none, or one that can't
  // be found all go to the manager — there's nothing unambiguous to open.
  const linkIconProps = (dayIdx: number, taskIdx: number, group: string | null, links: TaskLink[]) => longPressProps({
    onShort: (el) => {
      if (links.length !== 1) { openNotePicker(el, dayIdx, taskIdx, group, links); return; }
      resolveLink(links[0]).then((hit) => {
        if (hit) onOpenNote(hit.path, hit.name);
        else openNotePicker(el, dayIdx, taskIdx, group, links);
      });
    },
    onLong: (el) => openNotePicker(el, dayIdx, taskIdx, group, links),
  });

  // A link that exists is a fact about the task, so it rides with the text
  // as a suffix — the mirror of the waiting hourglass in front of it — and
  // survives the row getting narrow. Offering to ADD one is an action and
  // stays in the strip / ⋯ menu with the rest.
  const linkFactIcon = (dayIdx: number, taskIdx: number, group: string | null, links: TaskLink[], size: string) => (
    <button
      {...linkIconProps(dayIdx, taskIdx, group, links)}
      style={{ touchAction: "manipulation" }}
      className={`${size} ml-1 inline-flex items-center align-middle text-theme-active hover:text-theme select-none`}
      title={links.length === 1
        ? `Open ${links[0].display_text || links[0].name} — hold to change or remove`
        : `${links.length} linked notes — hold to manage`}
    >
      <Icon name="notes" size={size === "text-sm" ? 16 : 12} />{links.length > 1 && <sup className="text-[8px] font-bold">{links.length}</sup>}
    </button>
  );

  const addLinkToTask = (dayIdx: number, taskIdx: number, name: string) => {
    if (!data) return;
    const days = data.days.map((d) => ({ ...d, tasks: [...d.tasks] }));
    const task = { ...days[dayIdx].tasks[taskIdx] };
    // Append [[name]] to the task text
    task.text = task.text + ` [[${name}]]`;
    // Update links array
    task.links = [...(task.links || []), { name, resolved_path: undefined }];
    days[dayIdx].tasks[taskIdx] = task;
    applyTaskChange(days);
    // Refresh the open picker so the Linked list shows what was just added
    setNotePicker((prev) => prev && prev.dayIdx === dayIdx && prev.taskIdx === taskIdx
      ? { ...prev, links: task.links } : prev);
  };

  // Re-point a link at another note. One text mutation, not remove+add:
  // both of those read the same `data` snapshot, so back-to-back calls
  // would drop the first. Rewriting in place also keeps the link where it
  // sat in the text.
  const replaceLinkOnTask = (dayIdx: number, taskIdx: number, oldName: string, newName: string) => {
    if (!data) return;
    const days = data.days.map((d) => ({ ...d, tasks: [...d.tasks] }));
    const task = { ...days[dayIdx].tasks[taskIdx] };
    const escaped = oldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    task.text = task.text.replace(new RegExp(`\\[\\[${escaped}(\\|[^\\]]*)?\\]\\]`, 'g'), `[[${newName}]]`);
    task.links = (task.links || []).map((l) => l.name === oldName ? { name: newName, resolved_path: undefined } : l);
    days[dayIdx].tasks[taskIdx] = task;
    applyTaskChange(days);
    setNotePicker((prev) => prev && prev.dayIdx === dayIdx && prev.taskIdx === taskIdx
      ? { ...prev, links: task.links } : prev);
  };

  const removeLinkFromTask = (dayIdx: number, taskIdx: number, linkName: string) => {
    if (!data) return;
    const days = data.days.map((d) => ({ ...d, tasks: [...d.tasks] }));
    const task = { ...days[dayIdx].tasks[taskIdx] };
    // Remove [[name]] or [[name|display]] from text
    task.text = task.text
      .replace(new RegExp(`\\s*\\[\\[${linkName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\|[^\\]]*)?\\]\\]`, 'g'), '')
      .trim();
    task.links = (task.links || []).filter(l => l.name !== linkName);
    days[dayIdx].tasks[taskIdx] = task;
    applyTaskChange(days);
    // Update picker if open
    setNotePicker((prev) => prev && prev.dayIdx === dayIdx && prev.taskIdx === taskIdx
      ? { ...prev, links: task.links } : prev);
  };

  // Notes panel state
  // Open beside the tasks on a wide screen; on a phone it covers the week
  // when asked for, so it starts closed — a notes box under the day pushed
  // the tasks off the screen before you'd even asked for it.
  // Stacked layout = the notes sit under the day rather than beside it, and
  // that's a media query (md:), so ask the same question the CSS does. The
  // zoom-aware width used for day columns would disagree here: zoomed on a
  // desktop the notes are still beside the tasks.
  // A viewport that measures as nothing isn't a phone, it's a window that
  // hasn't been laid out yet — assume the roomy layout and let the listener
  // correct it, rather than booting a desktop into the phone one.
  const isStacked = () => window.innerWidth > 0 && window.matchMedia("(max-width: 767px)").matches;
  const [stacked, setStacked] = useState(isStacked);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    const onChange = () => setStacked(isStacked());
    // Ask again now that there's a laid-out window to ask about. The guard
    // above treats an unmeasurable viewport as roomy, and a media query that
    // was already true never fires a change — so without this, the answer
    // taken during the first render is the answer forever.
    onChange();
    mq.addEventListener("change", onChange);
    window.addEventListener("resize", onChange);
    return () => {
      mq.removeEventListener("change", onChange);
      window.removeEventListener("resize", onChange);
    };
  }, []);
  // Open beside the tasks on a wide screen; stacked under the day it would
  // push the tasks off the bottom before being asked for, so it starts shut.
  const [showNotesPanel, setShowNotesPanel] = useState(() => !isStacked());
  // Mobile: toolbar clusters collapse to chips; one open at a time
  const [openCluster, setOpenCluster] = useState<"tag" | "view" | "filter" | null>(null);
  //: Folded clusters are a remembered preference, shared through the vault.
  const { isFolded, setFolded } = useFoldedClusters();
  /** The toolbar row keeps to one line: unfolding a cluster folds whichever
   *  other one has to go. Tag is protected first, then View; Filter is the
   *  one that gives way. */
  /** Below 640px the week bar has to give things up to stay on one line.
   *  The same question the toolbar clusters ask. */
  const wide = useWide();
  const clusterRow = useRef<HTMLDivElement | null>(null);
  const [topRowEl, setTopRowEl] = useState<HTMLDivElement | null>(null);
  // Only scrolls when the row is too narrow for seven days (phone, large
  // text): then the day being looked at is kept in view.
  const dayStrip = useRef<HTMLDivElement>(null);
  // The status bar wraps to a second line when it runs out of room (a
  // running timer on a phone, a large text size); the floating buttons
  // above it follow its real height instead of assuming one line.
  const [footerEl, setFooterEl] = useState<HTMLDivElement | null>(null);
  const [footerH, setFooterH] = useState(0);
  useEffect(() => {
    if (!footerEl) { setFooterH(0); return; }
    const ro = new ResizeObserver(() => setFooterH(footerEl.offsetHeight));
    ro.observe(footerEl);
    return () => ro.disconnect();
  }, [footerEl]);
  /** The day's info bar gives up "on track" first, then the weekday
   *  badge — the date beside it already says both — rather than drop
   *  Notes and Diary onto a second line. */
  const dayInfoBar = useRef<HTMLDivElement | null>(null);
  const dayBarCuts = useRowCuts(dayInfoBar, 5);
  // View is not a cluster on the Plan: it is one chip that opens a menu,
  // so it never takes width from the row.
  useOneRowClusters(clusterRow, ["Tag", "Filter"]);
  const toggleCluster = (k: "tag" | "view" | "filter") => setOpenCluster((prev) => (prev === k ? null : k));
  // Habits start folded to a single line at every width. The strip is a
  // standing reminder, not the day's work, and on a wide screen it was
  // pushing the first task down the page exactly as it did on a phone —
  // where it has been foldable all along. Opening it is remembered per
  // device, like the text size: it is about this screen, not the vault.
  const [habitsOpen, setHabitsOpen] = useState(() => {
    try { return localStorage.getItem(HABITS_OPEN_KEY) === "1"; } catch { return false; }
  });
  const toggleHabits = () => setHabitsOpen((o) => {
    const next = !o;
    try { localStorage.setItem(HABITS_OPEN_KEY, next ? "1" : "0"); } catch { /* private mode */ }
    return next;
  });
  // Diary: opened explicitly per day, closes on any navigation
  const [diaryOpen, setDiaryOpen] = useState(false);
  const [diaryFolder, setDiaryFolder] = useState("");
  const [notesPanelPct, setNotesPanelPct] = useState(50); // percentage width for notes panel
  const splitterDragging = useRef(false);
  const splitterContainer = useRef<HTMLDivElement | null>(null);

  // Note editor state

  // Note file picker state
  const [notePicker, setNotePicker] = useState<{
    dayIdx: number; taskIdx: number; group: string; links: import("../api").TaskLink[];
    pos: { top: number; left: number };
  } | null>(null);

  // Get current day name for notes

  const openCarryForward = async () => {
    setCarryLoading(true);
    try {
      // Pull from the week before the one being viewed
      // When viewing wk14 (offset=1), pull from wk13 (offset=0 → current week)
      const sourceOffset = weekOffset - 1;
      const r = await api.getCarryForward(sourceOffset);
      if (!r.found || r.tasks.length === 0) {
        setError("No uncompleted tasks found in previous week");
        setCarryLoading(false);
        return;
      }
      setCarryTasks(r.tasks.map((t) => ({ ...t, priority: t.priority || "C", selected: true, targetDay: "monday" })));
      setCarryLabel(r.week_label);
      setCarryForwardOpen(true);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to load carry-forward tasks");
    }
    setCarryLoading(false);
  };

  const pullFromCarry = async (carryIdx: number, dayIdx: number) => {
    if (!data || readOnly) return;
    const task = carryTasks[carryIdx];
    if (!task) return;
    try {
      // Flush any pending local edits and cancel the pending autosave FIRST. The
      // carry write below is a partial backend write; a stale whole-file autosave
      // (holding a snapshot without the carried task) would otherwise fire right
      // after and overwrite it — the "appears then reverts" bug. Then await the
      // refetch so local state matches the file the backend just rewrote.
      await flushIfDirty();
      const dayName = data.days[dayIdx]?.day || "monday";
      const sourceOffset = weekOffset - 1;
      await api.carryForward(
        [{ text: task.text.replace(/\s*@pin\b/gi, ""), day: dayName, subtasks: task.subtasks, focused: task.focused, waiting: task.waiting, priority: task.priority }],
        weekOffset, sourceOffset
      );
      setCarryTasks((prev) => prev.filter((_, i) => i !== carryIdx));
      await fetchWeek();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to carry task");
    }
  };

  const pullCarryGroup = async (groupName: string, dayIdx: number) => {
    if (!data || readOnly) return;
    const dayName = data.days[dayIdx]?.day || "monday";
    const groupTasks = carryTasks.filter((t) => parseGroup(t.text).group === groupName);
    if (groupTasks.length === 0) return;
    try {
      // See pullFromCarry: flush pending edits + cancel autosave before the partial
      // carry write, then await the refetch, so a stale autosave can't revert it.
      await flushIfDirty();
      const sourceOffset = weekOffset - 1;
      await api.carryForward(
        groupTasks.map((t) => ({ text: t.text.replace(/\s*@pin\b/gi, ""), day: dayName, subtasks: t.subtasks, focused: t.focused, waiting: t.waiting, priority: t.priority })),
        weekOffset, sourceOffset
      );
      setCarryTasks((prev) => prev.filter((t) => parseGroup(t.text).group !== groupName));
      await fetchWeek();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to carry group");
    }
  };

  const carryAllToDay = async (dayName: string) => {
    if (carryTasks.length === 0) return;
    setCarryLoading(true);
    try {
      // See pullFromCarry: flush pending edits + cancel autosave before the partial
      // carry write, then await the refetch, so a stale autosave can't revert it.
      // This is the "Carry all →" path the revert was reported against.
      await flushIfDirty();
      const sourceOffset = weekOffset - 1;
      await api.carryForward(
        carryTasks.map((t) => ({ text: t.text.replace(/\s*@pin\b/gi, ""), day: dayName, subtasks: t.subtasks, focused: t.focused, waiting: t.waiting, priority: t.priority })),
        weekOffset, sourceOffset
      );
      setCarryTasks([]);
      setCarryForwardOpen(false);
      await fetchWeek();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to carry forward");
    }
    setCarryLoading(false);
  };

  // Serialize read-modify-write bucket writes (getBucket -> modify -> saveBucket).
  // Parking several items into the bucket in a row (e.g. tapping the bucket option
  // on multiple carry items) would otherwise each read the file before the previous
  // save landed and overwrite it, so "some items" silently never reached the bucket.
  // Chaining the ops makes each read the state the previous one just wrote.
  const bucketWriteChain = useRef<Promise<unknown>>(Promise.resolve());
  const runBucketWrite = <T,>(op: () => Promise<T>): Promise<T> => {
    const run = bucketWriteChain.current.then(op, op);
    bucketWriteChain.current = run.then(() => undefined, () => undefined);
    return run;
  };

  // Guarded read-modify-write of the bucket file. Fetches the current bucket
  // (with its mtime), applies `mutate`, and saves with expected_mtime so a
  // change that landed underneath us — e.g. another device's edit synced in by
  // Syncthing — is detected (409) instead of clobbered. On a conflict it
  // refetches and re-applies onto the latest state, so an append-style write
  // (carry -> bucket, quick-capture) merges rather than reverting. Serialized
  // via runBucketWrite so rapid writes on this device can't race either.
  const writeBucketTasks = (mutate: (current: import("../api").BucketResponse) => import("../api").BucketTask[]) =>
    runBucketWrite(async () => {
      for (let attempt = 0; ; attempt++) {
        const current = await api.getBucket();
        const next = mutate(current);
        try {
          await api.saveBucket(next, current.pinned_groups, current.mtime ?? null, current);
          return;
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (attempt < 3 && msg.includes("changed on disk")) continue; // refetch + re-apply
          throw e;
        }
      }
    });

  // Panel badge menu edits: patch one bucket task (priority/horizon) via
  // fetch-modify-save, like the other panel writes
  const panelUpdateBucketTask = async (idx: number, patch: Partial<import("../api").BucketTask>) => {
    try {
      await runBucketWrite(async () => {
        const current = await api.getBucket();
        if (!current.tasks[idx]) return;
        const next = [...current.tasks];
        next[idx] = { ...next[idx], ...patch };
        await api.saveBucket(next, current.pinned_groups, current.mtime ?? null, current);
      });
      refreshBucket();
      window.dispatchEvent(new CustomEvent("bucket-changed"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update bucket task");
    }
  };

  // Quick capture into the bucket from the panel: "Group: task" reuses an
  // existing group's casing and keeps the group contiguous.
  const addToBucket = async (raw: string, fixedGroup?: string) => {
    const text = raw.trim();
    if (!text) return;
    let canonical = "";
    try {
      await writeBucketTasks((current) => {
        const parsed = fixedGroup ? { group: fixedGroup, label: text } : parseGroup(text);
        canonical = parsed.group;
        if (parsed.group) {
          const existing = current.tasks.map((bt) => parseGroup(bt.text).group)
            .find((g) => g && g.toLowerCase() === parsed.group.toLowerCase());
          if (existing) canonical = existing;
        }
        const newTask = {
          text: canonical ? `${canonical}: ${parsed.label}` : text,
          priority: "", focused: false, waiting: false, subtasks: [],
        };
        let insertAfter = current.tasks.length - 1;
        if (canonical) {
          for (let i = current.tasks.length - 1; i >= 0; i--) {
            if (parseGroup(current.tasks[i].text).group.toLowerCase() === canonical.toLowerCase()) { insertAfter = i; break; }
          }
        }
        const next = [...current.tasks];
        next.splice(insertAfter + 1, 0, newTask);
        return next;
      });
      refreshBucket();
      window.dispatchEvent(new CustomEvent("bucket-changed"));
      // Make sure the group you just added to is showing. The state is the
      // COLLAPSED set now (0.5.6 opened groups by default), so expanding
      // means removing it — the old call was to a setter that no longer
      // exists, which threw and reported a failed add that had succeeded.
      if (canonical) setBucketCollapsedGroups((prev) => {
        const next = new Set(prev);
        next.delete(canonical);
        return next;
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to add to bucket");
    }
  };

  const carryAllToBucket = async () => {
    if (carryTasks.length === 0) return;
    setCarryLoading(true);
    try {
      await writeBucketTasks((current) => [
        ...current.tasks,
        ...carryTasks.map((t) => ({
          text: t.text,
          priority: t.priority || "C",
          focused: t.focused,
          waiting: t.waiting,
          subtasks: t.subtasks,
        })),
      ]);
      refreshBucket();
      window.dispatchEvent(new CustomEvent("bucket-changed"));
      setCarryTasks([]);
      setCarryForwardOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to move to bucket");
    }
    setCarryLoading(false);
  };

  // Resolve a carry item in place: "done" = it actually happened last week
  // (forgot to tick), "delete" = no longer relevant. Both write to the
  // source week file and drop the item from the panel.
  const resolveCarryItem = async (carryIdx: number, action: "done" | "delete") => {
    const task = carryTasks[carryIdx];
    if (!task) return;
    try {
      await api.resolveCarry(task.text, weekOffset - 1, action);
      setCarryTasks((prev) => prev.filter((_, i) => i !== carryIdx));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to update task");
    }
  };

  const carrySingleToBucket = async (carryIdx: number, horizon: string = "") => {
    const task = carryTasks[carryIdx];
    if (!task) return;
    try {
      await writeBucketTasks((current) => [
        ...current.tasks,
        { text: task.text, priority: task.priority || "C", horizon, focused: task.focused, waiting: task.waiting, subtasks: task.subtasks },
      ]);
      refreshBucket();
      window.dispatchEvent(new CustomEvent("bucket-changed"));
      setCarryTasks((prev) => prev.filter((_, i) => i !== carryIdx));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to move to bucket");
    }
  };

  // Fetch bucket count on load + refresh when bucket changes from Bucket tab
  const refreshBucket = () => {
    api.getBucket().then((r) => {
      setBucketCount(r.tasks.length);
      setBucketTasks(r.tasks);
    }).catch(() => {});
  };

  // Auto-load current week on mount
  useEffect(() => {
    if (!data && !loading) fetchWeek(0);
  }, []);

  useEffect(() => {
    const refresh = refreshBucket;
    refresh();
    const handleWeekChanged = () => { fetchWeek(); };
    window.addEventListener("week-changed", handleWeekChanged);
    window.addEventListener("bucket-changed", refresh);
    return () => {
      window.removeEventListener("week-changed", handleWeekChanged);
      window.removeEventListener("bucket-changed", refresh);
    };
  }, []);

  // Task search reveal: jump to the day and flash the task row (TaskSearch
  // dispatches after App switches to this tab).
  useEffect(() => {
    const reveal = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (!d || d.source !== "week") return;
      // A reveal by external ref (`~x<hex>` on the line — how an extension's
      // row id lands on a week line) carries no dayIdx and no key: the
      // sender cannot compute the cleaned anchor. Resolve it here against the
      // raw text — and on every attempt, because the escalation refetches.
      const resolve = (): { dayIdx: number; key: string } | null => {
        if (d.ref == null) return { dayIdx: d.dayIdx, key: d.key };
        const rx = new RegExp(`~x${d.ref}\\b`, "i");
        const days = weekDataRef.current?.days ?? [];
        for (let di = 0; di < days.length; di++)
          for (const t of days[di].tasks)
            if (rx.test(t.text))
              return { dayIdx: di, key: stripBucketMeta(stripCtxTokens(t.text)) };
        return null;
      };
      // wait for the day to render, then scroll + flash; if the row isn't
      // there (stale local data — the search fetched fresher state than the
      // view holds), refetch once and retry
      let shownDay = -1;
      const locate = () => {
        const r = resolve();
        if (!r) return null;
        if (r.dayIdx !== shownDay) { setSelectedDayIdx(r.dayIdx); shownDay = r.dayIdx; }
        return document.querySelector(`[data-task-anchor="${CSS.escape(`week:${r.dayIdx}:${r.key}`)}"]`)
          || document.querySelector(`[data-task-anchor$="${CSS.escape(r.key)}"]`);
      };
      const flash = (el: HTMLElement) => {
        // Not smooth — some engines drop a smooth scroll entirely, and a
        // reveal that doesn't scroll is a pick that did nothing.
        el.scrollIntoView({ block: "center" });
        el.style.transition = "box-shadow 0.3s";
        el.style.boxShadow = "0 0 0 2px var(--accent)";
        el.style.borderRadius = "8px";
        setTimeout(() => { el.style.boxShadow = ""; }, 2200);
      };
      // Poll rather than take two fixed shots: switching day, widening the
      // tag lens and a refetch each re-render the list at their own pace.
      let tries = 0;
      const hunt = () => {
        const el = locate();
        if (el instanceof HTMLElement) { flash(el); return; }
        if (tries === 1) {
          // Same escalation as the Bucket's: a tag lens can hide the very
          // task that was searched for.
          setCtxSel([]);
          window.dispatchEvent(new CustomEvent("week-changed"));
        }
        if (++tries < 25) setTimeout(hunt, 120);
      };
      setTimeout(hunt, 150);
    };
    window.addEventListener("nowspace-reveal", reveal);
    return () => window.removeEventListener("nowspace-reveal", reveal);
  }, []);

  useEffect(() => {
    refreshHabits();
    refreshTime();
    // Refetch on focus and after edits elsewhere, so a Habits.md created or
    // edited after page load (Habits tab, Obsidian) shows up without a reload
    window.addEventListener("week-changed", refreshHabits);
    window.addEventListener("habits-changed", refreshHabits);
    window.addEventListener("focus", refreshHabits);
    window.addEventListener("time-changed", refreshTime);
    window.addEventListener("focus", refreshTime);
    const timeTicker = setInterval(() => setTimeTick((x) => x + 1), 30000);
    return () => {
      window.removeEventListener("week-changed", refreshHabits);
      window.removeEventListener("habits-changed", refreshHabits);
      window.removeEventListener("focus", refreshHabits);
      window.removeEventListener("time-changed", refreshTime);
      window.removeEventListener("focus", refreshTime);
      clearInterval(timeTicker);
    };
  }, []);

  // Load context mapping + tag table from config (feature off when empty).
  // Re-fetch on window focus so tags auto-created by the backend (e.g. a new
  // @f typed in Obsidian) and Settings-tab edits show up without a reload.
  useEffect(() => {
    const load = () => api.getSettings().then((s) => {
      setDiaryFolder(s.diary_folder || "");
      setCtxMap(s.contexts || {});
      setCtxTags({ ...DEFAULT_CTX_TAGS, ...(s.context_tags || {}) });
    }).catch(() => {});
    load();
    window.addEventListener("focus", load);
    window.addEventListener("ctx-config-changed", load);
    return () => {
      window.removeEventListener("focus", load);
      window.removeEventListener("ctx-config-changed", load);
    };
  }, []);

  // Auto-fetch last week's incomplete tasks — only on the current week. Past weeks are
  // read-only archive; future weeks are for planning ahead, not catching up.
  // Refetch on every weekOffset change so stale carry state doesn't survive navigation.
  useEffect(() => {
    if (weekOffset !== 0) {
      setCarryTasks([]);
      setCarryForwardOpen(false);
      return;
    }
    api.getCarryForward(-1).then((r) => {
      if (r.found && r.tasks.length > 0) {
        setCarryTasks(r.tasks.map((t) => ({ ...t, priority: t.priority || "C", selected: true, targetDay: "monday" })));
        setCarryLabel(r.week_label);
      } else {
        setCarryTasks([]);
      }
    }).catch(() => {});
  }, [weekOffset]);

  /** The sub-group, in front of the task's words.
   *
   *  The slash is kept rather than dropped: it is what says "sub-group"
   *  rather than "first word", and it keeps the notation in view, so typing
   *  `/Inbounds: ` in front of a task stays an obvious alternative to the
   *  picker. The edit input still shows the raw label, prefix and all — the
   *  chip is a reading aid, never the source of truth. */
  const renderSubChip = (label: string) => {
    const { sub } = parseSub(label);
    if (!sub) return null;
    return (
      <span className="mr-1 px-1 rounded text-[10px] align-baseline"
        style={{ backgroundColor: "var(--bg-tertiary)", color: "var(--text-secondary)" }}
        title={`Sub-group — written as "/${sub}: " in front of the task`}>
        /{sub}
      </span>
    );
  };

  const allGroups = useMemo(() => (data ? collectGroups(data.days) : []), [data]);
  // Which of the picker's two lists is being typed into. Groups outside this
  // week are not in the list at all, so typing is the only way to reach one —
  // and a group's first sub-group has to be typed by definition.
  const [pickerTyping, setPickerTyping] = useState<"group" | "sub" | null>(null);

  /** The sub-groups a group already has, read off the week itself. Nothing
   *  declares a sub-group; the first task to carry the prefix creates it. */
  const subsOfGroup = (groupName: string): string[] => {
    const out = new Set<string>();
    (data?.days || []).forEach((d) => d.tasks.forEach((t) => {
      const { group, label } = parseGroup(t.text);
      if (group !== groupName) return;
      const { sub } = parseSub(label);
      if (sub) out.add(sub);
    }));
    return [...out].sort();
  };

  /** Put a task in one of its group's sub-groups, or take it out of one.
   *  The group prefix is untouched — only the label's own prefix changes. */
  const moveToSub = (dayIdx: number, taskIdx: number, newSub: string | null) => {
    if (!data) return;
    const days = data.days.map((d, di) => {
      if (di !== dayIdx) return d;
      const tasks = [...d.tasks];
      const task = { ...tasks[taskIdx] };
      const { group, label } = parseGroup(task.text);
      if (!group) return d;              // a sub only means something in a group
      const bare = parseSub(label).label;
      const next = newSub ? `/${newSub}: ${bare}` : bare;
      task.text = `${group}: ${next}`;
      task.clean_text = "";
      tasks[taskIdx] = task;
      return { ...d, tasks };
    });
    applyTaskChange(days);
    setGroupPicker(null);
    setPickerTyping(null);
  };

  const toggleCollapsed = (groupName: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupName)) next.delete(groupName);
      else next.add(groupName);
      return next;
    });
  };

  const todayIdx = (() => {
    if (!data) return 0;
    if (data.is_future) return 0;
    const jsDay = new Date().getDay();
    return jsDay === 0 ? 6 : jsDay - 1;
  })();
  // Tell the header whether this is home: today, in the Day view.
  const atHome = viewMode === "day" && weekOffset === 0 && selectedDayIdx === todayIdx;
  useEffect(() => {
    window.dispatchEvent(new CustomEvent(PLAN_AT_HOME_EVENT, { detail: atHome }));
  }, [atHome]);

  const fetchWeek = async (offset?: number) => {
    const ofs = offset ?? weekOffset;
    const seq = ++fetchSeq.current;
    setLoading(true);
    setError("");
    setDirty(false);
    setExternalChange(false);
    // A stale mtime must never be compared against another week's file
    lastKnownMtime.current = null;
    try {
      const result = await api.getWeekPlan(ofs);
      if (seq !== fetchSeq.current) return; // superseded by a newer navigation
      setData(result);
      baseDays.current = result.days;
      dataOffsetRef.current = ofs;
      loadedOn.current = new Date().toDateString();
      recordMtime(ofs);
    } catch (e) {
      if (seq !== fetchSeq.current) return;
      setError(e instanceof Error ? e.message : "Failed to load week plan");
    } finally {
      if (seq === fetchSeq.current) { fetchDone.current = seq; setLoading(false); }
    }
  };

  // Goals helpers
  const goalsAsList = (data?.goals || []).filter(g => g && g.trim());
  const hasGoals = goalsAsList.length > 0;

  const startEditingGoals = () => {
    setGoalsDraft(goalsAsList.join("\n"));
    setGoalsEditing(true);
    setGoalsExpanded(true);
  };

  const saveGoals = async (text: string) => {
    const goals = text.split("\n").map(l => l.replace(/^\s*[-*]\s*/, "").trim()).filter(Boolean);
    pushUndo("goals");
    setGoalsSaving(true);
    try {
      await api.saveGoals(goals, weekOffset);
      if (data) {
        setData({ ...data, goals });
      }
      setGoalsEditing(false);
      setGoalsSaved(true);
      setTimeout(() => setGoalsSaved(false), 1500);
    } catch {
      // stay in editing mode on failure
    } finally {
      setGoalsSaving(false);
    }
  };

  const carryOverGoals = async () => {
    try {
      const prevGoals = await api.getPreviousWeekGoals(weekOffset);
      if (prevGoals.length > 0) {
        setGoalsDraft(prevGoals.join("\n"));
        setGoalsEditing(true);
        setGoalsExpanded(true);
      }
    } catch {
      // silently ignore
    }
  };

  /** Flush unsaved changes to disk immediately (call before navigation). */
  const flushIfDirty = async () => {
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    if (dirty && data && !readOnly) {
      await saveWeek();
    }
  };

  const navigateWeek = async (direction: -1 | 1) => {
    const newOffset = weekOffset + direction;
    // Only allow 1 week forward max
    if (newOffset > 1) return;

    // Save pending changes before leaving this week
    await flushIfDirty();

    // If navigating forward to next week, ensure the file exists
    if (newOffset === 1) {
      try {
        await api.createNextWeek();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to create next week");
        return;
      }
    }

    setWeekOffset(newOffset);
    await fetchWeek(newOffset);
  };

  /** Jump straight to a week, and to a day in it — the calendar's gesture.
   *  Same seam as the arrows: pending edits are flushed before leaving, and
   *  next week's file is created if that is where you are going. */
  const jumpToWeek = async (offset: number, dayIdx?: number) => {
    setWeekPickerOpen(false);
    if (offset > 1) return;
    if (offset === weekOffset) {
      if (dayIdx !== undefined) goToDay(dayIdx);
      return;
    }
    await flushIfDirty();
    if (offset === 1) {
      try {
        await api.createNextWeek();
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to create next week");
        return;
      }
    }
    if (dayIdx !== undefined) setSelectedDayIdx(dayIdx);
    setWeekOffset(offset);
    await fetchWeek(offset);
  };

  /** Which weeks the calendar may offer. Asked for when it opens rather than
   *  on every week read: it is a directory listing, and it only matters while
   *  the calendar is on screen. */
  const openWeekPicker = async () => {
    setWeekPickerOpen(true);
    const r = await api.listWeeks();
    setAvailableWeeks(r ? new Set(r.weeks) : null);
  };

  // Navigate one day forward/backward, wrapping across weeks
  // Direction of the last day change — drives the slide-in animation
  const [slideDir, setSlideDir] = useState<0 | 1 | -1>(0);
  const slideClass = slideDir === 1 ? "day-enter-fwd" : slideDir === -1 ? "day-enter-back" : "";
  const goToDay = (i: number) => {
    setSlideDir(i > selectedDayIdx ? 1 : i < selectedDayIdx ? -1 : 0);
    setSelectedDayIdx(i);
  };

  // Swipe left/right in day view changes the day (touch screens)
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const onDayTouchStart = (e: React.TouchEvent | TouchEvent) => {
    const target = e.target as HTMLElement;
    // Don't hijack text editing/selection surfaces
    if (target.closest("textarea, input, [contenteditable]")) { swipeStart.current = null; return; }
    swipeStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  };
  const onDayTouchEnd = (e: React.TouchEvent | TouchEvent) => {
    const s = swipeStart.current;
    swipeStart.current = null;
    if (!s) return;
    const dx = e.changedTouches[0].clientX - s.x;
    const dy = e.changedTouches[0].clientY - s.y;
    // Decisive horizontal gesture only — vertical scrolling stays untouched
    if (Math.abs(dx) > 70 && Math.abs(dx) > 2.5 * Math.abs(dy)) {
      swipeDay(dx < 0 ? 1 : -1);
    }
  };

  // A swipe, unlike a press on a day button, does not take focus from a field
  // being typed in. Leave the field first, so it saves to the day it is on,
  // and step on the next tick, when that save has rendered. One step at a
  // time: a second swipe while a week is loading would count from the wrong day.
  const navigateDayRef = useRef<(direction: -1 | 1) => Promise<void>>(async () => {});
  const steppingDay = useRef(false);
  const swipeDay = (direction: -1 | 1) => {
    if (steppingDay.current) return;
    steppingDay.current = true;
    const field = document.activeElement as HTMLElement | null;
    if (field?.closest("main") && field.matches("textarea, input, [contenteditable]")) field.blur();
    setTimeout(() => {
      navigateDayRef.current(direction).finally(() => { steppingDay.current = false; });
    });
  };

  const navigateDay = async (direction: -1 | 1) => {
    // In a multi-day view, step from the window on screen: near the week's
    // end it is clamped, and the selected day may sit anywhere inside it.
    const atWeekEnd = windowed && direction === 1 && visibleDays.includes(6);
    const newIdx = atWeekEnd ? 7 : (windowed ? visibleDays[0] : selectedDayIdx) + direction;
    // Next week is as far ahead as the plan goes
    if (newIdx > 6 && weekOffset >= 1) return;
    setSlideDir(direction);
    if (newIdx >= 0 && newIdx <= 6) {
      setSelectedDayIdx(newIdx);
    } else if (newIdx < 0) {
      // Go to previous week, Sunday
      await navigateWeek(-1);
      setSelectedDayIdx(6);
    } else {
      // Go to next week, Monday
      await navigateWeek(1);
      setSelectedDayIdx(0);
    }
  };

  // Navigate to today (current week + current day)
  const goToToday = async () => {
    if (weekOffset !== 0) {
      await flushIfDirty();
      setWeekOffset(0);
      await fetchWeek(0);
    }
    const jsDay = new Date().getDay();
    setSelectedDayIdx(jsDay === 0 ? 6 : jsDay - 1);
  };

  // The header steers the Plan through two events (planEvents.ts): the
  // compass goes home to today in the Day view; the Plan tab opens the
  // multi-day view chosen last, Full week until one has been chosen. The
  // ref keeps the listener on the latest goToToday without re-subscribing.
  const goHomeRef = useRef<() => void>(() => {});
  goHomeRef.current = () => { void goToToday(); setViewMode("day"); };
  useEffect(() => {
    const home = () => goHomeRef.current();
    const open = () => {
      const last = localStorage.getItem(LAST_MULTIDAY_KEY) as ViewMode | null;
      setViewMode(last && last !== "day" && last in VIEW_COLUMNS ? last : "7day");
    };
    window.addEventListener(PLAN_HOME_EVENT, home);
    window.addEventListener(PLAN_OPEN_EVENT, open);
    return () => { window.removeEventListener(PLAN_HOME_EVENT, home); window.removeEventListener(PLAN_OPEN_EVENT, open); };
  }, []);
  useEffect(() => {
    if (viewMode !== "day") localStorage.setItem(LAST_MULTIDAY_KEY, viewMode);
  }, [viewMode]);

  // Diary only stays open for the day it was opened on
  useEffect(() => { setDiaryOpen(false); }, [selectedDayIdx, viewMode, weekOffset]);

  // Ultra focus drops on navigation — leaving the day you were sitting in is
  // the plainest way of saying you're done with it.
  useEffect(() => { setUltraFocus(null); }, [selectedDayIdx, viewMode, weekOffset]);
  const ultraFocusActive = !!ultraFocus && viewMode === "day";
  const ufRedactRow = (dayIdx: number, taskIdx: number) =>
    ultraFocusActive && !(ultraFocus!.dayIdx === dayIdx && ultraFocus!.taskIdx === taskIdx) ? "uf-redact" : "";
  const ufRedactGroup = (groupName: string) =>
    ultraFocusActive && groupName.toLowerCase() !== (parseGroup(ultraFocus!.taskText).group || "").toLowerCase() ? "uf-redact" : "";

  /** The day the habit strip is about. The day view has a day open; the
   *  grids show the whole week at once and have none, so they stay on
   *  today — but a past week has no today to stand on, and a tick there
   *  would land on a day nobody chose. In that one case the strip reads
   *  the week (-1, no day) and the day view is where it is edited. */
  const habitDayIdx = viewMode === "day" ? selectedDayIdx : (weekOffset === 0 ? todayIdx : -1);
  /** On track for the fold line: by the day when there is one, by the
   *  week when there is not. */
  const habitOnTrack = (h: Habit) =>
    h.period !== "day" ? h.week_count >= h.target
      : habitDayIdx >= 0 ? (h.week_days?.[habitDayIdx] ?? 0) > 0
      : h.days_done >= (h.week_goal || 5);

  /** "Week 2026-wk41" → "2026-wk41", which is how the history labels it. */
  const viewedWeekLabel = (data?.week_label || "").replace(/^week\s+/i, "").trim();
  /** Where this week sits in a habit's history, or -1 for the live week. */
  const historyIdxOf = (h: Habit) => (h.history_labels || []).indexOf(viewedWeekLabel);

  /** Each habit as the week on screen saw it.
   *
   *  The strip reads week_days, week_count and days_done; on a past week
   *  those still describe the live one, so they are swapped for that week's
   *  own row out of the history the graph already uses. Everything
   *  downstream — chips, dots, the met-week green, the fold's count — is
   *  then about the week you are looking at without knowing anything new. */
  const habitsForView = useMemo(() => {
    if (weekOffset === 0) return habits;
    return habits.map((h) => {
      const i = historyIdxOf(h);
      const days = (i >= 0 ? h.history_days?.[i] : null) || [0, 0, 0, 0, 0, 0, 0];
      return {
        ...h,
        week_days: days,
        week_count: days.reduce((n, c) => n + c, 0),
        days_done: days.filter((c) => c > 0).length,
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [habits, weekOffset, viewedWeekLabel]);

  // Where carry-forward actions land: the day being viewed in day view,
  // today in week views.
  const carryTargetIdx = viewMode === "day" ? selectedDayIdx : todayIdx;
  const carryTargetLabel = DAY_LABELS[data?.days[carryTargetIdx]?.day || ""] || "today";

  // How far the carry panel looks for open tasks: everything before the day
  // being planned — so planning tomorrow tonight (or a day in a future week)
  // includes today and earlier days, not just "before today".
  const carryCutoffIdx = weekOffset === 0
    ? (viewMode === "day" ? Math.max(selectedDayIdx, todayIdx) : todayIdx)
    : (viewMode === "day" ? selectedDayIdx : 0);
  useEffect(() => {
    const d = data?.days[carryTargetIdx]?.day;
    if (d) setCarryDaySel(d);
  }, [carryTargetIdx, data]);

  // A past week is read-only until the owner says otherwise. The archive is
  // not sacred — it is their own notes, and taking something out of a
  // finished week or adding a link into it is ordinary work. What it should
  // not be is something you do by accident, so the unlock is one deliberate
  // press and it does not survive leaving the week.
  const isArchive = weekOffset < 0;
  const [archiveUnlocked, setArchiveUnlocked] = useState(false);
  useEffect(() => { setArchiveUnlocked(false); }, [weekOffset]);
  // What every editing path actually asks. `isArchive` stays the plain fact
  // of which week this is, for the things that are about the week rather
  // than about editing it.
  const readOnly = isArchive && !archiveUnlocked;

  // Which way a task can cross weeks from where we're standing: forward out of
  // the live week, back out of next week, nowhere from the read-only archive.
  // Navigation caps at +1, so there is never a choice of two directions.
  const crossDir: 1 | -1 | 0 = readOnly ? 0 : weekOffset === 0 ? 1 : weekOffset === 1 ? -1 : 0;

  const saveWeek = async () => {
    if (!data || readOnly) return;
    setSaving(true);
    const save = () => api.saveWeekPlan(data.days, dataOffsetRef.current, lastKnownMtime.current, isArchive, editedFrom());
    try {
      const res = await save().catch(async (e) => {
        // Newer on disk: usually only its notes or goals, see settleWeek
        if (!(e instanceof Error && e.message.includes("changed on disk")) || !(await settleWeek())) throw e;
        return save();
      });
      setSaved(true);
      baseDays.current = data.days;
      // It went through after all
      setError((m) => (m.startsWith("Offline") ? "" : m));
      // An edit made while this was on its way still has to be saved
      if (weekDataRef.current?.days === data.days) setDirty(false);
      setExternalChange(false);
      if (res.mtime) lastKnownMtime.current = res.mtime; else recordMtime();
      setTimeout(() => setSaved(false), 2000);
      // Let read-only views (Habits tab) recompute from the saved file
      window.dispatchEvent(new CustomEvent("week-saved"));
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Failed to save";
      if (msg.includes("changed on disk")) {
        // Another device (or Obsidian) changed the file — don't clobber.
        // The banner offers Reload; auto-save stays paused until then.
        setExternalChange(true);
      } else {
        setError(msg);
      }
    } finally {
      setSaving(false);
    }
  };

  // "I know mine is the latest" — overwrite whatever is on disk. Passing
  // null skips the expected_mtime guard; the returned mtime becomes the
  // new baseline so the change poll quiets down.
  const forceSaveWeek = async () => {
    if (!data || readOnly) return;
    setSaving(true);
    try {
      const res = await api.saveWeekPlan(data.days, dataOffsetRef.current, null, isArchive, editedFrom());
      setSaved(true);
      baseDays.current = data.days;
      if (weekDataRef.current?.days === data.days) setDirty(false);
      setExternalChange(false);
      setWeekCompare(null);
      if (res.mtime) lastKnownMtime.current = res.mtime; else recordMtime();
      setTimeout(() => setSaved(false), 2000);
      window.dispatchEvent(new CustomEvent("week-saved"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save");
    } finally {
      setSaving(false);
    }
  };

  // Auto-save: save every 30s when dirty and not paused
  useEffect(() => {
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
    if (dirty && !autoSavePaused && !saving && data && !readOnly && !externalChange) {
      autoSaveTimerRef.current = setTimeout(() => {
        saveWeek();
      }, isOffline() ? 300 : 2000);  // offline it only has to reach this device
    }
    return () => {
      if (autoSaveTimerRef.current) clearTimeout(autoSaveTimerRef.current);
    };
  }, [dirty, autoSavePaused, saving, data, externalChange]);

  // Splitter drag for notes panel resize
  const onSplitterDown = (e: React.MouseEvent) => {
    e.preventDefault();
    splitterDragging.current = true;
    const onMove = (ev: MouseEvent) => {
      if (!splitterDragging.current || !splitterContainer.current) return;
      const rect = splitterContainer.current.getBoundingClientRect();
      const x = ev.clientX - rect.left;
      const tasksPct = Math.min(75, Math.max(25, (x / rect.width) * 100));
      setNotesPanelPct(Math.round(100 - tasksPct));
    };
    const onUp = () => {
      splitterDragging.current = false;
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  };

  // Pomodoro timer tick
  const pomodoroState = pomodoro?.state ?? null;
  const pomodoroStartedAt = pomodoro?.startedAt ?? null;
  useEffect(() => {
    if (!pomodoroState || pomodoroState === "done" || pomodoroState === "break") return;

    const interval = setInterval(() => {
      setPomodoro((prev) => {
        if (!prev) return null;

        if (prev.state === "grace") {
          if (prev.graceRemaining <= 1) {
            sendNotification(
              "🍅 Grace Period Over!",
              `"${prev.taskText}" — Pomodoro is starting now!`,
              "pomo-grace"
            );
            return { ...prev, graceRemaining: 0, state: "running" };
          }
          return { ...prev, graceRemaining: prev.graceRemaining - 1 };
        }

        if (prev.state === "breakRunning") {
          if (prev.remaining <= 1) {
            sendNotification("☕ Break Over!", "Ready to start another round?", "pomo-break-done");
            return { ...prev, remaining: 0, state: "done" };
          }
          return { ...prev, remaining: prev.remaining - 1 };
        }

        // Running state
        if (prev.remaining <= 1) {
          sendNotification("🍅 Pomodoro Complete!", `"${prev.taskText}" — Time for a break?`, "pomo-done");
          return { ...prev, remaining: 0, state: "break" };
        }
        if (prev.remaining === 61) {
          sendNotification("🍅 1 Minute Left", `"${prev.taskText}" — wrapping up soon`, "pomo-warn");
        }
        return { ...prev, remaining: prev.remaining - 1 };
      });
    }, 1000);

    return () => clearInterval(interval);
  }, [pomodoroState, pomodoroStartedAt]);

  const startPomodoro = (dayIdx: number, taskIdx: number, taskText: string, minutes: number) => {
    // Time tracking stays a separate, deliberate ▶ action — the pomodoro
    // is a focus timer only.
    setPomodoro({
      taskIdx, dayIdx, taskText,
      duration: minutes * 60,
      remaining: minutes * 60,
      graceUsed: false,
      graceRemaining: 0,
      state: "running",
      startedAt: Date.now(),
    });
    setPomodoroPrompt(null);
  };

  const startGrace = (minutes: number) => {
    setPomodoro((prev) => prev ? { ...prev, state: "grace", graceUsed: true, graceRemaining: minutes * 60 } : null);
  };

  const startBreak = () => {
    setPomodoro((prev) => prev ? { ...prev, remaining: 5 * 60, state: "breakRunning" } : null);
  };

  const stopPomodoro = () => {
    // A curtain raised for this task came with the timer, so it goes with it.
    // One raised over some other task is somebody else's business.
    setUltraFocus((uf) => (uf && pomodoro && uf.dayIdx === pomodoro.dayIdx && uf.taskIdx === pomodoro.taskIdx ? null : uf));
    setPomodoro(null);
    setPomodoroPrompt(null);
    setPomodoroPos(null);
  };

  const restartPomodoro = () => {
    setPomodoro((prev) => {
      if (!prev) return null;
      return {
        ...prev,
        remaining: prev.duration,
        graceUsed: false,
        graceRemaining: 0,
        state: "running" as const,
        startedAt: Date.now(),
      };
    });
  };

  const formatTime = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${s.toString().padStart(2, "0")}`;
  };

  const canGrace = pomodoro && !pomodoro.graceUsed && pomodoro.state === "running" && (Date.now() - pomodoro.startedAt) < 5 * 60 * 1000;

  const addTask = (dayIdx: number, afterIdx: number, text: string, group?: string | null) => {
    if (!data) return;
    let fullText = group ? `${group}: ${text}` : text;
    // Task added while a context filter is active must stay visible in it:
    // if it wouldn't resolve into the selection, tag it with the first
    // selected context so it doesn't vanish from the current view.
    if (ctxEnabled && ctxSel.length > 0 && !ctxSel.includes(resolveContext(fullText, ctxMap, ctxTags))) {
      fullText = `${fullText} ${ctxTokenOf(ctxSel[0], ctxTags)}`;
    }
    const newTask: Task = {
      ...withWikiLinks(fullText),
      text: fullText, done: false, source_file: "Plan Week.md", context: "", tags: [], priority: "B", pillars: [], subtasks: [], focused: false, waiting: false,
    };
    // A task whose group already exists in the day joins it, wherever the
    // adding happened. Groups are contiguous runs, so inserting a
    // "Rotary: …" at the top of a day that already has a Rotary section
    // just makes a second Rotary heading — which is what "add it to the
    // group" was asking not to happen.
    //
    // Unless the caller already named the section: the ＋ on a group header
    // and a double-click on one of its rows both point at a definite place.
    // A group can have more than one run in a day (a loose task dropped into
    // the middle splits it), and hunting for the LAST run then fired the new
    // task to the far end of the day — past every loose task, which is what
    // "everything below jumped above it" looked like.
    const targetGroup = parseGroup(fullText).group;
    // afterIdx -1 means "before the first task in the day", which is a real
    // place when the caller named the group — it is where the ＋↑ on the
    // first group's header points. It was read as "no position given" and
    // sent the task to the foot of the group instead.
    const placed = !!group && group === targetGroup && afterIdx >= -1;
    let insertAt = afterIdx + 1;
    if (targetGroup && !placed) {
      let lastOfGroup = -1;
      data.days[dayIdx].tasks.forEach((t, i) => {
        if (parseGroup(t.text).group === targetGroup) lastOfGroup = i;
      });
      if (lastOfGroup >= 0) insertAt = lastOfGroup + 1;
    }
    const days = data.days.map((d, di) => {
      if (di !== dayIdx) return d;
      const tasks = [...d.tasks];
      tasks.splice(insertAt, 0, newTask);
      return { ...d, tasks };
    });
    applyTaskChange(days);
    // Close the input and leave the new task selected, ready to be given a
    // priority — rather than reopening the input further down the list.
    setAddingAt(null);
    setSelectedTask({ dayIdx, text: fullText });
    setTimeout(() => {
      const anchor = stripBucketMeta(stripCtxTokens(fullText));   // matches trackedTextOf
      document.querySelector(`[data-task-anchor="${CSS.escape(`week:${dayIdx}:${anchor}`)}"]`)
        ?.scrollIntoView({ block: "nearest" });
    }, 60);
  };

  /** Several tasks onto one day in one change. The ⚡ action-point strip
      books a whole call's worth at once, and calling addTask per task
      would have each of them start from the same stale snapshot — only
      the last would survive. Groups are matched to the casing the day
      already uses, so an AP from "rotary" joins "Rotary" instead of
      starting a twin heading. */
  /** Where a task belongs in a day so that its group stays one block.
      The week file opens a new "* Group:" header whenever the group changes
      between two consecutive tasks, so putting a grouped task on the end of a
      day splits its group into two sections on the page — the moved task sits
      away from the rest of its subject and has to be dragged back. Ungrouped
      tasks, and groups the day hasn't got yet, still go on the end. */
  const groupInsertAt = (tasks: Task[], text: string): number => {
    const group = parseGroup(text).group;
    if (!group) return tasks.length;
    let last = -1;
    tasks.forEach((t, i) => { if (parseGroup(t.text).group === group) last = i; });
    return last >= 0 ? last + 1 : tasks.length;
  };

  /** Spell a group the way the destination day already spells it, so "rotary"
      joins "Rotary" instead of opening a second section beside it. */
  const adoptGroupCasing = (task: Task, tasks: Task[]): Task => {
    const { group, label } = parseGroup(task.text);
    if (!group) return task;
    const canon = canonicalGroup(group, tasks.map((t) => t.text));
    return canon === group ? task : { ...task, text: `${canon}: ${label}`, clean_text: "" };
  };

  /** Drop a task into a day beside its own group. */
  const placeInDay = (tasks: Task[], task: Task): void => {
    const t = adoptGroupCasing(unpinText(task), tasks);
    tasks.splice(groupInsertAt(tasks, t.text), 0, t);
  };

  const addTasksToDay = (
    dayIdx: number,
    items: { text: string; group?: string | null }[],
    notes: { path: string; lines: number[] }[] = [],
  ) => {
    if (!data || items.length === 0) return;
    const days = data.days.map((d, di) => {
      if (di !== dayIdx) return d;
      const tasks = [...d.tasks];
      items.forEach((it) => {
        const group = canonicalGroup(it.group || "", tasks.map((t) => t.text));
        let fullText = group ? `${group}: ${it.text}` : it.text;
        if (ctxEnabled && ctxSel.length > 0 && !ctxSel.includes(resolveContext(fullText, ctxMap, ctxTags))) {
          fullText = `${fullText} ${ctxTokenOf(ctxSel[0], ctxTags)}`;
        }
        tasks.splice(groupInsertAt(tasks, fullText), 0, {
          ...withWikiLinks(fullText),
          text: fullText, done: false, source_file: "Plan Week.md", context: "", tags: [],
          priority: "B", pillars: [], subtasks: [], focused: false, waiting: false,
        });
      });
      return { ...d, tasks };
    });
    applyTaskChange(days, notes.length === 0 ? undefined : {
      undo: () => remarkAPs(notes, markOpen),
      redo: () => remarkAPs(notes, markHarvested),
    });
  };

  /** Re-read each note and move the booked lines between AP and AP→.
      Re-read rather than remember: the call note is a file other people
      and other installations write to, and the marker is the only part of
      it this is entitled to change. */
  const remarkAPs = async (
    notes: { path: string; lines: number[] }[],
    mark: (content: string, lines: number[]) => string,
  ) => {
    for (const n of notes) {
      try {
        const note = await api.readNote(n.path);
        const next = mark(note.content, n.lines);
        if (next !== note.content) await api.writeNote(n.path, next);
      } catch { /* the note moved or is being written — the week is still right */ }
    }
    window.dispatchEvent(new CustomEvent("ap-rescan"));
  };

  // The notes panel owns the action points; only the week owns the week.
  const bookRef = useRef(addTasksToDay);
  bookRef.current = addTasksToDay;
  useEffect(() => {
    const onBook = (e: Event) => {
      const d = (e as CustomEvent).detail as {
        dayIdx: number;
        items: { text: string; group?: string }[];
        notes?: { path: string; lines: number[] }[];
      };
      if (typeof d?.dayIdx !== "number" || !Array.isArray(d.items)) return;
      bookRef.current(d.dayIdx, d.items, d.notes || []);
    };
    window.addEventListener("ap-book-day", onBook);
    return () => window.removeEventListener("ap-book-day", onBook);
  }, []);

  // Selection belongs to the day you're looking at
  useEffect(() => { setCrossWeek(false); }, [priorityMenu, groupDayMenu]);
  useEffect(() => { setSelectedTask(null); }, [selectedDayIdx, viewMode, weekOffset]);

  // Log a habit completion: a checked Habit: task lands on the day being
  // looked at, not on today.
  //
  // The strip used to read and write today whatever day was open, so the
  // chip showed Friday's state while you were planning Wednesday, and a tap
  // meant for Wednesday landed on Friday — which is also how the same habit
  // got ticked twice in one day. A tick belongs to the day it was made on.
  // The strip only ever shows the current week, so the furthest this
  // reaches is a day in the week you are already in.
  /** Move one day's count for a habit, in whichever week is on screen.
   *
   *  The live week keeps its counts in week_days; a past week keeps them in
   *  the history row for that week. Writing to the wrong one would make the
   *  strip disagree with the file until the next reload — and on a past week
   *  it would quietly misreport the current week instead. */
  const bumpHabit = (h: Habit, dayIdx: number, delta: 1 | -1): Habit => {
    const i = weekOffset === 0 ? -1 : historyIdxOf(h);
    const src = (i >= 0 ? h.history_days?.[i] : h.week_days) || [0, 0, 0, 0, 0, 0, 0];
    const was = src[dayIdx] || 0;
    if (delta < 0 && was === 0) return h;
    const days = [...src];
    days[dayIdx] = Math.max(0, was + delta);
    if (i >= 0) {
      const hist = [...(h.history_days || [])];
      hist[i] = days;
      const counts = [...(h.history_counts || [])];
      if (counts[i] !== undefined) counts[i] = Math.max(0, counts[i] + delta);
      return { ...h, history_days: hist, history_counts: counts };
    }
    return {
      ...h,
      week_days: days,
      week_count: Math.max(0, h.week_count + delta),
      // A day stops counting only when its last log goes.
      days_done: delta > 0
        ? (was === 0 ? h.days_done + 1 : h.days_done)
        : (was <= 1 ? Math.max(0, h.days_done - 1) : h.days_done),
      today_count: dayIdx === todayIdx ? Math.max(0, h.today_count + delta) : h.today_count,
    };
  };

  const logHabit = (habit: Habit, variant?: string, time?: HabitTime) => {
    // A past week is writable once it has been unlocked — the same override
    // that lets an archived task be edited. Forgetting to tick on Sunday and
    // noticing on Monday is the ordinary case, not an edge one.
    if (!data || (weekOffset !== 0 && readOnly)) return;
    const dayIdx = habitDayIdx;
    const label = variant || habit.name;
    const newTask: Task = {
      links: [], clean_text: "",
      text: `Habit: ${label}`, done: true, source_file: "Plan Week.md", context: "", tags: [],
      priority: "C", pillars: [], subtasks: [], focused: false, waiting: false,
    };
    // A day the file never wrote gets its heading written on save — the
    // backend shapes that heading off the ones the file does have, so
    // back-filling a forgotten day keeps the file's own style.
    const days = data.days.map((d, di) => (di === dayIdx ? { ...d, tasks: [...d.tasks, newTask] } : d));
    applyTaskChange(days);
    setHabits((prev) => prev.map((h) => h.name === habit.name ? bumpHabit(h, dayIdx, +1) : h));
    // Timed habits also write a time-log entry, so intent (duration in the
    // habit) can be compared against reality (the month log)
    if (time) {
      api.addTimeEntry({
        date: new Date().toISOString().slice(0, 10),
        start: time.start,
        end: shiftTime(time.start, time.minutes),
        text: label,
      }).then(() => window.dispatchEvent(new CustomEvent("time-changed"))).catch(() => {});
    }
  };

  /** Take back a habit logged on the day being looked at.
   *
   *  A log is a checked "Habit: <label>" task on that day, so taking it back
   *  is removing that task; there is nothing else to undo. Only ever that
   *  day's log — Wednesday's tick is Wednesday's to remove, and a chip open
   *  on Thursday must not reach back and take it. A variant counts as its
   *  habit, since that is what was tapped. */
  const unlogHabit = (habit: Habit) => {
    if (!data || (weekOffset !== 0 && readOnly)) return;
    const dayIdx = habitDayIdx;
    const labels = new Set([habit.name, ...habit.variants].map((s) => s.trim().toLowerCase()));
    const day = data.days[dayIdx];
    if (!day) return;
    let at = -1;
    day.tasks.forEach((t, i) => {
      const m = t.text.match(/^\s*Habit:\s*(.+?)\s*$/i);
      if (m && labels.has(m[1].toLowerCase())) at = i;
    });
    if (at < 0) return;
    const days = data.days.map((d, di) =>
      di === dayIdx ? { ...d, tasks: d.tasks.filter((_, i) => i !== at) } : d);
    applyTaskChange(days);
    setHabits((prev) => prev.map((h) => h.name === habit.name ? bumpHabit(h, dayIdx, -1) : h));
  };

  // Drop the @pin marker from a task text — pins never survive a carry;
  // surfacing an errand during work hours is a per-day decision.
  const unpinText = (t: Task): Task =>
    isPinnedText(t.text) ? { ...t, text: t.text.replace(/\s*@pin\b/gi, ""), clean_text: "" } : t;

  // Move a task from a previous day to the current day (daily carry-over)
  const moveTaskToDay = (fromDayIdx: number, fromTaskIdx: number, toDayIdx: number) => {
    if (!data || fromDayIdx === toDayIdx) return;
    const days = data.days.map((d) => ({ ...d, tasks: [...d.tasks] }));
    const [moved] = days[fromDayIdx].tasks.splice(fromTaskIdx, 1);
    placeInDay(days[toDayIdx].tasks, moved);
    applyTaskChange(days);
  };

  /** A task as the other week's file should receive it: no pin, and only the
   *  steps still open. */
  const crossWeekItem = (task: Task, targetDayIdx: number, dir: 1 | -1) => ({
    // Going back it is the same task that moves. Going forward the original
    // stays behind as a stub, so what arrives is a new one.
    k: dir === -1 ? task.k : undefined,
    text: task.text.replace(/\s*@pin\b/gi, ""),
    day: DAY_NAMES[targetDayIdx],
    subtasks: (task.subtasks ?? []).filter((st) => !st.done).map((st) => ({ text: st.text, done: false })),
    focused: task.focused,
    waiting: task.waiting,
    priority: task.priority || "C",
  });

  // Move a task to the SAME weekday row but a week over — forward into next
  // week, or back from next week into this one. Weeks are capped at +1 either
  // way, so the target is always a live, writable file.
  //
  // Forward leaves a stub in the closing week: ticked, with the waiting
  // hourglass, so the archive records "this moved on" rather than the line
  // silently vanishing. Nothing counts completions anywhere, so the tick
  // inflates no score; the hourglass is what separates a push from a finish.
  // The hourglass goes on the stub ONLY — forcing it onto every moved task
  // would stop it meaning "blocked on someone else" in the live week.
  //
  // Backward leaves nothing behind. Pulling work out of a week that has not
  // started yet is re-planning, not slippage, and there is no history to keep
  // honest — so the line is simply removed.
  //
  // The target file is written first: if that fails, this week is untouched
  // rather than left with a task ticked off that never arrived anywhere.
  const moveTaskAcrossWeeks = async (dayIdx: number, taskIdx: number, targetDayIdx: number, dir: 1 | -1) => {
    if (!data || readOnly) return;
    const targetOffset = weekOffset + dir;
    if (targetOffset < 0 || targetOffset > 1) return;
    const task = data.days[dayIdx]?.tasks[taskIdx];
    if (!task) return;
    const item = crossWeekItem(task, targetDayIdx, dir);
    const writeTarget = async () => {
      // The carry route 404s unless the target week file is already there.
      if (targetOffset === 1) await api.createNextWeek();
      // No sourceOffset — the week being viewed is handled locally below, so
      // the backend never rewrites the file the autosave is about to write.
      await api.carryForward([item], targetOffset);
    };
    try {
      await writeTarget();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to move the task a week");
      return;
    }
    const days = data.days.map((d, di) => {
      if (di !== dayIdx) return d;
      const tasks = [...d.tasks];
      if (dir === 1) tasks[taskIdx] = unpinText({ ...tasks[taskIdx], done: true, waiting: true });
      else tasks.splice(taskIdx, 1);
      return { ...d, tasks };
    });
    // Undo has to reach into the other week's file too, or the task sits in both.
    applyTaskChange(days, {
      undo: async () => { try { await api.resolveCarry(item.text, targetOffset, "delete"); } catch { /* already gone */ } },
      redo: async () => { try { await writeTarget(); } catch { /* surfaced on the first move */ } },
    });
  };

  // Move ALL of a day's open (and context-visible) tasks to another day
  const moveOpenTasksToDay = (fromDayIdx: number, toDayIdx: number) => {
    if (!data || fromDayIdx === toDayIdx) return;
    const days = data.days.map((d) => ({ ...d, tasks: [...d.tasks] }));
    const open = days[fromDayIdx].tasks.filter((t) => !t.done && taskVisibleInMode(t.text));
    days[fromDayIdx] = { ...days[fromDayIdx], tasks: days[fromDayIdx].tasks.filter((t) => t.done || !taskVisibleInMode(t.text)) };
    const dest = [...days[toDayIdx].tasks];
    open.forEach((t) => placeInDay(dest, t));
    days[toDayIdx] = { ...days[toDayIdx], tasks: dest };
    applyTaskChange(days);
  };

  // Resolve an earlier-day task in place: mark done (did it, forgot to tick)
  // or delete (no longer relevant). Used by the daily-carry panel.
  const resolveDayTask = (dayIdx: number, taskIdx: number, action: "done" | "delete") => {
    if (!data) return;
    const days = data.days.map((d, di) => {
      if (di !== dayIdx) return d;
      const tasks = [...d.tasks];
      if (action === "delete") tasks.splice(taskIdx, 1);
      else tasks[taskIdx] = unpinText({ ...tasks[taskIdx], done: true });
      return { ...d, tasks };
    });
    applyTaskChange(days);
  };

  // Send all mode-visible open tasks from days before today to the bucket
  const earlierDaysToBucket = async (beforeDayIdx: number) => {
    if (!data) return;
    const moved: Task[] = [];
    const days = data.days.map((d, di) => {
      if (di >= beforeDayIdx) return d;
      const open = d.tasks.filter((t) => !t.done && taskVisibleInMode(t.text));
      if (open.length === 0) return d;
      moved.push(...open);
      return { ...d, tasks: d.tasks.filter((t) => t.done || !taskVisibleInMode(t.text)) };
    });
    if (moved.length === 0) return;
    try {
      await writeBucketTasks((current) => [
        ...current.tasks,
        ...moved.map((t) => ({ text: t.text, priority: t.priority || "C", focused: t.focused, waiting: t.waiting, subtasks: t.subtasks })),
      ]);
      applyTaskChange(days);
      refreshBucket();
      window.dispatchEvent(new CustomEvent("bucket-changed"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to move to bucket");
    }
  };

  // Move all open tasks from previous days to today.
  // Bulk moves only touch tasks visible in the active context mode — what the
  // panel shows is exactly what moves; hidden contexts stay put.
  const carryAllFromPreviousDays = (uptoIdx: number, toDayIdx: number) => {
    if (!data) return;
    const days = data.days.map((d) => ({ ...d, tasks: [...d.tasks] }));
    const moved: Task[] = [];
    for (let di = 0; di < uptoIdx; di++) {
      if (di === toDayIdx) continue;
      const openTasks = days[di].tasks.filter((t) => !t.done && taskVisibleInMode(t.text));
      const remaining = days[di].tasks.filter((t) => t.done || !taskVisibleInMode(t.text));
      moved.push(...openTasks.map(unpinText));
      days[di] = { ...days[di], tasks: remaining };
    }
    days[toDayIdx] = { ...days[toDayIdx], tasks: [...days[toDayIdx].tasks, ...moved] };
    applyTaskChange(days);
  };

  // A completed task that came from a call note flips its AP line to "AP ✓"
  // in the source file, so the call log itself shows the action is done.
  const syncAPDone = (task: Task) => {
    const links = [...task.text.matchAll(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g)].map((m) => m[1].trim());
    if (links.length === 0) return;
    const label = stripBucketMeta(stripCtxTokens(parseGroup(task.text).label))
      .replace(/\[\[[^\]]+\]\]/g, "").trim();
    links.forEach(async (name) => {
      try {
        const res = await api.vaultSearch(name, 1);
        if (res.results.length === 0) return;
        const { path } = res.results[0];
        const note = await api.readNote(path);
        const updated = markAPDone(note.content, label);
        if (updated) await api.writeNote(path, updated);
      } catch { /* cosmetic sync — never block completion */ }
    });
  };

  const toggleDone = (dayIdx: number, taskIdx: number) => {
    if (!data) return;
    const completing = !data.days[dayIdx]?.tasks[taskIdx]?.done;
    // Completing the task ends its pomodoro and lifts its curtain — the thing
    // they were both for is done.
    if (completing && pomodoro && pomodoro.dayIdx === dayIdx && pomodoro.taskIdx === taskIdx) {
      setPomodoro(null);
    }
    if (completing && ultraFocus && ultraFocus.dayIdx === dayIdx && ultraFocus.taskIdx === taskIdx) {
      setUltraFocus(null);
    }
    // A line carrying a source's ~x ref reports its completion back (seam 5).
    // Every registered source is told — refs are content-addressed, so the
    // ones that don't own it refuse, and a failure is one console line: the
    // tick here stands either way, and the source's file is the truth the
    // next read shows. Un-ticking reports nothing; the seam has no inverse.
    if (completing) {
      const ref = externalRef(data.days[dayIdx]?.tasks[taskIdx]?.text || "");
      if (ref) {
        weekSources().forEach((s) =>
          s.complete(ref).catch((e) =>
            console.warn(`[nowspace] week source "${s.id}" complete failed`, e),
          ),
        );
      }
    }
    const days = data.days.map((d, di) => {
      if (di !== dayIdx) return d;
      const tasks = [...d.tasks];
      const newDone = !tasks[taskIdx].done;
      const subtasks = newDone && tasks[taskIdx].subtasks?.length
        ? tasks[taskIdx].subtasks.map((s) => ({ ...s, done: true }))
        : tasks[taskIdx].subtasks;
      tasks[taskIdx] = { ...tasks[taskIdx], done: newDone, subtasks };
      // Completing a pinned exception clears the pin
      if (newDone) tasks[taskIdx] = unpinText(tasks[taskIdx]);
      if (newDone) syncAPDone(tasks[taskIdx]);
      return { ...d, tasks };
    });
    applyTaskChange(days);
  };

  const togglePinned = (dayIdx: number, taskIdx: number) => {
    if (!data) return;
    const days = data.days.map((d, di) => {
      if (di !== dayIdx) return d;
      const tasks = [...d.tasks];
      const t = tasks[taskIdx];
      tasks[taskIdx] = isPinnedText(t.text)
        ? { ...t, text: t.text.replace(/\s*@pin\b/gi, ""), clean_text: "" }
        : { ...t, text: `${t.text.trimEnd()} @pin`, clean_text: "" };
      return { ...d, tasks };
    });
    applyTaskChange(days);
  };

  // Explicit epic marker (@epic token) — flips subtask ticking between
  // in-place checks and graduation into the day's completed history
  const toggleEpic = (dayIdx: number, taskIdx: number) => {
    if (!data) return;
    const days = data.days.map((d, di) => {
      if (di !== dayIdx) return d;
      const tasks = [...d.tasks];
      const t = tasks[taskIdx];
      tasks[taskIdx] = isEpicText(t.text)
        ? { ...t, text: t.text.replace(/\s*@epic\b/gi, ""), clean_text: "" }
        : { ...t, text: `${t.text.trimEnd()} @epic`, clean_text: "" };
      return { ...d, tasks };
    });
    applyTaskChange(days);
  };

  const toggleFocus = (dayIdx: number, taskIdx: number) => {
    if (!data) return;
    const days = data.days.map((d, di) => {
      if (di !== dayIdx) return d;
      const tasks = [...d.tasks];
      tasks[taskIdx] = { ...tasks[taskIdx], focused: !tasks[taskIdx].focused };
      return { ...d, tasks };
    });
    applyTaskChange(days);
  };

  const toggleWaiting = (dayIdx: number, taskIdx: number) => {
    if (!data) return;
    const days = data.days.map((d, di) => {
      if (di !== dayIdx) return d;
      const tasks = [...d.tasks];
      tasks[taskIdx] = { ...tasks[taskIdx], waiting: !tasks[taskIdx].waiting };
      return { ...d, tasks };
    });
    applyTaskChange(days);
  };

  const deleteTask = (dayIdx: number, taskIdx: number) => {
    if (!data) return;
    const days = data.days.map((d, di) => {
      if (di !== dayIdx) return d;
      const tasks = [...d.tasks];
      tasks.splice(taskIdx, 1);
      return { ...d, tasks };
    });
    applyTaskChange(days);
  };

  const sendToBucket = async (dayIdx: number, taskIdx: number, horizon: string = "") => {
    if (!data || readOnly) return;
    const task = data.days[dayIdx]?.tasks[taskIdx];
    if (!task) return;
    pushUndo("tasks");
    try {
      // The move takes the task by its place in the file, so the file first
      // has to be what is on screen
      await flushIfDirty();
      const result = await api.moveToBucket(task, taskIdx, dayIdx, weekOffset, horizon);
      setBucketCount(result.bucket_count);
      // Remove from local state
      const days = data.days.map((d, di) => {
        if (di !== dayIdx) return d;
        const tasks = [...d.tasks];
        tasks.splice(taskIdx, 1);
        return { ...d, tasks };
      });
      setData({ ...data, days });
      baseDays.current = days;
      // Notify Bucket component to refresh
      window.dispatchEvent(new CustomEvent("bucket-changed"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to send to bucket");
    }
  };

  const sendGroupToBucket = async (dayIdx: number, groupName: string) => {
    if (!data || readOnly) return;
    const day = data.days[dayIdx];
    if (!day) return;
    // Collect indices of tasks in this group (reverse order to avoid index shifting)
    const indices: number[] = [];
    day.tasks.forEach((t, i) => {
      if (!t.done && parseGroup(t.text).group === groupName) indices.push(i);
    });
    if (indices.length === 0) return;
    try {
      // Send from highest index first so earlier indices stay valid
      await flushIfDirty();
      for (const idx of indices.reverse()) {
        await api.moveToBucket(day.tasks[idx], idx, dayIdx, weekOffset);
      }
      // Refresh state
      const weekResult = await api.getWeekPlan(weekOffset);
      setData(weekResult);
      baseDays.current = weekResult.days;
      const bucketResult = await api.getBucket();
      setBucketCount(bucketResult.tasks.length);
      setBucketTasks(bucketResult.tasks);
      window.dispatchEvent(new CustomEvent("bucket-changed"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to send group to bucket");
    }
  };

  const pullFromBucket = async (bucketIdx: number, dayIdx: number, targetGroup?: string | null) => {
    if (!data || readOnly) return;
    try {
      // Flush pending edits + cancel the autosave first so a stale whole-file save
      // can't revert this partial backend write (same class of bug as carry-forward).
      await flushIfDirty();
      const item = bucketTasks[bucketIdx];
      if (!item) return;
      await api.moveFromBucket(item, bucketIdx, dayIdx, weekOffset);
      // Refresh both
      let weekResult = await api.getWeekPlan(weekOffset);
      // If dropped on a group, re-prefix the last task added to that day
      if (targetGroup && weekResult.days[dayIdx]) {
        const dayTasks = weekResult.days[dayIdx].tasks;
        if (dayTasks.length > 0) {
          const lastTask = dayTasks[dayTasks.length - 1];
          const { group, label } = parseGroup(lastTask.text);
          if (group !== targetGroup) {
            const from = { label: weekResult.week_label, base: weekResult.days };
            const regrouped = { ...lastTask, text: `${targetGroup}: ${label}` };
            weekResult = { ...weekResult, days: weekResult.days.map((d, i) =>
              i === dayIdx ? { ...d, tasks: [...d.tasks.slice(0, -1), regrouped] } : d) };
            // Save the re-prefixed version (freshly fetched — no stale-write guard needed)
            await api.saveWeekPlan(weekResult.days, weekOffset, undefined, false, from);
          }
        }
      }
      setData(weekResult);
      baseDays.current = weekResult.days;
      recordMtime();
      refreshBucket();
      window.dispatchEvent(new CustomEvent("bucket-changed"));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to pull from bucket");
    }
  };

  const moveToGroup = (dayIdx: number, taskIdx: number, newGroup: string | null) => {
    if (!data) return;
    const days = data.days.map((d, di) => {
      if (di !== dayIdx) return d;
      const tasks = [...d.tasks];
      const task = { ...tasks[taskIdx] };
      const { label } = parseGroup(task.text);
      task.text = newGroup ? `${newGroup}: ${label}` : label;
      tasks[taskIdx] = task;
      return { ...d, tasks };
    });
    applyTaskChange(days);
    setGroupPicker(null);
  };

  const editTask = (dayIdx: number, taskIdx: number, newText: string) => {
    if (!data) return;
    let trimmed = newText.trim();
    if (!trimmed) return; // don't allow empty — use delete instead
    const days = data.days.map((d, di) => {
      if (di !== dayIdx) return d;
      const tasks = [...d.tasks];
      const old = tasks[taskIdx];
      // Nor does it show linked notes (they are an icon on the row) or the
      // tilde tokens, like the size a scheduled item takes back to the bucket.
      const links = linksToKeep(old.text, getDisplayText(old), trimmed);
      if (links.length) trimmed = `${trimmed} ${links.join(" ")}`;
      // The edit input shows the label with @tokens stripped — re-append the
      // original tokens unless the user typed their own into the new text.
      if (!/@(w|v|p|pin|epic)\b/i.test(trimmed)) {
        const oldTokens = old.text.match(CTX_TOKEN_RE);
        if (oldTokens) trimmed = `${trimmed} ${oldTokens.map((t) => t.trim()).join(" ")}`;
      }
      const meta = old.text.match(new RegExp(BUCKET_META_RE.source, "gi"));
      if (meta) trimmed = `${trimmed} ${meta.map((t) => t.trim()).join(" ")}`;
      // Re-derive clean_text and links from the new text: the server's versions
      // are stale now, and the row would show the old label or raw brackets.
      const parsed = withWikiLinks(trimmed);
      tasks[taskIdx] = {
        ...old, text: trimmed, clean_text: parsed.clean_text,
        links: parsed.links.map((l) => old.links?.find((o) => o.name === l.name) ?? l),
      };
      return { ...d, tasks };
    });
    applyTaskChange(days);
    setEditingTask(null);
  };

  // --- Subtask handlers ---
  const toggleExpandSubtasks = (dayIdx: number, taskIdx: number) => {
    const key = `${dayIdx}-${taskIdx}`;
    // The ⋯ menu hangs under the row — exactly where the steps appear. Asking
    // for the steps is asking to read them, so the menu gets out of the way.
    setActionMenu(null);
    setExpandedSubtasks((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleSubtaskDone = (dayIdx: number, taskIdx: number, subIdx: number) => {
    if (!data) return;
    const parent = data.days[dayIdx]?.tasks[taskIdx];
    const sub = parent?.subtasks?.[subIdx];
    // Epic graduation: ticking a step of an @epic task removes it from the
    // epic and records it as its own completed "Epic — step" task on today
    // (the epic's day when viewing another week). Completed steps stay on
    // the day they were earned even when the epic later moves on; when the
    // last step graduates, the epic itself completes.
    if (parent && sub && !sub.done && isEpicText(parent.text)) {
      const targetIdx = weekOffset === 0 ? todayIdx : dayIdx;
      const label = stripCtxTokens(parent.text).trim();
      const gradTask: Task = {
        text: `${label} — ${sub.text}`, done: true, source_file: "", context: "",
        tags: [], priority: parent.priority || "", pillars: [], subtasks: [],
        focused: false, waiting: false, links: [], clean_text: "",
      };
      const days = data.days.map((d, di) => {
        if (di !== dayIdx && di !== targetIdx) return d;
        let tasks = [...d.tasks];
        if (di === dayIdx) {
          const subtasks = [...(tasks[taskIdx].subtasks || [])];
          subtasks.splice(subIdx, 1);
          tasks[taskIdx] = {
            ...tasks[taskIdx], subtasks, clean_text: "",
            done: subtasks.length === 0 ? true : tasks[taskIdx].done,
          };
        }
        if (di === targetIdx) tasks = [...tasks, gradTask];
        return { ...d, tasks };
      });
      applyTaskChange(days);
      return;
    }
    const days = data.days.map((d, di) => {
      if (di !== dayIdx) return d;
      const tasks = [...d.tasks];
      const subtasks = [...(tasks[taskIdx].subtasks || [])];
      subtasks[subIdx] = { ...subtasks[subIdx], done: !subtasks[subIdx].done };
      tasks[taskIdx] = { ...tasks[taskIdx], subtasks };
      return { ...d, tasks };
    });
    applyTaskChange(days);
  };

  const deleteSubtask = (dayIdx: number, taskIdx: number, subIdx: number) => {
    if (!data) return;
    const days = data.days.map((d, di) => {
      if (di !== dayIdx) return d;
      const tasks = [...d.tasks];
      const subtasks = [...(tasks[taskIdx].subtasks || [])];
      subtasks.splice(subIdx, 1);
      tasks[taskIdx] = { ...tasks[taskIdx], subtasks };
      return { ...d, tasks };
    });
    applyTaskChange(days);
  };

  const editSubtask = (dayIdx: number, taskIdx: number, subIdx: number, newText: string) => {
    if (!data) return;
    const trimmed = newText.trim();
    if (!trimmed) return;
    const days = data.days.map((d, di) => {
      if (di !== dayIdx) return d;
      const tasks = [...d.tasks];
      const subtasks = [...(tasks[taskIdx].subtasks || [])];
      subtasks[subIdx] = { ...subtasks[subIdx], text: trimmed };
      tasks[taskIdx] = { ...tasks[taskIdx], subtasks };
      return { ...d, tasks };
    });
    applyTaskChange(days);
    setEditingSubtask(null);
  };

  const addSubtask = (dayIdx: number, taskIdx: number, text: string) => {
    if (!data) return;
    const trimmed = text.trim();
    if (!trimmed) return;
    const days = data.days.map((d, di) => {
      if (di !== dayIdx) return d;
      const tasks = [...d.tasks];
      const subtasks = [...(tasks[taskIdx].subtasks || [])];
      if (addSubAfter !== null && addSubAfter < subtasks.length) {
        subtasks.splice(addSubAfter + 1, 0, { text: trimmed, done: false });
        setAddSubAfter(addSubAfter + 1);
      } else {
        subtasks.push({ text: trimmed, done: false });
      }
      tasks[taskIdx] = { ...tasks[taskIdx], subtasks };
      return { ...d, tasks };
    });
    applyTaskChange(days);
  };

  const demoteToSubtask = (targetDayIdx: number, targetTaskIdx: number) => {
    if (!data || !dragRef.current) return;
    const { fromDay, fromIdx } = dragRef.current;
    if (fromDay === targetDayIdx && fromIdx === targetTaskIdx) return; // can't drop on self
    const days = data.days.map((d) => ({ ...d, tasks: [...d.tasks] }));
    const [removed] = days[fromDay].tasks.splice(fromIdx, 1);
    // Adjust target index if same day and source was before target
    const adjustedIdx = (fromDay === targetDayIdx && fromIdx < targetTaskIdx) ? targetTaskIdx - 1 : targetTaskIdx;
    const targetTask = days[targetDayIdx].tasks[adjustedIdx];
    const { label } = parseGroup(removed.text);
    const newSub = { text: label, done: removed.done };
    days[targetDayIdx].tasks[adjustedIdx] = { ...targetTask, subtasks: [...(targetTask.subtasks || []), newSub] };
    applyTaskChange(days);
    dragRef.current = null;
    setDropTarget(null);
    // Auto-expand subtasks so the user sees the result
    const key = `${targetDayIdx}-${adjustedIdx}`;
    setExpandedSubtasks((prev) => new Set(prev).add(key));
  };

  const startBreakdown = (dayIdx: number, taskIdx: number) => {
    const key = `${dayIdx}-${taskIdx}`;
    const task = data?.days[dayIdx]?.tasks[taskIdx];
    const hasSubtasks = !!(task?.subtasks?.length);
    const wasExpanded = expandedSubtasks.has(key);

    if (wasExpanded && hasSubtasks) {
      // Toggle collapse if already expanded and has subtasks
      setExpandedSubtasks((prev) => { const next = new Set(prev); next.delete(key); return next; });
      setAddingSubtask(null);
      return;
    }
    // Expand and show input only when no subtasks yet
    setExpandedSubtasks((prev) => new Set(prev).add(key));
    if (!hasSubtasks) {
      setAddingSubtask({ dayIdx, taskIdx });
      setAddSubAfter(null);
    }
  };

  const cancelAddSubtask = (dayIdx: number, taskIdx: number) => {
    setAddingSubtask(null);
    setAddSubAfter(null);
    // Collapse if task still has no subtasks
    if (data) {
      const task = data.days[dayIdx]?.tasks[taskIdx];
      if (!task?.subtasks?.length) {
        const key = `${dayIdx}-${taskIdx}`;
        setExpandedSubtasks((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    }
  };

  const setPriority = (dayIdx: number, taskIdx: number, priority: string) => {
    if (!data) return;
    const days = data.days.map((d, di) => {
      if (di !== dayIdx) return d;
      const tasks = [...d.tasks];
      tasks[taskIdx] = { ...tasks[taskIdx], priority };
      // Don't re-sort — group view order is master; seq numbers will update automatically
      return { ...d, tasks };
    });
    applyTaskChange(days);
    setPriorityMenu(null);
  };

  /** The arrow in a day picker that aims it at the week next door. Shared by
   *  the task's badge menu and the group header's picker. */
  const weekToggle = () => crossDir !== 0 && (
    <button onClick={(e) => { e.stopPropagation(); setCrossWeek((v) => !v); }}
      title={crossWeek
        ? `Back to ${crossDir === 1 ? "this" : "next"} week — the days mean ${crossDir === 1 ? "next" : "this"} week right now`
        : `${crossDir === 1 ? "Next" : "This"} week — then pick the day`}
      className={`px-1 py-0 rounded text-[11px] font-bold leading-none ${crossWeek ? "bg-[var(--amber-text)] text-[var(--bg)]" : "text-[var(--amber-text)] hover:bg-[var(--amber-bg)] hover:text-[var(--amber-text)]"}`}
      style={!crossWeek ? { border: "1px solid var(--amber-border)" } : undefined}>
      {/* The glyph always shows what the NEXT press does: aim at the week
          next door, then aim back at the one you're standing in. Without
          the flip the only "come back" affordance is un-highlighting a
          button, which reads as nothing at all. */}
      {(crossWeek ? -crossDir : crossDir) === 1 ? "\u2192" : "\u2190"}
    </button>
  );

  // Badge menu for a planned task — priority row, park-in-bucket row
  // (n/nw/m horizons or plain 🪣), and move-to-weekday row. Mirrors the
  // Bucket tab's picker so both tabs steer tasks the same way.
  const planTaskMenu = (dayIdx: number, taskIdx: number, task: Task) => (
    <div className="absolute left-0 top-full mt-0.5 z-20 rounded shadow-md p-1 space-y-1" style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}>
      <div className="flex gap-0.5">
        {PRIORITIES.filter((p) => p !== task.priority).map((p) => (
          <button key={p} onClick={(e) => { e.stopPropagation(); setPriority(dayIdx, taskIdx, p); }}
            className={`px-1 py-0 rounded text-[10px] font-bold cursor-pointer hover:opacity-70 ${PRIORITY_BADGE[p]}`}>
            {p}
          </button>
        ))}
      </div>
      <div className="flex gap-0.5 pt-0.5" style={{ borderTop: "1px solid var(--border)" }}>
        {([["", "bucket", "Back into the bucket"], ["n", "n", "Bucket — this week"], ["nw", "nw", "Bucket — next week"], ["m", "m", "Bucket — next month"]] as const).map(([hz, lbl, tip]) => (
          <button key={lbl} onClick={(e) => { e.stopPropagation(); setPriorityMenu(null); sendToBucket(dayIdx, taskIdx, hz); }}
            title={tip}
            className="px-1 py-0 rounded text-[10px] num text-theme-secondary hover:bg-theme-active hover:text-theme-active"
            style={{ border: "1px solid var(--border)" }}>
            {lbl === "bucket" ? <Icon name="bucket" size={12} className="-mt-px" /> : lbl}
          </button>
        ))}
      </div>
      <div className="flex gap-0.5 pt-0.5 items-center" style={{ borderTop: "1px solid var(--border)" }}>
        {/* One toggle, not a second row: the arrow flips the same seven buttons
            over to the week next door. Which way it points is the only way it
            can go — forward from the live week, back from next week. The
            archive is read-only, so it gets no arrow at all. */}
        {weekToggle()}
        {/* The other week's same weekday is a real target, so no day is skipped there. */}
        {DAY_SHORT.map((d, di) => (crossWeek || di !== dayIdx) && (
          <button key={d} onClick={(e) => {
              e.stopPropagation(); setPriorityMenu(null);
              if (crossWeek && crossDir !== 0) moveTaskAcrossWeeks(dayIdx, taskIdx, di, crossDir);
              else moveTaskToDay(dayIdx, taskIdx, di);
            }}
            title={crossWeek ? `${crossDir === 1 ? "Next" : "This"} week — ${d}` : `Move to ${d}`}
            className={`px-1 py-0 rounded text-[10px] ${crossWeek ? "hover:bg-[var(--amber-bg)] hover:text-[var(--amber-text)]" : "hover:bg-theme-active hover:text-theme-active"}`}
            style={{ color: "var(--text-secondary)" }}>
            {d.slice(0, 2)}
          </button>
        ))}
      </div>
      {(task.subtasks?.length ?? 0) > 0 && (
        <div className="flex gap-0.5 pt-0.5" style={{ borderTop: "1px solid var(--border)" }}>
          <button onClick={(e) => { e.stopPropagation(); toggleEpic(dayIdx, taskIdx); }}
            title={isEpicText(task.text)
              ? "Epic off — steps go back to ticking in place"
              : "Epic — ticking a step records it as a completed task for today"}
            className={`px-1 py-0 rounded text-[10px] font-medium ${isEpicText(task.text) ? "bg-[var(--amber-bg)] text-[var(--amber-text)] font-bold" : "text-theme-secondary"}`}
            style={!isEpicText(task.text) ? { border: "1px solid var(--border)" } : undefined}>
            <span className="inline-flex items-center gap-0.5"><Icon name="steps" size={12} /> epic</span>
          </button>
        </div>
      )}
    </div>
  );

  // --- Task drag handlers ---
  const handleDragStart = (dayIdx: number, taskIdx: number, group: string | null = null, e?: React.DragEvent) => {
    dragRef.current = { fromDay: dayIdx, fromIdx: taskIdx, group };
    dragGroupRef.current = null;
    // Set dataTransfer so the drag works with external drop targets (bucket icon)
    if (e) {
      e.dataTransfer.setData("text/plain", JSON.stringify({ dayIdx, taskIdx }));
      e.dataTransfer.effectAllowed = "move";
    }
  };

  const handleDragOver = (e: React.DragEvent, dayIdx: number, taskIdx: number, _group: string | null = null, nextIdx?: number) => {
    // Accept individual task drags, group drags, subtask-to-task promotions, and vault note drops
    const dominated = dragGroupRef.current || dragRef.current ||
      e.dataTransfer.types.includes("subtask") || e.dataTransfer.types.includes("bucket-task") ||
      e.dataTransfer.types.includes("carry-task") || e.dataTransfer.types.includes("carry-group") ||
      e.dataTransfer.types.includes("daily-carry-task") || e.dataTransfer.types.includes("daily-carry-day") ||
      e.dataTransfer.types.includes("vault-note-name");
    if (!dominated) return;
    e.preventDefault();
    // Keep the container-level "drop at end" fallback from overwriting the row indicator
    e.stopPropagation();

    // A row indicator replaces any group-header highlight from a group drag
    setDropGroupTarget(null);

    // For vault note drops, just highlight the task (no reorder)
    if (e.dataTransfer.types.includes("vault-note-name")) {
      setDropTarget({ day: dayIdx, idx: taskIdx, zone: "task" });
      return;
    }

    // Use mouse Y position relative to the element to decide above vs below.
    // In priority-sorted views the row below is not taskIdx + 1 in the stored
    // array — callers pass the next *displayed* row's index as nextIdx.
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const midY = rect.top + rect.height / 2;
    const insertIdx = e.clientY < midY ? taskIdx : (nextIdx ?? taskIdx + 1);
    setDropTarget({ day: dayIdx, idx: insertIdx, zone: "task" });
  };

  /** Which stored index a pointer at clientY is aiming at, read off the rows
   *  that are actually on screen. The rails and the rows each answer for their
   *  own pixels, but a list is full of pixels that belong to neither — the
   *  "+ Add task" row, a group's left gutter, the space beside a step list. A
   *  dragover there used to leave the PREVIOUS target standing, so the task
   *  landed where the pointer had been rather than where it was let go. Now
   *  every pixel in the list answers, and the answer is the row whose midpoint
   *  the pointer is above — past the last one, the end of the list. */
  const insertIdxAt = (container: HTMLElement, clientY: number, endIdx: number) => {
    const rows = Array.from(container.querySelectorAll<HTMLElement>("[data-drop-idx]"));
    for (const el of rows) {
      const r = el.getBoundingClientRect();
      if (r.height === 0) continue;
      if (clientY < r.top + r.height / 2) return Number(el.dataset.dropIdx);
    }
    return endIdx;
  };

  const handleDayDragOver = (e: React.DragEvent, dayIdx: number) => {
    e.preventDefault();
    if (!data) return;
    setDropTarget({ day: dayIdx, idx: data.days[dayIdx].tasks.length, zone: "end" });
  };

  const handleDrop = (dayIdx: number, taskIdx: number, e?: React.DragEvent, targetGroup?: string | null) => {
    if (!data) return;

    // Handle vault note dropped onto task — add wiki link
    if (e && e.dataTransfer.types.includes("vault-note-name")) {
      const noteName = e.dataTransfer.getData("vault-note-name");
      if (noteName) {
        addLinkToTask(dayIdx, taskIdx, noteName);
      }
      setDropTarget(null);
      return;
    }

    // Handle carry forward task dropped into day
    if (e && e.dataTransfer.types.includes("carry-task")) {
      try {
        const carryData = e.dataTransfer.getData("carry-task");
        if (carryData) {
          const { carryIdx } = JSON.parse(carryData);
          pullFromCarry(carryIdx, dayIdx);
          setDropTarget(null);
          return;
        }
      } catch { /* not a carry drop */ }
    }

    // Handle carry forward group dropped into day
    if (e && e.dataTransfer.types.includes("carry-group")) {
      try {
        const carryData = e.dataTransfer.getData("carry-group");
        if (carryData) {
          const { groupName } = JSON.parse(carryData);
          pullCarryGroup(groupName, dayIdx);
          setDropTarget(null);
          return;
        }
      } catch { /* not a carry group drop */ }
    }

    // Handle a "Before Today" task dropped into a day
    if (e && e.dataTransfer.types.includes("daily-carry-task")) {
      try {
        const raw = e.dataTransfer.getData("daily-carry-task");
        if (raw) {
          const { dayIdx: fromDay, taskIdx: fromTask } = JSON.parse(raw);
          moveTaskToDay(fromDay, fromTask, dayIdx);
          setDropTarget(null);
          return;
        }
      } catch { /* not a daily-carry drop */ }
    }

    // Handle a whole "Before Today" day section dropped into a day
    if (e && e.dataTransfer.types.includes("daily-carry-day")) {
      try {
        const raw = e.dataTransfer.getData("daily-carry-day");
        if (raw) {
          const { dayIdx: fromDay } = JSON.parse(raw);
          moveOpenTasksToDay(fromDay, dayIdx);
          setDropTarget(null);
          return;
        }
      } catch { /* not a daily-carry-day drop */ }
    }

    // Handle bucket task dropped into day/grid view
    if (e && e.dataTransfer.types.includes("bucket-task")) {
      try {
        const bucketData = e.dataTransfer.getData("bucket-task");
        if (bucketData) {
          const { bucketIdx } = JSON.parse(bucketData);
          pullFromBucket(bucketIdx, dayIdx, targetGroup || null);
          setDropTarget(null);
          return;
        }
      } catch { /* not a bucket drop */ }
    }

    // Handle subtask promoted to standalone task
    if (e && e.dataTransfer.types.includes("subtask")) {
      try {
        const subtaskData = e.dataTransfer.getData("subtask");
        if (subtaskData) {
          const from = JSON.parse(subtaskData);
          const days = data.days.map((d) => ({ ...d, tasks: [...d.tasks] }));
          const parentTask = days[from.dayIdx].tasks[from.taskIdx];
          const subs = [...(parentTask.subtasks || [])];
          const [promoted] = subs.splice(from.subIdx, 1);
          days[from.dayIdx].tasks[from.taskIdx] = { ...parentTask, subtasks: subs };
          // Create new standalone task from subtask text, with target group prefix if applicable
          const newText = targetGroup ? `${targetGroup}: ${promoted.text}` : promoted.text;
          const newTask: Task = {
            links: [], clean_text: "",
            text: newText, done: promoted.done, source_file: "Plan Week.md", context: "", tags: [],
            priority: "B", pillars: [], subtasks: [], focused: false, waiting: false,
          };
          const insertIdx = Math.min(taskIdx, days[dayIdx].tasks.length);
          days[dayIdx].tasks.splice(insertIdx, 0, newTask);
          applyTaskChange(days);
          setDropTarget(null);
          return;
        }
      } catch { /* not a subtask drop */ }
    }

    // Handle group dropped on a task position (same-day or cross-day)
    if (dragGroupRef.current) {
      const fromDay = dragGroupRef.current.fromDay;
      const groupName = dragGroupRef.current.groupName;
      const days = data.days.map((d) => ({ ...d, tasks: [...d.tasks] }));

      // Extract group tasks from source day
      // Cross-day: only move incomplete tasks, completed stay for history
      const sourceTasks = days[fromDay].tasks;
      const isCrossDay = fromDay !== dayIdx;
      const groupTasks = sourceTasks.filter((t) =>
        parseGroup(t.text).group === groupName && (!isCrossDay || !t.done)
      );
      days[fromDay].tasks = sourceTasks.filter((t) =>
        !(parseGroup(t.text).group === groupName && (!isCrossDay || !t.done))
      );

      if (fromDay === dayIdx) {
        // Same-day move: find insert position in the remaining array.
        // Aim at the indicator, not at the hovered row: this took taskIdx
        // straight, so a group always landed ABOVE the row you dropped it on
        // — and with the ungrouped tasks last, there was no row below them to
        // aim at, so a group simply could not be put after them.
        const liveIdx = dropTargetRef.current?.day === dayIdx ? dropTargetRef.current.idx : taskIdx;
        const remaining = days[dayIdx].tasks;
        let insertIdx = remaining.length;
        const origTasks = data.days[dayIdx].tasks;
        for (let i = liveIdx; i < origTasks.length; i++) {
          const pos = remaining.indexOf(origTasks[i]);
          if (pos >= 0) { insertIdx = pos; break; }
        }
        if (insertIdx === remaining.length && liveIdx > 0) {
          for (let i = liveIdx - 1; i >= 0; i--) {
            const pos = remaining.indexOf(origTasks[i]);
            if (pos >= 0) { insertIdx = pos + 1; break; }
          }
        }
        remaining.splice(insertIdx, 0, ...groupTasks);
      } else {
        const insertIdx = Math.min(taskIdx, days[dayIdx].tasks.length);
        days[dayIdx].tasks.splice(insertIdx, 0, ...groupTasks);
      }

      applyTaskChange(days);
      dragGroupRef.current = null;
      setDropTarget(null);
      setDropGroupTarget(null);
      return;
    }

    if (!dragRef.current) return;
    const { fromDay, fromIdx } = dragRef.current;

    // Land where the indicator showed: dropTarget holds the midpoint-adjusted
    // insert index from the last dragOver; taskIdx alone is just the hovered row.
    const live = dropTargetRef.current;
    const rawTarget = live && live.day === dayIdx ? live.idx : taskIdx;

    const days = data.days.map((d) => ({ ...d, tasks: [...d.tasks] }));
    let [movedTask] = days[fromDay].tasks.splice(fromIdx, 1);

    // Re-prefix task if moving between groups
    if (targetGroup !== undefined) {
      const { label } = parseGroup(movedTask.text);
      const newText = targetGroup ? `${targetGroup}: ${label}` : label;
      movedTask.text = newText;
    }

    // Dragging to another day is a carry — pins never survive a carry
    if (fromDay !== dayIdx) movedTask = unpinText(movedTask);

    // Flat views display priority-sorted, so the card only stays where it was
    // dropped if its priority matches that position — adopt the anchor's band.
    if (!groupView) {
      const origTasks = data.days[dayIdx].tasks;
      let anchor: Task | undefined;
      if (rawTarget < origTasks.length) {
        anchor = origTasks[rawTarget];
      } else {
        // End-of-list drop: anchor on the visually last active task (worst band)
        const actives = origTasks.filter((t) => !t.done && t !== movedTask);
        anchor = actives.reduce<Task | undefined>((worst, t) =>
          !worst || (PRIORITY_ORDER_MAP[t.priority] ?? 4) >= (PRIORITY_ORDER_MAP[worst.priority] ?? 4) ? t : worst
        , undefined);
      }
      if (anchor && anchor !== movedTask && anchor.priority) movedTask.priority = anchor.priority;
    }

    let insertIdx = rawTarget;
    if (fromDay === dayIdx && fromIdx < rawTarget) insertIdx = Math.max(0, insertIdx - 1);
    insertIdx = Math.min(insertIdx, days[dayIdx].tasks.length);

    days[dayIdx].tasks.splice(insertIdx, 0, movedTask);
    applyTaskChange(days);
    dragRef.current = null;
    setDropTarget(null);
    // Follow the task, not the pointer. Dragging to the bottom edge makes the
    // browser scroll the list there on its own, and it stays there afterwards
    // — so moving a task back up left you staring at the end of the list.
    // "nearest" means a row already in view doesn't move anything.
    const landed = trackedTextOf(movedTask);
    setTimeout(() => {
      document.querySelector(`[data-task-anchor="${CSS.escape(`week:${dayIdx}:${landed}`)}"]`)
        ?.scrollIntoView({ block: "nearest" });
    }, 60);
  };

  const handleDragEnd = () => {
    dragRef.current = null;
    dragGroupRef.current = null;
    setDropTarget(null);
    setDropGroupTarget(null);
  };

  // --- Group drag handlers ---
  const handleGroupDragStart = (dayIdx: number, groupName: string) => {
    dragGroupRef.current = { fromDay: dayIdx, groupName };
    dragRef.current = null;
  };

  const handleGroupDragOver = (e: React.DragEvent, dayIdx: number, groupName: string) => {
    if (!dragGroupRef.current) return;
    e.preventDefault();
    // A group-header highlight replaces any stale row indicator
    setDropTarget(null);
    setDropGroupTarget({ day: dayIdx, groupName });
  };

  const handleGroupDrop = (dayIdx: number, targetGroupName: string) => {
    if (!data || !dragGroupRef.current) return;
    // Dropped on another day's column: the group moves day, which used to be
    // refused outright — the only way was one task at a time.
    if (dragGroupRef.current.fromDay !== dayIdx) {
      const from = dragGroupRef.current.fromDay;
      const name = dragGroupRef.current.groupName;
      dragGroupRef.current = null;
      setDropGroupTarget(null);
      moveGroupToDay(from, name, dayIdx);
      return;
    }
    const moveGroup = dragGroupRef.current.groupName;
    if (moveGroup === targetGroupName) return;
    const days = data.days.map((d, di) => {
      if (di !== dayIdx) return d;
      return { ...d, tasks: reorderGroups(d.tasks, moveGroup, targetGroupName, true) };
    });
    applyTaskChange(days);
    dragGroupRef.current = null;
    setDropGroupTarget(null);
  };

  // --- Group drop to absolute position (start/end) ---
  const handleGroupDropToPosition = (dayIdx: number, position: 'start' | 'end') => {
    if (!data || !dragGroupRef.current) return;
    if (dragGroupRef.current.fromDay !== dayIdx) {
      const from = dragGroupRef.current.fromDay;
      const name = dragGroupRef.current.groupName;
      dragGroupRef.current = null;
      setDropGroupTarget(null);
      moveGroupToDay(from, name, dayIdx);
      return;
    }
    const groupName = dragGroupRef.current.groupName;
    const days = data.days.map((d, di) => {
      if (di !== dayIdx) return d;
      return { ...d, tasks: moveGroupToPosition(d.tasks, groupName, position) };
    });
    applyTaskChange(days);
    dragGroupRef.current = null;
    setDropGroupTarget(null);
  };

  // --- View helpers ---
  //
  // Two kinds of view, and the name says which:
  //
  //  · Mon-Fri, Full week and Weekend are SPANS. They show exactly the days
  //    they are named after, every time. A narrow screen scrolls them
  //    sideways at a readable column width rather than quietly dropping a
  //    day — "Full week" that came out as Tue-Sun was the app disagreeing
  //    with its own label, and the day strip then had no honest answer for
  //    which days were on screen.
  //  · Day, 2 Day and 3 Day are WINDOWS. They show as much as fits and you
  //    move them through the week with ‹ ›, which is the point of them.
  //
  // Either way the day strip lights the days the view is showing, so the
  // answer to "what am I looking at" is in the same place in every mode.
  const windowed = viewMode === "2day" || viewMode === "3day";

  // The view is only as tall as its tasks, so the empty space below (and
  // beside) it belongs to <main>. A swipe there changes the day as well.
  // Only touches on the bare page count: the view handles its own, and
  // panels and sheets are not a place to swipe days. No dependency list —
  // the handlers close over the current day and week.
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => { navigateDayRef.current = navigateDay; });
  useEffect(() => {
    const root = rootRef.current;
    const main = root?.closest("main");
    if (!root || !main || !(viewMode === "day" || windowed)) return;
    const onBarePage = (e: TouchEvent) =>
      root.offsetParent !== null && (e.target as HTMLElement).contains(root);
    const start = (e: TouchEvent) => { if (onBarePage(e)) onDayTouchStart(e); };
    const end = (e: TouchEvent) => { if (onBarePage(e)) onDayTouchEnd(e); };
    main.addEventListener("touchstart", start, { passive: true });
    main.addEventListener("touchend", end, { passive: true });
    return () => {
      main.removeEventListener("touchstart", start);
      main.removeEventListener("touchend", end);
    };
  });

  // Columns the screen can carry. A span keeps all of them and scrolls; a
  // window gives up the ones that would come out narrower than a readable
  // column. Two is the floor — one column is the Day view, and someone who
  // picked a multi-day view wants to compare days.
  const columns = (() => {
    let c = VIEW_COLUMNS[viewMode];
    if (!windowed) return c;
    while (c > 2 && contentWidth / c < MIN_COLUMN_PX) c--;
    return c;
  })();

  const visibleDays: number[] = (() => {
    if (viewMode === "day") return [selectedDayIdx];
    if (viewMode === "weekend") return [5, 6];
    if (!windowed) return viewMode === "5day" ? [0, 1, 2, 3, 4] : [0, 1, 2, 3, 4, 5, 6];
    // Selected day leads the window, clamped so it doesn't run off the week.
    const start = Math.max(0, Math.min(selectedDayIdx, 6 - columns + 1));
    return Array.from({ length: columns }, (_, i) => start + i);
  })();

  const gridCols = GRID_COLS[columns] || "grid-cols-3";
  /** What a span needs to stay readable. Under this the grid scrolls; over
   *  it the columns simply share the room. */
  const gridMinWidth = columns > 2 ? columns * MIN_COLUMN_PX : undefined;
  /** The grid's own width, measured: side panels and the notes column take
   *  room the window width does not know about. */
  const [gridEl, setGridEl] = useState<HTMLDivElement | null>(null);
  const [gridWrapEl, setGridWrapEl] = useState<HTMLDivElement | null>(null);
  const [gridWrapWidth, setGridWrapWidth] = useState(0);

  // Two fingers sideways on a trackpad: the same step, one day per swipe.
  // A trackpad sends a stream of wheel events that coasts on for a second
  // after the fingers lift, so once a swipe has counted the rest of it is
  // ignored — until it goes quiet, turns round, or speeds up again after
  // slowing down, which is a new swipe.
  const wheelSwipe = useRef({ x: 0, y: 0, at: 0, firedAt: 0, peak: 0, low: 0, scrolled: false });
  useEffect(() => {
    const root = rootRef.current;
    const main = root?.closest("main");
    if (!root || !main) return;
    const onWheel = (e: WheelEvent) => {
      if (root.offsetParent === null || e.ctrlKey) return; // another tab, or a pinch
      const unit = e.deltaMode === 1 ? 16 : 1;
      const dx = e.deltaX * unit, dy = e.deltaY * unit;
      const sideways = Math.abs(dx) > Math.abs(dy);
      const target = e.target as HTMLElement;

      const g = wheelSwipe.current;
      const speed = Math.abs(dx);
      const quiet = e.timeStamp - g.at > 150;
      const turned = g.x * dx < 0 && speed > 4;
      const again = g.firedAt > 0 && e.timeStamp - g.firedAt > 350
        && g.low < g.peak * 0.35 && speed > g.low * 2 + 10;
      if (quiet || turned || again) Object.assign(g, { x: 0, y: 0, firedAt: 0, peak: 0, low: 0, scrolled: false });
      g.at = e.timeStamp;

      // Something under the pointer that scrolls sideways keeps the gesture,
      // all of it: reaching its end is not a request for the next day.
      if (sideways) {
        for (let el: HTMLElement | null = target; el && el !== main; el = el.parentElement) {
          if (el.scrollWidth <= el.clientWidth + 1 || !/auto|scroll/.test(getComputedStyle(el).overflowX)) continue;
          g.scrolled = true;
          if (dx > 0 ? el.scrollLeft + el.clientWidth < el.scrollWidth - 1 : el.scrollLeft > 0) return;
        }
        // Never the browser's back or forward, in any view of the Plan
        if (e.cancelable) e.preventDefault();
      }

      if (g.firedAt) {
        if (speed > g.peak) { g.peak = speed; g.low = speed; }
        else g.low = Math.min(g.low, speed);
        return;
      }
      g.x += dx;
      g.y += dy;
      if (g.scrolled || !(viewMode === "day" || windowed)) return;
      // Same ground as a finger: the view itself and the bare page around it
      if (!(target.contains(root) || splitterContainer.current?.contains(target) || gridWrapEl?.contains(target))) return;
      if (Math.abs(g.x) > 60 && Math.abs(g.x) > 2 * Math.abs(g.y)) {
        g.firedAt = e.timeStamp;
        g.peak = g.low = speed;
        swipeDay(g.x > 0 ? 1 : -1);
      }
    };
    main.addEventListener("wheel", onWheel, { passive: false });
    return () => main.removeEventListener("wheel", onWheel);
  });

  useEffect(() => {
    if (!gridWrapEl) return;
    const ro = new ResizeObserver(([e]) => setGridWrapWidth(e.contentRect.width));
    ro.observe(gridWrapEl);
    return () => ro.disconnect();
  }, [gridWrapEl]);
  const gridScrolls = !!gridMinWidth && (!gridWrapWidth || gridWrapWidth < gridMinWidth);
  const [gridWidth, setGridWidth] = useState(0);
  useEffect(() => {
    if (!gridEl) return;
    const ro = new ResizeObserver(([e]) => setGridWidth(e.contentRect.width));
    ro.observe(gridEl);
    return () => ro.disconnect();
  }, [gridEl]);
  /** Narrow columns clamp task text to two lines, with the full text on
   *  hover; wider ones show it in full (Nowspace visual guidelines). */
  const columnPx = gridWidth ? (gridWidth - 8 * (columns - 1)) / columns : Infinity;
  const clampColumns = viewMode !== "day" && columnPx < CLAMP_BELOW_PX;
  // Writing space on a phone: the notes sit under the day, so a pinned bar
  // and the floating buttons are exactly the space the note wants. Opening
  // notes or diary suspends both — suspends, not overrides: your pin setting
  // and the toolbar come back the moment the panel closes.
  /** One owner for the note panel's geometry, applied for as long as it's
   *  open rather than once when it opens.
   *
   *  Two things make a single scroll-on-open a guess. An Android keyboard
   *  RESIZES the layout (interactive-widget=resizes-content in index.html),
   *  so every open and close moves everything; and the browser does its own
   *  scrolling of the focused field, which lands after ours. A desktop
   *  window narrowed by hand does neither, which is why it looked right
   *  there and wrong on the phone.
   *
   *  So: put the panel's top at the top of the page area, and make it
   *  exactly as tall as what's visible — then do it again on every viewport
   *  change. Height, not max-height: the bottom edge has to sit on the
   *  keyboard, not below it. */
  const fitNotesPanel = (opts?: { scroll?: boolean }) => {
    const panel = document.getElementById("day-notes-panel");
    const main = panel?.closest("main");
    if (!panel || !main) return;
    if (!stacked) { panel.style.height = ""; return; }
    // Scroll to the note only when the note is what you're working in.
    // Focusing a task field raises the keyboard too, and refitting on that
    // used to drag the page down to the note — you'd tap a task and lose it.
    const scroll = opts?.scroll ?? panel.contains(document.activeElement);
    const delta = panel.getBoundingClientRect().top - main.getBoundingClientRect().top;
    // Assigned, not animated: a smooth scroll is silently dropped in some
    // engines (and by reduced-motion), and this has to land.
    if (scroll && Math.abs(delta) > 1) main.scrollTop += delta;
    const zoom = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ui-zoom")) || 1;
    // The status bar lies over the page: whatever goes under it, the line
    // being written included, can't be seen
    const bottom = Math.min(visibleViewportBottom(), footerEl?.getBoundingClientRect().top ?? Infinity);
    const avail = (bottom - panel.getBoundingClientRect().top - 4) / zoom;
    panel.style.height = avail > 120 ? `${Math.round(avail)}px` : "";
  };

  // Scrolling the page to the note is for the moment the note is OPENED —
  // never for a day or week change. This effect also re-runs on those, and
  // scrolling there took you off the task list you were reading, on the one
  // layout (a phone) where the note isn't beside it but below it.
  const notesWasOpen = useRef({ panel: false, diary: false });
  useEffect(() => {
    const justOpened = (showNotesPanel && !notesWasOpen.current.panel)
      || (diaryOpen && !notesWasOpen.current.diary);
    notesWasOpen.current = { panel: showNotesPanel, diary: diaryOpen };
    if (!showNotesPanel || !stacked) {
      const panel = document.getElementById("day-notes-panel");
      if (panel) panel.style.height = "";
      return;
    }
    // Several passes after opening: the keyboard animates in, and Diary
    // focuses itself, so the layout is still moving for a few hundred ms.
    // The height is re-fitted every time; only the scroll is conditional.
    const timers = [0, 120, 350, 800].map((ms) => setTimeout(() => fitNotesPanel({ scroll: justOpened }), ms));
    // Three signals for one event, because which of them fires depends on the
    // phone: Android resizes the layout (window resize), iOS shrinks only the
    // visual viewport, and focus is what summons the keyboard in the first
    // place — refitting twice costs nothing, missing it costs the bottom of
    // the note.
    const later = () => { setTimeout(() => fitNotesPanel(), 60); setTimeout(() => fitNotesPanel(), 350); };
    const onViewport = () => fitNotesPanel();   // never passes the event as opts
    // A viewport SCROLL must only re-fit the height, never re-position the
    // page. While the note has focus the default is to pull the panel's top
    // to the top of the page area — right when a keyboard opens, a trap on
    // every scroll: the tasks above could not be scrolled back to, because
    // each scroll snapped the note back up. Same fault the Notes tab had,
    // in a different component and by a different route.
    const onViewportScroll = () => fitNotesPanel({ scroll: false });
    const vv = window.visualViewport;
    vv?.addEventListener("resize", onViewport);
    vv?.addEventListener("scroll", onViewportScroll);
    window.addEventListener("resize", onViewport);
    document.addEventListener("focusin", later);
    document.addEventListener("focusout", later);
    return () => {
      timers.forEach(clearTimeout);
      vv?.removeEventListener("resize", onViewport);
      vv?.removeEventListener("scroll", onViewportScroll);
      window.removeEventListener("resize", onViewport);
      document.removeEventListener("focusin", later);
      document.removeEventListener("focusout", later);
      const panel = document.getElementById("day-notes-panel");
      if (panel) panel.style.height = "";
    };
  }, [showNotesPanel, stacked, diaryOpen, selectedDayIdx, weekOffset, footerEl]);

  // Until the pin is pressed, it follows the screen: off on a phone, on
  // anywhere wider. (Decided here, from the same media query the layout
  // uses, not at mount — a window that hasn't been laid out yet measures as
  // nothing, and would pin a phone.)
  useEffect(() => {
    if (!pinChosen.current) setPinFilters(!stacked);
  }, [stacked]);

  const writingRoom = stacked && (typing || showNotesPanel);
  const pinned = pinFilters && !writingRoom;

  const getFilteredTasks = (tasks: Task[]): Task[] => {
    let filtered = tasks.filter((t) => taskVisibleInMode(t.text));
    if (filterGroup) {
      filtered = filtered.filter((t) => parseGroup(t.text).group === filterGroup);
    }
    if (!showCompleted) {
      filtered = filtered.filter((t) => !t.done || (t.subtasks?.some((s) => !s.done)));
    }
    return filtered;
  };

  const buildDayGroups = (tasks: Task[]): { name: string; items: { task: Task; originalIdx: number; label: string }[] }[] => {
    // Build CONTIGUOUS sections — each run of same-prefix tasks is its own section.
    // Ungrouped tasks between groups appear as separate sections so they can be
    // individually repositioned relative to named groups.
    const sections: { name: string; items: { task: Task; originalIdx: number; label: string }[] }[] = [];
    tasks.forEach((task, idx) => {
      const { group } = parseGroup(task.text);
      const label = getDisplayText(task);
      if (!taskVisibleInMode(task.text)) return;
      if (filterGroup && group !== filterGroup) return;
      if (!showCompleted && task.done && !(task.subtasks?.some((s) => !s.done))) return;
      const last = sections[sections.length - 1];
      if (last && last.name === group) {
        last.items.push({ task, originalIdx: idx, label });
      } else {
        sections.push({ name: group, items: [{ task, originalIdx: idx, label }] });
      }
    });
    return sections;
  };

  // --- Subtask list renderer ---
  const reorderSubtask = (dayIdx: number, taskIdx: number, fromIdx: number, toIdx: number) => {
    if (!data || fromIdx === toIdx) return;
    const days = data.days.map((d, di) => {
      if (di !== dayIdx) return d;
      const tasks = [...d.tasks];
      const task = { ...tasks[taskIdx] };
      const subs = [...(task.subtasks || [])];
      const [moved] = subs.splice(fromIdx, 1);
      subs.splice(toIdx, 0, moved);
      task.subtasks = subs;
      tasks[taskIdx] = task;
      return { ...d, tasks };
    });
    applyTaskChange(days);
  };

  // Promote a subtask to a standalone task (inserted right after its parent)
  const promoteSubtask = (dayIdx: number, taskIdx: number, subIdx: number, targetGroup?: string | null) => {
    if (!data) return;
    const days = data.days.map((d) => ({ ...d, tasks: [...d.tasks] }));
    const parentTask = days[dayIdx].tasks[taskIdx];
    const subs = [...(parentTask.subtasks || [])];
    const [promoted] = subs.splice(subIdx, 1);
    days[dayIdx].tasks[taskIdx] = { ...parentTask, subtasks: subs };
    // Determine group: use explicit targetGroup, or inherit from parent
    const parentGroup = parseGroup(parentTask.text).group;
    const group = targetGroup !== undefined ? targetGroup : parentGroup;
    const newText = group ? `${group}: ${promoted.text}` : promoted.text;
    const newTask: Task = {
      links: [], clean_text: "",
      text: newText, done: promoted.done, source_file: "Plan Week.md", context: "", tags: [],
      priority: "B", pillars: [], subtasks: [], focused: false, waiting: false,
    };
    // Insert right after the parent task
    days[dayIdx].tasks.splice(taskIdx + 1, 0, newTask);
    applyTaskChange(days);
  };

  /** A double press on a task or a step: a new line right below it. */
  const addBelow = (dayIdx: number, taskIdx: number, group: string | null) => {
    setEditingTask(null);
    setAddingAt({ dayIdx, afterIdx: taskIdx, group });
  };
  const addStepBelow = (dayIdx: number, taskIdx: number, subIdx: number) => {
    setEditingSubtask(null);
    setAddSubAfter(subIdx);
    setAddingSubtask({ dayIdx, taskIdx });
  };

  const renderSubtasks = (dayIdx: number, taskIdx: number, task: Task, compact: boolean) => {
    const key = `${dayIdx}-${taskIdx}`;
    if (!expandedSubtasks.has(key)) return null;
    const subtasks = task.subtasks || [];
    const textSize = compact ? "text-[10px]" : "text-xs";
    // A step's own icons match the task row's, so they read as the same kind
    // of control — they were 10px against the row's 14px and all but vanished.
    const glyphSize = compact ? "text-[10px]" : "text-sm";
    const isAdding = addingSubtask?.dayIdx === dayIdx && addingSubtask?.taskIdx === taskIdx;
    // Don't render empty container — only show when there are subtasks or actively adding
    if (!subtasks.length && !isAdding) return null;

    return (
      <div
        className={`${compact ? "ml-5" : "ml-8"} pl-2 border-l-2 border-[var(--amber-border)] ${textSize} py-0.5`}
        onDoubleClick={(e) => { e.stopPropagation(); setAddingSubtask({ dayIdx, taskIdx }); setAddSubAfter(null); }}
        onDragOver={(e) => {
          // Accept subtask reorder drags within this container
          if (e.dataTransfer.types.includes("subtask")) {
            e.preventDefault(); e.stopPropagation();
            return;
          }
          // Accept main task drops to demote to subtask
          if (dragRef.current && !(dragRef.current.fromDay === dayIdx && dragRef.current.fromIdx === taskIdx)) {
            e.preventDefault(); e.stopPropagation();
            e.currentTarget.classList.add("bg-[var(--amber-bg)]", "ring-1", "ring-[var(--amber-text)]");
          }
        }}
        onDragLeave={(e) => { e.currentTarget.classList.remove("bg-[var(--amber-bg)]", "ring-1", "ring-[var(--amber-text)]"); }}
        onDrop={(e) => {
          e.stopPropagation();
          e.currentTarget.classList.remove("bg-[var(--amber-bg)]", "ring-1", "ring-[var(--amber-text)]");
          if (dragRef.current) { demoteToSubtask(dayIdx, taskIdx); return; }
        }}
      >
        {subtasks.map((sub, si) => (
          <React.Fragment key={si}>
            <div
              className={`group/sub flex items-center gap-1 py-1 border-t-2 border-transparent ${
                subDropTarget?.dayIdx === dayIdx && subDropTarget?.taskIdx === taskIdx && subDropTarget?.subIdx === si ? "!border-[var(--amber-text)]" : ""
              }`}
              onDoubleClick={(e) => {
                e.stopPropagation();
                setAddSubAfter(si);
                setAddingSubtask({ dayIdx, taskIdx });
              }}
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes("subtask")) {
                  e.preventDefault(); e.stopPropagation();
                  setSubDropTarget({ dayIdx, taskIdx, subIdx: si });
                }
              }}
              onDragLeave={() => setSubDropTarget(null)}
              onDrop={(e) => {
                e.preventDefault(); e.stopPropagation();
                setSubDropTarget(null);
                try {
                  const from = JSON.parse(e.dataTransfer.getData("subtask"));
                  if (from.dayIdx === dayIdx && from.taskIdx === taskIdx && from.subIdx !== si) {
                    reorderSubtask(dayIdx, taskIdx, from.subIdx, si);
                  }
                } catch { /* ignore */ }
              }}
            >
              {/* Drag handle */}
              {!sub.done && (
                <span
                  draggable
                  onDragStart={(e) => {
                    e.stopPropagation();
                    e.dataTransfer.setData("subtask", JSON.stringify({ dayIdx, taskIdx, subIdx: si }));
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  onDragEnd={() => setSubDropTarget(null)}
                  className={`shrink-0 ${glyphSize} text-theme-disabled cursor-grab active:cursor-grabbing hover:text-theme-secondary select-none leading-none`}
                  title="Drag to reorder"
                ><Icon name="drag" size={14} /></span>
              )}
              <button
                onClick={(e) => { e.stopPropagation(); toggleSubtaskDone(dayIdx, taskIdx, si); }}
                aria-label={sub.done ? "Mark step not done" : "Mark step done"}
                title={sub.done ? "Mark step not done" : "Mark step done"}
                className={`shrink-0 inline-flex leading-none ${sub.done ? "text-theme-active" : "text-theme-tertiary hover:text-theme-active"}`}
              >
                <Icon name={sub.done ? "task-done" : "task-open"} size={14} />
              </button>
              {editingSubtask?.dayIdx === dayIdx && editingSubtask?.taskIdx === taskIdx && editingSubtask?.subIdx === si ? (
                <EditInput
                  initialValue={sub.text}
                  onSave={(text) => editSubtask(dayIdx, taskIdx, si, text)}
                  onCancel={() => setEditingSubtask(null)}
                  onDouble={() => addStepBelow(dayIdx, taskIdx, si)}
                  className={`flex-1 -mx-[5px] -my-[3px] ${textSize} px-1 py-0.5 border border-[var(--amber-border)] rounded bg-card outline-none focus:ring-1 focus:ring-[var(--amber-text)]`}
                />
              ) : (
                <span
                  onClick={(e) => { e.stopPropagation(); if (!sub.done) { if (rememberPress(e)) addStepBelow(dayIdx, taskIdx, si); else setEditingSubtask({ dayIdx, taskIdx, subIdx: si }); } }}
                  className={`flex-1 ${sub.done ? "text-theme-tertiary line-through" : "cursor-text hover:text-[var(--amber-text)]"}`}
                  style={!sub.done ? { color: "var(--text)" } : undefined}
                >
                  {sub.text}
                </span>
              )}
              {!sub.done && (
                <button
                  onClick={(e) => { e.stopPropagation(); promoteSubtask(dayIdx, taskIdx, si); }}
                  className={`shrink-0 inline-flex ${glyphSize} glyph-action hover:text-theme-active opacity-0 group-hover/sub:opacity-100 transition-opacity sub-action`}
                  title="Promote to standalone task"
                  aria-label="Promote to standalone task"
                >
                  <Icon name="promote" size={14} />
                </button>
              )}
              <button
                onClick={(e) => { e.stopPropagation(); deleteSubtask(dayIdx, taskIdx, si); }}
                aria-label="Delete step" title="Delete step"
                className={`shrink-0 inline-flex ${glyphSize} glyph-action hover:text-[var(--red-text)] opacity-0 group-hover/sub:opacity-100 transition-opacity sub-action`}
              >
                <Icon name="delete" size={14} />
              </button>
            </div>
            {/* Insert-after input */}
            {isAdding && addSubAfter === si && (
              <div className="py-0.5">
                <AutoFocusInput
                  onSubmit={(text) => { addSubtask(dayIdx, taskIdx, text); }}
                  onCancel={() => cancelAddSubtask(dayIdx, taskIdx)}
                  placeholder="Add step..."
                  className={`w-full ${textSize} px-1.5 py-0.5 border border-[var(--amber-border)] rounded bg-card outline-none focus:ring-1 focus:ring-[var(--amber-text)]`}
                />
              </div>
            )}
          </React.Fragment>
        ))}
        {/* Add subtask input at end — only when adding at end (not after a specific sub-task) */}
        {isAdding && addSubAfter === null && (
          <div className="py-0.5">
            <AutoFocusInput
              onSubmit={(text) => { addSubtask(dayIdx, taskIdx, text); }}
              onCancel={() => cancelAddSubtask(dayIdx, taskIdx)}
              placeholder="Add step..."
              className={`w-full ${textSize} px-1.5 py-0.5 border border-[var(--amber-border)] rounded bg-card outline-none focus:ring-1 focus:ring-[var(--amber-text)]`}
            />
          </div>
        )}
      </div>
    );
  };

  // --- Compact task item for grid views (5day, 7day, weekend) ---
  const renderCompactTaskItem = (task: Task, dayIdx: number, taskIdx: number, displayText: string, group: string | null, seqLabel: string = "", nextIdx?: number) => {
    const taskCtx = ctxEnabled ? resolveContext(task.text, ctxMap, ctxTags) : null;
    const pinned = ctxEnabled && isPinnedText(task.text);
    // Exception = visible only because it's pinned while Work is selected
    const isException = pinned && taskCtx !== null && ctxSel.includes("work") && !ctxSel.includes(taskCtx);
    // Edges help whenever more than one context is on screen
    const showEdge = taskCtx !== null && (ctxSel.length === 0 || ctxSel.length > 1 || isException);
    return (
    <div
      key={`${task.text}-${taskIdx}`}
      draggable={!task.done}
      onDragStart={(e) => handleDragStart(dayIdx, taskIdx, group, e)}
      onDragOver={(e) => handleDragOver(e, dayIdx, taskIdx, group, nextIdx)}
      onDrop={(e) => { e.stopPropagation(); handleDrop(dayIdx, taskIdx, e); }}
      onDragEnd={handleDragEnd}
      onDoubleClick={(e) => {
        e.stopPropagation();
        setAddingAt({ dayIdx, afterIdx: taskIdx, group });
      }}
      style={showEdge ? { boxShadow: `inset 2px 0 0 ${ctxEdgeColor(taskCtx!)}` } : undefined}
      className={`group flex items-start gap-1 py-0.5 px-1 rounded text-[11px] leading-tight select-none ${
        dropTarget?.day === dayIdx && dropTarget?.idx === taskIdx && (dropTarget?.zone ?? "task") === "task"
          ? "border-t-2 border-[var(--accent)]"
          : "border-t-2 border-transparent"
      } ${
        task.done
          ? "opacity-40"
          : isException
            ? "opacity-75 cursor-grab active:cursor-grabbing hover:bg-theme-hover"
            : "cursor-grab active:cursor-grabbing hover:bg-theme-hover"
      }`}
    >
      <button
        onClick={(e) => { e.stopPropagation(); toggleDone(dayIdx, taskIdx); }}
        className={`shrink-0 inline-flex items-center justify-center hover:opacity-70 ${task.done ? "text-theme-active" : "text-theme-tertiary hover:text-theme-active"}`}
        title={task.done ? "Mark undone" : "Mark done"}
      >
        <TaskCheck done={task.done} size={13} />
      </button>
      <div className="plan-pop relative shrink-0">
        {task.done ? (
          <span className={`px-1 py-0 rounded text-[10px] font-bold ${PRIORITY_BADGE[task.priority] || PRIORITY_BADGE.C}`}>
            {task.priority || "C"}{seqLabel}
          </span>
        ) : (
          <>
            <button
              onClick={() => setPriorityMenu(
                priorityMenu?.day === dayIdx && priorityMenu?.task === taskIdx ? null : { day: dayIdx, task: taskIdx }
              )}
              className={`px-1 py-0 rounded text-[10px] font-bold cursor-pointer hover:opacity-70 ${PRIORITY_BADGE[task.priority] || PRIORITY_BADGE.C}`}
            >
              {task.priority || "C"}{seqLabel}
            </button>
            {priorityMenu?.day === dayIdx && priorityMenu?.task === taskIdx && planTaskMenu(dayIdx, taskIdx, task)}
          </>
        )}
      </div>
      {editingTask?.dayIdx === dayIdx && editingTask?.taskIdx === taskIdx ? (
        <EditInput
          initialValue={displayText}
          onSave={(text) => {
            const prefix = group ? `${group}: ` : parseGroup(task.text).group ? `${parseGroup(task.text).group}: ` : "";
            editTask(dayIdx, taskIdx, prefix + text);
          }}
          onCancel={() => setEditingTask(null)}
          onDouble={() => addBelow(dayIdx, taskIdx, group)}
          className="flex-1 -mx-[5px] -my-[3px] text-[11px] leading-tight px-1 py-0.5 border border-[var(--accent)]/40 rounded bg-card outline-none focus:ring-1 focus:ring-[var(--accent)] break-words"
        />
      ) : (
        <span
          onClick={(e) => { e.stopPropagation(); if (!task.done) { if (rememberPress(e)) addBelow(dayIdx, taskIdx, group); else setEditingTask({ dayIdx, taskIdx }); } }}
          className={`break-words flex-1 min-w-0 ${clampColumns ? "line-clamp-2" : ""} ${task.focused && !task.done ? "font-bold" : ""} ${task.done ? "text-theme-tertiary line-through" : "cursor-text hover:text-theme-active"}`}
          style={!task.done ? { color: "var(--text)" } : undefined}
          title={clampColumns ? parseSub(displayText).label : undefined}
        >
          {task.waiting && <span className="mr-0.5 inline-flex align-middle cursor-pointer text-theme-active" title="Remove wait" aria-label="Remove wait" role="button" onClick={(e) => { e.stopPropagation(); toggleWaiting(dayIdx, taskIdx); }}><Icon name="waiting" size={12} /></span>}
          {renderSubChip(displayText)}
          {renderLinkedText(parseSub(displayText).label)}
          {task.links?.length > 0 && linkFactIcon(dayIdx, taskIdx, group || parseGroup(task.text).group, task.links, "text-[10px]")}
        </span>
      )}
      {/* Multi-day rows carry no action icons: seven of them on a column a
          third of a phone wide is more furniture than task. What survives is
          state you'd otherwise miss — the wait hourglass when it's waiting
          (inline, above) and the link when there is one. Focus still reads
          as bold text. The full set lives in the Day view. */}
    </div>
    );
  };

  // --- Full-size task item for Day view ---
  const renderDayTaskItem = (task: Task, dayIdx: number, taskIdx: number, displayText: string, seqLabel: string, group: string | null, nextIdx?: number) => {
    const taskCtx = ctxEnabled ? resolveContext(task.text, ctxMap, ctxTags) : null;
    const pinned = ctxEnabled && isPinnedText(task.text);
    // A pinned personal/volunteer task shown inside Work mode = the exception
    // Exception = visible only because it's pinned while Work is selected
    const isException = pinned && taskCtx !== null && ctxSel.includes("work") && !ctxSel.includes(taskCtx);
    // Edges help whenever more than one context is on screen
    const showEdge = taskCtx !== null && (ctxSel.length === 0 || ctxSel.length > 1 || isException);
    const isSelected = selectedTask?.dayIdx === dayIdx && selectedTask?.text === task.text;
    return (
    <div key={`day-${taskIdx}`} data-task-anchor={`week:${dayIdx}:${trackedTextOf(task)}`}
      className={isSelected ? "task-selected rounded" : undefined}>
      {/* data-drop-idx: the list container reads it to work out what a pointer
          between rows is aiming at — see insertIdxAt. */}
      <div
        draggable={!task.done}
        data-drop-idx={taskIdx}
        onDragStart={!task.done ? (e) => handleDragStart(dayIdx, taskIdx, group, e) : undefined}
        onDragOver={(e) => handleDragOver(e, dayIdx, taskIdx, group, nextIdx)}
        onDrop={(e) => { e.stopPropagation(); handleDrop(dayIdx, taskIdx, e); }}
        onDragEnd={handleDragEnd}
        onDoubleClick={(e) => { e.stopPropagation(); setAddingAt({ dayIdx, afterIdx: taskIdx, group }); }}
        style={showEdge ? { boxShadow: `inset 2px 0 0 ${ctxEdgeColor(taskCtx!)}` } : undefined}
        className={`group @container flex items-center gap-2 py-1 px-2 rounded text-sm select-none ${
          dropTarget?.day === dayIdx && dropTarget?.idx === taskIdx && (dropTarget?.zone ?? "task") === "task"
            ? "border-t-2 border-[var(--accent)]"
            : "border-t-2 border-transparent"
        } ${
          task.done
            ? "opacity-50"
            : isException
              ? "opacity-75 cursor-grab active:cursor-grabbing hover:bg-theme-hover"
              : "cursor-grab active:cursor-grabbing hover:bg-theme-hover"
        }`}
      >
        <button
          onClick={(e) => { e.stopPropagation(); toggleDone(dayIdx, taskIdx); }}
          className={`shrink-0 inline-flex items-center justify-center hover:opacity-70 ${task.done ? "text-theme-active" : "text-theme-tertiary hover:text-theme-active"}`}
          title={task.done ? "Mark undone" : "Mark done"}
        >
          <TaskCheck done={task.done} size={15} />
        </button>
        <div className="plan-pop relative shrink-0">
          {task.done ? (
            <span className={`px-1.5 py-0.5 rounded text-xs font-bold ${PRIORITY_BADGE[task.priority] || PRIORITY_BADGE.C}`}>
              {task.priority || "C"}{seqLabel}
            </span>
          ) : (
            <>
              <button
                onClick={() => setPriorityMenu(
                  priorityMenu?.day === dayIdx && priorityMenu?.task === taskIdx ? null : { day: dayIdx, task: taskIdx }
                )}
                className={`px-1.5 py-0.5 rounded text-xs font-bold cursor-pointer hover:opacity-70 transition-opacity ${PRIORITY_BADGE[task.priority] || PRIORITY_BADGE.C}`}
                title="Click to change priority"
              >
                {task.priority || "C"}{seqLabel}
              </button>
              {priorityMenu?.day === dayIdx && priorityMenu?.task === taskIdx && planTaskMenu(dayIdx, taskIdx, task)}
            </>
          )}
        </div>
        {editingTask?.dayIdx === dayIdx && editingTask?.taskIdx === taskIdx ? (
          <EditInput
            initialValue={displayText}
            onSave={(text) => {
              const prefix = group ? `${group}: ` : parseGroup(task.text).group ? `${parseGroup(task.text).group}: ` : "";
              editTask(dayIdx, taskIdx, prefix + text);
            }}
            onCancel={() => setEditingTask(null)}
            onDouble={() => addBelow(dayIdx, taskIdx, group)}
            className="flex-1 -mx-[7px] -my-[3px] text-sm px-1.5 py-0.5 border border-[var(--accent)]/40 rounded bg-card outline-none focus:ring-1 focus:ring-[var(--accent)]"
          />
        ) : (
          <span
            onClick={(e) => { e.stopPropagation(); if (!task.done) { if (rememberPress(e)) addBelow(dayIdx, taskIdx, group); else setEditingTask({ dayIdx, taskIdx }); } }}
            className={`flex-1 ${task.focused && !task.done ? "font-bold" : ""} ${task.done ? "line-through" : "cursor-text hover:text-theme-active"}`}
            style={{ color: task.done ? "var(--text-tertiary)" : "var(--text)" }}
          >
            {task.waiting && <span className="mr-1 inline-flex align-middle cursor-pointer text-theme-active" title="Remove wait" aria-label="Remove wait" role="button" onClick={(e) => { e.stopPropagation(); toggleWaiting(dayIdx, taskIdx); }}><Icon name="waiting" size={16} /></span>}
            {renderSubChip(displayText)}
            {renderLinkedText(parseSub(displayText).label)}
            {/* What the task IS, carried with its text: steps, links, focus,
                pin. Full strength, never a hover ghost — these are facts, and
                a row too narrow for the action strip still shows them. */}
            {task.subtasks?.length > 0 && (
              <button
                onClick={(e) => { e.stopPropagation(); toggleExpandSubtasks(dayIdx, taskIdx); }}
                className="ml-1 inline-flex items-center align-middle text-theme-active"
                title={`${task.subtasks.length} step${task.subtasks.length > 1 ? "s" : ""}${isEpicText(task.text) ? " left in this epic — ticking one records it to today" : ""} — click to ${expandedSubtasks.has(`${dayIdx}-${taskIdx}`) ? "collapse" : "expand"}`}
              >
                <Icon name="steps" size={16} />{isEpicText(task.text) && <sup className="text-[8px] font-bold text-[var(--amber-text)]">{task.subtasks.length}</sup>}
              </button>
            )}
            {task.links?.length > 0 && linkFactIcon(dayIdx, taskIdx, group || parseGroup(task.text).group, task.links, "text-sm")}
            {!task.done && task.focused && (
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  toggleFocus(dayIdx, taskIdx);
                  if (pomodoro?.taskIdx === taskIdx && pomodoro?.dayIdx === dayIdx) stopPomodoro();
                }}
                className="ml-1 inline-flex align-middle text-theme-active"
                title="Remove focus"
                aria-label="Remove focus"
              >
                <Icon name="focus" size={16} />
              </button>
            )}
            {ctxEnabled && !task.done && pinned && (
              <button
                onClick={(e) => { e.stopPropagation(); togglePinned(dayIdx, taskIdx); }}
                className="ml-1 inline-flex align-middle text-theme-active"
                title="Unpin — stop showing during Work mode"
                aria-label="Unpin"
              >
                <Icon name="pin" size={16} />
              </button>
            )}
          </span>
        )}
        {/* ↻ recurring designation — a quiet fact, no overdue styling ever.
            Clicking it opens the schedule itself in the Bucket: from a copy
            sitting in the week you can't otherwise see what it repeats on,
            or stop it, without going to look for it. */}
        {(() => {
          const rec = task.text.match(/~r([0-9a-f]{6})\b/i);
          if (!rec) return null;
          return (
            <button
              onClick={(e) => {
                e.stopPropagation();
                window.dispatchEvent(new CustomEvent("nowspace-open-recurrence", { detail: { id: rec[1].toLowerCase() } }));
              }}
              className="shrink-0 inline-flex items-center px-1 py-0.5 rounded hover:opacity-80"
              style={{ background: "var(--bg-tertiary)", color: "var(--text-tertiary)" }}
              aria-label="Repeats — open the schedule"
              title="Repeats — one copy at a time; misses go to its schedule, never to you. Click to open the schedule in the Bucket, to change or stop it."
            >
              <Icon name="repeat" size={10} />
            </button>
          );
        })()}
        {task.pillars?.length > 0 && (
          <span className="shrink-0" title={task.pillars.map((p) => PILLAR_ICONS[p]?.title || p).join(", ")}>
            {task.pillars.map((p) => PILLAR_ICONS[p]?.symbol || p).join("")}
          </span>
        )}
        {/* Nothing inline is an offer: what stays on the line reports a
            fact (waiting, linked, has steps, repeats), and everything you
            could DO to the task lives in the strip or behind the ⋯. The
            waiting hourglass above is the state; this is the offer. */}
        {(() => {
          const actions = (<>
        {!task.done && !task.waiting && (
          <button
            onClick={(e) => { e.stopPropagation(); toggleWaiting(dayIdx, taskIdx); }}
            className="shrink-0 inline-flex text-theme-tertiary hover:text-theme transition-opacity opacity-0 group-hover:opacity-100"
            title="Mark as waiting"
            aria-label="Mark as waiting"
          >
            <Icon name="waiting" size={16} />
          </button>
        )}
        {/* Start time tracking (auto-pauses whatever was running) */}
        {!task.done && (
          <button
            onClick={(e) => { e.stopPropagation(); startTracking(task); }}
            className="shrink-0 inline-flex text-theme-tertiary hover:text-theme transition-opacity opacity-0 group-hover:opacity-100"
            title="Track time on this task"
            aria-label="Track time on this task"
          >
            <Icon name="timer-start" size={16} />
          </button>
        )}
        {/* Pinning is the offer; a pin that's set is a fact and rides after
            the text. Same for the focus horn below. */}
        {ctxEnabled && !task.done && taskCtx !== "work" && !pinned && (
          <button
            onClick={(e) => { e.stopPropagation(); togglePinned(dayIdx, taskIdx); }}
            className="shrink-0 inline-flex text-theme-tertiary hover:text-theme transition-opacity opacity-0 group-hover:opacity-100"
            title="Pin — show during Work mode"
            aria-label="Pin for Work mode"
          >
            <Icon name="pin" size={16} />
          </button>
        )}
        {!task.done && !task.focused && (
          <button
            onClick={(e) => {
              e.stopPropagation();
              toggleFocus(dayIdx, taskIdx);
              setPomodoroPrompt({ dayIdx, taskIdx, taskText: task.text });
            }}
            className="shrink-0 inline-flex text-theme-tertiary hover:text-theme transition-opacity opacity-0 group-hover:opacity-100"
            title="Needs extra focus"
            aria-label="Needs extra focus"
          >
            <Icon name="focus" size={16} />
          </button>
        )}
        {/* Breaking a task down is the offer; steps it already has are a
            fact and ride after the text with the link. */}
        {!task.done && !(task.subtasks?.length > 0) ? (
          <button
            onClick={(e) => { e.stopPropagation(); startBreakdown(dayIdx, taskIdx); }}
            className="shrink-0 inline-flex text-theme-tertiary hover:text-theme transition-opacity opacity-0 group-hover:opacity-100"
            title="Break down into steps (white elephant)"
            aria-label="Break down into steps"
          >
            <Icon name="steps" size={16} />
          </button>
        ) : null}
        {/* Adding a link is the offer that lives here; a link the task
            already has is a fact and rides after the text instead, where a
            narrow row can't hide it. */}
        {!task.done && viewMode === "day" && (task.links?.length ?? 0) === 0 && (() => {
          const taskGroup = group || parseGroup(task.text).group;
          return (
            <button
              {...linkIconProps(dayIdx, taskIdx, taskGroup, [])}
              style={{ touchAction: "manipulation" }}
              className="shrink-0 inline-flex select-none text-theme-tertiary hover:text-theme transition-opacity opacity-0 group-hover:opacity-100"
              title={`Add notes${taskGroup ? ` for ${taskGroup}` : ""}`}
              aria-label="Add notes"
            >
              <Icon name="notes" size={16} />
            </button>
          );
        })()}
        {/* Move to group picker. plan-pop so a click inside it isn't read as
            a click outside — the outside click, and Escape, close it. */}
        {!task.done && (
          <div className="relative inline-flex shrink-0 plan-pop">
            <button
              onClick={(e) => {
                e.stopPropagation();
                setGroupPicker(groupPicker?.dayIdx === dayIdx && groupPicker?.taskIdx === taskIdx ? null : { dayIdx, taskIdx });
              }}
              className="shrink-0 inline-flex text-theme-tertiary hover:text-theme opacity-0 group-hover:opacity-100 transition-opacity"
              title="Move to group"
              aria-label="Move to group"
            >
              <Icon name="move-to-group" size={16} />
            </button>
            {groupPicker?.dayIdx === dayIdx && groupPicker?.taskIdx === taskIdx && (
              <div className="absolute bottom-6 right-0 z-30 rounded-lg shadow-xl border p-2 min-w-[140px] max-h-48 overflow-y-auto" style={{ backgroundColor: "var(--card)", borderColor: "var(--card-border)" }}>
                <div className="text-[10px] text-theme-tertiary font-medium mb-1 px-1">Move to group:</div>
                <button
                  onClick={(e) => { e.stopPropagation(); moveToGroup(dayIdx, taskIdx, null); }}
                  className="w-full text-left px-2 py-1 text-xs rounded hover:bg-theme-tertiary text-theme-secondary"
                >
                  — No group (ungrouped)
                </button>
                {allGroups.map((g) => (
                  <button
                    key={g}
                    onClick={(e) => { e.stopPropagation(); moveToGroup(dayIdx, taskIdx, g); }}
                    className={`w-full text-left px-2 py-1 text-xs rounded hover:bg-theme-active hover:text-theme-active ${
                      parseGroup(task.text).group === g ? "font-bold text-theme-active" : "text-theme"
                    }`}
                  >
                    {g}
                  </button>
                ))}
                {/* The list only knows this week's groups, so one you used a
                    month ago cannot be picked — it has to be typed. */}
                {pickerTyping === "group" ? (
                  <input autoFocus placeholder="new group" autoComplete="off"
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                      if (e.key === "Enter") {
                        const v = (e.target as HTMLInputElement).value.trim();
                        setPickerTyping(null);
                        if (v) moveToGroup(dayIdx, taskIdx, v);
                      }
                      if (e.key === "Escape") setPickerTyping(null);
                    }}
                    onBlur={() => setPickerTyping(null)}
                    className="w-full mt-1 px-2 py-1 text-xs rounded border"
                    style={{ backgroundColor: "var(--bg)", color: "var(--text)", borderColor: "var(--border)" }} />
                ) : (
                  <button onClick={(e) => { e.stopPropagation(); setPickerTyping("group"); }}
                    className="w-full text-left px-2 py-1 text-xs rounded hover:bg-theme-active text-theme-secondary">
                    ＋ new group…
                  </button>
                )}
                {/* The second step. Only once there is a group to put it in:
                    on an ungrouped task "/Inbounds: x" would read as a group
                    named "/Inbounds", which is not what anyone means. */}
                {(() => {
                  const { group, label } = parseGroup(task.text);
                  if (!group) return null;
                  const sub = parseSub(label).sub;
                  const subs = subsOfGroup(group);
                  return (
                    <>
                      <div className="text-[10px] text-theme-tertiary font-medium mt-2 mb-1 px-1 border-t pt-1" style={{ borderColor: "var(--border)" }}>
                        Sub-group in {group}:
                      </div>
                      <button onClick={(e) => { e.stopPropagation(); moveToSub(dayIdx, taskIdx, null); }}
                        className={`w-full text-left px-2 py-1 text-xs rounded hover:bg-theme-tertiary ${sub ? "text-theme-secondary" : "font-bold text-theme-active"}`}>
                        — None
                      </button>
                      {subs.map((s) => (
                        <button key={s} onClick={(e) => { e.stopPropagation(); moveToSub(dayIdx, taskIdx, s); }}
                          className={`w-full text-left px-2 py-1 text-xs rounded hover:bg-theme-active hover:text-theme-active ${sub === s ? "font-bold text-theme-active" : "text-theme"}`}>
                          /{s}
                        </button>
                      ))}
                      {pickerTyping === "sub" ? (
                        <input autoFocus placeholder={`new sub-group in ${group}`} autoComplete="off"
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Enter") {
                              const v = (e.target as HTMLInputElement).value.trim().replace(/^\/+/, "");
                              setPickerTyping(null);
                              if (v) moveToSub(dayIdx, taskIdx, v);
                            }
                            if (e.key === "Escape") setPickerTyping(null);
                          }}
                          onBlur={() => setPickerTyping(null)}
                          className="w-full mt-1 px-2 py-1 text-xs rounded border"
                          style={{ backgroundColor: "var(--bg)", color: "var(--text)", borderColor: "var(--border)" }} />
                      ) : (
                        <button onClick={(e) => { e.stopPropagation(); setPickerTyping("sub"); }}
                          className="w-full text-left px-2 py-1 text-xs rounded hover:bg-theme-active text-theme-secondary">
                          ＋ new sub-group…
                        </button>
                      )}
                    </>
                  );
                })()}
              </div>
            )}
          </div>
        )}
        <button aria-label="Delete task"
          onClick={(e) => { e.stopPropagation(); deleteTask(dayIdx, taskIdx); }}
          className="shrink-0 inline-flex text-theme-tertiary hover:text-[var(--red-text)] opacity-0 group-hover:opacity-100 transition-opacity"
          title="Delete task"
        >
          <Icon name="delete" size={16} />
        </button>
          </>);
          const menuOpen = actionMenu?.dayIdx === dayIdx && actionMenu?.taskIdx === taskIdx;
          return (
            <>
              {/* Laid out inline once the row is wide enough to carry them.
                  28rem: the strip needs ~190px, and a task wants ~260px to
                  read as a sentence. Measured on the ROW, not the window —
                  a day column in the 3-day grid is 379px on the widest
                  screen there is, and the Day view caps its list at
                  max-w-lg however big the display. */}
              <div className="hidden @[28rem]:flex pointer-coarse:!hidden items-center gap-2 shrink-0">{actions}</div>
              <div className="@[28rem]:hidden pointer-coarse:!block relative plan-pop shrink-0">
                <button aria-label="What you can do with this task"
                  onClick={(e) => { e.stopPropagation(); setActionMenu(menuOpen ? null : { dayIdx, taskIdx }); }}
                  className="px-1 leading-none rounded"
                  style={{ color: "var(--text-secondary)" }}
                  title="What you can do with this task"
                >
                  <Icon name="more" size={16} />
                </button>
                {menuOpen && (
                  /* Opens above the row when the steps are showing: below is
                     where they are, and a menu over them hides what you just
                     asked to see. */
                  <div className={`row-actions-menu absolute right-0 z-30 flex items-center gap-3 px-2.5 py-1.5 rounded-lg shadow-xl ${
                    expandedSubtasks.has(`${dayIdx}-${taskIdx}`) ? "bottom-full mb-1" : "top-full mt-1"
                  }`}
                    style={{ background: "var(--card)", border: "1px solid var(--card-border)" }}>
                    {actions}
                  </div>
                )}
              </div>
            </>
          );
        })()}
      </div>
    </div>
    );
  };

  /** The day's add row, at the top of the list. The bottom of a full day is a
   *  scroll away on a phone, and a task you think of now shouldn't cost the
   *  journey. New tasks land at the top; the priority you give it straight
   *  after is what decides where it really sits. */
  const renderDayAddRow = () => {
    if (ultraFocusActive) return null;
    const open = addingAt?.dayIdx === selectedDayIdx && addingAt?.afterIdx === -1 && !addingAt?.atTop;
    if (open) {
      return (
        <div className="py-0.5 px-2">
          <AutoFocusInput
            placeholder={addingAt?.group ? `Add to ${addingAt.group}...` : "Add task..."}
            onSubmit={(text) => addTask(selectedDayIdx, -1, text, addingAt?.group)}
            onCancel={() => setAddingAt(null)}
            className="w-full text-sm px-2 py-1.5 border border-[var(--accent)]/40 rounded-lg bg-card outline-none focus:ring-1 focus:ring-[var(--accent)]"
          />
        </div>
      );
    }
    return (
      <button
        onClick={() => setAddingAt({ dayIdx: selectedDayIdx, afterIdx: -1 })}
        className="w-full text-xs text-theme-disabled hover:text-theme-active py-1 transition-colors text-left px-2"
      >
        + Add task
      </button>
    );
  };

  /** Move a whole group to another day, in the order it already had. The ☰
   *  handle can only drag a group around inside its own day — and on a phone
   *  it can't drag at all, since a touch never starts a native drag. */
  const moveGroupToDay = (fromDayIdx: number, groupName: string, toDayIdx: number) => {
    if (!data || fromDayIdx === toDayIdx) return;
    const days = data.days.map((d) => ({ ...d, tasks: [...d.tasks] }));
    // Completed tasks stay where they were done — the day they belong to is a
    // record, not a list. Same rule the drag path has always used.
    const goes = (t: Task) => parseGroup(t.text).group === groupName && !t.done;
    const moving = days[fromDayIdx].tasks.filter(goes);
    if (moving.length === 0) return;
    days[fromDayIdx].tasks = days[fromDayIdx].tasks.filter((t) => !goes(t));
    days[toDayIdx].tasks = [...days[toDayIdx].tasks, ...moving];
    applyTaskChange(days);
    setGroupDayMenu(null);
  };

  /** The same move into the week next door, for every open task in a group.
   *  Same rules as moveTaskAcrossWeeks: the target file is written first and
   *  in one go, forward leaves ticked-and-waiting stubs behind, back leaves
   *  nothing. */
  const moveGroupAcrossWeeks = async (fromDayIdx: number, groupName: string, targetDayIdx: number, dir: 1 | -1) => {
    if (!data || readOnly) return;
    const targetOffset = weekOffset + dir;
    if (targetOffset < 0 || targetOffset > 1) return;
    const goes = (t: Task) => parseGroup(t.text).group === groupName && !t.done;
    const items = (data.days[fromDayIdx]?.tasks ?? []).filter(goes).map((t) => crossWeekItem(t, targetDayIdx, dir));
    if (items.length === 0) return;
    const writeTarget = async () => {
      if (targetOffset === 1) await api.createNextWeek();
      await api.carryForward(items, targetOffset);
    };
    try {
      await writeTarget();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to move the group a week");
      return;
    }
    const days = data.days.map((d, di) => di !== fromDayIdx ? d : {
      ...d,
      tasks: dir === 1
        ? d.tasks.map((t) => (goes(t) ? unpinText({ ...t, done: true, waiting: true }) : t))
        : d.tasks.filter((t) => !goes(t)),
    });
    applyTaskChange(days, {
      // One at a time: each is a read and a rewrite of the same file.
      undo: async () => {
        for (const it of items) {
          try { await api.resolveCarry(it.text, targetOffset, "delete"); } catch { /* already gone */ }
        }
      },
      redo: async () => { try { await writeTarget(); } catch { /* surfaced on the first move */ } },
    });
  };

  /** Day picker on a group header — the touch-friendly half of "move this
   *  group": dragging works between columns in the multi-day views, this
   *  works anywhere. */
  const renderGroupDayButton = (dayIdx: number, groupName: string) => (
    <div className="relative inline-flex plan-pop">
      <button
        onClick={(e) => {
          e.stopPropagation();
          setGroupDayMenu(groupDayMenu?.dayIdx === dayIdx && groupDayMenu?.group === groupName ? null : { dayIdx, group: groupName });
        }}
        className="inline-flex px-1 rounded shrink-0 hover:text-[var(--text)]"
        style={{ color: "var(--text-secondary)" }}
        title={`Move ${groupName} to another day${crossDir === 0 ? "" : " or week"}`}
        aria-label={`Move ${groupName} to another day${crossDir === 0 ? "" : " or week"}`}
      >
        <Icon name="forward" size={16} />
      </button>
      {groupDayMenu?.dayIdx === dayIdx && groupDayMenu?.group === groupName && (
        <div ref={(el) => keepOnScreen(el)}
          className="absolute z-30 top-full left-0 mt-0.5 flex gap-0.5 p-1 rounded-lg shadow-lg"
          style={{ background: "var(--card)", border: "1px solid var(--card-border)" }}
          onClick={(e) => e.stopPropagation()}>
          {weekToggle()}
          {DAY_SHORT.map((d, di) => (crossWeek || di !== dayIdx) && (
            <button key={d} onClick={(e) => {
                e.stopPropagation(); setGroupDayMenu(null);
                if (crossWeek && crossDir !== 0) moveGroupAcrossWeeks(dayIdx, groupName, di, crossDir);
                else moveGroupToDay(dayIdx, groupName, di);
              }}
              title={`Move ${groupName} to ${crossWeek ? (crossDir === 1 ? "next week, " : "this week, ") : ""}${d}`}
              className={`px-1 py-0 rounded text-[10px] ${crossWeek ? "hover:bg-[var(--amber-bg)] hover:text-[var(--amber-text)]" : "hover:bg-theme-active hover:text-theme-active"}`}
              style={{ color: "var(--text-secondary)" }}>
              {d.slice(0, 2)}
            </button>
          ))}
        </div>
      )}
    </div>
  );

  /** The ＋ on a group header: adds straight into that group, no typing the
   *  "Group:" prefix. Same gesture as the Bucket's. */
  /** The group's clock. Lit while it is the entry running, and pressing it
   *  then stops it — the group header is where you started it, so it is
   *  where you look to stop it. */
  const renderGroupTimerButton = (groupName: string) => {
    const text = groupTrackText(groupName);
    const running = runningTime?.text === text;
    return (
      <button
        onClick={(e) => { e.stopPropagation(); if (running) stopTracking(); else startTrackingText(text); }}
        className="inline-flex px-1 rounded shrink-0"
        aria-label={running ? "Stop the clock" : "Track time on this group"}
        style={{ color: running ? "var(--accent)" : "var(--text-secondary)" }}
        title={running
          ? `Tracking ${text} — stop the clock`
          : `Track time on ${groupName} as a whole, without a task to hang it on`}
      >
        <Icon name={running ? "timer-stop" : "timer-start"} size={16} />
      </button>
    );
  };

  /** Add at the TOP of the group. What arrives in a group is often the thing
   *  to look at first, and the foot of a long group is where it goes to be
   *  forgotten. The ＋ beside it still adds at the bottom. */
  const renderGroupAddTopButton = (groupName: string, firstIdxInGroup: number) => (
    <button
      onClick={(e) => {
        e.stopPropagation();
        setAddingAt({ dayIdx: selectedDayIdx, afterIdx: firstIdxInGroup - 1, group: groupName, atTop: true });
      }}
      className="inline-flex px-1 rounded shrink-0 hover:text-[var(--text)]"
      style={{ color: "var(--text-secondary)" }}
      title={`Add task at the top of ${groupName}`}
      aria-label={`Add task at the top of ${groupName}`}
    >
      <Icon name="add-top" size={16} />
    </button>
  );

  /** The input the add-top button opens, drawn above the group's first row. */
  const renderGroupTopInput = (dayIdx: number, groupName: string) => {
    if (!addingAt || !addingAt.atTop || addingAt.dayIdx !== dayIdx || addingAt.group !== groupName) return null;
    return (
      <div className="py-0.5 px-1">
        <AutoFocusInput
          placeholder={`Add to the top of ${groupName}...`}
          onSubmit={(text) => addTask(dayIdx, addingAt.afterIdx, text, groupName)}
          onCancel={() => setAddingAt(null)}
        />
      </div>
    );
  };

  const renderGroupAddButton = (groupName: string, lastIdxInGroup: number) => (
    <button
      onClick={(e) => {
        e.stopPropagation();
        setAddingAt({ dayIdx: selectedDayIdx, afterIdx: lastIdxInGroup, group: groupName });
      }}
      className="inline-flex px-1 rounded shrink-0 hover:text-[var(--text)]"
      style={{ color: "var(--text-secondary)" }}
      title={`Add task at the bottom of ${groupName}`}
      aria-label={`Add task at the bottom of ${groupName}`}
    >
      <Icon name="add-bottom" size={16} />
    </button>
  );

  const renderAddInput = (dayIdx: number, afterIdx: number) => {
    if (!addingAt || addingAt.dayIdx !== dayIdx || addingAt.afterIdx !== afterIdx) return null;
    // That position belongs to renderGroupTopInput, which draws it above the
    // group's first row instead of below the row afterIdx names.
    if (addingAt.atTop) return null;
    return (
      <div className="py-0.5 px-1">
        <AutoFocusInput
          placeholder={addingAt.group ? `Add to ${addingAt.group}...` : "Add task..."}
          onSubmit={(text) => addTask(dayIdx, afterIdx, text, addingAt.group)}
          onCancel={() => setAddingAt(null)}
        />
      </div>
    );
  };

  // Count completed across visible days for the toggle label
  const completedCount = data
    ? visibleDays.reduce((sum, di) => sum + data.days[di].tasks.filter((t) => t.done && taskVisibleInMode(t.text)).length, 0)
    : 0;

  // Daily carry count: open tasks from days before the carry cutoff,
  // counting only tasks visible in the active context mode
  const dailyCarryCount = data && weekOffset >= 0 && carryCutoffIdx > 0
    ? data.days.slice(0, carryCutoffIdx).reduce((sum, d) => sum + d.tasks.filter((t) => !t.done && taskVisibleInMode(t.text)).length, 0)
    : 0;

  // Ready items per horizon, for the bucket sheet's lens chips. Counted over
  // the same set the sheet can list (Ready + visible in the active context),
  // so a chip's number is exactly what tapping it shows — a zero is honest,
  // not a hidden pile.
  const bucketHzCounts = bucketTasks.reduce((acc, task) => {
    if (!taskVisibleInMode(task.text)) return acc;
    // Ready only — this panel schedules, and nothing else is schedulable.
    // An unsized recurring copy is sized in the Bucket tab, where sizing
    // belongs; the size is never shown in Planning, so offering it here
    // was asking for a decision in the wrong room.
    if ((task.stage || "captured") !== "ready") return acc;
    // A recurring copy's due date counts as its horizon (n = this week)
    const hz = (task.horizon || dueHorizon(task.due_date) || "none") as "n" | "nw" | "m" | "none";
    acc[hz] = (acc[hz] || 0) + 1;
    acc[""] = (acc[""] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  // --- Day view renderer ---
  const renderDayView = () => {
    if (!data) return null;
    const day = data.days[selectedDayIdx];
    if (!day) return null;

    const filteredTasks = getFilteredTasks(day.tasks);
    const seqNumbers = computeSeqNumbers(filteredTasks);

    // Build groups for grouped view
    const groups = buildDayGroups(day.tasks);

    // Daily carry: open tasks from previous days in the same week
    const dailyCarryTasks: { dayIdx: number; dayName: string; task: Task; taskIdx: number }[] = [];
    if (weekOffset === 0 || weekOffset === 1) {
      for (let di = 0; di < selectedDayIdx; di++) {
        const prevDay = data.days[di];
        if (!prevDay) continue;
        const dayLabel = DAY_LABELS[prevDay.day] || prevDay.day;
        prevDay.tasks.forEach((t, ti) => {
          if (!t.done && taskVisibleInMode(t.text)) dailyCarryTasks.push({ dayIdx: di, dayName: dayLabel, task: t, taskIdx: ti });
        });
      }
    }

    return (
      <div key={`day-${selectedDayIdx}`} className={`flex flex-col md:flex-row max-w-5xl mx-auto ${slideClass}`} ref={splitterContainer}
        onTouchStart={onDayTouchStart} onTouchEnd={onDayTouchEnd}>
      {/* Left column — Tasks */}
      {/* max-w-2xl, not lg: the cap is there so a task doesn't run the width
          of a 27" display, but 32rem was tighter than it needed to be — with
          the notes closed the list had no more room than with them open, so
          hiding them bought nothing. 42rem still reads as a column. */}
      <div className={`space-y-2 ${showNotesPanel ? "min-w-0 w-full md:w-[var(--tasks-w)]" : "w-full max-w-2xl mx-auto"}`}
        style={showNotesPanel ? ({ "--tasks-w": `${100 - notesPanelPct}%` } as React.CSSProperties) : undefined}
        onDragOver={(e) => {
          const types = e.dataTransfer.types;
          if (types.includes("carry-task") || types.includes("carry-group") || types.includes("bucket-task") || types.includes("daily-carry-task") || types.includes("daily-carry-day")) e.preventDefault();
        }}
        onDrop={(e) => {
          const types = e.dataTransfer.types;
          if (types.includes("carry-task") || types.includes("carry-group") || types.includes("bucket-task") || types.includes("daily-carry-task") || types.includes("daily-carry-day")) handleDrop(selectedDayIdx, day.tasks.length, e);
        }}>
        {/* Day info bar — the habits chip rides along on it, beside Notes,
            rather than taking a row of its own above it. */}
        <div ref={dayInfoBar} className={`flex items-center flex-wrap gap-x-3 gap-y-1 text-sm ${pinned ? "sticky z-20 py-1" : ""}`}
          style={{ color: "var(--text-secondary)", ...(pinned ? { top: stickTop, backgroundColor: "var(--bg)" } : {}) }}>
          <span className="font-medium whitespace-nowrap" style={{ color: "var(--text)" }}>
            {/* Strip markdown emphasis too — Obsidian-side edits sometimes
                bold today's date (##### Fri **17**) and it isn't rendered here */}
            {(day.heading || "").replace(/^#+\s*/, "").replace(/\*\*|__/g, "") || DAY_LABELS[day.day] || day.day}
          </span>
          {/* Weekday/weekend and the day's name again: at a larger text size
              the two of them fill a phone's width and push Notes onto a
              second line. The date to the left already says both.
              The row gives things up in this order until it is one line:
              "on track", this pill, the word Habits, then the words Notes
              and Diary, then the task count. The icons stay. */}
          <span className={`${dayBarCuts >= 2 ? "hidden" : "hidden sm:inline-block"} px-2 py-0.5 bg-theme-tertiary rounded text-xs font-medium`}>
            {selectedDayIdx >= 5 ? "weekend" : "weekday"}
          </span>
          <span className="flex-1 whitespace-nowrap">
            {dayBarCuts < 5 && <>{filteredTasks.filter(t => !t.done).length} tasks</>}
          </span>
          {/* Current week only, and never while the curtain is down. */}
          {(weekOffset === 0 || archiveUnlocked) && habits.length > 0 && !ultraFocusActive && habitsChip(dayBarCuts >= 1, dayBarCuts >= 3)}
          {viewMode === "day" && (
            <button
              onClick={() => {
                const opening = !showNotesPanel;
                setShowNotesPanel(opening);
                // On phones the notes sit below the tasks — take the user there,
                // and fold the floating buttons away off the note. The 🪣 in the
                // status bar puts them back, which is why that bar stays.
                if (opening && stacked) {
                  setShowBottomBar(false);
                  setTimeout(() => fitNotesPanel({ scroll: true }), 90);
                }
              }}
              className={`inline-flex items-center gap-1 shrink-0 text-xs px-2 py-0.5 rounded transition-colors ${showNotesPanel ? "bg-theme-active text-theme-active" : "hover:opacity-80"}`}
              style={!showNotesPanel ? { backgroundColor: "var(--bg-tertiary)", color: "var(--text-secondary)" } : undefined}
              title={showNotesPanel ? "Hide notes panel" : "Show notes panel"}
              aria-label="Notes"
              aria-pressed={showNotesPanel}
            >
              <Icon name="notes" size={14} />{dayBarCuts < 4 && "Notes"}
            </button>
          )}
          {viewMode === "day" && diaryFolder && (
            <button
              onClick={() => {
                const opening = !diaryOpen;
                setDiaryOpen(opening);
                if (opening) {
                  setShowNotesPanel(true);
                  if (stacked) {
                    setShowBottomBar(false);
                    setTimeout(() => fitNotesPanel({ scroll: true }), 90);
                  }
                }
              }}
              className={`inline-flex items-center gap-1 shrink-0 text-xs px-2 py-0.5 rounded transition-colors ${diaryOpen ? "bg-theme-active text-theme-active" : "hover:opacity-80"}`}
              style={!diaryOpen ? { backgroundColor: "var(--bg-tertiary)", color: "var(--text-secondary)" } : undefined}
              title={diaryOpen ? "Back to notes" : "Open the diary for this day"}
              aria-label="Diary"
              aria-pressed={diaryOpen}
            >
              <Icon name="diary" size={14} />{dayBarCuts < 4 && "Diary"}
            </button>
          )}
        </div>
        {(weekOffset === 0 || archiveUnlocked) && habits.length > 0 && !ultraFocusActive && habitsStrip()}

        {/* Tasks — flat view */}
        {!groupView && (() => {
          const sortedTasks = sortTasksByPriority(filteredTasks);
          return (
          <div
            className="space-y-0.5"
            onDragOver={(e) => {
              if (dragGroupRef.current) return;
              e.preventDefault(); e.stopPropagation();
              const idx = insertIdxAt(e.currentTarget, e.clientY, day.tasks.length);
              setDropTarget({ day: selectedDayIdx, idx, zone: idx === day.tasks.length ? "end" : "task" });
            }}
            onDrop={(e) => { e.stopPropagation(); handleDrop(selectedDayIdx, day.tasks.length, e); }}
          >
            {renderDayAddRow()}
            {sortedTasks.map((task, fi) => {
              const originalIdx = day.tasks.indexOf(task);
              // Raw index of the next *displayed* row, for below-midpoint drops
              const nextIdx = fi + 1 < sortedTasks.length ? day.tasks.indexOf(sortedTasks[fi + 1]) : day.tasks.length;
              const seq = seqNumbers.get(filteredTasks.indexOf(task)) ?? "";
              return (
                <div key={`flat-${originalIdx}`} className={ufRedactRow(selectedDayIdx, originalIdx)}>
                  {renderDayTaskItem(task, selectedDayIdx, originalIdx, getDisplayText(task), String(seq), null, nextIdx)}
                  {renderSubtasks(selectedDayIdx, originalIdx, task, false)}
                </div>
              );
            })}
            {/* End of the list. Always this tall, so "put it last" is a band you
                can land on rather than a hairline that only exists once you have
                already found it. The line inside is the indicator. */}
            <div className="h-5 flex items-center">
              <div className={`w-full rounded transition-all ${
                dropTarget?.day === selectedDayIdx && dropTarget?.idx === day.tasks.length ? "h-1 bg-[var(--accent)]" : "h-0"
              }`} />
            </div>
          </div>
          );
        })()}

        {/* Tasks — grouped view */}
        {groupView && (
          <div
            className="space-y-1"
            onDragOver={(e) => {
              if (dragGroupRef.current) return;
              e.preventDefault(); e.stopPropagation();
              const idx = insertIdxAt(e.currentTarget, e.clientY, day.tasks.length);
              setDropTarget({ day: selectedDayIdx, idx, zone: idx === day.tasks.length ? "end" : "task" });
            }}
            onDrop={(e) => { e.stopPropagation(); if (!dragGroupRef.current) handleDrop(selectedDayIdx, day.tasks.length, e); }}
          >
            {renderDayAddRow()}
            {/* Top-of-list drop zone — drop here to place above first group.
                Its height never changes. These rails used to grow from 4px to
                16px the moment a drag began — with a few groups on the day
                that pushed the whole list down by 60-odd pixels under a
                pointer that had not moved, so the row you were aiming at was
                no longer the row you were over. */}
            <div
              onDragOver={(e) => {
                if (dragGroupRef.current) {
                  // Group drag to start position
                  e.preventDefault(); e.stopPropagation();
                  setDropGroupTarget({ day: selectedDayIdx, groupName: "__start__" });
                  return;
                }
                e.preventDefault(); e.stopPropagation();
                setDropTarget({ day: selectedDayIdx, idx: 0, zone: "gap" });
              }}
              onDrop={(e) => {
                if (dragGroupRef.current) {
                  e.stopPropagation();
                  handleGroupDropToPosition(selectedDayIdx, 'start');
                  return;
                }
                e.stopPropagation(); handleDrop(selectedDayIdx, 0, e, null);
              }}
              className="h-3 flex items-center"
            >
              <div className={`w-full rounded transition-all ${
                (dropGroupTarget?.day === selectedDayIdx && dropGroupTarget?.groupName === "__start__") ||
                (dropTarget?.day === selectedDayIdx && dropTarget?.idx === 0 && dropTarget?.zone === "gap")
                  ? "h-1 bg-[var(--accent)]" : "h-0"
              }`} />
            </div>
            {groups.map((section) => {
              const firstOrigIdx = section.items[0]?.originalIdx ?? 0;
              const sectionKey = section.name ? `${section.name}-${firstOrigIdx}` : `ungrouped-${firstOrigIdx}`;
              const isCollapsed = section.name ? collapsedGroups.has(section.name) : false;
              const doneInSection = section.items.filter((e) => e.task.done).length;
              const activeInSection = section.items.length - doneInSection;
              return (
                <div key={sectionKey}>
                  {/* Drop zone before group — insert above this group (tasks only, not groups) */}
                  {section.name && (
                    <div
                      onDragOver={(e) => {
                        if (dragGroupRef.current) {
                          // Let group drags pass through to group headers
                          return;
                        }
                        e.preventDefault(); e.stopPropagation();
                        setDropTarget({ day: selectedDayIdx, idx: firstOrigIdx, zone: "gap" });
                      }}
                      onDrop={(e) => {
                        if (dragGroupRef.current) return;
                        e.stopPropagation(); handleDrop(selectedDayIdx, firstOrigIdx, e);
                      }}
                      className="h-3 flex items-center"
                    >
                      <div className={`w-full rounded transition-all ${
                        dropTarget?.day === selectedDayIdx && dropTarget?.idx === firstOrigIdx && dropTarget?.zone === "gap"
                          ? "h-1 bg-[var(--accent)]" : "h-0"
                      }`} />
                    </div>
                  )}
                  {/* Group header — draggable, collapsible, also a drop target for inserting before group */}
                  {section.name ? (
                    <div
                      draggable
                      onDragStart={(e) => { e.stopPropagation(); handleGroupDragStart(selectedDayIdx, section.name); }}
                      onDragEnd={handleDragEnd}
                      onDragOver={(e) => {
                        if (dragGroupRef.current) {
                          // Group drag — use group drag handler
                          handleGroupDragOver(e, selectedDayIdx, section.name);
                        } else if (dragRef.current) {
                          // Task drag — insert before this group; light the gap bar above the header
                          e.preventDefault(); e.stopPropagation();
                          setDropTarget({ day: selectedDayIdx, idx: firstOrigIdx, zone: "gap" });
                        }
                      }}
                      onDrop={(e) => {
                        if (dragGroupRef.current) {
                          e.stopPropagation();
                          handleGroupDrop(selectedDayIdx, section.name);
                        } else if (dragRef.current) {
                          e.stopPropagation();
                          handleDrop(selectedDayIdx, firstOrigIdx, e);
                        }
                      }}
                      className={`flex items-center gap-1.5 py-2 px-2 cursor-grab active:cursor-grabbing rounded group/hdr hover:bg-theme-hover border-2 transition-colors ${
                        dropGroupTarget?.day === selectedDayIdx && dropGroupTarget?.groupName === section.name
                          ? "border-[var(--accent)] bg-theme-active" : "border-transparent"
                      } ${ufRedactGroup(section.name)}`}
                    >
                      <span className="inline-flex text-theme-disabled group-hover/hdr:text-theme-tertiary select-none" title="Drag to move group"><Icon name="drag" size={16} /></span>
                      <button
                        onClick={(e) => { e.stopPropagation(); toggleCollapsed(section.name); }}
                        className="inline-flex justify-center text-theme-tertiary hover:text-theme-secondary w-4"
                        title={isCollapsed ? "Expand group" : "Collapse group"}
                        aria-label={isCollapsed ? "Expand group" : "Collapse group"}
                      >
                        <Disclosure open={!isCollapsed} />
                      </button>
                      {/* truncate + min-w-0: the controls to the right are the
                          point of the header, and a long group name used to
                          push them off the end of a phone rather than give. */}
                      <span className="text-sm font-semibold truncate min-w-0" style={{ color: "var(--text)" }}>{section.name}</span>
                      <span className="text-xs text-theme-tertiary shrink-0">
                        ({activeInSection}{doneInSection > 0 && <span className="text-theme-active"> +{doneInSection}✓</span>})
                      </span>
                      {renderGroupTimerButton(section.name)}
                      {renderGroupAddTopButton(section.name, firstOrigIdx)}
                      {renderGroupAddButton(section.name, section.items[section.items.length - 1]?.originalIdx ?? -1)}
                      {renderGroupDayButton(selectedDayIdx, section.name)}
                    </div>
                  ) : null}
                  {/* Tasks within section — hidden when collapsed */}
                  {!isCollapsed && (
                    <div className={section.name ? "ml-4 border-l-2 pl-2" : ""} style={section.name ? { borderColor: "var(--border)" } : undefined}>
                      {section.name && renderGroupTopInput(selectedDayIdx, section.name)}
                      {section.items.map((entry) => {
                        const seq = seqNumbers.get(filteredTasks.indexOf(entry.task)) || "";
                        return (
                          <div key={`wrap-day-${entry.originalIdx}`} className={ufRedactRow(selectedDayIdx, entry.originalIdx)}>
                            {renderDayTaskItem(entry.task, selectedDayIdx, entry.originalIdx, entry.label, String(seq), section.name || null)}
                            {renderSubtasks(selectedDayIdx, entry.originalIdx, entry.task, false)}
                            {renderAddInput(selectedDayIdx, entry.originalIdx)}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
            {/* End of the list, after every section. Always 20px tall, so
                "put it last" is a band you can land on — before this, it was
                8px that grew to 16px only once you had already aimed
                somewhere, which is why landing past the last task took a
                knack and landing ON it was easier. */}
            <div
              onDragOver={(e) => {
                if (dragGroupRef.current) {
                  // Group drag to end position
                  e.preventDefault(); e.stopPropagation();
                  setDropGroupTarget({ day: selectedDayIdx, groupName: "__end__" });
                  return;
                }
                e.preventDefault(); e.stopPropagation();
                setDropTarget({ day: selectedDayIdx, idx: day.tasks.length, zone: "end" });
              }}
              onDrop={(e) => {
                if (dragGroupRef.current) {
                  e.stopPropagation();
                  handleGroupDropToPosition(selectedDayIdx, 'end');
                  return;
                }
                e.stopPropagation(); handleDrop(selectedDayIdx, day.tasks.length, e);
              }}
              className="h-5 flex items-center"
            >
              <div className={`w-full rounded transition-all ${
                (dropGroupTarget?.day === selectedDayIdx && dropGroupTarget?.groupName === "__end__") ||
                (dropTarget?.day === selectedDayIdx && dropTarget?.idx === day.tasks.length)
                  ? "h-1 bg-[var(--accent)]" : "h-0"
              }`} />
            </div>
            {/* Add task button */}
          </div>
        )}

        {/* Auto-save status is shown in the header button */}
      </div>

      {/* Splitter handle */}
      {showNotesPanel && (
        <div
          onMouseDown={onSplitterDown}
          className="hidden md:block w-1.5 cursor-col-resize flex-shrink-0 group relative"
          title="Drag to resize"
        >
          <div className="absolute inset-y-0 -left-1 -right-1" />
          <div className="h-full w-px mx-auto bg-[var(--border-strong)] group-hover:opacity-90 transition-colors" />
        </div>
      )}

      {/* Right column — Notes Panel. Sticky + viewport-fitted so its own
          scrollbar reaches the bottom without scrolling the page. */}
      {showNotesPanel && (
        <div id="day-notes-panel" className="notes-panel-box min-w-0 md:pl-2 overflow-y-auto md:sticky top-[80px] self-start w-full md:w-[var(--notes-w)] max-md:flex max-md:flex-col max-md:overflow-y-auto"
          style={{ "--notes-w": `${notesPanelPct}%` } as React.CSSProperties}>
          {diaryOpen && diaryFolder ? (
            <DiaryPanel key={`diary-${weekOffset}-${selectedDayIdx}`} date={viewedDateISO(weekOffset, selectedDayIdx)} folder={diaryFolder} />
          ) : (
            <NotesPanel
              dayName={day.day}
              weekOffset={weekOffset}
              readOnly={readOnly}
              onOpenNote={onOpenNote}
            />
          )}
        </div>
      )}
      {/* Somewhere to scroll to. Stacked under the day, the notes are the
          last thing on the page, so the page runs out of scroll before their
          top reaches the top — this reserves the room. Only while they're
          open, and never on a wide screen where they sit alongside. */}
      {showNotesPanel && stacked && <div aria-hidden className="h-[70dvh] shrink-0" />}
      </div>
    );
  };

  /** The habits line: always the fold, the strip only when opened.
   *
   *  The two halves are separate because the day view puts the chip on the
   *  day's own info bar, beside Notes, where the strip underneath it
   *  cannot go — it would become another item in that row. The grids still
   *  take both together. One source either way, so folding them away in
   *  one view does not leave them showing in the other. */
  const habitsChip = (terse = false, iconOnly = false) => (
    <button
      onClick={toggleHabits}
      className="flex items-center gap-1.5 text-[11px] px-1.5 py-1 rounded-lg shrink-0"
      style={{ backgroundColor: "var(--bg-tertiary)", color: "var(--text-secondary)" }}
      title={`${habitsForView.filter(habitOnTrack).length} of ${habitsForView.length} on track — ${habitsOpen ? "fold the habits away" : "show each habit"}`}
    >
      <Icon name="habits" size={14} />{!iconOnly && " Habits"}
      <span style={{ color: "var(--text-tertiary)" }}>
        {/* "on track" is what the tooltip is for once the row is tight. */}
        {habitsForView.filter(habitOnTrack).length}/{habitsForView.length}{wide && !terse ? " on track" : ""}
      </span>
      <span className="inline-flex" style={{ color: "var(--text-tertiary)" }}><Disclosure open={habitsOpen} size={10} /></span>
    </button>
  );

  const habitsStrip = (compact = false) => habitsOpen ? (
    <div className="mt-1">
      <HabitStrip habits={habitsForView} dayIdx={habitDayIdx} noDay={habitDayIdx < 0}
        todayIdx={weekOffset === 0 ? todayIdx : undefined}
        onPickDay={viewMode === "day" ? goToDay : undefined}
        onLog={logHabit} onUnlog={unlogHabit} onOpenNote={onOpenNote} compact={compact} />
    </div>
  ) : null;

  const renderHabits = (compact = false) => (
    <>
      {habitsChip()}
      {habitsStrip(compact)}
    </>
  );

  // --- Grid view renderer (5day, 7day, weekend) ---
  const renderGridView = () => {
    if (!data) return null;
    return (
      <>
        {(weekOffset === 0 || archiveUnlocked) && habits.length > 0 && (
          <div className="mb-2">{renderHabits(true)}</div>
        )}
        {/* A span too wide for the screen scrolls here, at a readable column
            width, rather than crushing its columns or dropping a day. */}
        {/* overflow-x-auto makes this a scroll box, and a sticky day header
            inside one sticks to it rather than to the page — so it is only
            a scroll box when the span is actually wider than the room. */}
        <div ref={setGridWrapEl} className={gridScrolls ? "overflow-x-auto" : "overflow-x-clip"}
          onTouchStart={windowed ? onDayTouchStart : undefined}
          onTouchEnd={windowed ? onDayTouchEnd : undefined}>
        <div
          ref={setGridEl}
          key={windowed ? `grid-${visibleDays[0]}` : "grid"}
          className={`grid ${gridCols} gap-2 ${windowed ? slideClass : ""}`}
          style={gridMinWidth ? { minWidth: `${gridMinWidth}px` } : undefined}>
          {visibleDays.map((dayIdx) => {
            const day = data.days[dayIdx];
            // Only the live week has a today. The grid used to tint a column
            // blue in week 47 of last month because the weekday matched.
            const isToday = weekOffset === 0 && dayIdx === todayIdx;
            const dayName = DAY_LABELS[day.day] || day.day;
            // Same date the day strip and the file's own heading show
            const dayNum = Number(viewedDateISO(weekOffset, dayIdx).slice(8));
            const filteredTasks = getFilteredTasks(day.tasks);
            const seqNumbers = computeSeqNumbers(filteredTasks);
            const taskCount = filteredTasks.filter((t) => !t.done).length;
            const doneCount = filteredTasks.filter((t) => t.done).length;

            return (
              <div
                key={day.day}
                className="rounded-lg border p-2 min-h-[200px] min-w-0"
                style={{ borderColor: "var(--card-border)", backgroundColor: "var(--bg-secondary)" }}
                onDragOver={(e) => handleDayDragOver(e, dayIdx)}
                onDrop={(e) => handleDrop(dayIdx, day.tasks.length, e)}
                onDoubleClick={() => setAddingAt({ dayIdx, afterIdx: day.tasks.length - 1 })}
              >
                {/* Day header */}
                {/* Date and open-task count over a 2px rule; today's rule is
                    the accent and its date text-active. */}
                <div className={`flex items-center justify-between mb-2 pb-1 border-b-2 ${pinned ? "sticky z-20 -mx-2 px-2 pt-1 -mt-1" : ""}`}
                  style={{ borderColor: isToday ? "var(--accent)" : "var(--border-strong)", ...(pinned ? { top: stickTop, backgroundColor: "var(--bg-secondary)" } : {}) }}>
                  <button
                    onClick={() => { setSelectedDayIdx(dayIdx); setViewMode("day"); }}
                    className={`text-xs font-bold hover:text-theme-active transition-colors ${isToday ? "text-theme-active" : "text-theme-secondary"}`}
                    title={`Open ${dayName} ${dayNum} in the Day view`}
                  >
                    {dayName} <span className="font-medium opacity-60">{dayNum}</span>
                  </button>
                  <div className="flex items-center gap-1">
                    <span className="num text-[10px] text-theme-tertiary">
                      {taskCount}{doneCount > 0 && <span className="text-theme-active"> +{doneCount}</span>}
                    </span>
                    <button aria-label="Add task"
                      onClick={(e) => { e.stopPropagation(); setAddingAt({ dayIdx, afterIdx: day.tasks.length - 1 }); }}
                      className="text-theme-disabled hover:text-theme-active text-sm leading-none transition-colors"
                      title="Add task"
                    >
                      <Icon name="add" size={14} />
                    </button>
                  </div>
                </div>

                {/* Tasks */}
                {!groupView ? (() => {
                  const sortedTasks = sortTasksByPriority(filteredTasks);
                  return (
                  <div className="space-y-0.5">
                    {sortedTasks.length > 0 ? (
                      sortedTasks.map((task, fi) => {
                        const originalIdx = day.tasks.indexOf(task);
                        // Raw index of the next *displayed* row, for below-midpoint drops
                        const nextIdx = fi + 1 < sortedTasks.length ? day.tasks.indexOf(sortedTasks[fi + 1]) : day.tasks.length;
                        const seq = seqNumbers.get(filteredTasks.indexOf(task)) ?? "";
                        return (
                          <div key={`wrap-${originalIdx}`}>
                            {renderCompactTaskItem(task, dayIdx, originalIdx, getDisplayText(task), null, String(seq), nextIdx)}
                            {renderSubtasks(dayIdx, originalIdx, task, true)}
                            {renderAddInput(dayIdx, originalIdx)}
                          </div>
                        );
                      })
                    ) : (
                      <div
                        className="text-[10px] text-theme-disabled text-center py-4 cursor-pointer hover:text-theme-active transition-colors"
                        onDoubleClick={(e) => { e.stopPropagation(); setAddingAt({ dayIdx, afterIdx: -1 }); }}
                      >
                        Double-click to add task
                      </div>
                    )}
                    {sortedTasks.length === 0 && renderAddInput(dayIdx, -1)}
                  </div>
                  );
                })() : (
                  <div
                    className="space-y-0.5"
                    onDragOver={(e) => { e.preventDefault(); }}
                    onDrop={(e) => handleDrop(dayIdx, day.tasks.length, e)}
                  >
                    {/* Top drop zone for ungrouped tasks above first group */}
                    <div
                      onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setDropTarget({ day: dayIdx, idx: 0, zone: "gap" }); }}
                      onDrop={(e) => { e.stopPropagation(); handleDrop(dayIdx, 0, e, null); }}
                      className={`h-0.5 rounded transition-colors ${
                        dropTarget?.day === dayIdx && dropTarget?.idx === 0 && dropTarget?.zone === "gap" ? "bg-[var(--accent)]" : "bg-transparent"
                      }`}
                    />
                    {buildDayGroups(day.tasks).map((section) => {
                      const firstOrigIdx = section.items[0]?.originalIdx ?? 0;
                      const sectionKey = section.name ? `${section.name}-${firstOrigIdx}` : `ungrouped-${firstOrigIdx}`;
                      const isCollapsed = section.name ? collapsedGroups.has(section.name) : false;
                      const doneInSection = section.items.filter((e) => e.task.done).length;
                      const activeInSection = section.items.length - doneInSection;
                      return (
                        <div key={sectionKey}>
                          {/* Drop zone before group — insert above this group */}
                          {section.name && (
                            <div
                              onDragOver={(e) => { e.preventDefault(); e.stopPropagation(); setDropTarget({ day: dayIdx, idx: firstOrigIdx, zone: "gap" }); }}
                              onDrop={(e) => { e.stopPropagation(); handleDrop(dayIdx, firstOrigIdx, e); }}
                              className={`rounded transition-all ${
                                dropTarget?.day === dayIdx && dropTarget?.idx === firstOrigIdx && dropTarget?.zone === "gap" ? "h-1.5 bg-[var(--accent)]" : dropTarget ? "h-2" : "h-0.5"
                              }`}
                            />
                          )}
                          {/* Group header — draggable, collapsible, also a drop target */}
                          {section.name ? (
                            <div
                              draggable
                              onDragStart={(e) => { e.stopPropagation(); handleGroupDragStart(dayIdx, section.name); }}
                              onDragEnd={handleDragEnd}
                              onDragOver={(e) => {
                                if (dragRef.current && !dragGroupRef.current) {
                                  e.preventDefault(); e.stopPropagation();
                                  setDropTarget({ day: dayIdx, idx: firstOrigIdx, zone: "gap" });
                                }
                              }}
                              onDrop={(e) => {
                                if (dragRef.current) {
                                  e.stopPropagation();
                                  handleDrop(dayIdx, firstOrigIdx, e);
                                }
                              }}
                              className="text-[10px] font-bold text-theme-secondary px-1 mb-0.5 cursor-grab active:cursor-grabbing flex items-center gap-0.5 group/hdr hover:bg-theme-hover rounded border-t-2 border-transparent"
                            >
                              <span className="inline-flex text-theme-disabled group-hover/hdr:text-theme-tertiary select-none"><Icon name="drag" size={12} /></span>
                              <button
                                onClick={(e) => { e.stopPropagation(); toggleCollapsed(section.name); }}
                                className="inline-flex justify-center text-theme-tertiary hover:text-theme-secondary w-3"
                                title={isCollapsed ? "Expand" : "Collapse"}
                                aria-label={isCollapsed ? "Expand" : "Collapse"}
                              >
                                <Disclosure open={!isCollapsed} size={10} />
                              </button>
                              {section.name}
                              <span className="text-theme-disabled font-normal">
                                ({activeInSection}{doneInSection > 0 ? `+${doneInSection}✓` : ""})
                              </span>
                              {renderGroupDayButton(dayIdx, section.name)}
                            </div>
                          ) : null}
                          {!isCollapsed && (
                            <div className={`space-y-0.5 ${section.name ? "ml-1.5 border-l border-theme-strong pl-1" : ""}`}>
                              {section.items.map((entry) => {
                                const seq = seqNumbers.get(filteredTasks.indexOf(entry.task)) ?? "";
                                return (
                                  <div key={`wrap-${entry.originalIdx}`}>
                                    {renderCompactTaskItem(entry.task, dayIdx, entry.originalIdx, entry.label, section.name || null, String(seq))}
                                    {renderSubtasks(dayIdx, entry.originalIdx, entry.task, true)}
                                    {renderAddInput(dayIdx, entry.originalIdx)}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {buildDayGroups(day.tasks).length === 0 && (
                      <div
                        className="text-[10px] text-theme-disabled text-center py-4 cursor-pointer hover:text-theme-active transition-colors"
                        onDoubleClick={(e) => { e.stopPropagation(); setAddingAt({ dayIdx, afterIdx: -1 }); }}
                      >
                        Double-click to add task
                      </div>
                    )}
                    {buildDayGroups(day.tasks).length === 0 && renderAddInput(dayIdx, -1)}
                  </div>
                )}
                {/* Bottom + Add task button — available in all grid views */}
                <button
                  onClick={(e) => { e.stopPropagation(); setAddingAt({ dayIdx, afterIdx: day.tasks.length }); }}
                  className="w-full text-[10px] text-theme-disabled hover:text-theme-active py-1 mt-1 transition-colors text-left px-1"
                >
                  + Add task
                </button>
                {renderAddInput(dayIdx, day.tasks.length)}
              </div>
            );
          })}
        </div>
        </div>

        <p className="text-[10px] text-theme-disabled text-center">
          Double-click a task to add after it &middot; Click &#x25CB; to complete/uncomplete &middot; Click day name for day view{groupView && " \u00b7 Drag group headers to reorder"}
        </p>
      </>
    );
  };

  // The top row keeps to one line (Plan top row). After every render: if
  // the toolbar overflows, and on a wide screen Tag and Filter are already
  // folded to chips, the next part in TOOLBAR_OVERFLOW_ORDER moves into the
  // More menu. Each move re-renders and measures again, before paint.
  useLayoutEffect(() => {
    const row = clusterRow.current;
    if (!row || row.scrollWidth <= row.clientWidth + 1) return;
    const foldsLeft = wide && ((ctxEnabled && !isFolded("Tag")) || !isFolded("Filter"));
    if (foldsLeft) return;
    const present = (id: ToolbarId) => (id === "goals" ? !readOnly : id === "tag" ? ctxEnabled : true);
    const next = TOOLBAR_OVERFLOW_ORDER.find((id) => present(id) && !toolbarMoved.includes(id));
    if (next) setToolbarMoved((m) => (m.includes(next) ? m : [...m, next]));
  });
  // Room may have come back: a wider row, or an open cluster closed. Start
  // from everything on the row and let the measuring above move parts again.
  useLayoutEffect(() => { setToolbarMoved([]); }, [openCluster, readOnly, ctxEnabled]);
  useEffect(() => {
    const strip = dayStrip.current;
    if (!strip || strip.scrollWidth <= strip.clientWidth + 1) return;
    const target = strip.children[viewMode === "day" ? selectedDayIdx : Math.max(0, visibleDays[0] ?? 0)] as HTMLElement | undefined;
    if (!target) return;
    const left = target.offsetLeft - strip.offsetLeft;
    if (left < strip.scrollLeft || left + target.offsetWidth > strip.scrollLeft + strip.clientWidth) {
      strip.scrollLeft = left - (strip.clientWidth - target.offsetWidth) / 2;
    }
  }, [selectedDayIdx, viewMode, visibleDays, weekOffset, topRowEl, toolbarMoved]);
  useEffect(() => {
    if (!topRowEl) return;
    let last = topRowEl.clientWidth;
    const ro = new ResizeObserver(() => {
      const w = topRowEl.clientWidth;
      if (Math.abs(w - last) > 1) { setToolbarMoved([]); setToolbarMoreOpen(false); }
      last = w;
    });
    ro.observe(topRowEl);
    return () => ro.disconnect();
  }, [topRowEl]);

  return (
    <div ref={rootRef}>

    {/* Error + filters: always full width. NOTE: the pinned toolbar is
        position:sticky — it must stay a direct child of the component root,
        or its containing block shrinks to the toolbar and pinning is a no-op. */}
      {error && (
        <div className="p-3 mb-3 bg-[var(--red-bg)] text-[var(--red-text)] rounded-lg text-sm">{error}</div>
      )}

      {data && (
          /* -top-2/-top-4 cancels main's py-2/sm:py-4: a sticky child pins at
             the content edge, leaving that padding strip open for scrolling
             rows to show through under the nav. Rest layout is untouched — a
             sticky offset only applies once the box is stuck.

             Pinned by choice, but never while typing on a phone: the bar and
             the week strip together are a third of the screen, and the line
             you're writing needs to be visible more than they do. It scrolls
             away and comes back when you're done. */
          <div ref={setToolbarEl} data-plan-toolbar className={`relative ${pinned ? "sticky -top-2 sm:-top-4 z-30 pb-2 -mx-2 px-2 sm:-mx-4 sm:px-4 border-b" : ""}`} style={pinned ? { backgroundColor: "var(--bg)", borderColor: "var(--border)" } : undefined}>
          {isArchive && (
            <div className="px-3 py-1.5 bg-[var(--amber-bg)] text-[var(--amber-text)] rounded-lg text-xs font-medium flex items-center justify-center gap-2">
              {archiveUnlocked ? (
                <>
                  <span className="inline-flex items-center gap-1"><Icon name="edit" size={14} /> Archive — editing</span>
                  <button
                    onClick={async () => { await flushIfDirty(); setArchiveUnlocked(false); }}
                    className="underline underline-offset-2 opacity-70 hover:opacity-100 transition-opacity"
                    title="Save anything outstanding and put this week back to read only"
                  >
                    done
                  </button>
                </>
              ) : (
                <>
                  <span className="inline-flex items-center gap-1"><Icon name="vault" size={14} /> Archive — read only</span>
                  <button
                    onClick={() => setArchiveUnlocked(true)}
                    className="underline underline-offset-2 opacity-60 hover:opacity-100 transition-opacity"
                    title="Edit this finished week — take something out of it, or add a link. Read only again when you leave."
                  >
                    edit
                  </button>
                </>
              )}
            </div>
          )}
          {/* One row at every width: the week on the left, what is shown on
              the right (Nowspace visual guidelines, Plan top row). The row
              never wraps. Out of room, Tag and Filter fold to chips first,
              and then whatever still does not fit moves into a More menu at
              the end of the row. */}
          {/* On a phone at a large text size even that is not enough room
              for the week: below 20rem the « » steppers go (the week name
              still opens the picker), and below that the seven days scroll
              sideways rather than push the row off the screen. */}
          <div ref={setTopRowEl} className={`@container flex items-center flex-nowrap ${wide ? "gap-3" : "gap-1.5"}`}>
          <div className={`flex items-center text-sm min-w-0 ${wide ? "gap-2.5" : "gap-1"}`}>
            <div className={`flex items-center shrink-0 ${wide ? "gap-2" : "gap-0.5"}`}>
              <button aria-label="Previous week"
                onClick={() => navigateWeek(-1)}
                disabled={loading}
                className={`${wide ? "p-1" : "p-0.5"} @max-[20rem]:hidden rounded hover:bg-theme-tertiary text-theme-tertiary hover:text-theme disabled:opacity-30 transition-colors`}
                title="Previous week"
              >
                <Icon name="week-previous" size={16} />
              </button>
              <div className="relative plan-pop">
                <button
                  onClick={(e) => { e.stopPropagation(); if (weekPickerOpen) setWeekPickerOpen(false); else openWeekPicker(); }}
                  className="font-medium whitespace-nowrap px-1 -mx-1 rounded hover:bg-theme-tertiary transition-colors"
                  style={{ color: "var(--text)" }}
                  title="Pick a week — the calendar reaches back as far as the archive does"
                >
                {(() => {
                  // "Week 50" spells out a word the number already says.
                  // On a phone the row cannot afford it.
                  const name = (n: string | number) => (wide ? `Week ${n}` : `W${n}`);
                  const m = data.week_label.match(/wk(\d+)/i);
                  if (m) return name(m[1]);
                  if (!data.week_label) {
                    // ISO week number from current date + offset
                    const d = new Date();
                    d.setDate(d.getDate() + weekOffset * 7);
                    const tmp = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
                    tmp.setUTCDate(tmp.getUTCDate() + 4 - (tmp.getUTCDay() || 7));
                    const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
                    const wk = Math.ceil(((tmp.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
                    return name(wk);
                  }
                  return data.week_label;
                })()}
                </button>
                {weekPickerOpen && (
                  <WeekPicker
                    weekOffset={weekOffset}
                    selectedDayIdx={selectedDayIdx}
                    available={availableWeeks}
                    onPick={jumpToWeek}
                  />
                )}
              </div>
              {/* The date chip replaces the Today button: today's date,
                  always in the same place, so the row never changes width.
                  Solid when the view is on today, outlined when it is
                  anywhere else; either way a press goes back to today. */}
              {(() => {
                const now = new Date();
                const onToday = weekOffset === 0 && (viewMode === "day" ? selectedDayIdx === todayIdx : visibleDays.includes(todayIdx));
                const label = `Go to today, ${now.getDate()} ${now.toLocaleDateString(undefined, { month: "long" })}`;
                return (
                  <button
                    onClick={goToToday}
                    aria-label={label}
                    title={onToday ? "On today" : label}
                    aria-current={onToday ? "date" : undefined}
                    className={`num shrink-0 w-6 h-[22px] rounded-[5px] text-[11px] font-bold leading-none inline-flex items-center justify-center transition-colors ${
                      onToday ? "bg-[var(--accent)] text-on-accent" : "text-theme-secondary hover:text-theme"
                    }`}
                    style={onToday ? undefined : { boxShadow: "inset 0 0 0 1.5px var(--text-tertiary)" }}
                  >
                    {now.getDate()}
                  </button>
                );
              })()}
              <button aria-label="Next week"
                onClick={() => navigateWeek(1)}
                disabled={loading || weekOffset >= 1}
                className={`${wide ? "p-1" : "p-0.5"} @max-[20rem]:hidden rounded hover:bg-theme-tertiary text-theme-tertiary hover:text-theme disabled:opacity-30 transition-colors`}
                title="Next week"
              >
                <Icon name="week-next" size={16} />
              </button>
            </div>
            <span aria-hidden className={`w-px h-[22px] shrink-0 ${wide ? "" : "hidden"}`} style={{ backgroundColor: "var(--border-strong)" }} />
            {/* The week as seven round day buttons: the weekday's initial, a
                small dot underneath when it has open tasks (the count is in
                the tooltip, never a coloured number). In the Day view the
                selected day is solid accent and today, when it is not the
                one selected, carries an accent outline. In a multi-day view
                the days on screen sit in a bg-active band and today stays
                solid. A press opens that day; carried and bucket tasks can
                still be dropped on a day to file them there. */}
            {(() => {
              const dayStepper = viewMode === "day" || windowed;
              const multi = viewMode !== "day";
              return (
              /* overflow-x-auto clips vertically too, and at desktop height
                 the dots hang below the buttons: pb-1.5 gives them room to
                 show, -mb-1.5 keeps the row's height and centring as is. */
              <div ref={dayStrip} className={`flex items-center min-w-0 overflow-x-auto no-scrollbar ${wide ? "pb-1.5 -mb-1.5" : ""}`} role="group" aria-label="Days of the week">
                {data.days.map((d, i) => {
                  const isSelected = dayStepper && i === selectedDayIdx;
                  const isToday = weekOffset === 0 && i === todayIdx;
                  const band = multi && visibleDays.includes(i);
                  const solid = multi ? isToday : isSelected;
                  const todayRing = !multi && isToday && !isSelected;
                  const dayNum = Number(viewedDateISO(weekOffset, i).slice(8));
                  const dayName = DAY_LABELS[d.day] || d.day;
                  const open = d.tasks.filter((t) => !t.done && taskVisibleInMode(t.text)).length;
                  const ring = dayNavDropTarget === i ? "inset 0 0 0 2px var(--accent)"
                    : solid ? undefined
                    : todayRing ? "inset 0 0 0 1.5px var(--accent)"
                    : band ? undefined
                    : "inset 0 0 0 1px var(--border-strong)";
                  return (
                    <button
                      key={d.day}
                      aria-label={`${dayName} ${dayNum}, ${open} open task${open === 1 ? "" : "s"}${isToday ? ", today" : ""}`}
                      aria-current={isSelected && !multi ? "date" : undefined}
                      title={`${dayName} ${dayNum} · ${open} open task${open === 1 ? "" : "s"}${isToday ? " · today" : ""}${dayStepper ? "" : " — open this day"}`}
                      onClick={() => { if (dayStepper) goToDay(i); else { setSelectedDayIdx(i); setViewMode("day"); } }}
                        onDragOver={(e) => {
                          // Day buttons accept carry/bucket drops — carry to THAT day,
                          // regardless of which day is being viewed
                          const types = e.dataTransfer.types;
                          if (types.includes("carry-task") || types.includes("carry-group") || types.includes("bucket-task") || types.includes("daily-carry-task") || types.includes("daily-carry-day")) {
                            e.preventDefault();
                            e.stopPropagation();
                            setDayNavDropTarget(i);
                          }
                        }}
                        onDragLeave={() => setDayNavDropTarget((prev) => (prev === i ? null : prev))}
                        onDrop={(e) => {
                          setDayNavDropTarget(null);
                          e.stopPropagation();
                          if (e.dataTransfer.types.includes("carry-task")) {
                            try { const { carryIdx } = JSON.parse(e.dataTransfer.getData("carry-task")); pullFromCarry(carryIdx, i); return; } catch { /* ignore */ }
                          }
                          if (e.dataTransfer.types.includes("carry-group")) {
                            try { const { groupName } = JSON.parse(e.dataTransfer.getData("carry-group")); pullCarryGroup(groupName, i); return; } catch { /* ignore */ }
                          }
                          if (e.dataTransfer.types.includes("bucket-task")) {
                            try { const { bucketIdx } = JSON.parse(e.dataTransfer.getData("bucket-task")); pullFromBucket(bucketIdx, i); return; } catch { /* ignore */ }
                          }
                          if (e.dataTransfer.types.includes("daily-carry-task")) {
                            try { const { dayIdx: fromDay, taskIdx: fromTask } = JSON.parse(e.dataTransfer.getData("daily-carry-task")); moveTaskToDay(fromDay, fromTask, i); return; } catch { /* ignore */ }
                          }
                          if (e.dataTransfer.types.includes("daily-carry-day")) {
                            try { const { dayIdx: fromDay } = JSON.parse(e.dataTransfer.getData("daily-carry-day")); moveOpenTasksToDay(fromDay, i); return; } catch { /* ignore */ }
                          }
                        }}
                      className={`group/day relative flex items-center justify-center shrink-0 ${wide ? "w-7 h-7" : "w-[26px] h-11"} ${
                        band ? "bg-theme-active" : ""
                      } ${band && !visibleDays.includes(i - 1) ? "rounded-l-full" : ""} ${band && !visibleDays.includes(i + 1) ? "rounded-r-full" : ""}`}
                    >
                      <span
                        className={`relative w-6 h-6 rounded-full inline-flex items-center justify-center text-[11px] font-semibold leading-none transition-colors ${
                          solid ? "bg-[var(--accent)] text-on-accent"
                            : band ? "text-theme-active group-hover/day:bg-theme-active-solid"
                            : "text-theme-secondary group-hover/day:bg-theme-tertiary"
                        }`}
                        style={ring ? { boxShadow: ring } : undefined}
                      >
                        {DAY_SHORT[i].charAt(0)}
                        {open > 0 && (
                          <span aria-hidden className="absolute left-1/2 -translate-x-1/2 w-1 h-1 rounded-full"
                            style={{ bottom: -6, backgroundColor: "var(--text-tertiary)" }} />
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
              );
            })()}
          </div>
          {/* Then what is shown. One line, kept that way by giving up a
              cluster rather than a line — wrapping here moves everything
              under it on the very press you are making. */}
          {(() => {
            const items: { id: ToolbarId; node: React.ReactNode }[] = [
              { id: "goals", node: (<>
              {/* Goals. It used to be a full-width amber banner on a row of
                  its own, which is a lot of header for a line of text you
                  write on Monday and read on Friday. It is a chip on this
                  row now — the row is already held to one line — and the
                  panel opens underneath only when asked for. The count is
                  the part worth seeing at a glance; the goals themselves
                  are in the tooltip until you open it. */}
              {!readOnly && (
                <button
                  onClick={() => setGoalsExpanded(!goalsExpanded)}
                  className="shrink-0 inline-flex items-center gap-1 rounded-lg px-1.5 py-1"
                  style={{ border: "1px solid var(--amber-border)", backgroundColor: "var(--amber-bg)" }}
                  title={hasGoals
                    ? `${goalsAsList.length} goal${goalsAsList.length === 1 ? "" : "s"} this week — ${goalsAsList.join(" · ")}`
                    : "No goals set for this week"}
                  aria-expanded={goalsExpanded}
                >
                  <span className="inline-flex" style={{ color: "var(--amber-text)" }}><Icon name="goals" size={14} /></span>
                  <span className={CLUSTER_LABEL} style={{ color: "var(--amber-text)" }}>Goals</span>
                  <span className="text-[10px] opacity-80" style={{ color: "var(--amber-text)" }}>
                    {hasGoals ? goalsAsList.length : "—"}
                  </span>
                  <span className="inline-flex opacity-60" style={{ color: "var(--amber-text)" }}><Disclosure open={goalsExpanded} size={10} /></span>
                </button>
              )}
              </>) },
              { id: "tag", node: (<>
              {/* Context filter — toggleable chips, combine freely; only when contexts are configured.
                  Core three always show; custom contexts only when present in this week or selected. */}
              {ctxEnabled && (
                <Cluster kind="tag" label="Tag" open={openCluster === "tag"} onToggle={() => toggleCluster("tag")}
                  folded={isFolded("Tag")} onFold={(f) => setFolded("Tag", f)}
                  summary={ctxSel.length ? ctxSel.map((c) => c.charAt(0).toUpperCase() + c.slice(1)).join("+") : "All"}>
                  {allContextNames(ctxMap, ctxTags).filter((name) => {
                    if (["work", "volunteer", "personal"].includes(name)) return true;
                    if (ctxSel.includes(name)) return true;
                    return (data?.days || []).some((d) => d.tasks.some((t) => resolveContext(t.text, ctxMap, ctxTags) === name));
                  }).map((name) => {
                    const active = ctxSel.includes(name);
                    return (
                      <button
                        key={name}
                        onClick={() => toggleCtx(name)}
                        className={`px-2 py-0.5 rounded text-xs font-medium transition-colors ${active ? ctxChipClass(name) : "hover:opacity-80"}`}
                        style={!active ? { backgroundColor: "var(--bg-tertiary)", color: "var(--text-secondary)" } : undefined}
                        title={`${active ? "Hide" : "Show"} ${name} tasks${name === "work" ? " (Work also surfaces pinned exceptions)" : ""} — combine chips freely`}
                      >
                        {name.charAt(0).toUpperCase() + name.slice(1)}
                      </button>
                    );
                  })}
                  <button
                    onClick={() => setCtxSel([])}
                    className={`px-2 py-0.5 rounded text-xs font-medium transition-colors ${ctxSel.length === 0 ? "bg-theme-active text-theme-active font-semibold" : "hover:opacity-80"}`}
                    style={ctxSel.length !== 0 ? { backgroundColor: "var(--bg-tertiary)", color: "var(--text-secondary)" } : undefined}
                    title="Show every context"
                  >
                    All
                  </button>
                </Cluster>
              )}
              </>) },
              { id: "filter", node: (<>
              {/* Filter cluster: grouping, group dropdown, done visibility */}
              <Cluster kind="filter" label="Filter" open={openCluster === "filter"} onToggle={() => toggleCluster("filter")}
                  folded={isFolded("Filter")} onFold={(f) => setFolded("Filter", f)}
                summary={filterGroup || (groupView ? "Grouped" : "Flat")}>
              <button
                onClick={() => setGroupView(!groupView)}
                className={`px-2 py-0.5 rounded text-xs font-medium transition-colors ${
                  groupView ? "bg-theme-active text-theme-active" : "hover:opacity-80"
                }`}
                style={!groupView ? { backgroundColor: "var(--bg-tertiary)", color: "var(--text-secondary)" } : undefined}
                title={groupView ? "Switch to flat list" : "Group by prefix (e.g. Rotary:)"}
              >
                {groupView ? "Grouped" : "Group"}
              </button>

              {/* Group filter dropdown */}
              {allGroups.length > 0 && (
                <select
                  value={filterGroup || ""}
                  onChange={(e) => setFilterGroup(e.target.value || null)}
                  className="px-2 py-0.5 rounded text-xs font-medium bg-theme-tertiary text-theme-secondary border-0 cursor-pointer hover:bg-[var(--border-strong)] transition-colors"
                >
                  <option value="">All groups</option>
                  {allGroups.map((g) => (
                    <option key={g} value={g}>{g}</option>
                  ))}
                </select>
              )}

              {/* Show/hide completed */}
              {completedCount > 0 && (
                <button
                  onClick={() => setShowCompleted(!showCompleted)}
                  className={`px-2 py-0.5 rounded text-xs font-medium transition-colors ${
                    showCompleted ? "bg-theme-active text-theme-active" : "hover:opacity-80"
                  }`}
                  style={!showCompleted ? { backgroundColor: "var(--bg-tertiary)", color: "var(--text-secondary)" } : undefined}
                >
                  {showCompleted ? `Hide ${completedCount} done` : `Show ${completedCount} done`}
                </button>
              )}

              </Cluster>

              </>) },
              { id: "view", node: (<>
              {/* View: one chip showing the current view, which opens a short
                  menu (Nowspace visual guidelines: "View folds to one chip").
                  A menu rather than an inline cluster, so choosing a view
                  never reflows the row under the press. */}
              <div className="relative plan-pop shrink-0">
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); setViewMenuOpen((o) => !o); }}
                  aria-haspopup="menu"
                  aria-expanded={viewMenuOpen}
                  title="Change the view"
                  className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1"
                  style={{ border: "1px solid var(--border-strong)" }}
                >
                  <span className={CLUSTER_LABEL} style={{ color: "var(--text-tertiary)" }}>View</span>
                  <span className="text-xs font-semibold text-theme-active whitespace-nowrap">
                    {columns < VIEW_COLUMNS[viewMode]
                      ? `${VIEW_LABELS[viewMode]} · ${columns}`   // narrowed to fit the text size
                      : VIEW_LABELS[viewMode]}
                  </span>
                  <span className="inline-flex" style={{ color: "var(--text-tertiary)" }}><Disclosure open={viewMenuOpen} size={10} /></span>
                </button>
                {viewMenuOpen && (
                  <div role="menu" aria-label="View"
                    className="absolute right-0 top-full mt-1 z-40 min-w-[9rem] py-1 rounded-lg shadow-lg"
                    style={{ backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border-strong)" }}>
                    {(["day", "2day", "3day", "5day", "7day", "weekend"] as ViewMode[])
                      // A phone has no room for more than three columns.
                      .filter((mode) => wide || VIEW_COLUMNS[mode] <= 3)
                      .map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          role="menuitemradio"
                          aria-checked={viewMode === mode}
                          onClick={() => { setViewMode(mode); setViewMenuOpen(false); }}
                          className={`w-full flex items-center gap-2 px-3 text-left text-xs transition-colors hover:bg-theme-tertiary ${wide ? "py-1.5" : "min-h-[44px]"} ${
                            viewMode === mode ? "text-theme-active font-semibold" : "text-theme"
                          }`}
                        >
                          <span className="w-3 inline-flex">{viewMode === mode && <Icon name="saved" size={12} />}</span>
                          {VIEW_LABELS[mode]}
                        </button>
                      ))}
                  </div>
                )}
              </div>
              </>) },
              { id: "pin", node: (<>
              {/* Pin/unpin toggle */}
              <button
                onClick={() => { pinChosen.current = true; setPinFilters(!pinFilters); }}
                aria-label={pinFilters ? "Unpin toolbar" : "Pin toolbar"}
                aria-pressed={pinFilters}
                className={`ml-0.5 w-5 h-5 flex items-center justify-center rounded transition-colors ${
                  pinFilters ? "text-theme-active hover:text-theme-active" : "text-theme-tertiary hover:text-theme-secondary"
                }`}
                title={pinFilters ? "Unpin toolbar" : "Pin toolbar"}
              >
                <Icon name="pin" size={14} />
              </button>
              </>) },
            ];
            const shown = items.filter((it) => !toolbarMoved.includes(it.id));
            const moved = items.filter((it) => toolbarMoved.includes(it.id));
            return (
          <div ref={clusterRow} className={`flex gap-1 items-center flex-nowrap text-sm ${shown.length ? "flex-1 min-w-0" : "shrink-0"}`}>
            {shown.map((it) => (
              <React.Fragment key={it.id}>
                {/* Each part keeps its natural width, so a part that does
                    not fit shows as overflow rather than wrapping inside. */}
                <div className="flex items-center gap-1 shrink-0">{it.node}</div>
                {/* Goals sits by the week; everything after it to the right. */}
                {it.id === "goals" && <span aria-hidden className="flex-1 min-w-0" />}
              </React.Fragment>
            ))}
            {!shown.some((it) => it.id === "goals") && <span aria-hidden className="flex-1 min-w-0" />}
            {moved.length > 0 && (
              <div className="relative plan-pop shrink-0">
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); setToolbarMoreOpen((o) => !o); }}
                  aria-haspopup="true"
                  aria-expanded={toolbarMoreOpen}
                  aria-label={`More: ${moved.map((it) => TOOLBAR_LABEL[it.id]).join(", ")}`}
                  title={`More: ${moved.map((it) => TOOLBAR_LABEL[it.id]).join(", ")}`}
                  className="inline-flex items-center justify-center rounded-lg px-1.5 py-1 text-theme-secondary hover:text-theme transition-colors"
                  style={{ border: "1px solid var(--border-strong)" }}
                >
                  <Icon name="more" size={16} />
                </button>
                {toolbarMoreOpen && (
                  <div className="absolute right-0 top-full mt-1 z-40 w-max max-w-[calc(100vw-1rem)] p-2 rounded-lg shadow-lg flex flex-col items-end gap-2"
                    style={{ backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border-strong)" }}>
                    {moved.map((it) => (
                      <div key={it.id} className="flex flex-wrap items-center justify-end gap-1">{it.node}</div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
            );
          })()}
          </div>
          </div>
      )}

    {/* Tasks + side panels: flex layout */}
    <div className={`flex gap-0 items-start ${
      bucketOpen || carryForwardOpen || dailyCarryOpen || vaultBrowserOpen
        ? (sheetPeek ? "pb-16 md:pb-0" : "pb-[48vh] md:pb-0") : ""
    }`}>
    <div className={`space-y-3 pb-12 ${bucketOpen || carryForwardOpen || dailyCarryOpen || vaultBrowserOpen ? "flex-1 min-w-0" : "w-full"}`}>

      {data && (
        <>
          {/* Goals panel. The header that used to sit above this is now a
              chip on the toolbar row; this is what the chip opens. */}
          {!readOnly && goalsExpanded && (
            <div className="rounded-lg border transition-all" style={{ backgroundColor: "var(--amber-bg)", borderColor: "var(--amber-border)" }}>
              <div className="px-3 py-2 space-y-1.5">
                  {goalsEditing ? (
                    /* Editing mode — textarea */
                    <div className="space-y-1.5">
                      <textarea
                        autoFocus
                        value={goalsDraft}
                        onChange={(e) => setGoalsDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Escape") { setGoalsEditing(false); }
                          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { saveGoals(goalsDraft); }
                        }}
                        placeholder="One goal per line..."
                        className="w-full text-xs rounded-md px-2 py-1.5 resize-none focus:outline-none focus:ring-1 min-h-[60px]"
                        style={{ color: "var(--text)", backgroundColor: "var(--bg-secondary)", borderColor: "var(--amber-border)" }}
                        rows={Math.max(3, goalsDraft.split("\n").length + 1)}
                      />
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => saveGoals(goalsDraft)}
                          disabled={goalsSaving}
                          className="px-2 py-0.5 rounded text-xs font-medium bg-[var(--amber-text)] text-[var(--bg)] hover:opacity-90 disabled:opacity-50 transition-colors"
                        >
                          {goalsSaving ? "Saving…" : "Save"}
                        </button>
                        <button
                          onClick={() => setGoalsEditing(false)}
                          className="px-2 py-0.5 rounded text-xs font-medium transition-colors hover:opacity-80"
                          style={{ color: "var(--amber-text)" }}
                        >
                          Cancel
                        </button>
                        <span className="text-[10px] ml-auto opacity-60" style={{ color: "var(--amber-text)" }}>⌘+Enter to save</span>
                      </div>
                    </div>
                  ) : hasGoals ? (
                    /* Display mode — bullet list */
                    <div className="space-y-0.5">
                      {goalsAsList.map((g, i) => (
                        <div key={i} className="flex items-start gap-1.5 text-xs" style={{ color: "var(--amber-text)", opacity: 0.85 }}>
                          <span className="mt-0.5 text-[8px] opacity-60">●</span>
                          <span>{g}</span>
                        </div>
                      ))}
                      <button
                        onClick={(e) => { e.stopPropagation(); startEditingGoals(); }}
                        className="text-[10px] mt-1 transition-colors hover:opacity-100 opacity-60"
                        style={{ color: "var(--amber-text)" }}
                      >
                        Edit goals
                      </button>
                    </div>
                  ) : (
                    /* Empty state */
                    <div className="flex items-center gap-2 py-1">
                      <button
                        onClick={(e) => { e.stopPropagation(); startEditingGoals(); }}
                        className="px-2 py-0.5 rounded text-xs font-medium bg-[var(--amber-text)] text-[var(--bg)] hover:opacity-90 transition-colors"
                      >
                        Set goals
                      </button>
                      <button
                        onClick={(e) => { e.stopPropagation(); carryOverGoals(); }}
                        className="px-2 py-0.5 rounded text-xs font-medium transition-colors hover:opacity-80"
                        style={{ color: "var(--amber-text)", borderColor: "var(--amber-border)", border: "1px solid" }}
                      >
                        Carry over from last week
                      </button>
                    </div>
                  )}
                  {goalsSaved && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-medium text-theme-secondary"><Icon name="saved" size={12} className="text-[var(--accent)]" />Saved</span>
                  )}
              </div>
            </div>
          )}

          {/* Render the appropriate view */}
          {viewMode === "day" ? renderDayView() : renderGridView()}
        </>
      )}

      {!data && !loading && (
        <div className="py-12 text-center text-theme-tertiary">
          <p className="text-sm">Loading week plan...</p>
        </div>
      )}

      {/* Pomodoro start prompt */}
      {pomodoroPrompt && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--overlay)]" onClick={() => setPomodoroPrompt(null)}>
          <div className="rounded-xl shadow-xl p-5 space-y-3 max-w-xs" style={{ backgroundColor: "var(--card)" }} onClick={(e) => e.stopPropagation()}>
            <div className="text-center">
              <span className="inline-flex text-theme-active"><Icon name="focus" size={32} /></span>
              <p className="text-sm font-semibold mt-1" style={{ color: "var(--text)" }}>Focusing on this</p>
              <p className="text-xs mt-0.5 truncate" style={{ color: "var(--text-secondary)" }}>{pomodoroPrompt.taskText}</p>
            </div>
            {/* The curtain comes first, and without a timer. What stops you
                settling is usually the rest of the list, not the absence of a
                clock — and being made to pick 15 or 30 minutes to get the
                curtain is how you end up with neither. */}
            <button
              onClick={() => {
                setUltraFocus({ dayIdx: pomodoroPrompt.dayIdx, taskIdx: pomodoroPrompt.taskIdx, taskText: pomodoroPrompt.taskText });
                setPomodoroPrompt(null);
              }}
              className="w-full px-4 py-2 rounded-lg text-sm font-medium bg-[var(--accent)] text-on-accent hover:opacity-90 transition-colors"
              title="Cover every other task on the day. No clock — lift it whenever you like."
            >
              Ultra focus — cover the rest
            </button>
            <div className="text-center text-[10px] uppercase tracking-wide text-theme-tertiary">or give it a clock</div>
            <div className="flex gap-2 justify-center">
              <button
                onClick={() => startPomodoro(pomodoroPrompt.dayIdx, pomodoroPrompt.taskIdx, pomodoroPrompt.taskText, 15)}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-theme-tertiary text-theme rounded-lg text-sm font-medium hover:bg-[var(--border-strong)] transition-colors"
              >
                <Icon name="timer-start" size={16} /> 15 min
              </button>
              <button
                onClick={() => startPomodoro(pomodoroPrompt.dayIdx, pomodoroPrompt.taskIdx, pomodoroPrompt.taskText, 30)}
                className="inline-flex items-center gap-1.5 px-4 py-2 bg-theme-tertiary text-theme rounded-lg text-sm font-medium hover:bg-[var(--border-strong)] transition-colors"
              >
                <Icon name="timer-start" size={16} /> 30 min
              </button>
            </div>
            <button
              onClick={() => setPomodoroPrompt(null)}
              className="w-full text-xs text-theme-tertiary hover:text-theme-secondary transition-colors"
            >
              Skip — just focus
            </button>
          </div>
        </div>
      )}

      {/* Carry Forward Dialog - removed, now a side panel */}

      {/* The curtain's own way out. With a timer running this lives in the
          timer panel; without one there'd be no control at all — and a state
          you can't leave is worse than the distraction it covers. */}
      {ultraFocusActive && !pomodoro && (
        <button
          onClick={() => setUltraFocus(null)}
          className="fixed bottom-14 left-1/2 -translate-x-1/2 z-40 px-3 py-1.5 rounded-full shadow-lg text-xs font-medium bg-[var(--accent)] text-on-accent hover:opacity-90 transition-colors"
          title="Show the rest of the day again"
        >
          Ultra focus on — lift
        </button>
      )}

      {/* Floating pomodoro timer */}
      {pomodoro && (
        <div
          className="fixed z-40 rounded-2xl shadow-2xl border p-4 w-56"
          style={{
            backgroundColor: "var(--card)",
            borderColor: "var(--card-border)",
            // Bottom centre, where the ultra-focus pill sits — the two are the
            // same kind of thing and belong in the same place. It used to open
            // halfway down the left edge, which is over the task list on a
            // narrow window and nowhere near anything on a wide one. Dragging
            // it still pins it wherever you like, for the session.
            left: pomodoroPos ? `${pomodoroPos.x}px` : "50%",
            top: pomodoroPos ? `${pomodoroPos.y}px` : undefined,
            bottom: pomodoroPos ? undefined : "3.5rem",
            transform: pomodoroPos ? "none" : "translateX(-50%)",
          }}
        >
          {/* Drag handle */}
          <div
            className="flex justify-center mb-1 cursor-move select-none"
            title="Drag to move"
            onMouseDown={(e) => {
              e.preventDefault();
              const el = e.currentTarget.parentElement!;
              const rect = el.getBoundingClientRect();
              pomodoroDragRef.current = { startX: e.clientX, startY: e.clientY, origX: rect.left, origY: rect.top };
              const onMove = (ev: MouseEvent) => {
                if (!pomodoroDragRef.current) return;
                const dx = ev.clientX - pomodoroDragRef.current.startX;
                const dy = ev.clientY - pomodoroDragRef.current.startY;
                setPomodoroPos({
                  x: Math.max(0, Math.min(window.innerWidth - 224, pomodoroDragRef.current.origX + dx)),
                  y: Math.max(0, Math.min(window.innerHeight - 100, pomodoroDragRef.current.origY + dy)),
                });
              };
              const onUp = () => { pomodoroDragRef.current = null; window.removeEventListener("mousemove", onMove); window.removeEventListener("mouseup", onUp); };
              window.addEventListener("mousemove", onMove);
              window.addEventListener("mouseup", onUp);
            }}
          >
            <span className="text-theme-disabled text-xs tracking-widest">⋯⋯⋯</span>
          </div>
          {/* Tomato with timer */}
          <div className="flex flex-col items-center gap-1">
            {/* The tomato stays a tomato — the one emoji the re-skin keeps.
                It is the technique's own symbol, and its slow turn while the
                timer runs is there to make the timer inviting, not to hurry
                anyone. It is the face of the card at 80 px; the time under it
                is small, about the size of the task line. */}
            {pomodoro.state === "breakRunning" || pomodoro.state === "break" || pomodoro.state === "done" ? (
              <div className="select-none w-20 h-20 flex items-center justify-center text-theme-active" aria-hidden>
                <Icon name={pomodoro.state === "breakRunning" ? "pause" : "task-done"} size={48} />
              </div>
            ) : (
              <div className="select-none w-20 h-20 flex items-center justify-center text-[68px] leading-none" aria-hidden
                style={pomodoro.state === "running" ? { animation: "spin 8s linear infinite" } : undefined}>
                🍅
              </div>
            )}
            <div className={`text-sm num font-semibold tabular-nums ${
              pomodoro.state === "grace" ? "text-[var(--amber-text)]" :
              pomodoro.state === "breakRunning" ? "text-theme-active" :
              pomodoro.state === "break" || pomodoro.state === "done" ? "text-theme-active" :
              pomodoro.remaining < 60 ? "text-[var(--red-text)]" : "pomodoro-time"
            }`}>
              {pomodoro.state === "grace"
                ? formatTime(pomodoro.graceRemaining)
                : formatTime(pomodoro.remaining)}
            </div>
            {pomodoro.state === "grace" && (
              <span className="text-[10px] text-[var(--amber-text)] font-medium">Grace pause</span>
            )}
          </div>

          {/* Task name */}
          <p className="text-xs text-center mt-1 truncate" style={{ color: "var(--text-secondary)" }} title={pomodoro.taskText}>
            <Icon name="focus" size={12} /> {pomodoro.taskText}
          </p>

          {/* Ultra focus — redact every other task until this pomodoro ends */}
          <button
            onClick={() => setUltraFocus((uf) => uf ? null : { dayIdx: pomodoro.dayIdx, taskIdx: pomodoro.taskIdx, taskText: pomodoro.taskText })}
            className={`w-full mt-2 py-1.5 rounded-lg text-xs font-medium transition-colors ${
              ultraFocus ? "bg-theme-active-solid text-theme-active" : "bg-theme-tertiary text-theme-secondary hover:bg-[var(--border-strong)]"
            }`}
            title={ultraFocus ? "Lift the curtain" : "Cover every other task while you work on this one"}
          >
            {ultraFocus ? "Ultra focus on" : "Ultra focus"}
          </button>

          {/* Controls */}
          <div className="flex flex-col gap-1.5 mt-3">
            {/* Running state: grace + stop */}
            {pomodoro.state === "running" && (
              <>
                {canGrace && (
                  <div className="flex gap-1">
                    <button
                      onClick={() => startGrace(5)}
                      className="flex-1 py-1.5 bg-[var(--amber-bg)] text-[var(--amber-text)] rounded-lg text-xs font-medium hover:bg-[var(--amber-bg)] transition-colors"
                    >
                      Grace 5m
                    </button>
                    <button
                      onClick={() => startGrace(10)}
                      className="flex-1 py-1.5 bg-[var(--amber-bg)] text-[var(--amber-text)] rounded-lg text-xs font-medium hover:bg-[var(--amber-bg)] transition-colors"
                    >
                      Grace 10m
                    </button>
                  </div>
                )}
                <button
                  onClick={stopPomodoro}
                  className="w-full py-1.5 text-xs text-theme-tertiary hover:text-[var(--red-text)] transition-colors"
                >
                  Stop
                </button>
              </>
            )}

            {/* Grace state: just show waiting */}
            {pomodoro.state === "grace" && (
              <p className="text-[10px] text-[var(--amber-text)] text-center">Resuming after grace...</p>
            )}

            {/* Break suggestion */}
            {pomodoro.state === "break" && (
              <>
                <p className="text-xs text-theme-active font-medium text-center">Time's up! Well done.</p>
                <button
                  onClick={startBreak}
                  className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 bg-theme-tertiary text-theme rounded-lg text-xs font-medium hover:bg-[var(--border-strong)] transition-colors"
                >
                  <Icon name="pause" size={14} /> Take a 5 min break
                </button>
                <button
                  onClick={restartPomodoro}
                  className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 bg-theme-active text-theme-active rounded-lg text-xs font-medium hover:bg-theme-active-solid transition-colors"
                >
                  <Icon name="timer-start" size={14} /> Start another
                </button>
                <button
                  onClick={stopPomodoro}
                  className="w-full py-1 text-xs text-theme-tertiary hover:text-theme-secondary transition-colors"
                >
                  Finish
                </button>
              </>
            )}

            {/* Break running */}
            {pomodoro.state === "breakRunning" && (
              <p className="text-[10px] text-theme-active text-center">Enjoy your break...</p>
            )}

            {/* Done (after break) */}
            {pomodoro.state === "done" && (
              <>
                <p className="text-xs text-theme-active font-medium text-center">Break over! Ready?</p>
                <button
                  onClick={restartPomodoro}
                  className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 bg-theme-active text-theme-active rounded-lg text-xs font-medium hover:bg-theme-active-solid transition-colors"
                >
                  <Icon name="timer-start" size={14} /> Start another
                </button>
                <button
                  onClick={stopPomodoro}
                  className="w-full py-1 text-xs text-theme-tertiary hover:text-theme-secondary transition-colors"
                >
                  Finish
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* CSS for slow spin animation */}
      <style>{`
        @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
      `}</style>
    </div>

    {/* Bucket & Carry icons — above status bar, togglable */}
    {data && showBottomBar && (
      <div style={{ bottom: Math.max(32, footerH + 6) }} className={`bottom-tray fixed z-40 flex items-end gap-2 right-6 ${notesEditing ? "max-sm:hidden" : ""} ${
        vaultBrowserOpen ? "md:right-[max(21.5rem,calc(50vw-14.5rem))]"
          : (bucketOpen || carryForwardOpen || dailyCarryOpen) ? "md:right-[max(19.5rem,calc(50vw-16.5rem))]" : ""
      }`}>
        {/* Vault browser */}
        <div
          className={`relative cursor-pointer transition-all duration-200 hover:scale-105`}
          title="Vault Browser"
          onClick={() => {
            const opening = !vaultBrowserOpen;
            setVaultBrowserOpen(opening);
            if (opening) { setBucketOpen(false); setCarryForwardOpen(false); setDailyCarryOpen(false); }
          }}
        >
          <div className={`w-11 h-11 rounded-xl flex items-center justify-center text-lg shadow-md border-2 transition-colors ${
            vaultBrowserOpen ? "bg-theme-active-solid border-[var(--accent)] text-theme-active" : "bg-card border-theme-strong hover:border-[var(--accent)]/40 text-theme-secondary"
          }`}><Icon name="vault" size={20} /></div>
        </div>

        {/* Daily carry — open tasks from days before the planned day */}
        {weekOffset >= 0 && (
          <div
            className={`relative cursor-pointer transition-all duration-200 hover:scale-105`}
            title={dailyCarryCount > 0 ? `${dailyCarryCount} open tasks from earlier days` : "Carry forward — pull open tasks into the day you're planning"}
            onClick={() => {
              const opening = !dailyCarryOpen;
              setDailyCarryOpen(opening);
              if (opening) { setBucketOpen(false); setCarryForwardOpen(false); setVaultBrowserOpen(false); }
            }}
          >
            <div className={`w-11 h-11 rounded-xl flex items-center justify-center text-lg shadow-md border-2 transition-colors ${
              dailyCarryOpen ? "bg-theme-active-solid border-[var(--accent)] text-theme-active" : "bg-card border-theme-strong hover:border-[var(--accent)]/40 text-theme-secondary"
            }`}><Icon name="carry-over" size={20} /></div>
            <span className={`absolute -top-1 -right-1 text-[9px] font-bold rounded-full w-4 h-4 flex items-center justify-center ${dailyCarryCount > 0 ? "bg-[var(--accent)] text-on-accent" : "bg-[var(--border-strong)] text-theme-secondary"}`}>
              {dailyCarryCount > 99 ? "99+" : dailyCarryCount}
            </span>
          </div>
        )}

        {/* Weekly carry forward — only on current week, only when today or a later day is visible */}
        {/* Available anywhere in the current week — in day view the visible day
            is often a past day being reviewed, and carrying must still work. */}
        {weekOffset === 0 && carryTasks.filter((t) => taskVisibleInMode(t.text)).length > 0 && (
          <div
            className={`relative cursor-pointer transition-all duration-200 ${carryHighlight ? "scale-110" : "hover:scale-105"}`}
            title={`Carry forward (${carryTasks.filter((t) => taskVisibleInMode(t.text)).length} tasks)`}
            onClick={() => {
              if (carryForwardOpen) { setCarryForwardOpen(false); }
              else { setBucketOpen(false); setCarryForwardOpen(true); setDailyCarryOpen(false); setVaultBrowserOpen(false); }
            }}
          >
            <div className={`w-11 h-11 rounded-xl flex items-center justify-center text-lg shadow-md border-2 transition-colors ${
              carryForwardOpen ? "bg-theme-active-solid border-[var(--accent)] text-theme-active" : carryHighlight ? "bg-theme-active border-[var(--accent)] text-theme-active" : "bg-card border-theme-strong hover:border-[var(--accent)]/40 text-theme-secondary"
            }`}><Icon name="carry-over" size={20} /></div>
            <span className="absolute -top-1 -right-1 bg-[var(--accent)] text-on-accent text-[9px] font-bold rounded-full w-4 h-4 flex items-center justify-center">
              {(() => { const n = carryTasks.filter((t) => taskVisibleInMode(t.text)).length; return n > 99 ? "99+" : n; })()}
            </span>
          </div>
        )}

        {/* Bucket */}
        {!isArchive && (
          <div
            className={`relative cursor-pointer transition-all duration-200 ${bucketHighlight ? "scale-110" : "hover:scale-105"}`}
            title={`Bucket (${bucketCount})`}
            onClick={() => { const opening = !bucketOpen; setBucketOpen(opening); if (opening) { refreshBucket(); setCarryForwardOpen(false); setDailyCarryOpen(false); setVaultBrowserOpen(false); } }}
            onDragOver={(e) => {
              if (dragRef.current || dragGroupRef.current || carryDragRef.current || carryGroupDragRef.current || e.dataTransfer.types.includes("carry-task") || e.dataTransfer.types.includes("carry-group")) {
                e.preventDefault(); setBucketHighlight(true);
              }
            }}
            onDragLeave={() => setBucketHighlight(false)}
            onDrop={(e) => {
              e.preventDefault(); e.stopPropagation(); setBucketHighlight(false);
              if (e.dataTransfer.types.includes("carry-task")) {
                try { const { carryIdx } = JSON.parse(e.dataTransfer.getData("carry-task")); carrySingleToBucket(carryIdx); } catch { /* ignore */ }
                return;
              }
              if (e.dataTransfer.types.includes("carry-group")) {
                try {
                  const { groupName } = JSON.parse(e.dataTransfer.getData("carry-group"));
                  const groupTasks = carryTasks.filter((t) => parseGroup(t.text).group === groupName);
                  if (groupTasks.length > 0) {
                    (async () => {
                      await writeBucketTasks((current) => [...current.tasks, ...groupTasks.map((t) => ({ text: t.text, priority: t.priority || "C", focused: t.focused, waiting: t.waiting, subtasks: t.subtasks }))]);
                      refreshBucket(); window.dispatchEvent(new CustomEvent("bucket-changed"));
                      setCarryTasks((prev) => prev.filter((t) => parseGroup(t.text).group !== groupName));
                    })().catch(() => {});
                  }
                } catch { /* ignore */ }
                return;
              }
              if (dragGroupRef.current) {
                sendGroupToBucket(dragGroupRef.current.fromDay, dragGroupRef.current.groupName);
                dragGroupRef.current = null; dragRef.current = null;
              } else if (dragRef.current) {
                sendToBucket(dragRef.current.fromDay, dragRef.current.fromIdx);
                dragRef.current = null; dragGroupRef.current = null;
              } else {
                try { const d = JSON.parse(e.dataTransfer.getData("text/plain")); if (typeof d.dayIdx === "number" && typeof d.taskIdx === "number") sendToBucket(d.dayIdx, d.taskIdx); } catch { /* ignore */ }
              }
            }}
          >
            <div className={`w-11 h-11 rounded-xl flex items-center justify-center text-lg shadow-md border-2 transition-colors ${
              bucketOpen ? "bg-theme-active-solid border-[var(--accent)] text-theme-active" : bucketHighlight ? "bg-theme-active border-[var(--accent)] text-theme-active" : "bg-card border-theme-strong hover:border-[var(--accent)]/40 text-theme-secondary"
            }`}><Icon name="bucket" size={20} /></div>
            {bucketCount > 0 && (
              <span className="absolute -top-1 -right-1 bg-[var(--accent)] text-on-accent text-[9px] font-bold rounded-full w-4 h-4 flex items-center justify-center">
                {bucketCount > 99 ? "99+" : bucketCount}
              </span>
            )}
          </div>
        )}
      </div>
    )}

    {/* Status bar — always at very bottom */}
    {data && (
      /* Always present: this bar carries the 🪣 toggle that brings the
         floating buttons back, so hiding it leaves no way to reach the
         vault panel — or anything else out there — while writing. */
      <div ref={setFooterEl} className="fixed bottom-0 left-0 right-0 z-40 backdrop-blur border-t px-2 sm:px-4 py-1" style={{ backgroundColor: "color-mix(in srgb, var(--bg) 95%, transparent)", borderColor: "var(--border)" }}>
        {/* flex-wrap: on phones the running-timer pill drops to its own row
            instead of pushing the stop button off the right edge */}
        <div className="max-w-6xl mx-auto flex flex-wrap items-center gap-x-1.5 sm:gap-x-2 gap-y-1">
          {!readOnly && (
            <button
              onClick={() => {
                if (autoSavePaused) { saveWeek(); setAutoSavePaused(false); }
                else { setAutoSavePaused(true); }
              }}
              disabled={saving}
              className={`px-2 py-0.5 rounded text-[10px] font-medium transition-colors ${
                saved ? "bg-theme-active text-theme-active"
                  : autoSavePaused ? "bg-[var(--amber-bg)] text-[var(--amber-text)]"
                  : dirty ? "bg-theme-active text-theme-active"
                  : ""
              }`}
              style={!(saved || autoSavePaused || dirty) ? { backgroundColor: "var(--bg-secondary)", color: "var(--text-tertiary)" } : undefined}
            >
              {saved ? <span className="inline-flex items-center gap-1"><Icon name="saved" size={12} />{isOffline() ? "On this device" : "Saved"}</span> : saving ? "Saving…" : autoSavePaused ? <span className="inline-flex items-center gap-1"><Icon name="pause" size={12} />Paused</span> : dirty ? "Saving…" : "Auto-save"}
            </button>
          )}
          {!readOnly && (
            <div className="flex items-center gap-0.5">
              <button onClick={performUndo} disabled={undoStack.current.length === 0}
                className="inline-flex px-1 py-0.5 rounded text-theme-tertiary hover:text-theme hover:bg-theme-tertiary disabled:opacity-20 transition-colors"
                aria-label="Undo"
                title={`Undo (${undoStack.current.length}) — Ctrl+Z`}><Icon name="undo" size={14} /></button>
              <button onClick={performRedo} disabled={redoStack.current.length === 0}
                className="inline-flex px-1 py-0.5 rounded text-theme-tertiary hover:text-theme hover:bg-theme-tertiary disabled:opacity-20 transition-colors"
                aria-label="Redo"
                title="Redo — Ctrl+Shift+Z"><Icon name="redo" size={14} /></button>
            </div>
          )}
          <button onClick={() => fetchWeek()} disabled={loading}
            className="px-2 py-0.5 rounded text-[10px] font-medium hover:opacity-80 disabled:opacity-50 transition-colors"
            style={{ backgroundColor: "var(--bg-secondary)", color: "var(--text-tertiary)" }}>
            {loading ? "Loading…" : "Refresh"}
          </button>
          {externalChange && (
            <div className="flex items-center gap-1.5 text-[10px] text-theme-active">
              <span className="inline-flex items-center gap-1"><Icon name="notes" size={12} /> File changed</span>
              <button onClick={async () => {
                try { setWeekCompare(await api.getWeekPlan(dataOffsetRef.current)); } catch { /* ignore */ }
              }} className="font-semibold underline">Compare</button>
              <button onClick={forceSaveWeek} className="font-semibold underline" title="Overwrite the disk with what you see here">Keep mine</button>
              <button onClick={() => { setWeekCompare(null); fetchWeek(); window.dispatchEvent(new CustomEvent("week-external-reload")); }} className="font-semibold underline">Reload</button>
              <button onClick={() => setExternalChange(false)} className="inline-flex text-theme-active" aria-label="Dismiss" title="Dismiss"><Icon name="close" size={12} /></button>
            </div>
          )}
          {runningTime && (() => {
            const [sh, sm] = runningTime.start.split(":").map(Number);
            const now = new Date();
            const elapsed = Math.max(0, now.getHours() * 60 + now.getMinutes() - (sh * 60 + sm));
            const shiftStart = (delta: number) => {
              const t = Math.max(0, sh * 60 + sm + delta);
              return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
            };
            return (
              <div className="relative flex items-center gap-1">
                <button
                  onClick={() => { setTimeAdjustVal(runningTime.start); setTimeAdjustText(runningTime.text); setTimeAdjustOpen(!timeAdjustOpen); }}
                  className="px-2 py-0.5 rounded text-[10px] font-medium bg-theme-active text-theme-active hover:bg-theme-active-solid max-w-[9rem] sm:max-w-[16rem] truncate"
                  title={`Tracking since ${runningTime.start} — click to adjust the start time or description`}
                >
                  <Icon name="time" size={12} className="mr-0.5 -mt-px" />{Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, "0")} · {runningTime.text}
                </button>
                <button onClick={stopTracking} className="inline-flex items-center px-1.5 py-0.5 rounded bg-theme-tertiary text-theme-secondary hover:text-theme" title="Stop tracking" aria-label="Stop tracking"><Icon name="timer-stop" size={12} /></button>
                {timeAdjustOpen && (
                  <div className="absolute bottom-7 left-0 z-50 rounded-lg shadow-xl border p-2 flex flex-col gap-1.5"
                    style={{ backgroundColor: "var(--card)", borderColor: "var(--card-border)" }}>
                    <input value={timeAdjustText} onChange={(e) => setTimeAdjustText(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Enter") adjustTracking({ start: timeAdjustVal, text: timeAdjustText.trim() || undefined }); if (e.key === "Escape") setTimeAdjustOpen(false); }}
                      placeholder="description"
                      title="Edit what this time entry is about"
                      className="w-64 max-w-[70vw] px-1.5 py-0.5 rounded text-[10px] border" style={{ backgroundColor: "var(--bg)", color: "var(--text)", borderColor: "var(--border)" }} />
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px]" style={{ color: "var(--text-secondary)" }}>started</span>
                      <input value={timeAdjustVal} onChange={(e) => setTimeAdjustVal(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter") adjustTracking({ start: timeAdjustVal, text: timeAdjustText.trim() || undefined }); if (e.key === "Escape") setTimeAdjustOpen(false); }}
                        className="w-14 px-1 py-0.5 rounded text-[10px] num border" style={{ backgroundColor: "var(--bg)", color: "var(--text)", borderColor: "var(--border)" }} />
                      {[-5, -15, -30].map((d) => (
                        <button key={d} onClick={() => { setTimeAdjustVal(shiftStart(d)); adjustTracking({ start: shiftStart(d), text: timeAdjustText.trim() || undefined }); }}
                          className="px-1.5 py-0.5 rounded text-[10px] bg-theme-tertiary text-theme-secondary hover:bg-[var(--border-strong)]">{d}m</button>
                      ))}
                      <button onClick={() => adjustTracking({ start: timeAdjustVal, text: timeAdjustText.trim() || undefined })} className="px-1.5 py-0.5 rounded text-[10px] bg-[var(--accent)] text-on-accent">Set</button>
                    </div>
                  </div>
                )}
              </div>
            );
          })()}
          <button
            onClick={() => setShowBottomBar(!showBottomBar)}
            className={`ml-auto px-2 py-0.5 rounded text-[10px] font-medium transition-colors ${
              showBottomBar ? "bg-theme-tertiary text-theme-tertiary hover:bg-[var(--border-strong)]" : "bg-theme-active text-theme-active hover:bg-theme-active"
            }`}
            title={showBottomBar ? "Hide toolbar" : "Show toolbar"}
          >
            <span className="inline-flex items-center gap-0.5"><Icon name="bucket" size={12} /><Icon name="disclosure" size={10} style={showBottomBar ? undefined : { transform: "rotate(180deg)" }} /></span>
          </button>
        </div>
      </div>
    )}

    {/* Conflict compare — your unsaved week vs. what's on disk. Rendered
        outside the status bar: its backdrop-blur creates a containing
        block that would trap this fixed-position sheet. */}
    {weekCompare && data && (
      <div className="fixed bottom-14 left-2 right-2 z-50 max-w-xl mx-auto rounded-lg shadow-xl border p-3 text-xs space-y-2 max-h-[55vh] overflow-y-auto"
        style={{ backgroundColor: "var(--card)", borderColor: "var(--border-strong)" }}>
        <div className="flex items-center justify-between">
          <span className="font-semibold" style={{ color: "var(--text)" }}>Yours vs. the file on disk</span>
          <button onClick={() => setWeekCompare(null)} className="inline-flex text-theme-tertiary hover:text-theme-secondary" aria-label="Close" title="Close"><Icon name="close" size={14} /></button>
        </div>
        {(() => {
          const fmt = (t: Task) => [
            `${t.done ? "✓ " : ""}${t.priority || "C"}: ${t.waiting ? "WAIT: " : ""}${t.text}${t.focused ? " (focus)" : ""}`,
            ...(t.subtasks || []).map((s) => `${s.done ? "✓ " : ""}${s.text}`),
          ].join(" · ");
          const rows: { day: string; mine: string[]; disk: string[] }[] = [];
          const n = Math.max(data.days.length, weekCompare.days.length);
          for (let i = 0; i < n; i++) {
            const mineL = (data.days[i]?.tasks || []).map(fmt);
            const diskL = (weekCompare.days[i]?.tasks || []).map(fmt);
            const mineSet = new Set(mineL), diskSet = new Set(diskL);
            const mine = mineL.filter((l) => !diskSet.has(l));
            const disk = diskL.filter((l) => !mineSet.has(l));
            const dayKey = data.days[i]?.day || weekCompare.days[i]?.day || "";
            if (mine.length || disk.length) rows.push({ day: DAY_LABELS[dayKey] || dayKey, mine, disk });
          }
          return rows.length === 0 ? (
            <p style={{ color: "var(--text-secondary)" }}>
              Both have the same tasks; at most their order differs.
              Keeping yours is safe.
            </p>
          ) : rows.map((r) => (
            <div key={r.day}>
              <p className="font-medium" style={{ color: "var(--text)" }}>{r.day}</p>
              {r.mine.map((l, i) => <p key={`m${i}`} className="text-theme-active truncate">＋ mine: {l}</p>)}
              {r.disk.map((l, i) => <p key={`d${i}`} className="text-theme-active truncate">◦ disk: {l}</p>)}
            </div>
          ));
        })()}
        <div className="flex gap-2 pt-1">
          <button onClick={forceSaveWeek}
            className="px-2 py-1 rounded bg-[var(--accent)] text-on-accent text-[10px] font-medium hover:opacity-90">
            Keep mine — overwrite disk
          </button>
          <button onClick={() => { setWeekCompare(null); setExternalChange(false); fetchWeek(); window.dispatchEvent(new CustomEvent("week-external-reload")); }}
            className="px-2 py-1 rounded text-[10px] font-medium" style={{ backgroundColor: "var(--bg-tertiary)", color: "var(--text-secondary)" }}>
            Take disk — discard mine
          </button>
        </div>
      </div>
    )}

    {/* Bucket side panel */}
    {bucketOpen && (
      <div className={sheetClass("md:w-72")} style={{ borderColor: "var(--border-strong)", backgroundColor: "var(--bg-secondary)" }}>
        <SheetGrip />
        <div className="p-3 border-b flex items-center justify-between" style={{ borderColor: "var(--border-strong)" }}>
          <h3 className="text-sm font-semibold" style={{ color: "var(--text)" }}><span className="inline-flex items-center gap-1.5"><Icon name="bucket" size={16} />Bucket ({bucketTasks.length})</span></h3>
          <button onClick={() => setBucketOpen(false)} className="text-theme-tertiary hover:text-theme-secondary text-lg"><Icon name="close" size={16} /></button>
        </div>
        <div className="px-2 pt-2">
          <input
            ref={bucketQuickAddRef}
            defaultValue=""
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              const v = (bucketQuickAddRef.current?.value || "").trim();
              if (v) { addToBucket(v); if (bucketQuickAddRef.current) bucketQuickAddRef.current.value = ""; }
            }}
            placeholder={'Add — "Group: task"'}
            className="w-full text-xs px-2 py-1 rounded outline-none focus:ring-1 focus:ring-[var(--accent)]"
            style={{ background: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)" }}
          />
        </div>
        {/* Horizon lens — same n/nw/m vocabulary as the Bucket tab, opening
            on "n". Counts sit on the chips so what's parked further out
            stays visible without switching. */}
        <div className="px-2 pt-1.5 flex flex-wrap gap-1">
          {([["n", "n", "this week"], ["nw", "nw", "next week"], ["m", "m", "next month"], ["none", "–", "no horizon set"], ["", "all", "every horizon"]] as const).map(([hz, lbl, tip]) => (
            <button
              key={hz || "all"}
              onClick={() => setBucketHz(hz)}
              title={tip}
              className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${hz ? "num" : ""} ${bucketHz === hz ? "bg-theme-active text-theme-active" : ""}`}
              style={bucketHz !== hz ? { background: "var(--bg-tertiary)", color: "var(--text-secondary)" } : undefined}
            >
              {lbl} <span className="opacity-60">{bucketHzCounts[hz] || 0}</span>
            </button>
          ))}
        </div>
        <div className="p-2 space-y-0.5">
          {bucketTasks.length === 0 && (
            <p className="text-xs text-theme-tertiary text-center py-4">Empty — drag tasks here to defer</p>
          )}
          {(() => {
            // Build grouped sections for bucket panel — coalesce by group name.
            // Only Ready items are offered here: this panel schedules, and the
            // Bucket–Timing contract is that nothing unbound is schedulable.
            type BucketSection = { name: string; items: { task: import("../api").BucketTask; idx: number; label: string }[] };
            const byGroup = new Map<string, BucketSection>();
            let unboundCount = 0;
            bucketTasks.forEach((task, idx) => {
              if (!taskVisibleInMode(task.text)) return;
              // The Bucket–Timing contract only exists while the funnel is
              // on; in Basic every bucket item is schedulable, so the sheet
              // would otherwise be permanently empty.
              if (funnelOn && (task.stage || "captured") !== "ready") { unboundCount++; return; }
              // Horizon lens — filters what's listed, never what's schedulable.
              // A recurring copy's due date counts as its horizon.
              if (bucketHz && (task.horizon || dueHorizon(task.due_date) || "none") !== bucketHz) return;
              const { group, label } = parseGroup(stripBucketMeta(stripCtxTokens(task.text)));
              let section = byGroup.get(group);
              if (!section) {
                section = { name: group, items: [] };
                byGroup.set(group, section);
              }
              section.items.push({ task, idx, label });
            });
            const sections = [...byGroup.values()];

            const toggleBucketGroup = (name: string) => {
              setBucketCollapsedGroups((prev) => {
                const next = new Set(prev);
                if (next.has(name)) next.delete(name); else next.add(name);
                return next;
              });
            };

            const renderBucketItem = (task: import("../api").BucketTask, idx: number, label: string) => {
              return (
              <div
                key={idx}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData("bucket-task", JSON.stringify({ bucketIdx: idx }));
                  e.dataTransfer.effectAllowed = "move";
                  bucketDragRef.current = { bucketIdx: idx };
                }}
                onDragEnd={() => { bucketDragRef.current = null; }}
                className="flex items-center gap-1.5 py-1 px-2 rounded hover:bg-card text-xs group/bt transition-colors cursor-grab active:cursor-grabbing"
              >
                {/* Badge opens the same picker as the Planning and Bucket
                    tabs: priority, horizon (n/nw/m), or file into a weekday */}
                <span className="plan-pop relative shrink-0">
                  <button
                    onClick={(e) => { e.stopPropagation(); setPanelPrioMenu(panelPrioMenu === idx ? null : idx); }}
                    className={`px-1 rounded text-[10px] font-bold cursor-pointer hover:opacity-70 ${task.priority ? PRIORITY_BADGE[task.priority] || PRIORITY_BADGE.C : "text-theme-tertiary"}`}
                    style={!task.priority ? { border: "1px solid var(--border)" } : undefined}
                    title="Priority, horizon (n / nw / m), or pick a weekday"
                  >
                    {/* A recurring copy carries its horizon in its due date
                        rather than an n/nw/m token, and the lens above
                        already counts it that way — so show the same thing
                        here, or the badge disagrees with the chip that
                        listed it. */}
                    {(task.horizon || dueHorizon(task.due_date) || "") + (task.priority || "-")}
                  </button>
                  {panelPrioMenu === idx && (
                    <div className="absolute left-0 top-full mt-0.5 z-30 rounded shadow-md p-1 space-y-1" style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}>
                      <div className="flex gap-0.5">
                        {PRIORITIES.filter((p) => p !== task.priority).map((p) => (
                          <button key={p} onClick={(e) => { e.stopPropagation(); panelUpdateBucketTask(idx, { priority: p }); }}
                            className={`px-1 py-0 rounded text-[10px] font-bold ${PRIORITY_BADGE[p]}`}>
                            {p}
                          </button>
                        ))}
                        {task.priority && (
                          <button onClick={(e) => { e.stopPropagation(); panelUpdateBucketTask(idx, { priority: "" }); }}
                            className="px-1 py-0 rounded text-[10px] font-bold text-theme-tertiary" style={{ border: "1px solid var(--border)" }}>
                            -
                          </button>
                        )}
                      </div>
                      <div className="flex gap-0.5">
                        {([["n", "this week"], ["nw", "next week"], ["m", "next month"]] as const).map(([h, name]) => (
                          <button key={h}
                            onClick={(e) => {
                              e.stopPropagation();
                              // clearing vs setting; setting a horizon implies at least C
                              const clearing = task.horizon === h;
                              panelUpdateBucketTask(idx, { horizon: clearing ? "" : h, priority: clearing ? task.priority : (task.priority || "C") });
                            }}
                            title={name}
                            className={`px-1 py-0 rounded text-[10px] num ${task.horizon === h ? "bg-theme-active text-theme-active font-bold" : "text-theme-secondary"}`}
                            style={task.horizon !== h ? { border: "1px solid var(--border)" } : undefined}>
                            {h}
                          </button>
                        ))}
                      </div>
                      <div className="flex gap-0.5 pt-0.5" style={{ borderTop: "1px solid var(--border)" }}>
                        {DAY_SHORT.map((d, di) => (
                          <button key={d} onClick={(e) => { e.stopPropagation(); setPanelPrioMenu(null); pullFromBucket(idx, di); }}
                            title={`Move into ${d} (leaves the bucket)`}
                            className="px-1 py-0 rounded text-[10px] hover:bg-theme-active hover:text-theme-active"
                            style={{ color: "var(--text-secondary)" }}>
                            {d.slice(0, 2)}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </span>
                {/* ↻ recurring designation — quiet, with the copy's date */}
                {task.recurrence_id && (
                  <span className="shrink-0 inline-flex items-center gap-0.5 text-[8px] px-1 rounded"
                    style={{ background: "var(--bg-tertiary)", color: "var(--text-tertiary)" }}
                    title="A recurring task — one copy at a time; misses go to the schedule, never to you">
                    <Icon name="repeat" size={10} />{task.due_date ? ` ${new Date(`${task.due_date}T00:00:00`).toLocaleDateString(undefined, { day: "numeric", month: "short" })}` : ""}
                  </span>
                )}
                {/* No "from" in the tooltip: this is a bucket item, which
                    came from the bucket. from_day belongs to carry-forward
                    tasks — copied across, it rendered "— from undefined". */}
                <span className={`flex-1 truncate ${task.focused ? "font-bold" : ""}`} style={{ color: "var(--text)" }}
                  title={label}>
                  {task.waiting && <span className="mr-1 inline-flex align-middle text-theme-active" title="Waiting" aria-label="Waiting"><Icon name="waiting" size={12} /></span>}
                  {label}
                </span>
                <button
                  onClick={() => pullFromBucket(idx, carryTargetIdx)}
                  className="text-[10px] text-theme-active hover:text-theme-active opacity-100 md:opacity-0 md:group-hover/bt:opacity-100 shrink-0 transition-opacity"
                  title={`Add to ${carryTargetLabel} (drag also works)`}
                >
                  → {carryTargetLabel}
                </button>
              </div>
              );
            };

            const unboundNote = unboundCount > 0 ? (
              <p key="unbound-note" className="text-[10px] text-center py-1.5 px-2" style={{ color: "var(--text-tertiary)" }}>
                +{unboundCount} unbound (captured / shaping / dormant) — only
                Ready items can be scheduled; bind them in the Bucket tab.
              </p>
            ) : null;

            // Nothing in this lens, but Ready work sits under another one —
            // say so rather than looking like an empty bucket
            if (sections.length === 0 && bucketHz && (bucketHzCounts[""] || 0) > 0) {
              return [
                <p key="empty-lens" className="text-xs text-center py-4" style={{ color: "var(--text-tertiary)" }}>
                  Nothing in <span className="num">{bucketHz === "none" ? "–" : bucketHz}</span> — {bucketHzCounts[""]} Ready {bucketHzCounts[""] === 1 ? "item" : "items"} under other horizons
                </p>,
                unboundNote,
              ];
            }

            return [...sections.map((section, si) => {
              // If only one section and ungrouped, show tasks directly (no header)
              if (!section.name && sections.length === 1) {
                return section.items.map(({ task, idx, label }) => renderBucketItem(task, idx, label));
              }
              const displayName = section.name || "Un-grouped";
              const isExpanded = !bucketCollapsedGroups.has(section.name);
              return (
                <div key={`bg-${si}-${displayName}`} className="mb-0.5">
                  <button
                    onClick={() => toggleBucketGroup(section.name)}
                    className="w-full flex items-center gap-1 py-1 px-2 text-xs font-medium text-theme-secondary hover:text-theme hover:bg-card rounded transition-colors"
                  >
                    <Disclosure open={isExpanded} size={10} />
                    <span>{displayName}</span>
                    <span className="text-[10px] text-theme-tertiary">({section.items.length})</span>
                  </button>
                  {isExpanded && (
                    <div className="ml-3 border-l border-theme-strong pl-1">
                      {section.items.map(({ task, idx, label }) => renderBucketItem(task, idx, label))}
                      {bucketAddingGroup === section.name ? (
                        <input
                          autoFocus
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              const v = (e.target as HTMLInputElement).value.trim();
                              if (v) addToBucket(v, section.name || undefined);
                              setBucketAddingGroup(null);
                            }
                            if (e.key === "Escape") setBucketAddingGroup(null);
                          }}
                          onBlur={() => setBucketAddingGroup(null)}
                          placeholder={`Add to ${displayName}...`}
                          className="w-full text-xs px-2 py-1 my-0.5 rounded outline-none focus:ring-1 focus:ring-[var(--accent)]"
                          style={{ background: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)" }}
                        />
                      ) : (
                        <button
                          onClick={() => setBucketAddingGroup(section.name)}
                          className="text-[10px] text-theme-tertiary hover:text-theme-active py-0.5 px-2"
                        >
                          + add
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            }), unboundNote];
          })()}
        </div>
      </div>
    )}
    {/* Carry Forward side panel (right, matching bucket style) */}
    {carryForwardOpen && (
      <div className={sheetClass("md:w-72")} style={{ borderColor: "var(--border-strong)", backgroundColor: "var(--bg-secondary)" }}>
        <SheetGrip />
        <div className="p-3 border-b flex items-center justify-between" style={{ borderColor: "var(--border-strong)" }}>
          <div>
            <h3 className="text-sm font-semibold" style={{ color: "var(--text)" }}><span className="inline-flex items-center gap-1.5"><Icon name="carry-over" size={16} />Carry forward ({carryTasks.filter((t) => taskVisibleInMode(t.text)).length})</span></h3>
            <p className="text-[10px] text-theme-secondary">From week {carryLabel.replace(/^\d{4}-wk0?/, "")}</p>
          </div>
          <button onClick={() => setCarryForwardOpen(false)} className="text-theme-tertiary hover:text-theme-secondary text-lg"><Icon name="close" size={16} /></button>
        </div>
        <div className="p-2 space-y-0.5">
          {carryTasks.length === 0 && (
            <p className="text-xs text-theme-tertiary text-center py-4">No tasks to carry forward</p>
          )}
          {(() => {
            // Build grouped sections matching bucket style
            const sections: { name: string; items: { task: typeof carryTasks[0]; idx: number; label: string }[] }[] = [];
            carryTasks.forEach((task, idx) => {
              if (!taskVisibleInMode(task.text)) return;
              const { group, label } = parseGroup(stripCtxTokens(task.text));
              const last = sections[sections.length - 1];
              if (last && last.name === group) {
                last.items.push({ task, idx, label });
              } else {
                sections.push({ name: group, items: [{ task, idx, label }] });
              }
            });

            const toggleCarryGroup = (name: string) => {
              setCarryExpandedGroups((prev) => {
                const next = new Set(prev);
                if (next.has(name)) next.delete(name); else next.add(name);
                return next;
              });
            };

            const renderCarryItem = (task: typeof carryTasks[0], idx: number, label: string) => (
              <div
                key={`carry-${idx}`}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData("carry-task", JSON.stringify({ carryIdx: idx }));
                  e.dataTransfer.effectAllowed = "move";
                  carryDragRef.current = { carryIdx: idx };
                }}
                onDragEnd={() => { carryDragRef.current = null; }}
                className="flex items-center gap-1.5 py-1 px-2 rounded hover:bg-card text-xs cursor-grab active:cursor-grabbing group/ct transition-colors"
              >
                <span className="plan-pop relative shrink-0 mr-1">
                  <button
                    onClick={(e) => { e.stopPropagation(); setCarryPrioMenu(carryPrioMenu === idx ? null : idx); }}
                    className={`px-1 rounded text-[10px] font-bold cursor-pointer hover:opacity-70 ${PRIORITY_BADGE[task.priority] || PRIORITY_BADGE.C}`}
                    title="Priority, park in bucket (n / nw / m), or pick a weekday"
                  >
                    {task.priority || "C"}
                  </button>
                  {carryPrioMenu === idx && (
                    <div className="absolute left-0 top-full mt-0.5 z-30 rounded shadow-md p-1 space-y-1" style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}>
                      <div className="flex gap-0.5">
                        {PRIORITIES.filter((pr) => pr !== (task.priority || "C")).map((pr) => (
                          <button key={pr}
                            onClick={(e) => { e.stopPropagation(); setCarryTasks((prev) => prev.map((ct, i) => i === idx ? { ...ct, priority: pr } : ct)); }}
                            className={`px-1 py-0 rounded text-[10px] font-bold ${PRIORITY_BADGE[pr]}`}>
                            {pr}
                          </button>
                        ))}
                      </div>
                      <div className="flex gap-0.5 pt-0.5" style={{ borderTop: "1px solid var(--border)" }}>
                        {([["", "bucket", "Into the bucket"], ["n", "n", "Bucket — this week"], ["nw", "nw", "Bucket — next week"], ["m", "m", "Bucket — next month"]] as const).map(([hz, lbl, tip]) => (
                          <button key={lbl}
                            onClick={(e) => { e.stopPropagation(); setCarryPrioMenu(null); carrySingleToBucket(idx, hz); }}
                            title={tip}
                            className="px-1 py-0 rounded text-[10px] num text-theme-secondary hover:bg-theme-active hover:text-theme-active"
                            style={{ border: "1px solid var(--border)" }}>
                            {lbl === "bucket" ? <Icon name="bucket" size={12} className="-mt-px" /> : lbl}
                          </button>
                        ))}
                      </div>
                      <div className="flex gap-0.5 pt-0.5" style={{ borderTop: "1px solid var(--border)" }}>
                        {DAY_SHORT.map((d, di) => (
                          <button key={d}
                            onClick={(e) => { e.stopPropagation(); setCarryPrioMenu(null); pullFromCarry(idx, di); }}
                            title={`Carry into ${d}`}
                            className="px-1 py-0 rounded text-[10px] hover:bg-theme-active hover:text-theme-active"
                            style={{ color: "var(--text-secondary)" }}>
                            {d.slice(0, 2)}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </span>
                <span className={`flex-1 truncate ${task.focused ? "font-bold" : ""}`} style={{ color: "var(--text)" }} title={label}>
                  {task.waiting && <span className="mr-1 inline-flex align-middle text-theme-active" title="Waiting" aria-label="Waiting"><Icon name="waiting" size={12} /></span>}
                  {label}
                </span>
                <button
                  onClick={() => pullFromCarry(idx, carryTargetIdx)}
                  title={`Carry to ${carryTargetLabel}`}
                  aria-label={`Carry to ${carryTargetLabel}`}
                  className="shrink-0 inline-flex text-theme-active hover:text-theme opacity-100 md:opacity-0 md:group-hover/ct:opacity-100 transition-opacity"
                >
                  <Icon name="forward" size={16} />
                </button>
                <button
                  onClick={() => resolveCarryItem(idx, "done")}
                  title="It was actually done — mark completed in last week's file"
                  aria-label="Mark completed"
                  className="shrink-0 inline-flex text-theme-tertiary hover:text-theme-active opacity-0 group-hover/ct:opacity-100 transition-opacity"
                >
                  <Icon name="saved" size={16} />
                </button>
                <button
                  onClick={() => resolveCarryItem(idx, "delete")}
                  title="No longer relevant — remove from last week's file"
                  aria-label="Remove"
                  className="shrink-0 inline-flex text-theme-tertiary hover:text-[var(--red-text)] opacity-0 group-hover/ct:opacity-100 transition-opacity"
                >
                  <Icon name="delete" size={16} />
                </button>
              </div>
            );

            return sections.map((section, si) => {
              if (!section.name) {
                return section.items.map(({ task, idx, label }) => renderCarryItem(task, idx, label));
              }
              const isExpanded = carryExpandedGroups.has(section.name);
              return (
                <div key={`cg-${si}`} className="mb-0.5">
                  <div
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData("carry-group", JSON.stringify({ groupName: section.name }));
                      e.dataTransfer.effectAllowed = "move";
                      carryGroupDragRef.current = { groupName: section.name };
                    }}
                    onDragEnd={() => { carryGroupDragRef.current = null; }}
                    className="cursor-grab active:cursor-grabbing"
                  >
                    <div className="flex items-center">
                      <button
                        onClick={() => toggleCarryGroup(section.name)}
                        className="flex-1 flex items-center gap-1 py-1 px-2 text-xs font-medium text-theme-secondary hover:text-theme hover:bg-card rounded transition-colors"
                      >
                        <Disclosure open={isExpanded} size={10} />
                        <span>{section.name}</span>
                        <span className="text-[10px] text-theme-tertiary">({section.items.length})</span>
                      </button>
                      <button aria-label={`Carry group to ${carryTargetLabel}`}
                        onClick={() => pullCarryGroup(section.name, carryTargetIdx)}
                        title={`Carry group to ${carryTargetLabel}`}
                        className="shrink-0 px-1.5 text-xs text-theme-active hover:text-theme-active font-bold"
                      >
                        <Icon name="forward" size={14} />
                      </button>
                    </div>
                  </div>
                  {isExpanded && (
                    <div className="ml-3 border-l border-theme-strong pl-1">
                      {section.items.map(({ task, idx, label }) => renderCarryItem(task, idx, label))}
                    </div>
                  )}
                </div>
              );
            });
          })()}
        </div>
        {/* Bottom actions — sticky so they're visible without scrolling the list */}
        {carryTasks.length > 0 && (
          <div className="p-2 border-t border-theme-strong flex flex-col gap-1.5 sticky bottom-0" style={{ backgroundColor: "var(--bg-secondary)" }}>
            <div className="flex gap-1">
              <select
                value={carryDaySel}
                onChange={(e) => setCarryDaySel(e.target.value)}
                className="flex-1 text-[10px] border border-theme-strong rounded px-1.5 py-1 bg-card text-theme-secondary"
              >
                <option value="monday">Monday</option>
                <option value="tuesday">Tuesday</option>
                <option value="wednesday">Wednesday</option>
                <option value="thursday">Thursday</option>
                <option value="friday">Friday</option>
                <option value="saturday">Saturday</option>
                <option value="sunday">Sunday</option>
              </select>
              <button
                onClick={() => carryAllToDay(carryDaySel)}
                disabled={carryLoading}
                className="px-2 py-1 bg-[var(--accent)] text-on-accent rounded text-[10px] font-medium hover:opacity-90 disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                {carryLoading ? "..." : `Carry all →`}
              </button>
            </div>
            <button
              onClick={carryAllToBucket}
              disabled={carryLoading}
              className="w-full inline-flex items-center justify-center gap-1 px-2 py-1 bg-theme-tertiary text-theme rounded text-[10px] font-medium hover:bg-[var(--border-strong)] disabled:opacity-50 transition-colors"
            >
              {carryLoading ? "Moving..." : <><Icon name="bucket" size={12} /> All to Bucket</>}
            </button>
          </div>
        )}
      </div>
    )}
    {/* Daily carry side panel (right, matching carry-forward style) */}
    {dailyCarryOpen && data && weekOffset >= 0 && (
      <div className={sheetClass("md:w-72")} style={{ borderColor: "var(--border-strong)", backgroundColor: "var(--bg-secondary)" }}>
        <SheetGrip />
        <div className="p-3 border-b flex items-center justify-between" style={{ borderColor: "var(--border-strong)" }}>
          <div>
            <h3 className="text-sm font-semibold" style={{ color: "var(--text)" }}><span className="inline-flex items-center gap-1.5"><Icon name="carry-over" size={16} />Carry forward ({dailyCarryCount})</span></h3>
            <p className="text-[10px] text-theme-secondary">
              {carryCutoffIdx > 0
                ? `Open tasks from ${DAY_LABELS[data.days[0]?.day] || "Mon"}–${DAY_LABELS[data.days[carryCutoffIdx - 1]?.day] || ""} → ${carryTargetLabel}`
                : "Nothing earlier in this week"}
            </p>
          </div>
          <button onClick={() => setDailyCarryOpen(false)} className="inline-flex text-theme-tertiary hover:text-theme-secondary" aria-label="Close" title="Close"><Icon name="close" size={16} /></button>
        </div>
        <div className="p-2 space-y-0.5">
          {dailyCarryCount === 0 && (
            <div className="text-center py-4 space-y-2">
              <p className="text-xs text-theme-tertiary">No open tasks from earlier days</p>
              <button
                onClick={() => { setDailyCarryOpen(false); openCarryForward(); }}
                className="px-2 py-1 rounded bg-[var(--accent)] text-on-accent text-[10px] font-medium hover:opacity-90 transition-colors"
              >
                Pull from the week before
              </button>
            </div>
          )}
          {(() => {
            // Collect open tasks from days before today, grouped by day then by group
            const items: { dayIdx: number; dayName: string; taskIdx: number; task: Task; group: string; label: string }[] = [];
            for (let di = 0; di < carryCutoffIdx; di++) {
              const prevDay = data.days[di];
              if (!prevDay) continue;
              const dayLabel = DAY_LABELS[prevDay.day] || prevDay.day;
              prevDay.tasks.forEach((t, ti) => {
                if (!t.done && taskVisibleInMode(t.text)) {
                  const { group, label } = parseGroup(stripCtxTokens(t.text));
                  items.push({ dayIdx: di, dayName: dayLabel, taskIdx: ti, task: t, group, label });
                }
              });
            }

            // Group by source day
            const byDay = new Map<number, typeof items>();
            items.forEach((it) => {
              if (!byDay.has(it.dayIdx)) byDay.set(it.dayIdx, []);
              byDay.get(it.dayIdx)!.push(it);
            });

            const targetDayName = carryTargetLabel;

            return Array.from(byDay.entries()).map(([di, dayItems]) => (
              <div key={`dc-${di}`} className="mb-1">
                <div
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData("daily-carry-day", JSON.stringify({ dayIdx: di }));
                    e.dataTransfer.effectAllowed = "move";
                  }}
                  className="flex items-center gap-1 py-1 px-2 cursor-grab active:cursor-grabbing"
                >
                  <span className="text-[10px] font-medium text-theme-active">{dayItems[0].dayName}</span>
                  <span className="text-[10px] text-theme-tertiary">({dayItems.length})</span>
                  <button
                    onClick={() => moveOpenTasksToDay(di, carryTargetIdx)}
                    className="ml-auto text-[9px] text-theme-active hover:text-theme-active transition-colors"
                  >
                    Move all →
                  </button>
                </div>
                {dayItems.map((it) => (
                  <div
                    key={`dc-${it.dayIdx}-${it.taskIdx}`}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.setData("daily-carry-task", JSON.stringify({ dayIdx: it.dayIdx, taskIdx: it.taskIdx }));
                      e.dataTransfer.effectAllowed = "move";
                    }}
                    className="flex items-center gap-1.5 py-1 px-2 rounded hover:bg-card text-xs group/dc transition-colors cursor-grab active:cursor-grabbing"
                  >
                    <span className="plan-pop relative shrink-0 mr-1">
                      <button
                        onClick={(e) => { e.stopPropagation(); setPriorityMenu(priorityMenu?.day === it.dayIdx && priorityMenu?.task === it.taskIdx ? null : { day: it.dayIdx, task: it.taskIdx }); }}
                        className={`px-1 rounded text-[10px] font-bold cursor-pointer hover:opacity-70 ${PRIORITY_BADGE[it.task.priority] || PRIORITY_BADGE.C}`}
                        title="Priority, park in bucket (n / nw / m), or move to a weekday"
                      >
                        {it.task.priority || "C"}
                      </button>
                      {priorityMenu?.day === it.dayIdx && priorityMenu?.task === it.taskIdx && planTaskMenu(it.dayIdx, it.taskIdx, it.task)}
                    </span>
                    <span className={`flex-1 truncate ${it.task.focused ? "font-bold" : ""}`} style={{ color: "var(--text)" }} title={it.label}>
                      {it.task.waiting && <span className="mr-1 inline-flex align-middle text-theme-active" title="Waiting" aria-label="Waiting"><Icon name="waiting" size={12} /></span>}
                      {it.label}
                    </span>
                    <button
                      onClick={() => resolveDayTask(it.dayIdx, it.taskIdx, "done")}
                      className="inline-flex text-theme-tertiary hover:text-theme-active opacity-0 group-hover/dc:opacity-100 shrink-0 transition-opacity"
                      title="It was actually done — mark completed on that day"
                      aria-label="Mark completed"
                    >
                      <Icon name="saved" size={14} />
                    </button>
                    <button
                      onClick={() => resolveDayTask(it.dayIdx, it.taskIdx, "delete")}
                      className="inline-flex text-theme-tertiary hover:text-[var(--red-text)] opacity-0 group-hover/dc:opacity-100 shrink-0 transition-opacity"
                      title="No longer relevant — delete"
                      aria-label="Delete"
                    >
                      <Icon name="delete" size={14} />
                    </button>
                    <button aria-label={`Move to ${targetDayName}`}
                      onClick={() => moveTaskToDay(it.dayIdx, it.taskIdx, carryTargetIdx)}
                      className="text-[10px] text-theme-active hover:text-theme-active opacity-0 group-hover/dc:opacity-100 shrink-0 transition-opacity"
                      title={`Move to ${targetDayName}`}
                    >
                      <Icon name="forward" size={14} />
                    </button>
                  </div>
                ))}
              </div>
            ));
          })()}
        </div>
        {/* Bottom actions — sticky so they're visible without scrolling the list */}
        {dailyCarryCount > 0 && (
          <div className="p-2 border-t border-theme-strong flex flex-col gap-1.5 sticky bottom-0" style={{ backgroundColor: "var(--bg-secondary)" }}>
            <button
              onClick={() => { carryAllFromPreviousDays(carryCutoffIdx, carryTargetIdx); setDailyCarryOpen(false); }}
              className="w-full px-2 py-1.5 bg-[var(--accent)] text-on-accent rounded text-[10px] font-medium hover:opacity-90 transition-colors"
            >
              Move all to {carryTargetLabel} →
            </button>
            <button
              onClick={() => { earlierDaysToBucket(carryCutoffIdx); setDailyCarryOpen(false); }}
              className="w-full inline-flex items-center justify-center gap-1 px-2 py-1 bg-theme-tertiary text-theme rounded text-[10px] font-medium hover:bg-[var(--border-strong)] transition-colors"
            >
              <Icon name="bucket" size={12} /> All to Bucket
            </button>
          </div>
        )}
      </div>
    )}
    {/* Vault browser side panel */}
    {linkAdded && (
      <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 px-3 py-1.5 rounded-lg shadow-lg text-xs"
        style={{ backgroundColor: "var(--card)", border: "1px solid var(--card-border)", color: "var(--text-secondary)" }}>
        Added <strong style={{ color: "var(--text)" }}>[[{linkAdded}]]</strong> to the day's notes
      </div>
    )}
    {/* Moved text has left the day's notes for somewhere you are not
        looking. Saying where — and offering to go there rather than going
        there — is the difference between filing something and being taken
        out of the call you are still in. */}
    {movedTo && (
      <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 px-3 py-1.5 rounded-lg shadow-lg text-xs flex items-center gap-2"
        style={{ backgroundColor: "var(--card)", border: "1px solid var(--card-border)", color: "var(--text-secondary)" }}>
        <span>Moved into <strong style={{ color: "var(--text)" }}>{movedTo.name}</strong></span>
        <button
          onClick={() => { onOpenNote?.(movedTo.path, movedTo.name); setMovedTo(null); }}
          className="px-1.5 py-0.5 rounded text-[11px]"
          style={{ backgroundColor: "var(--bg-tertiary)", color: "var(--text)" }}
        >
          open
        </button>
      </div>
    )}
    {vaultBrowserOpen && (
      <div className={sheetClass("md:w-80")} style={{ borderColor: "var(--border-strong)", backgroundColor: "var(--bg-secondary)" }}>
        <SheetGrip />
        <VaultBrowser
          onClose={() => setVaultBrowserOpen(false)}
          stateRef={vaultBrowserStateRef}
          onOpenNote={onOpenNote}
          /* Only while the day's notes have a selection, and only while the
             panel holding them is mounted to act on it. */
          onMoveSelection={notesSelection > 0 && showNotesPanel && !diaryOpen && !readOnly
            ? (path, name) => window.dispatchEvent(new CustomEvent("vault-move-selection", { detail: { path, name } }))
            : undefined}
          /* Only the day's notes panel can act on these, so ask it by event
             rather than threading callbacks through the week layout */
          onInsertLink={(name) => {
            // Adding a link doesn't open anything — not the note being
            // linked, not the notes panel. It lands in the day's notes and
            // stays there to be clicked when you want it.
            if (showNotesPanel && !diaryOpen) {
              window.dispatchEvent(new CustomEvent("vault-insert-link", { detail: { name } }));
              return;
            }
            // Panel closed (or showing the diary): nothing is mounted to
            // take the link, so append it to the day's notes on the server.
            // append rather than read-modify-write — the note may be open
            // and unsaved on another device, and this must not flatten it.
            const dayName = data?.days[selectedDayIdx]?.day;
            if (!dayName) return;
            api.appendNote(dayName, `[[${name}]]`, "", false, weekOffset)
              .then(() => setLinkAdded(name))
              .catch(() => setError(`Couldn't add a link to ${name}`));
          }}
          onScanAPs={(path, name) => window.dispatchEvent(new CustomEvent("vault-scan-aps", { detail: { path, name } }))}
        />
      </div>
    )}
    </div>{/* end flex container for tasks + side panels */}

    {/* Note file picker popup */}
    {notePicker && (
      <NoteFilePicker
        existingLinks={notePicker.links}
        group={notePicker.group}
        position={notePicker.pos}
        weekOffset={weekOffset}
        onSelect={(path, name) => {
          setNotePicker(null);
          onOpenNote(path, name);
        }}
        onAddLink={(name) => {
          addLinkToTask(notePicker.dayIdx, notePicker.taskIdx, name);
        }}
        onRemoveLink={(name) => {
          removeLinkFromTask(notePicker.dayIdx, notePicker.taskIdx, name);
        }}
        onReplaceLink={(oldName, newName) => {
          replaceLinkOnTask(notePicker.dayIdx, notePicker.taskIdx, oldName, newName);
        }}
        onClose={() => setNotePicker(null)}
      />
    )}
    </div>
  );
}
