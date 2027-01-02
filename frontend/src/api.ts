import * as store from "./offline";
import { OFFLINE_MTIME, type SyncIssue } from "./offline";

// API base: dev talks to the local uvicorn; the Tauri app talks to its
// bundled sidecar; a production build served by the backend itself uses
// relative URLs, so it works from any host (LAN, Tailscale, phone).
// VITE_API_URL overrides everything (e.g. the staging setup).
const BASE_URL = import.meta.env.VITE_API_URL || (import.meta.env.DEV ? "http://localhost:8000" : __API_BASE__);

// Offline awareness: the service worker marks cache-fallback responses
// with X-Nowspace-Offline, and without one a request simply fails. Both mean
// the server cannot be reached, whatever the device says about its network.
/** True when the last answer came from the cache instead of the server. */
export const isOffline = () => store.offlineStatus().offline;
/** Edits have reached the server, or it can be reached again: re-read. */
export const SYNCED_EVENT = "nowspace-synced";

class OfflineError extends Error {}

function setOffline(state: boolean) {
  if (state === isOffline()) return;
  store.setStatus({ offline: state });
  if (state) setTimeout(probe, 3000);  // a single lost request is not an outage
  else void syncNow().then(() => window.dispatchEvent(new CustomEvent(SYNCED_EVENT)));
}

/** No answer, or only a proxy's (tailscale serve) for a server that is down.
 *  Nowspace itself never sends these. The service worker reads them the same. */
const serverDown = (res: Response) => res.status >= 502 && res.status <= 504;

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      headers: { "Content-Type": "application/json" },
      ...options,
    });
    if (serverDown(res)) throw new Error("server down");
  } catch {
    setOffline(true);
    const method = (options?.method || "GET").toUpperCase();
    throw new OfflineError(method !== "GET"
      ? "Offline — this change needs a connection"
      : "Offline — this isn't kept on this device");
  }
  setOffline(res.headers.get("X-Nowspace-Offline") !== null);
  if (!res.ok) {
    const err = await res.json().catch(() => ({ detail: res.statusText }));
    throw new Error(err.detail || res.statusText);
  }
  return res.json();
}

/** For the writes that can wait on this device: a connection that hangs, as
 *  with a VPN that is down, counts as none. */
const soon = (ms = 10000) => ({ signal: AbortSignal.timeout(ms) });

/* Finding the way back. The device's own "online" event only says there is a
   network, so the server is asked. */
let probing = false;
async function probe() {
  if (probing || document.hidden || !(isOffline() || store.hasEdits() || store.hasNoteEdits())) return;
  probing = true;
  try {
    await request("/health", soon(8000));
    if (!isOffline()) await syncNow();
  } catch { /* still away */ } finally { probing = false; }
}
setInterval(probe, 15000);
window.addEventListener("online", probe);
window.addEventListener("focus", probe);
document.addEventListener("visibilitychange", probe);

type SyncAnswer = {
  weeks: { week_label: string; conflicts: { day: string; task: Task; mine: string }[] }[];
  bucket: { conflicts: { task: BucketTask; mine: string }[]; refused: { task: BucketTask; reason: string }[] } | null;
  /** week: where the task is now; "" is the bucket. */
  moves_refused: { week: string; day: string; task: Task | BucketTask; reason: string }[];
};
const postSync = (body: Pick<ReturnType<typeof store.collectEdits>, "weeks" | "bucket">) =>
  request<SyncAnswer>("/plan/sync", {
    method: "POST", body: JSON.stringify({ ...body, schema_version: CLIENT_SCHEMA_VERSION }), ...soon(20000),
  });

/** Hand over what was edited offline. Safe to repeat: the server recognises
 *  edits it already has, so a lost answer costs nothing. */
let syncing: Promise<void> | null = null;
function syncNow(): Promise<void> {
  if (syncing) return syncing;
  if (!store.hasEdits() && !store.hasNoteEdits()) return Promise.resolve();
  const plan = store.hasEdits();  // notes alone are not worth a symbol
  syncing = (async () => {
    store.setStatus({ syncing: plan, error: "" });
    try {
      await sendNotes();
      if (!store.hasEdits()) return;
      const sent = store.collectEdits();
      const r = await postSync(sent);
      store.settleEdits(sent);
      const issues: Omit<SyncIssue, "id">[] = [];
      for (const w of r.weeks) for (const c of w.conflicts) issues.push({ kind: "text", week: w.week_label, ...c });
      for (const c of r.bucket?.conflicts || []) issues.push({ kind: "text", ...c });
      for (const c of r.bucket?.refused || []) issues.push({ kind: "refused", ...c });
      for (const c of r.moves_refused) issues.push({ kind: "refused", ...c, week: c.week || undefined });
      store.addIssues(issues);
      window.dispatchEvent(new CustomEvent(SYNCED_EVENT));
    } catch (e) {
      if (!(e instanceof OfflineError)) store.setStatus({ error: e instanceof Error ? e.message : "Sync failed" });
    } finally {
      syncing = null;
      store.setStatus({ syncing: false });
    }
  })();
  return syncing;
}

/* ── A day's notes ─────────────────────────────────────────────────── */

/** A save changed what is in the note beyond what was sent: it was also
 *  written somewhere else. */
export const NOTE_MERGED_EVENT = "nowspace-note-merged";

