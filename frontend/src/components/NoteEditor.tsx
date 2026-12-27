import React, { useState, useEffect, useRef, useCallback, useMemo } from "react";
import MDEditor, { commands, type ICommand } from "@uiw/react-md-editor";
import { api } from "../api";
import { findOpenAPs, markHarvested, markDropped, defaultSections, canonicalGroup } from "../actionPoints";
import { caretOffsetTop, caretRectFromOverlay, visibleViewportBottom } from "../caretView";
import { Icon } from "./Icon";
import { EditorIcon } from "./Icon";
import { textAt, wordAround } from "./EditInput";

const VAULT_NAME = "Home";
const WIKI_LINK_RE = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;

function obsidianUri(path: string): string {
  return `obsidian://open?vault=${encodeURIComponent(VAULT_NAME)}&file=${encodeURIComponent(path.replace(/\.md$/, ""))}`;
}

/* ── Wiki link autocomplete dropdown ─────────────────────── */

function WikiSuggestions({
  query,
  position,
  onSelect,
}: {
  query: string;
  position: { top: number; left: number };
  onSelect: (name: string) => void;
}) {
  const [results, setResults] = useState<{ name: string; path: string }[]>([]);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    if (query.length < 2) { setResults([]); return; }
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(async () => {
      try {
        const res = await api.vaultSearch(query, 8);
        setResults(res.results.map((r) => ({ name: r.name, path: r.path })));
      } catch { setResults([]); }
    }, 200);
    return () => clearTimeout(debounceRef.current);
  }, [query]);

  if (results.length === 0) return null;

  return (
    <div
      className="fixed z-[60] rounded-lg shadow-xl border p-1 min-w-[220px] max-h-48 overflow-y-auto"
      style={{ top: position.top, left: position.left,
               backgroundColor: "var(--card)", borderColor: "var(--card-border)" }}
    >
      {results.map((r) => (
        <button
          key={r.path}
          onMouseDown={(e) => { e.preventDefault(); onSelect(r.name); }}
          className="w-full text-left px-2 py-1 text-xs rounded hover:bg-theme-active hover:text-theme-active truncate"
          style={{ color: "var(--text)" }}
        >
          {r.name}
          <span className="text-[10px] text-theme-tertiary ml-1">
            {r.path.split("/").slice(0, -1).join("/")}
          </span>
        </button>
      ))}
    </div>
  );
}

/* ── Conflict diff: LCS line diff, capped for huge files ──── */

type DiffRow = { type: "same" | "mine" | "disk"; text: string };

