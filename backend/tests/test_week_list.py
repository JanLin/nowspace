"""The week picker's calendar asks which weeks exist.

GET /plan/weeks lists the weeks that have a file — the archive, this week,
and next week once it has been created. The calendar greys out everything
else, so a jump back through the months lands on a week that opens instead
of on a 404 from /plan/week.
"""

from datetime import date, timedelta

from backend.config import config


def _label(d: date) -> str:
    iso = d.isocalendar()
    return f"{iso[0]}-wk{iso[1]:02d}"


def _archive(vault):
    p = config.archive_path
    p.mkdir(parents=True, exist_ok=True)
    return p


def test_lists_the_archive_and_this_week(vault, client):
    archive = _archive(vault)
    (archive / "Plan Week - 2026-wk40.md").write_text("##### Mon 28\n", encoding="utf-8")
    (archive / "Plan Week - 2026-wk41.md").write_text("##### Mon 5\n", encoding="utf-8")

    r = client.get("/plan/weeks")
    assert r.status_code == 200, r.text
    body = r.json()

    assert "2026-wk40" in body["weeks"]
    assert "2026-wk41" in body["weeks"]
    # This week is always offered: Plan Week.md *is* this week, and the
    # rollover seam runs on read, so a stale file is about to become it.
    assert body["current"] == _label(date.today())
    assert body["current"] in body["weeks"]


def test_a_week_with_no_file_is_not_offered(vault, client):
    archive = _archive(vault)
    (archive / "Plan Week - 2026-wk40.md").write_text("##### Mon 28\n", encoding="utf-8")

    weeks = client.get("/plan/weeks").json()["weeks"]
    assert "2026-wk39" not in weeks
    # Nothing unrelated in the folder gets mistaken for a week either.
    (archive / "Some meeting note.md").write_text("hello\n", encoding="utf-8")
    assert client.get("/plan/weeks").json()["weeks"] == weeks


def test_next_week_appears_once_it_has_been_created(vault, client):
    _archive(vault)
    nxt = _label(date.today() + timedelta(weeks=1))
    assert nxt not in client.get("/plan/weeks").json()["weeks"]

    (config.vault_path / f"Plan Week - {nxt}.md").write_text("##### Mon 1\n", encoding="utf-8")
    assert nxt in client.get("/plan/weeks").json()["weeks"]


def test_a_week_numbered_without_padding_is_still_found(vault, client):
    # Older archives wrote "wk8"; the label is normalised so the calendar
    # matches it, and /plan/week looks for both spellings when opening it.
    archive = _archive(vault)
    (archive / "Plan Week - 2026-wk8.md").write_text("##### Mon 16\n", encoding="utf-8")
    assert "2026-wk08" in client.get("/plan/weeks").json()["weeks"]