/** Send the notes that were edited, one at a time: two saves of one note under
 *  way together would each be merged as if the other were someone else's. */
let sendingNotes: Promise<void> | null = null;
export function sendNotes(): Promise<void> {
  return sendingNotes ??= (async () => {
    for (const key of store.noteEdits()) {
      // Twice when an earlier version was still without an answer
      const unanswered = store.noteEdit(key)?.sent !== undefined;
      for (let i = 0; i < (unanswered ? 2 : 1); i++) {
        const body = store.noteToSend(key);
        if (!body) break;
        const r = await request<{ content: string }>("/plan/notes/sync", {
          method: "POST", body: JSON.stringify({ ...store.noteParts(key), ...body }), ...soon(20000),
        });
        store.settleNote(key, body.mine);
        if (r.content !== body.mine.trim()) {
          window.dispatchEvent(new CustomEvent(NOTE_MERGED_EVENT, { detail: { key } }));
        }
      }
    }
  })().finally(() => { sendingNotes = null; });
}

/** A day's notes to write in. Without a key they can only be saved as they
 *  were before: a past week, which needs a connection. */
async function openNotes(day: string, offset: number): Promise<{ key?: store.NoteKey; content: string; missing?: boolean }> {
  let res: DayNotesResponse | null = null;
  let failed: unknown;
  try { res = await api.getNotes(day, offset); } catch (e) { failed = e; }
  if (offset < 0) { if (res) return { content: res.content || "" }; throw failed; }
  const label = (isOffline() ? store.labelAt(offset) : undefined) ?? res?.week_label ?? store.labelAt(offset);
  if (!label) { if (res) return { content: res.content || "" }; throw failed; }
  const key = store.noteKey(label, day);
  // Kept by the service worker under "this week", when that was another one
  if (isOffline() && res?.week_label && store.noteKey(res.week_label, day) !== key) res = null;
  const here = store.noteHere(key);
  if (here !== null && (isOffline() || !res || store.noteEdit(key))) {
    if (!isOffline()) void syncNow();
    return { key, content: here };
  }
  if (res) { store.rememberNote(key, res.content || ""); return { key, content: res.content || "" }; }
  return { key, content: "", missing: failed instanceof OfflineError };
}

/** Settle one issue. Keeping this device's text is itself a sync, of a single
 *  renamed task, so it finds the task wherever it is by now. */
export async function settleIssue(issue: SyncIssue, keepMine: boolean) {
  if (keepMine && issue.mine) {
    const was = { ...issue.task, k: "one" };
    const now = { ...was, text: issue.mine };
    await postSync(issue.week
      ? { weeks: [{ week_label: issue.week, base: [{ day: issue.day || "", heading: "", tasks: [was as Task] }],
          mine: [{ day: issue.day || "", heading: "", tasks: [now as Task] }] }], bucket: null }
      : { weeks: [], bucket: { base: { tasks: [was as BucketTask], pinned_groups: [] },
          mine: { tasks: [now as BucketTask], pinned_groups: [] } } });
  }
  store.dropIssue(issue.id);
  window.dispatchEvent(new CustomEvent("bucket-changed"));
  window.dispatchEvent(new CustomEvent(SYNCED_EVENT));
}

/* ── Week and bucket, with or without a connection ────────────────── */

function weekHere(offset: number): WeekPlanResponse | null {
  const copy = store.weekCopy(store.labelAt(offset));
  if (!copy) return null;
  return { ...copy.week, offset, days: store.weekEdits(copy.week.week_label)?.mine ?? copy.week.days };
}

async function getWeek(offset: number): Promise<WeekPlanResponse> {
  const read = () => request<WeekPlanResponse>(`/plan/week?offset=${offset}`);
  if (offset < 0) return read();
  if (isOffline()) {
    const here = weekHere(offset);
    if (here) { void probe(); return here; }
  }
  let week: WeekPlanResponse;
  try {
    week = await read();
    // Edits go in first: reading past them would show the plan without them
    if (!isOffline() && store.weekEdits(week.week_label)) { await syncNow(); week = await read(); }
  } catch (e) {
    const here = e instanceof OfflineError ? weekHere(offset) : null;
    if (here) return here;
    throw e;
  }
  if (isOffline()) return weekHere(offset) ?? week;
  week = { ...week, offset, days: store.keyDays(week.days, store.weekCopy(week.week_label)?.week.days) };
  store.rememberWeek(week);
  if (offset === 0) void keepNextWeek();
  const edits = store.weekEdits(week.week_label);  // the server would not take them
  return edits ? { ...week, days: edits.mine } : week;
}

/** Next week comes along with this one, if there is one, so that it is here
 *  when the connection is not. */
let nextWeekAt = 0;
async function keepNextWeek() {
  if (store.weekCopy(store.labelAt(1)) && Date.now() - nextWeekAt < 5 * 60000) return;
  nextWeekAt = Date.now();
  try {
    const r = await request<{ weeks: string[]; current: string }>("/plan/weeks");
    if (!isOffline() && r.weeks.some((w) => w > r.current)) await getWeek(1);
  } catch { /* next time */ }
}

