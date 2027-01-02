"""Merging edits made offline into files that may have moved on since.

A client that was offline sends two versions of a file: `base`, what it last
read, and `mine`, what it looks like after the edits. Replaying `mine` as a
file would throw away whatever happened to the file meanwhile. So the edits
are worked out as the difference between the two, and only that difference is
applied to the file as it is now (`theirs`).

Everything here is pure: lists of plain dicts in, lists of plain dicts out.
The route in routers/offline.py does the reading and the writing.

Three rules decide the rest:

  * Nothing is lost. A task deleted in one place and edited in the other
    stays; one that cannot be recognised is kept twice rather than dropped.
  * Sending the same edits again changes nothing. The answer to a sync can be
    lost on the way to a phone, and the phone will then send it all again.
  * Only a text changed in both places needs a person. The file's text is
    kept until they have chosen.
"""

from __future__ import annotations

import re
from difflib import SequenceMatcher
from typing import Callable, Optional

# How alike two texts on the same day must be to be the same task renamed.
# Week lines carry no identity, so this is a judgement; both answers are safe
# (see the first rule above), this one just asks instead of duplicating.
SAME_TASK_RATIO = 0.6

# Tokens the server stamps on bucket lines. They follow the file, and say
# nothing about whether anyone edited the text.
_STAMP_RE = re.compile(r"\s*~(?:w\d{4}|i(?:d:)?[0-9a-f]{6})\b", re.IGNORECASE)
_ID_RE = re.compile(r"~i(?:d:)?([0-9a-f]{6})\b", re.IGNORECASE)

WEEK_FIELDS = ("done", "priority", "focused", "waiting", "day")
BUCKET_FIELDS = ("priority", "focused", "waiting", "slip_count", "ready_since",
                 "recurrence_id", "due_date")
# A stage and what it requires belong together: half of one side's change with
# half of the other's is a state nobody chose.
STAGE_FIELDS = ("stage", "question", "mode", "estimate", "horizon",
                "wake_date", "discard_reason")
# Dates and counters the server keeps; a difference in them is not an edit.
_BOOKKEEPING = {"slip_count", "ready_since"}


def core_text(text: str) -> str:
    """The text without the server's stamps."""
    return " ".join(_STAMP_RE.sub("", text or "").split())


def _stamps(text: str) -> str:
    return "".join(m.group(0) for m in _STAMP_RE.finditer(text or ""))


def _value(item: dict, field: str):
    v = item.get(field)
    if field == "mode":
        return v or "solve"
    if field == "stage":
        return v or "captured"
    if isinstance(v, str):
        return v.strip()
    return v or 0 if field == "slip_count" else v or False


def _steps(item: dict) -> list[tuple[str, bool]]:
    return [((s.get("text") or "").strip(), bool(s.get("done")))
            for s in item.get("subtasks") or []]


def _numbered(steps: list[tuple[str, bool]]) -> dict[tuple[str, int], bool]:
    """Steps by text, the second "call" told apart from the first."""
    seen: dict[str, int] = {}
    out: dict[tuple[str, int], bool] = {}
    for text, done in steps:
        n = seen.get(text, 0)
        seen[text] = n + 1
        out[(text, n)] = done
    return out


def merge_steps(base: list, mine: list, theirs: list) -> list[dict]:
    b, m, t = _numbered(base), _numbered(mine), _numbered(theirs)
    alive: dict[tuple[str, int], bool] = {}
    for key in [*t, *m]:
        if key in alive:
            continue
        if key in m and key in t:
            alive[key] = t[key] if key in b and m[key] == b[key] else m[key]
        elif key in b:
            # Removed on one side: stays only if the other side changed it
            left = m.get(key, t.get(key))
            if left != b[key]:
                alive[key] = left
        else:
            alive[key] = m.get(key, t.get(key))
    order = merge_order([*b], [*m], [*t])
    return [{"text": k[0], "done": alive[k]} for k in order if k in alive]


