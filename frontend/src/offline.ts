import type { BucketTask, DayTasks, Subtask, Task, WeekPlanResponse } from "./api";
import { groupPrefix, stripBucketMeta } from "./contexts";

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
/** left: what was scheduled into a week, as it was when it left. */
export type BucketEdits = { base: BucketSide; mine: BucketSide; left?: Record<string, BucketTask> };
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
const NOTE = `${P}note:`;
const NOTE_EDIT = `${P}note-edit:`;
const ISSUES = `${P}issues`;
const LIMIT = `${P}shaping-limit`;
const FUNNEL = `${P}funnel`;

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
  catch { throw new Error(NO_ROOM); }
}
const NO_ROOM = "Offline — this device has no room left to keep the change";
const drop = (key: string) => { try { localStorage.removeItem(key); } catch { /* blocked */ } };
const keysUnder = (prefix: string) => {
  try { return Object.keys(localStorage).filter((k) => k.startsWith(prefix)); } catch { return []; }
};

/* ── A handle on every task ────────────────────────────────────────
   Week lines have no identity in the file. A handle given when they are read
   follows a task through renames and moves on this device, so a renamed task
   is known to be the same one, and so is one that went to another file. It
   never reaches a file. A task read again keeps the handle it had. */

let counter = 0;
const session = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const withKey = <T extends { k?: string }>(t: T): T => ({ ...t, k: `${session}-${++counter}` });
const withoutKey = <T extends { k?: string }>(t: T): T => { const c = { ...t }; delete c.k; return c; };
const handlesOf = (known: { k?: string; id: string }[]) => {
  const free = new Map<string, string[]>();
  for (const t of known) if (t.k) free.set(t.id, [...(free.get(t.id) || []), t.k]);
  return <T extends { k?: string }>(t: T, id: string): T => {
    const k = free.get(id)?.shift();
    return k ? { ...t, k } : withKey(t);
  };
};
export const keyDays = (days: DayTasks[], before: DayTasks[] = []) => {
  const keyed = handlesOf(before.flatMap((d) => d.tasks.map((t) => ({ k: t.k, id: `${d.day}|${t.text}` }))));
  return days.map((d) => ({ ...d, tasks: d.tasks.map((t) => keyed(t, `${d.day}|${t.text}`)) }));
};
export const unkeyDays = (days: DayTasks[]) => days.map((d) => ({ ...d, tasks: d.tasks.map(withoutKey) }));
export const keyTasks = (tasks: BucketTask[], before: BucketTask[] = []) => {
  const keyed = handlesOf(before.map((t) => ({ k: t.k, id: t.text })));
  return tasks.map((t) => keyed(t, t.text));
};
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
/** Whether the app can open on what this device keeps. */
export const hasPlanHere = () => weekCopy(labelAt(0)) !== null;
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
export const hasNoteEdits = () => keysUnder(NOTE_EDIT).length > 0;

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
  mustWrite(BUCKET_EDITS, { base: before?.base ?? side(base), mine: side(mine), left: before?.left });
  announce();
}

/* ── A day's notes ────────────────────────────────────────────────
   Every change is kept here as it is typed, connected or not, and goes to the
   server from here. The text has a key of its own, unwrapped: it is written
   on every keystroke, and a note can be very long.

   base: the text the edits started from. sent: a version that went to the
   server without an answer. It may have arrived, so the same one goes again
   before anything newer does. */

type NoteEdit = { base: string; sent?: string };
export type NoteKey = string & { readonly note: true };
export const noteKey = (label: string, day: string) =>
  `${label.match(/\d{4}-wk\d+/)?.[0] ?? label}|${day.toLowerCase()}` as NoteKey;
export const noteParts = (key: NoteKey) => { const [week_label, day] = key.split("|"); return { week_label, day }; };
/** What is on screen and settled: what the next edit starts from. */
const shown = new Map<NoteKey, string>();

export function noteHere(key: NoteKey): string | null {
  try { return localStorage.getItem(NOTE + key); } catch { return null; }
}
export const noteEdit = (key: NoteKey) => read<NoteEdit>(NOTE_EDIT + key);
export const noteEdits = () => keysUnder(NOTE_EDIT).map((k) => k.slice(NOTE_EDIT.length) as NoteKey);

/** A note as the server has it, for when the connection goes. */
export function rememberNote(key: NoteKey, text: string) {
  try { localStorage.setItem(NOTE + key, text); } catch { /* full or blocked */ }
  const live = Object.values(weeks()).map((l) => noteKey(l, ""));
  for (const k of keysUnder(NOTE)) {
    const other = k.slice(NOTE.length) as NoteKey;
    if (other !== key && !live.some((l) => other.startsWith(l)) && !noteEdit(other)) drop(k);
  }
}
/** Said by the editor, and only once the text is really on screen: an answer
 *  it left alone, because someone had started typing, is not what those
 *  edits start from. Empty when nothing was kept here; then what is written is
 *  added to the note. */
