"""Taking in the edits a client made while it could not reach this server.

Each file is merged by itself (backend/offline_merge.py), except for what was
moved from one to another. A task that left one file and turned up in another
under the same handle is one task that moved: its edits elsewhere go along
with it, and the bucket's ready gate is applied to it as it is now.
"""

from __future__ import annotations

import copy
import re
from dataclasses import dataclass, field
from difflib import SequenceMatcher
from pathlib import Path
from typing import Dict, List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from backend import vault_io as _vault_io
from backend.agents.obsidian_reader import parse_week_plan
from backend.config import config
from backend.models import BucketTask, DayTasks, Task
from backend.offline_merge import SAME_TASK_RATIO, STAGE_FIELDS, Merge, core_text, match_file, merge_pinned, merge_text
from backend.routers import plan as _plan

router = APIRouter(prefix="/plan", tags=["plan"])

_LABEL_RE = re.compile(r"(\d{4})-wk(\d{1,2})")
_ATTEMPTS = 4
_DAYS = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")


class OfflineTask(Task):
    k: str = ""  # the client's own handle on a task, never written to a file


class OfflineDay(DayTasks):
    tasks: List[OfflineTask] = []


class OfflineBucketTask(BucketTask):
    k: str = ""


class OfflineWeek(BaseModel):
    # By label, never by offset: "this week" may be another week by the time
    # the client is back.
    week_label: str
    base: List[OfflineDay]
    mine: List[OfflineDay]


class BucketSide(BaseModel):
    tasks: List[OfflineBucketTask] = []
    pinned_groups: List[str] = []


class OfflineBucket(BaseModel):
    base: BucketSide
    mine: BucketSide
    # Items scheduled offline, by handle, as they were when they left: one may
    # have been given its size, or been captured at all, only just before.
    left: Dict[str, OfflineBucketTask] = {}


class SyncRequest(BaseModel):
    schema_version: int = 1  # see BucketSaveRequest
    weeks: List[OfflineWeek] = []
    bucket: Optional[OfflineBucket] = None


def _week_file(label: str) -> tuple[Path, bool]:
    """(file, finished) for a week label, wherever that week is by now."""
    m = _LABEL_RE.search(label or "")
    if not m:
        raise HTTPException(status_code=400, detail=f"Not a week: {label!r}")
    year, week = int(m.group(1)), int(m.group(2))
    current = config.vault_path / config.plan_week_file
    if _plan._file_week_info(current) == (year, week):
        return current, False
    ahead = _plan._next_week_file(year, week)
    if ahead.exists():
        return ahead, False
    past = _plan._find_archived_week(year, week)
    if past:
        return past, True
    # The file is gone. The edits still belong to that week, so it gets a
    # fresh one rather than the client holding on to them for ever.
    if (year, week) < _plan._current_week_info():
        base = config.plan_week_file.replace(".md", "")
        past = config.past_weeks_path / f"{base} - {year}-wk{week:02d}.md"
        _vault_io.write_text_guarded(past, _plan._create_week_template(year, week))
        return past, True
    _vault_io.write_text_guarded(ahead, _plan._create_week_template(year, week))
    return ahead, False


def _flat(days: list) -> list[dict]:
    out = []
    for d in days:
        for t in d.tasks:
            item = t.model_dump()
            item["text"] = _plan._learn_and_clean_group_tag(item["text"])
            item["day"] = d.day
            out.append(item)
    return out


def _flat_bucket(tasks: list) -> list[dict]:
    out = [t.model_dump() for t in tasks]
    for t in out:
        t["text"] = _plan._learn_and_clean_group_tag(t["text"])
    return out


