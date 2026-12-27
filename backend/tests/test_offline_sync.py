"""Edits made offline, merged into files that moved on meanwhile."""

import copy
import random
from datetime import date, timedelta

import pytest

from backend.config import config
from backend.models import BUCKET_SCHEMA_VERSION
from backend.offline_merge import Merge, merge_order, merge_steps

DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]


def label(offset=0):
    y, w, _ = (date.today() + timedelta(weeks=offset)).isocalendar()
    return f"{y}-wk{w:02d}"


def write_week(name, week_label, **tasks):
    config.vault_path.mkdir(parents=True, exist_ok=True)
    lines = ["## Goals", "- Ship it", "", f"Week {week_label}", ""]
    for d in DAYS:
        lines += [f"##### {d} 1", *tasks.get(d, [])]
    lines += ["", "#### Notes", "Kept as it is", ""]
    path = config.vault_path / name
    path.write_text("\n".join(lines), encoding="utf-8")
    return path


@pytest.fixture
def week(client):
    return write_week(config.plan_week_file, label(), Mon=["- [ ] A1: Call Anna", "- [ ] B1: Write report"],
                      Tue=["* Rotary:", "\t- [ ] A1: Book room"])


def read_days(client, offset=0):
    """As the client holds them: every task with its own handle."""
    days = client.get(f"/plan/week?offset={offset}").json()["days"]
    n = 0
    for d in days:
        for t in d["tasks"]:
            n += 1
            t["k"] = f"k{n}"
    return days


def day(days, name):
    return next(d for d in days if d["day"].startswith(name))["tasks"]


def sync_week(client, base, mine, week_label=None):
    r = client.post("/plan/sync", json={
        "schema_version": BUCKET_SCHEMA_VERSION,
        "weeks": [{"week_label": week_label or f"Week {label()}", "base": base, "mine": mine}]})
    assert r.status_code == 200, r.text
    return r.json()["weeks"][0]


def new(text, **kw):
    return {"text": text, "priority": "B", **kw}


def texts(days, name):
    return [t["text"] for t in day(days, name)]


# ── Week ─────────────────────────────────────────────────────────

def test_changes_to_different_tasks_are_both_kept(week, client):
    base = read_days(client)
    mine = copy.deepcopy(base)
    day(mine, "mon")[0]["done"] = True
    day(mine, "wed").append(new("Buy milk"))
    week.write_text(week.read_text().replace("Write report", "Write report\n- [ ] C1: From the Mac"))

    out = sync_week(client, base, mine)

    now = read_days(client)
    assert out["conflicts"] == []
    assert day(now, "mon")[0]["done"] is True
    assert texts(now, "mon") == ["Call Anna", "Write report", "From the Mac"]
    assert texts(now, "wed") == ["Buy milk"]
    assert "- Ship it" in week.read_text() and "Kept as it is" in week.read_text()


def test_ticked_here_and_moved_there(week, client):
    base = read_days(client)
    mine = copy.deepcopy(base)
    day(mine, "mon")[0]["done"] = True
    write_week(config.plan_week_file, label(), Mon=["- [ ] B1: Write report"], Fri=["- [ ] A1: Call Anna"])

    sync_week(client, base, mine)

    now = read_days(client)
    assert texts(now, "mon") == ["Write report"]
    assert [(t["text"], t["done"]) for t in day(now, "fri")] == [("Call Anna", True)]


def test_renamed_here_and_ticked_there_is_one_task(week, client):
    base = read_days(client)
    mine = copy.deepcopy(base)
    day(mine, "mon")[0]["text"] = "Completely different words"
    week.write_text(week.read_text().replace("- [ ] A1: Call Anna", "- [x] A1: Call Anna"))

    sync_week(client, base, mine)

    assert [(t["text"], t["done"]) for t in day(read_days(client), "mon")] == [
        ("Completely different words", True), ("Write report", False)]