export const showsNote = (key: NoteKey, text: string) => { if (!noteEdit(key)) shown.set(key, text); };

export function keepNote(key: NoteKey, text: string) {
  const first = !noteEdit(key);
  if (first) mustWrite(NOTE_EDIT + key, { base: shown.get(key) ?? noteHere(key) ?? "" });
  try { localStorage.setItem(NOTE + key, text); }
  catch {
    if (first) drop(NOTE_EDIT + key);
    throw new Error(NO_ROOM);
  }
  if (first) announce();
}
/** What to send now. Null when there is nothing. */
export function noteToSend(key: NoteKey): { base: string; mine: string } | null {
  const edit = noteEdit(key);
  const text = noteHere(key);
  if (!edit || text === null) return null;
  // No room to note it: then it is not sent again as it was, and at worst a
  // line that did arrive is in there twice
  if (edit.sent === undefined) tryWrite(NOTE_EDIT + key, { ...edit, sent: text });
  return { base: edit.base, mine: edit.sent ?? text };
}
/** The server has this version. */
export function settleNote(key: NoteKey, sent: string) {
  shown.set(key, sent);
  if (noteHere(key) === sent) drop(NOTE_EDIT + key);
  else mustWrite(NOTE_EDIT + key, { base: sent });
  announce();
}

/* ── Moves ────────────────────────────────────────────────────────
   A task that goes to another file takes its handle along. That is how the
   server knows it moved, and was not deleted here and thought up there. */

/** Both files or neither. */
function mustWriteAll(writes: [string, unknown][]) {
  const before = writes.map(([key]) => [key, read<unknown>(key)] as const);
  try { for (const [key, value] of writes) mustWrite(key, value); }
  catch (e) {
    for (const [key, value] of before) if (value === null) drop(key); else tryWrite(key, value);
    throw e;
  }
  announce();
}

function weekHeld(label: string | undefined): [string, WeekEdits] {
  const base = weekCopy(label)?.week.days;
  const edits = label ? weekEdits(label) : null;
  if (!edits && !base) throw new Error("Offline — that week isn't on this device yet. Open it once while connected.");
  return [WEEK_EDITS + label, edits ?? { base: base!, mine: base! }];
}
function bucketHeld(): BucketEdits {
  const edits = bucketEdits();
  if (edits) return edits;
  const copy = bucketCopy();
  if (!copy) throw new Error("Offline — the bucket isn't on this device yet. Open it once while connected.");
  const side = { tasks: copy.tasks, pinned_groups: copy.pinned_groups };
  return { base: side, mine: side };
}

/** By its handle: the list on screen can be older than the one kept here. */
function find<T extends { k?: string; text: string }>(tasks: T[], task: T): number {
  const at = task.k ? tasks.findIndex((t) => t.k === task.k) : -1;
  return at >= 0 ? at : tasks.findIndex((t) => t.text === task.text);
}
function without(days: DayTasks[], dayIdx: number, task: Task): [DayTasks[], Task] {
  const at = find(days[dayIdx]?.tasks ?? [], task);
  if (at < 0) throw new Error("That task is no longer there");
  return [days.map((d, i) => i === dayIdx ? { ...d, tasks: d.tasks.filter((_, j) => j !== at) } : d),
    days[dayIdx].tasks[at]];
}
/** After the last task of its own group, else at the end. */
function placed<T extends { text: string }>(tasks: T[], task: T): T[] {
  const group = groupPrefix(task.text).toLowerCase();
  let at = tasks.length;
  if (group) tasks.forEach((t, i) => { if (groupPrefix(t.text).toLowerCase() === group) at = i + 1; });
  return [...tasks.slice(0, at), task, ...tasks.slice(at)];
}

/* The two forms of a task, as the server makes them (_week_task_to_bucket and
   _bucket_task_to_week): the size and the recurrence ride along as tokens. */
const token = (text: string, re: RegExp) => text.match(re)?.[1]?.toLowerCase() ?? "";
function asBucketTask(t: Task, horizon: string): BucketTask {
  const estimate = token(t.text, /~e:?([sml])\b/i) as BucketTask["estimate"];
  const today = new Date().toLocaleDateString("sv");  // local date, ISO form
  return {
    k: t.k, text: stripBucketMeta(t.text), priority: t.priority || "C", horizon: estimate ? horizon : "",
    focused: t.focused, waiting: t.waiting, subtasks: t.subtasks, stage: estimate ? "ready" : "captured", estimate,
    ready_since: estimate ? today : "", stage_entered_at: today,
    recurrence_id: token(t.text, /~r([0-9a-f]{6})\b/i), due_date: token(t.text, /~du(\d{4}-\d{2}-\d{2})\b/i),
  };
}
const weekTask = (t: Partial<Task> & { text: string }): Task => ({
  done: false, source_file: "", context: "", tags: [], priority: "C", pillars: [], subtasks: [],
  focused: false, waiting: false, links: [], clean_text: "", ...t,
});
const asWeekTask = (t: BucketTask): Task => weekTask({
  k: t.k, priority: t.priority || "C", focused: t.focused, waiting: t.waiting, subtasks: t.subtasks,
  text: [stripBucketMeta(t.text), t.estimate && `~e${t.estimate}`, t.recurrence_id && `~r${t.recurrence_id}`,
    t.recurrence_id && t.due_date && `~du${t.due_date}`].filter(Boolean).join(" "),
});

