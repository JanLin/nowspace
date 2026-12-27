import type { BucketTask, DayTasks, Task, WeekPlanResponse } from "./api";

/* What this device keeps so the plan can be edited without a connection.

   Two things per file. The copy is the file as the server last had it. The
   edits are a pair: the version they started from, and the version they led
   to. The server gets both on reconnect and works out what changed, so work
   done elsewhere in the meantime is merged with, never replaced
   (backend/offline_merge.py).

   localStorage on purpose: a write is finished when the call returns, so an
   edit survives the app being closed the moment after it was made. */

/** The timestamp of anything read or saved without a connection. Older than
 *  every file, so no save that carries it can pass for up to date. */
export const OFFLINE_MTIME = -1;

export type BucketSide = { tasks: BucketTask[]; pinned_groups: string[] };
export type WeekEdits = { base: DayTasks[]; mine: DayTasks[] };
export type BucketEdits = { base: BucketSide; mine: BucketSide };
type WeekCopy = { week: WeekPlanResponse; at: string };
type BucketCopy = BucketSide & { at: string };

/** Something a sync could not settle by itself. */
export type SyncIssue = {
  id: string;
  /** "text": changed in both places, a choice. "refused": a rule said no. */
  kind: "text" | "refused";
  week?: string;   // week label; absent = the bucket
  day?: string;
  task: Task | BucketTask;  // as it stands in the file
  mine?: string;            // text: what it was changed to here
  reason?: string;          // refused: why
};

const P = "nowspace-offline:";
const WEEK_COPY = `${P}week:`;
const WEEK_EDITS = `${P}week-edits:`;
const BUCKET_COPY = `${P}bucket`;
const BUCKET_EDITS = `${P}bucket-edits`;
const WEEKS = `${P}weeks`;
const ISSUES = `${P}issues`;
const LIMIT = `${P}shaping-limit`;

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) as T : null;
  } catch { return null; }
}
/** A copy is a convenience: no room for it is not worth an error. */
function tryWrite(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* full or blocked */ }
}
/** An edit is not: say so, so the screen keeps it as unsaved. */
function mustWrite(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch { throw new Error("Offline — this device has no room left to keep the change"); }
}
const drop = (key: string) => { try { localStorage.removeItem(key); } catch { /* blocked */ } };
const keysUnder = (prefix: string) => {
  try { return Object.keys(localStorage).filter((k) => k.startsWith(prefix)); } catch { return []; }
};

/* ── A handle on every task ────────────────────────────────────────
   Week lines have no identity in the file. A handle given when they are read
   follows a task through renames and moves on this device, so a renamed task
   is known to be the same one. It never reaches a file. */

let counter = 0;
const session = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const withKey = <T extends { k?: string }>(t: T): T => ({ ...t, k: `${session}-${++counter}` });
const withoutKey = <T extends { k?: string }>(t: T): T => { const c = { ...t }; delete c.k; return c; };
export const keyDays = (days: DayTasks[]) => days.map((d) => ({ ...d, tasks: d.tasks.map(withKey) }));
export const unkeyDays = (days: DayTasks[]) => days.map((d) => ({ ...d, tasks: d.tasks.map(withoutKey) }));
export const keyTasks = (tasks: BucketTask[]) => tasks.map(withKey);
export const unkeyTasks = (tasks: BucketTask[]) => tasks.map(withoutKey);

/* ── Copies ───────────────────────────────────────────────────────── */

/** Which week "this week" and "next week" were when last read online. The
 *  calendar has no say: moving to a new week takes a connection. */
const weeks = () => read<Record<string, string>>(WEEKS) || {};
export const labelAt = (offset: number): string | undefined => weeks()[offset];

export function rememberWeek(week: WeekPlanResponse) {
  if (week.offset !== 0 && week.offset !== 1) return;
  const known = weeks();
  if (week.offset === 0 && known[0] !== week.week_label) delete known[1];
  known[week.offset] = week.week_label;
  tryWrite(WEEKS, known);
  tryWrite(WEEK_COPY + week.week_label, { week, at: new Date().toISOString() });
  const live = new Set(Object.values(known).map((l) => WEEK_COPY + l));
  for (const k of keysUnder(WEEK_COPY)) if (!live.has(k)) drop(k);
}
export const weekCopy = (label?: string) => label ? read<WeekCopy>(WEEK_COPY + label) : null;
export function patchWeek(label: string | undefined, patch: Partial<WeekPlanResponse>) {
  const copy = weekCopy(label);
  if (copy) tryWrite(WEEK_COPY + label, { week: { ...copy.week, ...patch }, at: new Date().toISOString() });
}
export const rememberBucket = (b: BucketSide) =>
  tryWrite(BUCKET_COPY, { tasks: b.tasks, pinned_groups: b.pinned_groups, at: new Date().toISOString() });
export const bucketCopy = () => read<BucketCopy>(BUCKET_COPY);

/* ── Edits ────────────────────────────────────────────────────────── */

export const weekEdits = (label: string) => read<WeekEdits>(WEEK_EDITS + label);
export const bucketEdits = () => read<BucketEdits>(BUCKET_EDITS);
export const hasEdits = () => keysUnder(WEEK_EDITS).length > 0 || bucketEdits() !== null;

