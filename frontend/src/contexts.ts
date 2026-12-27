/* ── Contexts: work / volunteer / personal / custom ────────────
   Convention: trailing @tokens on a task line are Nowspace metadata,
   never shown in the label. A single-letter tag (@w, @f, …) forces a
   context; @pin surfaces a non-work task while Work is selected.
   Group prefixes map to contexts via the `contexts:` section in
   config.yaml; tag letters map to context names via `context_tags:`.
   Unknown letters auto-create a context named after the letter — the
   backend persists it on save, and it can be renamed in Settings.
   Unmapped groups and ungrouped tasks are personal. */

export type CtxName = string; // "work" | "volunteer" | "personal" | custom
export type CtxMap = Record<string, string[]>; // context name → group prefixes
export type CtxTags = Record<string, string>;  // tag letter → context name

export const DEFAULT_CTX_TAGS: CtxTags = { w: "work", v: "volunteer", p: "personal" };

/** Any single-letter tag or @pin — used to strip metadata from labels.
    Single letters only, so "email @john" is never touched. */
export const CTX_TOKEN_RE = /\s*@(pin|epic|[a-z])\b(?!\w)/gi;

/** Inline group teaching: "wallet@w: task" assigns the wallet group to work.
    The backend learns the mapping on save/read and auto-cleans the tag;
    the frontend honors it immediately so the task doesn't misfile meanwhile. */
export const GROUP_CTX_TAG_RE = /^([^:@[\]]{2,29}?)@([a-z])(\s*:)/i;

const EDGE_COLORS: Record<string, string> = {
  work: "var(--group-3)",      // sky
  volunteer: "var(--group-2)", // violet
  personal: "var(--group-1)",  // moss
};
// Palette for custom contexts, assigned deterministically by name
const CUSTOM_PALETTE = ["var(--viz-4)", "var(--viz-5)", "var(--viz-7)", "var(--viz-8)", "var(--viz-6)", "var(--viz-1)"];

export function ctxEdgeColor(name: CtxName): string {
  if (EDGE_COLORS[name]) return EDGE_COLORS[name];
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return CUSTOM_PALETTE[h % CUSTOM_PALETTE.length];
}

/** Chip highlight classes per context: one selected state for all */
export function ctxChipClass(name: CtxName): string {
  void name;
  return "bg-theme-active text-theme-active";
}

/** The @token that assigns a context, from the tag table (e.g. work → "@w") */
export function ctxTokenOf(name: CtxName, tags: CtxTags): string {
  for (const [abbrev, ctx] of Object.entries(tags)) {
    if (ctx === name) return `@${abbrev}`;
  }
  return `@${name.charAt(0)}`;
}

/** Remove @tokens from a text for display */
export function stripCtxTokens(text: string): string {
  return text.replace(CTX_TOKEN_RE, "").trim();
}

export function isPinnedText(text: string): boolean {
  return /@pin\b/i.test(text);
}

/** Explicit epic marker — ticking a subtask of an @epic task records it
    as its own completed task for the day instead of ticking in place. */
export function isEpicText(text: string): boolean {
  return /@epic\b/i.test(text);
}

/** Drop an inline group tag: "wallet@w: task" → "wallet: task" */
export function stripGroupCtxTag(text: string): string {
  return text.replace(GROUP_CTX_TAG_RE, "$1$3");
}

/** Sub-group extraction, applied to what the group split left behind.
 *
 *  "/Inbounds: book the pickup" → { sub: "Inbounds", label: "book the pickup" }
 *
 *  The marker is a LEADING slash on the label, which is why this can be added
 *  without touching how groups are parsed: the group is still everything
 *  before the first colon, so a group whose own name contains a slash
 *  ("Mail/Archive:") keeps meaning exactly what it always did. In the file the
 *  task sits under its group's heading and carries the prefix itself —
 *
 *      * Rotary:
 *          - [ ] /Inbounds: book the airport pickup
 *
 *  — which already round-trips through the reader and the writer untouched.
 *  An instance that does not know about sub-groups shows the prefix as part
 *  of the task's words: visible, never lost.
 *
 *  A sub only means something inside a group. On an ungrouped task the same
 *  text parses as a group *named* "/Inbounds", so callers offer the sub step
 *  only once a group is set. */