def test_text_changed_in_both_places_asks_and_the_answer_lands(week, client):
    base = read_days(client)
    mine = copy.deepcopy(base)
    day(mine, "mon")[0]["text"] = "Call Anna at noon"
    week.write_text(week.read_text().replace("Call Anna", "Call Anna tonight"))

    out = sync_week(client, base, mine)

    [c] = out["conflicts"]
    assert (c["mine"], c["task"]["text"]) == ("Call Anna at noon", "Call Anna tonight")
    assert texts(read_days(client), "mon")[0] == "Call Anna tonight"

    # "Keep this device's" is itself a sync of one renamed task
    one = lambda text: [{"day": c["day"], "tasks": [{**c["task"], "text": text, "k": "x"}]}]
    sync_week(client, one(c["task"]["text"]), one(c["mine"]))
    now = read_days(client)
    assert texts(now, "mon") == ["Call Anna at noon", "Write report"]
    assert texts(now, "tue") == ["Rotary: Book room"]


def test_deleted_here_but_edited_there_stays(week, client):
    base = read_days(client)
    mine = copy.deepcopy(base)
    del day(mine, "mon")[0]
    del day(mine, "mon")[0]
    week.write_text(week.read_text().replace("- [ ] A1: Call Anna", "- [x] A1: Call Anna"))

    sync_week(client, base, mine)
    assert texts(read_days(client), "mon") == ["Call Anna"]


def test_sending_the_same_edits_twice_changes_nothing(week, client):
    base = read_days(client)
    mine = copy.deepcopy(base)
    day(mine, "mon")[0]["text"] = "Something else entirely"
    day(mine, "mon").insert(0, new("Added offline", subtasks=[{"text": "one", "done": True}]))
    del day(mine, "tue")[0]

    sync_week(client, base, mine)
    once = week.read_text()
    sync_week(client, base, mine)
    assert week.read_text() == once


def test_the_week_ended_meanwhile(client):
    old = f"Week {label(-1)}"
    write_week(config.plan_week_file, label(-1), Mon=["- [ ] A1: Call Anna"])
    base = [{"day": "monday", "tasks": [{**new("Call Anna", priority="A"), "k": "1"}]}]
    mine = [{"day": "monday", "tasks": [{**new("Call Anna", priority="A"), "k": "1", "done": True}]}]
    client.get("/plan/week?offset=0")  # another device opens the new week first

    out = sync_week(client, base, mine, old)

    assert out["finished"] is True
    assert day(read_days(client, -1), "mon")[0]["done"] is True
    assert all(not d["tasks"] for d in read_days(client))


def test_syncing_before_the_rollover_does_not_need_the_archive(client):
    write_week(config.plan_week_file, label(-1), Mon=["- [ ] A1: Call Anna"])
    base = [{"day": "monday", "tasks": [{**new("Call Anna", priority="A"), "k": "1"}]}]
    mine = copy.deepcopy(base)
    mine[0]["tasks"][0]["done"] = True
    assert sync_week(client, base, mine, f"Week {label(-1)}")["finished"] is False
    assert day(read_days(client, -1), "mon")[0]["done"] is True


def test_a_missing_week_file_is_made_again(client):
    sync_week(client, [], [{"day": "monday", "tasks": [new("Kept")]}], f"Week {label(1)}")
    assert texts(read_days(client, 1), "mon") == ["Kept"]


def test_a_recurring_task_ticked_late_is_credited(week, client, monkeypatch):
    from backend import recurrence
    seen = []
    monkeypatch.setattr(recurrence, "load_templates", lambda: ["t"])
    monkeypatch.setattr(recurrence, "credit_completions", lambda content, t: seen.append(content))
    write_week(config.plan_week_file, label(-1), Mon=["- [ ] A1: Pay rent ~rabc123", "- [x] B1: Old ~rdef456"])
    from backend.routers.plan import _auto_transition_if_needed
    _auto_transition_if_needed()
    seen.clear()
    base = read_days(client, -1)
    mine = copy.deepcopy(base)
    day(mine, "mon")[0]["done"] = True
    sync_week(client, base, mine, f"Week {label(-1)}")
    assert len([s for s in seen if "~rabc123" in s and "~rdef456" not in s]) == 1