/** The ready gate only stands down in Basic mode, and only if we know it. */
export const rememberFunnel = (on?: boolean) => { if (on !== undefined) tryWrite(FUNNEL, on); };

export function parkHere(label: string | undefined, dayIdx: number, task: Task, horizon: string): number {
  const [key, week] = weekHeld(label);
  const bucket = bucketHeld();
  const [mine, taken] = without(week.mine, dayIdx, task);
  const tasks = placed(bucket.mine.tasks, asBucketTask(taken.k ? taken : withKey(taken), horizon));
  mustWriteAll([[BUCKET_EDITS, { ...bucket, mine: { ...bucket.mine, tasks } }], [key, { ...week, mine }]]);
  return tasks.length;
}

export function scheduleHere(label: string | undefined, dayIdx: number, task: BucketTask): number {
  const [key, week] = weekHeld(label);
  const bucket = bucketHeld();
  const at = find(bucket.mine.tasks, task);
  if (at < 0) throw new Error("That item is no longer in the bucket");
  const held = bucket.mine.tasks[at];
  const item = held.k ? held : withKey(held);
  if (read<boolean>(FUNNEL) !== false && item.stage !== "ready") {
    throw new Error("Only Ready items can be scheduled — give it a next action and a size first");
  }
  const tasks = bucket.mine.tasks.filter((_, i) => i !== at);
  const mine = week.mine.map((d, i) => i === dayIdx ? { ...d, tasks: [...d.tasks, asWeekTask(item)] } : d);
  mustWriteAll([[key, { ...week, mine }],
    [BUCKET_EDITS, { ...bucket, mine: { ...bucket.mine, tasks }, left: { ...bucket.left, [item.k!]: item } }]]);
  return tasks.length;
}

/** k: the handle, when the task leaves the week it was in. */
export type CarriedTask = { text: string; day: string; subtasks: Subtask[]; focused: boolean; waiting: boolean; priority: string; k?: string };
const openTask = (days: DayTasks[], text: string) => {
  const wanted = text.trim().toLowerCase();
  const day = days.findIndex((d) => d.tasks.some((t) => !t.done && t.text.trim().toLowerCase() === wanted));
  return day < 0 ? null : { day, task: days[day].tasks.find((t) => !t.done && t.text.trim().toLowerCase() === wanted)! };
};

/** Put tasks in a week, and take them out of `from` when that is given. */
export function carryHere(tasks: CarriedTask[], label: string | undefined, from?: string) {
  const [key, week] = weekHeld(label);
  const source = from ? weekHeld(from) : null;
  let mine = week.mine;
  let rest = source?.[1].mine ?? [];
  for (const { day, ...t } of tasks) {
    const was = source && openTask(rest, t.text);
    if (was) rest = without(rest, was.day, was.task)[0];
    const carried = weekTask({ ...t, priority: t.priority || "C", k: was?.task.k ?? t.k });
    mine = mine.map((d) => d.day.toLowerCase() === day.toLowerCase()
      ? { ...d, tasks: placed(d.tasks, carried.k ? carried : withKey(carried)) } : d);
  }
  mustWriteAll([[key, { ...week, mine }], ...(source ? [[source[0], { ...source[1], mine: rest }] as [string, unknown]] : [])]);
}

export function resolveHere(text: string, label: string | undefined, action: "done" | "delete") {
  const [key, week] = weekHeld(label);
  const was = openTask(week.mine, text);
  if (!was) throw new Error("Task not found in source week");
  const mine = action === "delete" ? without(week.mine, was.day, was.task)[0]
    : week.mine.map((d) => ({ ...d, tasks: d.tasks.map((t) => t === was.task ? { ...t, done: true } : t) }));
  mustWriteAll([[key, { ...week, mine }]]);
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
    else tryWrite(key, { ...now, base: was.mine });
  };
  // The copies too: they are what shows if the connection goes again before
  // the files have been re-read
  for (const w of sent.weeks) {
    settle(WEEK_EDITS + w.week_label, w);
    patchWeek(w.week_label, { days: w.mine });
  }
  if (sent.bucket) {
    settle(BUCKET_EDITS, sent.bucket);
    rememberBucket(sent.bucket.mine);
  }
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
  // While connected a note is saved as you type; that is not worth a symbol
  waiting: hasEdits() || ((live.offline || live.error !== "") && hasNoteEdits()),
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
