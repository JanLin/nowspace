import React, { useState, useEffect, useRef } from "react";
import { api, type TaskLink } from "../api";
import { loadRecents, addToRecents } from "../vaultRecents";
import { Icon } from "./Icon";

// Unmapped groups default to the inbox — new notes get captured there and
// sorted later, instead of polluting 1-Projects (PARA capture convention).
const DEFAULT_FOLDER = "0-Inbox";

interface NoteFile {
  name: string;
  path: string;
  type: string; // "project" | "call_log" | "subfolder" | "search"
}

interface NoteFilePickerProps {
  /** Existing wiki links on the task (shown at top) */
  existingLinks?: TaskLink[];
  /** Group name for folder resolution (e.g. "Northwind", "Rotary") */
  group?: string;
  /** Position for the popup */
  position: { top: number; left: number };
  /** Called when user selects a file to open */
  onSelect: (path: string, name: string) => void;
  /** Called when user wants to add a wiki link to the task */
  onAddLink?: (name: string, path: string) => void;
  /** Called when user wants to remove a wiki link from the task */
  onRemoveLink?: (name: string) => void;
  /** Called when user re-points an existing link at another note */
  onReplaceLink?: (oldName: string, newName: string, path: string) => void;
  /** Close the picker */
  onClose: () => void;
  /** Week offset for folder resolution */
  weekOffset?: number;
  /** Folder to open in when no group resolves ("" = vault root, browse
      everything). Default: the inbox, matching the capture convention. */
  startFolder?: string;
}