export function parseSub(label: string): { sub: string; label: string } {
  const m = label.match(/^\s*\/([^:/]{1,29}?)\s*:\s*(.+)$/);
  return m ? { sub: m[1].trim(), label: m[2].trim() } : { sub: "", label };
}

/** Group-prefix extraction (mirrors the parseGroup rule used by the views) */
export function groupPrefix(rawText: string): string {
  const text = stripGroupCtxTag(rawText);
  const idx = text.indexOf(":");
  if (idx > 1 && idx < 30) {
    const group = text.slice(0, idx).trim();
    const label = text.slice(idx + 1).trim();
    if (group && group.length > 1 && label && !/^[A-Da-d]\d*$/.test(group) && !group.includes("[") && !group.endsWith("http") && !group.endsWith("https")) return group;
  }
  return "";
}

/** Resolve a tag letter to its context name; unknown letters name themselves */
function ctxOfTag(letter: string, tags: CtxTags): CtxName {
  const l = letter.toLowerCase();
  return tags[l] ?? DEFAULT_CTX_TAGS[l] ?? l;
}

/** Resolve a task's context: inline group tag > @token override > group mapping > personal */
export function resolveContext(text: string, ctxMap: CtxMap, tags: CtxTags = DEFAULT_CTX_TAGS): CtxName {
  const gt = text.match(GROUP_CTX_TAG_RE);
  if (gt) return ctxOfTag(gt[2], tags);
  const m = text.match(/@([a-z])\b(?!\w)/i);
  if (m) return ctxOfTag(m[1], tags);
  const group = groupPrefix(text);
  if (group) {
    const g = group.toLowerCase();
    for (const [ctx, groups] of Object.entries(ctxMap)) {
      if ((groups || []).some((x) => x.toLowerCase() === g)) return ctx || "personal";
    }
  }
  return "personal";
}

/** The context a whole group belongs to, from the group mapping alone —
    deliberately ignoring any per-task @tag override. The Bucket's tag lanes
    need one stable home per group: a stray @w task shouldn't drag its group
    into another lane, or split it across two while you're reviewing it. */
export function contextOfGroupName(group: string, ctxMap: CtxMap): CtxName {
  const g = group.trim().toLowerCase();
  if (g) {
    for (const [ctx, groups] of Object.entries(ctxMap)) {
      if ((groups || []).some((x) => x.toLowerCase() === g)) return ctx || "personal";
    }
  }
  return "personal";
}

/** Move a group to a context: it can only live in one, so drop it from the
    others first. Returns a new map — callers persist it. */
export function withGroupInContext(ctxMap: CtxMap, group: string, ctx: CtxName): CtxMap {
  const next: CtxMap = {};
  for (const [c, groups] of Object.entries(ctxMap)) {
    next[c] = (groups || []).filter((g) => g.toLowerCase() !== group.toLowerCase());
  }
  next[ctx] = [...(next[ctx] || []), group];
  return next;
}

/** Feature is on only when some context has group mappings */
export function ctxFeatureEnabled(ctxMap: CtxMap): boolean {
  return Object.values(ctxMap).some((groups) => (groups || []).length > 0);
}

/** All known context names: core three + configured + tag-defined, in stable order */
export function allContextNames(ctxMap: CtxMap, tags: CtxTags): CtxName[] {
  const core = ["work", "volunteer", "personal"];
  const rest = new Set<string>([...Object.keys(ctxMap), ...Object.values(tags)]);
  core.forEach((c) => rest.delete(c));
  return [...core, ...[...rest].sort()];
}

/** The active filter is a set of contexts; empty selection = show everything.
    Combine freely — e.g. Personal + Volunteer for the full private-time view. */
export type CtxSelection = CtxName[];

/** Shared visibility rule: a task shows when its context is selected.
    Pinned tasks also surface while Work is selected. */
export function taskVisibleInCtxSelection(text: string, sel: CtxSelection, ctxMap: CtxMap, tags: CtxTags = DEFAULT_CTX_TAGS): boolean {
  if (!ctxFeatureEnabled(ctxMap) || sel.length === 0) return true;
  const ctx = resolveContext(text, ctxMap, tags);
  if (sel.includes(ctx)) return true;
  if (sel.includes("work") && isPinnedText(text)) return true;
  return false;
}