@dataclass
class _File:
    """One file in a sync: the two versions sent, and what it holds now."""
    bucket: bool
    path: Path
    mtime: Optional[float]
    theirs: list
    label: str = ""
    finished: bool = False
    original: str = ""
    days: list = field(default_factory=list)     # week: as parsed
    on_disk: list = field(default_factory=list)  # bucket: as parsed
    pinned: list = field(default_factory=list)
    base: list = field(default_factory=list)
    mine: list = field(default_factory=list)
    transitions: list = field(default_factory=list)
    arrived: set = field(default_factory=set)

    @property
    def name(self) -> str:
        return "the bucket" if self.bucket else self.label

    def unmatched(self, similar: bool = False) -> list[dict]:
        """What the file holds that the client had not seen."""
        known = set(match_file(self.base, self.theirs, self.bucket, similar).values())
        return [t for j, t in enumerate(self.theirs) if j not in known]

    def now(self, item: Optional[dict], similar: bool = False) -> Optional[dict]:
        """What an item of `base` is in the file by now."""
        at = next((i for i, t in enumerate(self.base) if t is item), None)
        j = match_file(self.base, self.theirs, self.bucket, similar).get(at)
        return None if j is None else self.theirs[j]


def _open_week(label: str) -> _File:
    path, finished = _week_file(label)
    mtime = path.stat().st_mtime
    original = _vault_io.read_text(path)
    days = parse_week_plan(original, path.name)["days"]
    return _File(bucket=False, path=path, mtime=mtime, theirs=_flat(days), label=label,
                 finished=finished, original=original, days=days)


def _open_bucket() -> _File:
    path = _plan._bucket_path()
    mtime = path.stat().st_mtime if path.exists() else None
    on_disk, pinned = _plan._parse_bucket_file(_vault_io.read_text(path, default=""))
    return _File(bucket=True, path=path, mtime=mtime, theirs=[t.model_dump() for t in on_disk],
                 on_disk=on_disk, pinned=pinned)


# ── Moves between files ──────────────────────────────────────────

def _bare(item: dict) -> str:
    return " ".join(_plan._strip_bucket_meta(item.get("text") or "").lower().split())


def _drop(items: list[dict], item: Optional[dict]) -> None:
    items[:] = [t for t in items if t is not item]


def _as_held_by(there: _File, source: _File, item: dict, like: dict) -> dict:
    """An item of one file in the form another holds it, on the day `like`
    is on, with its handle."""
    if there.bucket and not source.bucket:
        out = _plan._week_task_to_bucket(Task(**{f: item[f] for f in Task.model_fields if f in item})).model_dump()
    elif source.bucket and not there.bucket:
        out = _plan._bucket_task_to_week(
            BucketTask(**{f: item[f] for f in BucketTask.model_fields if f in item})).model_dump()
    else:
        out = dict(item)
    if not there.bucket:
        out["day"] = like.get("day")
    return {**out, "k": like.get("k") or ""}


def _alike(there: _File, mine: dict, before: dict) -> Optional[dict]:
    """The moved item, renamed after it arrived where it went."""
    names = (_bare(mine), _bare(before))
    best, score = None, SAME_TASK_RATIO
    for t in there.unmatched(similar=True):
        r = max(SequenceMatcher(None, _bare(t), n).ratio() for n in names)
        if t.get("day") == mine.get("day") and r >= score and not t.get("k"):
            best, score = t, r + 1e-9
    return best


def _elsewhere(item: dict, files: list[_File], but: tuple) -> Optional[_File]:
    """The plan file outside this move that has the item, unknown to the
    client: somebody else moved it there."""
    others = [f for f in files if f not in but]
    paths = {f.path for f in files}
    year, week = _plan._current_week_info()
    nearby = [config.vault_path / config.plan_week_file, _plan._next_week_file(*_plan._week_info_for_offset(1))]
    for path, offset in zip(nearby, (0, 1)):
        if path not in paths and path.exists():
            y, w = (year, week) if offset == 0 else _plan._week_info_for_offset(1)
            days = parse_week_plan(_vault_io.read_text(path), path.name)["days"]
            others.append(_File(bucket=False, path=path, mtime=None, theirs=_flat(days), label=f"Week {y}-wk{w:02d}"))
    if not any(f.bucket for f in files):
        others.append(_open_bucket())
    wanted = _bare(item)
    return next((f for f in others if any(_bare(t) == wanted for t in f.unmatched())), None)