# ── Bucket ───────────────────────────────────────────────────────

@pytest.fixture
def funnel(client, monkeypatch):
    path = config.vault_path / config.plan_week_bucket_file
    path.write_text(
        "# Planning Bucket\n\n- Home:\n"
        "\t- Paint fence ~w2650 ~ia00001\n"
        "\t- B: Fix tap ~w2650 ~ia00002 ~e:s\n", encoding="utf-8")
    return path


def read_bucket(client):
    r = client.get("/plan/bucket").json()
    for i, t in enumerate(r["tasks"]):
        t["k"] = f"b{i}"
    return {"tasks": r["tasks"], "pinned_groups": r["pinned_groups"]}


def sync_bucket(client, base, mine):
    r = client.post("/plan/sync", json={"schema_version": BUCKET_SCHEMA_VERSION,
                                        "bucket": {"base": base, "mine": mine}})
    assert r.status_code == 200, r.text
    return r.json()["bucket"]


def names(client):
    from backend.offline_merge import core_text
    return [core_text(t["text"]) for t in read_bucket(client)["tasks"]]


def test_bucket_edits_merge_by_identity(funnel, client):
    base = read_bucket(client)
    mine = copy.deepcopy(base)
    mine["tasks"][0]["text"] = mine["tasks"][0]["text"].replace("Paint fence", "Paint the whole house")
    mine["tasks"].append({"text": "Captured in the tunnel"})
    mine["pinned_groups"].append("Home")
    funnel.write_text(funnel.read_text().replace("\t- Paint fence", "\t- A: Paint fence")
                      + "- Added on the Mac\n", encoding="utf-8")

    out = sync_bucket(client, base, mine)
    assert out == {"conflicts": [], "refused": []}
    now = read_bucket(client)
    assert sorted(names(client)) == ["Added on the Mac", "Captured in the tunnel",
                                     "Home: Fix tap", "Home: Paint the whole house"]
    assert now["tasks"][0]["priority"] == "A" and "~ia00001" in now["tasks"][0]["text"]
    assert now["pinned_groups"] == ["Home"]

    once = funnel.read_text()
    sync_bucket(client, base, mine)
    assert funnel.read_text() == once


def test_bucket_text_conflict_keeps_the_identity(funnel, client):
    base = read_bucket(client)
    mine = copy.deepcopy(base)
    mine["tasks"][0]["text"] = mine["tasks"][0]["text"].replace("fence", "gate")
    funnel.write_text(funnel.read_text().replace("fence", "wall"))
    [c] = sync_bucket(client, base, mine)["conflicts"]
    assert "Paint gate" in c["mine"] and "~ia00001" in c["mine"]
    one = lambda text: {"tasks": [{**c["task"], "text": text, "k": "x"}]}
    sync_bucket(client, one(c["task"]["text"]), one(c["mine"]))
    assert names(client) == ["Home: Paint gate", "Home: Fix tap"]


def test_shaping_filled_up_meanwhile_refuses_only_that(funnel, client):
    base = read_bucket(client)
    mine = copy.deepcopy(base)
    mine["tasks"][0].update(stage="binding", question="Which colour?")
    mine["tasks"].append({"text": "New one", "stage": "binding", "question": "Is it?"})
    mine["tasks"][1]["priority"] = "A"
    funnel.write_text(funnel.read_text() + "".join(
        f"- Item {n} ~ib0000{n} ~s:binding\n\t- ? Why {n}?\n" for n in range(config.binding_limit)))

    out = sync_bucket(client, base, mine)

    assert len(out["refused"]) == 2 and all("Shaping holds at most" in r["reason"] for r in out["refused"])
    now = {t["text"].split(" ~")[0]: t for t in read_bucket(client)["tasks"]}
    assert now["Home: Paint fence"]["stage"] == "captured"
    assert now["New one"]["stage"] == "captured"      # the thought itself is never refused
    assert now["Home: Fix tap"]["priority"] == "A"
    assert sum(t["stage"] == "binding" for t in now.values()) == config.binding_limit


