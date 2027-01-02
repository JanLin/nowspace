import React, { useState, useEffect, useRef, useCallback, useSyncExternalStore } from "react";
import MDEditor from "@uiw/react-md-editor";
import { api, NOTE_MERGED_EVENT, sendNotes, SYNCED_EVENT } from "../api";
import { findOpenAPs, markHarvested, markDropped, defaultSections, canonicalGroup, type FoundAP } from "../actionPoints";
import { caretOffsetTop, zoomOf } from "../caretView";
import { keepNote, noteEdit, showsNote, offlineStatus, onOfflineStatus, type NoteKey } from "../offline";
import { Icon, Disclosure } from "./Icon";

const VAULT_NAME = "Home";
const WIKI_LINK_RE = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;

function obsidianUri(path: string): string {
  return `obsidian://open?vault=${encodeURIComponent(VAULT_NAME)}&file=${encodeURIComponent(path.replace(/\.md$/, ""))}`;
}


/* ── Wiki link click handler (for MDEditor.Markdown output) ── */

function WikiLinkHandler({ onOpenNote }: { onOpenNote?: (path: string, name: string) => void }) {
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      const link = (e.target as HTMLElement).closest("a.wiki-link") as HTMLAnchorElement | null;
      if (!link) return;
      e.preventDefault();
      e.stopPropagation();
      const href = link.getAttribute("href") || "";
      // "[[Customer X#2026-11-11 14:05]]" points at an entry inside the
      // note; the file to open is still the part before the #.
      const name = decodeURIComponent(href.replace("#wiki:", "")).split("#")[0].trim();
      if (!name) return;
      const open = (path: string, nm: string) => {
        if (onOpenNote) onOpenNote(path, nm);
        else window.open(obsidianUri(path), "_blank");
      };
      // Exact basename resolution first (Obsidian-style), then fuzzy as a fallback.
      api.vaultResolve(name).then((r) => {
        if (r.path) { open(r.path, r.name); return; }
        return api.vaultSearch(name, 1).then((res) => {
          if (res.results.length > 0) open(res.results[0].path, res.results[0].name);
        });
      });
    };
    document.addEventListener("click", handler);
    return () => document.removeEventListener("click", handler);
  }, [onOpenNote]);
  return null;
}


const SIZES_ITSELF = typeof CSS !== "undefined" && CSS.supports("field-sizing", "content");

/* ── Scratchpad ───────────────────────────────────────────── */

interface ScratchpadProps {
  dayName: string;
  weekOffset: number;
  readOnly?: boolean;
  onOpenNote?: (path: string, name: string) => void;
  insertRef: React.MutableRefObject<((text: string) => void) | null>;
  //: Move the text under selection into a vault note. Given the note, it
  //: files the text there and leaves a link in its place.
  moveRef: React.MutableRefObject<((path: string, name: string) => Promise<void>) | null>;
}

