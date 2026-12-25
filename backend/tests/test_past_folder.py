"""Finished weeks and months settle in Past/, by themselves and safely.

The questions that matter: does everything end up in one place, is nothing
ever lost or overwritten, and does an installation that does not know the
new place get stopped before it writes?
"""

from datetime import date, timedelta

import pytest

from backend import past
from backend.config import config, SETTINGS_FILE_NAME
from backend.models import BUCKET_SCHEMA_VERSION

MONTH = date.today().strftime("%Y-%m")


def _reload():
    config._vault_cfg_cache = None
    config._vault_cfg_mtime = None


def _week(year, week, note=""):
    return f"## Goals\n- \n\nWeek {year}-wk{week:02d}\n\n##### Mon 1\n- [ ] C1: {note or 'task'}\n\n#### Notes\n"


@pytest.fixture
def home(vault, monkeypatch):
    """Plan in 0-Plan, archive shared with files that are not the plan's."""
    monkeypatch.setattr(config, "_plan_folder_override", None)
    settings = vault / "5-Meta" / "Nowspace" / SETTINGS_FILE_NAME
    settings.parent.mkdir(parents=True)
    settings.write_text(
        "# Settings\n\n```yaml\nplan:\n  folder: 0-Plan\n  archive_folder: 4-Archive/a0-Plan\n"
        "bucket_schema: 4\n```\n", encoding="utf-8")
    plan, archive = vault / "0-Plan", vault / "4-Archive" / "a0-Plan"
    plan.mkdir()
    archive.mkdir(parents=True)
    y, w, _ = date.today().isocalendar()
    ny, nw, _ = (date.today() + timedelta(weeks=1)).isocalendar()
    (plan / "Plan Week.md").write_text(_week(y, w), encoding="utf-8")
    (plan / f"Plan Week - {ny}-wk{nw:02d}.md").write_text(_week(ny, nw), encoding="utf-8")
    (plan / "Plan Week Bucket.md").write_text("- [ ] C: later\n", encoding="utf-8")
    (plan / f"Time Log - {MONTH}.md").write_text(f"# Time Log {MONTH}\n", encoding="utf-8")
    (plan / "Time Log - 2020-01.md").write_text(
        "# Time Log 2020-01\n\n## 2020-01-08\n- 09:00–10:00 work: a\n", encoding="utf-8")
    (archive / "Plan Week - 2020-wk2.md").write_text(_week(2020, 2), encoding="utf-8")
    (archive / "Plan Week - 2020-wk10.md").write_text(_week(2020, 10), encoding="utf-8")
    (archive / "Work-comms 2020-W10.md").write_text("an extension's\n", encoding="utf-8")
    (archive / "Sunday plan.md").write_text("mine\n", encoding="utf-8")
    _reload()
    return vault


def test_weeks_and_months_end_up_in_one_place(home):
    moved = past.settle()
    p = home / "0-Plan" / "Past"
    assert sorted(f.name for f in (p / "Weeks").iterdir()) == [
        "Plan Week - 2020-wk10.md", "Plan Week - 2020-wk2.md"]
    assert [f.name for f in (p / "Time").iterdir()] == ["Time Log - 2020-01.md"]
    assert len(moved) == 3


def test_what_is_in_use_and_what_is_not_ours_stays(home):
    before = {f.name for f in (home / "0-Plan").iterdir()} - {"Time Log - 2020-01.md"}
    past.settle()
    assert {f.name for f in (home / "0-Plan").iterdir()} == before | {"Past"}
    assert {f.name for f in (home / "4-Archive" / "a0-Plan").iterdir()} == {
        "Work-comms 2020-W10.md", "Sunday plan.md"}


def test_the_vault_is_stamped_before_anything_moves(home, monkeypatch):
    """If the stamp cannot be written, an older installation would lose sight
    of the files without being told: so then nothing moves."""
    past.settle()
    assert config.bucket_schema_marker == BUCKET_SCHEMA_VERSION


def test_no_stamp_no_move(home, monkeypatch):
    monkeypatch.setattr(config, "stamp_bucket_schema",
                        lambda _v: (_ for _ in ()).throw(OSError("read-only")))
    assert past.settle() == []
    assert (home / "0-Plan" / "Time Log - 2020-01.md").exists()


def test_a_newer_vault_is_left_alone(home):
    config._save_vault_settings({"bucket_schema": BUCKET_SCHEMA_VERSION + 1})
    assert past.settle() == []
    assert (home / "0-Plan" / "Time Log - 2020-01.md").exists()


