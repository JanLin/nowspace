import type { CSSProperties } from "react";

/* Line icons from the Nowspace visual guidelines (19 Dec 2026).

   The drawings live in src/icons as the exact SVG files from the brand
   handoff: Lucide icons (ISC licence, icons/LICENSE-lucide.txt) plus three
   drawn for Nowspace (focus, add-top, add-bottom). Four were added from
   Lucide after the handoff, named by meaning like the rest: repeat
   (repeat), reference (star), move-selection (scissors), promote
   (arrow-up); diary (book-open), offline (cloud-off) and
   cloud came later. Vite inlines them at
   build time, so there is no request and no dependency.

   Every icon is one colour, currentColor: it takes the colour of the text
   around it, so the same drawing serves idle, hover, on and disabled.
   Sizes: 16 in rows and group headers, 18 in tabs and header buttons,
   20 on floating buttons. An icon is decoration (aria-hidden): the button
   that holds it carries the aria-label and the title. */

const RAW = import.meta.glob("../icons/*.svg", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const INNER: Record<string, string> = {};
for (const [path, svg] of Object.entries(RAW)) {
  const name = path.slice(path.lastIndexOf("/") + 1, -".svg".length);
  INNER[name] = svg.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
}

export type IconName =
  | "add"
  | "add-bottom"
  | "add-top"
  | "back"
  | "body"
  | "bucket"
  | "carry-over"
  | "chart"
  | "close"
  | "cloud"
  | "date"
  | "day-next"
  | "day-previous"
  | "delete"
  | "diary"
  | "disclosure"
  | "drag"
  | "edit"
  | "export"
  | "external-link"
  | "focus"
  | "forward"
  | "goals"
  | "habits"
  | "mind"
  | "more"
  | "move-selection"
  | "move-to-group"
  | "next-week"
  | "notes"
  | "offline"
  | "pause"
  | "pin"
  | "plan"
  | "promote"
  | "redo"
  | "reference"
  | "refresh"
  | "relay"
  | "repeat"
  | "saved"
  | "search"
  | "settings"
  | "soul"
  | "steps"
  | "tag"
  | "task-done"
  | "task-open"
  | "theme-dark"
  | "theme-light"
  | "this-week"
  | "time"
  | "timer-start"
  | "timer-stop"
  | "undo"
  | "vault"
  | "waiting"
  | "week-next"
  | "week-previous";

export function Icon({
  name,
  size = 16,
  className,
  style,
}: {
  name: IconName;
  size?: number;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
      style={{ display: "inline-block", flexShrink: 0, verticalAlign: "middle", ...style }}
      dangerouslySetInnerHTML={{ __html: INNER[name] ?? "" }}
    />
  );
}

/** Open or close a section: the chevron points down when open and is turned
 *  a quarter to point right when closed (guide: "rotate for closed"). */
export function Disclosure({ open, size = 12, className }: { open: boolean; size?: number; className?: string }) {
  return (
    <Icon
      name="disclosure"
      size={size}
      className={className}
      style={{ transform: open ? undefined : "rotate(-90deg)", transition: "transform 0.15s" }}
    />
  );
}

/* ── The note editor's toolbar ──────────────────────────────────────────
 * Lucide drawings at 15px in place of the editor library's own (guide,
 * Icons: "Note editor toolbar"), kept apart in icons/editor because they
 * are only for that toolbar. */
const EDITOR_RAW = import.meta.glob("../icons/editor/*.svg", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const EDITOR_INNER: Record<string, string> = {};
for (const [path, svg] of Object.entries(EDITOR_RAW)) {
  const name = path.slice(path.lastIndexOf("/") + 1, -".svg".length);
  EDITOR_INNER[name] = svg.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
}

export function EditorIcon({ name, size = 15 }: { name: string; size?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      style={{ display: "block" }}
      dangerouslySetInnerHTML={{ __html: EDITOR_INNER[name] ?? "" }}
    />
  );
}