def _refusal(source: _File, there: _File, was: dict, base: Optional[dict], now: Optional[dict]) -> str:
    """Why a move cannot stand, or nothing."""
    if source.bucket and config.funnel_enabled:
        # The ready gate, as on every other route. It holds for the item as it
        # left the device and as the bucket has it by now.
        started_ready = base is not None and base.get("stage") == "ready"
        if was.get("stage") != "ready" or not (started_ready or was.get("estimate") in ("s", "m", "l")):
            return "Only Ready items can be scheduled, so it stays in the bucket. It needs a size first."
        if now is not None and now["stage"] != "ready" and (base is None or now["stage"] != base.get("stage")):
            return "Its stage was changed somewhere else and it is no longer Ready, so it stays in the bucket."
    if not source.bucket and now is not None and now.get("done") and not (base or {}).get("done"):
        return "It was ticked off somewhere else, so it stays where it was."
    if there.bucket and not source.bucket:
        rid = _plan._extract_funnel_meta((now or was)["text"])[1].get("recurrence_id")
        if rid and any(t.get("recurrence_id") == rid and t.get("stage") != "discarded" and _bare(t) != _bare(was)
                       for t in there.theirs):
            return "The bucket already has a copy of this recurring task, so it stays in the week."
    return ""


@dataclass
class _Move:
    source: _File
    there: _File
    mine: dict            # as it is where it went
    base: Optional[dict]  # as it was where it came from; none if it was new
    was: dict             # as it was when it left
    before: dict          # that, in the form of where it went
    arrived: Optional[dict] = None


def _find_moves(files: list[_File], left: dict[str, dict]) -> list[_Move]:
    moves = []
    for source in files:
        stayed = {t.get("k") for t in source.mine}
        gone = {t["k"]: t for t in source.base if t.get("k") and t["k"] not in stayed}
        if source.bucket:
            known = {t.get("k") for t in source.base} | stayed
            gone.update({k: None for k in left if k not in known})
        for there in files:
            had = {t.get("k") for t in there.base}
            for mine in there.mine if there is not source else []:
                k = mine.get("k")
                if k in gone and k not in had:
                    base = gone.pop(k)
                    was = (left.get(k) if source.bucket else None) or base
                    moves.append(_Move(source, there, mine, base, was, _as_held_by(there, source, was, mine)))
    return moves


def _follow_moves(files: list[_File], left: dict[str, dict]) -> list[dict]:
    """Put every task that changed files offline on the side of the file it
    went to, so that file's merge sees one task that was edited rather than a
    deletion here and an addition there. Returns the moves that were not made.
    """
    moves = _find_moves(files, left)
    # What is certain comes first, for all of them: a task that only looks
    # like another must not take its place.
    for m in moves:
        if m.base is None:
            continue
        # Moved there elsewhere too, or by an earlier sync of these edits.
        # While it is also still where it came from, only the same day counts:
        # the same words on another day are another task.
        still = m.source.now(m.base) is not None
        names = {_bare(m.mine), _bare(m.before)}
        m.arrived = next((t for t in m.there.unmatched() if not t.get("k") and _bare(t) in names
                          and (not still or t.get("day") == m.mine.get("day"))), None)
        if m.arrived:
            m.arrived["k"] = m.mine["k"]

    refused = []
    for m in moves:
        source, there, mine, base = m.source, m.there, m.mine, m.base
        now = source.now(base)
        if now is None and base is not None and not m.arrived:
            other = _elsewhere(base, files, (source, there))
            if other:
                _drop(source.base, base)
                _drop(there.mine, mine)
                refused.append({"task": mine, "week": there.label, "day": mine.get("day") or "",
                                "reason": f"It was also moved to {other.name} somewhere else, and it stays there."})
                continue
            now = source.now(base, similar=True)
            if now is None:
                m.arrived = _alike(there, mine, m.before)
                if m.arrived:
                    m.arrived["k"] = mine["k"]

        reason = "" if m.arrived else _refusal(source, there, m.was, base, now)
        if reason:
            # Back where it came from, under the name it has by now
            back = dict(m.was)
            if core_text(mine["text"]) != core_text(m.before["text"]):
                back["text"] = _as_held_by(source, there, mine, m.was)["text"]
            if now is None:
                _drop(source.base, base)
            _drop(there.mine, mine)
            source.mine.append(back)
            refused.append({"task": now or back, "week": source.label, "day": m.was.get("day") or "",
                            "reason": reason})
            continue
        if base is None:
            continue  # captured and scheduled offline: simply new there

        # A size given just before the move belongs to both versions
        def sized(t: dict) -> dict:
            same = source.bucket and (t.get("estimate") or "") == (base.get("estimate") or "")
            return {**t, "estimate": m.was.get("estimate") or ""} if same else t

        _drop(source.base, base)
        _drop(source.theirs, now)
        if m.arrived or now is not None:
            there.base.append(_as_held_by(there, source, sized(base), mine))
        if not m.arrived and now is not None:
            there.theirs.append(_as_held_by(there, source, sized(now), mine))
            there.arrived.add(_bare(now))
            if source.bucket and now["stage"] != "ready":
                source.transitions.append((now["stage"], "ready", _plan._strip_bucket_meta(now["text"])))
        # In neither place: it was deleted elsewhere. Moving it says it is
        # still wanted, so it is kept, as something new.
    return refused


