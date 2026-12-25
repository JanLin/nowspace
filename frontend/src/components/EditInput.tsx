import { useEffect, useRef } from "react";

/* The field a task's or a step's text turns into when you press it. Shared by
   the Plan and the Bucket.

   It takes the room its text takes: a one-line input shows a few words on a
   phone and scrolls the rest out of reach, and there is no good way to get to
   the end of it. With every line on screen, any spot can be tapped. A task is
   still one line in the file, so Enter saves and a pasted break is a space.

   Callers pull it out by its own padding and border (the negative margins),
   so the text wraps as it did and stays under the finger. */

/** Where the text was pressed, kept for the field that is about to replace it. */
let pressed: { text: string; offset: number; at: number; twice: boolean } | null = null;

/** Two presses this close together are one double press. */
const DOUBLE_PRESS_MS = 450;

/* Safari holds a tap back to see whether another follows, and then sends one
   click for the pair. Only the touches themselves say there were two. */
let touches: { at: number; x: number; y: number }[] = [];
document.addEventListener("touchend", (e) => {
  const t = e.changedTouches[0];
  touches = [...touches.slice(-1), { at: Date.now(), x: t.clientX, y: t.clientY }];
}, { capture: true, passive: true });
function tappedTwice(): boolean {
  const [a, b] = touches;
  return !!b && Date.now() - a.at < DOUBLE_PRESS_MS + 100 && b.at - a.at < DOUBLE_PRESS_MS
    && Math.hypot(a.x - b.x, a.y - b.y) < 30;
}

/** The text node under a press and how far into it, or null off the text. */
export function textAt(e: React.MouseEvent): { node: Node; offset: number } | null {
  const doc = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const pos = doc.caretPositionFromPoint?.(e.clientX, e.clientY);
  const range = pos ? null : doc.caretRangeFromPoint?.(e.clientX, e.clientY);
  const node = pos?.offsetNode ?? range?.startContainer;
  if (node?.nodeType !== Node.TEXT_NODE || !e.currentTarget.contains(node)) return null;
  return { node, offset: pos?.offset ?? range?.startOffset ?? 0 };
}

/** The word around a spot in a text, as its start and end. */
export function wordAround(text: string, at: number): [number, number] {
  return [
    at - (text.slice(0, at).match(/[\p{L}\p{N}_'’-]*$/u)?.[0].length ?? 0),
    at + (text.slice(at).match(/^[\p{L}\p{N}_'’-]*/u)?.[0].length ?? 0),
  ];
}

/** Call from the onClick that opens the field, while the text is still there.
 *  True if this click was already a double one, see `touches`. */
export function rememberPress(e: React.MouseEvent): boolean {
  const hit = textAt(e);
  pressed = hit && { text: hit.node.textContent ?? "", offset: hit.offset, at: Date.now(), twice: tappedTwice() };
  return tappedTwice();
}

/** The press as a position in the raw text, or its end when that can't be
 *  told: a link shows a name the raw text doesn't have. */
function pressedCaret(value: string): number {
  const p = pressed;
  if (!p || Date.now() - p.at > 1000 || !p.text) return value.length;
  const lead = p.text.length - p.text.trimStart().length;
  const start = value.indexOf(p.text.trim());
  if (start < 0) return value.length;
  return Math.max(0, Math.min(value.length, start + p.offset - lead));
}

export default function EditInput({ initialValue, onSave, onCancel, onDouble, className, style }: {
  initialValue: string;
  onSave: (text: string) => void;
  onCancel: () => void;
  /** A double press on the text that opened this field, where that means
   *  something other than editing (a new line below). Without it, the word
   *  pressed is selected. */
  onDouble?: () => void;
  className?: string;
  style?: React.CSSProperties;
}) {
  // Uncontrolled on purpose: Samsung/GBoard keyboards type through an IME
  // composition, and React writing `value` back each keystroke desyncs it.
  const ref = useRef<HTMLTextAreaElement>(null);
  const opened = useRef({ at: 0, caret: 0 });

  const fit = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  };

  const save = () => {
    const text = (ref.current?.value || "").replace(/\s*\n\s*/g, " ").trim();
    if (text && text !== initialValue) onSave(text);
    else onCancel();
  };
  const saveRef = useRef(save);
  saveRef.current = save;

  /** Double-press on the text: the first opened the field, this is the
   *  second. True if it was that. */
  const secondPress = () => {
    const el = ref.current;
    const { at, caret } = opened.current;
    if (!el || Date.now() - at > DOUBLE_PRESS_MS) return false;
    if (onDouble) {
      if (el.value === initialValue) onDouble();
      return true;
    }
    const [from, to] = wordAround(el.value, caret);
    if (to > from) el.setSelectionRange(from, to);
    return true;
  };

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    fit();
    const caret = pressedCaret(el.value);
    opened.current = { at: Date.now(), caret };
    el.focus();
    el.setSelectionRange(caret, caret);
    if (pressed?.twice) secondPress();

    // Some phone keyboards send no Enter key, only the line break it makes.
    const onBreak = (e: InputEvent) => {
      if (e.inputType !== "insertLineBreak" && e.inputType !== "insertParagraph") return;
      e.preventDefault();
      saveRef.current();
    };
    // A row that can be dragged takes a long press for itself, and the word
    // under the finger never gets selected. Its own setting comes back after.
    const row = el.closest<HTMLElement>('[draggable="true"]');
    row?.setAttribute("draggable", "false");
    // Safari gives a field it has only just focused no click for the second
    // tap, and by then the page may have moved up for the keyboard, so it is
    // caught as a touch, wherever it lands.
    const onTouch = (e: TouchEvent) => { if (secondPress()) e.preventDefault(); };
    document.addEventListener("touchend", onTouch, { capture: true, passive: false });
    el.addEventListener("beforeinput", onBreak);
    window.addEventListener("resize", fit);
    return () => {
      row?.setAttribute("draggable", "true");
      document.removeEventListener("touchend", onTouch, { capture: true });
      el.removeEventListener("beforeinput", onBreak);
      window.removeEventListener("resize", fit);
    };
  }, []);

  // Moving the caret with a finger is not a swipe to the next day
  const keep = (e: React.SyntheticEvent) => e.stopPropagation();

  return (
    <textarea
      ref={ref}
      rows={1}
      defaultValue={initialValue}
      autoComplete="off"
      autoCorrect="off"
      spellCheck={false}
      enterKeyHint="done"
      onInput={fit}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); save(); }
        if (e.key === "Escape") onCancel();
        e.stopPropagation();
      }}
      onBlur={save}
      onClick={(e) => { e.stopPropagation(); secondPress(); }}
      onMouseDown={keep}
      // Inside the field a double-press selects a word; it is not the row's
      onDoubleClick={keep}
      onTouchStart={keep}
      onTouchMove={keep}
      onTouchEnd={keep}
      // select-text: rows are select-none, and Safari passes that on to fields
      className={`task-edit block min-w-0 w-full break-words select-text ${className ?? ""}`}
      style={{ ...style, resize: "none", overflow: "hidden", touchAction: "manipulation" }}
    />
  );
}
