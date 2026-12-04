import { useEffect, useReducer, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { api } from "./api";
import { useAppMode } from "./appMode";

export type ClusterKind = "tag" | "view" | "filter";

// Toolbar cluster styling — the same label means the same color on every
// tab: Tag = blue (context chips), View = violet (layout/period switches),
// Filter = amber (what's shown). Low-alpha tints stay pastel in both themes.
export const CLUSTER: Record<ClusterKind, CSSProperties> = {
  tag: { border: "1px solid hsl(215 45% 55% / 0.35)", backgroundColor: "hsl(215 60% 55% / 0.08)" },
  view: { border: "1px solid hsl(270 40% 60% / 0.35)", backgroundColor: "hsl(270 55% 60% / 0.08)" },
  filter: { border: "1px solid hsl(40 55% 50% / 0.35)", backgroundColor: "hsl(40 65% 55% / 0.08)" },
};

export const CLUSTER_LABEL = "text-[9px] uppercase tracking-wider select-none";

/** Wide enough that a cluster can be shown in full — the same 640px the
 *  layout has always used, asked as a question instead of a class, because
 *  folding is now a choice above that width and automatic below it. */
function useWide(): boolean {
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
const listeners = new Set<() => void>();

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
    overrides[key(label)] ?? app[key(label)] === true;

  const setFolded = (label: string, folded: boolean): void => {
    overrides[key(label)] = folded;
    listeners.forEach((fn) => fn());
    api.saveAppSettings({ [key(label)]: folded })
      .then(() => window.dispatchEvent(new CustomEvent("app-mode-changed")))
      .catch(() => {});  // the fold still holds for this session
  };

  return { isFolded, setFolded };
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
        <span className="text-[9px]" style={{ color: "var(--text-tertiary)" }}>▸</span>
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
