import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type React from "react";
import { api } from "../api";
import type { TimeEntry } from "../api";
import {
  type CtxName, type CtxMap, type CtxTags, type CtxSelection, DEFAULT_CTX_TAGS,
  ctxChipClass, ctxEdgeColor, allContextNames, resolveContext, ctxFeatureEnabled,
  taskVisibleInCtxSelection, loadCtxSelection, saveCtxSelection, parseSub,
} from "../contexts";
import { normTime, fmtDayHeading, fmtShortDate, fmtMonthLabel } from "../timefmt";
import { Cluster, CLUSTER_LABEL, useFoldedClusters, useOneRowClusters, useWide } from "../clusters";
import { Icon, Disclosure } from "./Icon";

/* Where the time goes: month log, per-area/company/sub-project sums, and a
   per-day invoice summary per company. Filtering mirrors the Plan tab
   (shared context selection + a company filter). Sums are computed here
   from the raw log — the backend only stores entries. */

/** The picker's one option that is not a sub-project. A value no
 *  sub-project can have, since parseEntry stops a name at "/" and ":". */
const NEW_SUB = "/new";

/** "Arratech/CRA: task" → { company, sub, label } */
function parseEntry(text: string): { company: string; sub: string; label: string } {
  const m = text.match(/^([^:/]{2,29})(?:\/([^:]{1,29}))?\s*:\s*(.+)$/);
  if (!m) return { company: "", sub: "", label: text };
  const company = m[1].trim();
  const sub = (m[2] || "").trim();
  const label = m[3].trim();
  // The Plan tab writes a sub-group the other way round — "Arratech: /9001:" —
  // because a task keeps its sub inside its label so the week file's group
  // heading stays untouched. Starting a timer translates it, but entries
  // recorded before that did not, and an hour already logged should not have
  // to be retyped to be counted. Read both; write only the one above.
  if (!sub) {
    const s = parseSub(label);
    if (s.sub) return { company, sub: s.sub, label: s.label };
  }
  return { company, sub, label };
}

function fmtH(mins: number, quarter: boolean): string {
  const m = quarter ? Math.round(mins / 15) * 15 : mins;
  return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
}

function nowMonth(): string {
  return new Date().toISOString().slice(0, 7);
}

function toISODate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function mondayOf(iso: string): Date {
  const d = new Date(iso + "T12:00:00");
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}

function isoWeekNum(iso: string): number {
  const d = new Date(iso + "T12:00:00");
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7));
  const jan4 = new Date(d.getFullYear(), 0, 4);
  return 1 + Math.round(((d.getTime() - jan4.getTime()) / 86400000 - 3 + ((jan4.getDay() + 6) % 7)) / 7);
}

function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.slice(0, 7).split("-").map(Number);
  const end = to.slice(0, 7);
  while (out.length < 36) {
    const cur = `${y}-${String(m).padStart(2, "0")}`;
    out.push(cur);
    if (cur >= end) break;
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
}

/** "90", "90m", "1:30", "1h30", "1.5h" → minutes */
function parseDuration(raw: string): number | null {
  const s = raw.trim().toLowerCase();
  let m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (m) return +m[1] * 60 + +m[2];
  m = s.match(/^(\d+(?:\.\d+)?)\s*h$/);
  if (m) return Math.round(+m[1] * 60);
  m = s.match(/^(\d+)\s*h\s*(\d{1,2})\s*m?$/);
  if (m) return +m[1] * 60 + +m[2];
  m = s.match(/^(\d+)\s*m?$/);
  if (m) return +m[1];
  return null;
}

