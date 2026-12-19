import { useState, useEffect, useCallback, useRef } from "react";
import { api } from "../api";
import type { VaultStatus } from "../api";
import { useUiScale, isDesktopApp } from "../uiScale";
import { Icon } from "./Icon";

interface FolderEntry {
  name: string;
  path: string;
}

type BrowseTarget = "vault" | "__new__" | string; // "vault" = vault path picker, "__new__" = new ref link, string = editing ref link key
type BrowseMode = "system" | "vault"; // system = absolute paths, vault = relative to vault root

// One editable row in the Contexts card (tag letter, name, group prefixes as CSV)
type CtxRow = { abbrev: string; name: string; groups: string };

function buildCtxRows(contexts: Record<string, string[]>, tags: Record<string, string>): CtxRow[] {
  const abbrevOf: Record<string, string> = {};
  Object.entries(tags).forEach(([a, n]) => { if (!(n in abbrevOf)) abbrevOf[n] = a; });
  const names = ["work", "volunteer", "personal",
    ...Object.keys(contexts).filter((n) => !["work", "volunteer", "personal"].includes(n)).sort(),
    ...Object.values(tags).filter((n) => !["work", "volunteer", "personal"].includes(n) && !(n in contexts)).sort(),
  ];
  return [...new Set(names)].map((name) => ({
    abbrev: abbrevOf[name] || "",
    name,
    groups: (contexts[name] || []).join(", "),
  }));
}