async function saveWeek(days: DayTasks[], offset: number, expectedMtime: number | null | undefined,
  allowArchive: boolean, from?: { label: string; base: DayTasks[] | null }): Promise<{ status: string; mtime?: number }> {
  const keep = (): { status: string; mtime?: number } => {
    store.keepWeek(from!.label, from!.base!, days);
    if (!isOffline()) void syncNow();
    return { status: "kept", mtime: OFFLINE_MTIME };
  };
  const canKeep = offset >= 0 && !!from?.base;
  if (canKeep && (isOffline() || expectedMtime === OFFLINE_MTIME || store.weekEdits(from!.label))) return keep();
  try {
    const r = await request<{ status: string; mtime?: number }>("/plan/save-week", {
      method: "POST",
      body: JSON.stringify({ days: store.unkeyDays(days), offset, expected_mtime: expectedMtime ?? null, allow_archive: allowArchive }),
      ...soon(),
    });
    if (from && offset >= 0) store.patchWeek(from.label, { days });
    return r;
  } catch (e) {
    if (e instanceof OfflineError && canKeep) return keep();
    throw e;
  }
}

function bucketHere(): BucketResponse | null {
  const b = store.bucketEdits()?.mine ?? store.bucketCopy();
  return b ? { tasks: b.tasks, pinned_groups: b.pinned_groups, mtime: OFFLINE_MTIME } : null;
}

async function getBucket(): Promise<BucketResponse> {
  const read = () => request<BucketResponse>("/plan/bucket");
  if (isOffline()) {
    const here = bucketHere();
    if (here) { void probe(); return here; }
  }
  let bucket: BucketResponse;
  try {
    if (store.bucketEdits()) await syncNow();
    bucket = await read();
  } catch (e) {
    const here = e instanceof OfflineError ? bucketHere() : null;
    if (here) return here;
    throw e;
  }
  if (isOffline()) return bucketHere() ?? { ...bucket, mtime: OFFLINE_MTIME };
  bucket = { ...bucket, tasks: store.keyTasks(bucket.tasks, store.bucketCopy()?.tasks) };
  store.rememberBucket(bucket);
  return store.bucketEdits() ? bucketHere()! : bucket;
}

async function saveBucket(tasks: BucketTask[], pinned_groups: string[], expectedMtime?: number | null,
  base?: store.BucketSide | null): Promise<{ status: string; mtime?: number }> {
  const keep = (): { status: string; mtime?: number } => {
    store.keepBucket(base!, { tasks, pinned_groups });
    if (!isOffline()) void syncNow();
    return { status: "kept", mtime: OFFLINE_MTIME };
  };
  if (base && (isOffline() || expectedMtime === OFFLINE_MTIME || store.bucketEdits())) return keep();
  try {
    const r = await request<{ status: string; mtime?: number }>("/plan/bucket/save", {
      method: "POST",
      body: JSON.stringify({
        tasks: store.unkeyTasks(tasks), pinned_groups, expected_mtime: expectedMtime ?? null,
        schema_version: CLIENT_SCHEMA_VERSION,
      }),
      ...soon(),
    });
    store.rememberBucket({ tasks, pinned_groups });
    return r;
  } catch (e) {
    if (e instanceof OfflineError && base) return keep();
    throw e;
  }
}

/** Move a task between files. The server takes one by its place in the file,
 *  so while either file has edits waiting here, the move joins them. */
async function move<T>(offsets: number[], path: string, body: object, here: () => T, alsoBucket = true): Promise<T> {
  const possible = offsets.every((o) => o >= 0);
  const waiting = (alsoBucket && store.bucketEdits()) || offsets.some((o) => store.weekEdits(store.labelAt(o) || ""));
  if (possible && (isOffline() || waiting)) {
    const r = here();
    if (!isOffline()) void syncNow();
    return r;
  }
  try {
    const r = await request<T>(path, { method: "POST", body: JSON.stringify(body), ...(possible ? soon() : {}) });
    // The copies kept here have to know, should the connection go next
    for (const o of offsets) if (o >= 0) void getWeek(o).catch(() => {});
    return r;
  } catch (e) {
    // It may have arrived, and only the answer got lost: the sync will see
    if (e instanceof OfflineError && possible) return here();
    throw e;
  }
}

export interface Subtask {
  text: string;
  done: boolean;
}

export interface TaskLink {
  name: string;
  display_text?: string;
  resolved_path?: string;
}

export interface Task {
  text: string;
  done: boolean;
  source_file: string;
  context: string;
  tags: string[];
  priority: string;
  pillars: string[];
  subtasks: Subtask[];
  focused: boolean;
  waiting: boolean;
  links: TaskLink[];
  clean_text: string;
  k?: string;  // this device's handle on it, see offline.ts
}

export interface GoalsResponse {
  goals: string[];
}

export interface DayTasks {
  day: string;
  heading: string;
  tasks: Task[];
}

export interface WeekPlanResponse {
  week_label: string;
  goals: string[];
  days: DayTasks[];
  is_future: boolean;
  offset: number;
  is_archive: boolean;
}

export type BucketStage = "captured" | "binding" | "ready" | "dormant" | "discarded";
export type DiscardReason = "no_agency" | "already_decided" | "not_mine";