function lineDiff(mine: string, disk: string): DiffRow[] | null {
  const a = mine.split("\n");
  const b = disk.split("\n");
  if (a.length * b.length > 250000) return null; // too big — panel falls back
  const m = a.length, n = b.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const rows: DiffRow[] = [];
  let i = 0, j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) { rows.push({ type: "same", text: a[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { rows.push({ type: "mine", text: a[i] }); i++; }
    else { rows.push({ type: "disk", text: b[j] }); j++; }
  }
  while (i < m) { rows.push({ type: "mine", text: a[i] }); i++; }
  while (j < n) { rows.push({ type: "disk", text: b[j] }); j++; }
  return rows;
}

/* ── Navigation history entry ────────────────────────────── */

interface HistoryEntry {
  path: string;
  name: string;
}

/* ── Main NoteEditor component ───────────────────────────── */

export interface NoteEditorProps {
  initialPath: string;
  initialName?: string;
  onClose: () => void;
  /** Render inline (e.g. in the Notes tab) instead of as a full-screen modal. */
  embedded?: boolean;
  /** Report save state so a host can show it in its own status bar */
  onStatus?: (s: { saving: boolean; unsaved: boolean; path: string }) => void;
  /** Show this note's folder in the host's vault panel (breadcrumb click) */
  onOpenFolder?: (folder: string) => void;
  /** Open rendered rather than split: the note was jumped to from a link,
   *  to be read first. The toolbar switches to editing as usual. */
  startInPreview?: boolean;
  /** Turning true asks for this note to be written in rather than read: a
   *  double-click on its tab or in the vault list. */
  editRequested?: boolean;
  /** Whether the host is showing the editor. Hidden, a note can be written
   *  from elsewhere (Plan's move-to-note, another device); shown again, it
   *  re-reads the file so what you see is what is on disk. */
  active?: boolean;
}

/** Saves still on their way to disk, by path. A note opened again straight
 *  after it was left waits for its own last save, rather than reading the
 *  file a moment before that save lands and showing the old text. */
const inflightSaves = new Map<string, Promise<unknown>>();

/** Where in the source a double-clicked word of the rendered note is, or null
 *  if it can't be told. The rendered text has lost its markup, so lines are
 *  compared on letters and digits alone; a paragraph wrapped over several
 *  lines is matched on its start and the word is looked for from there:
 *  `nth` is how many times it was already used earlier in the block. */
function sourceOffset(source: string, block: string, word: string, nth: number): number | null {
  const bare = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const want = bare(block).slice(0, 40);
  if (!want) return null;
  let at = 0;
  for (const line of source.split("\n")) {
    const have = bare(line);
    if (have && (have.includes(want) || (have.length > 8 && want.startsWith(have.slice(0, 40))))) {
      let hit = word ? source.indexOf(word, at) : -1;
      for (let n = 0; n < nth && hit >= 0; n++) hit = source.indexOf(word, hit + word.length);
      return hit >= 0 && hit - at < block.length * 2 + 40 ? hit : at;
    }
    at += line.length + 1;
  }
  return null;
}

/** The editor library's command name → the guide's drawing for it. Hr,
 *  code block and comment have no drawing in the guide and keep the
 *  library's own icon. */
const EDITOR_ICON: Record<string, string> = {
  bold: "bold", italic: "italic", strikethrough: "strikethrough", title: "heading",
  link: "link", quote: "quote", code: "code", image: "image", table: "table",
  "unordered-list": "list", "ordered-list": "list-ordered", "checked-list": "list-checks",
  help: "help", edit: "view-edit", live: "view-split", preview: "view-preview", fullscreen: "fullscreen",
};
const withGuideIcons = (list: ICommand[]): ICommand[] =>
  list.map((c) => (c.name && EDITOR_ICON[c.name] ? { ...c, icon: <EditorIcon name={EDITOR_ICON[c.name]} /> } : c));
const TOOLBAR = withGuideIcons(commands.getCommands());
const TOOLBAR_EXTRA = withGuideIcons(commands.getExtraCommands());

export default function NoteEditor({ initialPath, initialName, onClose, embedded = false, onStatus, onOpenFolder, startInPreview = false, editRequested = false, active = true }: NoteEditorProps) {
  // Small screens can't afford the split live view — each half ends up too
  // narrow to read. Below the breakpoint the editor is single-pane: write
  // in "edit", flip to "preview" when done (toggle in the header).
  const [narrow, setNarrow] = useState(() => window.innerWidth < 768);
  const [mobilePreview, setMobilePreview] = useState(startInPreview);
  // Wide: split by default, rendered when the note was jumped to. Read once
  // at open; the editor's own toolbar changes it after that.
  const [wideMode, setWideMode] = useState<"live" | "preview" | "edit">(startInPreview ? "preview" : "live");
  useEffect(() => {
    const onResize = () => setNarrow(window.innerWidth < 768);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const [content, setContent] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [lastModified, setLastModified] = useState("");
  const [hasUnsaved, setHasUnsaved] = useState(false);
  // External-change conflict: hold BOTH versions and let the user choose —
  // the buffer is never replaced without an explicit decision
  const [conflict, setConflict] = useState<{ disk: string; diskModified: string } | null>(null);
  const conflictRef = useRef<typeof conflict>(null);
  conflictRef.current = conflict;
  const [currentPath, setCurrentPath] = useState(initialPath);

  // Mirror save state up to the host (the Notes tab's status bar), so the
  // reading matches what the editor's own header shows.
  useEffect(() => {
    onStatus?.({ saving, unsaved: hasUnsaved, path: currentPath });
  }, [saving, hasUnsaved, currentPath, onStatus]);
  const [currentName, setCurrentName] = useState(initialName || pathToName(initialPath));

  // Navigation history
  const [history, setHistory] = useState<HistoryEntry[]>([{ path: initialPath, name: initialName || pathToName(initialPath) }]);
  const [historyIdx, setHistoryIdx] = useState(0);

  // Wiki autocomplete state
  const [wikiQuery, setWikiQuery] = useState("");
  const [wikiPos, setWikiPos] = useState({ top: 0, left: 0 });
  const [showWiki, setShowWiki] = useState(false);

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const editorRef = useRef<HTMLDivElement>(null);
  const serverContentRef = useRef("");

  // Action points in the open note (see actionPoints.ts for the AP convention)
  const [showAPs, setShowAPs] = useState(false);
  const [apSelected, setApSelected] = useState<Set<number>>(new Set());
  const [apBusy, setApBusy] = useState(false);
  // Dropping writes to the note, so the button asks once before it does
  const [apConfirmDrop, setApConfirmDrop] = useState(false);
  const [refLinks, setRefLinks] = useState<Record<string, string>>({});
  const openAPs = useMemo(() => (loading ? [] : findOpenAPs(content)), [content, loading]);

  useEffect(() => {
    api.referenceLinks().then((r) => setRefLinks(r.links)).catch(() => {});
  }, []);
  useEffect(() => { setShowAPs(false); setApConfirmDrop(false); }, [currentPath]);

  // Pre-select only the newest call's APs — long histories stay opt-in
  const openAPPanel = () => {
    const defaults = defaultSections(openAPs);
    setApSelected(new Set(openAPs.filter((a) => defaults.has(a.section)).map((a) => a.line)));
    setShowAPs(true);
  };

  const harvestAPs = async () => {
    const picked = openAPs.filter((a) => apSelected.has(a.line));
    if (picked.length === 0) return;
    setApBusy(true);
    try {
      const bucket = await api.getBucket();
      const rawGroup = Object.entries(refLinks).find(([, folder]) => currentPath.startsWith(folder))?.[0] || "";
      const group = canonicalGroup(rawGroup, bucket.tasks.map((t) => t.text));
      const newTasks = [...bucket.tasks];
      picked.forEach((a) => {
        newTasks.push({
          text: `${group ? `${group}: ` : ""}${a.text} [[${currentName}]]`,
          priority: "C", focused: false, waiting: false, subtasks: [],
        });
      });
      // Writing the marked content also flushes any unsaved edits
      clearTimeout(saveTimerRef.current);
      const marked = markHarvested(content, picked.map((a) => a.line));
      const res = await api.writeNote(currentPath, marked);
      setContent(marked);
      serverContentRef.current = marked;
      setLastModified(res.modified);
      setHasUnsaved(false);
      await api.saveBucket(newTasks, bucket.pinned_groups, bucket.mtime, bucket);
      window.dispatchEvent(new CustomEvent("bucket-changed"));
      setShowAPs(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to harvest action points");
    }
    setApBusy(false);
  };

  /** Not current any more: mark the picked lines AP ✗ in the note. No
      bucket task is created — the action point is retired where it was
      written, so no later scan offers it again. */
  const dropAPs = async () => {
    const picked = openAPs.filter((a) => apSelected.has(a.line));
    if (picked.length === 0) return;
    setApBusy(true);
    try {
      clearTimeout(saveTimerRef.current);
      const marked = markDropped(content, picked.map((a) => a.line));
      const res = await api.writeNote(currentPath, marked);
      setContent(marked);
      serverContentRef.current = marked;
      setLastModified(res.modified);
      setHasUnsaved(false);
      setApConfirmDrop(false);
      setApSelected(new Set());
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to drop action points");
    }
    setApBusy(false);
  };

  function pathToName(p: string): string {
    return p.replace(/\.md$/, "").split("/").pop() || p;
  }

  // Load file content
  const loadFile = useCallback(async (path: string) => {
    setLoading(true);
    setError("");
    setHasUnsaved(false);
    setConflict(null);
    try {
      await inflightSaves.get(path)?.catch(() => {});
      const res = await api.readNote(path);
      setContent(res.content);
      serverContentRef.current = res.content;
      setLastModified(res.modified);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load note");
      setContent("");
    } finally {
      setLoading(false);
    }
  }, []);

  // Load on path change
  useEffect(() => {
    loadFile(currentPath);
  }, [currentPath, loadFile]);

  const currentPathRef = useRef(currentPath);
  currentPathRef.current = currentPath;
  const lastModifiedRef = useRef(lastModified);
  lastModifiedRef.current = lastModified;
  const unsavedRef = useRef(hasUnsaved);
  unsavedRef.current = hasUnsaved;

  /* Shown again — the Notes tab comes back into view, or the window gets
     focus — read the file once more. Nothing typed here is waiting: take
     what is on disk. Something is: leave it, and the save's own check
     offers the choice as it always has. */
  const refreshFromDisk = useCallback(async () => {
    const path = currentPathRef.current;
    if (unsavedRef.current || pendingRef.current !== null || conflictRef.current) return;
    try {
      await inflightSaves.get(path)?.catch(() => {});
      const res = await api.readNote(path);
      if (path !== currentPathRef.current || unsavedRef.current || pendingRef.current !== null) return;
      if (res.modified === lastModifiedRef.current && res.content === serverContentRef.current) return;
      setContent(res.content);
      serverContentRef.current = res.content;
      setLastModified(res.modified);
    } catch { /* the next save or open will say so */ }
  }, []);
  const wasActive = useRef(active);
  useEffect(() => {
    if (active && !wasActive.current) refreshFromDisk();
    wasActive.current = active;
  }, [active, refreshFromDisk]);
  useEffect(() => {
    const onShow = () => { if (active && document.visibilityState === "visible") refreshFromDisk(); };
    window.addEventListener("focus", onShow);
    document.addEventListener("visibilitychange", onShow);
    return () => { window.removeEventListener("focus", onShow); document.removeEventListener("visibilitychange", onShow); };
  }, [active, refreshFromDisk]);

  // Auto-save with 2s debounce
  const autoSave = useCallback(async (text: string) => {
    if (conflictRef.current) return; // resolve the open conflict first
    setSaving(true);
    try {
      // Conflict check: re-read before writing
      const check = await api.readNote(currentPath);
      if (check.modified !== lastModified && check.content !== serverContentRef.current) {
        if (check.content === text) {
          // Disk already holds exactly what we were about to write — adopt it
          setLastModified(check.modified);
          serverContentRef.current = text;
          setHasUnsaved(false);
          setSaving(false);
          return;
        }
        // Genuine divergence: keep the buffer untouched, offer a choice
        setConflict({ disk: check.content, diskModified: check.modified });
        setSaving(false);
        return;
      }
      const res = await api.writeNote(currentPath, text);
      setLastModified(res.modified);
      serverContentRef.current = text;
      setHasUnsaved(false);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to save");
    } finally {
      setSaving(false);
    }
  }, [currentPath, lastModified]);

  // ── Conflict resolution — every path is explicit and loss-free ──
  const resolveKeepMine = async () => {
    try {
      const res = await api.writeNote(currentPath, content);
      setLastModified(res.modified);
      serverContentRef.current = content;
      setHasUnsaved(false);
      setConflict(null);
      setError("");
    } catch (e) { setError(e instanceof Error ? e.message : "Failed to save"); }
  };
  const resolveTakeDisk = () => {
    if (!conflict) return;
    setContent(conflict.disk);
    serverContentRef.current = conflict.disk;
    setLastModified(conflict.diskModified);
    setHasUnsaved(false);
    setConflict(null);
    setError("");
  };
  const resolveKeepBoth = async () => {
    if (!conflict) return;
    const merged = `${content.trimEnd()}\n\n---\n\n> Version from disk, kept during conflict:\n\n${conflict.disk.trimEnd()}\n`;
    try {
      const res = await api.writeNote(currentPath, merged);
      setContent(merged);
      serverContentRef.current = merged;
      setLastModified(res.modified);
      setHasUnsaved(false);
      setConflict(null);
      setError("");
    } catch (e) { setError(e instanceof Error ? e.message : "Failed to save"); }
  };

  // The edit still waiting for its 2 s debounce, if any
  const pendingRef = useRef<string | null>(null);
  const autoSaveRef = useRef(autoSave);
  autoSaveRef.current = autoSave;

  const handleChange = (val: string | undefined) => {
    const text = val ?? "";
    setContent(text);
    setHasUnsaved(text !== serverContentRef.current);
    pendingRef.current = text;
    clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      pendingRef.current = null;
      if (text !== serverContentRef.current) {
        autoSave(text);
      }
    }, 2000);
  };

  /** Write the waiting edit now instead of dropping it. Leaving a note —
   *  another tab, Back, Forward — used to cancel the timer, so a cut made
   *  just before was never saved and the note came back with the old text. */
  const flushPending = useCallback(() => {
    clearTimeout(saveTimerRef.current);
    const text = pendingRef.current;
    pendingRef.current = null;
    if (text === null || text === serverContentRef.current) return Promise.resolve();
    const path = currentPathRef.current;
    const p = autoSaveRef.current(text).finally(() => {
      if (inflightSaves.get(path) === p) inflightSaves.delete(path);
    });
    inflightSaves.set(path, p);
    return p;
  }, []);

  // Leaving the note (unmount) finishes its save rather than cancelling it
  useEffect(() => () => { flushPending(); }, [flushPending]);

  // Navigate to a linked note
  const navigateTo = useCallback(async (name: string) => {
    // Save current content first if unsaved
    if (hasUnsaved) {
      clearTimeout(saveTimerRef.current);
      pendingRef.current = null;
      await autoSave(content);
    }
    // Resolve wiki link to path
    try {
      const res = await api.vaultSearch(name, 1);
      if (res.results.length > 0) {
        const target = res.results[0];
        const entry: HistoryEntry = { path: target.path, name: target.name };
        // Trim forward history if we navigated back then branch
        const newHistory = history.slice(0, historyIdx + 1);
        newHistory.push(entry);
        setHistory(newHistory);
        setHistoryIdx(newHistory.length - 1);
        setCurrentPath(target.path);
        setCurrentName(target.name);
        // A followed link is for reading first, like a jump from elsewhere
        setWideMode("preview");
        setMobilePreview(true);
      }
    } catch { /* ignore */ }
  }, [hasUnsaved, content, autoSave, history, historyIdx]);

  const canGoBack = historyIdx > 0;
  const canGoForward = historyIdx < history.length - 1;

  const goBack = () => {
    if (!canGoBack) return;
    flushPending();
    const idx = historyIdx - 1;
    setHistoryIdx(idx);
    setCurrentPath(history[idx].path);
    setCurrentName(history[idx].name);
  };

  const goForward = () => {
    if (!canGoForward) return;
    flushPending();
    const idx = historyIdx + 1;
    setHistoryIdx(idx);
    setCurrentPath(history[idx].path);
    setCurrentName(history[idx].name);
  };

  // Intercept wiki link clicks in preview
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (target.tagName === "A" && target.dataset.wikiLink) {
        e.preventDefault();
        e.stopPropagation();
        navigateTo(target.dataset.wikiLink);
      }
    };
    editorRef.current?.addEventListener("click", handler);
    return () => editorRef.current?.removeEventListener("click", handler);
  }, [navigateTo]);

  // Detect [[ in editor textarea for wiki autocomplete
  const handleEditorKeyUp = () => {
    const textarea = editorRef.current?.querySelector("textarea");
    if (!textarea) return;
    const val = textarea.value;
    const cursor = textarea.selectionStart;
    const before = val.slice(0, cursor);
    const bracketIdx = before.lastIndexOf("[[");
    if (bracketIdx >= 0 && !before.slice(bracketIdx).includes("]]")) {
      const query = before.slice(bracketIdx + 2);
      if (query.length >= 2) {
        // Approximate position from textarea
        const rect = textarea.getBoundingClientRect();
        setWikiQuery(query);
        setWikiPos({ top: rect.top + 24, left: rect.left + 20 });
        setShowWiki(true);
        return;
      }
    }
    setShowWiki(false);
  };

  /* The vault panel's + asks the open note to take a link. Scoped to its
     own event rather than the day note's: both editors are mounted at once
     (tabs stay alive when hidden), so a shared event would write into two
     notes at the same time. Inserts at the caret, appends when the note
     hasn't been touched — the panel is across the screen, and having to
     click into the text first would defeat the point. */
  useEffect(() => {
    const onInsert = (e: Event) => {
      const name = (e as CustomEvent).detail?.name;
      if (!name) return;
      const textarea = editorRef.current?.querySelector("textarea");
      if (!textarea) return;
      const link = `[[${name}]]`;
      const val = textarea.value;
      const atCaret = document.activeElement === textarea;
      const pos = atCaret ? textarea.selectionStart : val.length;
      const before = val.slice(0, pos);
      const sep = before.length > 0 && !before.endsWith("\n") && !before.endsWith(" ") ? (atCaret ? " " : "\n") : "";
      const next = before + sep + link + val.slice(pos);
      handleChange(next);
      const caret = pos + sep.length + link.length;
      setTimeout(() => { textarea.focus(); textarea.setSelectionRange(caret, caret); }, 0);
    };
    window.addEventListener("note-insert-link", onInsert);
    return () => window.removeEventListener("note-insert-link", onInsert);
  });

  const handleWikiSelect = (name: string) => {
    const textarea = editorRef.current?.querySelector("textarea");
    if (!textarea) return;
    const val = textarea.value;
    const cursor = textarea.selectionStart;
    const before = val.slice(0, cursor);
    const bracketIdx = before.lastIndexOf("[[");
    if (bracketIdx >= 0) {
      const newVal = val.slice(0, bracketIdx) + `[[${name}]]` + val.slice(cursor);
      handleChange(newVal);
      // Restore cursor position
      const newCursor = bracketIdx + name.length + 4;
      setTimeout(() => {
        textarea.focus();
        textarea.setSelectionRange(newCursor, newCursor);
      }, 0);
    }
    setShowWiki(false);
  };

  /* ── Keeping the caret and the toolbar where you can see them ──
     MDEditor's textarea is overflow:hidden and grows to the full height of
     the note: the scrolling is done by .w-md-editor-area above it, so the
     browser's own caret-following does nothing and the line being typed
     drops under the fold. And the card is sized from the viewport, so any
     overshoot makes <main> scroll — carrying the toolbar, bold button and
     all, off the top. Both are handled by hand here. */
  const cardRef = useRef<HTMLDivElement>(null);
  const composingRef = useRef(false);

  const fitEditorToViewport = useCallback(() => {
    const card = cardRef.current;
    const main = card?.closest("main");
    if (!card || !main || !embedded) return;
    const rect = card.getBoundingClientRect();
    // A card that isn't being displayed measures as nothing; sizing from that
    // would write a height that only makes sense while it's invisible.
    if (rect.height === 0) return;
    // Measure unscrolled. A scrolled container shortens the distance from the
    // card's top to the bottom of the screen, and feeding that back in settles
    // at exactly the wrong height — the one where it can still scroll. Once
    // the card fits, zero is the only scroll position main has anyway.
    if (main.scrollTop !== 0) main.scrollTop = 0;
    const top = card.getBoundingClientRect().top;

    // Rects come back in viewport pixels, which are zoomed; scrollHeight and
    // a max-height written back are in the element's own, unzoomed ones.
    // Text size is per device, so this ratio is real (see uiScale).
    const zoom = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ui-zoom")) || 1;
    const avail = Math.round((Math.min(visibleViewportBottom(), main.getBoundingClientRect().bottom) - top) / zoom);
    if (avail <= 160) { card.style.maxHeight = ""; return; }
    card.style.maxHeight = `${avail}px`;
    // Whatever the wrapper adds around the card still counts against main, so
    // ask main rather than trusting the arithmetic: any leftover is exactly
    // how far the toolbar could still be scrolled. Reading scrollHeight here
    // settles the layout first, so this sees the height just written.
    // Trimmed off the height it actually took, not off the figure offered:
    // the CSS height caps it below that, and subtracting from the offer
    // leaves the overflow in place.
    const over = main.scrollHeight - main.clientHeight;
    if (over > 0) {
      // Rounded down, with a pixel to spare: at zoom levels that don't divide
      // evenly a rounded-up trim leaves a sliver of scroll behind, and a
      // sliver is enough to move the toolbar. Not cumulative — every pass
      // re-offers the full height and trims that afresh.
      const now = card.getBoundingClientRect().height / zoom;
      card.style.maxHeight = `${Math.floor(now) - Math.ceil(over / zoom) - 1}px`;
    }
  }, [embedded]);

  const keepCaretVisible = useCallback(() => {
    const root = editorRef.current;
    const ta = root?.querySelector<HTMLTextAreaElement>("textarea");
    const area = root?.querySelector<HTMLElement>(".w-md-editor-area");
    if (!ta || !area || document.activeElement !== ta) return;
    // Mid-word on a phone keyboard the text isn't committed yet and the
    // caret reads where it was, not where it looks — chasing that is what
    // throws you off the end of the line you're typing.
    if (composingRef.current) return;
    const lineHeight = parseFloat(getComputedStyle(ta).lineHeight) || 18;
    const taBox = ta.getBoundingClientRect();
    const caretTop = () => {
      // The rendered overlay knows exactly where the caret is; the mirror
      // has to reconstruct the wrapping, and any disagreement compounds
      // down a long note until it points off the screen.
      const exact = caretRectFromOverlay(root!, ta.selectionStart);
      if (exact) return exact.top;
      const guess = taBox.top + caretOffsetTop(ta);
      // A measurement outside the text box itself is wrong by definition —
      // better to leave the view alone than to jump somewhere arbitrary.
      return guess >= taBox.top - lineHeight && guess <= taBox.bottom + lineHeight ? guess : NaN;
    };
    // Two lines of room under the caret, not a few pixels. Scrolling it to
    // exactly the last visible row is technically "visible" and reads as
    // typing into the bottom edge — and it's the first thing a phone
    // keyboard's own overlap eats.
    const pad = Math.round(lineHeight * 2);
    const r = area.getBoundingClientRect();
    const top = caretTop();
    if (Number.isNaN(top)) return;
    // Only when the caret is actually outside the band — and back up when
    // it's above it, so arrowing up follows too.
    if (top + lineHeight + pad > r.bottom) area.scrollTop += top + lineHeight + pad - r.bottom;
    else if (top - 8 < r.top) area.scrollTop -= r.top - top + 8;
    // On a phone the keyboard covers the bottom of the card; visualViewport
    // is what knows where the visible part ends.
    const after = caretTop();
    if (Number.isNaN(after)) return;
    const below = after + lineHeight + pad - visibleViewportBottom();
    if (below > 0) {
      const main = ta.closest("main");
      const room = main ? main.scrollHeight - main.clientHeight - main.scrollTop : 0;
      if (main && room > 0) main.scrollTop += Math.min(below, room);
    }
  }, []);

  useEffect(() => {
    const vv = window.visualViewport;
    const refit = () => { fitEditorToViewport(); keepCaretVisible(); };
    // Scrolling is you saying where you want to look, and chasing the caret
    // from a scroll event undoes that on the spot. On a phone every scroll
    // fires visualViewport's, and the chase scrolls back BOTH ways — up when
    // the caret is below the band, down when it is above — so a note you were
    // editing could not be scrolled away from at all. The box still refits,
    // because a keyboard opening mid-scroll must not leave it off-screen.
    const refitOnly = () => { fitEditorToViewport(); };
    // At mount the card is measured before the layout has settled, so fit
    // again once it has; an observer then keeps it honest through window
    // resizes and a phone keyboard opening.
    const raf = requestAnimationFrame(refit);
    const settle = setTimeout(refit, 300);
    // Watch the card as well as the page: the correction below is measured
    // from a card that has only just taken its height, and one pass at mount
    // reads it too early. Re-measuring on its own resize converges, because
    // a correct fit leaves the height unchanged and the observer goes quiet.
    const main = cardRef.current?.closest("main");
    const ro = new ResizeObserver(refit);
    if (main) ro.observe(main);
    if (cardRef.current) ro.observe(cardRef.current);
    window.addEventListener("resize", refit);
    vv?.addEventListener("resize", refit);
    vv?.addEventListener("scroll", refitOnly);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(settle);
      ro?.disconnect();
      window.removeEventListener("resize", refit);
      vv?.removeEventListener("resize", refit);
      vv?.removeEventListener("scroll", refitOnly);
    };
  }, [fitEditorToViewport, keepCaretVisible, loading]);

  // After the DOM has the new text: the textarea grows with the note, and a
  // chase run before that commit measures the old, shorter box and decides
  // the caret is fine when it has just dropped out of sight.
  useEffect(() => { keepCaretVisible(); }, [content, keepCaretVisible]);

  /* ── Double-click to write ─────────────────────────────────────
     A rendered note turns into its editor, full width, with the caret on the
     word that was double-clicked. The editor is remounted by key: its own
     toolbar may have changed the mode since, which the mode prop would not
     know about. */
  const [editKey, setEditKey] = useState(0);
  const caretWanted = useRef<number | null>(null);
  const openForEditing = useCallback((offset: number) => {
    caretWanted.current = offset;
    setWideMode("edit");
    setMobilePreview(false);
    setEditKey((k) => k + 1);
  }, []);
  useEffect(() => { if (editRequested) openForEditing(0); }, [editRequested, openForEditing]);
  useEffect(() => {
    if (loading || caretWanted.current === null) return;
    const ta = editorRef.current?.querySelector("textarea");
    if (!ta) return;
    const at = Math.min(caretWanted.current, ta.value.length);
    caretWanted.current = null;
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(at, at);
    // Once the textarea has grown to the note, or there is nothing to scroll
    requestAnimationFrame(() => requestAnimationFrame(keepCaretVisible));
  }, [loading, editKey, keepCaretVisible]);
  const onEditorDoubleClick = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    // Only on the rendered note, only when there is no editor beside it
    if (!target.closest(".w-md-editor-preview") || editorRef.current?.querySelector("textarea")) return;
    if (target.closest("a, button, input")) return;
    const block = target.closest("li, p, h1, h2, h3, h4, h5, h6, td, th, pre, blockquote");
    // The word is read from the spot: a phone selects none on a double-tap
    const hit = textAt(e);
    let word = "", nth = 0;
    if (block && hit && block.contains(hit.node)) {
      const text = hit.node.textContent ?? "";
      const [from, to] = wordAround(text, hit.offset);
      word = text.slice(from, to);
      const before = document.createRange();
      before.setStart(block, 0);
      before.setEnd(hit.node, from);
      if (word) nth = before.toString().split(word).length - 1;
    }
    openForEditing(sourceOffset(content, block?.textContent ?? "", word, nth) ?? 0);
  };

  /* ── Bold / italic / link ─────────────────────────────────────
     MDEditor binds these to its textarea alone, and its toolbar buttons act
     on that textarea's LAST selection — so a phrase picked out in the
     preview half gets marked up somewhere else entirely, which is what
     "bold doesn't work" turns out to be. Ours runs from the editor as a
     whole, maps a preview selection back to the source when it can name it
     unambiguously, and leaves the text alone rather than marking the wrong
     words. execCommand keeps the native undo stack intact. */
  const applyWrap = (textarea: HTMLTextAreaElement, marker: string) => {
    const val = textarea.value;
    let start = textarea.selectionStart;
    let end = textarea.selectionEnd;

    // Selection made in the rendered half: find that text in the source
    const domSel = window.getSelection();
    const inPreview = domSel && domSel.rangeCount > 0 && !domSel.isCollapsed &&
      editorRef.current?.querySelector(".w-md-editor-preview")?.contains(domSel.anchorNode);
    if (inPreview) {
      const picked = domSel!.toString();
      const first = val.indexOf(picked);
      if (first < 0 || val.indexOf(picked, first + 1) >= 0) return; // absent or ambiguous
      start = first;
      end = first + picked.length;
    } else if (start === end) {
      // No selection: take the word under the caret, else just drop markers
      const left = val.slice(0, start).search(/[^\s]*$/);
      const right = start + (val.slice(start).match(/^[^\s]*/)?.[0].length ?? 0);
      start = left; end = right;
    }

    const selected = val.slice(start, end);
    const wrapped = selected.startsWith(marker) && selected.endsWith(marker) && selected.length > marker.length * 2;
    const next = wrapped ? selected.slice(marker.length, -marker.length) : `${marker}${selected}${marker}`;

    textarea.focus();
    textarea.setSelectionRange(start, end);
    if (!document.execCommand("insertText", false, next)) {
      handleChange(val.slice(0, start) + next + val.slice(end));
    }
    const inner = wrapped ? start : start + marker.length;
    setTimeout(() => textarea.setSelectionRange(inner, inner + (wrapped ? next.length : selected.length)), 0);
  };

  // Handle bullet continuation, empty-bullet exit, and tab indent
  // Attached via useEffect in capture phase so it fires before MDEditor's own handlers
  const handleEditorKeyDownRef = useRef<(e: KeyboardEvent) => void>(() => {});
  handleEditorKeyDownRef.current = (e: KeyboardEvent) => {
    const textarea = editorRef.current?.querySelector("textarea");
    if (!textarea) return;

    if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === "b" || e.key === "i")) {
      e.preventDefault();
      e.stopPropagation();
      applyWrap(textarea, e.key === "b" ? "**" : "*");
      requestAnimationFrame(keepCaretVisible);
      return;
    }

    if (document.activeElement !== textarea) return;

    const val = textarea.value;
    const cursor = textarea.selectionStart;
    const selEnd = textarea.selectionEnd;
    const lineStart = val.lastIndexOf("\n", cursor - 1) + 1;
    const line = val.slice(lineStart, val.indexOf("\n", cursor) === -1 ? undefined : val.indexOf("\n", cursor));

    // Tab: indent current line with a tab character (matches Obsidian behavior)
    if (e.key === "Tab") {
      e.preventDefault();
      if (e.shiftKey) {
        // Outdent: remove one leading tab or up to 4 leading spaces
        const match = line.match(/^(\t| {1,4})/);
        if (match) {
          const remove = match[1].length;
          const newVal = val.slice(0, lineStart) + line.slice(remove) + val.slice(lineStart + line.length);
          handleChange(newVal);
          setTimeout(() => {
            textarea.focus();
            textarea.setSelectionRange(Math.max(lineStart, cursor - remove), Math.max(lineStart, selEnd - remove));
          }, 0);
        }
      } else {
        // Indent: add tab at line start
        const newVal = val.slice(0, lineStart) + "\t" + val.slice(lineStart);
        handleChange(newVal);
        setTimeout(() => {
          textarea.focus();
          textarea.setSelectionRange(cursor + 1, selEnd + 1);
        }, 0);
      }
      return;
    }

    // Enter: bullet continuation / exit
    if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
      const bulletMatch = line.match(/^(\s*)([-*+]|\d+\.)\s/);
      if (bulletMatch) {
        const [fullPrefix, indent, marker] = bulletMatch;
        const textAfterBullet = line.slice(fullPrefix.length);

        // Empty bullet line → remove bullet and exit list
        if (textAfterBullet.trim() === "") {
          e.preventDefault();
          const newVal = val.slice(0, lineStart) + "\n" + val.slice(lineStart + line.length);
          handleChange(newVal);
          setTimeout(() => {
            textarea.focus();
            textarea.setSelectionRange(lineStart + 1, lineStart + 1);
          }, 0);
          return;
        }

        // Non-empty bullet → continue with same marker
        e.preventDefault();
        const nextMarker = /^\d+\./.test(marker)
          ? `${parseInt(marker) + 1}.`
          : marker;
        const insert = `\n${indent}${nextMarker} `;
        const newVal = val.slice(0, cursor) + insert + val.slice(selEnd);
        handleChange(newVal);
        const newCursor = cursor + insert.length;
        setTimeout(() => {
          textarea.focus();
          textarea.setSelectionRange(newCursor, newCursor);
        }, 0);
        return;
      }
    }
  };

  // Capture phase, so it fires before MDEditor's own handlers. On the
  // document rather than the editor because a selection made in the preview
  // half leaves focus on <body> — the keystroke would never reach the
  // editor's own listener, which is half of why ⌘B looked dead. Gated on the
  // editor holding the focus or the selection, so it stays out of the way
  // everywhere else.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const el = editorRef.current;
      if (!el) return;
      const sel = window.getSelection();
      const mine = el.contains(document.activeElement) ||
        (!!sel && sel.rangeCount > 0 && el.contains(sel.anchorNode));
      if (!mine) return;
      handleEditorKeyDownRef.current(e);
    };
    document.addEventListener("keydown", handler, true);
    return () => document.removeEventListener("keydown", handler, true);
  }, [loading]); // re-attach after loading completes (textarea mounts)

  // Moves that don't change the text — arrow keys, clicking into the note —
  // get no content effect, so chase on those too.
  useEffect(() => {
    const el = editorRef.current;
    if (!el) return;
    const chase = () => requestAnimationFrame(keepCaretVisible);
    const startCompose = () => { composingRef.current = true; };
    const endCompose = () => { composingRef.current = false; chase(); };
    el.addEventListener("keyup", chase);
    el.addEventListener("click", chase);
    el.addEventListener("focusin", chase);
    el.addEventListener("compositionstart", startCompose);
    el.addEventListener("compositionend", endCompose);
    return () => {
      el.removeEventListener("keyup", chase);
      el.removeEventListener("click", chase);
      el.removeEventListener("focusin", chase);
      el.removeEventListener("compositionstart", startCompose);
      el.removeEventListener("compositionend", endCompose);
    };
  }, [keepCaretVisible, loading]);

  // Custom preview: render wiki links in paragraphs and list items
  const previewOptions = {
    components: {
      p: ({ children, ...props }: React.HTMLAttributes<HTMLParagraphElement>) => {
        return <p {...props}>{processWikiLinks(children)}</p>;
      },
      li: ({ children, ...props }: React.HTMLAttributes<HTMLLIElement>) => {
        return <li {...props}>{processWikiLinks(children)}</li>;
      },
    },
  };

  function processWikiLinks(children: React.ReactNode): React.ReactNode {
    if (typeof children === "string") {
      return renderWikiLinksInText(children);
    }
    if (Array.isArray(children)) {
      return children.map((child, i) => {
        if (typeof child === "string") return <React.Fragment key={i}>{renderWikiLinksInText(child)}</React.Fragment>;
        return child;
      });
    }
    return children;
  }

  function renderWikiLinksInText(text: string): React.ReactNode {
    const parts: React.ReactNode[] = [];
    let lastIdx = 0;
    const re = new RegExp(WIKI_LINK_RE);
    let match: RegExpExecArray | null;
    while ((match = re.exec(text)) !== null) {
      if (match.index > lastIdx) parts.push(text.slice(lastIdx, match.index));
      const name = match[1].trim();
      const display = match[2]?.trim() || name;
      parts.push(
        <a
          key={match.index}
          href="#"
          data-wiki-link={name}
          className="inline-flex items-center gap-0.5 px-1.5 py-0 bg-theme-active text-theme-active rounded text-xs font-medium hover:bg-theme-active transition-colors cursor-pointer"
        >
          {display}
        </a>
      );
      lastIdx = re.lastIndex;
    }
    if (lastIdx < text.length) parts.push(text.slice(lastIdx));
    if (parts.length === 0) return text;
    return <>{parts}</>;
  }

  // Breadcrumb from path
  const pathParts = currentPath.replace(/\.md$/, "").split("/");

  return (
    <div
      className={embedded ? "flex justify-center" : "fixed inset-0 z-50 flex items-stretch justify-center bg-[var(--overlay)]"}
      onClick={embedded ? undefined : onClose}
    >
      <div
        ref={cardRef}
        className={embedded
          ? "w-full max-w-4xl rounded-xl shadow border flex flex-col overflow-hidden note-editor-box"
          : "w-full max-w-4xl m-4 rounded-xl shadow-2xl flex flex-col overflow-hidden"}
        style={{ backgroundColor: "var(--card)", borderColor: "var(--card-border)", color: "var(--text)" }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center gap-2 px-4 py-2 border-b"
          style={{ backgroundColor: "var(--bg-secondary)", borderColor: "var(--border-strong)" }}>
          {/* Nav buttons */}
          <button onClick={goBack} disabled={!canGoBack}
            className="text-sm px-1.5 py-0.5 rounded"
            style={{ color: canGoBack ? "var(--text-secondary)" : "var(--text-muted)" }}
            title="Back">&larr;</button>
          <button onClick={goForward} disabled={!canGoForward}
            className="text-sm px-1.5 py-0.5 rounded"
            style={{ color: canGoForward ? "var(--text-secondary)" : "var(--text-muted)" }}
            title="Forward">&rarr;</button>

          {/* Breadcrumbs */}
          <div className="flex items-center gap-1 text-xs flex-1 min-w-0 overflow-hidden"
            style={{ color: "var(--text-tertiary)" }}>
            {pathParts.map((part, i) => {
              const isLast = i === pathParts.length - 1;
              // Folder segments open that folder in the host's vault panel —
              // the note's own name isn't a place, so it stays plain text
              const folder = pathParts.slice(0, i + 1).join("/");
              return (
                <React.Fragment key={i}>
                  {i > 0 && <span style={{ color: "var(--text-muted)" }}>/</span>}
                  {isLast || !onOpenFolder ? (
                    <span className={isLast ? "font-medium truncate" : "truncate"}
                      style={isLast ? { color: "var(--text)" } : undefined}>{part}</span>
                  ) : (
                    <button onClick={() => onOpenFolder(folder)} title={`Show ${folder} in the vault panel`}
                      className="truncate hover:text-theme-active hover:underline transition-colors">
                      {part}
                    </button>
                  )}
                </React.Fragment>
              );
            })}
          </div>

          {/* Status */}
          <div className="flex items-center gap-2 shrink-0">
            {openAPs.length > 0 && (
              <button onClick={() => (showAPs ? setShowAPs(false) : openAPPanel())}
                className="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] bg-[var(--amber-bg)] text-[var(--amber-text)] hover:bg-[var(--amber-bg)] border border-[var(--amber-border)] transition-colors"
                title="Open action points — harvest them into the bucket">
                <span>{openAPs.length} AP{openAPs.length !== 1 ? "s" : ""}</span>
              </button>
            )}
            {narrow && (
              <button onClick={() => setMobilePreview((p) => !p)}
                className={`px-1.5 py-0.5 rounded text-[10px] font-medium border transition-colors ${
                  mobilePreview ? "bg-theme-active text-theme-active border-[var(--accent)]/40" : ""
                }`}
                title={mobilePreview ? "Back to editing" : "Preview the rendered note"}>
                {mobilePreview ? <span className="inline-flex items-center gap-1"><Icon name="edit" size={12} />Edit</span> : "Preview"}
              </button>
            )}
            {saving && <span className="text-[10px] text-theme-secondary">Saving…</span>}
            {hasUnsaved && !saving && <span className="text-[10px] text-theme-secondary">Unsaved</span>}
            {!hasUnsaved && !saving && !loading && (
              <span className="inline-flex items-center gap-1 text-[10px] text-theme-secondary">
                <Icon name="saved" size={12} style={{ color: "var(--accent)" }} />Saved
              </span>
            )}
            <a href={obsidianUri(currentPath)} className="inline-flex items-center gap-1 text-[10px] hover:underline"
              style={{ color: "var(--link)" }} title="Open in Obsidian">
              Obsidian <Icon name="external-link" size={12} />
            </a>
            <button onClick={onClose} className="text-lg leading-none"
              style={{ color: "var(--text-tertiary)" }}><Icon name="close" size={14} /></button>
          </div>
        </div>

        {/* Action-point harvest panel */}
        {showAPs && openAPs.length > 0 && (
          <div className="px-4 py-2 border-b border-[var(--amber-border)] bg-[var(--amber-bg)]/60 max-h-52 overflow-y-auto">
            <div className="flex items-center gap-2 text-[10px] text-[var(--amber-text)]/70 pb-1">
              <span className="flex-1">{apSelected.size} of {openAPs.length} picked</span>
              <button onClick={() => setApSelected(new Set(openAPs.map((a) => a.line)))}
                className="hover:underline">All</button>
              <button onClick={() => { setApSelected(new Set()); setApConfirmDrop(false); }}
                className="hover:underline">None</button>
            </div>
            {[...new Set(openAPs.map((a) => a.section))].map((sec) => (
              <div key={sec || "(top)"} className="mb-1">
                {sec && <div className="text-[10px] font-medium text-[var(--amber-text)]/70 mb-0.5">{sec}</div>}
                {openAPs.filter((a) => a.section === sec).map((a) => (
                  <label key={a.line} className="flex items-start gap-1.5 py-0.5 px-1 rounded hover:bg-[var(--amber-bg)]/60 cursor-pointer">
                    <input type="checkbox" checked={apSelected.has(a.line)}
                      onChange={() => setApSelected((prev) => {
                        const next = new Set(prev);
                        if (next.has(a.line)) next.delete(a.line); else next.add(a.line);
                        return next;
                      })}
                      className="mt-0.5 accent-[var(--amber-text)]" />
                    <span className="text-[11px] text-theme leading-snug">{a.text}</span>
                  </label>
                ))}
              </div>
            ))}
            <div className="flex items-center gap-2 pt-1">
              <button onClick={harvestAPs} disabled={apBusy || apSelected.size === 0}
                className="px-2 py-1 rounded text-[11px] font-medium bg-[var(--amber-text)] text-[var(--bg)] hover:opacity-90 disabled:opacity-40 transition-colors">
                {apBusy ? "Adding..." : `→ Add ${apSelected.size} to bucket`}
              </button>
              <button
                onClick={() => (apConfirmDrop ? dropAPs() : setApConfirmDrop(true))}
                onBlur={() => setApConfirmDrop(false)}
                disabled={apBusy || apSelected.size === 0}
                title="Not current any more — mark them AP ✗ in the note so they stop being offered"
                className={`px-2 py-1 rounded text-[11px] font-medium border transition-colors disabled:opacity-40 ${
                  apConfirmDrop
                    ? "bg-[var(--red-text)] text-[var(--bg)] border-[var(--red-text)]"
                    : "border-[var(--amber-border)] text-[var(--amber-text)]/80 hover:bg-[var(--amber-bg)]"
                }`}>
                {apConfirmDrop ? `Drop ${apSelected.size}?` : "Not current"}
              </button>
              <span className="text-[9px] text-[var(--amber-text)]/60">AP→ harvested · AP ✗ dropped</span>
            </div>
          </div>
        )}

        {/* Error */}
        {error && (
          <div className="px-4 py-1 bg-[var(--red-bg)] text-[var(--red-text)] text-xs flex items-center gap-2">
            <span>{error}</span>
          </div>
        )}

        {/* External-change conflict: compare and choose, nothing is lost */}
        {conflict && (() => {
          const rows = lineDiff(content, conflict.disk);
          return (
            <div className="px-4 py-2 bg-[var(--amber-bg)] border-y border-[var(--amber-border)] space-y-2">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-xs font-semibold text-[var(--amber-text)]">
                  ⚠ This note changed on disk while you were editing.
                </span>
                <span className="text-[10px] text-[var(--amber-text)]">
                  <span className="px-1 rounded bg-theme-active text-theme-active">green = only in your version</span>{" "}
                  <span className="px-1 rounded bg-[var(--red-bg)] text-[var(--red-text)]">red = only on disk</span>
                </span>
              </div>
              {rows ? (
                <div className="max-h-56 overflow-auto rounded border border-[var(--amber-border)] bg-card font-mono text-[11px] leading-snug">
                  {rows.map((r, i) => (
                    <div key={i} className={`px-2 whitespace-pre-wrap ${
                      r.type === "mine" ? "bg-theme-active text-theme-active" :
                      r.type === "disk" ? "bg-[var(--red-bg)] text-[var(--red-text)] line-through decoration-[var(--red-text)]" : "text-theme-secondary"
                    }`}>
                      {r.type === "mine" ? "+ " : r.type === "disk" ? "− " : "  "}{r.text || " "}
                    </div>
                  ))}
                </div>
              ) : (
                <div className="max-h-56 overflow-auto rounded border border-[var(--amber-border)] bg-card p-2 text-[11px] font-mono whitespace-pre-wrap text-theme-secondary">
                  {conflict.disk}
                </div>
              )}
              <div className="flex items-center gap-2">
                <button onClick={resolveKeepMine}
                  className="px-2.5 py-1 rounded bg-[var(--accent)] text-on-accent text-[11px] font-medium hover:opacity-90">
                  Keep mine
                </button>
                <button onClick={resolveTakeDisk}
                  className="px-2.5 py-1 rounded bg-card border border-[var(--amber-border)] text-[var(--amber-text)] text-[11px] font-medium hover:bg-[var(--amber-bg)]">
                  Take disk version
                </button>
                <button onClick={resolveKeepBoth}
                  className="px-2.5 py-1 rounded bg-card border border-[var(--amber-border)] text-[var(--amber-text)] text-[11px] font-medium hover:bg-[var(--amber-bg)]">
                  Keep both
                </button>
                <span className="text-[10px] text-[var(--amber-text)]">Your text stays in the editor until you choose.</span>
              </div>
            </div>
          );
        })()}

        {/* Editor */}
        <div ref={editorRef} className="flex-1 overflow-hidden" onKeyUp={handleEditorKeyUp}
          /* No double-tap zoom, or a phone never reports the double-tap */
          style={{ touchAction: "manipulation" }}
          onDoubleClick={onEditorDoubleClick}>
          {loading ? (
            <div className="flex items-center justify-center h-full text-sm" style={{ color: "var(--text-tertiary)" }}>Loading...</div>
          ) : (
            <MDEditor
              key={editKey}
              value={content}
              onChange={handleChange}
              height="100%"
              preview={narrow ? (mobilePreview ? "preview" : "edit") : wideMode}
              hideToolbar={narrow && mobilePreview}
              previewOptions={previewOptions}
              visibleDragbar={false}
              commands={TOOLBAR}
              extraCommands={TOOLBAR_EXTRA}
            />
          )}
        </div>

        {/* Wiki autocomplete overlay */}
        {showWiki && (
          <WikiSuggestions query={wikiQuery} position={wikiPos} onSelect={handleWikiSelect} />
        )}
      </div>
    </div>
  );
}