function addMinutesTo(start: string, mins: number): string {
  const [h, mm] = start.split(":").map(Number);
  const t = ((h * 60 + mm + mins) % 1440 + 1440) % 1440;
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

/* Click-to-edit field: click shows an input, Enter/blur saves, Escape
   cancels. Uncontrolled (Samsung IME) — no Save buttons anywhere. */
function InlineEdit({ value, display, title, className, inputClassName, style, onSave }: {
  value: string;
  display: React.ReactNode;
  title: string;
  className?: string;
  inputClassName?: string;
  style?: React.CSSProperties;
  onSave: (v: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  const committed = useRef(false);
  useEffect(() => {
    if (editing) { committed.current = false; ref.current?.focus(); ref.current?.select(); }
  }, [editing]);
  if (!editing) {
    return (
      <span onClick={() => setEditing(true)} title={title}
        className={`cursor-text hover:underline decoration-dotted underline-offset-2 ${className || ""}`}
        style={style}>
        {display}
      </span>
    );
  }
  const commit = () => {
    if (committed.current) return;
    committed.current = true;
    const v = (ref.current?.value || "").trim();
    setEditing(false);
    if (v !== value) onSave(v);
  };
  return (
    <input ref={ref} defaultValue={value} autoComplete="off" autoCorrect="off" spellCheck={false}
      onKeyDown={(ev) => {
        if (ev.key === "Enter") commit();
        if (ev.key === "Escape") { committed.current = true; setEditing(false); }
      }}
      onBlur={commit}
      className={inputClassName || "w-16 px-1 py-0.5 rounded num text-xs"}
      style={{ backgroundColor: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)" }} />
  );
}

/* Donut palette — resolves via --viz-N CSS vars so dark mode swaps
   automatically (both palettes CVD/contrast-validated against the card
   surface; the legend carries the values as text). */
const DONUT_COLORS = Array.from({ length: 8 }, (_, i) => `var(--viz-${i + 1})`);

function Donut({ slices, onHover, onSelect }: {
  //: `parent` marks a slice that is part of an expanded one. Hovering or
  //: tapping it means its parent — so an expanded company's own arcs keep
  //: the company's breakdown open, and tapping one folds it back.
  slices: { label: string; minutes: number; color: string; parent?: string }[];
  onHover?: (label: string | null) => void;
  onSelect?: (label: string) => void;
}) {
  const total = slices.reduce((n, s) => n + s.minutes, 0);
  const size = 120, r = 56, ir = 32, c = size / 2;
  if (!total) return null;
  if (slices.length === 1) {
    return (
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" className="shrink-0">
        <title>{slices[0].label}</title>
        <circle cx={c} cy={c} r={(r + ir) / 2} fill="none" stroke={slices[0].color} strokeWidth={r - ir}
          style={onSelect ? { cursor: "pointer" } : undefined}
          onMouseEnter={() => onHover?.(slices[0].parent ?? slices[0].label)} onMouseLeave={() => onHover?.(null)}
          onClick={() => onSelect?.(slices[0].parent ?? slices[0].label)} />
      </svg>
    );
  }
  let a = -Math.PI / 2;
  const pt = (ang: number, rad: number) => `${c + rad * Math.cos(ang)},${c + rad * Math.sin(ang)}`;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img" className="shrink-0">
      {slices.map((s) => {
        const a0 = a, a1 = a + (s.minutes / total) * Math.PI * 2;
        a = a1;
        const large = a1 - a0 > Math.PI ? 1 : 0;
        return (
          <path key={s.label}
            d={`M ${pt(a0, r)} A ${r} ${r} 0 ${large} 1 ${pt(a1, r)} L ${pt(a1, ir)} A ${ir} ${ir} 0 ${large} 0 ${pt(a0, ir)} Z`}
            fill={s.color} stroke="var(--bg-secondary)" strokeWidth="2"
            style={onSelect ? { cursor: "pointer" } : undefined}
            onMouseEnter={() => onHover?.(s.parent ?? s.label)} onMouseLeave={() => onHover?.(null)}
            onClick={() => onSelect?.(s.parent ?? s.label)}>
            <title>{`${s.label} — ${fmtH(s.minutes, false)}h (${Math.round((s.minutes / total) * 100)}%)`}</title>
          </path>
        );
      })}
    </svg>
  );
}

/** Per-device: whether the distribution column is shown. */
const CHART_KEY = "nowspace-time-chart";

/** Asked as a question rather than written as a class: the chart's two
 *  layouts anchor it to opposite edges — top of its own column on one
 *  side, bottom of the screen on the other — and a sticky box cannot be
 *  given both a top and a bottom and still do as it is told. */
function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setOn(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [query]);
  return on;
}

/** 768px: a column for the chart and still a readable log beside it. The
 *  donut is only 120px — what used to want 1024px was the legend sitting
 *  beside it, not the chart. Under 1024 the legend goes below the donut
 *  instead and the whole column fits in 14rem. */
const SIDE_BY_SIDE = "(min-width: 768px)";
const ROOMY_CHART = "(min-width: 1024px)";

export default function TimeTab({ active = true }: { active?: boolean }) {
  const [mode, setMode] = useState<"week" | "month" | "custom">("month");
  const [openCluster, setOpenCluster] = useState<"tag" | "view" | "filter" | null>(null);
  //: Folded clusters are a remembered preference, shared through the vault.
  const { isFolded, setFolded } = useFoldedClusters();
  /** Same one-row rule as the Plan toolbar, same order of protection. */
  const clusterRow = useRef<HTMLDivElement | null>(null);
  useOneRowClusters(clusterRow, ["Tag", "View", "Filter"]);
  const toggleCluster = (k: "tag" | "view" | "filter") => setOpenCluster((prev) => (prev === k ? null : k));
  const [month, setMonth] = useState(nowMonth());
  const [weekAnchor, setWeekAnchor] = useState(() => toISODate(new Date()));
  const [customFrom, setCustomFrom] = useState(() => `${nowMonth()}-01`);
  const [customTo, setCustomTo] = useState(() => toISODate(new Date()));
  const [entries, setEntries] = useState<TimeEntry[]>([]);
  const [running, setRunning] = useState<TimeEntry | null>(null);
  const [error, setError] = useState("");
  const [tick, setTick] = useState(0); // re-render for the elapsed clock

  // Shared filters (same selection as the Plan tab)
  const [ctxMap, setCtxMap] = useState<CtxMap>({});
  const [ctxTags, setCtxTags] = useState<CtxTags>(DEFAULT_CTX_TAGS);
  const [ctxSel, setCtxSelState] = useState<CtxSelection>(loadCtxSelection);
  const ctxEnabled = ctxFeatureEnabled(ctxMap);
  const toggleCtx = (name: CtxName) => {
    setCtxSelState((prev) => {
      const next = prev.includes(name) ? prev.filter((c) => c !== name) : [...prev, name];
      saveCtxSelection(next);
      return next;
    });
  };
  const [companyFilter, setCompanyFilter] = useState<string>("");
  // The row currently naming a new sub-project, by its key. A picker can
  // only offer what exists; a company's first sub-project has to be typed,
  // and this is where.
  const [namingSubFor, setNamingSubFor] = useState<string | null>(null);



  // Invoice view
  const [invoiceCompany, setInvoiceCompany] = useState("");
  const [quarterRound, setQuarterRound] = useState(false);
  const [copied, setCopied] = useState(false);

  // The single entry row: idle = start/log form; running = live editor
  const entryDate = useRef<HTMLInputElement>(null);
  const wide = useWide();
  /** The entry's date, shown as a chip ("Today", "Fri 18 Dec") over the
   *  native date picker, which a press on the chip opens. */
  const [entryDateVal, setEntryDateVal] = useState(() => toISODate(new Date()));
  const [dateMenuOpen, setDateMenuOpen] = useState(false);
  /** The entry row's fields: on their own ground when idle; while a timer
   *  runs, clear on the row's accent tint with a faint accent edge. */
  const fieldStyle: CSSProperties = running
    ? { backgroundColor: "transparent", color: "var(--text)", border: "1px solid color-mix(in srgb, var(--accent) 30%, transparent)" }
    : { backgroundColor: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)" };
  const dateMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!dateMenuOpen) return;
    const outside = (e: PointerEvent) => { if (!dateMenuRef.current?.contains(e.target as Node)) setDateMenuOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setDateMenuOpen(false); };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", esc); };
  }, [dateMenuOpen]);
  const entryStart = useRef<HTMLInputElement>(null);
  const entryEnd = useRef<HTMLInputElement>(null);
  const entryDur = useRef<HTMLInputElement>(null);
  const entryText = useRef<HTMLInputElement>(null);

  // Selected period → inclusive date range (a week or custom range can
  // span month files; load() fetches every month it touches)
  const range = useMemo(() => {
    if (mode === "week") {
      const mon = mondayOf(weekAnchor);
      const sun = new Date(mon);
      sun.setDate(mon.getDate() + 6);
      return { from: toISODate(mon), to: toISODate(sun) };
    }
    if (mode === "custom") {
      return customFrom <= customTo ? { from: customFrom, to: customTo } : { from: customTo, to: customFrom };
    }
    const [y, m] = month.split("-").map(Number);
    return { from: `${month}-01`, to: toISODate(new Date(y, m, 0)) };
  }, [mode, month, weekAnchor, customFrom, customTo]);
  const rangeRef = useRef(range);
  rangeRef.current = range;
  /** The period as the copied invoice summary has always written it. */
  const periodRaw = mode === "month" ? month
    : mode === "week" ? `Week ${isoWeekNum(range.from)} · ${range.from} → ${range.to}`
    : `${range.from} → ${range.to}`;
  /** The period as the screen shows it: "December 2026", "14 Dec – 20 Dec". */
  const periodLabel = mode === "month" ? fmtMonthLabel(month)
    : mode === "week" ? `Week ${isoWeekNum(range.from)} · ${fmtShortDate(range.from)} – ${fmtShortDate(range.to)}`
    : `${fmtShortDate(range.from)} – ${fmtShortDate(range.to)}`;

  const load = () => {
    const { from, to } = rangeRef.current;
    const months = monthsBetween(from, to);
    // The running entry lives in the current month's file — fetch it too
    const withNow = months.includes(nowMonth()) ? months : [...months, nowMonth()];
    Promise.all(withNow.map((m) => api.getTimeLog(m)))
      .then((rs) => {
        setEntries(rs.slice(0, months.length).flatMap((r) => r.entries)
          .filter((e) => e.date >= from && e.date <= to));
        setRunning(rs.map((r) => r.running).find(Boolean) || null);
        setError("");
      })
      .catch((e) => setError(e instanceof Error ? e.message : "Failed to load time log"));
  };

  useEffect(() => { load(); }, [range.from, range.to]);

  // Opening the tab comes back to today.
  //
  // This tab never unmounts — App hides it with a class — so the date field
  // and the period kept whatever they were last set to. Come back two days
  // after logging something by hand and the field still offered that day,
  // which is a quiet way to file an entry on the wrong date.
  //
  // A running timer is the exception, and the reason the whole thing is
  // conditional: the row is the live editor then, showing the timer's own
  // date, and opening the tab to glance at it must do nothing at all.
  //
  // `running` is read through a ref so this fires on opening the tab and
  // nothing else — a timer starting or stopping is not someone arriving.
  // A custom range is left alone: it is a range the owner chose, and
  // moving it would be overruling that rather than catching up.
  const runningRef = useRef<TimeEntry | null>(null);
  runningRef.current = running;
  useEffect(() => {
    if (!active || runningRef.current) return;
    const today = toISODate(new Date());
    setEntryDateVal(today);
    setMonth(nowMonth());
    setWeekAnchor(today);
  }, [active]);
  useEffect(() => {
    const sync = () => setCtxSelState(loadCtxSelection());
    const reload = () => load();
    api.getSettings().then((s) => {
      setCtxMap(s.contexts || {});
      setCtxTags({ ...DEFAULT_CTX_TAGS, ...(s.context_tags || {}) });
    }).catch(() => {});
    window.addEventListener("ctx-mode-changed", sync);
    window.addEventListener("time-changed", reload);
    window.addEventListener("focus", reload);
    const t = setInterval(() => setTick((x) => x + 1), 30000);
    return () => {
      window.removeEventListener("ctx-mode-changed", sync);
      window.removeEventListener("time-changed", reload);
      window.removeEventListener("focus", reload);
      clearInterval(t);
    };
  }, []);

  const announce = () => window.dispatchEvent(new CustomEvent("time-changed"));

  // Running-entry edits committed from the unified row
  const adjustRunningStart = async () => {
    const raw = (entryStart.current?.value || "").trim();
    const s = normTime(raw);
    if (!s) { setError(`"${raw}" is not a time — use HH:MM or HHMM (e.g. 1945)`); return; }
    if (running && s === running.start) return;
    try { await api.adjustTime({ start: s }); load(); announce(); }
    catch (err) { setError(err instanceof Error ? err.message : "Failed to adjust"); }
  };
  const adjustRunningText = async () => {
    const v = (entryText.current?.value || "").trim();
    if (!v || (running && v === running.text)) return;
    try { await api.adjustTime({ text: v }); load(); announce(); }
    catch (err) { setError(err instanceof Error ? err.message : "Failed to rename"); }
  };

  const startEntry = async (text: string) => {
    try {
      await api.startTime(text);
      if (mode === "month") setMonth(nowMonth());
      else if (mode === "week") setWeekAnchor(toISODate(new Date()));
      load(); announce();
    }
    catch (e) { setError(e instanceof Error ? e.message : "Failed to start"); }
  };

  const stopEntry = async () => {
    try { await api.stopTime(); load(); announce(); }
    catch (e) { setError(e instanceof Error ? e.message : "Failed to stop"); }
  };

  const visible = useMemo(() => entries.filter((e) => {
    const { company } = parseEntry(e.text);
    if (companyFilter) {
      // "(no company)" filters to entries WITHOUT a company prefix
      const match = companyFilter === "(no company)"
        ? company === ""
        : company.toLowerCase() === companyFilter.toLowerCase();
      if (!match) return false;
    }
    // Context filtering matches the Plan rules (company acts as the group)
    return taskVisibleInCtxSelection(`${company}: x`, ctxSel, ctxMap, ctxTags);
  }), [entries, companyFilter, ctxSel, ctxMap, ctxTags]);

  const companies = useMemo(() => {
    const set = new Set<string>();
    entries.forEach((e) => { const { company } = parseEntry(e.text); if (company) set.add(company); });
    Object.values(ctxMap).flat().forEach((g) => set.add(g));
    return [...set].sort();
  }, [entries, ctxMap]);

  // ── Sums (minutes) ─────────────────────────────────────────
  const sums = useMemo(() => {
    const byArea = new Map<string, number>();
    const byCompany = new Map<string, number>();
    const bySub = new Map<string, Map<string, number>>();
    const byAreaGroups = new Map<string, Map<string, number>>();
    visible.forEach((e) => {
      const { company, sub } = parseEntry(e.text);
      const area = resolveContext(`${company}: x`, ctxMap, ctxTags);
      byArea.set(area, (byArea.get(area) || 0) + e.minutes);
      const c = company || "(no company)";
      byCompany.set(c, (byCompany.get(c) || 0) + e.minutes);
      if (!bySub.has(c)) bySub.set(c, new Map());
      const s = sub || "(general)";
      bySub.get(c)!.set(s, (bySub.get(c)!.get(s) || 0) + e.minutes);
      if (!byAreaGroups.has(area)) byAreaGroups.set(area, new Map());
      byAreaGroups.get(area)!.set(c, (byAreaGroups.get(area)!.get(c) || 0) + e.minutes);
    });
    return { byArea, byCompany, bySub, byAreaGroups, total: visible.reduce((n, e) => n + e.minutes, 0) };
  }, [visible, ctxMap, ctxTags]);

  // ── Invoice: per-day summaries for one company ─────────────
  /** The per-day summary for one company, whoever is asking. Export up at
   *  the chart needs it for a company the select below has not been set to
   *  yet, so it cannot be read off the memo. */
  const invoiceFor = (forCompany: string) => {
    if (!forCompany) return null;
    const days = new Map<string, { minutes: number; labels: Set<string> }>();
    entries.forEach((e) => {
      const { company, sub, label } = parseEntry(e.text);
      if (company.toLowerCase() !== forCompany.toLowerCase()) return;
      const d = days.get(e.date) || { minutes: 0, labels: new Set() };
      d.minutes += e.minutes;
      d.labels.add(sub ? `${sub}: ${label}` : label);
      days.set(e.date, d);
    });
    const rows = [...days.entries()].sort().map(([d, v]) => ({ date: d, minutes: v.minutes, labels: [...v.labels] }));
    return { rows, total: rows.reduce((n, r) => n + r.minutes, 0) };
  };

  type Invoice = NonNullable<ReturnType<typeof invoiceFor>>;

  const invoice = useMemo(() => invoiceFor(invoiceCompany), [entries, invoiceCompany]);

  const invoiceMarkdown = (forCompany: string, inv: Invoice) => [
    `# ${forCompany} — ${periodRaw}`,
    "",
    ...inv.rows.map((r) => `- ${r.date} — ${fmtH(r.minutes, quarterRound)}h: ${r.labels.join("; ")}`),
    "",
    `Total: ${fmtH(inv.total, quarterRound)}h`,
  ].join("\n");

  const copyInvoice = () => {
    if (!invoice) return;
    navigator.clipboard.writeText(invoiceMarkdown(invoiceCompany, invoice)).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  // ── Entry editing ──────────────────────────────────────────
  const dayIndexOf = (e: TimeEntry) =>
    entries.filter((x) => x.date === e.date).sort((a, b) => a.start.localeCompare(b.start)).indexOf(e);

  const patchEntry = async (e: TimeEntry, fields: { start?: string; end?: string | null; text?: string }) => {
    try {
      await api.updateTimeEntry({
        date: e.date,
        index: dayIndexOf(e),
        start: fields.start ?? e.start,
        end: fields.end === undefined ? e.end : fields.end,
        text: fields.text ?? e.text,
      });
      load(); announce();
    } catch (err) { setError(err instanceof Error ? err.message : "Failed to update"); }
  };

  const saveStart = (e: TimeEntry, raw: string) => {
    const s = normTime(raw);
    if (!s) { setError(`"${raw}" is not a time — use HH:MM or HHMM (e.g. 1945)`); return; }
    patchEntry(e, { start: s });
  };

  const saveEnd = (e: TimeEntry, raw: string) => {
    if (!raw.trim()) { patchEntry(e, { end: null }); return; }
    const s = normTime(raw);
    if (!s) { setError(`"${raw}" is not a time — use HH:MM or HHMM (e.g. 1945)`); return; }
    patchEntry(e, { end: s });
  };

  const saveDuration = (e: TimeEntry, raw: string) => {
    const mins = parseDuration(raw);
    if (mins == null || mins <= 0) { setError(`"${raw}" is not a duration — use minutes (90), H:MM (1:30) or 1h30`); return; }
    patchEntry(e, { end: addMinutesTo(e.start, mins) });
  };

  const saveText = (e: TimeEntry, raw: string) => {
    if (raw.trim()) patchEntry(e, { text: raw.trim() });
  };

  /** The sub-projects a company already has, from the log itself.
   *
   *  There is no list of sub-projects anywhere — a sub-project exists
   *  because an entry says `Company/Sub:`, and that is the whole of it. So
   *  the picker offers what the period has actually seen. Drawn from every
   *  loaded entry rather than the filtered view, because narrowing what you
   *  are looking at should not narrow where you can file something. */
  const subsByCompany = useMemo(() => {
    const m = new Map<string, Set<string>>();
    entries.forEach((e) => {
      const { company, sub } = parseEntry(e.text);
      if (!company || !sub) return;
      const key = company.toLowerCase();
      if (!m.has(key)) m.set(key, new Set());
      m.get(key)!.add(sub);
    });
    return m;
  }, [entries]);

  /** File an entry under one of its company's sub-projects, or none.
   *
   *  The same single-field edit the description already allows, done from a
   *  picker so the common case — one you meant to file and did not — is a
   *  press rather than retyping the line. A sub-project that does not exist
   *  yet is still made the way it always was: type it in the description. */
  const moveEntrySub = (e: TimeEntry, newSub: string) => {
    const { company, sub, label } = parseEntry(e.text);
    if (!company || newSub === sub) return;
    patchEntry(e, { text: `${company}${newSub ? `/${newSub}` : ""}: ${label}` });
  };

  // Moving to another date = delete here + re-add there (handles months)
  const moveEntryDate = async (e: TimeEntry, newDate: string) => {
    if (!newDate || newDate === e.date) return;
    try {
      await api.updateTimeEntry({ date: e.date, index: dayIndexOf(e), start: e.start, end: e.end, text: e.text, delete: true });
      await api.addTimeEntry({ date: newDate, start: e.start, end: e.end, text: e.text });
      load(); announce();
    } catch (err) { setError(err instanceof Error ? err.message : "Failed to move entry"); }
  };

  // One button: with an end or duration it logs a finished entry on the
  // chosen date; without, it starts tracking now (back-dating the start
  // when one was typed).
  const submitEntry = async () => {
    const text = (entryText.current?.value || "").trim();
    if (!text) { setError("Describe the activity first"); return; }
    const date = entryDate.current?.value || toISODate(new Date());
    const startRaw = (entryStart.current?.value || "").trim();
    const endRaw = (entryEnd.current?.value || "").trim();
    const durRaw = (entryDur.current?.value || "").trim();
    const start = startRaw ? normTime(startRaw) : null;
    if (startRaw && !start) { setError(`"${startRaw}" is not a time — use HH:MM or HHMM`); return; }
    const clear = () => [entryStart, entryEnd, entryDur, entryText].forEach((r) => { if (r.current) r.current.value = ""; });
    if (endRaw || durRaw) {
      if (!start) { setError("A finished entry needs a start time"); return; }
      let end: string | null = null;
      if (endRaw) {
        end = normTime(endRaw);
        if (!end) { setError(`"${endRaw}" is not a time — use HH:MM or HHMM`); return; }
      } else {
        const mins = parseDuration(durRaw);
        if (mins == null || mins <= 0) { setError(`"${durRaw}" is not a duration — use minutes (90), H:MM (1:30) or 1h30`); return; }
        end = addMinutesTo(start, mins);
      }
      try { await api.addTimeEntry({ date, start, end, text }); clear(); load(); announce(); }
      catch (err) { setError(err instanceof Error ? err.message : "Failed to add entry"); }
      return;
    }
    if (date !== toISODate(new Date())) { setError("A past entry needs an end time or duration"); return; }
    try {
      await api.startTime(text);
      if (start) await api.adjustTime({ start });
      clear(); load(); announce();
    } catch (err) { setError(err instanceof Error ? err.message : "Failed to start"); }
  };

  const deleteEntry = async (e: TimeEntry) => {
    try {
      await api.updateTimeEntry({ date: e.date, index: dayIndexOf(e), start: e.start, end: e.end, text: e.text, delete: true });
      load(); announce();
    } catch (err) { setError(err instanceof Error ? err.message : "Failed to delete"); }
  };

  const byDay = useMemo(() => {
    const m = new Map<string, TimeEntry[]>();
    visible.forEach((e) => m.set(e.date, [...(m.get(e.date) || []), e]));
    return [...m.entries()].sort((a, b) => b[0].localeCompare(a[0]))
      // Latest entry first within each day — the recent one is what you look for
      .map(([d, es]) => [d, es.sort((a, b) => b.start.localeCompare(a.start))] as const);
  }, [visible]);

  const periodNav = (delta: number) => {
    if (mode === "week") {
      const d = new Date(weekAnchor + "T12:00:00");
      d.setDate(d.getDate() + delta * 7);
      setWeekAnchor(toISODate(d));
      return;
    }
    const [y, m] = month.split("-").map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    setMonth(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
  };

  // Donut data: top 7 + Other, colors follow the app's area colors when
  // grouping by area, the themed viz palette when grouping by company
  const [pieBy, setPieBy] = useState<"company" | "area">("company");
  const [hoverSlice, setHoverSlice] = useState<string | null>(null);
  // Tapped slice: pins its breakdown open AND filters the entries — the
  // touch-first gesture; hover stays as a free preview on desktop
  const [expandedSlice, setExpandedSlice] = useState<string | null>(null);
  const pie = useMemo(() => {
    const src = pieBy === "company" ? sums.byCompany : sums.byArea;
    const sorted = [...src.entries()].filter(([, m]) => m > 0).sort((a, b) => b[1] - a[1]);
    const top = sorted.slice(0, 7);
    const rest = sorted.slice(7).reduce((n, [, m]) => n + m, 0);
    const rows: [string, number][] = rest > 0 ? [...top, ["Other", rest]] : top;
    const base = rows.map(([label, minutes], i) => ({
      label, minutes,
      color: pieBy === "area" ? ctxEdgeColor(label) : DONUT_COLORS[i % DONUT_COLORS.length],
      parent: undefined as string | undefined,
    }));
    // The expanded company's own arc divides into its sub-projects, in
    // place, in shades of the one colour — which is what "tap a slice to
    // expand its sub-projects" has always said and the ring never did. The
    // sub-minutes sum to the company's, so every other arc stays put.
    if (pieBy !== "company" || !expandedSlice || expandedSlice === "Other") return base;
    const subs = sums.bySub.get(expandedSlice);
    if (!subs || subs.size < 2) return base;   // one sub is the same arc
    const at = base.findIndex((s) => s.label === expandedSlice);
    if (at < 0) return base;
    const parts = [...subs.entries()].filter(([, m]) => m > 0).sort((a, b) => b[1] - a[1]);
    const shade = (i: number) =>
      `color-mix(in srgb, ${base[at].color} ${Math.max(35, 100 - i * 22)}%, var(--bg-secondary))`;
    return [
      ...base.slice(0, at),
      ...parts.map(([sub, minutes], i) => ({
        label: sub === "(general)" ? `${expandedSlice} (general)` : `${expandedSlice}/${sub}`,
        minutes, color: shade(i), parent: expandedSlice as string | undefined,
      })),
      ...base.slice(at + 1),
    ];
  }, [sums, pieBy, expandedSlice]);
  const pieTotal = pie.reduce((n, s) => n + s.minutes, 0);
  /** The distribution sits beside the log rather than over it. Whether it
   *  is there at all is per device, like the text size — it is about this
   *  screen, not something the vault should carry everywhere. */
  const [showChart, setShowChart] = useState(() => localStorage.getItem(CHART_KEY) !== "0");
  const toggleChart = () => setShowChart((v) => { localStorage.setItem(CHART_KEY, v ? "0" : "1"); return !v; });
  const sideBySide = useMedia(SIDE_BY_SIDE);
  const roomyChart = useMedia(ROOMY_CHART);
  /** Narrow column: the legend reads better under the donut than squeezed
   *  beside it, and gets the full width for long sub-project names. */
  const stackLegend = sideBySide && !roomyChart;
  /** Which company Export would take. The chart is what you are looking
   *  at when you press it, so a selected slice wins; failing that the
   *  filter the toolbar has narrowed to, and failing that whatever the
   *  invoice select at the bottom is already set to. */
  const chartCompany =
    pieBy === "company" && expandedSlice && expandedSlice !== "Other" ? expandedSlice
    : companyFilter && companyFilter !== "(no company)" ? companyFilter
    : invoiceCompany;
  const [exported, setExported] = useState(false);
  /** Experiment: the invoice summary without scrolling to the bottom for
   *  it. Sets the select below to the same company, so the figures it
   *  copied can be checked against the rows there. */
  const exportInvoice = () => {
    const inv = invoiceFor(chartCompany);
    if (!inv || inv.rows.length === 0) return;
    setInvoiceCompany(chartCompany);
    navigator.clipboard.writeText(invoiceMarkdown(chartCompany, inv)).then(() => {
      setExported(true);
      setTimeout(() => setExported(false), 1500);
    });
  };
  /** How tall the sticky head is, measured rather than guessed: the entry
   *  row loses its hint line while a timer runs, and the toolbar grows and
   *  shrinks as clusters fold. The distribution sticks just under it. */
  const headRef = useRef<HTMLDivElement | null>(null);
  const [headH, setHeadH] = useState(0);
  useLayoutEffect(() => {
    const el = headRef.current;
    if (!el) return;
    const read = () => setHeadH(el.offsetHeight);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => { setHoverSlice(null); setExpandedSlice(null); }, [pieBy, range.from, range.to]);
  const shownSlice = hoverSlice ?? expandedSlice;
  const breakdown = useMemo(() => {
    if (!shownSlice) return null;
    const m = pieBy === "company" ? sums.bySub.get(shownSlice) : sums.byAreaGroups.get(shownSlice);
    if (!m) return null;
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  }, [shownSlice, pieBy, sums]);
  const selectSlice = (label: string) => {
    if (label === "Other") return;
    const off = expandedSlice === label;
    setExpandedSlice(off ? null : label);
    if (pieBy === "company") setCompanyFilter(off ? "" : label);
    else toggleCtx(label);
  };

  void tick;

  return (
    <div className="space-y-4 pb-12">
      {error && <div className="p-2 bg-[var(--red-bg)] text-[var(--red-text)] rounded text-xs">{error}</div>}

      <div ref={headRef} className="sticky -top-2 sm:-top-4 z-30 space-y-2 pb-2 -mx-2 px-2 sm:-mx-4 sm:px-4 border-b"
        style={{ backgroundColor: "var(--bg)", borderColor: "var(--border)" }}>
        {/* Filters first, then the entry row — both stuck to the top. The
            thing you come to this tab to do is start or log a time, and it
            was at the top of a page you had usually scrolled past. */}
        <div ref={clusterRow} className="flex items-center gap-2 flex-wrap">
          <Cluster kind="view" label="View" open={openCluster === "view"} onToggle={() => toggleCluster("view")}
            folded={isFolded("View")} onFold={(f) => setFolded("View", f)}
            summary={mode.charAt(0).toUpperCase() + mode.slice(1)}>
          <div className="flex items-center gap-0.5 rounded-md p-0.5" style={{ backgroundColor: "var(--bg-tertiary)" }}>
            {(["week", "month", "custom"] as const).map((m) => (
              <button key={m} onClick={() => setMode(m)}
                className={`px-2 py-0.5 rounded text-xs font-medium capitalize ${mode === m ? "text-on-accent" : ""}`}
                style={mode === m ? { backgroundColor: "var(--accent)" } : { color: "var(--text-secondary)" }}>
                {m}
              </button>
            ))}
          </div>
          {mode !== "custom" ? (
            <>
              <button onClick={() => periodNav(-1)} className="px-1.5 rounded hover:bg-theme-tertiary text-theme-secondary"><Icon name="week-previous" size={16} /></button>
              <span className="text-sm font-semibold" style={{ color: "var(--text)" }}>{periodLabel}</span>
              <button onClick={() => periodNav(1)} className="px-1.5 rounded hover:bg-theme-tertiary text-theme-secondary"><Icon name="week-next" size={16} /></button>
            </>
          ) : (
            <>
              <input type="date" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)}
                className="px-1.5 py-0.5 rounded text-xs" style={{ backgroundColor: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)" }} />
              <span className="text-xs" style={{ color: "var(--text-tertiary)" }}>→</span>
              <input type="date" value={customTo} onChange={(e) => setCustomTo(e.target.value)}
                className="px-1.5 py-0.5 rounded text-xs" style={{ backgroundColor: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)" }} />
            </>
          )}
          </Cluster>
          {ctxEnabled && (
          <Cluster kind="tag" label="Tag" open={openCluster === "tag"} onToggle={() => toggleCluster("tag")}
            folded={isFolded("Tag")} onFold={(f) => setFolded("Tag", f)}
            summary={ctxSel.length ? ctxSel.map((c) => c.charAt(0).toUpperCase() + c.slice(1)).join("+") : "All"}>
          {allContextNames(ctxMap, ctxTags).filter((n) =>
            ["work", "volunteer", "personal"].includes(n) || ctxSel.includes(n) ||
            entries.some((e) => resolveContext(`${parseEntry(e.text).company}: x`, ctxMap, ctxTags) === n)
          ).map((name) => {
            const active = ctxSel.includes(name);
            return (
              <button key={name} onClick={() => toggleCtx(name)}
                className={`px-2 py-0.5 rounded text-xs font-medium transition-colors ${active ? ctxChipClass(name) : "hover:opacity-80"}`}
                style={!active ? { backgroundColor: "var(--bg-tertiary)", color: "var(--text-secondary)" } : undefined}>
                {name.charAt(0).toUpperCase() + name.slice(1)}
              </button>
            );
          })}
            <button onClick={() => { setCtxSelState([]); saveCtxSelection([]); }}
              className={`px-2 py-0.5 rounded text-xs font-medium ${ctxSel.length === 0 ? "bg-[var(--border-strong)] text-theme" : ""}`}
              style={ctxSel.length !== 0 ? { backgroundColor: "var(--bg-tertiary)", color: "var(--text-secondary)" } : undefined}>
              All
            </button>
          </Cluster>
          )}
          <Cluster kind="filter" label="Filter" open={openCluster === "filter"} onToggle={() => toggleCluster("filter")}
            folded={isFolded("Filter")} onFold={(f) => setFolded("Filter", f)}
            summary={companyFilter || "All"}>
          <select value={companyFilter} onChange={(e) => setCompanyFilter(e.target.value)}
            className="px-1.5 py-0.5 rounded text-xs" style={{ backgroundColor: "var(--bg-tertiary)", color: "var(--text-secondary)", border: "none" }}>
            <option value="">All companies</option>
            <option value="(no company)">(no company)</option>
            {companies.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          </Cluster>
          {/* The distribution's own switch. It was a bare glyph with no
              border and read as decoration rather than a control, so it
              wears the toolbar's chip shape and carries its name. */}
          <button
            type="button"
            onClick={toggleChart}
            aria-pressed={showChart}
            className="ml-auto shrink-0 inline-flex items-center gap-1 rounded-lg px-1.5 py-1 transition-colors"
            style={showChart
              ? { border: "1px solid var(--accent)", backgroundColor: "var(--bg-active)", color: "var(--text-active)" }
              : { border: "1px solid var(--border)" }}
            title={showChart ? "Hide the distribution — give the log the whole width" : "Show the distribution beside the log"}>
            <span aria-hidden className="inline-flex leading-none"
              style={{ color: showChart ? "var(--text-active)" : "var(--text-tertiary)" }}>
              <Icon name="chart" size={14} />
            </span>
            <span className={CLUSTER_LABEL} style={{ color: "var(--text-tertiary)" }}>Chart</span>
          </button>
        </div>
        {/* One entry row, on one line from 640px up — idle: start or log;
            running: live editor. The hint that used to sit under it lives
            in the fields' tooltips now. */}
        <div key={running ? `run-${running.start}|${running.text}` : "idle"}
          className="@container rounded-lg px-2 py-2 transition-colors"
          /* Running, the row takes the Plan footer's timer colours
             (bg-active, text-active), so the two read as the same timer. */
          style={running
            ? { backgroundColor: "var(--bg-active)", border: "1px solid color-mix(in srgb, var(--accent) 40%, transparent)" }
            : { backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border)" }}>
          {/* Below 17rem — a small phone at a large text size — the times
              keep the first line and the description goes under them with
              Start, rather than squeezing it to nothing or the button off
              the edge. */}
          <div className={`flex items-center flex-nowrap @max-[17rem]:flex-wrap @max-[17rem]:gap-y-1.5 ${wide ? "gap-1.5" : "gap-1"}`}>
            {running && <span className="w-2 h-2 rounded-full bg-[var(--accent)] animate-pulse shrink-0" />}
            {/* The entry's day: a chip that opens a short menu — today,
                yesterday, the five days before, or any date. A menu of its
                own rather than the browser's picker, which does not open
                the same way in every browser or in the desktop app. While a
                timer runs, the day is the running entry's own. */}
            {(() => {
              const today = toISODate(new Date());
              const d = running ? running.date : entryDateVal;
              const full = d === today ? "Today" : fmtDayHeading(d);
              // A phone has room for the day of the month, not the name.
              const label = wide ? full : String(Number(d.slice(8)));
              const daysBack = (n: number) => { const x = new Date(); x.setDate(x.getDate() - n); return toISODate(x); };
              const pick = (iso: string) => { setEntryDateVal(iso); setDateMenuOpen(false); };
              return (
                <div ref={dateMenuRef} className="relative shrink-0">
                  <button type="button" disabled={!!running}
                    onClick={() => setDateMenuOpen((o) => !o)}
                    aria-haspopup="menu" aria-expanded={dateMenuOpen}
                    aria-label={`Entry date: ${full}${running ? "" : " — change"}`}
                    title={running ? `The running entry's day: ${full}` : `${full} — pick the day this entry is for`}
                    className="inline-flex items-center gap-1 px-1.5 py-1 rounded text-xs font-medium num whitespace-nowrap hover:text-[var(--text)] disabled:cursor-default"
                    style={{ ...fieldStyle, color: running ? "var(--text-active)" : "var(--text-secondary)" }}>
                    <Icon name="date" size={12} />
                    {label}
                  </button>
                  {/* The value submitEntry reads. */}
                  <input ref={entryDate} type="hidden" value={d} readOnly />
                  {dateMenuOpen && !running && (
                    <div role="menu" className="absolute left-0 top-full mt-1 z-40 w-44 py-1 rounded-lg shadow-lg"
                      style={{ backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border-strong)" }}>
                      {[0, 1, 2, 3, 4, 5, 6].map((n) => {
                        const iso = daysBack(n);
                        const on = iso === d;
                        return (
                          <button key={iso} type="button" role="menuitemradio" aria-checked={on} onClick={() => pick(iso)}
                            className={`w-full flex items-center gap-2 px-3 text-left text-xs num transition-colors hover:bg-theme-tertiary ${wide ? "py-1.5" : "min-h-[44px]"} ${
                              on ? "text-theme-active font-semibold" : "text-theme"}`}>
                            <span className="w-3 inline-flex">{on && <Icon name="saved" size={12} />}</span>
                            {n === 0 ? "Today" : n === 1 ? `Yesterday · ${fmtDayHeading(iso)}` : fmtDayHeading(iso)}
                          </button>
                        );
                      })}
                      <div className="px-3 pt-1.5 pb-1 mt-1 border-t" style={{ borderColor: "var(--border)" }}>
                        <label className="block text-[10px] mb-1" style={{ color: "var(--text-tertiary)" }}>Another day</label>
                        <input type="date" max={today} value={d}
                          onChange={(e) => { if (e.target.value) pick(e.target.value); }}
                          className="w-full px-1.5 py-1 rounded text-xs num"
                          style={fieldStyle} />
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}
            <input ref={entryStart} placeholder="start" autoComplete="off" defaultValue={running ? running.start : ""}
              onKeyDown={running ? (ev) => { if (ev.key === "Enter") adjustRunningStart(); } : undefined}
              onBlur={running ? adjustRunningStart : undefined}
              title={running ? "Started earlier? Type the real start time and press Enter" : "Start time — leave empty to start now"}
              className={`${wide ? "w-14" : "w-11"} shrink-0 px-1.5 py-1 rounded text-xs num`}
              style={fieldStyle} />
            <input ref={entryEnd} placeholder="end" autoComplete="off" disabled={!!running}
              title="End time — fill it, or a duration, to log a finished activity"
              className={`${wide ? "w-14" : "w-11"} shrink-0 px-1.5 py-1 rounded text-xs num disabled:opacity-40`}
              style={fieldStyle} />
            {running ? (
              <span className={`${wide ? "w-14" : "w-11"} shrink-0 text-center text-xs font-medium num py-1`} style={{ color: "var(--text-active)" }}>{fmtH(running.minutes, false)}h</span>
            ) : (
              <input ref={entryDur} placeholder="dur" autoComplete="off"
                title="Duration, e.g. 1:30 — fill it, or an end time, to log a finished activity"
                className={`${wide ? "w-14" : "w-11"} shrink-0 px-1.5 py-1 rounded text-xs num`}
                style={fieldStyle} />
            )}
            <span aria-hidden className="hidden @max-[17rem]:block basis-full h-0" />
            <input ref={entryText} placeholder={wide ? "what are you doing… (Company/Sub: works inline)" : "activity…"}
              title="What you are doing — Company/Sub: at the start files it" defaultValue={running ? running.text : ""}
              autoComplete="off" autoCorrect="off" spellCheck={false}
              onKeyDown={(ev) => { if (ev.key === "Enter") { if (running) adjustRunningText(); else submitEntry(); } }}
              onBlur={running ? adjustRunningText : undefined}
              className="flex-1 min-w-0 px-2 py-1 rounded text-xs font-medium"
              style={fieldStyle} />
            {running ? (
              <button onClick={stopEntry} aria-label="Stop" title="Stop the timer"
                className="inline-flex items-center justify-center w-7 h-7 rounded bg-theme-tertiary text-theme-secondary hover:text-theme shrink-0"><Icon name="timer-stop" size={14} /></button>
            ) : (
              <button onClick={submitEntry} title="Start now — or, with an end time or duration filled, log it as done"
                aria-label="Start"
                className="inline-flex items-center justify-center w-7 h-7 rounded bg-[var(--accent)] text-on-accent hover:opacity-90 shrink-0"><Icon name="timer-start" size={14} /></button>
            )}
          </div>
        </div>

      </div>

      {/* The log and the distribution side by side: what is selected in one
          decides what the other shows. One column on a narrow screen, where
          two would leave neither readable. */}
      <div className="flex flex-col md:flex-row gap-4 items-start">
        {/* w-full: in the one-column layout items-start would otherwise size
            the log to its longest line and push it past the screen. */}
        <div className="flex-1 min-w-0 w-full space-y-5">
          {/* Entries by day — replay ▶, edit, delete */}
          <div className="space-y-3">
            {byDay.map(([d, es]) => (
              <div key={d}>
                <div className="flex items-center gap-2 text-xs font-semibold mb-1" style={{ color: "var(--text-secondary)" }}>
                  {fmtDayHeading(d)}
                  <span className="num font-normal">{fmtH(es.reduce((n, e) => n + e.minutes, 0), false)}h</span>
                </div>
                <div className="space-y-0.5">
                  {es.map((e) => {
                    const key = `${e.date}|${e.start}|${e.text}`;
                    const { company, sub } = parseEntry(e.text);
                    const area = resolveContext(`${company}: x`, ctxMap, ctxTags);
                    // Nothing to offer on a line with no company (there is no
                    // `/Sub` without one) or a company that has never had a
                    // sub-project — except when this entry is the one that has
                    // it, where the picker is how you take it off again.
                    const subs = [...(subsByCompany.get(company.toLowerCase()) || [])].sort();
                    return (
                      <div key={key} className="group flex items-center gap-2 px-2 py-1 rounded text-xs hover:bg-theme-secondary"
                        style={{ boxShadow: `inset 2px 0 0 ${ctxEdgeColor(area)}` }}>
                        <span className="num shrink-0 flex items-center gap-0.5" style={{ color: "var(--text-secondary)" }}>
                          <InlineEdit value={e.start} display={e.start} title="Click to edit start time"
                            onSave={(v) => saveStart(e, v)} />
                          –
                          <InlineEdit value={e.end || ""} display={e.end || "…"} title="Click to edit end time (empty = running)"
                            onSave={(v) => saveEnd(e, v)} />
                        </span>
                        <InlineEdit value={fmtH(e.minutes, false)} display={fmtH(e.minutes, false)}
                          title="Click to set duration (90, 1:30 or 1h30) — adjusts the end time"
                          className="num shrink-0" style={{ color: "var(--text-tertiary)" }}
                          inputClassName="w-12 px-1 py-0.5 rounded num text-xs"
                          onSave={(v) => saveDuration(e, v)} />
                        <InlineEdit value={e.text} display={e.text} title="Click to edit description"
                          className="flex-1 truncate" style={{ color: "var(--text)" }}
                          inputClassName="flex-1 min-w-0 w-full px-1.5 py-0.5 rounded text-xs"
                          onSave={(v) => saveText(e, v)} />
                        {/* Offered on anything with a company, including a
                            company that has no sub-projects yet — that was the
                            case where the icon simply was not there, and a
                            company's first sub-project is exactly the one you
                            most need to make. */}
                        {company && (namingSubFor === key ? (
                          <input autoFocus placeholder={`new ${company} sub-project`}
                            autoComplete="off" autoCorrect="off" spellCheck={false}
                            onKeyDown={(ev) => {
                              if (ev.key === "Enter") {
                                const v = (ev.target as HTMLInputElement).value.trim();
                                setNamingSubFor(null);
                                if (v) moveEntrySub(e, v);
                              }
                              if (ev.key === "Escape") setNamingSubFor(null);
                            }}
                            onBlur={() => setNamingSubFor(null)}
                            className="w-36 px-1 py-0.5 rounded text-xs shrink-0"
                            style={{ backgroundColor: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)" }} />
                        ) : (
                          <span className="relative inline-flex w-4 h-4 shrink-0 opacity-0 group-hover:opacity-100 text-theme-tertiary hover:text-theme"
                            title={sub ? `${company}/${sub} — file under another sub-project, make a new one, or none` : `File under one of ${company}'s sub-projects, or make the first`}>
                            <Icon name="tag" size={16} />
                            <select value={sub}
                              onChange={(ev) => {
                                if (ev.target.value === NEW_SUB) { setNamingSubFor(key); return; }
                                moveEntrySub(e, ev.target.value);
                              }}
                              className="absolute inset-0 w-4 h-4 opacity-0 cursor-pointer">
                              <option value="">(no sub-project)</option>
                              {subs.map((s) => <option key={s} value={s}>{s}</option>)}
                              <option value={NEW_SUB}>＋ new sub-project…</option>
                            </select>
                          </span>
                        ))}
                        <span className="relative inline-flex w-4 h-4 shrink-0 opacity-0 group-hover:opacity-100 text-theme-tertiary hover:text-theme" title="Move to another date">
                          <Icon name="date" size={16} />
                          <input type="date" defaultValue={e.date}
                            onChange={(ev) => moveEntryDate(e, ev.target.value)}
                            className="absolute inset-0 w-4 h-4 opacity-0 cursor-pointer" />
                        </span>
                        <button onClick={() => startEntry(e.text)} title="Continue this activity now"
                          aria-label="Continue this activity now"
                          className="inline-flex opacity-0 group-hover:opacity-100 text-theme-tertiary hover:text-theme"><Icon name="timer-start" size={16} /></button>
                        <button onClick={() => deleteEntry(e)} title="Delete entry"
                          aria-label="Delete entry"
                          className="inline-flex opacity-0 group-hover:opacity-100 text-theme-tertiary hover:text-[var(--red-text)]"><Icon name="delete" size={16} /></button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
            {byDay.length === 0 && (
              <p className="text-center text-xs py-6" style={{ color: "var(--text-tertiary)" }}>
                No entries for {periodLabel}{companyFilter || ctxSel.length ? " with these filters" : ""}.
              </p>
            )}
          </div>
          {/* Invoice summary */}
          <div className="rounded-lg p-3 space-y-2" style={{ backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border)" }}>
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-xs font-semibold" style={{ color: "var(--text)" }}>Invoice summary</h3>
              <select value={invoiceCompany} onChange={(e) => setInvoiceCompany(e.target.value)}
                className="px-1.5 py-0.5 rounded text-xs" style={{ backgroundColor: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)" }}>
                <option value="">choose company…</option>
                {companies.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <label className="flex items-center gap-1 text-[10px]" style={{ color: "var(--text-secondary)" }}>
                <input type="checkbox" checked={quarterRound} onChange={(e) => setQuarterRound(e.target.checked)} />
                round to 15 min
              </label>
              {invoice && invoice.rows.length > 0 && (
                <button onClick={copyInvoice} className="px-2 py-0.5 rounded bg-[var(--accent)] text-on-accent text-[10px] font-medium hover:opacity-90">
                  {copied ? "Copied ✓" : "Copy as markdown"}
                </button>
              )}
            </div>
            {invoice && invoice.rows.map((r) => (
              <div key={r.date} className="flex items-start gap-2 text-xs">
                <span className="num shrink-0" style={{ color: "var(--text-secondary)" }}>{r.date}</span>
                <span className="num shrink-0" style={{ color: "var(--text)" }}>{fmtH(r.minutes, quarterRound)}h</span>
                <span className="flex-1" style={{ color: "var(--text-secondary)" }}>{r.labels.join("; ")}</span>
              </div>
            ))}
            {invoice && (
              <div className="text-xs font-semibold pt-1 border-t" style={{ color: "var(--text)", borderColor: "var(--border)" }}>
                Total: {fmtH(invoice.total, quarterRound)}h
              </div>
            )}
          </div>

        </div>
        {/* Distribution. Wide, it is its own column beside the log,
            following it down the page from under the sticky head.
            Narrow, there is no room for a second column and it used to
            stack at the end — below the whole log and the invoice, which
            is to say out of sight — so instead it anchors to the bottom
            of the screen and stays there while the log scrolls behind
            it. Both ways it is on screen; the Chart button is the only
            thing that puts it away. */}
        {showChart && (
          <aside
            className={!sideBySide
              ? "w-full sticky bottom-0 z-20"
              : roomyChart
                ? "w-[21rem] xl:w-[25rem] shrink-0 sticky self-start"
                : "w-[14rem] shrink-0 sticky self-start"}
            style={sideBySide ? { top: headH + 8 } : undefined}>
          <div
            className={`rounded-lg p-3 ${sideBySide ? "" : "max-h-[45vh] overflow-y-auto shadow-lg"}`}
            style={{ backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border)" }}>
            {/* Narrow column: the title wraps to three lines if it has to
                share a row with the buttons, so it takes its own. */}
            <div className={`mb-2 gap-1 ${stackLegend ? "flex flex-col items-stretch" : "flex items-center justify-between"}`}>
              <h3 className="text-xs font-semibold" style={{ color: "var(--text)" }}>Distribution — total {fmtH(pieTotal, false)}h</h3>
              <div className={`flex items-center gap-1 shrink-0 ${stackLegend ? "justify-between" : ""}`}>
                <div className="flex items-center gap-0.5">
                  {(["company", "area"] as const).map((k) => (
                    <button key={k} onClick={() => setPieBy(k)}
                      className={`px-1.5 py-0.5 rounded text-[10px] capitalize ${pieBy === k ? "font-semibold" : ""}`}
                      style={pieBy === k ? { backgroundColor: "var(--bg-active-solid)", color: "var(--text)" } : { color: "var(--text-secondary)" }}>
                      {k}
                    </button>
                  ))}
                </div>
                {/* Experiment: the invoice summary from up here, where you
                    are already looking at the company, instead of at the
                    bottom of the log. The one below stays as it was. */}
                <button type="button" onClick={exportInvoice} disabled={!chartCompany}
                  aria-label={exported ? "Copied" : "Export the invoice summary"}
                  className="inline-flex items-center px-1.5 py-0.5 rounded disabled:opacity-40 disabled:cursor-default hover:text-[var(--text)]"
                  style={{ backgroundColor: "var(--bg-tertiary)", color: exported ? "var(--accent)" : "var(--text-secondary)" }}
                  title={chartCompany
                    ? `Copy ${chartCompany}'s invoice summary as markdown, and set the summary below to it`
                    : "Tap a company — Export copies that company's invoice summary"}>
                  <Icon name={exported ? "saved" : "export"} size={14} />
                </button>
              </div>
            </div>
            {pie.length === 0 ? (
              <div className="text-xs py-4 text-center space-y-2" style={{ color: "var(--text-tertiary)" }}>
                <p>No time in this period{companyFilter || ctxSel.length ? " with these filters" : ""}.</p>
                {(companyFilter || ctxSel.length > 0) && (
                  <button
                    onClick={() => { setCompanyFilter(""); setCtxSelState([]); saveCtxSelection([]); setExpandedSlice(null); }}
                    className="px-2 py-1 rounded text-[10px] font-medium text-on-accent"
                    style={{ backgroundColor: "var(--accent)" }}
                  >
                    Clear filters
                  </button>
                )}
              </div>
            ) : (
              <div className={stackLegend ? "flex flex-col items-center gap-2" : "flex items-start gap-4 flex-wrap"}>
                <Donut slices={pie} onHover={setHoverSlice} onSelect={selectSlice} />
                {/* min-w: with less than that beside the donut the legend
                    wraps under it instead of shrinking to percentages. */}
                <div className={`space-y-0.5 ${stackLegend ? "w-full" : "flex-1 min-w-[10rem]"}`}>
                  {pie.map((s) => (
                    <div key={s.label}>
                      <div onClick={() => selectSlice(s.label)}
                        onMouseEnter={() => setHoverSlice(s.label)} onMouseLeave={() => setHoverSlice(null)}
                        className={`flex items-center gap-1.5 text-[10px] cursor-pointer hover:opacity-80 rounded px-0.5 ${expandedSlice === s.label ? "font-semibold" : ""}`}
                        style={expandedSlice === s.label ? { backgroundColor: "var(--bg-tertiary)" } : undefined}
                        title={s.label === "Other" ? undefined : "Tap to filter the entries and show the breakdown"}>
                        <span className="w-2 h-2 rounded-[2px] shrink-0" style={{ backgroundColor: s.color }} />
                        <span className="flex-1 truncate capitalize" style={{ color: "var(--text)" }}>
                          {s.label !== "Other" && <span className="mr-0.5 inline-flex align-middle" style={{ color: "var(--text-tertiary)" }}><Disclosure open={expandedSlice === s.label} size={10} /></span>}
                          {s.label}
                        </span>
                        <span className="num" style={{ color: "var(--text-secondary)" }}>{fmtH(s.minutes, false)}</span>
                        <span className="num w-7 text-right" style={{ color: "var(--text-tertiary)" }}>
                          {Math.round((s.minutes / (pieTotal || 1)) * 100)}%
                        </span>
                      </div>
                      {shownSlice === s.label && breakdown && (
                        <div className="ml-4 border-l pl-2 py-0.5" style={{ borderColor: "var(--border)" }}>
                          {breakdown.map(([name, mins]) => (
                            <div key={name} className="flex items-center gap-1.5 text-[10px]">
                              <span className="flex-1 truncate" style={{ color: "var(--text-secondary)" }}>{name}</span>
                              <span className="num" style={{ color: "var(--text-tertiary)" }}>{fmtH(mins, false)}</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
            <p className="text-[10px] mt-2" style={{ color: "var(--text-tertiary)" }}>
              Tap a slice or row to filter the entries and expand {pieBy === "company" ? "its sub-projects" : "its groups"}; tap again to clear.
            </p>
          </div>
          </aside>
        )}
      </div>

    </div>
  );
}
