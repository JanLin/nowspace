"""A day's notes: what is written comes back whole, on the right day, and two
versions of it are merged without losing either."""

import random

import pytest

from backend.config import config
from backend.models import BUCKET_SCHEMA_VERSION
from backend.offline_merge import merge_text
from backend.tests.test_offline_sync import label, write_week


@pytest.fixture
def week(client):
    return write_week(config.plan_week_file, label(), Mon=["- [ ] A1: Call Anna"])


def put(client, day, content):
    assert client.put("/plan/notes", json={"day": day, "content": content}).status_code == 200


def notes(client, day):
    return client.get(f"/plan/notes?day={day}").json()["content"]


def sync(client, base, mine, day="friday", week_label=None):
    r = client.post("/plan/notes/sync", json={
        "week_label": week_label or f"Week {label()}", "day": day, "base": base, "mine": mine})
    assert r.status_code == 200, r.text
    return r.json()


# ── Headings inside a note ───────────────────────────────────────────

@pytest.mark.parametrize("note", [
    "a\n#### Decisions\nb", "a\n# Agenda for Monday\nb", "a\n## Monday\nb", "a\n### Tue 5\nb",
    "a\n##### Sub\nb", "a\n# Sun and sat\nb", "#### First\nb", "x\n---\ny",
])
def test_a_note_keeps_its_own_headings(client, week, note):
    put(client, "monday", "Monday's own")
    for _ in range(3):
        put(client, "friday", note)
    assert notes(client, "friday") == note
    assert notes(client, "monday") == "Monday's own"
    client.post("/plan/notes/append", json={"day": "friday", "entry": "later", "timestamp": False})
    assert notes(client, "friday").split() == (note + "\nlater").split()
    assert "Call Anna" in week.read_text() and "Kept as it is" in week.read_text()


def test_a_day_heading_typed_into_a_note_does_not_end_it(client, week):
    put(client, "friday", "a\n##### Monday\nb")
    assert notes(client, "friday") == "a\n###### Monday\nb"
    assert notes(client, "monday") == ""


@pytest.mark.parametrize("heading", ["### Monday", "##### Mon 5", "##### Monday 5 January", "##### Monday (off)"])
def test_day_headings_written_by_hand_are_still_found(client, week, heading):
    week.write_text(week.read_text() + f"\n{heading}\nby hand\n{heading.replace('Mon', 'Tues')}\nnext\n")
    assert notes(client, "monday") == "by hand"
    assert notes(client, "tuesday") == "next"
    put(client, "monday", "changed")
    assert (notes(client, "monday"), notes(client, "tuesday")) == ("changed", "next")


# ── Saving with what it started from ─────────────────────────────────

def test_a_save_replaces_what_it_started_from(client, week):
    put(client, "friday", "one")
    assert sync(client, "one\n", "one\ntwo\n") == {"status": "saved", "content": "one\ntwo"}
    assert notes(client, "friday") == "one\ntwo"


def test_sending_it_twice_changes_nothing(client, week):
    sync(client, "", "hello")
    before = week.read_text()
    assert sync(client, "", "hello")["status"] == "unchanged"
    assert week.read_text() == before


def test_text_written_elsewhere_meanwhile_is_kept(client, week):
    put(client, "friday", "start\nend")
    put(client, "friday", "from the Mac\nstart\nend")
    assert sync(client, "start\nend", "start\nend\nfrom the phone")["content"] == \
        "from the Mac\nstart\nend\nfrom the phone"
    # the answer got lost, and it is sent again
    assert sync(client, "start\nend", "start\nend\nfrom the phone")["status"] == "unchanged"


def test_a_note_as_large_as_they_get(client, week):
    base = "\n".join(f"Line {i} with some words in it" if i % 4 else "" for i in range(1, 8000))
    put(client, "friday", base)
    put(client, "friday", "top\n" + base)
    assert sync(client, base, base + "\nbottom")["content"] == "top\n" + base + "\nbottom"


def test_a_week_that_closed_meanwhile_gets_its_notes(client, week):
    past = config.past_weeks_path / f"Plan Week - {label(-1)}.md"
    past.parent.mkdir(parents=True)
    write_week(past, label(-1))
    sync(client, "", "late", week_label=f"Week {label(-1)}")
    assert "late" in past.read_text()
    assert notes(client, "friday") == ""


def test_the_answer_names_the_week(client, week):
    assert label() in client.get("/plan/notes?day=friday").json()["week_label"]
    assert label() in client.get("/plan/notes").json()["week_label"]


def test_not_a_day_or_a_week(client, week):
    for body in ({"week_label": label(), "day": "someday"}, {"week_label": "?", "day": "friday"}):
        assert client.post("/plan/notes/sync", json={**body, "base": "", "mine": "x"}).status_code == 400


# ── The merge ────────────────────────────────────────────────────────

@pytest.mark.parametrize("base, mine, theirs, merged", [
    ("a", "a", "b", "b"),
    ("a", "b", "a", "b"),
    ("a\nb\nc", "A\nb\nc", "a\nb\nC", "A\nb\nC"),
    ("a", "a mine", "a theirs", "a theirs\na mine"),
    ("", "mine", "theirs", "theirs\nmine"),
    ("a\nb", "a", "a\nb2", "a\nb2"),            # deleted here, changed there
    ("a\nb", "a\nb2", "a", "a\nb2"),
    ("a", "a\nx\ny", "a\nx", "a\nx\ny"),
])
def test_merge(base, mine, theirs, merged):
    assert merge_text(base, mine, theirs) == merged


def test_no_line_written_on_either_side_is_ever_lost():
    rng = random.Random(7)
    for _ in range(1500):
        base = [rng.choice("abcd") for _ in range(rng.randint(0, 7))]

        def edited(tag):
            out = list(base)
            for n in range(rng.randint(0, 3)):
                at = rng.randint(0, len(out))
                out[at:at + rng.randint(0, 2)] = [f"{tag}{n}"]
            return out

        mine, theirs = edited("m"), edited("t")
        merged = merge_text(*("\n".join(x) for x in (base, mine, theirs)))
        have = merged.split("\n")
        assert all(x in have for x in mine + theirs if x[0] in "mt" and len(x) == 2), (base, mine, theirs, merged)
        assert merge_text("\n".join(base), "\n".join(mine), merged) == merged, (base, mine, theirs, merged)
