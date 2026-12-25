"""Finished weeks and months: one folder for both, filled by itself.

The plan folder holds what is in use. What is finished sits in `Past/` inside
it, so the two always travel together:

    0-Plan/Past/Weeks/   Plan Week - 2026-wk51.md
    0-Plan/Past/Time/    Time Log - 2026-11.md

Before format 5, weeks went to the archive folder (`plan.archive_folder`) and
time logs stayed beside the plan for good. `settle()` brings both here, on
start and whenever the plan or the time log is read. It is safe to run any number of times and on
several installations at once:

  * the vault is stamped with the new format BEFORE anything moves, so an
    installation that would not find the files is told to update instead;
  * only names Nowspace writes are touched, and nothing is ever overwritten;
  * both old places are still read, so a file that could not be moved, or one
    an older installation has just put there, is never missing from the app.
"""

import logging
import re
import shutil
from datetime import date
from pathlib import Path
from typing import Optional

from backend.config import config
from backend.vault_io import is_conflict_copy

log = logging.getLogger("plan.past")

TIME_LOG_RE = re.compile(r"^Time Log - (\d{4}-\d{2})\.md$")


def _week_name(name: str) -> Optional[bool]:
    """True for a dated week file, False for any other "Plan Week - …" copy
    (a hand-made backup), None for a file that is neither."""
    stem = re.escape(config.plan_week_file.replace(".md", ""))
    if re.match(rf"^{stem} - \d{{4}}-wk\d{{1,2}}\.md$", name):
        return True
    return False if re.match(rf"^{stem} - .+\.md$", name) else None


def time_log_path(month: str) -> Path:
    """The log for a month: beside the plan while it runs, then in Past/Time.

    A finished month still beside the plan is used where it is, until the next
    settle moves it."""
    name = f"Time Log - {month}.md"
    here, past = config.vault_path / name, config.past_time_path / name
    if month >= date.today().strftime("%Y-%m"):
        return here
    return here if here.exists() and not past.exists() else past


def _move(src: Path, dst: Path) -> bool:
    """Move one file without ever replacing a different one. True if it left."""
    if dst.exists():
        if dst.read_bytes() != src.read_bytes():
            log.info("Left %s where it is: %s already has a different one", src, dst.parent)
            return False
        src.unlink()  # another installation got there first; same file
        return True
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(src), str(dst))
    return True


def _merge_time_log(src: Path, dst: Path) -> bool:
    """A finished month in both places: an older installation added to it after
    the move. Keep every line of both."""
    from backend.routers.timelog import _format_log, _parse_log
    from backend.vault_io import write_text_guarded
    old, new = (_parse_log(p.read_text(encoding="utf-8")) for p in (dst, src))
    if not new and src.read_text(encoding="utf-8").strip():
        return False  # nothing recognisable in it; not ours to throw away
    merged = old + [e for e in new if e not in old]
    if merged != old:
        write_text_guarded(dst, _format_log(TIME_LOG_RE.match(dst.name).group(1), merged))
    src.unlink()
    return True


def _candidates() -> list[tuple[Path, Path]]:
    """Every (file, destination) that is not where it belongs yet."""
    out: list[tuple[Path, Path]] = []
    month = date.today().strftime("%Y-%m")
    for folder in (config.archive_path, config.vault_path):
        if not folder.is_dir():
            continue
        for p in sorted(folder.iterdir()):
            if not p.is_file() or is_conflict_copy(p):
                continue
            dated, log_month = _week_name(p.name), TIME_LOG_RE.match(p.name)
            # A dated week beside the plan is next week's, waiting its turn:
            # the rollover owns it
            if dated is False or (dated and folder != config.vault_path):
                out.append((p, config.past_weeks_path / p.name))
            elif log_month and log_month.group(1) < month:
                out.append((p, config.past_time_path / p.name))
    return out


def settle() -> list[str]:
    """Move what is finished into Past/. Returns the names that moved."""
    from backend.models import BUCKET_SCHEMA_VERSION

    # No settings to be read means a vault that is brand new, or one still
    # arriving by sync: either way its folders are not known yet, and stamping
    # it would write a settings file over the real one.
    if not config.has_vault_settings or not (config.vault_path / config.plan_week_file).exists():
        return []
    if config.bucket_schema_marker > BUCKET_SCHEMA_VERSION:
        return []
    moved: list[str] = []
    try:
        config.stamp_bucket_schema(BUCKET_SCHEMA_VERSION)
        for src, dst in _candidates():
            try:
                if TIME_LOG_RE.match(src.name) and dst.exists():
                    done = _merge_time_log(src, dst)
                else:
                    done = _move(src, dst)
            except OSError as e:
                log.warning("Could not move %s: %s", src, e)
                continue
            if done:
                moved.append(src.name)
    except OSError as e:
        log.warning("Vault not stamped, so nothing was moved: %s", e)
        return []
    if moved:
        log.info("Moved %d finished file(s) to %s", len(moved), config.past_folder)
    return moved