export default function NoteFilePicker({
  existingLinks,
  group,
  position,
  onSelect,
  onAddLink,
  onRemoveLink,
  onReplaceLink,
  onClose,
  weekOffset = 0,
  startFolder = DEFAULT_FOLDER,
}: NoteFilePickerProps) {
  const [files, setFiles] = useState<NoteFile[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<NoteFile[]>([]);
  const [searching, setSearching] = useState(false);
  const [folderPath, setFolderPath] = useState("");
  const [showBrowse, setShowBrowse] = useState(!existingLinks || existingLinks.length === 0);
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);
  // Name of the link being re-pointed: the next note picked replaces it
  // rather than being added alongside.
  const [replacing, setReplacing] = useState<string | null>(null);
  // Links whose note we looked for and could not find — flagged in place so
  // a stale link is visibly fixable instead of silently creating a note.
  const [notFound, setNotFound] = useState<Set<string>>(new Set());
  // The two things the vault panel offers and this didn't: where you've just
  // been, and the folders you've starred. Both are how you actually find a
  // note — browsing from the group folder only helps when the note is filed
  // where you expect.
  const [recents] = useState(loadRecents);
  const [referenceLinks, setReferenceLinks] = useState<Record<string, string>>({});
  useEffect(() => {
    api.referenceLinks().then((r) => setReferenceLinks(r.links)).catch(() => {});
  }, []);
  const popupRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  // The viewport decides where this sits, so it has to be read again when the
  // phone turns or the window changes.
  const [vp, setVp] = useState(() => ({
    w: typeof window === "undefined" ? 1024 : window.innerWidth,
    h: typeof window === "undefined" ? 768 : window.innerHeight,
  }));
  useEffect(() => {
    const onResize = () => setVp({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const narrow = vp.w < 640;
  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // Close on click outside
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (popupRef.current && !popupRef.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [onClose]);

  // Load files: group folder if resolved, otherwise the start folder
  const loadFolder = (path: string) => {
    api.vaultFolder(path).then((res) => {
      setFiles(res.files.map(f => ({ name: f.name, path: f.path, type: f.type === "folder" ? "subfolder" : "project" })));
      setFolderPath(path);
    }).catch(() => setFiles([])).finally(() => setLoading(false));
  };
  const loadProjectsFolder = () => loadFolder(startFolder);

  useEffect(() => {
    setLoading(true);
    if (group) {
      api.vaultLinkedDocs(group).then((res) => {
        if (!res.folder) {
          // Group has no configured reference — fall back to the inbox
          loadProjectsFolder();
          return;
        }
        const docs: NoteFile[] = [];
        for (const d of res.docs) {
          if (d.type !== "subfolder") docs.push({ name: d.name, path: d.path, type: d.type });
        }
        setFiles(docs);
        setFolderPath(res.folder || "");
        setLoading(false);
      }).catch(() => { loadProjectsFolder(); });
    } else {
      loadProjectsFolder();
    }
  }, [group, weekOffset]);

  // Search vault
  const doSearch = (q: string) => {
    setSearchQuery(q);
    if (q.length < 2) { setSearchResults([]); return; }
    clearTimeout(debounceRef.current);
    setSearching(true);
    debounceRef.current = setTimeout(async () => {
      try {
        const res = await api.vaultSearch(q, 10);
        setSearchResults(res.results.map(r => ({ name: r.name, path: r.path, type: "search" })));
      } catch { setSearchResults([]); }
      finally { setSearching(false); }
    }, 250);
  };

  // Picking a note while re-pointing swaps the old link for the new one and
  // stays put — it's an edit of the task, not a request to read the note.
  const attachOrReplace = (name: string, path: string): boolean => {
    if (replacing) {
      onReplaceLink?.(replacing, name, path);
      setReplacing(null);
      setSearchQuery("");
      setSearchResults([]);
      return true;
    }
    onAddLink?.(name, path);
    return false;
  };

  // Create new note
  const handleCreate = async () => {
    if (!newName.trim() || creating) return;
    setCreating(true);
    try {
      const folder = folderPath || DEFAULT_FOLDER;
      const res = await api.createNote(folder, newName.trim());
      setShowCreate(false);
      setNewName("");
      if (attachOrReplace(newName.trim(), res.path)) return;
      onSelect(res.path, newName.trim());
    } catch (e) {
      // If conflict (already exists), try to open it
      const searchRes = await api.vaultSearch(newName.trim(), 1);
      if (searchRes.results.length > 0) {
        setShowCreate(false);
        setNewName("");
        if (attachOrReplace(searchRes.results[0].name, searchRes.results[0].path)) return;
        onSelect(searchRes.results[0].path, searchRes.results[0].name);
      }
    } finally {
      setCreating(false);
    }
  };

  const handleFileClick = (file: NoteFile) => {
    if (file.type === "subfolder") {
      // Navigate into subfolder
      setLoading(true);
      setSearchQuery("");
      api.vaultFolder(file.path).then((res) => {
        setFiles(res.files.map(f => ({ name: f.name, path: f.path, type: f.type === "folder" ? "subfolder" : "project" })));
        setFolderPath(file.path);
      }).catch(() => setFiles([])).finally(() => setLoading(false));
      return;
    }
    const name = file.name.replace(/\.md$/, "");
    addToRecents(file.path, name);   // one recents list, fed from both surfaces
    if (attachOrReplace(name, file.path)) return;
    onSelect(file.path, name);
  };

  // Open a link's note. An unresolved link gets one resolve/search attempt;
  // if the note really is gone it's flagged in the row (Change… / × are
  // right there) rather than quietly creating a note nobody asked for.
  const openLink = (link: TaskLink) => {
    const label = link.display_text || link.name;
    if (link.resolved_path) { onSelect(link.resolved_path, label); return; }
    api.vaultResolve(link.name)
      .then((r) => r.path ? { path: r.path, name: r.name } : api.vaultSearch(link.name, 1).then((res) => res.results[0]))
      .then((hit) => {
        if (hit) onSelect(hit.path, hit.name || label);
        else setNotFound((prev) => new Set(prev).add(link.name));
      })
      .catch(() => setNotFound((prev) => new Set(prev).add(link.name)));
  };

  const displayFiles = searchQuery.length >= 2 ? searchResults : files;

  // Where the popup sits. It used to clamp one edge of each axis against a
  // guessed size — right against 300px when the popup is up to 340px wide,
  // bottom against 400px when it can be taller than that — and never clamped
  // the left or the top at all. The caller anchors it at `icon.left - 100`,
  // which on a phone is a negative number: the thing ran off the left edge
  // with its list and its search box, and the only way to reach them was a
  // sideways scroll that the fixed position denied.
  const MARGIN = 8;
  // On a phone it stops pretending to be a popup and becomes a sheet across
  // the foot of the screen — full width, scrolls, and nothing can push it off
  // an edge. On anything wider it still points at the link it came from.
  const style: React.CSSProperties = narrow
    ? {
        position: "fixed",
        left: MARGIN,
        right: MARGIN,
        bottom: MARGIN,
        maxHeight: "70vh",
        overflowY: "auto",
        zIndex: 50,
      }
    : (() => {
        const top = Math.max(MARGIN, Math.min(position.top, vp.h - 320));
        return {
          position: "fixed",
          top,
          left: Math.max(MARGIN, Math.min(position.left, vp.w - 340 - MARGIN)),
          maxHeight: vp.h - top - MARGIN,
          overflowY: "auto",
          zIndex: 50,
        } as React.CSSProperties;
      })();

  return (
    <div ref={popupRef} style={style}
      className={`bg-card rounded-lg shadow-xl border border-theme-strong p-3 ${
        narrow ? "rounded-xl" : "min-w-[260px] max-w-[340px]"
      }`}>
      {/* Header */}
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-1 min-w-0">
          {/* Up goes all the way to the vault root — the whole vault is
              browsable, wherever the picker happened to open */}
          {folderPath && (
            <button aria-label="Go up"
              onClick={() => {
                setLoading(true);
                loadFolder(folderPath.split("/").slice(0, -1).join("/"));
              }}
              className="text-[10px] text-theme-active hover:text-theme-active shrink-0"
              title="Go up"
            >
              <Icon name="back" size={14} />
            </button>
          )}
          <span className="text-xs font-semibold text-theme truncate">
            {group && folderPath && folderPath !== DEFAULT_FOLDER ? `Notes — ${group}` : folderPath ? folderPath.split("/").pop() : "Vault"}
          </span>
        </div>
        <button onClick={onClose} aria-label="Close" title="Close" className="inline-flex text-theme-tertiary hover:text-theme-secondary shrink-0"><Icon name="close" size={14} /></button>
      </div>

      {/* Existing wiki links on this task */}
      {existingLinks && existingLinks.length > 0 && (
        <div className="mb-2 pb-2 border-b border-theme">
          <div className="text-[10px] text-theme-tertiary uppercase tracking-wide mb-1">Linked</div>
          {existingLinks.map((link, i) => (
            <div key={i} className={`flex items-center gap-1 px-2 py-1 text-xs rounded group/link ${
              replacing === link.name ? "bg-[var(--amber-bg)]" : "hover:bg-theme-active"
            }`}>
              <button
                onClick={() => openLink(link)}
                disabled={notFound.has(link.name)}
                className="flex items-center gap-1.5 text-left flex-1 min-w-0 text-theme hover:text-theme-active disabled:text-theme-tertiary"
              >
                <span className="inline-flex shrink-0" title={notFound.has(link.name) ? "Not found in the vault" : undefined}><Icon name="notes" size={12} /></span>
                <span className="truncate flex-1">{link.display_text || link.name}</span>
                {notFound.has(link.name) ? (
                  <span className="text-[10px] text-[var(--amber-text)] shrink-0" title="No note by this name in the vault">not found</span>
                ) : (
                  <span className="text-[10px] text-theme-active shrink-0">Open</span>
                )}
              </button>
              {onReplaceLink && (
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    setReplacing(replacing === link.name ? null : link.name);
                    setShowBrowse(true);
                    setTimeout(() => searchRef.current?.focus(), 0);
                  }}
                  className={`text-[10px] shrink-0 whitespace-nowrap ${
                    replacing === link.name ? "text-[var(--amber-text)] font-medium" : "text-theme-tertiary hover:text-theme-secondary"
                  }`}
                  title="Point this link at another note"
                >
                  {replacing === link.name ? "Cancel" : "Change…"}
                </button>
              )}
              {onRemoveLink && (
                <button aria-label="Remove link"
                  onClick={(e) => { e.stopPropagation(); onRemoveLink(link.name); }}
                  className="text-[10px] text-[var(--red-text)] hover:text-[var(--red-text)] shrink-0"
                  title="Remove link"
                >
                  <Icon name="close" size={12} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Browse toggle when task already has links */}
      {!showBrowse && (
        <button
          onClick={() => setShowBrowse(true)}
          className="text-[10px] text-theme-active hover:text-theme-active mb-1"
        >
          Browse more...
        </button>
      )}

      {showBrowse && (
        <>
          {/* Say what the next pick will do, so "Change…" can't be mistaken
              for "add another" once the list is scrolled */}
          {replacing && (
            <div className="mb-2 px-2 py-1 rounded text-[10px] bg-[var(--amber-bg)] text-[var(--amber-text)] flex items-center gap-1">
              <span className="truncate flex-1">Pick a note to replace <strong>{replacing}</strong></span>
              <button onClick={() => setReplacing(null)} className="shrink-0 underline">Cancel</button>
            </div>
          )}
          {/* Starred folders — the same list the vault panel shows, so a jump
              to "where the Rotary notes live" is one tap here too */}
          {Object.keys(referenceLinks).length > 0 && (
            <div className="mb-2">
              <div className="text-[10px] text-theme-tertiary uppercase tracking-wide mb-1">Reference</div>
              <div className="flex flex-wrap gap-1">
                {Object.entries(referenceLinks).map(([name, path]) => (
                  <button
                    key={name}
                    onClick={() => { setSearchQuery(""); setSearchResults([]); setLoading(true); loadFolder(path); }}
                    title={path}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-medium ${
                      folderPath === path ? "bg-theme-active text-theme-active" : "bg-theme-tertiary text-theme-secondary hover:bg-[var(--border-strong)]"
                    }`}
                  >
                    {name}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Recently viewed — shared with the vault panel, so a note opened
              there is to hand when you come to link it to a task */}
          {recents.length > 0 && searchQuery.length < 2 && (
            <div className="mb-2">
              <div className="text-[10px] text-theme-tertiary uppercase tracking-wide mb-1">Recent</div>
              {recents.slice(0, 5).map((r) => (
                <div key={r.path} className="flex items-center gap-1 group/recent">
                  <button
                    onClick={() => { addToRecents(r.path, r.name); if (!attachOrReplace(r.name, r.path)) onSelect(r.path, r.name); }}
                    className={`flex-1 min-w-0 text-left text-xs px-2 rounded hover:bg-theme-active text-theme hover:text-theme-active truncate ${
                      narrow ? "py-2.5" : "py-1"
                    }`}
                    title={r.path}
                  >
                    {r.name}
                  </button>
                  {onAddLink && (
                    <button aria-label={`Link ${r.name} to this task`}
                      onClick={() => { addToRecents(r.path, r.name); onAddLink(r.name, r.path); }}
                      className="text-[11px] leading-none px-1 rounded font-bold text-theme-tertiary hover:text-theme-active hover:bg-theme-active shrink-0"
                      title={`Link ${r.name} to this task`}
                    >
                      <Icon name="add" size={12} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Search */}
          <input
            ref={searchRef}
            type="text"
            value={searchQuery}
            onChange={(e) => doSearch(e.target.value)}
            placeholder="Search vault..."
            className="w-full text-xs px-2 py-1.5 border border-theme-strong rounded bg-card outline-none focus:ring-1 focus:ring-[var(--accent)] mb-2"
          />

          {/* Create new note — before the list: a folder can hold many
              files and the option shouldn't hide below them */}
          {!showCreate ? (
            <button
              onClick={() => { setShowCreate(true); setTimeout(() => searchRef.current?.blur(), 0); }}
              className="mb-1.5 text-[10px] text-theme-active hover:text-theme-active"
            >
              + New note{group ? ` in ${group}` : ""}...
            </button>
          ) : (
            <div className="mb-2 border-b border-theme pb-2">
              <div className="text-[10px] text-theme-tertiary mb-1">
                Create in: {folderPath || DEFAULT_FOLDER}
              </div>
              <div className="flex gap-1">
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") handleCreate(); if (e.key === "Escape") setShowCreate(false); }}
                  placeholder="Note name..."
                  autoFocus
                  className="flex-1 text-xs px-2 py-1 border border-theme-strong rounded outline-none focus:ring-1 focus:ring-[var(--accent)]"
                />
                <button
                  onClick={handleCreate}
                  disabled={!newName.trim() || creating}
                  className="px-2 py-1 text-xs bg-[var(--accent)] text-on-accent rounded hover:opacity-90 disabled:opacity-50"
                >
                  {creating ? "..." : "Create"}
                </button>
              </div>
            </div>
          )}

          {/* File list. On a phone the sheet itself scrolls, so a second
              192px scroller inside it would just be a letterbox. */}
          <div className={narrow ? "" : "max-h-48 overflow-y-auto"}>
            {loading && <div className="text-[10px] text-theme-tertiary text-center py-2">Loading...</div>}
            {searching && <div className="text-[10px] text-theme-tertiary text-center py-1">Searching...</div>}

            {!loading && displayFiles.length === 0 && searchQuery.length < 2 && (
              <div className="text-[10px] text-theme-tertiary text-center py-2">
                {group ? "No notes found for this group" : "No notes found"}
              </div>
            )}

            {displayFiles.map((file, i) => (
              <button key={`${file.path}-${i}`}
                onClick={() => handleFileClick(file)}
                className={`w-full text-left flex items-center gap-1.5 px-2 text-xs rounded hover:bg-theme-active hover:text-theme-active text-theme truncate ${
                  narrow ? "py-2.5" : "py-1"
                }`}
              >
                <span className="inline-flex shrink-0 text-theme-tertiary">
                  <Icon name={file.type === "subfolder" ? "vault" : "notes"} size={12} />
                </span>
                <span className="truncate flex-1">{file.name}</span>
                <span className="text-[10px] text-theme-tertiary shrink-0 truncate max-w-[80px]">
                  {file.path.split("/").slice(0, -1).join("/")}
                </span>
              </button>
            ))}
          </div>

        </>
      )}
    </div>
  );
}
