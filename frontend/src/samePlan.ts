import type { BucketTask, DayTasks, Subtask } from "./api";

/* Whether two versions of a file say the same thing. The files' timestamps
   move for reasons that have nothing to do with the tasks on screen (a note or
   a goal saved to the same file, a sync touching it, a save whose answer never
   reached a phone), so a newer timestamp alone is no reason to ask anyone to
   choose between two versions. Only what a person would lose is compared. */

const steps = (list: Subtask[] | undefined) => (list || []).map((s) => [s.text.trim(), !!s.done]);

const weekKey = (days: DayTasks[]) => JSON.stringify(days.map((d) => [
  d.day,
  // An unset priority is written to the file as C
  d.tasks.map((t) => [t.text.trim(), !!t.done, t.priority || "C", !!t.focused, !!t.waiting, steps(t.subtasks)]),
]));

export const sameWeek = (a: DayTasks[], b: DayTasks[]) => weekKey(a) === weekKey(b);

/* What the server stamps on an item itself (the week it came in, its identity,
   its dates) is left out: the client's copy lacks it until it reads the file
   again. */
const unstamped = (text: string) =>
  text.replace(/\s*~(?:w\d{4}|i(?:d:)?[0-9a-f]{6})\b/gi, "").trim();
const bucketKey = (tasks: BucketTask[], pinned: string[]) => JSON.stringify([pinned, tasks.map((t) => [
  unstamped(t.text), t.priority || "", t.horizon || "", !!t.focused, !!t.waiting, steps(t.subtasks),
  t.stage || "captured", t.question || "", t.mode || "solve", t.estimate || "", t.slip_count || 0,
  t.wake_date || "", t.discard_reason || "", t.recurrence_id || "", t.due_date || "",
])]);

type BucketSide = { tasks: BucketTask[]; pinned_groups: string[] };
export const sameBucket = (a: BucketSide, b: BucketSide) =>
  bucketKey(a.tasks, a.pinned_groups) === bucketKey(b.tasks, b.pinned_groups);