export default function Settings({
  onVaultReady,
  theme,
  onThemeChange,
  onOpenTour,
  onOpenGuide,
  onOpenPhilosophy,
}: {
  onVaultReady?: () => void;
  /** Appearance and help moved here off the header, which had run out of
      room on a 360px phone — the theme control was hanging off the edge. */
  theme?: "light" | "dark" | "system";
  onThemeChange?: (t: "light" | "dark" | "system") => void;
  onOpenTour?: () => void;
  onOpenGuide?: (section?: string) => void;
  onOpenPhilosophy?: () => void;
}) {
  const [vaultPath, setVaultPath] = useState("");
  const [planFolder, setPlanFolder] = useState("");
  const [planFolderTarget, setPlanFolderTarget] = useState("");
  const [archiveFolder, setArchiveFolder] = useState("");
  const [moving, setMoving] = useState(false);
  const [moveResult, setMoveResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [moveTarget, setMoveTarget] = useState("");
  const [vaultRoot, setVaultRoot] = useState("");
  const [referenceLinks, setReferenceLinks] = useState<Record<string, string>>({});
  const [diaryFolder, setDiaryFolder] = useState("");
  const [diaryFolderSaved, setDiaryFolderSaved] = useState(false);
  const [funnelLimit, setFunnelLimit] = useState(4);
  const [funnelCutoff, setFunnelCutoff] = useState("21:00");
  const [funnelSaved, setFunnelSaved] = useState(false);
  const [appMode, setAppMode] = useState<"basic" | "advanced">("advanced");
  const [funnelOn, setFunnelOn] = useState(true);
  const [handoffOn, setHandoffOn] = useState(false);
  const { scale: uiScale, setScale: setUiScale, min: scaleMin, max: scaleMax, step: scaleStep } = useUiScale();
  const [notesMaxOpen, setNotesMaxOpen] = useState(5);
  const [notesSaved, setNotesSaved] = useState(false);
  const [agentAreas, setAgentAreas] = useState<import("../api").HandoffArea[]>([]);
  const [areasSaved, setAreasSaved] = useState(false);
  const [vaultStatus, setVaultStatus] = useState<VaultStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Vault validation
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] = useState<{
    vault_path: string;
    vault_root: string;
    vault_status: VaultStatus;
    reference_links: Record<string, string>;
  } | null>(null);
  const validateTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // New reference link form
  const [newName, setNewName] = useState("");
  const [newPath, setNewPath] = useState("");

  // Folder browser (shared between vault picker and ref group picker)
  const [browseTarget, setBrowseTarget] = useState<BrowseTarget | null>(null);
  const [browseMode, setBrowseMode] = useState<BrowseMode>("system");
  const [browsePath, setBrowsePath] = useState("");
  const [browseParent, setBrowseParent] = useState<string | null>(null);
  const [browseFolders, setBrowseFolders] = useState<FolderEntry[]>([]);
  const [browseLoading, setBrowseLoading] = useState(false);

  // Editing reference link
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [editPath, setEditPath] = useState("");

  // Contexts: one row per context (tag letter, name, group prefixes as CSV)
  const [ctxRows, setCtxRows] = useState<CtxRow[]>([]);
  const [ctxDirty, setCtxDirty] = useState(false);
  const [ctxSaving, setCtxSaving] = useState(false);

  const flash = useCallback((type: "ok" | "err", text: string) => {
    setMessage({ type, text });
    setTimeout(() => setMessage(null), 4000);
  }, []);

  const saveContexts = async (rows: CtxRow[]) => {
    // Validate: single-letter unique abbreviations, non-empty names
    const seen = new Set<string>();
    for (const r of rows) {
      const a = r.abbrev.trim().toLowerCase();
      const n = r.name.trim().toLowerCase();
      if (!n) { flash("err", "Context name cannot be empty"); return; }
      if (a && (a.length !== 1 || !/[a-z]/.test(a))) { flash("err", `Tag for "${n}" must be a single letter`); return; }
      if (a && seen.has(a)) { flash("err", `Tag @${a} is used twice`); return; }
      if (a) seen.add(a);
    }
    const contexts: Record<string, string[]> = {};
    const tags: Record<string, string> = {};
    rows.forEach((r) => {
      const name = r.name.trim().toLowerCase();
      const groups = r.groups.split(",").map((g) => g.trim().toLowerCase()).filter(Boolean);
      if (groups.length) contexts[name] = groups;
      if (r.abbrev.trim()) tags[r.abbrev.trim().toLowerCase()] = name;
    });
    setCtxSaving(true);
    try {
      const res = await api.saveContextSettings(contexts, tags);
      setCtxRows(buildCtxRows(res.contexts, res.context_tags));
      setCtxDirty(false);
      window.dispatchEvent(new CustomEvent("ctx-config-changed"));
      flash("ok", "Contexts saved");
    } catch {
      flash("err", "Failed to save contexts");
    }
    setCtxSaving(false);
  };

  // ── Load initial settings ──────────────────────────────────────────
  useEffect(() => {
    api.getSettings().then((s) => {
      setVaultPath(s.vault_path);
      setVaultRoot(s.vault_root);
      setPlanFolder(s.plan_folder || "");
      setPlanFolderTarget(s.plan_folder_target || "");
      setMoveTarget(s.plan_folder_target || "");
      setArchiveFolder(s.archive_folder || "");
      setReferenceLinks(s.reference_links);
      setVaultStatus(s.vault_status);
      setCtxRows(buildCtxRows(s.contexts || {}, s.context_tags || {}));
      setDiaryFolder(s.diary_folder || "");
      if (s.funnel) {
        setFunnelLimit(s.funnel.binding_limit ?? 4);
        setFunnelCutoff(s.funnel.evening_cutoff || "21:00");
      }
      if (s.app) {
        setAppMode(s.app.mode);
        setFunnelOn(s.app.funnel);
        setHandoffOn(s.app.handoff);
      }
      if (s.notes?.max_open) {
        setNotesMaxOpen(s.notes.max_open);
      }
      api.getHandoffAreas().then((r) => setAgentAreas(r.areas)).catch(() => {});
      setLoading(false);
    }).catch(() => {
      flash("err", "Failed to load settings");
      setLoading(false);
    });
  }, [flash]);

  // ── Sync reference links when changed from vault browser ──────────
  useEffect(() => {
    const handler = () => {
      api.getSettings().then((s) => setReferenceLinks(s.reference_links)).catch(() => {});
    };
    window.addEventListener("reference-links-changed", handler);
    return () => window.removeEventListener("reference-links-changed", handler);
  }, []);

  // ── Live vault validation ──────────────────────────────────────────
  const validateVaultPath = useCallback((path: string) => {
    if (validateTimer.current) clearTimeout(validateTimer.current);
    if (!path.trim()) { setValidationResult(null); return; }
    validateTimer.current = setTimeout(async () => {
      setValidating(true);
      try {
        const res = await api.validateVault(path);
        setValidationResult(res);
      } catch { setValidationResult(null); }
      setValidating(false);
    }, 500);
  }, []);

  const handleVaultPathChange = (val: string) => {
    setVaultPath(val);
    validateVaultPath(val);
  };

  // ── Save vault path ────────────────────────────────────────────────
  const saveVaultPath = async (createStructure = false) => {
    setSaving(true);
    try {
      const res = await api.updateVaultPath(vaultPath, createStructure);
      setVaultRoot(res.vault_root);
      setVaultStatus(res.vault_status);
      setReferenceLinks(res.reference_links);
      setValidationResult(null);
      const parts = ["Vault connected"];
      if (res.created_folders.length > 0) parts.push(`Created folders: ${res.created_folders.join(", ")}`);
      if (Object.keys(res.reference_links).length > 0) parts.push(`Loaded ${Object.keys(res.reference_links).length} reference groups`);
      flash("ok", parts.join(". "));
      if (res.vault_status.exists && res.vault_status.has_para) onVaultReady?.();
    } catch (e: unknown) {
      flash("err", e instanceof Error ? e.message : "Failed to save");
    }
    setSaving(false);
  };

  // ── Save API key ────────────────────────────────────────────────────
  // ── Folder browser helpers ─────────────────────────────────────────
  const openSystemBrowser = useCallback(async (target: BrowseTarget, startPath = "") => {
    setBrowseTarget(target);
    setBrowseMode("system");
    setBrowseLoading(true);
    try {
      const res = await api.browseFolders(startPath);
      setBrowsePath(res.current);
      setBrowseParent(res.parent);
      setBrowseFolders(res.folders);
    } catch {
      setBrowseFolders([]);
    }
    setBrowseLoading(false);
  }, []);

  const openVaultBrowser = useCallback(async (target: BrowseTarget, startPath = "") => {
    setBrowseTarget(target);
    setBrowseMode("vault");
    setBrowseLoading(true);
    try {
      const res = await api.listVaultFolders(startPath);
      setBrowsePath(res.current);
      setBrowseParent(startPath ? startPath.split("/").slice(0, -1).join("/") : null);
      setBrowseFolders(res.folders);
    } catch {
      setBrowseFolders([]);
    }
    setBrowseLoading(false);
  }, []);

  const navigateBrowser = useCallback(async (folderPath: string) => {
    setBrowseLoading(true);
    try {
      if (browseMode === "system") {
        const res = await api.browseFolders(folderPath);
        setBrowsePath(res.current);
        setBrowseParent(res.parent);
        setBrowseFolders(res.folders);
      } else {
        const res = await api.listVaultFolders(folderPath);
        setBrowsePath(res.current || "");
        setBrowseParent(folderPath ? folderPath.split("/").slice(0, -1).join("/") : null);
        setBrowseFolders(res.folders);
      }
    } catch {
      setBrowseFolders([]);
    }
    setBrowseLoading(false);
  }, [browseMode]);

  const selectBrowserFolder = useCallback(async (folderPath: string) => {
    if (browseTarget === "vault") {
      // For vault picker, set the path and auto-save immediately
      setVaultPath(folderPath);
      setBrowseTarget(null);
      setSaving(true);
      try {
        const res = await api.updateVaultPath(folderPath, false);
        setVaultRoot(res.vault_root);
        setVaultStatus(res.vault_status);
        setReferenceLinks(res.reference_links);
        setValidationResult(null);
        const parts = ["Vault connected"];
        if (Object.keys(res.reference_links).length > 0) parts.push(`Loaded ${Object.keys(res.reference_links).length} reference groups`);
        flash("ok", parts.join(". "));
        if (res.vault_status.exists && res.vault_status.has_para) onVaultReady?.();
      } catch (e: unknown) {
        // Path might not exist yet — validate instead
        validateVaultPath(folderPath);
        flash("err", e instanceof Error ? e.message : "Failed to save vault path");
      }
      setSaving(false);
      return;
    } else if (browseTarget === "__new__") {
      setNewPath(folderPath);
    } else if (browseTarget) {
      setEditPath(folderPath);
    }
    setBrowseTarget(null);
  }, [browseTarget, validateVaultPath, flash, onVaultReady]);

  const closeBrowser = () => setBrowseTarget(null);

  // ── Reference link CRUD ────────────────────────────────────────────
  const addLink = async () => {
    if (!newName.trim() || !newPath.trim()) return;
    setSaving(true);
    try {
      const res = await api.addReferenceLink(newName.trim(), newPath.trim());
      setReferenceLinks(res.reference_links);
      setNewName(""); setNewPath("");
      flash("ok", `Added "${newName.trim()}"`);
    } catch (e: unknown) { flash("err", e instanceof Error ? e.message : "Failed to add"); }
    setSaving(false);
  };

  const deleteLink = async (name: string) => {
    setSaving(true);
    try {
      const res = await api.deleteReferenceLink(name);
      setReferenceLinks(res.reference_links);
      flash("ok", `Removed "${name}"`);
    } catch (e: unknown) { flash("err", e instanceof Error ? e.message : "Failed to remove"); }
    setSaving(false);
  };

  const saveEditLink = async (key: string) => {
    if (!editPath.trim()) return;
    setSaving(true);
    try {
      const updated = { ...referenceLinks, [key]: editPath.trim() };
      const res = await api.updateReferenceLinks(updated);
      setReferenceLinks(res.reference_links);
      setEditingKey(null); setEditPath("");
      flash("ok", `Updated "${key}"`);
    } catch (e: unknown) { flash("err", e instanceof Error ? e.message : "Failed to update"); }
    setSaving(false);
  };

  // ── Derived state ──────────────────────────────────────────────────
  const displayStatus = validationResult?.vault_status ?? vaultStatus;
  const hasUnsavedChanges = validationResult !== null;

  if (loading) {
    return (
      <div className="flex items-center justify-center py-12" style={{ color: "var(--text-secondary)" }}>
        Loading settings...
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-8">
      {/* Flash message */}
      {message && (
        <div
          className="px-4 py-3 rounded-lg text-sm font-medium flex items-center gap-2"
          style={{
            backgroundColor: message.type === "ok" ? "var(--accent-bg)" : "var(--red-bg)",
            color: message.type === "ok" ? "var(--accent)" : "var(--red-text)",
            border: `1px solid ${message.type === "ok" ? "var(--accent)" : "var(--red-text)"}`,
          }}
        >
          <span>{message.type === "ok" ? "✓" : "✗"}</span>
          {message.text}
        </div>
      )}

      {/* ================================================================ */}
      {/* How you work — the switch that decides how much of Nowspace shows */}
      {/* ================================================================ */}
      <section
        className="rounded-xl p-5 sm:p-6"
        style={{ backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border)" }}
      >
        <h2 className="text-base font-semibold mb-1" style={{ color: "var(--text)" }}>
          How you work
        </h2>
        <p className="text-xs mb-3" style={{ color: "var(--text-secondary)" }}>
          Basic is plain GTD: groups, priorities, horizons, weekdays. Advanced adds the
          funnel — stages, the shaping question, sizes, the weekly review and the Slate.
          Basic writes none of that to your vault, and leaves anything already there
          untouched, so you can switch back and find it as you left it.
        </p>
        <div className="flex items-center gap-2 flex-wrap mb-4">
          {([["basic", "Basic", "Groups, priorities, horizons"],
             ["advanced", "Advanced", "Adds the funnel and the Slate"]] as const).map(([id, label, hint]) => (
            <button
              key={id}
              onClick={() => {
                setAppMode(id);
                api.saveAppSettings({ mode: id })
                  .then(() => window.dispatchEvent(new CustomEvent("app-mode-changed")))
                  .catch(() => flash("err", "Could not save the mode"));
              }}
              title={hint}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                appMode === id ? "bg-theme-active text-theme-active" : ""
              }`}
              style={appMode !== id ? { background: "var(--bg-tertiary)", color: "var(--text-secondary)" } : undefined}
            >
              {label}
            </button>
          ))}
        </div>
        {/* Advanced doesn't turn anything on by itself — it reveals the two
            switches. Each carries a ? into the guide, because neither is
            guessable from its name. */}
        {appMode === "advanced" && (
        <div className="space-y-2.5">
        <label className="flex items-start gap-2 text-xs cursor-pointer" style={{ color: "var(--text-secondary)" }}>
          <input
            type="checkbox"
            checked={funnelOn}
            onChange={(e) => {
              const on = e.target.checked;
              setFunnelOn(on);
              api.saveAppSettings({ funnel: on })
                .then(() => window.dispatchEvent(new CustomEvent("app-mode-changed")))
                .catch(() => flash("err", "Could not save the funnel setting"));
            }}
            className="mt-0.5"
          />
          <span>
            <span style={{ color: "var(--text)" }}>Funnel</span> — stages, the shaping
            question, sizes, the weekly review and the Slate. Nothing reaches a weekday
            until it's Ready.{" "}
            {onOpenGuide && (
              <button type="button" onClick={(e) => { e.preventDefault(); onOpenGuide("funnel"); }}
                className="underline" style={{ color: "var(--accent)" }}>
                What is this? ?
              </button>
            )}
          </span>
        </label>
        <label className="flex items-start gap-2 text-xs cursor-pointer" style={{ color: "var(--text-secondary)" }}>
          <input
            type="checkbox"
            checked={handoffOn}
            onChange={(e) => {
              const on = e.target.checked;
              setHandoffOn(on);
              api.saveAppSettings({ handoff: on })
                .then(() => window.dispatchEvent(new CustomEvent("app-mode-changed")))
                .catch(() => flash("err", "Could not save the handoff setting"));
            }}
            className="mt-0.5"
          />
          <span>
            <span style={{ color: "var(--text)" }}>Agent handoff</span> — dispatch work to an
            agent and check what comes back. Off unless you turn it on, or you already have
            agent areas configured.{" "}
            {onOpenGuide && (
              <button type="button" onClick={(e) => { e.preventDefault(); onOpenGuide("handoff"); }}
                className="underline" style={{ color: "var(--accent)" }}>
                What is this? ?
              </button>
            )}
          </span>
        </label>
        </div>
        )}
      </section>

      {/* ================================================================ */}
      {/* Appearance + help — both moved off the top bar, which had run out  */}
      {/* of room on a 360px phone                                          */}
      {/* ================================================================ */}
      {(onThemeChange || onOpenGuide) && (
        <section
          className="rounded-xl p-5 sm:p-6"
          style={{ backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border)" }}
        >
          <h2 className="text-base font-semibold mb-1" style={{ color: "var(--text)" }}>
            Appearance &amp; help
          </h2>
          <p className="text-xs mb-3" style={{ color: "var(--text-secondary)" }}>
            Theme and text size are kept on this device only — several devices can share one
          Nowspace and still each look the way you want them to. System follows whatever your
          device is set to, switching with it through the day.
          </p>
          {onThemeChange && (
            <div className="flex items-center gap-2 flex-wrap mb-4">
              <span className="text-xs" style={{ color: "var(--text-secondary)" }}>Theme</span>
              {([["light", "Light", "theme-light"], ["dark", "Dark", "theme-dark"], ["system", "System", null]] as const).map(([id, label, icon]) => (
                <button
                  key={id}
                  onClick={() => onThemeChange(id)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                    theme === id ? "bg-theme-active text-theme-active" : ""
                  }`}
                  style={theme !== id ? { background: "var(--bg-tertiary)", color: "var(--text-secondary)" } : undefined}
                >
                  {icon && <Icon name={icon} size={14} />}{label}
                </button>
              ))}
            </div>
          )}
          {/* Text size — kept on this device only, like the theme. Several
              devices can share one Nowspace and still each have their own. */}
          <div className="flex items-center gap-2 flex-wrap mb-4">
            <span className="text-xs" style={{ color: "var(--text-secondary)" }}>Text size</span>
            <div className="flex items-center gap-1">
              <button onClick={() => setUiScale(uiScale - scaleStep)} disabled={uiScale <= scaleMin}
                className="w-7 h-7 rounded-lg text-sm font-medium disabled:opacity-40"
                style={{ background: "var(--bg-tertiary)", color: "var(--text-secondary)" }}
                title="Smaller" aria-label="Smaller text">−</button>
              <span className="text-xs font-mono w-12 text-center" style={{ color: "var(--text)" }}>{uiScale}%</span>
              <button onClick={() => setUiScale(uiScale + scaleStep)} disabled={uiScale >= scaleMax}
                className="w-7 h-7 rounded-lg text-sm font-medium disabled:opacity-40"
                style={{ background: "var(--bg-tertiary)", color: "var(--text-secondary)" }}
                title="Bigger" aria-label="Bigger text">+</button>
              {uiScale !== 100 && (
                <button onClick={() => setUiScale(100)}
                  className="px-2 py-1 rounded-lg text-[10px]"
                  style={{ background: "var(--bg-tertiary)", color: "var(--text-secondary)" }}>Reset</button>
              )}
            </div>
            <span className="text-[10px]" style={{ color: "var(--text-tertiary)" }}>
              {isDesktopApp()
                ? "⌘ + and ⌘ − adjust this too. This device only."
                : "Your browser's own zoom (⌘/Ctrl + and −) does the same and is remembered per site. This device only."}
            </span>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs" style={{ color: "var(--text-secondary)" }}>Help</span>
            {onOpenGuide && (
              /* () => : React hands the click event to the first argument,
                 so this was calling onOpenGuide(MouseEvent) — the guide got
                 an event object where it expected a section name. */
              <button onClick={() => onOpenGuide()}
                className="px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors"
                style={{ background: "var(--bg-tertiary)", color: "var(--text-secondary)" }}>
                The guide
              </button>
            )}
            {onOpenTour && (
              <button onClick={onOpenTour}
                className="px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors"
                style={{ background: "var(--bg-tertiary)", color: "var(--text-secondary)" }}>
                Take the tour
              </button>
            )}
            {onOpenPhilosophy && (
              <button onClick={onOpenPhilosophy}
                className="px-2.5 py-1.5 rounded-lg text-xs font-medium transition-colors"
                style={{ background: "var(--bg-tertiary)", color: "var(--text-secondary)" }}>
                The philosophy
              </button>
            )}
          </div>
        </section>
      )}

      {/* ================================================================ */}
      {/* Vault Path                                                       */}
      {/* ================================================================ */}
      <section
        className="rounded-xl p-5 sm:p-6"
        style={{ backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border)" }}
      >
        <h2 className="text-base font-semibold mb-1" style={{ color: "var(--text)" }}>
          Obsidian Vault
        </h2>
        <p className="text-xs mb-4" style={{ color: "var(--text-secondary)" }}>
          Point to your Obsidian vault's inbox folder (e.g. ~/Obsidian/Home/0-Inbox).
          The vault root and PARA structure are derived automatically.
        </p>

        {/* Input + Browse + Save row */}
        <div className="flex flex-wrap gap-2 mb-3">
          <input
            type="text"
            value={vaultPath}
            onChange={(e) => handleVaultPathChange(e.target.value)}
            className="flex-1 min-w-0 px-3 py-2.5 rounded-lg text-sm font-mono"
            style={{
              backgroundColor: "var(--bg)",
              color: "var(--text)",
              border: `2px solid ${
                displayStatus
                  ? displayStatus.exists
                    ? displayStatus.has_para ? "var(--accent)" : "var(--amber-text)"
                    : "var(--red-text)"
                  : "var(--border)"
              }`,
              outline: "none",
            }}
            placeholder="~/Obsidian/Home/0-Inbox"
          />
          <button
            onClick={() => {
              // Start browsing from current vault path's parent, or home
              const startDir = vaultPath
                ? vaultPath.replace(/\/[^/]*$/, "") // go up one level
                : "";
              openSystemBrowser("vault", startDir);
            }}
            className="px-3 py-2.5 rounded-lg text-sm shrink-0 transition-colors"
            style={{ backgroundColor: "var(--bg-tertiary)", color: "var(--text-secondary)", border: "1px solid var(--border)" }}
            title="Browse folders"
          >
            <Icon name="vault" size={14} /> Browse
          </button>
          {displayStatus?.exists ? (
            <button
              onClick={() => saveVaultPath(false)}
              disabled={saving}
              className="px-5 py-2.5 rounded-lg text-sm font-medium shrink-0 transition-colors"
              style={{ backgroundColor: "var(--accent)", color: "var(--on-accent)", opacity: saving ? 0.6 : 1 }}
            >
              {saving ? "Saving..." : "Save"}
            </button>
          ) : (
            <button
              onClick={() => saveVaultPath(true)}
              disabled={saving}
              className="px-4 py-2.5 rounded-lg text-sm font-medium shrink-0 transition-colors"
              style={{ backgroundColor: "var(--accent)", color: "var(--on-accent)", opacity: saving ? 0.6 : 1 }}
            >
              {saving ? "Creating..." : "Create & Save"}
            </button>
          )}
        </div>

        {validating && (
          <p className="text-xs mb-2" style={{ color: "var(--text-tertiary)" }}>Checking...</p>
        )}

        {/* Status indicator */}
        {displayStatus && (
          <div
            className="rounded-lg p-3 mb-3 text-sm"
            style={{
              backgroundColor: displayStatus.exists
                ? displayStatus.has_para ? "var(--accent-bg)" : "var(--amber-bg)"
                : "var(--red-bg)",
              border: `1px solid ${
                displayStatus.exists
                  ? displayStatus.has_para ? "var(--accent)" : "var(--amber-text)"
                  : "var(--red-text)"
              }`,
            }}
          >
            {displayStatus.exists ? (
              <>
                <div className="flex items-center gap-2 font-medium" style={{
                  color: displayStatus.has_para ? "var(--accent)" : "var(--amber-text)"
                }}>
                  <span>{displayStatus.has_para ? "✓" : "⚠"}</span>
                  <span>
                    {displayStatus.has_para
                      ? `Vault found — ${displayStatus.file_count} notes`
                      : "Directory found but missing PARA structure"}
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {["0-Inbox", "1-Projects", "2-Areas", "3-Resources", "4-Archive"].map((f) => (
                    <span
                      key={f}
                      className="px-2 py-0.5 rounded text-xs font-mono"
                      style={{
                        backgroundColor: displayStatus.para_folders.includes(f)
                          ? "var(--accent-bg)" : "var(--bg-tertiary)",
                        color: displayStatus.para_folders.includes(f)
                          ? "var(--accent)" : "var(--text-tertiary)",
                        border: `1px solid ${displayStatus.para_folders.includes(f) ? "var(--accent)" : "var(--border)"}`,
                      }}
                    >
                      {displayStatus.para_folders.includes(f) ? "✓ " : "✗ "}{f}
                    </span>
                  ))}
                </div>
                {displayStatus.has_config && (
                  <div className="mt-2 text-xs" style={{ color: "var(--text-secondary)" }}>
                    Reference links configured — groups will be loaded automatically.
                  </div>
                )}
                {hasUnsavedChanges && validationResult && Object.keys(validationResult.reference_links).length > 0 && (
                  <div className="mt-2 text-xs" style={{ color: "var(--text-secondary)" }}>
                    Will load {Object.keys(validationResult.reference_links).length} reference groups: {Object.keys(validationResult.reference_links).join(", ")}
                  </div>
                )}
              </>
            ) : (
              <div>
                <div className="flex items-center gap-2 font-medium" style={{ color: "var(--red-text)" }}>
                  <span>✗</span>
                  <span>Directory not found</span>
                </div>
                <p className="mt-1 text-xs" style={{ color: "var(--red-text)" }}>
                  Click "Create & Save" to create the vault with PARA folder structure (0-Inbox, 1-Projects, 2-Areas, 3-Resources, 4-Archive).
                </p>
              </div>
            )}
          </div>
        )}

        {/* Vault root info */}
        <div className="pt-2" style={{ borderTop: "1px solid var(--border)" }}>
          <div className="flex items-center gap-2 text-xs" style={{ color: "var(--text-tertiary)" }}>
            <span className="font-medium">Vault root:</span>
            <span className="font-mono">{hasUnsavedChanges ? validationResult?.vault_root : vaultRoot}</span>
          </div>
        </div>
      </section>

      {/* ================================================================ */}
      {/* Where Nowspace keeps its files                                   */}
      {/* ================================================================ */}
      <section
        className="rounded-xl p-5 sm:p-6"
        style={{ backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border)" }}
      >
        <h2 className="text-base font-semibold mb-1" style={{ color: "var(--text)" }}>
          Nowspace's files
        </h2>
        <p className="text-xs mb-4" style={{ color: "var(--text-secondary)" }}>
          Your week, bucket, habits and settings are markdown files in your vault.
          Where they live is a <em>vault</em> setting, so every installation reading
          this vault agrees — phone, desktop and server follow automatically.
        </p>

        <div className="flex items-center gap-2 text-xs mb-1" style={{ color: "var(--text-tertiary)" }}>
          <span className="font-medium">Folder:</span>
          <span className="font-mono">{planFolder || "0-Inbox"}/</span>
        </div>
        <div className="flex items-center gap-2 text-xs mb-4" style={{ color: "var(--text-tertiary)" }}>
          <span className="font-medium">Finished weeks:</span>
          <span className="font-mono">{archiveFolder || "4-Archive/a0-Inbox"}/</span>
        </div>

        {planFolderTarget && (
          <>
            <p className="text-xs mb-3" style={{ color: "var(--text-secondary)" }}>
              Move them anywhere in the vault — the settings file stays with the
              tools and records where they went, which is what lets the rest go
              wherever you like. Finished weeks come too: the archive is named
              after the folder it archives, so <span className="font-mono">0-Plan</span>{" "}
              archives to <span className="font-mono">4-Archive/a0-Plan</span>.
              Nowspace moves its own files only — anything else in the folder stays.
            </p>
            <div className="flex items-center gap-2 mb-2">
              <input
                type="text"
                value={moveTarget}
                onChange={(e) => setMoveTarget(e.target.value)}
                placeholder={planFolderTarget}
                spellCheck={false}
                className="flex-1 px-3 py-1.5 rounded-lg text-xs font-mono outline-none"
                style={{ backgroundColor: "var(--bg)", border: "1px solid var(--border-strong)", color: "var(--text)" }}
              />
            </div>
            <button
              onClick={async () => {
                setMoving(true); setMoveResult(null);
                try {
                  const r = await api.movePlanFolder(moveTarget.trim() || planFolderTarget);
                  // Say what actually happened. "Moved 0 files" while 69
                  // archived weeks changed folder is technically true and
                  // completely useless.
                  const parts: string[] = [];
                  if (r.moved.length) parts.push(`Moved ${r.moved.length} file${r.moved.length === 1 ? "" : "s"} to ${r.folder}/`);
                  if (r.archive_moved) parts.push(`archived weeks to ${r.archive_folder}/`);
                  if (r.settings_renamed) parts.push(`settings to ${r.settings_file}`);
                  setMoveResult({ ok: true, text: parts.length
                    ? parts.join(", ").replace(/^./, (c) => c.toUpperCase()) + "."
                    : "Everything is already where it should be." });
                  const fresh = await api.getSettings();
                  setPlanFolder(fresh.plan_folder || "");
                  setArchiveFolder(fresh.archive_folder || "");
                  setVaultPath(fresh.vault_path);
                } catch (e) {
                  setMoveResult({ ok: false, text: e instanceof Error ? e.message : "Move failed" });
                } finally { setMoving(false); }
              }}
              disabled={moving}
              className="px-3 py-1.5 rounded-lg text-xs font-medium transition-colors disabled:opacity-50"
              style={{ backgroundColor: "var(--accent-bg)", color: "var(--text-active)" }}
            >
              {moving ? "Moving…" : `Move to ${(moveTarget.trim() || planFolderTarget)}/`}
            </button>
            <p className="text-[11px] mt-2" style={{ color: "var(--text-tertiary)" }}>
              Update your other installations first — an older one keeps writing the
              folder it knows.
            </p>
          </>
        )}

        {moveResult && (
          <p className="text-xs mt-3" style={{ color: moveResult.ok ? "var(--green-text)" : "var(--red-text)" }}>
            {moveResult.text}
          </p>
        )}
      </section>

      {/* ================================================================ */}
      {/* Diary                                                            */}
      {/* ================================================================ */}
      <section
        className="rounded-xl p-5 sm:p-6"
        style={{ backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border)" }}
      >
        <h2 className="text-base font-semibold mb-1" style={{ color: "var(--text)" }}>
          Diary
        </h2>
        <p className="text-xs mb-3" style={{ color: "var(--text-secondary)" }}>
          Vault folder for daily diary files (<span className="font-mono">&lt;date&gt; diary.md</span>).
          Shown as a Diary button in day view; leave empty to hide the feature.
          Stored in the Nowspace configuration file, shared by every installation.
        </p>
        <div className="flex items-center gap-2">
          <input
            type="text"
            value={diaryFolder}
            onChange={(e) => { setDiaryFolder(e.target.value); setDiaryFolderSaved(false); }}
            onKeyDown={(e) => { if (e.key === "Enter") { api.saveDiaryFolder(diaryFolder.trim()).then(() => setDiaryFolderSaved(true)).catch(() => flash("err", "Failed to save diary folder")); } }}
            placeholder="2-Areas/Personal/Diary"
            className="flex-1 min-w-0 text-sm px-3 py-2 rounded-lg font-mono outline-none focus:ring-1 focus:ring-[var(--accent)]"
            style={{ backgroundColor: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)" }}
          />
          <button
            onClick={() => api.saveDiaryFolder(diaryFolder.trim()).then(() => setDiaryFolderSaved(true)).catch(() => flash("err", "Failed to save diary folder"))}
            className="px-3 py-2 rounded-lg text-sm font-medium text-on-accent shrink-0"
            style={{ backgroundColor: "var(--accent)" }}
          >
            {diaryFolderSaved ? "Saved ✓" : "Save"}
          </button>
        </div>
      </section>

      {/* ================================================================ */}
      {/* Funnel                                                           */}
      {/* ================================================================ */}
      <section
        className="rounded-xl p-5 sm:p-6"
        style={{ backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border)" }}
      >
        <h2 className="text-base font-semibold mb-1" style={{ color: "var(--text)" }}>
          Funnel
        </h2>
        <p className="text-xs mb-3" style={{ color: "var(--text-secondary)" }}>
          The Shaping limit is what makes it a priority list rather than a pile — raise it
          reluctantly. The evening cutoff hides open problems from the Slate before sleep.
          Stored in the Nowspace configuration file, shared by every installation.
        </p>
        <div className="flex items-center gap-3 flex-wrap">
          <label className="flex items-center gap-1.5 text-xs" style={{ color: "var(--text-secondary)" }}>
            Shaping limit
            <span className="flex items-center gap-1">
              <button type="button" onClick={() => { const v = Math.max(1, funnelLimit - 1); setFunnelLimit(v); setFunnelSaved(false); }}
                className="px-2 py-1 rounded-lg text-sm" style={{ background: "var(--bg-tertiary)", color: "var(--text-secondary)" }}>−</button>
              <span className="w-8 text-center text-sm" style={{ color: "var(--text)" }}>{funnelLimit}</span>
              <button type="button" onClick={() => { const v = Math.min(10, funnelLimit + 1); setFunnelLimit(v); setFunnelSaved(false); }}
                className="px-2 py-1 rounded-lg text-sm" style={{ background: "var(--bg-tertiary)", color: "var(--text-secondary)" }}><Icon name="add" size={14} /></button>
            </span>
          </label>
          <label className="flex items-center gap-1.5 text-xs" style={{ color: "var(--text-secondary)" }}>
            Evening cutoff
            <input
              type="time" value={funnelCutoff}
              onChange={(e) => { setFunnelCutoff(e.target.value); setFunnelSaved(false); }}
              className="text-sm px-2 py-1.5 rounded-lg outline-none focus:ring-1 focus:ring-[var(--accent)]"
              style={{ backgroundColor: "var(--bg)", color: "var(--text)", border: "1px solid var(--border)" }}
            />
          </label>
          <button
            onClick={() => api.saveFunnelSettings({ binding_limit: funnelLimit, evening_cutoff: funnelCutoff })
              .then(() => setFunnelSaved(true)).catch(() => flash("err", "Failed to save funnel settings"))}
            className="px-3 py-2 rounded-lg text-sm font-medium text-on-accent shrink-0"
            style={{ backgroundColor: "var(--accent)" }}
          >
            {funnelSaved ? "Saved ✓" : "Save"}
          </button>
        </div>
      </section>

      {/* ================================================================ */}
      {/* Notes                                                            */}
      {/* ================================================================ */}
      <section
        className="rounded-xl p-5 sm:p-6"
        style={{ backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border)" }}
      >
        <h2 className="text-base font-semibold mb-1" style={{ color: "var(--text)" }}>
          Notes
        </h2>
        <p className="text-xs mb-3" style={{ color: "var(--text-secondary)" }}>
          How many notes the Notes tab keeps open before it closes the one you've left
          unread longest. Pinned notes are never closed to make room, so pinning more than
          this grows the strip. The open notes travel with the vault, so the same set is
          open on every installation.
        </p>
        <div className="flex items-center gap-3 flex-wrap">
          <label className="flex items-center gap-1.5 text-xs" style={{ color: "var(--text-secondary)" }}>
            Notes kept open
            <span className="flex items-center gap-1">
              <button type="button" onClick={() => { const v = Math.max(1, notesMaxOpen - 1); setNotesMaxOpen(v); setNotesSaved(false); }}
                className="px-2 py-1 rounded-lg text-sm" style={{ background: "var(--bg-tertiary)", color: "var(--text-secondary)" }}>−</button>
              <span className="w-8 text-center text-sm" style={{ color: "var(--text)" }}>{notesMaxOpen}</span>
              <button type="button" onClick={() => { const v = Math.min(20, notesMaxOpen + 1); setNotesMaxOpen(v); setNotesSaved(false); }}
                className="px-2 py-1 rounded-lg text-sm" style={{ background: "var(--bg-tertiary)", color: "var(--text-secondary)" }}><Icon name="add" size={14} /></button>
            </span>
          </label>
          <button
            onClick={() => api.saveNotesSettings({ max_open: notesMaxOpen })
              .then(() => setNotesSaved(true)).catch(() => flash("err", "Failed to save notes settings"))}
            className="px-3 py-2 rounded-lg text-sm font-medium text-on-accent shrink-0"
            style={{ backgroundColor: "var(--accent)" }}
          >
            {notesSaved ? "Saved ✓" : "Save"}
          </button>
        </div>
      </section>

      {/* ================================================================ */}
      {/* Agent areas (handoff)                                            */}
      {/* ================================================================ */}
      <section
        className="rounded-xl p-5 sm:p-6"
        style={{ backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border)" }}
      >
        <h2 className="text-base font-semibold mb-1" style={{ color: "var(--text)" }}>
          Agent areas
        </h2>
        <p className="text-xs mb-3" style={{ color: "var(--text-secondary)" }}>
          One area, one agent, one body of material. The root folder is the boundary the
          conformance check enforces. The binding is only a label — keys, mounts and egress
          rules live outside Nowspace, where they're actually enforceable. Areas without a
          binding simply can't dispatch, and most never will.
        </p>
        <div className="space-y-2">
          {agentAreas.map((a, i) => (
            <div key={i} className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 items-center">
              {([["name", "name"], ["root", "2-Areas/Customer"], ["agent_binding", "binding label"],
                 ["proposals_path", "proposals folder"], ["transcripts_path", "transcripts folder"]] as const).map(([field, ph]) => (
                <input key={field} type="text" value={a[field] ?? ""} placeholder={ph}
                  onChange={(e) => {
                    setAreasSaved(false);
                    setAgentAreas((prev) => prev.map((x, j) => (j === i ? { ...x, [field]: e.target.value } : x)));
                  }}
                  className="text-xs px-2 py-1.5 rounded-lg font-mono outline-none focus:ring-1 focus:ring-[var(--accent)]"
                  style={{ backgroundColor: "var(--bg)", color: "var(--text)", border: a.valid === false ? "1px solid var(--red-text)" : "1px solid var(--border)" }}
                />
              ))}
              <button onClick={() => { setAgentAreas((prev) => prev.filter((_, j) => j !== i)); setAreasSaved(false); }}
                className="text-xs text-[var(--red-text)] hover:text-[var(--red-text)] justify-self-start">remove</button>
            </div>
          ))}
          <div className="flex items-center gap-2">
            <button
              onClick={() => setAgentAreas((prev) => [...prev, { name: "", root: "", agent_binding: "", proposals_path: "", transcripts_path: "" }])}
              className="px-3 py-1.5 rounded-lg text-xs font-medium"
              style={{ background: "var(--bg-tertiary)", color: "var(--text-secondary)" }}
            >
              + Add area
            </button>
            <button
              onClick={() => api.saveHandoffAreas(agentAreas)
                .then((r) => { setAgentAreas(r.areas); setAreasSaved(true); })
                .catch(() => flash("err", "Failed to save areas"))}
              className="px-3 py-1.5 rounded-lg text-xs font-medium text-on-accent"
              style={{ backgroundColor: "var(--accent)" }}
            >
              {areasSaved ? "Saved ✓" : "Save areas"}
            </button>
          </div>
          <p className="text-[10px]" style={{ color: "var(--text-tertiary)" }}>
            Proposals and transcripts folders must sit under the area root (they inherit its
            boundary). Leave them empty for the <span className="font-mono">_agent/proposals</span> and{" "}
            <span className="font-mono">_agent/transcripts</span> defaults.
          </p>
        </div>
      </section>

      {/* ================================================================ */}
      {/* Reference Groups                                                 */}
      {/* ================================================================ */}
      <section
        className="rounded-xl p-5 sm:p-6"
        style={{ backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border)" }}
      >
        <div className="flex items-center justify-between mb-1">
          <h2 className="text-base font-semibold" style={{ color: "var(--text)" }}>
            Reference Groups
          </h2>
          {Object.keys(referenceLinks).length > 0 && (
            <span className="text-xs px-2 py-0.5 rounded-full" style={{
              backgroundColor: "var(--accent-bg)", color: "var(--accent)"
            }}>
              {Object.keys(referenceLinks).length}
            </span>
          )}
        </div>
        <p className="text-xs mb-4" style={{ color: "var(--text-secondary)" }}>
          Stored in the Nowspace configuration file in the vault, so every installation shares them. Map group names to vault folders for project files and notes.
        </p>

        {/* Existing links */}
        <div className="space-y-2 mb-4">
          {Object.entries(referenceLinks).map(([key, path]) => (
            <div
              key={key}
              className="flex items-center gap-2 px-3 py-2.5 rounded-lg"
              style={{ backgroundColor: "var(--bg)", border: "1px solid var(--border)" }}
            >
              <span className="font-semibold text-sm w-28 shrink-0 capitalize" style={{ color: "var(--text)" }}>
                {key}
              </span>
              {editingKey === key ? (
                <>
                  <input
                    type="text"
                    value={editPath}
                    onChange={(e) => setEditPath(e.target.value)}
                    className="flex-1 min-w-0 px-2 py-1 rounded text-xs font-mono"
                    style={{
                      backgroundColor: "var(--bg-secondary)",
                      color: "var(--text)",
                      border: "1px solid var(--border)",
                    }}
                    onKeyDown={(e) => { if (e.key === "Enter") saveEditLink(key); if (e.key === "Escape") { setEditingKey(null); setEditPath(""); } }}
                    autoFocus
                  />
                  <button
                    onClick={() => openVaultBrowser(key, editPath.split("/").slice(0, -1).join("/"))}
                    className="px-2 py-1 rounded text-xs"
                    style={{ backgroundColor: "var(--bg-tertiary)", color: "var(--text-secondary)" }}
                    title="Browse vault folders"
                    aria-label="Browse vault folders"
                  >
                    <Icon name="vault" size={14} />
                  </button>
                  <button
                    onClick={() => saveEditLink(key)}
                    className="px-2.5 py-1 rounded text-xs font-medium"
                    style={{ backgroundColor: "var(--accent)", color: "var(--on-accent)" }}
                  >
                    Save
                  </button>
                  <button
                    onClick={() => { setEditingKey(null); setEditPath(""); }}
                    className="px-2 py-1 rounded text-xs"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <>
                  <span className="flex-1 text-xs font-mono truncate" style={{ color: "var(--text-secondary)" }}>
                    {path}
                  </span>
                  <button
                    onClick={() => { setEditingKey(key); setEditPath(path); }}
                    className="px-2 py-1 rounded text-xs transition-colors"
                    style={{ color: "var(--text-tertiary)" }}
                    title="Edit path"
                    aria-label="Edit path"
                  >
                    <Icon name="edit" size={14} />
                  </button>
                  <button
                    onClick={() => deleteLink(key)}
                    className="px-2 py-1 rounded text-xs transition-colors"
                    style={{ color: "var(--text-tertiary)" }}
                    title="Remove"
                    aria-label="Remove"
                  >
                    <Icon name="delete" size={14} />
                  </button>
                </>
              )}
            </div>
          ))}
          {Object.keys(referenceLinks).length === 0 && (
            <div
              className="text-center py-6 rounded-lg"
              style={{ backgroundColor: "var(--bg)", border: "1px dashed var(--border)" }}
            >
              <p className="text-sm" style={{ color: "var(--text-tertiary)" }}>
                No reference groups configured.
              </p>
              <p className="text-xs mt-1" style={{ color: "var(--text-tertiary)" }}>
                Add groups below to map them to vault folders.
              </p>
            </div>
          )}
        </div>

        {/* Add new link */}
        <div
          className="flex items-center flex-wrap gap-2 px-3 py-2.5 rounded-lg"
          style={{ backgroundColor: "var(--bg)", border: "1px dashed var(--border)" }}
        >
          <input
            type="text"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Group name"
            className="w-28 shrink-0 px-2 py-1.5 rounded text-sm"
            style={{
              backgroundColor: "var(--bg-secondary)",
              color: "var(--text)",
              border: "1px solid var(--border)",
            }}
          />
          <input
            type="text"
            value={newPath}
            onChange={(e) => setNewPath(e.target.value)}
            placeholder="Vault folder path (e.g. 2-Areas/Project)"
            className="flex-1 min-w-0 px-2 py-1.5 rounded text-xs font-mono"
            style={{
              backgroundColor: "var(--bg-secondary)",
              color: "var(--text)",
              border: "1px solid var(--border)",
            }}
            onKeyDown={(e) => { if (e.key === "Enter") addLink(); }}
          />
          <button
            onClick={() => openVaultBrowser("__new__")}
            className="px-2 py-1 rounded text-xs"
            style={{ backgroundColor: "var(--bg-tertiary)", color: "var(--text-secondary)" }}
            title="Browse vault folders"
            aria-label="Browse vault folders"
          >
            <Icon name="vault" size={14} />
          </button>
          <button
            onClick={addLink}
            disabled={!newName.trim() || !newPath.trim() || saving}
            className="px-3 py-1.5 rounded text-sm font-medium transition-colors"
            style={{
              backgroundColor: newName.trim() && newPath.trim() ? "var(--accent)" : "var(--bg-tertiary)",
              color: newName.trim() && newPath.trim() ? "var(--on-accent)" : "var(--text-tertiary)",
            }}
          >
            + Add
          </button>
        </div>
      </section>

      {/* ================================================================ */}
      {/* Contexts                                                         */}
      {/* ================================================================ */}
      <section
        className="rounded-xl p-5 sm:p-6"
        style={{ backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border)" }}
      >
        <div className="flex items-center justify-between mb-1">
          <h2 className="text-base font-semibold" style={{ color: "var(--text)" }}>
            Contexts
          </h2>
          {/* One status element: the button label narrates the state */}
          <button
            onClick={() => saveContexts(ctxRows)}
            disabled={ctxSaving || !ctxDirty}
            className="px-3 py-1 rounded-lg text-xs font-medium"
            style={ctxDirty
              ? { backgroundColor: "var(--accent)", color: "var(--on-accent)" }
              : { backgroundColor: "var(--bg-tertiary)", color: "var(--text-secondary)", border: "1px solid var(--border)" }}
            title={ctxDirty ? "Save changes (Enter in a field also saves)" : "All changes saved"}
          >
            {ctxSaving ? "Saving…" : ctxDirty ? "Save changes" : "Saved ✓"}
          </button>
        </div>
        <p className="text-xs mb-4" style={{ color: "var(--text-secondary)" }}>
          Stored in the Nowspace configuration file in the vault, shared by every installation. Each context has a single-letter tag
          (used as <span className="font-mono">@w</span> in task text) and a list of task group prefixes.
          Unknown tags typed in tasks (e.g. <span className="font-mono">@f</span>) are created automatically —
          rename them here. Work, volunteer and personal are built in; ungrouped tasks are personal.
        </p>

        <div className="space-y-2 mb-3">
          <div className="flex items-center gap-2 px-3 text-[10px] uppercase tracking-wide" style={{ color: "var(--text-tertiary)" }}>
            <span className="w-10">Tag</span>
            <span className="w-28">Name</span>
            <span className="flex-1">Groups (comma-separated)</span>
          </div>
          {ctxRows.map((row, i) => {
            const isCore = ["work", "volunteer", "personal"].includes(row.name);
            const update = (patch: Partial<CtxRow>) => {
              setCtxRows((prev) => prev.map((r, j) => (j === i ? { ...r, ...patch } : r)));
              setCtxDirty(true);
            };
            return (
              <div
                key={i}
                className="flex items-center gap-2 px-3 py-2 rounded-lg"
                style={{ backgroundColor: "var(--bg)", border: "1px solid var(--border)" }}
              >
                <div className="w-10 flex items-center">
                  <span style={{ color: "var(--text-tertiary)" }} className="text-xs">@</span>
                  <input
                    type="text"
                    value={row.abbrev}
                    maxLength={1}
                    onKeyDown={(e) => { if (e.key === "Enter") saveContexts(ctxRows); }}
                    onChange={(e) => update({ abbrev: e.target.value.toLowerCase() })}
                    className="w-6 px-1 py-1 rounded text-xs font-mono text-center"
                    style={{ backgroundColor: "var(--bg-secondary)", color: "var(--text)", border: "1px solid var(--border)" }}
                  />
                </div>
                <input
                  type="text"
                  value={row.name}
                  disabled={isCore}
                  onKeyDown={(e) => { if (e.key === "Enter") saveContexts(ctxRows); }}
                  onChange={(e) => update({ name: e.target.value.toLowerCase() })}
                  className="w-28 px-2 py-1 rounded text-xs capitalize disabled:opacity-60"
                  style={{ backgroundColor: "var(--bg-secondary)", color: "var(--text)", border: "1px solid var(--border)" }}
                />
                <input
                  type="text"
                  value={row.groups}
                  placeholder={row.name === "personal" ? "everything unmapped is personal" : "e.g. arratech, wallet"}
                  onKeyDown={(e) => { if (e.key === "Enter") saveContexts(ctxRows); }}
                  onChange={(e) => update({ groups: e.target.value })}
                  className="flex-1 min-w-0 px-2 py-1 rounded text-xs font-mono"
                  style={{ backgroundColor: "var(--bg-secondary)", color: "var(--text)", border: "1px solid var(--border)" }}
                />
                {!isCore && (
                  <button
                    onClick={() => { setCtxRows((prev) => prev.filter((_, j) => j !== i)); setCtxDirty(true); }}
                    className="text-xs px-1"
                    style={{ color: "var(--text-tertiary)" }}
                    title="Remove context"
                    aria-label="Remove context"
                  >
                    <Icon name="delete" size={14} />
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <button
          onClick={() => { setCtxRows((prev) => [...prev, { abbrev: "", name: "", groups: "" }]); setCtxDirty(true); }}
          className="text-xs px-3 py-1.5 rounded-lg"
          style={{ backgroundColor: "var(--bg)", border: "1px solid var(--border)", color: "var(--text-secondary)" }}
        >
          + Add context
        </button>
      </section>

      {/* ================================================================ */}
      {/* Folder Browser Modal (shared)                                    */}
      {/* ================================================================ */}
      {browseTarget && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center"
          style={{ backgroundColor: "rgba(0,0,0,0.4)" }}
          onClick={closeBrowser}
        >
          <div
            className="rounded-xl p-5 w-full max-w-lg max-h-[70vh] flex flex-col"
            style={{ backgroundColor: "var(--bg)", border: "1px solid var(--border)" }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-semibold text-sm" style={{ color: "var(--text)" }}>
                {browseTarget === "vault" ? "Select Vault Folder" : "Select Folder"}
              </h3>
              <button
                onClick={closeBrowser}
                className="inline-flex px-2 py-1 rounded"
                style={{ color: "var(--text-secondary)" }}
                aria-label="Close"
                title="Close"
              >
                <Icon name="close" size={16} />
              </button>
            </div>

            {/* Current path + Up button */}
            <div className="flex items-center gap-2 mb-2">
              {browseParent !== null && (
                <button
                  onClick={() => navigateBrowser(browseParent!)}
                  className="px-2 py-1 rounded text-xs font-medium shrink-0"
                  style={{ backgroundColor: "var(--bg-tertiary)", color: "var(--text-secondary)" }}
                >
                  <Icon name="back" size={12} style={{ transform: "rotate(90deg)" }} /> Up
                </button>
              )}
              <span className="text-xs font-mono truncate" style={{ color: "var(--text-secondary)" }}>
                {browseMode === "system" ? browsePath : (browsePath || "/ (vault root)")}
              </span>
            </div>

            {/* Select current folder */}
            <button
              onClick={() => selectBrowserFolder(browsePath)}
              className="mb-2 px-3 py-2 rounded-lg text-xs font-medium text-left"
              style={{ backgroundColor: "var(--accent)", color: "var(--on-accent)" }}
            >
              ✓ Select this folder{browsePath ? `: ${browseMode === "system" ? browsePath.split("/").pop() : browsePath.split("/").pop() || "vault root"}` : ""}
            </button>

            {/* Folder list */}
            <div className="flex-1 overflow-y-auto space-y-1">
              {browseLoading ? (
                <p className="text-xs py-4 text-center" style={{ color: "var(--text-tertiary)" }}>Loading...</p>
              ) : browseFolders.length === 0 ? (
                <p className="text-xs py-4 text-center" style={{ color: "var(--text-tertiary)" }}>No subfolders</p>
              ) : (
                browseFolders.map((f) => (
                  <div
                    key={f.path}
                    className="flex items-center gap-2 px-3 py-2 rounded-lg cursor-pointer transition-colors"
                    style={{ backgroundColor: "var(--bg-secondary)" }}
                    onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = "var(--bg-tertiary)")}
                    onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = "var(--bg-secondary)")}
                    onClick={() => navigateBrowser(f.path)}
                  >
                    <span className="flex-1 text-sm" style={{ color: "var(--text)" }}>
                      <Icon name="vault" size={14} className="mr-1 -mt-px" />{f.name}
                    </span>
                    <button
                      onClick={(e) => { e.stopPropagation(); selectBrowserFolder(f.path); }}
                      className="px-2 py-0.5 rounded text-xs font-medium shrink-0"
                      style={{ backgroundColor: "var(--accent-bg)", color: "var(--accent)" }}
                    >
                      Select
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* ================================================================ */}
      {/* About                                                            */}
      {/* ================================================================ */}
      <section
        className="rounded-xl p-5 sm:p-6"
        style={{ backgroundColor: "var(--bg-secondary)", border: "1px solid var(--border)" }}
      >
        <h2 className="text-base font-semibold mb-2" style={{ color: "var(--text)" }}>
          About
        </h2>
        <div className="text-xs space-y-1" style={{ color: "var(--text-secondary)" }}>
          <p>Nowspace v{__APP_VERSION__}</p>
          {/* Which bundle this actually is. The version alone cannot say —
              a branch build and the deployment both read 0.8.15, and "has the
              fix reached my phone yet?" is a question about the build. The
              time is this machine's local time; the commit pins it exactly. */}
          <p style={{ color: "var(--text-tertiary)" }}>
            Built {(() => {
              const d = new Date(__BUILD_TIME__);
              return isNaN(d.getTime()) ? "unknown" : d.toLocaleString(undefined, {
                year: "numeric", month: "short", day: "numeric",
                hour: "2-digit", minute: "2-digit",
              });
            })()}
            {__BUILD_COMMIT__ && <> · <span className="font-mono">{__BUILD_COMMIT__}</span></>}
          </p>
          <p>
            Calm personal planning on top of your Obsidian vault — week plan,
            bucket with horizons, habits, time tracking, notes and diary, all
            stored as plain markdown files you own.
          </p>
          <p>
            <a href="https://github.com/JanLin/nowspace/releases" target="_blank" rel="noreferrer"
              className="underline hover:opacity-80">Release notes</a>
          </p>
        </div>
      </section>
    </div>
  );
}