def merge_order(base: list, mine: list, theirs: list) -> list:
    """Every entry of both lists once. If the file kept the order it had, the
    offline order stands, otherwise the file's does; what only the other list
    has goes in after the entry it followed there."""
    mine_set, theirs_set = set(mine), set(theirs)
    shared_now = [x for x in theirs if x in mine_set]
    pos = {x: i for i, x in enumerate(base)}
    was = [pos[x] for x in shared_now if x in pos]
    first, second = (mine, theirs) if was == sorted(was) else (theirs, mine)
    out = list(dict.fromkeys(first))
    placed = set(out)
    prev = None
    for x in second:
        if x not in placed:
            out.insert(out.index(prev) + 1 if prev is not None else 0, x)
            placed.add(x)
        prev = x
    return out


def _pair(left: list[dict], right: list[dict], keys: list[Callable]) -> dict[int, int]:
    """Match items one to one, by the first key that fits, in order."""
    found: dict[int, int] = {}
    taken: set[int] = set()
    for key in keys:
        waiting: dict = {}
        for j, item in enumerate(right):
            k = key(item)
            if j not in taken and k:
                waiting.setdefault(k, []).append(j)
        for i, item in enumerate(left):
            k = key(item)
            if i not in found and k and waiting.get(k):
                j = waiting[k].pop(0)
                found[i] = j
                taken.add(j)
    return found


def _pair_renamed(left: list[dict], right: list[dict], found: dict[int, int]) -> None:
    taken = set(found.values())
    scored = []
    for i, a in enumerate(left):
        if i in found:
            continue
        for j, b in enumerate(right):
            if j in taken or a.get("day") != b.get("day"):
                continue
            r = SequenceMatcher(None, core_text(a["text"]).lower(), core_text(b["text"]).lower()).ratio()
            if r >= SAME_TASK_RATIO:
                scored.append((-r, i, j))
    for _r, i, j in sorted(scored):
        if i not in found and j not in taken:
            found[i] = j
            taken.add(j)


def match_file(base: list[dict], theirs: list[dict], bucket: bool, similar: bool = True) -> dict[int, int]:
    """Which item of the file each item of `base` is by now. The handle only
    fits items the route brought in from another file (a move). Without
    `similar`, only what is certain."""
    if bucket:
        return _pair(base, theirs, [_key, _item_id, _text])
    found = _pair(base, theirs, [_key, _day_text, _text])
    if similar:
        _pair_renamed(base, theirs, found)
    return found


def _key(item: dict):
    return item.get("k") or None


def _item_id(item: dict):
    m = _ID_RE.search(item.get("text") or "")
    return m.group(1).lower() if m else None


def _text(item: dict):
    return core_text(item.get("text") or "") or None


def _day_text(item: dict):
    text = _text(item)
    return (item.get("day"), text) if text else None


