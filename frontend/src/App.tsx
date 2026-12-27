import { useState, useEffect, useRef, useCallback } from "react";
import Nav from "./components/Nav";
import WeekPlan from "./components/WeekPlan";
import Bucket from "./components/Bucket";
import Slate from "./components/Slate";
import TaskSearch, { type SearchHit } from "./components/TaskSearch";
import Habits from "./components/Habits";
import TimeTab from "./components/TimeTab";
import Goals from "./components/Goals";
import NoteEditor from "./components/NoteEditor";
import NoteTabsStrip from "./components/NoteTabsStrip";
import VaultBrowser, { type VaultBrowserState } from "./components/VaultBrowser";
import Settings from "./components/Settings";
import Tour from "./components/Tour";
import HelpGuide from "./components/HelpGuide";
import Philosophy from "./components/Philosophy";
import { useTheme } from "./useTheme";
import { api, CLIENT_SCHEMA_VERSION, type NoteTab } from "./api";
import { useAppMode, useAddonSettings } from "./appMode";
import { surfaces, surfaceEnabled, _registerSurfaceOpener } from "./surfaces";
import SurfaceBoundary from "./components/SurfaceBoundary";
import { useUiScaleShortcuts } from "./uiScale";
import { Icon } from "./components/Icon";
// Imported, not linked from /public: the build gives each drawing a name
// made from its content, so a new compass is a new URL and no cache can
// keep showing the old one.
import markOnLight from "./assets/nowspace-mark-on-light.svg";
import markOnDark from "./assets/nowspace-mark-on-dark.svg";
// The four-colour rose: shown only at home — today, in the Day view.
import markColourOnLight from "./assets/nowspace-mark-colour-on-light.svg";
import markColourOnDark from "./assets/nowspace-mark-colour-on-dark.svg";
import { PLAN_HOME_EVENT, PLAN_OPEN_EVENT, PLAN_AT_HOME_EVENT } from "./planEvents";

// A registered surface's id is a view too, so this is a string. The built-in
// names are listed for the reader, not enforced by the type.
type View = string;   // "week" | "bucket" | "slate" | "notes" | "habits" | "time" | "goals" | "settings" | <surface id>

