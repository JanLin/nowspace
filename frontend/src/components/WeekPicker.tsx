import { useState } from "react";

/* A calendar for getting back to an earlier week.
 *
 * The « » arrows on the toolbar step one week at a time, which is right for
 * last week and useless for a week in March. This is the other gesture:
 * press the week label, see the weeks as a calendar, and go straight there —
 * by week number if you are after the week, by day if you are after the day.
 *
 * It only ever looks back. One week forward is the whole future the app
 * admits to (the week file is the plan; next week is where work waits), so
 * anything after next Sunday is not offered rather than offered and refused.
 */

const DAY_MS = 86400000;
const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** `d` shifted by whole days, through the constructor rather than by adding
 *  milliseconds: a week is not always 7 × 24 h. Adding 7 days of ms across
 *  the October clock change landed an hour short, on the Sunday before —
 *  which gave that row the previous week's number, twice. */
function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
}

/** Monday of the week containing `d`, at local midnight. */
function mondayOf(d: Date): Date {
  const m = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  m.setDate(m.getDate() - ((m.getDay() + 6) % 7));
  return m;
}

/** ISO year and week of `d` — the same arithmetic the week label uses. */
export function isoWeekOf(d: Date): { year: number; week: number } {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((t.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return { year: t.getUTCFullYear(), week };
}

/** "2026-wk07" — how the week files and the archive name a week. */
export function weekLabelOf(d: Date): string {
  const { year, week } = isoWeekOf(d);
  return `${year}-wk${String(week).padStart(2, "0")}`;
}

export default function WeekPicker({
  weekOffset,
  selectedDayIdx,
  available,
  onPick,
}: {
  /** The week being viewed, as an offset from the live week. */
  weekOffset: number;
  /** The day being viewed, Monday = 0 — kept when you pick a week number. */
  selectedDayIdx: number;
  /** Week labels that have a file. null = an older backend that cannot say,
   *  in which case every week is offered rather than wrongly greyed out. */
  available: Set<string> | null;
  /** Jump: a week on its own, or a week and a day. */
  onPick: (offset: number, dayIdx?: number) => void;
}) {
  const today = new Date();
  const thisMonday = mondayOf(today);
  // The last day the app will look at: Sunday of next week.
  const maxMonday = addDays(thisMonday, 7);
  const todayISO = `${today.getFullYear()}-${today.getMonth()}-${today.getDate()}`;

  // Open on the month of the week you are looking at, not on the month of
  // today — stepping back two weeks and opening the picker again should
  // carry on from where you are.
  const viewedMonday = addDays(thisMonday, weekOffset * 7);
  const [cursor, setCursor] = useState({ y: viewedMonday.getFullYear(), m: viewedMonday.getMonth() });

  // Rounded, so the hour a clock change adds or removes cannot shift a week.
  const offsetOfMonday = (monday: Date) =>
    Math.round((monday.getTime() - thisMonday.getTime()) / (7 * DAY_MS));

  // Rows: every week touching the displayed month, Monday first.
  const monthEnd = new Date(cursor.y, cursor.m + 1, 0);
  const rows: Date[] = [];
  for (let m = mondayOf(new Date(cursor.y, cursor.m, 1)); m <= monthEnd; m = addDays(m, 7)) {
    rows.push(m);
  }

  // Forward is capped at the month holding next week's Sunday, so the
  // arrow stops where the weeks stop rather than opening empty months.
  const maxSunday = addDays(maxMonday, 6);
  const atForwardEdge =
    cursor.y > maxSunday.getFullYear() ||
    (cursor.y === maxSunday.getFullYear() && cursor.m >= maxSunday.getMonth());

  const step = (months: number) => {
    const d = new Date(cursor.y, cursor.m + months, 1);
    const limit = new Date(maxSunday.getFullYear(), maxSunday.getMonth(), 1);
    setCursor(d > limit ? { y: limit.getFullYear(), m: limit.getMonth() } : { y: d.getFullYear(), m: d.getMonth() });
  };

  const navBtn = (label: string, months: number, disabled: boolean, title: string) => (
    <button
      onClick={(e) => { e.stopPropagation(); step(months); }}
      disabled={disabled}
      title={title}
      className="px-1.5 py-0.5 rounded text-xs hover:bg-theme-active hover:text-theme-active disabled:opacity-20 disabled:hover:bg-transparent transition-colors"
      style={{ color: "var(--text-secondary)" }}
    >
      {label}
    </button>
  );

  return (
    <div
      className="absolute left-0 top-full mt-1 z-40 rounded-lg shadow-lg p-2"
      style={{ backgroundColor: "var(--card)", border: "1px solid var(--border)" }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {/* Month, and the way back through the months and years */}
      <div className="flex items-center justify-between gap-1 mb-1.5">
        <div className="flex items-center">
          {navBtn("«", -12, false, "A year back")}
          {navBtn("‹", -1, false, "A month back")}
        </div>
        <span className="text-xs font-medium whitespace-nowrap" style={{ color: "var(--text)" }}>
          {MONTHS[cursor.m]} {cursor.y}
        </span>
        <div className="flex items-center">
          {navBtn("›", 1, atForwardEdge, "A month on")}
          {navBtn("»", 12, atForwardEdge, "A year on")}
        </div>
      </div>

      <div className="grid grid-cols-[2.1rem_repeat(7,1.75rem)] gap-0.5">
        <div className="text-[10px] font-medium text-center pb-0.5" style={{ color: "var(--text-secondary)" }}>wk</div>
        {WEEKDAYS.map((d) => (
          <div key={d} className="text-[10px] font-medium text-center pb-0.5" style={{ color: "var(--text-secondary)" }}>
            {d}
          </div>
        ))}

        {rows.map((monday) => {
          const { week } = isoWeekOf(monday);
          const label = weekLabelOf(monday);
          const offset = offsetOfMonday(monday);
          const tooFar = monday > maxMonday;
          // An older backend cannot list the weeks; then nothing is greyed.
          const hasFile = !available || available.has(label);
          const weekOpen = !tooFar && hasFile;
          const isViewed = offset === weekOffset;

          return (
            <div key={label} className="contents">
              <button
                onClick={(e) => { e.stopPropagation(); if (weekOpen) onPick(offset, selectedDayIdx); }}
                disabled={!weekOpen}
                title={
                  tooFar ? "Further ahead than next week — not planned here"
                    : !hasFile ? `Week ${week} — no week file for it`
                    : `Week ${week} — keep ${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][selectedDayIdx]}`
                }
                className={`text-[11px] font-medium rounded py-0.5 transition-colors ${
                  isViewed ? "bg-[var(--accent)] text-on-accent" : weekOpen ? "hover:bg-theme-active hover:text-theme-active" : ""
                }`}
                style={!isViewed ? { color: weekOpen ? "var(--text-secondary)" : "var(--text-tertiary, var(--text-secondary))", opacity: weekOpen ? 1 : 0.3 } : undefined}
              >
                {week}
              </button>

              {Array.from({ length: 7 }, (_, i) => {
                const d = addDays(monday, i);
                const beyond = d > maxSunday;
                const open = !beyond && hasFile;
                const outside = d.getMonth() !== cursor.m;
                const isToday = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` === todayISO;
                const isHere = offset === weekOffset && i === selectedDayIdx;
                return (
                  <button
                    key={i}
                    onClick={(e) => { e.stopPropagation(); if (open) onPick(offset, i); }}
                    disabled={!open}
                    title={open ? d.toDateString() : `${d.toDateString()} — nothing to open`}
                    className={`text-[11px] rounded py-0.5 transition-colors ${
                      isHere ? "bg-[var(--accent)] text-on-accent font-medium"
                        : isToday ? "bg-theme-active text-theme-active font-medium"
                        : open ? "hover:bg-theme-active hover:text-theme-active" : ""
                    }`}
                    style={!isHere && !isToday
                      ? { color: "var(--text)", opacity: !open ? 0.2 : outside ? 0.45 : 1 }
                      : undefined}
                  >
                    {d.getDate()}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>

      <div className="text-[10px] mt-1.5 pt-1.5 leading-snug" style={{ borderTop: "1px solid var(--border)", color: "var(--text-secondary)" }}>
        A week number opens the week · a date opens that day
      </div>
    </div>
  );
}