class Merge:
    """One file's merge. `items` is the result; `conflicts` and `kept_stage`
    are what a person has to hear about."""

    def __init__(self, base: list[dict], mine: list[dict], theirs: list[dict], bucket: bool):
        self.bucket = bucket
        self.fields = BUCKET_FIELDS if bucket else WEEK_FIELDS
        self.items: list[dict] = []
        self.conflicts: list[dict] = []
        # (index in items, the stage fields wanted, the stage fields to fall
        # back to) — the route tries each one against the funnel's gates
        self.stage_changes: list[tuple[int, dict, dict]] = []
        self.kept_stage: list[dict] = []
        self._run(base, mine, theirs)

    def _edited(self, now: dict, was: dict) -> bool:
        if core_text(now["text"]) != core_text(was["text"]) or _steps(now) != _steps(was):
            return True
        fields = [f for f in self.fields if f not in _BOOKKEEPING]
        if self.bucket:
            fields += STAGE_FIELDS
        return any(self._v(now, f) != self._v(was, f) for f in fields)

    def _v(self, item: dict, field: str):
        v = _value(item, field)
        # An unset priority is written to the week file as C
        return v or "C" if field == "priority" and not self.bucket else v

    def _run(self, base: list[dict], mine: list[dict], theirs: list[dict]) -> None:
        if self.bucket:
            bm = _pair(base, mine, [_key, _item_id, _text])
        else:
            bm = _pair(base, mine, [_key, _day_text, _text])
        bt = match_file(base, theirs, self.bucket)

        # What an earlier sync of these same edits already put in the file
        mine_left = [j for j in range(len(mine)) if j not in bm.values()]
        gone = {bm[i]: i for i in bm if i not in bt}   # mine index -> base index
        theirs_left = [j for j in range(len(theirs)) if j not in bt.values()]
        candidates = sorted([*mine_left, *gone])
        by = [_text] if self.bucket else [_day_text]
        again = _pair([mine[j] for j in candidates], [theirs[j] for j in theirs_left], by)
        mt = {candidates[a]: theirs_left[b] for a, b in again.items()}
        if not self.bucket:
            # A renamed task may since have been moved to another day. Not so
            # for a new one: the same words on two days are two tasks.
            renamed = [j for j in candidates if j in gone and j not in mt]
            rest = [j for j in theirs_left if j not in mt.values()]
            again = _pair([mine[j] for j in renamed], [theirs[j] for j in rest], [_text])
            mt.update({renamed[a]: rest[b] for a, b in again.items()})

        units: list[tuple[Optional[int], Optional[int], Optional[int]]] = []
        for i in range(len(base)):
            m = bm.get(i)
            units.append((i, m, bt.get(i, mt.get(m) if m is not None else None)))
        for j in mine_left:
            units.append((None, j, mt.get(j)))
        used = {t for _b, _m, t in units if t is not None}
        units += [(None, None, j) for j in range(len(theirs)) if j not in used]

        merged: dict[int, dict] = {}
        notes: dict[int, tuple] = {}
        for u, (bi, mi, ti) in enumerate(units):
            b = base[bi] if bi is not None else None
            m = mine[mi] if mi is not None else None
            t = theirs[ti] if ti is not None else None
            if m is not None and t is not None:
                merged[u], notes[u] = self._both(b, m, t)
            elif m is not None:
                if b is None or self._edited(m, b):
                    merged[u] = dict(m)
                    if self.bucket and b is None:
                        want = {f: m.get(f) for f in STAGE_FIELDS}
                        notes[u] = (None, want, {"stage": "captured", "mode": "solve"}, None)
            elif t is not None and (b is None or self._edited(t, b)):
                merged[u] = dict(t)

        def order(which: int, source: list[dict], day) -> list[int]:
            at = {unit[which]: u for u, unit in enumerate(units) if unit[which] is not None}
            return [at[i] for i in range(len(source))
                    if at[i] in merged and (self.bucket or merged[at[i]].get("day") == day)]

        days = [None] if self.bucket else list(dict.fromkeys(x.get("day") for x in merged.values()))
        for day in days:
            for u in merge_order(order(0, base, day), order(1, mine, day), order(2, theirs, day)):
                item = merged[u]
                item.pop("k", None)
                index = len(self.items)
                self.items.append(item)
                conflict, want, fallback, kept = notes.get(u, (None, None, None, None))
                if conflict:
                    self.conflicts.append({"task": item, "mine": conflict})
                if want:
                    self.stage_changes.append((index, want, fallback))
                if kept:
                    self.kept_stage.append(item)

    def _both(self, b: Optional[dict], m: dict, t: dict) -> tuple[dict, tuple]:
        out = dict(t)
        conflict = None
        mine_text, their_text = core_text(m["text"]), core_text(t["text"])
        was = core_text(b["text"]) if b else their_text
        if mine_text != their_text and mine_text != was:
            if their_text == was:
                out["text"] = core_text_keep(m["text"]) + _stamps(t["text"] if _stamps(t["text"]) else m["text"])
            else:
                conflict = core_text_keep(m["text"]) + _stamps(t["text"])
        for f in self.fields:
            if b is not None and self._v(m, f) == self._v(b, f):
                continue
            if b is None and f in _BOOKKEEPING:
                continue
            out[f] = m.get(f)
        # Done somewhere is done
        if not self.bucket and b is not None and not _value(b, "done"):
            out["done"] = bool(m.get("done") or t.get("done"))
        out["subtasks"] = merge_steps(_steps(b) if b else _steps(t), _steps(m), _steps(t))

        want = fallback = kept = None
        if self.bucket and b is not None:
            mine_stage = [_value(m, f) for f in STAGE_FIELDS]
            base_stage = [_value(b, f) for f in STAGE_FIELDS]
            their_stage = [_value(t, f) for f in STAGE_FIELDS]
            if mine_stage != base_stage and mine_stage != their_stage:
                if their_stage == base_stage:
                    want = {f: m.get(f) for f in STAGE_FIELDS}
                    fallback = {f: t.get(f) for f in STAGE_FIELDS}
                else:
                    kept = True
        return out, (conflict, want, fallback, kept)


