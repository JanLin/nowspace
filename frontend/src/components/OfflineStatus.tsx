import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { settleIssue } from "../api";
import { stripBucketMeta, stripCtxTokens } from "../contexts";
import { offlineStatus, onOfflineStatus, type OfflineStatus as Status, type SyncIssue } from "../offline";
import { Icon } from "./Icon";

/* The connection, in the header, and only when there is something to say:
   no connection, edits on their way, or a choice a sync could not make. It
   states a fact about the system: neutral colours, no count. */

const readable = (text: string) => stripBucketMeta(stripCtxTokens(text));
const when = (iso: string) =>
  new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export default function OfflineStatus() {
  const s = useSyncExternalStore(onOfflineStatus, offlineStatus);
  return s.offline || s.syncing || s.waiting || s.issues.length > 0 ? <ConnectionSymbol s={s} /> : null;
}

function ConnectionSymbol({ s }: { s: Status }) {
  // A tap pins it open (there is no hovering on a phone); a mouse only has to
  // rest on it.
  const [pinned, setPinned] = useState(false);
  const [hover, setHover] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!pinned) return;
    const outside = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setPinned(false);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setPinned(false); };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", esc); };
  }, [pinned]);

  const asks = s.issues.length > 0;
  const name = s.offline ? "Offline" : s.syncing ? "Syncing" : asks ? "Synced, with something to settle" : "Changes waiting to sync";
  return (
    <div ref={box} className="relative shrink-0"
      onPointerEnter={(e) => { if (e.pointerType === "mouse") setHover(true); }}
      onPointerLeave={() => setHover(false)}>
      <button onClick={() => setPinned((p) => !p)} aria-expanded={pinned || hover} aria-label={name}
        className="relative h-8 w-8 rounded-md inline-flex items-center justify-center text-theme-secondary hover:text-theme hover:bg-theme-tertiary transition-colors">
        {s.offline ? <Icon name="offline" size={18} />
          : s.syncing ? <Icon name="refresh" size={18} className="animate-spin" />
          : <Icon name="cloud" size={18} />}
        {(s.waiting || asks) && !s.syncing && (
          <span className="absolute top-1 right-1 w-[7px] h-[7px] rounded-full" aria-hidden
            style={{ backgroundColor: "var(--accent)", boxShadow: "0 0 0 2px var(--bg)" }} />
        )}
      </button>
      {(pinned || hover) && (
        // The padding bridges the gap, so the mouse can travel into the panel
        <div className="absolute left-0 top-full pt-1 z-50 w-[min(20rem,calc(100vw-4.5rem))]">
          <div role="status" className="rounded-lg shadow-lg p-3 text-xs space-y-2 max-h-[70vh] overflow-y-auto"
            style={{ backgroundColor: "var(--card)", border: "1px solid var(--border-strong)", color: "var(--text-secondary)" }}>
            {s.offline ? (
              <>
                <p className="font-semibold" style={{ color: "var(--text)" }}>
                  Offline{s.at ? ` — plan from ${when(s.at)}` : ""}
                </p>
                <p>You can edit this week, next week and the bucket, move tasks between them, and write in each day's notes.{" "}
                  {s.waiting ? "Your changes are kept on this device and sync when you reconnect."
                    : "Changes are kept on this device and sync when you reconnect."}</p>
                <p>Needs a connection: starting a new week, bringing over tasks from last week, the
                  diary, notes in the vault, goals, time tracking and settings.</p>
              </>
            ) : s.syncing ? (
              <p>Syncing the changes made offline…</p>
            ) : s.waiting ? (
              <>
                <p className="font-semibold" style={{ color: "var(--text)" }}>Changes waiting to sync</p>
                <p>They are kept on this device{s.error ? `, but the server answered: ${s.error}` : "."}</p>
              </>
            ) : null}
            {s.issues.map((i) => <Issue key={i.id} issue={i} offline={s.offline} />)}
          </div>
        </div>
      )}
    </div>
  );
}

function Issue({ issue, offline }: { issue: SyncIssue; offline: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const settle = async (mine: boolean) => {
    setBusy(true);
    try { await settleIssue(issue, mine); }
    catch (e) { setError(e instanceof Error ? e.message : "That didn't work"); setBusy(false); }
  };
  const day = issue.day ? issue.day[0].toUpperCase() + issue.day.slice(1) : "";
  const place = issue.week ? [day, issue.week.replace(/^Week /, "")].filter(Boolean).join(", ") : "Bucket";
  const button = "w-full text-left px-2 py-1.5 rounded border border-theme-strong hover:bg-theme-tertiary disabled:opacity-50";
  return (
    <div className="pt-2 space-y-1.5 first:pt-0">
      {issue.kind === "text" ? (
        <>
          <p className="font-semibold" style={{ color: "var(--text)" }}>Changed in two places — {place}</p>
          <button className={button} disabled={busy || offline} onClick={() => settle(true)}>
            <span className="block text-theme-tertiary">Keep this device's</span>
            <span style={{ color: "var(--text)" }}>{readable(issue.mine || "")}</span>
          </button>
          <button className={button} disabled={busy} onClick={() => settle(false)}>
            <span className="block text-theme-tertiary">Keep the other</span>
            <span style={{ color: "var(--text)" }}>{readable(issue.task.text)}</span>
          </button>
        </>
      ) : (
        <>
          <p className="font-semibold" style={{ color: "var(--text)" }}>Not applied — {readable(issue.task.text)}</p>
          <p>{issue.reason}</p>
          <button className="px-2 py-1 rounded bg-theme-tertiary" onClick={() => settle(false)}>OK</button>
        </>
      )}
      {error && <p>{error}</p>}
    </div>
  );
}