# ── One file ─────────────────────────────────────────────────────

def _merge_week(f: _File) -> dict:
    result = Merge(f.base, f.mine, f.theirs, bucket=False)

    def on(day: str) -> list[Task]:
        return [Task(**{k: v for k, v in t.items() if k != "day"}) for t in result.items if t["day"] == day]

    merged_days = [DayTasks(day=d.day, heading=d.heading, tasks=on(d.day)) for d in f.days]
    # A hand-edited file can be missing a day; its tasks still need one
    known = {d.day for d in f.days}
    for day in dict.fromkeys(t["day"] for t in result.items if t["day"] not in known):
        merged_days.append(DayTasks(day=day, tasks=on(day)))
    before = [_plan._format_tasks_grouped(d.tasks) for d in f.days]
    after = [_plan._format_tasks_grouped(d.tasks) for d in merged_days]
    if before != after:
        _vault_io.write_text_guarded(
            f.path, _plan._with_day_sections(f.original, merged_days), f.mtime, what="Week file")
        if f.finished:
            _credit_late(f.theirs, result.items)
    return {
        "week_label": f.label,
        "finished": f.finished,
        "conflicts": [{"day": c["task"]["day"], "task": c["task"], "mine": c["mine"]}
                      for c in result.conflicts],
    }


def _credit_late(before: list[dict], after: list[dict]) -> None:
    """A recurring task ticked offline in a week that closed meanwhile. The
    week's completions were counted when it closed, so this one is counted
    here. Never blocks the sync."""
    had = {core_text(t["text"]) for t in before if t["done"]}
    lines = [f"- [x] {t['text']}" for t in after if t["done"] and core_text(t["text"]) not in had]
    if not lines:
        return
    try:
        from backend import recurrence
        templates = recurrence.load_templates()
        if templates and recurrence.credit_completions("\n".join(lines), templates):
            recurrence.save_templates(templates)
    except Exception:
        import logging
        logging.getLogger("plan.recurrence").exception("late credit failed")