def core_text_keep(text: str) -> str:
    """Without the stamps, with the spacing as typed."""
    return _STAMP_RE.sub("", text or "").strip()


def merge_pinned(base: list[str], mine: list[str], theirs: list[str]) -> list[str]:
    b, m, t = set(base), set(mine), set(theirs)
    keep = (t - (b - m)) | (m - b)
    return [g for g in merge_order(base, mine, theirs) if g in keep]


def _line_changes(base: list[str], other: list[str]) -> list[tuple[int, int, list[str]]]:
    return [(i1, i2, other[j1:j2]) for op, i1, i2, j1, j2
            in SequenceMatcher(None, base, other, autojunk=False).get_opcodes() if op != "equal"]


def _holds(lines: list[str], part: list[str]) -> bool:
    return any(lines[i:i + len(part)] == part for i in range(len(lines) - len(part) + 1))


def merge_text(base: str, mine: str, theirs: str) -> str:
    """Free text changed on two sides, line by line.

    Where both changed the same lines there is nobody to ask, and a repeated
    line is easier to put right than a lost one: both versions stay, the
    file's first. What one side already has of the other is not repeated, so
    the same edit sent twice is taken once.
    """
    if mine == base or mine == theirs:
        return theirs
    if theirs == base:
        return mine
    b = base.split("\n") if base else []
    t = theirs.split("\n") if theirs else []
    other = _line_changes(b, t)
    # Already there, and not from the start: an earlier sync brought it
    ours = [c for c in _line_changes(b, mine.split("\n") if mine else [])
            if not (c[2] and _holds(t, c[2]) and not _holds(b, c[2]))]
    changes = sorted([(c, 0) for c in other] + [(c, 1) for c in ours], key=lambda c: (c[0][0], c[0][1], c[1]))

    out: list[str] = []
    at = 0
    while changes:
        # Everything that touches the same stretch of the original
        group = [changes.pop(0)]
        lo, hi = group[0][0][0], group[0][0][1]
        while changes and (changes[0][0][0] < hi or changes[0][0][0] == lo):
            group.append(changes.pop(0))
            hi = max(hi, group[-1][0][1])
        sides = []
        for side in (0, 1):
            text, pos = [], lo
            for (i1, i2, lines), who in group:
                if who == side:
                    text += b[pos:i1] + lines
                    pos = i2
            sides.append(text + b[pos:hi])
        file, here = sides
        if len({who for _, who in group}) == 1:
            merged = file if group[0][1] == 0 else here
        elif _holds(file, here):
            merged = file
        elif _holds(here, file):
            merged = here
        else:
            merged = file + here
        out += b[at:lo] + merged
        at = hi
    return "\n".join(out + b[at:])