def test_settings_that_cannot_be_read_stop_it(home):
    """Mid-sync the settings file can be missing. Stamping then would write a
    new, empty one over everything the vault had configured."""
    f = home / "5-Meta" / "Nowspace" / SETTINGS_FILE_NAME
    f.unlink()
    _reload()
    config._vault_cfg_path = None
    assert past.settle() == []
    assert not f.exists()


def test_the_other_settings_survive_the_stamp(home):
    past.settle()
    _reload()
    assert config.plan_folder == "0-Plan"
    assert config.archive_folder == "4-Archive/a0-Plan"


def test_running_it_again_changes_nothing(home):
    past.settle()
    assert past.settle() == []


def test_a_different_file_is_never_overwritten(home):
    weeks = home / "0-Plan" / "Past" / "Weeks"
    weeks.mkdir(parents=True)
    (weeks / "Plan Week - 2020-wk10.md").write_text(_week(2020, 10, "the other one"), encoding="utf-8")
    past.settle()
    assert "the other one" in (weeks / "Plan Week - 2020-wk10.md").read_text(encoding="utf-8")
    assert (home / "4-Archive" / "a0-Plan" / "Plan Week - 2020-wk10.md").exists()


def test_an_identical_copy_is_just_tidied(home):
    weeks = home / "0-Plan" / "Past" / "Weeks"
    weeks.mkdir(parents=True)
    (weeks / "Plan Week - 2020-wk10.md").write_text(_week(2020, 10), encoding="utf-8")
    past.settle()
    assert not (home / "4-Archive" / "a0-Plan" / "Plan Week - 2020-wk10.md").exists()


def test_conflict_copies_are_not_touched(home):
    c = home / "0-Plan" / "Time Log - 2020-02.sync-conflict-20200301-101010-ABC.md"
    c.write_text("x\n", encoding="utf-8")
    past.settle()
    assert c.exists()


def test_time_added_by_an_older_installation_is_merged_in(home):
    past.settle()
    (home / "0-Plan" / "Time Log - 2020-01.md").write_text(
        "# Time Log 2020-01\n\n## 2020-01-09\n- 11:00–12:00 work: b\n", encoding="utf-8")
    past.settle()
    text = (home / "0-Plan" / "Past" / "Time" / "Time Log - 2020-01.md").read_text(encoding="utf-8")
    assert "work: a" in text and "work: b" in text
    assert not (home / "0-Plan" / "Time Log - 2020-01.md").exists()


def test_the_app_reads_and_edits_an_old_month_where_it_is_now(home, client):
    r = client.get("/time/log?month=2020-01")
    assert [e["text"] for e in r.json()["entries"]] == ["work: a"]
    client.post("/time/add", json={"date": "2020-01-09", "start": "0900", "end": "0930", "text": "work: late"})
    assert len(client.get("/time/log?month=2020-01").json()["entries"]) == 2
    assert not (home / "0-Plan" / "Time Log - 2020-01.md").exists()


def test_a_first_entry_in_an_old_month_goes_to_past(home, client):
    client.post("/time/add", json={"date": "2019-05-02", "start": "0900", "end": "0930", "text": "work: x"})
    assert (home / "0-Plan" / "Past" / "Time" / "Time Log - 2019-05.md").exists()


def test_this_month_stays_beside_the_plan(home, client):
    client.post("/time/start", json={"text": "work: now"})
    assert "work: now" in (home / "0-Plan" / f"Time Log - {MONTH}.md").read_text(encoding="utf-8")


def test_a_week_in_either_place_is_found_once(home):
    from backend.routers.plan import _find_archived_week, _list_archived_week_files
    assert _find_archived_week(2020, 10).parent.name == "a0-Plan"
    past.settle()
    (home / "4-Archive" / "a0-Plan" / "Plan Week - 2020-wk10.md").write_text("Week 2020-wk10\n", encoding="utf-8")
    assert _find_archived_week(2020, 10).parent.name == "Weeks"
    assert [(y, w) for y, w, _p in _list_archived_week_files()] == [(2020, 10), (2020, 2)]


def test_past_goes_along_when_the_plan_folder_moves(home, client):
    past.settle()
    r = client.post("/plan/move-plan-folder", json={"folder": "2-Areas/Planning"})
    assert r.status_code == 200, r.text
    new = home / "2-Areas" / "Planning" / "Past"
    assert (new / "Weeks" / "Plan Week - 2020-wk2.md").exists()
    assert (new / "Time" / "Time Log - 2020-01.md").exists()
    assert not (home / "0-Plan" / "Past").exists()


def test_starting_the_app_is_enough(home):
    from fastapi.testclient import TestClient
    from backend.main import app
    with TestClient(app):
        pass
    assert (home / "0-Plan" / "Past" / "Weeks" / "Plan Week - 2020-wk2.md").exists()
