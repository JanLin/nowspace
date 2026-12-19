import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import type { CSSProperties, ReactNode, RefObject } from "react";
import { api } from "./api";
import { useAppMode } from "./appMode";
import { Disclosure } from "./components/Icon";

export type ClusterKind = "tag" | "view" | "filter";

// Toolbar cluster styling: one neutral outline for every group (Nowspace
// visual guidelines, 19 Dec 2026: "no tinted outlines on the filter groups").
// The label inside each cluster says what it is; colour no longer does.
const NEUTRAL_CLUSTER: CSSProperties = { border: "1px solid var(--border-strong)" };
export const CLUSTER: Record<ClusterKind, CSSProperties> = {
  tag: NEUTRAL_CLUSTER,
  view: NEUTRAL_CLUSTER,
  filter: NEUTRAL_CLUSTER,
};

export const CLUSTER_LABEL = "text-[9px] uppercase tracking-wider select-none";

/** Wide enough that a cluster can be shown in full — the same 640px the
 *  layout has always used, asked as a question instead of a class, because
 *  folding is now a choice above that width and automatic below it. The
 *  Plan header asks the same question of its week bar, so it is exported
 *  rather than written twice. */
export function useWide(): boolean {
  const [wide, setWide] = useState(() => window.matchMedia("(min-width: 640px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 640px)");
    const onChange = () => setWide(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  return wide;
}

/* ── Which clusters are folded away ─────────────────────────────────────
 *
 * A fold is a preference, not a session: it lives in the vault's settings
 * file as a plain boolean per cluster, which the backend round-trips even
 * when it is a release behind. The override map answers immediately so the
 * fold happens on the press rather than after the save lands; once the
 * re-read arrives the two agree and it stops being consulted.
 */
const overrides: Record<string, boolean> = {};

/** Folds that hold until the owner says otherwise (Nowspace visual
 *  guidelines: the Bucket's View and Filter fold to chips). A fold or
 *  unfold the owner presses is saved and wins. */
const FOLDED_BY_DEFAULT = new Set(["fold_bucket view", "fold_bucket filter"]);
const listeners = new Set<() => void>();

/** The cluster the owner unfolded last, until the row that owns it picks
 *  it up. Making room for it must never mean folding it again — a press
 *  that undoes itself reads as a dead button. Held here only long enough
 *  to reach the right row: left global, a Filter opened in Bucket would go
 *  on protecting Filter over in Plan. */
let lastUnfolded = "";

/** Clusters folded only because a row ran out of width, by the same key.
 *  They are the only ones a row may take back when the width returns: a
 *  fold the owner pressed for stays folded however much room there is,
 *  or the fold button would undo itself. Session-only, like the folds. */
const fitFolded = new Set<string>();

/** Keyed by the cluster's own label, not its colour: Bucket's Stage wears
 *  the filter colour but folds on its own. */
export function useFoldedClusters() {
  const app = useAppMode();
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    listeners.add(bump);
    return () => { listeners.delete(bump); };
  }, []);

  const key = (label: string) => `fold_${label.trim().toLowerCase()}`;

  const isFolded = (label: string): boolean =>
    overrides[key(label)] ?? (typeof app[key(label)] === "boolean" ? app[key(label)] === true : FOLDED_BY_DEFAULT.has(key(label)));

  const setFolded = (label: string, folded: boolean): void => {
    if (!folded) lastUnfolded = label;
    // Pressed, so it is no longer ours to take back or to reopen.
    fitFolded.delete(key(label));
    overrides[key(label)] = folded;
    listeners.forEach((fn) => fn());
    api.saveAppSettings({ [key(label)]: folded })
      .then(() => window.dispatchEvent(new CustomEvent("app-mode-changed")))
      .catch(() => {});  // the fold still holds for this session
  };

  /** Fold because the row ran out of width, not because anyone asked.
   *  Deliberately NOT saved: a fold in the settings file follows you to
   *  every other installation, and this one is about the width of this
   *  window. It holds for the session and the next load decides again. */
  const foldForFit = (label: string): void => {
    if (overrides[key(label)] === true) return;
    overrides[key(label)] = true;
    fitFolded.add(key(label));
    listeners.forEach((fn) => fn());
  };

  /** Give a cluster back the room it lost, now that the row has room
   *  again. Only ever a fold this session made for width — never saved,
   *  and never applied to one the owner asked for. */
  const unfoldForFit = (label: string): void => {
    if (!fitFolded.has(key(label))) return;
    fitFolded.delete(key(label));
    overrides[key(label)] = false;
    listeners.forEach((fn) => fn());
  };

  const isFitFolded = (label: string): boolean => fitFolded.has(key(label));

  return { isFolded, setFolded, foldForFit, unfoldForFit, isFitFolded };
}

/* ── Keeping a toolbar on one row ───────────────────────────────────────
 *
 * Unfolding a cluster used to push the row onto a second line, which moves
 * everything under it on the very press you are making. The row now gives
 * up a cluster instead of a line: when it wraps, the least protected one
 * still open is folded away to its chip, and again until it fits.
 *
 * It also gives the room back. A cluster folded for width is reopened as
 * soon as the row can hold it — most protected first — so a window that
 * grows ends up showing as much as it can rather than staying at whatever
 * the narrowest moment of the session left behind. Only folds this made
 * itself are taken back; one the owner pressed for is theirs to keep.
 */