function Scratchpad({ dayName, weekOffset, readOnly: locked, onOpenNote, insertRef, moveRef }: ScratchpadProps) {
  // The text lives in the textarea and in textRef. This copy is for the
  // preview and for opening the editor: a long note put through React on
  // every keystroke is what makes typing in it lag.
  const [content, setContent] = useState("");
  const textRef = useRef("");
  /** Where it is kept on this device. None for a past week. */
  const keyRef = useRef<NoteKey | undefined>(undefined);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  /** Why what is on screen is not safe. */
  const [problem, setProblem] = useState("");
  const [missing, setMissing] = useState(false);
  // Written over a note that couldn't be read, a few words would replace it
  const [unread, setUnread] = useState(false);
  const readOnly = locked || unread;
  const { offline, error: syncError } = useSyncExternalStore(onOfflineStatus, offlineStatus);
  const [focused, setFocused] = useState(false);
  const [loading, setLoading] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** The last range the user had selected, kept across the blur.
   *
   *  Reaching for the vault sidebar takes the focus away and swaps the
   *  textarea for the preview, so by the time anything out there is
   *  pressed the selection is gone from the DOM. The intent isn't — it is
   *  the whole reason the sidebar was opened — so it is remembered here. */
  const selRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });

  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const show = (text: string) => { textRef.current = text; setContent(text); };
  const fetchNotes = useCallback(async (first = false) => {
    if (first) setLoading(true);
    try {
      const res = await api.openNotes(dayName, weekOffset);
      if (!alive.current) return;
      if (!first && (focusedRef.current || dirtyRef.current)) { stale.current = true; return; }
      keyRef.current = res.key;
      show(res.content);
      if (res.key) showsNote(res.key, res.content);
      setDirty(!!res.key && noteEdit(res.key) !== null);
      setMissing(!!res.missing);
      if (first) return;
      setUnread(false);
      setProblem("");
    } catch {
      // What is on screen stays: an answer that didn't come says nothing
      // about the note
      if (alive.current && first) {
        setUnread(true);
        setProblem("These notes couldn't be read. They need a connection.");
      }
    } finally {
      if (alive.current) setLoading(false);
    }
  }, [dayName, weekOffset]);

  useEffect(() => { fetchNotes(true); }, [fetchNotes]);

  const focusedRef = useRef(false);
  focusedRef.current = focused;
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;

  // The week file changed somewhere else (another device via Syncthing), or
  // a save was merged with what was written there — refresh the scratchpad
  // too, but never while the user is editing or has unsaved text here.
  const stale = useRef(false);
  useEffect(() => {
    const onExternal = () => {
      if (focusedRef.current || dirtyRef.current) stale.current = true;
      else fetchNotes();
    };
    const onMerged = (e: Event) => { if ((e as CustomEvent).detail?.key === keyRef.current) onExternal(); };
    window.addEventListener("week-external-reload", onExternal);
    window.addEventListener(NOTE_MERGED_EVENT, onMerged);
    window.addEventListener(SYNCED_EVENT, onExternal);  // what couldn't be read offline
    return () => {
      window.removeEventListener("week-external-reload", onExternal);
      window.removeEventListener(NOTE_MERGED_EVENT, onMerged);
      window.removeEventListener(SYNCED_EVENT, onExternal);
    };
  }, [fetchNotes]);
  useEffect(() => {
    if (!stale.current || focused || dirty) return;
    stale.current = false;
    fetchNotes();
  }, [focused, dirty, fetchNotes]);

  // Edits that waited on this device have gone in, from here or by the sync
  // that follows a reconnect
  useEffect(() => onOfflineStatus(() => {
    if (keyRef.current && !noteEdit(keyRef.current)) setDirty(false);
  }), []);

  const save = useCallback(async () => {
    clearTimeout(debounceRef.current);
    if (readOnly || !dirtyRef.current) return;
    const text = textRef.current;
    setSaving(true);
    try {
      if (keyRef.current) {
        if (offlineStatus().offline) return;  // kept here, and sent on reconnect
        await sendNotes();
      } else {
        // A past week is read only until the owner unlocks it in the week
        // view; `readOnly` is already the answer to that, so reaching this
        // line on a negative offset means the unlock happened and the write
        // must say so.
        await api.putNotes(dayName, text, weekOffset, weekOffset < 0);
        if (textRef.current === text) { dirtyRef.current = false; setDirty(false); }
        setProblem("");
      }
      window.dispatchEvent(new CustomEvent("notes-saved"));
      // Typed while it was on its way
      if (keyRef.current && noteEdit(keyRef.current)) debounceRef.current = setTimeout(() => saveRef.current(), 1500);
    } catch (e) {
      if (!keyRef.current) setProblem(`Not saved. ${e instanceof Error ? e.message : ""}`);
      if (alive.current) debounceRef.current = setTimeout(() => saveRef.current(), 10000);
    } finally { setSaving(false); }
  }, [dayName, weekOffset, readOnly]);

  const saveRef = useRef(save);
  saveRef.current = save;

  /** The text is now this. Kept on this device before anything else happens,
   *  so that closing the app, or losing the connection, costs nothing. */
  const commit = (text: string) => {
    textRef.current = text;
    dirtyRef.current = true;
    setDirty(true);
    if (keyRef.current) {
      try { keepNote(keyRef.current, text); setProblem(""); }
      catch {
        setProblem("Not saved: this device has no room left for it. Copy the text, or reconnect before you close the app.");
      }
    }
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(save, 1500);
  };
  // Another day, or the panel closed: no reason to wait any longer
  useEffect(() => () => { void saveRef.current(); }, []);

  // On phones the floating corner buttons and bottom bar overlap the text
  // being typed — broadcast editing state so WeekPlan can hide them there
  useEffect(() => {
    window.dispatchEvent(new CustomEvent("notes-editing", { detail: { active: focused } }));
    return () => {
      if (focused) window.dispatchEvent(new CustomEvent("notes-editing", { detail: { active: false } }));
    };
  }, [focused]);

  // Chasing the CARET, not the box: the textarea is min-h-45vh and never
  // scrolls internally, so on a fresh note the caret is on line 1 while the
  // box hangs far below the fold — measuring the box is what used to hide
  // the first line. caretOffsetTop (caretView) does the measuring.
  // Latest chase, for listeners registered before it is defined
  const keepCaretVisibleRef = useRef<(() => void) | null>(null);

  // Fit the panel between its own top and whatever the keyboard leaves
  // visible. The CSS max-height can only guess with a fixed 260px of chrome;
  // measuring is exact, which matters because the caret chase keeps the caret
  // inside this box — a box overhanging the keyboard means a caret under it.
  // Phones only, and only while editing; blur puts the CSS back in charge.
  // The panel's height and position belong to WeekPlan now: it owns that
  // element and refits it on every viewport change. Two components setting
  // geometry on one box is what let an Android keyboard land the note
  // somewhere different each time. What stays here is the caret chase,
  // which is about the textarea's own scrolling.
  // Keep the CARET visible — never the box. Scroll the panel (and, if the
  // keyboard still covers it, the page) only when the caret is actually
  // outside the visible band, and scroll back up when it's above it.
  const keepCaretVisible = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    const zoom = zoomOf(ta);  // scrollTop counts in layout pixels, the rest in the screen's
    const lineHeight = (parseFloat(getComputedStyle(ta).lineHeight) || 18) * zoom;
    // Two lines of room under the caret, not a few pixels: scrolled to
    // exactly the last visible row, the line you're typing reads as being
    // off the bottom — and a phone keyboard's overlap eats that row first.
    const pad = Math.round(Math.max(lineHeight * 2, (statusRef.current?.offsetHeight ?? 0) * zoom + 8));
    const caretTop = () => ta.getBoundingClientRect().top + caretOffsetTop(ta);
    const panel = document.getElementById("day-notes-panel");
    if (panel) {
      const r = panel.getBoundingClientRect();
      const top = caretTop();
      if (top + lineHeight + pad > r.bottom) panel.scrollTop += (top + lineHeight + pad - r.bottom) / zoom;
      else if (top - 8 < r.top) panel.scrollTop -= (r.top - top + 8) / zoom;
    }
    // visualViewport excludes the on-screen keyboard; re-measure because the
    // panel scroll above has already moved the box
    const vv = window.visualViewport;
    const visibleBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
    let below = caretTop() + lineHeight + pad - visibleBottom;
    if (below <= 0) return;
    // Still under the keyboard: scroll the PAGE container, which slides the
    // whole panel up. The document itself can't scroll (the shell is exactly
    // one dynamic viewport tall, which is what stops the toolbars drifting),
    // so main is the only lever — and it works whether or not the browser
    // shrinks the layout viewport for the keyboard.
    const main = ta.closest("main");
    if (main) {
      const room = main.scrollHeight - main.clientHeight - main.scrollTop;
      if (room > 0) main.scrollTop += Math.min(below / zoom, room);
      below = caretTop() + lineHeight + pad - visibleBottom;
    }
    if (below > 0) window.scrollBy({ top: below }); // last resort, if it can
  };
  keepCaretVisibleRef.current = keepCaretVisible;

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    commit(e.target.value);
    fitText();
  };

  const handleBlur = () => {
    // Keep the panel where it was across the editor→preview swap
    const panel = document.getElementById("day-notes-panel");
    if (panel) panel.style.maxHeight = ""; // measured fit was for editing only
    const scroll = panel?.scrollTop ?? 0;
    setContent(textRef.current);
    setFocused(false);
    void save();
    requestAnimationFrame(() => { if (panel) panel.scrollTop = scroll; });
  };

  /** Remember what is selected, and say so.
   *
   *  The sidebar only offers to file text away when there is text to file,
   *  so it has to be told. An event rather than a callback: the sidebar is
   *  a sheet in another component's layout, and the day's notes already
   *  talk to it this way. */
  const noteSelection = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    const { selectionStart: start, selectionEnd: end } = ta;
    if (end > start) selRef.current = { start, end };
    window.dispatchEvent(new CustomEvent("scratchpad-selection", {
      detail: { chars: end - start, text: ta.value.slice(start, end) },
    }));
  };

  /** File the selected text into a vault note and leave a link behind.
   *
   *  The notepad is where things get written down in a hurry; it is not
   *  where they live. Moving a piece of it into the note it belongs to
   *  should cost one press, and leave the day's notes still saying that
   *  the call happened and where to read it. */
  moveRef.current = async (path: string, name: string) => {
    // textRef, not the textarea: once the sidebar takes the focus the
    // panel has swapped to its preview and there is no textarea.
    const ta = textareaRef.current;
    const source = textRef.current;
    const { start, end } = selRef.current;
    const text = source.slice(start, end).trim();
    if (!text) throw new Error("nothing selected");

    const now = new Date();
    const stamp = `${now.toISOString().slice(0, 10)} ${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    await api.logToNote(path, text, stamp);

    // Only once the note has it: a failed write must not take the text out
    // of the one place it still exists.
    //
    // A plain link, not one anchored at the entry's heading: newest first
    // means what was just filed is the first thing in the note, so the
    // anchor would point at the top of the page it already opens on — and
    // "[[Customer X#2026-11-11 14:05|Customer X]]" is a lot of punctuation
    // to leave sitting in a notepad.
    const link = `[[${name.replace(/\.md$/, "")}]]`;
    const next = source.slice(0, start) + link + source.slice(end);
    if (ta) ta.value = next;
    setContent(next);
    commit(next);
    selRef.current = { start: start + link.length, end: start + link.length };
    window.dispatchEvent(new CustomEvent("scratchpad-selection", { detail: { chars: 0, text: "" } }));
    await save();
  };

  // Expose insertAtCursor
  insertRef.current = (text: string) => {
    const ta = textareaRef.current;
    const content = textRef.current;
    if (ta && focused) {
      const pos = ta.selectionStart;
      const before = content.slice(0, pos);
      const after = content.slice(pos);
      const sep = before.length > 0 && !before.endsWith("\n") && !before.endsWith(" ") ? " " : "";
      const newContent = before + sep + text + after;
      ta.value = newContent; // uncontrolled — the DOM owns the text
      commit(newContent);
      fitText();
      // Restore cursor after text
      requestAnimationFrame(() => {
        const newPos = pos + sep.length + text.length;
        ta.selectionStart = ta.selectionEnd = newPos;
        ta.focus();
      });
    } else {
      // Append on new line
      const sep = content.length > 0 && !content.endsWith("\n") ? "\n" : "";
      const newContent = content + sep + text;
      setContent(newContent);
      commit(newContent);
    }
  };

  // Grow the textarea with its text, then put the caret in view (any earlier
  // and the resize undoes it). Where the browser can size it by itself
  // (field-sizing, in the stylesheet) there is nothing to measure. Elsewhere
  // the height:auto collapse momentarily shrinks the panel's scrollbox and
  // the browser clamps its scrollTop, so that is put back.
  const fitText = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    if (!SIZES_ITSELF) {
      const panel = document.getElementById("day-notes-panel");
      const keep = panel ? panel.scrollTop : 0;
      ta.style.height = "auto";
      ta.style.height = Math.max(80, ta.scrollHeight) + "px";
      if (panel) panel.scrollTop = keep;
    }
    keepCaretVisible();
  };
  useEffect(() => { if (focused) fitText(); }, [content, focused]);

  // Entering edit mode: place the caret where the user tapped and keep the
  // panel's scroll position. Runs after the preview→textarea swap commits
  // (and after the auto-grow effect above, so the height is final — setting
  // scrollTop earlier gets clamped while the textarea is still short).
  const pendingEditRef = useRef<{ caret: number | null; scroll: number } | null>(null);
  useEffect(() => {
    if (!focused || !pendingEditRef.current) return;
    const { caret, scroll } = pendingEditRef.current;
    pendingEditRef.current = null;
    const ta = textareaRef.current;
    const panel = document.getElementById("day-notes-panel");
    ta?.focus({ preventScroll: true });
    if (ta && caret !== null) ta.setSelectionRange(caret, caret);
    if (panel) panel.scrollTop = scroll;
    requestAnimationFrame(() => {
      if (panel) panel.scrollTop = scroll;
      // Then make room on phones and put the caret in view — after the
      // restore, or this would be the thing that gets undone
      keepCaretVisible();
    });
  }, [focused]);

  if (loading) return <div className="text-[10px] text-theme-tertiary text-center py-4">Loading notes...</div>;

  return (
    <div
      className="relative"
      onDragOver={(e) => {
        if (!readOnly && e.dataTransfer.types.includes("vault-note-name")) e.preventDefault();
      }}
      onDrop={(e) => {
        if (readOnly) return;
        const name = e.dataTransfer.getData("vault-note-name");
        if (name) {
          e.preventDefault();
          insertRef.current?.(`[[${name}]]`);
        }
      }}
    >
      {missing && (
        <p className="mb-1 text-xs text-theme-tertiary">
          Offline. Earlier notes for this day aren't on this device. What you write here is added to them when you reconnect.
        </p>
      )}

      {focused ? (
        // Uncontrolled — see AutoFocusInput for the Samsung IME rationale:
        // React writing `value` back per keystroke desyncs the composition
        // and swallows backspaces. State mirrors the DOM via onChange; the
        // key remounts with fresh content when the day changes.
        <textarea
          key={`notes-${dayName}-${weekOffset}`}
          ref={textareaRef}
          defaultValue={content}
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          onChange={handleChange}
          onSelect={noteSelection}
          onMouseUp={noteSelection}
          onKeyUp={noteSelection}
          onFocus={() => { setFocused(true); keepCaretVisible(); }}
          onBlur={handleBlur}
          readOnly={readOnly}
          placeholder="Add notes..."
          className="w-full text-sm leading-[21px] px-2 py-2 border rounded-lg outline-none focus:ring-1 focus:ring-[var(--accent)] resize-none min-h-[45vh] [field-sizing:content]"
          style={{ height: "auto", backgroundColor: "var(--bg)", color: "var(--text)",
                   borderColor: "var(--border-strong)" }}
        />
      ) : (
        <div
          onClick={(e) => {
            // Archive weeks render the same preview so links stay clickable,
            // but tapping the text must never open the editor.
            if (readOnly) return;
            // Don't enter edit mode when clicking a wiki link
            if ((e.target as HTMLElement).closest("a.wiki-link")) return;
            // Map the tapped point to a source position so the caret lands
            // where the user aimed: read the rendered text around the tap
            // and find that snippet in the raw content
            let caretPos: number | null = null;
            const doc = document as Document & {
              caretRangeFromPoint?: (x: number, y: number) => Range | null;
              caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
            };
            let node: Node | null = null; let off = 0;
            if (doc.caretRangeFromPoint) {
              const r = doc.caretRangeFromPoint(e.clientX, e.clientY);
              if (r) { node = r.startContainer; off = r.startOffset; }
            } else if (doc.caretPositionFromPoint) {
              const p = doc.caretPositionFromPoint(e.clientX, e.clientY);
              if (p) { node = p.offsetNode; off = p.offset; }
            }
            if (node?.nodeType === Node.TEXT_NODE) {
              const txt = node.textContent || "";
              const before = txt.slice(Math.max(0, off - 24), off);
              const after = txt.slice(off, off + 24);
              if ((before + after).trim().length >= 6) {
                const hit = content.indexOf(before + after);
                if (hit >= 0) caretPos = hit + before.length;
                else if (after.trim().length >= 6) {
                  const h2 = content.indexOf(after);
                  if (h2 >= 0) caretPos = h2;
                }
              }
            }
            // Keep the panel where it was — entering edit used to jump to top
            const panel = (e.currentTarget as HTMLElement).closest("#day-notes-panel") as HTMLElement | null;
            pendingEditRef.current = { caret: caretPos, scroll: panel?.scrollTop ?? 0 };
            setFocused(true);
          }}
          style={{ backgroundColor: "var(--bg)", color: "var(--text)", borderColor: "var(--border-strong)" }}
          className={`w-full text-sm px-2 py-2 border rounded-lg min-h-[45vh] transition-colors scratchpad-preview ${
            readOnly ? "cursor-default" : "cursor-text hover:border-[var(--accent)]/40"
          }`}
        >
          {content ? (
            <>
              <MDEditor.Markdown
                source={content
                  .replace(WIKI_LINK_RE, (_match, name: string, display?: string) =>
                    `<a class="wiki-link" href="#wiki:${encodeURIComponent(name.trim())}">${(display || name).trim()}</a>`
                  )
                  // Single newlines are markdown hard breaks — typed lines stay lines
                  .replace(/([^\n])\n(?!\n)/g, "$1  \n")
                  // Preserve blank lines as visible gaps in preview
                  .replace(/\n\n/g, "\n\n&#8203;\n\n")
                }
                /* Size and leading come from the stylesheet, where they are
                   kept equal to the textarea's — an inline size here would
                   win over it and the text would change size the moment you
                   tapped into the note. */
                style={{ background: "transparent" }}
              />
              {/* Handle wiki link clicks */}
              <WikiLinkHandler onOpenNote={onOpenNote} />
            </>
          ) : (
            <span className="text-theme-disabled">Add notes...</span>
          )}
        </div>
      )}
      {/* Whether it is safe, and where. On this device is safe too: it says
          so, where it used to say "Unsaved" and mean it. At the bottom and
          always in view: that is where the writing is, and on a phone the top
          of a long note is behind the toolbar. */}
      {(focused || saving || dirty || problem) && (
        <div ref={statusRef} className="sticky bottom-0 z-10 min-h-5 text-right pointer-events-none">
          {problem ? (
            <p role="alert" className="px-2 py-1.5 rounded text-left text-xs bg-[var(--amber-bg)] text-[var(--amber-text)] border border-[var(--amber-border)]">
              {problem}
            </p>
          ) : (saving || dirty) && (
            <span className="px-1.5 py-0.5 rounded text-[10px] bg-theme-secondary text-theme-tertiary">
              {offline ? "On this device" : saving ? "Saving..." : syncError ? "On this device" : "Unsaved"}
            </span>
          )}
        </div>
      )}
    </div>
  );
}



/* ── Action-point harvest (quiet hint) ────────────────────── */

interface APFile { name: string; path: string; content: string; aps: FoundAP[]; group: string }

/* Mon-first, matching the week file and the day strip above the plan. */
const AP_DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const AP_DAY_SHORT = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

function APHarvest({ dayName, weekOffset, manualFile }: {
  dayName: string; weekOffset: number;
  manualFile: { path: string; name: string; ts: number } | null;
}) {
  const [files, setFiles] = useState<APFile[]>([]);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [expandedSections, setExpandedSections] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  // Dropping writes to the notes, so the button asks once before it does
  const [confirmDrop, setConfirmDrop] = useState(false);

  // Pre-select only the newest call's APs per file — long histories stay opt-in
  const applyDefaults = (found: APFile[]) => {
    const sel = new Set<string>();
    const expand = new Set<string>();
    found.forEach((f) => {
      const defaults = defaultSections(f.aps);
      f.aps.forEach((a) => {
        if (defaults.has(a.section)) {
          sel.add(`${f.path}|${a.line}`);
          expand.add(`${f.path}|${a.section}`);
        }
      });
    });
    setSelected(sel);
    setExpandedSections(expand);
  };

  const scanFile = async (name: string, path: string, refLinks: Record<string, string>): Promise<APFile | null> => {
    try {
      const note = await api.readNote(path);
      const aps = findOpenAPs(note.content);
      if (aps.length === 0) return null;
      const group = Object.entries(refLinks).find(([, folder]) => path.startsWith(folder))?.[0] || "";
      return { name, path, content: note.content, aps, group };
    } catch { return null; }
  };

  const scan = useCallback(async () => {
    try {
      const notes = await api.getNotes(dayName, weekOffset);
      const linkNames = [...new Set(
        [...(notes.content || "").matchAll(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g)].map((m) => m[1].trim())
      )];
      const refLinks = await api.referenceLinks().then((r) => r.links).catch(() => ({} as Record<string, string>));
      const found: APFile[] = [];
      for (const name of linkNames) {
        try {
          const res = await api.vaultSearch(name, 1);
          if (res.results.length === 0) continue;
          const f = await scanFile(name, res.results[0].path, refLinks);
          if (f) found.push(f);
        } catch { /* skip unreadable */ }
      }
      // A manually requested file joins the list (dedup by path)
      if (manualFile && !found.some((f) => f.path === manualFile.path)) {
        const f = await scanFile(manualFile.name, manualFile.path, refLinks);
        if (f) found.push(f);
      }
      setFiles(found);
      applyDefaults(found);
    } catch { setFiles([]); }
  }, [dayName, weekOffset, manualFile]);

  useEffect(() => {
    scan();
    window.addEventListener("notes-saved", scan);
    window.addEventListener("ap-rescan", scan);   // an undo put a marker back
    window.addEventListener("focus", scan);
    return () => {
      window.removeEventListener("notes-saved", scan);
      window.removeEventListener("ap-rescan", scan);
      window.removeEventListener("focus", scan);
    };
  }, [scan]);

  // A ⚡ click on a file opens the review directly
  useEffect(() => { if (manualFile) setOpen(true); }, [manualFile]);

  const total = files.reduce((n, f) => n + f.aps.length, 0);
  if (total === 0) return null;

  const toggle = (key: string) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const allKeys = () => files.flatMap((f) => f.aps.map((a) => `${f.path}|${a.line}`));
  const selectAll = () => {
    setSelected(new Set(allKeys()));
    setExpandedSections(new Set(files.flatMap((f) => f.aps.map((a) => `${f.path}|${a.section}`))));
  };
  const selectNone = () => { setSelected(new Set()); setConfirmDrop(false); };

  /** Straight onto a day of the week being viewed, skipping the bucket:
      a call that ends with "do that on Thursday" has already been decided,
      and routing it through the bucket only to schedule it back out is
      ceremony. The line is marked AP→ exactly as a harvest does, and the
      [[note]] travels with the task, so ticking it off still writes AP ✓
      back into the call. */
  const book = async (dayIdx: number) => {
    setBusy(true);
    try {
      const items: { text: string; group: string }[] = [];
      const notes: { path: string; lines: number[] }[] = [];
      for (const f of files) {
        const picked = f.aps.filter((a) => selected.has(`${f.path}|${a.line}`));
        if (picked.length === 0) continue;
        picked.forEach((a) => items.push({ text: `${a.text} [[${f.name}]]`, group: f.group }));
        const lines = picked.map((a) => a.line);
        await api.writeNote(f.path, markHarvested(f.content, lines));
        notes.push({ path: f.path, lines });
      }
      // One event for the lot: the week is one piece of state, and a
      // dispatch per task would have each start from the same snapshot.
      // The lines travel with it so the week's undo can put the AP→ back
      // to AP — undoing the day without the note would lose the action.
      if (items.length > 0) {
        window.dispatchEvent(new CustomEvent("ap-book-day", { detail: { dayIdx, items, notes } }));
      }
      setConfirmDrop(false);
      scan();
    } catch { /* leave the panel open to retry */ }
    setBusy(false);
  };

  /** Not current any more: mark the picked lines AP ✗ in their notes. No
      bucket task is created — this is the way to retire an action point
      that was never going to be done, so it stops being offered. */
  const dismiss = async () => {
    setBusy(true);
    try {
      for (const f of files) {
        const lines = f.aps.filter((a) => selected.has(`${f.path}|${a.line}`)).map((a) => a.line);
        if (lines.length === 0) continue;
        await api.writeNote(f.path, markDropped(f.content, lines));
      }
      setConfirmDrop(false);
      scan();
    } catch { /* leave the panel open to retry */ }
    setBusy(false);
  };

  const harvest = async () => {
    setBusy(true);
    try {
      const bucket = await api.getBucket();
      const bucketTexts = bucket.tasks.map((t) => t.text);
      const newTasks = [...bucket.tasks];
      for (const f of files) {
        const lines = f.aps.filter((a) => selected.has(`${f.path}|${a.line}`)).map((a) => a.line);
        if (lines.length === 0) continue;
        const group = canonicalGroup(f.group, bucketTexts);
        f.aps.filter((a) => lines.includes(a.line)).forEach((a) => {
          newTasks.push({
            text: `${group ? `${group}: ` : ""}${a.text} [[${f.name}]]`,
            priority: "C", focused: false, waiting: false, subtasks: [],
          });
        });
        await api.writeNote(f.path, markHarvested(f.content, lines));
      }
      await api.saveBucket(newTasks, bucket.pinned_groups, bucket.mtime, bucket);
      window.dispatchEvent(new CustomEvent("bucket-changed"));
      setConfirmDrop(false);
      setOpen(false);
      scan();
    } catch { /* leave hint for retry */ }
    setBusy(false);
  };

  return (
    <div className="mt-2">
      <button onClick={() => setOpen(!open)}
        className="w-full flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-[11px] bg-[var(--amber-bg)] text-[var(--amber-text)] hover:bg-[var(--amber-bg)] transition-colors border border-[var(--amber-border)]">
        <span className="flex-1 text-left">{total} action point{total !== 1 ? "s" : ""} in linked notes</span>
        <Disclosure open={open} size={10} />
      </button>
      {open && (
        <div className="mt-1 border border-[var(--amber-border)] rounded-lg p-2 space-y-1.5"
          style={{ backgroundColor: "var(--card)" }}>
          <div className="flex items-center gap-2 text-[10px]" style={{ color: "var(--text-tertiary)" }}>
            <span className="flex-1">{selected.size} of {total} picked</span>
            <button onClick={selectAll} className="hover:underline">All</button>
            <button onClick={selectNone} className="hover:underline">None</button>
          </div>
          {files.map((f) => {
            const sections = [...new Set(f.aps.map((a) => a.section))];
            return (
            <div key={f.path}>
              <div className="text-[10px] font-medium text-theme-secondary mb-0.5">
                <Icon name="notes" size={12} className="mr-0.5 -mt-px" />{f.name}{f.group && <span className="ml-1 text-theme-tertiary">→ {f.group}</span>}
              </div>
              {sections.map((sec) => {
                const secKey = `${f.path}|${sec}`;
                const secAPs = f.aps.filter((a) => a.section === sec);
                const secSelected = secAPs.filter((a) => selected.has(`${f.path}|${a.line}`)).length;
                const isExpanded = expandedSections.has(secKey);
                return (
                  <div key={secKey} className="mb-0.5">
                    {sec && (
                      <div className="flex items-center gap-1.5 text-[10px] text-theme-tertiary">
                        <input type="checkbox"
                          checked={secSelected === secAPs.length}
                          onChange={(e) => {
                            const on = e.target.checked;
                            setSelected((prev) => {
                              const next = new Set(prev);
                              secAPs.forEach((a) => { const k = `${f.path}|${a.line}`; if (on) next.add(k); else next.delete(k); });
                              return next;
                            });
                            if (on) setExpandedSections((prev) => new Set(prev).add(secKey));
                          }} />
                        <button onClick={() => setExpandedSections((prev) => {
                            const next = new Set(prev);
                            if (next.has(secKey)) next.delete(secKey); else next.add(secKey);
                            return next;
                          })}
                          className="flex-1 text-left hover:text-theme-secondary truncate">
                          <Disclosure open={isExpanded} size={10} /> {sec} <span className="opacity-70">({secSelected}/{secAPs.length})</span>
                        </button>
                      </div>
                    )}
                    {(isExpanded || !sec) && secAPs.map((a) => {
                      const key = `${f.path}|${a.line}`;
                      return (
                        <label key={key} className={`flex items-start gap-1.5 text-[11px] py-0.5 cursor-pointer ${sec ? "ml-4" : ""}`}
                          style={{ color: "var(--text)" }}>
                          <input type="checkbox" checked={selected.has(key)} onChange={() => toggle(key)} className="mt-0.5" />
                          <span className="flex-1">{a.text}</span>
                        </label>
                      );
                    })}
                  </div>
                );
              })}
            </div>
            );
          })}
          <div className="flex items-center gap-1 flex-wrap">
            {AP_DAY_SHORT.map((short, i) => (
              <button key={short} onClick={() => book(i)} disabled={busy || selected.size === 0}
                title={`Put the ${selected.size} picked on ${AP_DAYS[i].replace(/^./, (c) => c.toUpperCase())} of this week — marks AP→ in the note`}
                className={`px-1.5 py-1 rounded text-[10px] font-medium border transition-colors disabled:opacity-40 hover:opacity-80 ${
                  AP_DAYS[i] === dayName ? "bg-[var(--amber-text)] text-[var(--bg)] border-[var(--amber-text)]" : ""}`}
                style={AP_DAYS[i] === dayName ? undefined : { color: "var(--text-secondary)", borderColor: "var(--border)" }}>
                {short}
              </button>
            ))}
            <button onClick={harvest} disabled={busy || selected.size === 0}
              title={`Put the ${selected.size} picked in the bucket — marks AP→ in the note, so they are never offered twice`}
              aria-label="Put the picked in the bucket"
              className="inline-flex items-center px-2 py-1 bg-[var(--accent)] text-on-accent rounded text-[11px] disabled:opacity-50 hover:opacity-90 transition-colors">
              {busy ? "…" : <Icon name="bucket" size={14} />}
            </button>
            <button
              onClick={() => (confirmDrop ? dismiss() : setConfirmDrop(true))}
              onBlur={() => setConfirmDrop(false)}
              disabled={busy || selected.size === 0}
              title={`Not current any more — mark the ${selected.size} picked AP ✗ in the note so they stop being offered. Press twice.`}
              aria-label="Drop the picked: not current"
              className="px-2 py-1 rounded text-[11px] font-medium border transition-colors disabled:opacity-50 hover:opacity-80"
              style={confirmDrop
                ? { backgroundColor: "var(--text-secondary)", color: "var(--card)", borderColor: "var(--text-secondary)" }
                : { color: "var(--text-secondary)", borderColor: "var(--border)" }}>
              {confirmDrop ? `Drop ${selected.size}?` : <Icon name="close" size={14} />}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ── Main NotesPanel ──────────────────────────────────────── */

interface NotesPanelProps {
  dayName: string;
  weekOffset: number;
  readOnly?: boolean;
  onOpenNote?: (path: string, name: string) => void;
}

export default function NotesPanel({ dayName, weekOffset, readOnly, onOpenNote }: NotesPanelProps) {
  const insertRef = useRef<((text: string) => void) | null>(null);
  const moveRef = useRef<((path: string, name: string) => Promise<void>) | null>(null);
  const dayLabel = dayName.charAt(0).toUpperCase() + dayName.slice(1);
  // ⚡ on a reference file: scan that file for APs (ts forces a rescan of the same file)
  const [manualScan, setManualScan] = useState<{ path: string; name: string; ts: number } | null>(null);

  const handleInsertLink = (name: string) => {
    insertRef.current?.(`[[${name}]]`);
  };

  // The Vault Browser owns browsing now, but only this panel can harvest
  // action points into the day or drop a link into the scratchpad — so it
  // asks by event rather than by prop-drilling through the week layout.
  useEffect(() => {
    const onScan = (e: Event) => {
      const d = (e as CustomEvent).detail as { path: string; name: string };
      if (d?.path) setManualScan({ path: d.path, name: d.name, ts: Date.now() });
    };
    const onInsert = (e: Event) => {
      const d = (e as CustomEvent).detail as { name: string };
      if (d?.name) handleInsertLink(d.name);
    };
    // Filing the selection away into a note, from the sidebar row that
    // names the note. The sidebar knows which note; only this panel knows
    // what is selected and how to put the link back in its place.
    const onMove = (e: Event) => {
      const d = (e as CustomEvent).detail as { path: string; name: string };
      if (!d?.path || !moveRef.current) return;
      moveRef.current(d.path, d.name)
        .then(() => window.dispatchEvent(new CustomEvent("vault-moved", { detail: d })))
        .catch(() => window.dispatchEvent(new CustomEvent("vault-move-failed", { detail: d })));
    };
    window.addEventListener("vault-scan-aps", onScan);
    window.addEventListener("vault-insert-link", onInsert);
    window.addEventListener("vault-move-selection", onMove);
    return () => {
      window.removeEventListener("vault-scan-aps", onScan);
      window.removeEventListener("vault-insert-link", onInsert);
      window.removeEventListener("vault-move-selection", onMove);
    };
  }, []);

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-sm font-semibold" style={{ color: "var(--text)" }}>Notes — {dayLabel}</h3>
      </div>

      {/* Scratchpad */}
      <Scratchpad
        key={`${dayName}-${weekOffset}`}  /* one day's text must never be saved as another's */
        dayName={dayName}
        weekOffset={weekOffset}
        readOnly={readOnly}
        onOpenNote={onOpenNote}
        insertRef={insertRef}
        moveRef={moveRef}
      />

      {/* Action points found in today's linked call notes (or a ⚡-scanned file) */}
      {!readOnly && <APHarvest dayName={dayName} weekOffset={weekOffset} manualFile={manualScan} />}
    </div>
  );
}

/* ── Export helper: check if a group has notes for a day ──── */

export function useGroupNotesIndicator(dayName: string, weekOffset: number) {
  const [groupsWithNotes, setGroupsWithNotes] = useState<Set<string>>(new Set());

  useEffect(() => {
    api.getNotes(dayName, weekOffset).then((res) => {
      if (res.groups) {
        setGroupsWithNotes(new Set(Object.keys(res.groups)));
      }
    }).catch(() => {});
  }, [dayName, weekOffset]);

  return groupsWithNotes;
}