export interface BucketTask {
  text: string;
  priority: string;
  horizon?: string; // "" | "n" this week | "nw" next week | "m" next month
  focused: boolean;
  waiting: boolean;
  subtasks: Subtask[];
  // Funnel — see docs/funnel-discovery.md. Fields round-trip through tilde
  // tokens on the bucket line; the server enforces the transition gates.
  stage?: BucketStage;      // default captured
  question?: string;        // binding only, must end in "?"
  mode?: "solve" | "rehearse";
  estimate?: "" | "s" | "m" | "l";
  slip_count?: number;
  ready_since?: string;     // ISO date
  wake_date?: string;       // ISO date (dormant)
  discard_reason?: DiscardReason | "";
  stage_entered_at?: string; // ISO date
  // Recurrence — presence of recurrence_id marks a spawned instance of a
  // recurring template (~r / ~du tokens; they ride week lines too).
  recurrence_id?: string;   // 6-hex template id; "" = not recurring
  due_date?: string;        // ISO date, calendar instances only — a quiet
                            // fact, never an overdue signal
  k?: string;               // this device's handle on it, see offline.ts
}

export interface RecurrenceTemplate {
  id: string;          // 6 hex; "" on a not-yet-saved template
  title: string;
  repeat: string;      // "monthly on 25" | "weekly on mon" | "every 6w"
  size: string;        // s | m | l — required (this IS the ready gate)
  group: string;       // bucket group instances spawn into
  next_action: string; // required for interval templates only
  note: string;        // wikilink target of the how-to note
  state: "active" | "paused" | "retired";
  created: string;     // ISO date
  spawned: string;     // last handled occurrence (calendar ledger)
  last_done: string;   // ISO date an instance last completed
  missed: number;      // consecutive misses — surfaces only in the review
  deferred: string;    // interval: hidden from the review until this date
  extra: string[];     // unknown block lines, preserved verbatim
}

export interface HandoffArea {
  name: string;
  root: string;
  agent_binding: string;
  proposals_path: string;
  transcripts_path: string;
  valid?: boolean;
}

export interface Dispatch {
  id: string;
  area: string;
  source_item: string;
  source_label: string;
  attached_notes: string[];
  expected_artifact: string;
  state: "drafting" | "in_flight" | "returned" | "closed";
  opened_at: string;
  closed_at: string;
  exchange_count: number;
  transcript_path: string;
  conformance: "pass" | "fail";
}

export interface HandoffReturn {
  name: string;
  path: string;
  area: string;
  modified: string;
  dispatch_id: string;
}

export interface FunnelSettings {
  binding_limit: number;
  evening_cutoff: string; // "HH:MM"
  dispatch_limit: number;
  last_review: string;    // ISO date, "" = never
  last_review_secs: number;
  week_focus: string;
}

/** One note held open in the Notes tab strip */
export interface NoteTab {
  path: string;
  name: string;
  pinned: boolean;
}

/** How much of Nowspace is switched on. Vault-shared: it describes how you
    work, and the backend needs it to know whether the ready gate applies. */
export interface AppSettings {
  mode: "basic" | "advanced";
  funnel: boolean;   // advanced === the funnel: stages, shaping, sizes, Slate
  handoff: boolean;  // agent dispatch, independent of the mode
  // A switch added by a newer instance sharing this vault. Enumerating the
  // three known keys is what let an older build drop the rest; the backend
  // round-trips unknown booleans, and so does this type.
  [key: string]: string | boolean | undefined;
}

export interface NotesSettings {
  max_open: number;  // tabs kept before the oldest unpinned one closes
  tabs: NoteTab[];   // strip order
}

export interface BucketResponse {
  tasks: BucketTask[];
  pinned_groups: string[];
  mtime?: number | null;
}

/** A finished pause: paused on `start`, started again on `end` (ISO dates). */
export interface HabitPause { start: string; end: string }

export interface Habit {
  name: string;
  domain: string; // body | mind | soul | sleep | custom
  variants: string[];
  target: number;
  period: "week" | "day";
  morning: boolean;
  duration: number; // minutes per occurrence; 0 = untimed
  note: string; // wikilink target of the how-to note ("" = none)
  paused: boolean; // off the strip and out of the count; history kept
  paused_since: string; // ISO date the open pause began; "" = not paused or undated
  pauses: HabitPause[]; // finished pauses, oldest first
  week_count: number;
  days_done: number;
  today_count: number;
  history: boolean[]; // oldest→newest, week-target met
  history_paused: boolean[]; // same weeks: paused and not met — shown as paused, not missed
  history_counts: number[]; // same weeks: completions (weekly) or days done (daily), unclamped
  history_days: number[][]; // same weeks, kept per day: 7 counts each, Monday first
  week_days: number[];      // this week so far, same shape
  history_labels: string[]; // same weeks: "2026-wk37"
  week_goal: number; // what a week must reach to be met: the target, or 5 days for a daily habit
  established: boolean;
}

export interface TimeEntry {
  date: string;   // YYYY-MM-DD
  start: string;  // HH:MM
  end: string | null; // null = running
  text: string;
  minutes: number;
}

export interface DayNotesResponse {
  week_label?: string;
  day?: string;
  content?: string;
  groups?: Record<string, string[]>;
  ungrouped?: string[];
  wiki_links?: string[];
  days?: Record<string, { day: string; content: string; groups: Record<string, string[]>; ungrouped: string[]; wiki_links: string[] }>;
  general?: string;
}

