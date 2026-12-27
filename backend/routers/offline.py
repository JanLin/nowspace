"""Taking in the edits a client made while it could not reach this server."""

from __future__ import annotations

import copy
import re
from pathlib import Path
from typing import List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from backend import vault_io as _vault_io
from backend.agents.obsidian_reader import parse_week_plan
from backend.config import config
from backend.models import BucketTask, DayTasks, Task
from backend.offline_merge import STAGE_FIELDS, Merge, core_text, merge_pinned
from backend.routers import plan as _plan

router = APIRouter(prefix="/plan", tags=["plan"])

_LABEL_RE = re.compile(r"(\d{4})-wk(\d{1,2})")
_ATTEMPTS = 4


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


def _sync_week(week: OfflineWeek) -> dict:
    base, mine = _flat(week.base), _flat(week.mine)
    for attempt in range(_ATTEMPTS):
        path, finished = _week_file(week.week_label)
        mtime = path.stat().st_mtime
        original = _vault_io.read_text(path)
        days = parse_week_plan(original, path.name)["days"]
        theirs = _flat(days)
        result = Merge(base, mine, theirs, bucket=False)
        merged_days = []
        for d in days:
            tasks = [Task(**{k: v for k, v in t.items() if k != "day"})
                     for t in result.items if t["day"] == d.day]
            merged_days.append(DayTasks(day=d.day, heading=d.heading, tasks=tasks))
        # A hand-edited file can be missing a day; its tasks still need one
        known = {d.day for d in days}
        for day in dict.fromkeys(t["day"] for t in result.items if t["day"] not in known):
            merged_days.append(DayTasks(day=day, tasks=[
                Task(**{k: v for k, v in t.items() if k != "day"})
                for t in result.items if t["day"] == day]))
        before = [_plan._format_tasks_grouped(d.tasks) for d in days]
        after = [_plan._format_tasks_grouped(d.tasks) for d in merged_days]
        if before != after:
            try:
                _vault_io.write_text_guarded(
                    path, _plan._with_day_sections(original, merged_days), mtime, what="Week file")
            except HTTPException as e:
                if e.status_code == 409 and attempt < _ATTEMPTS - 1:
                    continue  # it moved again just now: merge into that
                raise
            if finished:
                _credit_late(theirs, result.items)
        return {
            "week_label": week.week_label,
            "finished": finished,
            "conflicts": [{"day": c["task"]["day"], "task": c["task"], "mine": c["mine"]}
                          for c in result.conflicts],
        }
    raise HTTPException(status_code=409, detail="Week file keeps changing — try again")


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


def _sync_bucket(sent: OfflineBucket) -> dict:
    def flat(tasks: list) -> list[dict]:
        out = [t.model_dump() for t in tasks]
        for t in out:
            t["text"] = _plan._learn_and_clean_group_tag(t["text"])
        return out

    base, mine = flat(sent.base.tasks), flat(sent.mine.tasks)
    bucket = _plan._bucket_path()
    for attempt in range(_ATTEMPTS):
        mtime = bucket.stat().st_mtime if bucket.exists() else None
        on_disk, pinned = _plan._parse_bucket_file(_vault_io.read_text(bucket, default=""))
        result = Merge(base, mine, [t.model_dump() for t in on_disk], bucket=True)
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
            for f, v in want.items():
                setattr(trial[index], f, v)
            try:
                _plan._validate_funnel_save(copy.deepcopy(trial), on_disk)
            except HTTPException as e:
                refused.append({"task": result.items[index], "reason": str(e.detail)})
            else:
                items = trial
        transitions = _plan._validate_funnel_save(items, on_disk)
        for t in items:
            t.text = _plan._stamp_bucket_tokens(t.text)
        merged_pinned = merge_pinned(sent.base.pinned_groups, sent.mine.pinned_groups, pinned)
        content = _plan._format_bucket_tasks(items, merged_pinned)
        if content != _plan._format_bucket_tasks(on_disk, pinned):
            try:
                _vault_io.write_text_guarded(bucket, content, mtime, what="Bucket file")
            except HTTPException as e:
                if e.status_code == 409 and attempt < _ATTEMPTS - 1:
                    continue
                raise
            _plan._log_funnel_transitions(transitions)
            _plan._stamp_vault_schema()
        return {"conflicts": [{"task": c["task"], "mine": c["mine"]} for c in result.conflicts],
                "refused": refused}
    raise HTTPException(status_code=409, detail="Bucket file keeps changing — try again")


@router.post("/sync")
async def sync_offline(req: SyncRequest):
    """Merge offline edits into the files as they are now.

    Safe to send twice: edits already in the file are recognised. Where a
    text was changed on both sides the file's is kept, and the answer carries
    both for the person to choose from.
    """
    _plan._require_current_schema(req.schema_version)
    return {
        "status": "synced",
        "weeks": [_sync_week(w) for w in req.weeks],
        "bucket": _sync_bucket(req.bucket) if req.bucket else None,
    }
