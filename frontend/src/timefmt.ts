/** Flexible time input → "HH:MM" (colon optional: 1945, 945, 9:45); null if invalid */
export function normTime(raw: string): string | null {
  const s = raw.trim().replace(".", ":");
  const m = s.match(/^(\d{1,2}):(\d{2})$/) || s.match(/^(\d{1,2})(\d{2})$/);
  if (!m) return null;
  const h = parseInt(m[1], 10), mnt = parseInt(m[2], 10);
  if (h > 23 || mnt > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(mnt).padStart(2, "0")}`;
}

/** "HH:MM" shifted by minutes, clamped to the same day */
export function shiftTime(hhmm: string, deltaMin: number): string {
  const [h, m] = hhmm.split(":").map(Number);
  const t = Math.min(23 * 60 + 59, Math.max(0, h * 60 + m + deltaMin));
  return `${String(Math.floor(t / 60)).padStart(2, "0")}:${String(t % 60).padStart(2, "0")}`;
}

export function nowHHMM(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/* ── Dates as the app shows them (Nowspace visual guidelines) ──────────
 * Day headings read "Fri 18 Dec"; months read "December 2026". ISO dates
 * belong inside notes and file names, not on screen. English names, like
 * the rest of the app's day labels. */
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"];

function parseISODate(iso: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

/** "2026-12-18" → "Fri 18 Dec". Anything else is returned as it came. */
export function fmtDayHeading(iso: string): string {
  const d = parseISODate(iso);
  return d ? `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}` : iso;
}

/** "2026-12-18" → "18 Dec". */
export function fmtShortDate(iso: string): string {
  const d = parseISODate(iso);
  return d ? `${d.getDate()} ${MONTHS[d.getMonth()].slice(0, 3)}` : iso;
}

/** "2026-12" → "December 2026". */
export function fmtMonthLabel(ym: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(ym);
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : ym;
}