/* ── Bucket metadata (tilde tokens, hidden from labels) ─────────
   ~w2628 = entered the bucket in ISO week 28 of 2026 (YYWW) — age hint
   ~m     = "this month" GTD horizon on the bucket board
   Funnel tokens (~s: stage, ~e:/~es estimate, ~sl: slips, ~rs:/~se: dates,
   ~wake:, ~dr:, ~rh) are parsed into fields server-side; the regex still
   strips them so hand-edited files and week lines (~es) never show them.
   ~x<6 hex> is an external reference put on a week line by a registered week
   source (docs/EXTENSIONS.md): stripped for display here, kept in the text so
   it survives the save. */

export const BUCKET_META_RE =
  /\s*~(w\d{4}|m|i(?:d:)?[0-9a-f]{6}|x[0-9a-f]{6,40}|s:(?:captured|binding|ready|dormant|discarded)|e:?[sml]|sl:\d+|rs:\d{4}-\d{2}-\d{2}|se:\d{4}-\d{2}-\d{2}|wake:\d{4}-\d{2}-\d{2}|dr:\w+|rh|r[0-9a-f]{6}|du\d{4}-\d{2}-\d{2})\b/gi;

export function stripBucketMeta(text: string): string {
  return text.replace(BUCKET_META_RE, "").trim();
}

/** The [[note links]] an edit would lose: the ones in the task's text that the
    edit field did not show (they appear as an icon instead) and the new text
    does not carry. A link the field did show and that is gone was deleted. */
export function linksToKeep(oldText: string, shown: string, edited: string): string[] {
  const links = oldText.match(/\[\[[^\]]+\]\]/g) || [];
  return [...new Set(links)].filter((l) => !shown.includes(l) && !edited.includes(l));
}

/** Stable anchor for scroll-to-task reveals: the ~i identity when present,
    else the cleaned text. Must match on both the search side and the row
    (data-task-anchor) side. */
export function bucketAnchorKey(text: string): string {
  const m = (text || "").match(/~i(?:d:)?([0-9a-f]{6})\b/i);
  return m ? `i:${m[1].toLowerCase()}` : stripBucketMeta(stripCtxTokens(text));
}

/** A recurring copy's due date implies a horizon for filtering: due this
    ISO week (or past — quiet, never overdue) = n, next week = nw, later
    = m. An explicit horizon prefix always wins over this. */
export function dueHorizon(due?: string): "" | "n" | "nw" | "m" {
  if (!due) return "";
  const d = new Date(`${due}T00:00:00`);
  if (isNaN(d.getTime())) return "";
  const monday = (x: Date) => {
    const m = new Date(x.getFullYear(), x.getMonth(), x.getDate());
    m.setDate(m.getDate() - ((m.getDay() + 6) % 7));
    return m.getTime();
  };
  const weeks = Math.round((monday(d) - monday(new Date())) / (7 * 86400000));
  return weeks <= 0 ? "n" : weeks === 1 ? "nw" : "m";
}

/** Entered-week stamp as {yy, week} or null if unstamped */
export function bucketEnteredWeek(text: string): { yy: number; week: number } | null {
  const m = text.match(/~w(\d{2})(\d{2})\b/i);
  return m ? { yy: parseInt(m[1], 10), week: parseInt(m[2], 10) } : null;
}

/** Sortable age key (higher = newer); unstamped sorts newest */
export function bucketAgeKey(text: string): number {
  const w = bucketEnteredWeek(text);
  return w ? w.yy * 100 + w.week : 9999;
}

export function isMonthHorizon(text: string): boolean {
  return /~m\b/i.test(text);
}

export function setMonthHorizon(text: string, on: boolean): string {
  const without = text.replace(/\s*~m\b/gi, "");
  return on ? `${without.trimEnd()} ~m` : without;
}

const CTX_MODE_KEY = "nowspace-ctx-mode";

export function loadCtxSelection(): CtxSelection {
  const saved = localStorage.getItem(CTX_MODE_KEY);
  if (!saved) return [];
  try {
    const parsed = JSON.parse(saved);
    if (Array.isArray(parsed)) return parsed.filter((c): c is string => typeof c === "string");
  } catch { /* legacy single-mode value */ }
  return ["work", "volunteer", "personal"].includes(saved) ? [saved] : [];
}

export function saveCtxSelection(sel: CtxSelection): void {
  localStorage.setItem(CTX_MODE_KEY, JSON.stringify(sel));
  window.dispatchEvent(new CustomEvent("ctx-mode-changed"));
}