def test_an_unsized_item_cannot_become_ready_this_way(funnel, client):
    base = read_bucket(client)
    mine = copy.deepcopy(base)
    mine["tasks"][0]["stage"] = "ready"
    [r] = sync_bucket(client, base, mine)["refused"]
    assert "size" in r["reason"]


def test_stage_changed_in_both_places_keeps_the_files(funnel, client):
    base = read_bucket(client)
    mine = copy.deepcopy(base)
    mine["tasks"][0].update(stage="binding", question="Which colour?")
    funnel.write_text(funnel.read_text().replace("~ia00001", "~ia00001 ~s:dormant ~wake:2030-01-01"))
    out = sync_bucket(client, base, mine)
    assert len(out["refused"]) == 1
    assert read_bucket(client)["tasks"][0]["stage"] == "dormant"


def test_an_out_of_date_client_is_refused(funnel, client):
    r = client.post("/plan/sync", json={"schema_version": 1, "bucket": {"base": {}, "mine": {}}})
    assert r.status_code == 422


# ── The merge itself ─────────────────────────────────────────────

def test_steps_and_order():
    a, b, c = ("a", False), ("b", False), ("c", False)
    merged = merge_steps([a, b], [("a", True), b, c], [("b", True), a])
    assert {(x["text"], x["done"]) for x in merged} == {("a", True), ("b", True), ("c", False)}
    assert merge_steps([a, b], [b], [a, b, c]) == [{"text": "b", "done": False}, {"text": "c", "done": False}]
    # Reordered here, added to there; and the other way round
    assert merge_order([1, 2, 3], [3, 1, 2], [1, 2, 4, 3]) == [3, 1, 2, 4]
    assert merge_order([1, 2], [1, 2, 9], [2, 1]) == [2, 9, 1]


def _edit(rng, items, who, n):
    out = copy.deepcopy(items)
    for i in range(n):
        op = rng.choice(["add", "tick", "rename", "delete", "move", "prio", "order"])
        if op == "add" or not out:
            out.insert(rng.randint(0, len(out)), {"text": f"{who} new {rng.random()}", "day": rng.choice("ab"),
                                                  "done": False, "priority": "B", "subtasks": []})
            continue
        t = rng.choice(out)
        if op == "tick": t["done"] = not t["done"]
        elif op == "rename": t["text"] = f"{who} name {rng.random()}"
        elif op == "delete": out.remove(t)
        elif op == "move": t["day"] = rng.choice("ab")
        elif op == "prio": t["priority"] = rng.choice("ABCD")
        else: rng.shuffle(out)
    return out


@pytest.mark.parametrize("seed", range(300))
def test_nothing_is_lost_and_twice_is_once(seed):
    rng = random.Random(seed)
    base = [{"text": f"task {i} {rng.random()}", "day": rng.choice("ab"), "done": False,
             "priority": "B", "subtasks": [], "k": f"k{i}"} for i in range(rng.randint(0, 6))]
    mine = _edit(rng, base, "mine", rng.randint(0, 6))
    theirs = _edit(rng, base, "theirs", rng.randint(0, 6))
    for t in theirs:
        t.pop("k", None)
    first = Merge(base, mine, theirs, bucket=False)
    have = {t["text"] for t in first.items} | {c["mine"] for c in first.conflicts}
    for side in (mine, theirs):
        for t in side:
            if "new" in t["text"] or "name" in t["text"]:
                assert t["text"] in have
    again = Merge(base, mine, first.items, bucket=False)
    strip = lambda items: sorted((t["text"], t["done"], t["day"], t["priority"]) for t in items)
    assert len(again.items) == len(first.items)
    assert {t["text"] for t in again.items} == {t["text"] for t in first.items}
    if theirs == [{k: v for k, v in b.items() if k != "k"} for b in base]:
        assert strip(first.items) == strip(mine)