// Bucket wire-format version this build speaks — must match the backend's
// BUCKET_SCHEMA_VERSION. Sent with every bucket write; the backend refuses
// older senders (a stale PWA would otherwise flatten funnel fields), and
// App.tsx compares it against /health to warn about skew at boot.
export const CLIENT_SCHEMA_VERSION = 5;

export const api = {
  health: () => request<{ status: string; schema_version?: number }>("/health"),
  updateCheck: () => request<{ version: string | null }>("/update-check"),
  saveDiaryFolder: (folder: string) =>
    request<{ status: string; diary_folder: string }>("/api/settings/diary-folder", {
      method: "POST",
      body: JSON.stringify({ folder }),
    }),

  getGoals: () => request<GoalsResponse>("/plan/goals"),

  saveGoals: (goals: string[], offset: number = 0) =>
    request<{ status: string; count: number }>("/plan/goals", {
      method: "PUT",
      body: JSON.stringify({ goals, offset }),
    }).then((r) => { store.patchWeek(store.labelAt(offset), { goals }); return r; }),

  getPreviousWeekGoals: (currentOffset: number = 0) =>
    request<WeekPlanResponse>(`/plan/week?offset=${currentOffset - 1}`).then(r => r.goals).catch(() => [] as string[]),

  getWeekPlan: (offset: number = 0) => getWeek(offset),

  getWeekModified: async (offset: number = 0) => {
    const r = isOffline() ? null : await request<{ mtime: number | null }>(`/plan/week-modified?offset=${offset}`);
    return !r || isOffline() ? { mtime: OFFLINE_MTIME } : r;
  },

  // Which weeks hold a file, for the week picker's calendar. null when the
  // backend is older than the route (Syncthing version skew across
  // installations) — the picker then offers every week rather than
  // pretending it knows which ones are empty.
  listWeeks: () =>
    request<{ weeks: string[]; current: string }>("/plan/weeks")
      .catch(() => null),

  // allowArchive: only ever true when the owner has unlocked a past week.
  // The flag travels with the write because this route replaces every day
  // section of the file — see SaveWeekRequest.allow_archive.
  // from: which week this is and what its tasks were before the edits, for
  // when the save has to wait on this device.
  saveWeekPlan: (days: DayTasks[], offset: number = 0, expectedMtime?: number | null, allowArchive = false,
    from?: { label: string; base: DayTasks[] | null }) =>
    saveWeek(days, offset, expectedMtime, allowArchive, from),

  createNextWeek: async () => {
    try {
      if (isOffline()) throw new OfflineError();
      return await request<{ status: string; week_label: string }>("/plan/create-next-week", { method: "POST" });
    } catch (e) {
      if (!(e instanceof OfflineError)) throw e;
      const label = store.labelAt(1);
      if (!label || !store.weekCopy(label)) {
        throw new Error("Offline — next week isn't on this device yet. Open it once while connected.");
      }
      return { status: "kept", week_label: label };
    }
  },

  transitionWeek: () =>
    request<{ status: string; archived: string; new_week: string }>("/plan/transition-week", {
      method: "POST",
    }),

  saveToVault: (content: string, grouped: boolean) =>
    request<{ status: string; day: string }>("/plan/save-vault", {
      method: "POST",
      body: JSON.stringify({ content, grouped }),
    }),

  // Bucket
  getBucket: () => getBucket(),

  getBucketModified: async () => {
    const r = isOffline() ? null : await request<{ mtime: number | null }>("/plan/bucket-modified");
    return !r || isOffline() ? { mtime: OFFLINE_MTIME } : r;
  },

  // base: the bucket before the edits, for when the save has to wait here
  saveBucket: (tasks: BucketTask[], pinned_groups: string[], expectedMtime?: number | null, base?: store.BucketSide | null) =>
    saveBucket(tasks, pinned_groups, expectedMtime, base),

  // task: the one at task_index, for when the move has to wait on this device
  moveToBucket: (task: Task, task_index: number, day_idx: number, week_offset: number = 0, horizon: string = "") =>
    move([week_offset], "/plan/bucket/move",
      { task_index, direction: "to_bucket", day_idx, week_offset, horizon, schema_version: CLIENT_SCHEMA_VERSION },
      () => ({ status: "kept", bucket_count: store.parkHere(store.labelAt(week_offset), day_idx, task, horizon) })),

  moveFromBucket: (task: BucketTask, task_index: number, day_idx: number, week_offset: number = 0) =>
    move([week_offset], "/plan/bucket/move",
      { task_index, direction: "from_bucket", day_idx, week_offset, schema_version: CLIENT_SCHEMA_VERSION },
      () => ({ status: "kept", bucket_count: store.scheduleHere(store.labelAt(week_offset), day_idx, task) })),

  // Carry forward
  getCarryForward: async (offset: number = -1): Promise<{ tasks: { text: string; from_day: string; subtasks: Subtask[]; focused: boolean; waiting: boolean; priority: string }[]; week_label: string; found: boolean }> => {
    const here = offset >= 0 && isOffline() ? weekHere(offset) : null;
    if (!here) return request(`/plan/carry-forward?offset=${offset}`);
    return {
      found: true, week_label: here.week_label.replace(/^Week /, ""),
      tasks: here.days.flatMap((d) => d.tasks.filter((t) => !t.done).map((t) => ({
        text: t.text, from_day: d.day, subtasks: t.subtasks.filter((s) => !s.done),
        focused: t.focused, waiting: t.waiting, priority: t.priority || "C",
      }))),
    };
  },

  resolveCarry: (text: string, sourceOffset: number, action: "done" | "delete") =>
    move<{ status: string }>([sourceOffset], "/plan/carry-forward/resolve", { text, source_offset: sourceOffset, action },
      () => { store.resolveHere(text, store.labelAt(sourceOffset), action); return { status: action }; }, false),

  carryForward: (tasks: store.CarriedTask[], offset: number = 0, sourceOffset?: number) =>
    move<{ status: string; count: number }>(sourceOffset === undefined ? [offset] : [offset, sourceOffset],
      "/plan/carry-forward", { tasks: tasks.map((t) => ({ ...t, k: undefined })), offset, source_offset: sourceOffset },
      () => {
        store.carryHere(tasks, store.labelAt(offset), sourceOffset === undefined ? undefined : store.labelAt(sourceOffset));
        return { status: "kept", count: tasks.length };
      }, false),

  // Vault
  vaultSearch: (q: string, limit: number = 10) =>
    request<{ results: { name: string; path: string; folder: string; section: string }[] }>(
      `/api/vault/search?q=${encodeURIComponent(q)}&limit=${limit}`
    ),

  // Resolve a wiki-link name to a path by unique basename (Obsidian-style),
  // for click-to-open on [[links]]. Returns { path: null } when unresolved.
  vaultResolve: (name: string) =>
    request<{ path: string | null; name: string }>(
      `/api/vault/resolve?name=${encodeURIComponent(name)}`
    ),

  referenceLinks: () =>
    request<{ links: Record<string, string> }>("/api/vault/reference-links"),

  vaultFolder: (path: string = "1-Projects") =>
    // "file" | "folder" is all the route ever returns (routers/vault.py) —
    // saying `string` made every consumer widen or cast.
    request<{ path: string; files: { name: string; path: string; type: "file" | "folder"; modified: string }[] }>(
      `/api/vault/folder?path=${encodeURIComponent(path)}`
    ),

  vaultMove: (source: string, destination: string) =>
    request<{ success: boolean; new_path: string }>("/api/vault/move", {
      method: "POST",
      body: JSON.stringify({ source, destination }),
    }),

  vaultCreateFolder: (path: string) =>
    request<{ success: boolean; created: boolean; path: string }>("/api/vault/folder", {
      method: "POST",
      body: JSON.stringify({ path }),
    }),

  vaultDelete: (path: string) =>
    request<{ success: boolean; path: string }>(
      `/api/vault/file?path=${encodeURIComponent(path)}`,
      { method: "DELETE" }
    ),

  getPinnedNotes: () =>
    request<{ pinned: string[] }>("/api/vault/pinned-notes"),

  savePinnedNotes: (pinned: string[]) =>
    request<{ pinned: string[] }>("/api/vault/pinned-notes", {
      method: "PUT",
      body: JSON.stringify({ pinned }),
    }),

  vaultLinkedDocs: async (group: string) => {
    const raw = await request<{
      folder_path: string | null;
      call_logs: { name: string; path: string }[];
      project_files: { name: string; path: string }[];
      subfolders: { name: string; path: string }[];
      wiki_refs: { name: string; path: string }[];
    }>(`/api/vault/linked-docs?group=${encodeURIComponent(group)}`);
    const docs: { name: string; path: string; type: string }[] = [
      ...(raw.call_logs || []).map(d => ({ ...d, type: "call_log" })),
      ...(raw.project_files || []).map(d => ({ ...d, type: "project" })),
      ...(raw.subfolders || []).map(d => ({ ...d, type: "subfolder" })),
    ];
    return { group, folder: raw.folder_path || "", docs };
  },

  // Notes
  getNotes: (day?: string, offset: number = 0) => {
    const params = new URLSearchParams({ offset: String(offset) });
    if (day) params.set("day", day);
    return request<DayNotesResponse>(`/plan/notes?${params}`);
  },

  openNotes,

  appendNote: (day: string, entry: string, group: string = "", timestamp: boolean = true, offset: number = 0, allowArchive = false) =>
    request<{ status: string; day: string }>("/plan/notes/append", {
      method: "POST",
      body: JSON.stringify({ day, entry, group, timestamp, offset, allow_archive: allowArchive }),
    }),

  putNotes: (day: string, content: string, offset: number = 0, allowArchive = false) =>
    request<{ status: string; day: string }>("/plan/notes", {
      method: "PUT",
      body: JSON.stringify({ day, content, offset, allow_archive: allowArchive }),
    }),

  // Vault note read/write (for in-app editor)
  readNote: (path: string) =>
    request<{ content: string; modified: string; path: string }>(
      `/api/notes/read?path=${encodeURIComponent(path)}`
    ),

  writeNote: (path: string, content: string) =>
    request<{ success: boolean; modified: string; path: string }>("/api/notes/write", {
      method: "POST",
      body: JSON.stringify({ path, content }),
    }),

  /** File a piece of the day's scratchpad into a vault note as a dated
   *  entry. The server puts it at the top of the note's log — above the
   *  entries, below whatever opening block the note keeps. */
  logToNote: (path: string, text: string, stamp: string) =>
    request<{ success: boolean; path: string; stamp: string; modified: string }>("/api/notes/log", {
      method: "POST",
      body: JSON.stringify({ path, text, stamp }),
    }),

  createNote: (folder: string, name: string, template: string = "") =>
    request<{ success: boolean; modified: string; path: string }>("/api/notes/create", {
      method: "POST",
      body: JSON.stringify({ folder, name, template }),
    }),

  // Settings
  getSettings: () =>
    request<{
      plan_folder: string;         // where Nowspace keeps its files, vault-relative
      plan_folder_target: string;  // where "move" would put them
      past_folder: string;         // finished weeks and time logs
      vault_path: string;
      vault_root: string;
      reference_links: Record<string, string>;
      vault_status: VaultStatus;
      contexts: Record<string, string[]>;
      context_tags: Record<string, string>;
      diary_folder?: string;
      funnel?: FunnelSettings;
      notes?: NotesSettings;
      app?: AppSettings;
      /** Extension namespaces from the vault settings, untouched by the
       *  baseline — where a registered surface finds its enabled switch.
       *  Absent on a backend older than the seam. */
      addons?: Record<string, unknown>;
    }>("/api/settings").then((s) => { store.rememberShapingLimit(s.funnel?.binding_limit); store.rememberFunnel(s.app?.funnel); return s; }),

  // funnel is a real field on the route (routers/settings.py) — the type
  // just didn't list it, so the call that sets it never type-checked.
  saveAppSettings: (updates: { mode?: "basic" | "advanced"; handoff?: boolean; funnel?: boolean } & Record<string, boolean | string | undefined>) =>
    request<{ status: string; app: AppSettings }>("/api/settings/app", {
      method: "POST",
      body: JSON.stringify(updates),
    }),

  saveNotesSettings: (updates: { max_open?: number; tabs?: NoteTab[] }) =>
    request<{ status: string; notes: NotesSettings }>("/api/settings/notes", {
      method: "POST",
      body: JSON.stringify(updates),
    }),

  saveFunnelSettings: (updates: Partial<FunnelSettings> & { last_review_secs?: number }) =>
    request<{ status: string; funnel: FunnelSettings }>("/api/settings/funnel", {
      method: "POST",
      body: JSON.stringify(updates),
    }),

  // Funnel: ambient slate + diagnostics
  getSlate: () =>
    request<{ evening: boolean; cutoff: string; items: { question: string; label: string; mode: string }[] }>("/plan/slate"),

  slateCapture: (text: string) =>
    request<{ status: string }>("/plan/slate/capture", {
      method: "POST",
      body: JSON.stringify({ text }),
    }),

  // Handoff (agent dispatch)
  getHandoffAreas: () =>
    request<{ areas: HandoffArea[]; dispatch_limit: number }>("/api/handoff/areas"),

  saveHandoffAreas: (areas: HandoffArea[]) =>
    request<{ status: string; areas: HandoffArea[] }>("/api/handoff/areas", {
      method: "PUT",
      body: JSON.stringify({ areas }),
    }),

  handoffAreaForGroup: (group: string) =>
    request<{ area: string | null }>(`/api/handoff/area-for-group?group=${encodeURIComponent(group)}`),

  handoffCheck: (body: { source_text: string; area: string; attached_notes: string[]; expected_artifact: string }) =>
    request<{ conformance: "pass" | "fail"; failures: string[] }>("/api/handoff/check", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  createDispatch: (body: { source_text: string; area: string; attached_notes: string[]; expected_artifact: string }) =>
    request<Dispatch>("/api/handoff/dispatches", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  getDispatches: (area: string = "") =>
    request<{ dispatches: Dispatch[]; closed_count: number; in_flight: number; limit: number }>(
      `/api/handoff/dispatches${area ? `?area=${encodeURIComponent(area)}` : ""}`),

  updateDispatch: (area: string, id: string, body: { state?: string; exchange_count?: number; transcript_path?: string }) =>
    request<Dispatch>(`/api/handoff/dispatches/${encodeURIComponent(area)}/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),

  getHandoffReturns: (area: string = "") =>
    request<{ returns: HandoffReturn[] }>(`/api/handoff/returns${area ? `?area=${encodeURIComponent(area)}` : ""}`),

  resolveHandoffReturn: (body: { area: string; path: string; action: "discard" | "capture"; capture_texts?: string[] }) =>
    request<{ status: string }>("/api/handoff/returns/resolve", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  getFunnelStats: () =>
    request<{
      stages: Record<string, { count: number; avg_days_in_stage: number | null }>;
      ready_age_days: { avg: number | null; max: number | null };
      binding_exits: Record<string, number>;
      slip_by_group: Record<string, { ready_items: number; slipped_items: number; total_slips: number }>;
      last_review: string;
      last_review_secs: number;
    }>("/plan/funnel/stats"),

  // Habits
  getHabits: () =>
    request<{ found: boolean; habits: Habit[] }>("/plan/habits"),

  initHabits: () =>
    request<{ status: string }>("/plan/habits/init", { method: "POST" }),

  saveHabits: (habits: { name: string; domain: string; variants: string[]; target: number; period: string; morning: boolean; duration: number; note: string; paused: boolean; paused_since: string; pauses: HabitPause[] }[]) =>
    request<{ status: string; count: number }>("/plan/habits/save", {
      method: "POST",
      body: JSON.stringify({ habits }),
    }),

  // Toggles one habit's line only — the editor's save rewrites the file
  pauseHabit: (name: string, paused: boolean) =>
    request<{ status: string }>("/plan/habits/pause", {
      method: "POST",
      body: JSON.stringify({ name, paused }),
    }),

  // Recurrence templates
  getRecurrence: () =>
    request<{
      found: boolean;
      templates: RecurrenceTemplate[];
      lapsed_ids: string[];
      threshold_ids: string[];
      mtime: number | null;
    }>("/plan/recurrence"),

  saveRecurrence: (templates: RecurrenceTemplate[], expected_mtime?: number | null) =>
    // The route returns the saved templates too (routers/recurrence.py) and
    // Bucket reads them back — the type just never said so.
    request<{ status: string; count: number; mtime: number; templates: RecurrenceTemplate[] }>("/plan/recurrence/save", {
      method: "POST",
      body: JSON.stringify({ templates, expected_mtime: expected_mtime ?? null }),
    }),

  recurrenceAccept: (id: string) =>
    request<{ status: string }>("/plan/recurrence/accept", {
      method: "POST", body: JSON.stringify({ id }),
    }),

  recurrenceDefer: (id: string) =>
    request<{ status: string; until: string }>("/plan/recurrence/defer", {
      method: "POST", body: JSON.stringify({ id }),
    }),

  recurrenceDemote: (id: string, domain: string) =>
    request<{ status: string; habit: string; target: number }>("/plan/recurrence/demote", {
      method: "POST", body: JSON.stringify({ id, domain }),
    }),

  // Time tracking
  getTimeLog: (month?: string) =>
    request<{ month: string; entries: TimeEntry[]; running: TimeEntry | null }>(
      month ? `/time/log?month=${month}` : "/time/log"),

  startTime: (text: string) =>
    request<{ status: string; running: TimeEntry }>("/time/start", {
      method: "POST", body: JSON.stringify({ text }) }),

  stopTime: () =>
    request<{ status: string }>("/time/stop", { method: "POST" }),

  adjustTime: (patch: { start?: string; text?: string }) =>
    request<{ status: string; running: TimeEntry }>("/time/adjust", {
      method: "POST", body: JSON.stringify(patch) }),

  addTimeEntry: (entry: { date: string; start: string; end: string | null; text: string }) =>
    request<{ status: string }>("/time/add", { method: "POST", body: JSON.stringify(entry) }),

  updateTimeEntry: (u: { date: string; index: number; start: string; end: string | null; text: string; delete?: boolean }) =>
    request<{ status: string }>("/time/update", { method: "POST", body: JSON.stringify(u) }),

  saveContextSettings: (contexts: Record<string, string[]>, context_tags: Record<string, string>) =>
    request<{ status: string; contexts: Record<string, string[]>; context_tags: Record<string, string> }>(
      "/api/settings/contexts",
      { method: "POST", body: JSON.stringify({ contexts, context_tags }) }
    ),

  validateVault: (vault_path: string) =>
    request<{
      vault_path: string;
      vault_root: string;
      vault_status: VaultStatus;
      reference_links: Record<string, string>;
    }>("/api/settings/validate-vault", {
      method: "POST",
      body: JSON.stringify({ vault_path }),
    }),

  /** Move Nowspace's own files into the folder it keeps them in, and record
   *  that in the vault settings so every installation follows. */
  movePlanFolder: (folder: string) =>
    request<{ status: string; folder: string; from?: string; moved: string[];
              settings_file?: string; settings_renamed?: boolean;
              archive_folder?: string; archive_moved?: boolean }>(
      "/plan/move-plan-folder", { method: "POST", body: JSON.stringify({ folder }) }),

  updateVaultPath: (vault_path: string, create_structure: boolean = false) =>
    request<{
      status: string;
      vault_path: string;
      vault_root: string;
      created_folders: string[];
      reference_links: Record<string, string>;
      vault_status: VaultStatus;
    }>("/api/settings/vault-path", {
      method: "PUT",
      body: JSON.stringify({ vault_path, create_structure }),
    }),

  updateReferenceLinks: (reference_links: Record<string, string>) =>
    request<{ status: string; reference_links: Record<string, string> }>("/api/settings/reference-links", {
      method: "PUT",
      body: JSON.stringify({ reference_links }),
    }),

  addReferenceLink: (name: string, path: string) =>
    request<{ status: string; reference_links: Record<string, string> }>("/api/settings/reference-links", {
      method: "POST",
      body: JSON.stringify({ name, path }),
    }),

  deleteReferenceLink: (name: string) =>
    request<{ status: string; reference_links: Record<string, string> }>(
      `/api/settings/reference-links/${encodeURIComponent(name)}`,
      { method: "DELETE" }
    ),

  listVaultFolders: (path: string = "") =>
    request<{ folders: { name: string; path: string }[]; current: string }>(
      `/api/settings/vault-folders?path=${encodeURIComponent(path)}`
    ),

  browseFolders: (path: string = "") =>
    request<{ folders: { name: string; path: string }[]; current: string; parent: string | null }>(
      `/api/settings/browse-folders?path=${encodeURIComponent(path)}`
    ),
};

export interface VaultStatus {
  exists: boolean;
  has_para: boolean;
  para_folders: string[];
  has_config: boolean;
  file_count: number;
}
