"""Carried work lands beside the group it belongs to.

Reported 2026-12-08: tasks carried into a week were appended to the end of
the target day regardless of their group. The week writer opens a new
"* Group:" header whenever the group changes between two consecutive tasks,
so a carried "Rotary:" task landing after an "Admin:" task produced a second
"* Rotary:" section further down the page. The subject was split in two and
the only remedy was dragging the task back up by hand.

These tests go through the route rather than the helpers, because the defect
was in how the insert was wired, not in how a group is parsed.
"""

import pytest

from backend.config import config, DEFAULT_PLAN_FOLDER, SETTINGS_FILE_NAME, SETTINGS_SEARCH_FOLDERS


@pytest.fixture
def planned(vault, monkeypatch):
    """A vault whose current week already has two groups on Monday."""
    p = vault / SETTINGS_SEARCH_FOLDERS[0] / SETTINGS_FILE_NAME
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(
        "# Nowspace Configuration\n\n```yaml\n"
        "plan:\n  folder: 0-Plan\n  archive_folder: 4-Archive/a0-Plan\n```\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(config, "_plan_folder_override", None)
    monkeypatch.setattr(config, "_legacy_plan_folder", DEFAULT_PLAN_FOLDER)
    plan_dir = vault / "0-Plan"
    plan_dir.mkdir(exist_ok=True)
    (plan_dir / "Plan Week.md").write_text(
        "## Goals\n- \n\n"
        "##### Mon 1\n"
        "* Rotary:\n"
        "\t- [ ] B1: book the venue\n"
        "* Admin:\n"
        "\t- [ ] C1: file the receipts\n"
        "\n#### Notes\n",
        encoding="utf-8",
    )
    return plan_dir


def _monday(plan_dir):
    """The Monday block of the written week file."""
    text = (plan_dir / "Plan Week.md").read_text(encoding="utf-8")
    after = text.split("##### Mon 1", 1)[1]
    return after.split("#####", 1)[0].split("#### Notes", 1)[0]


def test_carried_task_joins_its_existing_group(planned, client):
    r = client.post("/plan/carry-forward", json={
        "tasks": [{"text": "Rotary: chase the caterer", "day": "monday",
                   "subtasks": [], "focused": False, "waiting": False, "priority": "B"}],
        "offset": 0,
    })
    assert r.status_code == 200, r.text

    monday = _monday(planned)
    # One Rotary section, not two: the group stays a single block.
    assert monday.count("* Rotary:") == 1, monday
    # And the carried task sits inside it, above the next group's header.
    rotary = monday.split("* Rotary:", 1)[1].split("* Admin:", 1)[0]
    assert "chase the caterer" in rotary, monday


def test_carried_task_matches_the_groups_existing_spelling(planned, client):
    r = client.post("/plan/carry-forward", json={
        "tasks": [{"text": "rotary: chase the caterer", "day": "monday",
                   "subtasks": [], "focused": False, "waiting": False, "priority": "B"}],
        "offset": 0,
    })
    assert r.status_code == 200, r.text

    monday = _monday(planned)
    # "rotary" adopts "Rotary" — a case variant would open a second section
    # for what the reader sees as one group.
    assert monday.count("* Rotary:") == 1, monday
    assert "* rotary:" not in monday, monday


def test_a_group_the_day_lacks_still_goes_on_the_end(planned, client):
    r = client.post("/plan/carry-forward", json={
        "tasks": [{"text": "Garden: order bulbs", "day": "monday",
                   "subtasks": [], "focused": False, "waiting": False, "priority": "B"}],
        "offset": 0,
    })
    assert r.status_code == 200, r.text

    monday = _monday(planned)
    assert monday.count("* Garden:") == 1, monday
    # Appended after the groups already there, rather than splitting one.
    assert monday.index("* Garden:") > monday.index("* Admin:"), monday


def test_an_ungrouped_task_is_unaffected(planned, client):
    r = client.post("/plan/carry-forward", json={
        "tasks": [{"text": "ring the dentist", "day": "monday",
                   "subtasks": [], "focused": False, "waiting": False, "priority": "B"}],
        "offset": 0,
    })
    assert r.status_code == 200, r.text

    monday = _monday(planned)
    assert "ring the dentist" in monday, monday
    assert monday.count("* Rotary:") == 1, monday
    assert monday.count("* Admin:") == 1, monday


def test_a_group_with_steps_lands_in_an_empty_day(planned, client):
    """Moving a whole group to next week sends several tasks at once, often to
    a day with nothing in it. The first used to go in as a bare dict there,
    and a task with steps then failed the write with a 500."""
    plan = planned / "Plan Week.md"
    plan.write_text(plan.read_text(encoding="utf-8").replace(
        "\n#### Notes\n", "\n##### Tue 2\n\n#### Notes\n"), encoding="utf-8")

    def task(text, steps=()):
        return {"text": text, "day": "tuesday", "focused": False, "waiting": False,
                "priority": "B", "subtasks": [{"text": s, "done": False} for s in steps]}

    r = client.post("/plan/carry-forward", json={
        "tasks": [task("Club: first", ["ring the hall"]), task("Club: second"),
                  task("Club: third", ["one", "two"])],
        "offset": 0,
    })
    assert r.status_code == 200, r.text
    tuesday = plan.read_text(encoding="utf-8").split("##### Tue 2", 1)[1].split("#### Notes", 1)[0]
    assert tuesday.count("* Club:") == 1, tuesday
    order = [tuesday.index(w) for w in ("first", "ring the hall", "second", "third", "one", "two")]
    assert order == sorted(order), tuesday