def _merge_bucket(f: _File, sent: OfflineBucket) -> dict:
    result = Merge(f.base, f.mine, f.theirs, bucket=True)
    refused = [{"task": t, "reason": "Its stage was also changed somewhere else, and that change was kept."}
               for t in result.kept_stage]

    # Stage changes go in one at a time, so that one the funnel refuses
    # does not take the rest with it. Leaving Shaping goes first: that is
    # what makes room for the ones entering.
    for index, _want, fallback in result.stage_changes:
        result.items[index].update({f: "" for f in STAGE_FIELDS}, **fallback)
    items = [BucketTask(**t) for t in result.items]
    for index, want, _fallback in sorted(result.stage_changes, key=lambda c: c[1].get("stage") == "binding"):
        trial = copy.deepcopy(items)
        for name, v in want.items():
            setattr(trial[index], name, v)
        try:
            _plan._validate_funnel_save(copy.deepcopy(trial), f.on_disk)
        except HTTPException as e:
            refused.append({"task": result.items[index], "reason": str(e.detail)})
        else:
            items = trial
    # Coming back from a week is no step through the funnel, and is not
    # logged as one on the online route either
    transitions = f.transitions + [
        t for t in _plan._validate_funnel_save(items, f.on_disk)
        if not (t[0] == "(new)" and " ".join(t[2].lower().split()) in f.arrived)]
    for t in items:
        t.text = _plan._stamp_bucket_tokens(t.text)
    merged_pinned = merge_pinned(sent.base.pinned_groups, sent.mine.pinned_groups, f.pinned)
    content = _plan._format_bucket_tasks(items, merged_pinned)
    if content != _plan._format_bucket_tasks(f.on_disk, f.pinned):
        _vault_io.write_text_guarded(f.path, content, f.mtime, what="Bucket file")
        _plan._log_funnel_transitions(transitions)
        _plan._stamp_vault_schema()
    return {"conflicts": [{"task": c["task"], "mine": c["mine"]} for c in result.conflicts],
            "refused": refused}


def _sync(req: SyncRequest) -> dict:
    files = []
    for w in req.weeks:
        f = _open_week(w.week_label)
        f.base, f.mine = _flat(w.base), _flat(w.mine)
        files.append(f)
    left = {}
    if req.bucket:
        f = _open_bucket()
        f.base, f.mine = _flat_bucket(req.bucket.base.tasks), _flat_bucket(req.bucket.mine.tasks)
        left = dict(zip(req.bucket.left, _flat_bucket(list(req.bucket.left.values()))))
        files.append(f)
    moves_refused = _follow_moves(files, left)
    return {
        "status": "synced",
        "weeks": [_merge_week(f) for f in files if not f.bucket],
        "bucket": next((_merge_bucket(f, req.bucket) for f in files if f.bucket), None),
        "moves_refused": moves_refused,
    }


@router.post("/sync")
async def sync_offline(req: SyncRequest):
    """Merge offline edits into the files as they are now.

    Safe to send twice: edits already in the file are recognised. Where a
    text was changed on both sides the file's is kept, and the answer carries
    both for the person to choose from.

    With a move, two files are written. If the second write does not happen,
    the client still holds both sides and sends them again.
    """
    _plan._require_current_schema(req.schema_version)
    for attempt in range(_ATTEMPTS):
        try:
            return _sync(req)
        except HTTPException as e:
            # A file moved again just now: start over from what it became
            if e.status_code != 409 or attempt == _ATTEMPTS - 1:
                raise


class NotesSyncRequest(BaseModel):
    week_label: str  # by label, as in OfflineWeek
    day: str
    base: str
    mine: str


@router.post("/notes/sync")
def sync_notes(req: NotesSyncRequest):
    """Take in a day's notes as written on a device, given what they started
    from. Used for every save, so that one that was waiting, or whose answer
    got lost, goes in the same way: sending it twice changes nothing.
    """
    day = req.day.lower()
    if day not in _DAYS:
        raise HTTPException(status_code=400, detail=f"Not a day: {req.day!r}")
    for attempt in range(_ATTEMPTS):
        path, _ = _week_file(req.week_label)
        mtime = path.stat().st_mtime
        original = _vault_io.read_text(path)
        notes = parse_week_plan(original, path.name)["notes"] or {"days": {}}
        # Read back without the space around it, so compared without it too
        theirs = notes["days"].get(day, {}).get("content", "")
        base, mine = req.base.strip(), req.mine.strip()
        text = merge_text(base, mine, theirs)
        if text == theirs:
            return {"status": "unchanged", "content": text}
        try:
            _vault_io.write_text_guarded(path, _plan._with_day_notes(original, day, text), mtime, what="Week file")
            return {"status": "saved", "content": text}
        except HTTPException as e:
            if e.status_code != 409 or attempt == _ATTEMPTS - 1:
                raise