/** Keep a week as edited. The first edit fixes what it started from. */
export function keepWeek(label: string, base: DayTasks[], mine: DayTasks[]) {
  mustWrite(WEEK_EDITS + label, { base: weekEdits(label)?.base ?? base, mine });
  announce();
}

export function keepBucket(base: BucketSide, mine: BucketSide) {
  const before = bucketEdits();
  const no = refusal((before?.mine ?? base).tasks, mine.tasks);
  if (no) throw new Error(no);
  const side = (b: BucketSide) => ({ tasks: b.tasks, pinned_groups: b.pinned_groups });
  mustWrite(BUCKET_EDITS, { base: before?.base ?? side(base), mine: side(mine) });
  announce();
}

/* The funnel's gates, as the server applies them (_validate_funnel_save).
   A limit that only held with a connection would not be a limit. */
export const rememberShapingLimit = (n?: number) => { if (n) tryWrite(LIMIT, n); };
const plain = (text: string) => text.replace(/\s*~\S+/g, "").trim();

export function refusal(before: BucketTask[], after: BucketTask[]): string | null {
  const byKey = new Map(before.filter((t) => t.k).map((t) => [t.k, t]));
  const byText = new Map(before.map((t) => [plain(t.text), t]));
  for (const t of after) {
    const stage = t.stage || "captured";
    const was = (t.k && byKey.get(t.k)) || byText.get(plain(t.text));
    if (was && (was.stage || "captured") === stage) continue;
    const name = `“${plain(t.text)}”`;
    if (stage === "binding") {
      if (t.recurrence_id) return `${name}: a recurring copy can't enter Shaping. It needs its template edited instead`;
      const q = (t.question || "").trim();
      if (q.length < 2 || !q.endsWith("?")) return `${name}: a Shaping item needs its question, ending in "?"`;
    }
    if (stage === "ready" && !t.estimate) return `${name}: Ready needs a size estimate (s/m/l)`;
    if (stage === "dormant" && !t.wake_date) return `${name}: Dormant needs a wake date`;
    if (stage === "discarded" && !t.discard_reason) return `${name}: Discarded needs a reason`;
  }
  const limit = read<number>(LIMIT) ?? 4;
  const shaping = (list: BucketTask[]) => list.filter((t) => t.stage === "binding").length;
  if (shaping(after) > limit && shaping(after) > shaping(before)) {
    return `Shaping holds at most ${limit} items — resolve one first (Ready, Dormant or Discarded)`;
  }
  return null;
}

/** Everything waiting, as it goes to the server. */
export function collectEdits() {
  return {
    weeks: keysUnder(WEEK_EDITS).map((key) => ({
      week_label: key.slice(WEEK_EDITS.length), ...read<WeekEdits>(key)!,
    })).filter((w) => w.base && w.mine),
    bucket: bucketEdits(),
  };
}

/** The server has these. An edit made while they were on their way stays,
 *  and what was sent is what it now starts from. */
export function settleEdits(sent: ReturnType<typeof collectEdits>) {
  const settle = <T,>(key: string, was: { mine: T }) => {
    const now = read<{ base: T; mine: T }>(key);
    if (!now) return;
    if (JSON.stringify(now.mine) === JSON.stringify(was.mine)) drop(key);
    else tryWrite(key, { base: was.mine, mine: now.mine });
  };
  for (const w of sent.weeks) settle(WEEK_EDITS + w.week_label, w);
  if (sent.bucket) settle(BUCKET_EDITS, sent.bucket);
}

/* ── What the header shows ────────────────────────────────────────── */

export type OfflineStatus = {
  offline: boolean;
  /** Edits are waiting for a connection. */
  waiting: boolean;
  syncing: boolean;
  /** When the plan on this device was last read from the server. */
  at: string | null;
  issues: SyncIssue[];
  /** Reached the server, and it would not take the edits. */
  error: string;
};

let live = { offline: false, syncing: false, error: "" };
const compute = (): OfflineStatus => ({
  ...live,
  waiting: hasEdits(),
  at: weekCopy(labelAt(0))?.at ?? null,
  issues: read<SyncIssue[]>(ISSUES) || [],
});
let snapshot = compute();
const listeners = new Set<() => void>();
function announce() {
  snapshot = compute();
  listeners.forEach((l) => l());
}
export const offlineStatus = () => snapshot;
export const onOfflineStatus = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export function setStatus(patch: Partial<typeof live>) {
  live = { ...live, ...patch };
  announce();
}

export function addIssues(found: Omit<SyncIssue, "id">[]) {
  const all = read<SyncIssue[]>(ISSUES) || [];
  for (const issue of found) {
    const id = [issue.kind, issue.week || "bucket", issue.task.text, issue.mine || issue.reason].join("|");
    if (!all.some((i) => i.id === id)) all.push({ ...issue, id });
  }
  tryWrite(ISSUES, all);
  announce();
}
export function dropIssue(id: string) {
  tryWrite(ISSUES, (read<SyncIssue[]>(ISSUES) || []).filter((i) => i.id !== id));
  announce();
}