export default function App() {
  // The view opens from the URL hash when it names one — a reload (or a
  // history entry, below) lands on the tab it was made on. Unknown names
  // fall back to the week rather than an empty view.
  const knownView = (h: string): boolean =>
    ["week", "bucket", "slate", "notes", "habits", "time", "goals", "settings"].includes(h) ||
    surfaces().some((s) => s.id === h);
  const [view, setViewRaw] = useState<View>(() => {
    const h = window.location.hash.slice(1);
    return h && knownView(h) ? h : "week";
  });
  // Every tab switch is a history entry: a link that jumps tabs — a reveal
  // from a panel, a note opened from a task — can be unwound with the
  // browser's back button instead of remembering where it came from.
  // popstate restores without pushing; that is the browser walking entries
  // it already made.
  const viewRef = useRef<View>(view);
  viewRef.current = view;
  const setView = useCallback((v: View) => {
    if (v !== viewRef.current) {
      try { window.history.pushState({ view: v }, "", "#" + v); }
      catch { /* a webview without history — the switch still happens */ }
    }
    setViewRaw(v);
  }, []);
  useEffect(() => {
    // Stamp the entry we started on, so the first back has a state to land on.
    try { window.history.replaceState({ view: viewRef.current }, "", "#" + viewRef.current); }
    catch { /* ditto */ }
    const onPop = (e: PopStateEvent) => {
      const v = (e.state as { view?: View } | null)?.view ?? window.location.hash.slice(1);
      setViewRaw(v && knownView(v) ? v : "week");
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The Plan on today, in the Day view, is home, and home is the compass:
  // it lights instead of the Plan tab. The Plan says when it gets there or
  // leaves; it starts there, and its first word arrives before this
  // listener does, so the default is true.
  const [planHome, setPlanHome] = useState(true);
  useEffect(() => {
    const on = (e: Event) => setPlanHome(!!(e as CustomEvent<boolean>).detail);
    window.addEventListener(PLAN_AT_HOME_EVENT, on);
    return () => window.removeEventListener(PLAN_AT_HOME_EVENT, on);
  }, []);
  // The navigation seam: an extension may ask to show a view, and the ask
  // is exactly a setView — nothing read, written or refreshed on the way.
  useEffect(() => {
    _registerSurfaceOpener(setView);
    return () => _registerSurfaceOpener(null);
  }, [setView]);
  // The Slate is the funnel's ambient surface — binding questions and
  // rehearsal. With Basic there is nothing for it to show.
  const { funnel: funnelOn } = useAppMode();
  // Registered extension tabs. Empty in the baseline: nothing registers, so
  // this renders nothing and the panels below are exactly what they were.
  const addonSettings = useAddonSettings();
  const activeSurfaces = surfaces().filter((s) => surfaceEnabled(s, addonSettings));
  useUiScaleShortcuts();   // desktop app only — a browser already has ⌘ +/-
  // Notes held open in the Notes tab, one sub-tab each. Opening a note from a
  // task or a [[link]] adds it here and switches to the tab, so notes and
  // tasks live in separate tabs you can flip between (parallel work without an
  // overlay — works at phone width too). The strip is vault-shared, so the
  // same notes are open on every installation.
  const [noteTabs, setNoteTabs] = useState<NoteTab[]>([]);
  const [activeNote, setActiveNote] = useState<string | null>(null);
  const [maxOpenNotes, setMaxOpenNotes] = useState(5);
  // Which tab was looked at when — decides who gets closed at the limit.
  // Local: it's about this device's reading, not a shared fact.
  const lastSeen = useRef<Map<string, number>>(new Map());
  const seenTick = useRef(0);
  const notesLoaded = useRef(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Debounced strip write. Tab churn is a workspace gesture, not a record —
  // one write per settled state keeps the synced settings file quiet.
  const persistTabs = (tabs: NoteTab[]) => {
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      api.saveNotesSettings({ tabs }).catch(() => { /* older backend: strip stays local */ });
    }, 1200);
  };

  const commitTabs = (tabs: NoteTab[]) => { setNoteTabs(tabs); persistTabs(tabs); };

  // A note that was not open yet, opened by a jump (a link on Plan, Bucket,
  // the Slate): it opens rendered, to be read, rather than split for editing.
  const [previewOnOpen, setPreviewOnOpen] = useState<string | null>(null);

  // A double-click on a note's tab, or on it in the vault list: open it to
  // write in. The clicks that lead up to it clear the last ask, so a repeat
  // counts as new and coming back to the tab later does not.
  const [editAsk, setEditAsk] = useState<string | null>(null);

  const showNote = (path: string, name: string) => {
    setView("notes");
    setEditAsk(null);
    if (!noteTabs.some((t) => t.path === path)) setPreviewOnOpen(path);
    setActiveNote(path);
    lastSeen.current.set(path, ++seenTick.current);
    setNoteTabs((prev) => {
      if (prev.some((t) => t.path === path)) return prev; // already open
      let next = [...prev, { path, name, pinned: false }];
      // At the limit, close the unpinned tab left longest unread. Pinned tabs
      // are never evicted, so pinning past the limit is allowed to grow the
      // strip — the number is where Nowspace starts tidying, not a wall.
      while (next.length > maxOpenNotes) {
        const victim = next
          .filter((t) => !t.pinned && t.path !== path)
          .sort((a, b) => (lastSeen.current.get(a.path) ?? 0) - (lastSeen.current.get(b.path) ?? 0))[0];
        if (!victim) break;
        next = next.filter((t) => t.path !== victim.path);
      }
      persistTabs(next);
      return next;
    });
  };

  const selectNote = (path: string) => {
    setPreviewOnOpen(null);
    setEditAsk(null);
    setActiveNote(path);
    lastSeen.current.set(path, ++seenTick.current);
  };

  const closeNote = (path: string) => {
    setNoteTabs((prev) => {
      const next = prev.filter((t) => t.path !== path);
      persistTabs(next);
      if (activeNote === path) {
        const at = prev.findIndex((t) => t.path === path);
        setActiveNote(next.length ? next[Math.min(at, next.length - 1)].path : null);
      }
      return next;
    });
  };

  const togglePinNote = (path: string) =>
    commitTabs(noteTabs.map((t) => (t.path === path ? { ...t, pinned: !t.pinned } : t)));

  const reorderNotes = (fromPath: string, toPath: string) => {
    const from = noteTabs.findIndex((t) => t.path === fromPath);
    const to = noteTabs.findIndex((t) => t.path === toPath);
    if (from === -1 || to === -1) return;
    const next = [...noteTabs];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    commitTabs(next);
  };

  const clearAllNotes = () => { setActiveNote(null); commitTabs([]); };

  // The Notes tab's own vault panel and status bar, mirroring how Plan and
  // Bucket carry a corner button and a bottom bar.
  const [guideSection, setGuideSection] = useState<string | undefined>();
  const [vaultOpen, setVaultOpen] = useState(false);
  const notesVaultStateRef = useRef<VaultBrowserState | null>(null);
  const [noteStatus, setNoteStatus] = useState<{ saving: boolean; unsaved: boolean; path: string } | null>(null);
  // Breadcrumb click in the editor: show that folder in the vault panel,
  // opening it if it was closed. The nonce lets the same folder be asked for
  // twice — you may have browsed elsewhere in between.
  const [vaultFocus, setVaultFocus] = useState<{ path: string; nonce: number } | undefined>();
  const showVaultFolder = (folder: string) => {
    setVaultOpen(true);
    setVaultFocus((prev) => ({ path: folder, nonce: (prev?.nonce ?? 0) + 1 }));
  };
  const [vaultReady, setVaultReady] = useState<boolean | null>(null); // null = checking
  const [backendUp, setBackendUp] = useState(false);
  const [slowStart, setSlowStart] = useState(false);

  // Wait for the backend before mounting anything that fetches. The desktop
  // app boots its bundled backend at launch, which can take ~15s to unpack —
  // without this gate every initial fetch fails once and never retries.
  useEffect(() => {
    let cancelled = false;
    const started = Date.now();
    (async () => {
      while (!cancelled) {
        try {
          const h = await api.health();
          if (!cancelled) {
            setBackendUp(true);
            applySkew(h);
          }
          return;
        } catch {
          if (Date.now() - started > 15000) setSlowStart(true);
          await new Promise((r) => setTimeout(r, 800));
        }
      }
    })();
    return () => { cancelled = true; };
  }, []);
  const [schemaSkew, setSchemaSkew] = useState<"client-old" | "backend-old" | "vault-newer" | null>(null);

  // Version-skew check: every instance (desktop app, PWA, dev) must speak
  // the same bucket schema or writes are refused — surface the mismatch
  // proactively instead of at the first save. Three cases:
  //  - backend newer than this UI  → stale bundle (PWA cache) → reload
  //  - backend older than this UI  → server needs updating
  //  - VAULT newer than both       → the marker synced in with the files:
  //    another device already upgraded. This is the only signal an
  //    isolated matched pair (the desktop app) can ever receive.
  const applySkew = (h: { schema_version?: number; vault_schema?: number }) => {
    const backendSchema = h.schema_version ?? 1;
    const vaultSchema = h.vault_schema ?? 0;
    if (backendSchema > CLIENT_SCHEMA_VERSION) setSchemaSkew("client-old");
    else if (backendSchema < CLIENT_SCHEMA_VERSION) setSchemaSkew("backend-old");
    else if (vaultSchema > CLIENT_SCHEMA_VERSION) setSchemaSkew("vault-newer");
    else setSchemaSkew(null);
  };

  // Re-check every 5 minutes: Syncthing can deliver an upgraded vault (or a
  // deployment can update the backend) while the app sits open.
  useEffect(() => {
    if (!backendUp) return;
    const t = setInterval(() => { api.health().then(applySkew).catch(() => {}); }, 5 * 60_000);
    return () => clearInterval(t);
  }, [backendUp]);

  // Once the backend is up, check if vault is configured and valid
  useEffect(() => {
    if (!backendUp) return;
    api.getSettings().then((s) => {
      if (s.funnel?.evening_cutoff) setEveningCutoff(s.funnel.evening_cutoff);
      // Restore the shared note strip once — a later load must not stamp on
      // tabs opened since, and never triggers a write of what we just read
      if (!notesLoaded.current && s.notes) {
        notesLoaded.current = true;
        if (s.notes.max_open) setMaxOpenNotes(s.notes.max_open);
        const restored = s.notes.tabs || [];
        if (restored.length > 0) {
          setNoteTabs(restored);
          setActiveNote(restored[0].path);
          restored.forEach((t) => lastSeen.current.set(t.path, ++seenTick.current));
        }
      }
      // Readiness is about the vault alone
      if (s.vault_status.exists && s.vault_status.has_para) {
        setVaultReady(true);
      } else {
        setVaultReady(false);
        setView("settings");
      }
    }).catch(() => {
      setVaultReady(false);
      setView("settings");
    });
  }, [backendUp]);
  const { theme, setTheme, dark } = useTheme();

  // The Slate opens from the compass logo (no tab — the app's face is the
  // ambient surface). After the evening cutoff a quiet half-moon appears
  // next to the logo: a state signal, never a badge or a count. Entry stays
  // available at any hour — the surface filters itself by time.
  const [eveningCutoff, setEveningCutoff] = useState("21:00");
  const [minuteTick, setMinuteTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setMinuteTick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);
  const isEvening = (() => {
    void minuteTick; // recompute each minute
    const [ch, cm] = eveningCutoff.split(":").map((x) => parseInt(x, 10));
    const now = new Date();
    const mins = now.getHours() * 60 + now.getMinutes();
    return mins >= (isNaN(ch) ? 21 : ch) * 60 + (isNaN(cm) ? 0 : cm) || mins < 5 * 60;
  })();

  // Offline banner: api.ts broadcasts state changes when the service
  // worker starts (or stops) serving cache fallbacks. false = online,
  // string/null = offline (string carries the cached data's timestamp).
  const [offlineAt, setOfflineAt] = useState<string | null | false>(false);
  useEffect(() => {
    const off = (e: Event) => setOfflineAt((e as CustomEvent).detail?.at ?? null);
    const on = () => setOfflineAt(false);
    window.addEventListener("nowspace-offline", off);
    window.addEventListener("nowspace-online", on);
    return () => {
      window.removeEventListener("nowspace-offline", off);
      window.removeEventListener("nowspace-online", on);
    };
  }, []);

  // Task search: 🔍 in the header or ⌘K / Ctrl-K. Picking a hit switches
  // to the owning tab and fires nowspace-reveal so the view scrolls to and
  // flashes the task.
  const [searchOpen, setSearchOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // The ↻ on a planned task asks for its schedule: switch to the Bucket and
  // let it find the row — same two-step the search uses, because the tab has
  // to be showing before it can scroll to anything.
  useEffect(() => {
    const open = (e: Event) => {
      const id = (e as CustomEvent).detail?.id;
      if (!id) return;
      setView("bucket");
      setTimeout(() => window.dispatchEvent(new CustomEvent("nowspace-reveal-recurrence", { detail: { id } })), 120);
    };
    window.addEventListener("nowspace-open-recurrence", open);
    return () => window.removeEventListener("nowspace-open-recurrence", open);
  }, []);

  const pickSearchHit = (hit: SearchHit) => {
    setSearchOpen(false);
    setView(hit.source === "bucket" ? "bucket" : "week");
    // let the tab mount/show before the view tries to scroll
    setTimeout(() => window.dispatchEvent(new CustomEvent("nowspace-reveal", { detail: hit })), 120);
  };

  // First-run tour + help. The tour auto-opens once the vault is ready on a
  // browser that has never finished (or skipped) it.
  const [tourOpen, setTourOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [philosophyOpen, setPhilosophyOpen] = useState(false);
  useEffect(() => {
    if (vaultReady && !localStorage.getItem("nowspace-tour-seen")) setTourOpen(true);
  }, [vaultReady]);
  const closeTour = () => {
    localStorage.setItem("nowspace-tour-seen", "1");
    setTourOpen(false);
  };

  // Update detection. Web/PWA: the served assets carry version.json — when
  // the server gets updated (the mini pulls hourly) an already-open app
  // keeps running old code until reloaded, so check on foreground and every
  // 5 minutes and offer a restart. Desktop: the bundle only changes via a
  // rebuild, so instead ask our backend once per launch what version the
  // configured deployment runs (update_check_url in config.yaml — it tracks
  // main) and offer to skip that version. Dev has HMR.
  const [updateVersion, setUpdateVersion] = useState<string | null>(null);
  useEffect(() => {
    if (import.meta.env.DEV || !backendUp) return;
    const isNewer = (v: string) => {
      const a = v.split(".").map(Number), b = __APP_VERSION__.split(".").map(Number);
      for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
      return false;
    };
    if (__IS_TAURI__) {
      api.updateCheck().then(({ version }) => {
        if (version && isNewer(version) && localStorage.getItem("nowspace-skipped-update") !== version) {
          setUpdateVersion(version);
        }
      }).catch(() => {});
      return;
    }
    let cancelled = false;
    const check = async () => {
      try {
        const r = await fetch("/version.json", { cache: "no-store" });
        if (!r.ok) return;
        const v = (await r.json()).version;
        if (!cancelled && v && isNewer(v)) setUpdateVersion(v);
      } catch { /* offline — try again later */ }
    };
    const onVis = () => { if (!document.hidden) check(); };
    document.addEventListener("visibilitychange", onVis);
    const iv = setInterval(check, 5 * 60 * 1000);
    check();
    return () => { cancelled = true; document.removeEventListener("visibilitychange", onVis); clearInterval(iv); };
  }, [backendUp]);

  if (!backendUp) {
    return (
      <div className="h-screen flex flex-col items-center justify-center gap-3" style={{ height: "100dvh", backgroundColor: "var(--bg)", color: "var(--text)" }}>
        <img src={markOnLight} alt="Nowspace" className="logo-on-light w-12 h-12 animate-pulse" />
        <img src={markOnDark} alt="Nowspace" className="logo-on-dark w-12 h-12 animate-pulse" />
        <p className="text-sm" style={{ color: "var(--text-secondary)" }}>Starting Nowspace…</p>
        {slowStart && (
          <p className="text-xs max-w-xs text-center" style={{ color: "var(--text-secondary)" }}>
            Still waiting for the backend on port 8000. The desktop app starts
            its own — first launch can take a little while.
          </p>
        )}
      </div>
    );
  }

  /** Home is the compass's own place: the Plan on today, or the slate.
   *  There no tab is lit, and the compass turns from grey to its four
   *  colours — no fill behind it, which would dull them. */
  const compassLit = funnelOn ? view === "slate" : view === "week" && planHome;

  return (
    /* Height must be the DYNAMIC viewport, not 100vh. On phones 100vh is the
       large viewport — it excludes the collapsible URL bar — so the shell
       ends up taller than what's visible, the document itself gains that
       much scroll, and everything inside <main> (the pinned Tag/View/Filter
       toolbars) drifts up under the sticky nav. dvh tracks the visible box,
       so the document never scrolls and pinned means pinned. The h-screen
       class stays as the fallback: browsers without dvh drop the inline
       declaration and land on 100vh. */
    <div className="app-shell flex flex-col" style={{ backgroundColor: "var(--bg)", color: "var(--text)" }}>
      {/* Sticky top nav */}
      <div className="sticky top-0 z-40 px-2 sm:px-4 py-2" style={{ backgroundColor: "var(--bg)", borderBottom: "1px solid var(--border)" }}>
        <div className="mx-auto max-w-6xl flex items-center gap-2 sm:gap-4">
          <header className="shrink-0">
            <button
              onClick={() => {
                if (funnelOn) { setView(view === "slate" ? "week" : "slate"); return; }
                // The compass goes home: the Plan, on today, in the Day view.
                setView("week");
                window.dispatchEvent(new CustomEvent(PLAN_HOME_EVENT));
              }}
              className="flex items-center gap-2.5 h-8 rounded-md px-1 transition-colors hover:bg-theme-tertiary"
              aria-current={compassLit ? "page" : undefined}
              title={!funnelOn ? "Home: today's plan"
                : isEvening
                ? "The evening slate — what you're rehearsing (tap again to leave)"
                : "The slate — the questions you're carrying (tap again to leave)"}
              aria-label={funnelOn ? "Open the slate" : "Home: today's plan"}
            >
              {/* Grey everywhere else; at home the colour fades in over it.
                  A small reward for being on today, not a signal to act. */}
              <span className="relative w-[26px] h-[26px] shrink-0">
                <img src={markOnLight} alt="" className="logo-on-light absolute inset-0 w-[26px] h-[26px]" />
                <img src={markOnDark} alt="" className="logo-on-dark absolute inset-0 w-[26px] h-[26px]" />
                <img src={markColourOnLight} alt="" className={`logo-on-light absolute inset-0 w-[26px] h-[26px] transition-opacity duration-500 ${compassLit ? "opacity-100" : "opacity-0"}`} />
                <img src={markColourOnDark} alt="" className={`logo-on-dark absolute inset-0 w-[26px] h-[26px] transition-opacity duration-500 ${compassLit ? "opacity-100" : "opacity-0"}`} />
              </span>
              <h1 className="wordmark hidden md:block" style={{ color: "var(--text)" }}>Nowspace</h1>
              {funnelOn && isEvening && <span className="text-xs -ml-1" aria-hidden="true">🌒</span>}
            </button>
          </header>
          <Nav
            current={compassLit ? null : view}
            onChange={(v) => {
              setView(v);
              // The Plan tab is for planning ahead: it opens the multi-day
              // view used last. The compass, not the tab, is "today".
              if (v === "week") window.dispatchEvent(new CustomEvent(PLAN_OPEN_EVENT));
            }}
            onSearch={() => setSearchOpen(true)}
            onSettings={() => setView("settings")}
            theme={theme}
            dark={dark}
            onThemeChange={setTheme}
          />
        </div>
      </div>

      {/* Version-skew banner: this instance and its backend disagree on the
          bucket data format — writes are refused server-side until they
          match, so say it up front instead of failing at the first save. */}
      {schemaSkew && (
        <div className="px-3 py-1.5 text-center text-xs font-medium flex items-center justify-center gap-2"
          style={{ backgroundColor: "var(--amber-bg)", color: "var(--amber-text)", borderBottom: "1px solid var(--amber-border)" }}>
          {schemaSkew === "client-old" ? (
            <>
              This Nowspace app is older than its server — bucket edits will be
              refused to protect your data.
              <button onClick={() => window.location.reload()} className="underline font-semibold">
                Reload to update
              </button>
            </>
          ) : schemaSkew === "vault-newer" ? (
            <>Another device has already upgraded this vault. You can read here,
              but update this Nowspace installation before you edit anything.</>
          ) : (
            <>The Nowspace server on this machine is out of date — update it
              (desktop app: rebuild the backend) before editing the bucket.</>
          )}
        </div>
      )}

      {/* Offline banner */}
      {offlineAt !== false && (
        <div className="px-3 py-1.5 text-center text-xs font-medium"
          style={{ backgroundColor: "var(--bg-tertiary)", color: "var(--text-secondary)", borderBottom: "1px solid var(--border)" }}>
          Offline — showing your plan as of{" "}
          {offlineAt ? new Date(offlineAt).toLocaleString([], { hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" }) : "your last visit"}.
          Changes won't be saved until you're back online.
        </div>
      )}

      {/* Notes tab: vault button and status bar — the same corner-button and
          bottom-bar pattern the Plan and Bucket tabs use. */}
      {view === "notes" && (
        <>
          <div className={`fixed bottom-8 z-40 flex items-end gap-2 ${vaultOpen ? "right-6 md:right-[max(21.5rem,calc(50vw-14.5rem))]" : "right-6"}`}>
            <div
              className="relative cursor-pointer transition-all duration-200 hover:scale-105"
              title="Vault — browse, search, add a note or folder anywhere"
              onClick={() => setVaultOpen((v) => !v)}
            >
              <div className={`w-11 h-11 rounded-xl flex items-center justify-center text-lg shadow-md border-2 transition-colors ${
                vaultOpen ? "bg-theme-active-solid border-[var(--accent)] text-theme-active" : "bg-card border-theme-strong hover:border-[var(--accent)]/40 text-theme-secondary"
              }`}><Icon name="vault" size={20} /></div>
            </div>
          </div>
          <div className="fixed bottom-0 left-0 right-0 z-30 backdrop-blur border-t px-4 py-1"
            style={{ backgroundColor: "color-mix(in srgb, var(--bg) 95%, transparent)", borderColor: "var(--border)" }}>
            <div className="max-w-6xl mx-auto flex items-center gap-2 text-[10px]" style={{ color: "var(--text-tertiary)" }}>
              {noteStatus && activeNote ? (
                /* Saved is a small tick in the accent with the word in
                   text-secondary: no pill, no green (guide, Notes). */
                <span className="py-0.5 font-medium text-theme-secondary">
                  {noteStatus.saving ? "Saving…" : noteStatus.unsaved ? "Unsaved"
                    : <span className="inline-flex items-center gap-1"><Icon name="saved" size={12} style={{ color: "var(--accent)" }} />Saved</span>}
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded" style={{ backgroundColor: "var(--bg-secondary)" }}>No note open</span>
              )}
              {activeNote && <span className="truncate">{activeNote}</span>}
              <span className="flex-1" />
              <span className="whitespace-nowrap">{noteTabs.length}/{maxOpenNotes} open</span>
            </div>
          </div>
        </>
      )}

      {/* New-version pill */}
      {updateVersion && (
        <div className="fixed bottom-20 inset-x-0 z-50 flex justify-center pointer-events-none">
          <div className="pointer-events-auto flex items-center gap-2 px-3 py-2 rounded-full shadow-lg text-xs font-medium"
            style={{ backgroundColor: "var(--accent)", color: "var(--on-accent)" }}>
            {__IS_TAURI__ ? (
              <>
                <span title="Update: git pull, ./build-backend.sh, npm run tauri:build">
                  Nowspace v{updateVersion} is out — rebuild the app to update
                </span>
                <button
                  onClick={() => { localStorage.setItem("nowspace-skipped-update", updateVersion); setUpdateVersion(null); }}
                  className="px-2 py-0.5 rounded-full bg-[var(--on-accent)]/15 hover:bg-[var(--on-accent)]/25 font-semibold"
                  title="Don't show again for this version"
                >
                  Skip this version
                </button>
              </>
            ) : (
              <>
                <span>Nowspace v{updateVersion} is ready</span>
                <button onClick={() => window.location.reload()} className="px-2 py-0.5 rounded-full bg-[var(--on-accent)]/15 hover:bg-[var(--on-accent)]/25 font-semibold">
                  Restart
                </button>
              </>
            )}
            <button onClick={() => setUpdateVersion(null)} className="inline-flex opacity-70 hover:opacity-100" aria-label="Dismiss" title="Dismiss"><Icon name="close" size={14} /></button>
          </div>
        </div>
      )}

      {/* Scrollable content */}
      {/* On the Plan a sideways swipe changes the day, so it must not also be
          the browser's back gesture. Everywhere else it still is: that is how
          you get back to the Plan from a note you opened there. */}
      <main className={`flex-1 overflow-y-auto px-2 sm:px-4 py-2 sm:py-4 ${view === "week" ? "overscroll-x-none" : ""}`}>
        <div className="mx-auto max-w-6xl">
          <div className={view === "week" ? "" : "hidden"}>
            <WeekPlan onOpenNote={showNote} />
          </div>
          <div className={view === "bucket" ? "" : "hidden"}>
            <Bucket onOpenNote={showNote} />
          </div>
          <div className={view === "slate" ? "" : "hidden"}>
            <Slate active={view === "slate"} onOpenNote={showNote} />
          </div>
          <div className={view === "notes" ? "" : "hidden"}>
            <NoteTabsStrip
              tabs={noteTabs}
              activePath={activeNote}
              maxOpen={maxOpenNotes}
              onSelect={selectNote}
              onEdit={setEditAsk}
              onClose={closeNote}
              onTogglePin={togglePinNote}
              onReorder={reorderNotes}
              onClearAll={clearAllNotes}
            />
            <div className="flex gap-0 items-start">
              <div className={`min-w-0 ${vaultOpen ? "flex-1" : "w-full"}`}>
                {activeNote ? (
                  <NoteEditor
                    key={activeNote}
                    embedded
                    initialPath={activeNote}
                    initialName={noteTabs.find((t) => t.path === activeNote)?.name}
                    /* Closing a note closes the tab — the Notes tab is where
                       you are, so it shouldn't throw you back to Plan */
                    onClose={() => closeNote(activeNote)}
                    onStatus={setNoteStatus}
                    onOpenFolder={showVaultFolder}
                    startInPreview={previewOnOpen === activeNote}
                    editRequested={editAsk === activeNote}
                    active={view === "notes"}
                  />
                ) : (
                  <div className="max-w-lg mx-auto text-center py-16 px-4" style={{ color: "var(--text-secondary)" }}>
                    <p className="text-sm">No note open yet.</p>
                    <p className="text-xs mt-1">Tap a <span className="num">[[link]]</span> in your notes, or a linked note on a task, and it opens here — flip back to Plan any time without losing your place. The vault button, bottom right, opens the vault: browse, search, and make a note or folder anywhere.</p>
                  </div>
                )}
              </div>
              {/* Vault panel — opening a note from here adds it as a sub-tab,
                  so browsing and reading happen in the same place */}
              {vaultOpen && (
                /* flex column, so VaultBrowser's own h-full/flex-1 list has a
                   height to scroll inside. Without it the panel was capped and
                   overflow-hidden: the tree was simply cut off, with no way to
                   reach the rest. The header stays put and the list scrolls. */
                <div className="w-full md:w-80 shrink-0 border-l md:pl-0 flex flex-col max-h-[calc(100dvh-160px)] overflow-hidden sticky top-[72px] self-start rounded-lg"
                  style={{ borderColor: "var(--border-strong)", backgroundColor: "var(--bg-secondary)" }}>
                  <VaultBrowser
                    onClose={() => setVaultOpen(false)}
                    stateRef={notesVaultStateRef}
                    onOpenNote={showNote}
                    onEditNote={setEditAsk}
                    /* Only when a note is actually open to receive it —
                       otherwise the + would be a button that does nothing */
                    onInsertLink={activeNote
                      ? (name) => window.dispatchEvent(new CustomEvent("note-insert-link", { detail: { name } }))
                      : undefined}
                    focusFolder={vaultFocus}
                  />
                </div>
              )}
            </div>
          </div>
          <div className={view === "habits" ? "max-w-3xl mx-auto" : "hidden"}>
            <Habits onOpenNote={showNote} />
          </div>
          {/* Wider than the other single-column tabs: Time puts the log and
              the distribution side by side, and 3xl left both cramped. */}
          <div className={view === "time" ? "max-w-6xl mx-auto" : "hidden"}>
            {/* Hidden, not unmounted — so the tab has to be told when it is
                being looked at, or it cannot know a day has passed. */}
            <TimeTab active={view === "time"} />
          </div>
          <div className={view === "goals" ? "max-w-3xl mx-auto" : "hidden"}>
            <Goals />
          </div>
          {/* Registered surfaces, in the same hidden-div pattern as the
              built-ins so a tab keeps its state while you work elsewhere.
              Each one is wrapped: an extension that throws costs its own tab
              and nothing else. */}
          {activeSurfaces.map((s) => (
            <div key={s.id} className={view === s.id ? "" : "hidden"}>
              <SurfaceBoundary id={s.id} name={s.name}>
                <s.component onOpenNote={showNote} />
              </SurfaceBoundary>
            </div>
          ))}
          <div className={view === "settings" ? "max-w-3xl mx-auto" : "hidden"}>
            <Settings
              onVaultReady={() => {
                if (!vaultReady) {
                  setVaultReady(true);
                  setView("week");
                }
              }}
              theme={theme}
              onThemeChange={setTheme}
              onOpenTour={() => setTourOpen(true)}
              onOpenGuide={(section) => { setGuideSection(section); setGuideOpen(true); }}
              onOpenPhilosophy={() => setPhilosophyOpen(true)}
            />
          </div>
        </div>
      </main>

      {searchOpen && <TaskSearch onPick={pickSearchHit} onClose={() => setSearchOpen(false)} />}
      {tourOpen && <Tour onClose={closeTour} onOpenGuide={() => { closeTour(); setGuideOpen(true); }} />}
      {guideOpen && <HelpGuide initialSection={guideSection} onClose={() => { setGuideOpen(false); setGuideSection(undefined); }} />}
      {philosophyOpen && <Philosophy onClose={() => setPhilosophyOpen(false)} />}
    </div>
  );
}