export function useOneRowClusters(
  ref: RefObject<HTMLElement | null>,
  /** Labels most-protected first. The last one is folded first, and the
   *  first one is reopened first. */
  keepOrder: string[],
): void {
  const wide = useWide();
  const { isFolded, isFitFolded, foldForFit, unfoldForFit } = useFoldedClusters();
  /** This row's own copy of the guard, taken from the global one. */
  const justOpened = useRef("");
  /** The cluster this row is in the middle of trying to reopen, and the
   *  width at which reopening each one last failed. Trying is the only way
   *  to know whether a cluster fits: it has no width until it is open. The
   *  widths are what stops the row from asking the same question twice —
   *  without them an unfold that does not fit is folded straight back and
   *  tried again on the next render, forever. */
  const trying = useRef("");
  const failedAt = useRef<Record<string, number>>({});

  // No dependency list on purpose: every render is a chance that a cluster
  // grew, and measuring a handful of children is cheaper than tracking
  // what might have changed. Each fold or unfold re-renders, so the effect
  // moves one cluster at a time and settles when the row fits and there is
  // nothing left it is allowed to open.
  useLayoutEffect(() => {
    const row = ref.current;
    // Below 640px every cluster is a chip already: there is nothing to give
    // up, and the row is built to wrap there.
    if (!row || !wide) return;

    const fit = () => {
      const kids = (Array.from(row.children) as HTMLElement[])
        .filter((el) => el.offsetParent !== null && el.offsetWidth > 0);
      // A row on a tab that is not on screen has no measurable children.
      // It bails here, before it can adopt a guard meant for the row the
      // owner is actually looking at.
      if (kids.length < 2) return;
      if (lastUnfolded && keepOrder.includes(lastUnfolded)) {
        justOpened.current = lastUnfolded;
        lastUnfolded = "";
      }
      // Measure the row against its tallest child rather than comparing the
      // children to each other: the row centres them, so a short one (the
      // pin toggle is 20px against a cluster's 26) sits at a different
      // offsetTop on the very same line and would read as a wrap.
      const tallest = Math.max(...kids.map((el) => el.offsetHeight));
      const width = row.clientWidth;

      // Out of room: wrapped onto a second line, or (in a row that does not
      // wrap, like the Plan's) running past its right edge.
      if (row.clientHeight > tallest + 2 || row.scrollWidth > row.clientWidth + 1) {
        // A wrap right after an unfold is the row answering it: that
        // cluster does not fit at this width, so stop offering it one.
        if (trying.current) {
          failedAt.current[trying.current] = width;
          trying.current = "";
        }
        for (let i = keepOrder.length - 1; i >= 0; i--) {
          const label = keepOrder[i];
          if (label === justOpened.current) continue;
          if (!isFolded(label)) { foldForFit(label); return; }
        }
        // Everything foldable is folded and it still wraps — let it wrap
        // rather than close the cluster the owner just opened.
        return;
      }

      // It fits, so the press that needed protecting has landed. Let the
      // guard go: the next squeeze is a window being resized, and there
      // the priority order should decide, not whatever was opened last.
      justOpened.current = "";
      trying.current = "";

      // Room to spare: take back the most protected cluster this session
      // gave up to width. One per render — the next pass measures what it
      // cost and either keeps it or folds it again, this time for good at
      // this width.
      for (const label of keepOrder) {
        if (!isFitFolded(label) || !isFolded(label)) continue;
        const failed = failedAt.current[label];
        if (failed !== undefined && width <= failed) continue;
        trying.current = label;
        unfoldForFit(label);
        return;
      }
    };

    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(row);
    return () => ro.disconnect();
  });
}

/* Collapsible cluster: as a compact chip ("TAG ▸ All") it expands on tap,
   accordion style, and the caller owns which one is open. Below 640px that
   is the only way it renders — there is no room for anything else. Above
   it, the chip is a choice: press the label of an open cluster to fold it
   away, press the chip to bring it back. Folded, the toolbar is three
   short chips that cannot reflow, which is what keeps the rest of the
   header still. */
export function Cluster({ kind, label, summary, open, onToggle, folded = false, onFold, children }: {
  kind: ClusterKind;
  label: string;
  summary?: string;
  open: boolean;
  onToggle: () => void;
  //: Folded by preference. Ignored below 640px, where it is always true.
  folded?: boolean;
  //: Fold or unfold by preference. Absent: this cluster cannot be folded.
  onFold?: (folded: boolean) => void;
  children: ReactNode;
}) {
  const wide = useWide();
  const asChip = !wide || folded;
  // Pressing the label of a cluster that is open only because the screen is
  // wide means "fold this away"; anywhere else it closes the accordion.
  const onLabel = () => { if (asChip || !onFold) onToggle(); else onFold(true); };
  const unfold = () => { if (!wide || !onFold) onToggle(); else onFold(false); };

  return (
    <>
      <button
        type="button"
        onClick={unfold}
        className={`${asChip && !open ? "inline-flex" : "hidden"} items-center gap-1 rounded-lg px-1.5 py-1`}
        style={CLUSTER[kind]}
        title={wide ? `Show the ${label.toLowerCase()} buttons` : undefined}
      >
        <span className={CLUSTER_LABEL} style={{ color: "var(--text-tertiary)" }}>{label}</span>
        {summary && <span className="text-[10px] max-w-[7rem] truncate" style={{ color: "var(--text-secondary)" }}>{summary}</span>}
        <span className="inline-flex" style={{ color: "var(--text-tertiary)" }}><Disclosure open={false} size={10} /></span>
      </button>
      <span
        className={`${!asChip || open ? "flex" : "hidden"} items-center gap-1 flex-wrap rounded-lg px-1.5 py-1`}
        style={CLUSTER[kind]}
      >
        <button
          type="button"
          onClick={onLabel}
          className={CLUSTER_LABEL}
          style={{ color: "var(--text-tertiary)" }}
          title={asChip ? undefined : onFold ? `Fold ${label.toLowerCase()} away to a chip` : undefined}
        >
          {label}
        </button>
        {children}
      </span>
    </>
  );
}
