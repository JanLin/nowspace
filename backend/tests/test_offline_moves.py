"""Tasks moved between the bucket and a week, or between weeks, offline."""

import copy
import os
import random

import pytest

from backend.config import config
from backend.models import BUCKET_SCHEMA_VERSION
from backend.offline_merge import core_text
from backend.routers import plan as _plan
from backend.tests.test_offline_sync import label, write_week

THIS, NEXT = 0, 1


@pytest.fixture
def plan(client):
    y, w = _plan._week_info_for_offset(1)
    write_week(config.plan_week_file, label(), Mon=["- [ ] A1: Call Anna", "- [ ] B1: Write report ~es"])
    write_week(_plan._next_week_file(y, w).name, label(1), Tue=["- [ ] B1: Plan party"])
    (config.vault_path / config.plan_week_bucket_file).write_text(
        "# Planning Bucket\n\n- Home:\n"
        "\t- Paint fence ~w2650 ~ia00001\n"
        "\t- B: Fix tap ~w2650 ~ia00002 ~e:s\n", encoding="utf-8")
    return Device(client)


class Device:
    """What a client keeps: both versions of each file, and a handle on
    every task."""

    def __init__(self, client):
        self.client = client
        self.read()

    def read(self):
        n = 0
        self.base = {}
        for offset in (THIS, NEXT):
            days = self.client.get(f"/plan/week?offset={offset}").json()["days"]
            self.base[offset] = days
        b = self.client.get("/plan/bucket").json()
        self.base["bucket"] = {"tasks": b["tasks"], "pinned_groups": b["pinned_groups"]}
        for tasks in [*(d["tasks"] for o in (THIS, NEXT) for d in self.base[o]), b["tasks"]]:
            for t in tasks:
                n += 1
                t["k"] = f"k{n}"
        self.mine = copy.deepcopy(self.base)
        self.left = {}

    def day(self, offset, name):
        return next(d for d in self.mine[offset] if d["day"].startswith(name))["tasks"]

    def take(self, where, words):
        lists = [self.mine["bucket"]["tasks"]] if where == "bucket" else [d["tasks"] for d in self.mine[where]]
        for tasks in lists:
            for t in tasks:
                if words in t["text"]:
                    tasks.remove(t)
                    return t
        raise AssertionError(words)

    def schedule(self, words, offset=THIS, day="wed"):
        t = self.take("bucket", words)
        self.left[t["k"]] = t
        task = {**_plan._bucket_task_to_week(_plan.BucketTask(**{k: v for k, v in t.items() if k != "k"})).model_dump(),
                "k": t["k"]}
        self.day(offset, day).append(task)
        return task

    def park(self, words, offset=THIS):
        t = self.take(offset, words)
        item = _plan._week_task_to_bucket(_plan.Task(**{k: v for k, v in t.items() if k != "k"})).model_dump()
        item.update(k=t["k"], text=core_text(item["text"]))
        self.mine["bucket"]["tasks"].append(item)
        return item

    def sync(self):
        r = self.client.post("/plan/sync", json={
            "schema_version": BUCKET_SCHEMA_VERSION,
            "weeks": [{"week_label": f"Week {label(o)}", "base": self.base[o], "mine": self.mine[o]}
                      for o in (THIS, NEXT) if self.base[o] != self.mine[o]],
            "bucket": {"base": self.base["bucket"], "mine": self.mine["bucket"], "left": self.left}
            if self.base["bucket"] != self.mine["bucket"] or self.left else None})
        assert r.status_code == 200, r.text
        return r.json()


def path(where):
    if where == "bucket":
        return config.vault_path / config.plan_week_bucket_file
    if where == THIS:
        return config.vault_path / config.plan_week_file
    return _plan._next_week_file(*_plan._week_info_for_offset(1))


def change(where, old, new):
    text = path(where).read_text()
    assert old in text
    path(where).write_text(text.replace(old, new))


def where_is(client):
    """Every open or done task and where it is."""
    out = []
    for o in (THIS, NEXT):
        for d in client.get(f"/plan/week?offset={o}").json()["days"]:
            out += [(o, d["day"][:3], _plan._strip_bucket_meta(t["text"])) for t in d["tasks"]]
    out += [("bucket", "", _plan._strip_bucket_meta(t["text"])) for t in client.get("/plan/bucket").json()["tasks"]]
    return sorted(out, key=str)


def places(client, words):
    return [(w, d) for w, d, t in where_is(client) if words in t]


def twice(device):
    """Sync, and sync again as after a lost answer."""
    out = device.sync()
    files = [path(w).read_text() for w in ("bucket", THIS, NEXT)]
    device.sync()
    assert [path(w).read_text() for w in ("bucket", THIS, NEXT)] == files
    return out


def test_bucket_to_week(plan, client):
    plan.schedule("Fix tap")
    assert twice(plan)["moves_refused"] == []
    assert places(client, "Fix tap") == [(THIS, "wed")]
    assert "Fix tap ~es" in path(THIS).read_text()
    assert places(client, "Paint fence") == [("bucket", "")]


def test_week_to_bucket_keeps_its_size(plan, client):
    plan.park("Write report")
    twice(plan)
    assert places(client, "Write report") == [("bucket", "")]
    item = next(t for t in client.get("/plan/bucket").json()["tasks"] if "report" in t["text"])
    assert (item["stage"], item["estimate"]) == ("ready", "s") and "~i" in item["text"]


def test_next_week_to_this_week_and_a_push_forward(plan, client):
    t = plan.take(NEXT, "Plan party")
    plan.day(THIS, "fri").append(t)
    anna = plan.day(THIS, "mon")[0]
    plan.day(NEXT, "mon").append({"text": anna["text"], "priority": "A"})
    anna.update(done=True, waiting=True)
    twice(plan)
    assert places(client, "Plan party") == [(THIS, "fri")]
    assert places(client, "Call Anna") == [(THIS, "mon"), (NEXT, "mon")]


def test_edits_made_elsewhere_go_along(plan, client):
    t = plan.schedule("Fix tap")
    t["done"] = True
    change("bucket", "B: Fix tap", "A: Fix the kitchen tap")
    assert twice(plan)["weeks"][0]["conflicts"] == []
    assert places(client, "Fix") == [(THIS, "wed")]
    assert "- [x] A1: Fix the kitchen tap" in path(THIS).read_text()


def test_renamed_in_both_places_asks(plan, client):
    t = plan.schedule("Fix tap")
    t["text"] = t["text"].replace("Fix tap", "Fix the tap upstairs")
    change("bucket", "Fix tap", "Fix the kitchen tap")
    [c] = plan.sync()["weeks"][0]["conflicts"]
    assert "kitchen" in c["task"]["text"] and "upstairs" in c["mine"]
    assert places(client, "Fix") == [(THIS, "wed")]


@pytest.mark.parametrize("there", [
    (THIS, "##### Thu 1", "##### Thu 1\n- [ ] B1: Home: Fix tap ~es"),
    (NEXT, "##### Thu 1", "##### Thu 1\n- [ ] B1: Home: Fix tap ~es")])
def test_moved_elsewhere_too_is_not_doubled(plan, client, there):
    plan.schedule("Fix tap")
    change("bucket", "\t- B: Fix tap ~w2650 ~ia00002 ~e:s\n", "")
    change(*there)
    out = twice(plan)
    assert places(client, "Fix tap") == [(there[0], "thu")]
    assert len(out["moves_refused"]) == (there[0] == NEXT)


def test_renamed_after_it_arrived_is_not_doubled(plan, client):
    plan.park("Write report")
    plan.sync()
    change("bucket", "Write report", "Write the report")
    plan.sync()
    assert places(client, "report") == [("bucket", "")]


def test_deleted_elsewhere_but_moved_here_is_kept(plan, client):
    plan.schedule("Fix tap")
    change("bucket", "\t- B: Fix tap ~w2650 ~ia00002 ~e:s\n", "")
    twice(plan)
    assert places(client, "Fix tap") == [(THIS, "wed")]


def test_no_longer_ready_stays_in_the_bucket(plan, client):
    plan.schedule("Fix tap")["text"] = "Home: Fix both taps ~es"
    change("bucket", "~e:s", "~e:s ~s:dormant ~wake:2030-01-01")
    [r] = twice(plan)["moves_refused"]
    assert "no longer Ready" in r["reason"]
    assert places(client, "Fix both taps") == [("bucket", "")]   # the new name is not lost


def test_the_ready_gate_holds_for_a_client_that_skips_it(plan, client):
    plan.schedule("Paint fence")
    assert "Only Ready" in twice(plan)["moves_refused"][0]["reason"]
    assert places(client, "Paint fence") == [("bucket", "")]
    # nor for one that does not say what the item was
    plan.read()
    plan.schedule("Paint fence")
    plan.left = {}
    assert len(plan.sync()["moves_refused"]) == 1
    assert places(client, "Paint fence") == [("bucket", "")]


def test_no_gate_in_basic_mode(plan, client, monkeypatch):
    monkeypatch.setattr(type(config), "funnel_enabled", property(lambda self: False))
    plan.schedule("Paint fence")
    assert plan.sync()["moves_refused"] == []
    assert places(client, "Paint fence") == [(THIS, "wed")]


def test_sized_offline_then_scheduled(plan, client):
    item = plan.mine["bucket"]["tasks"][0]
    item.update(stage="ready", estimate="m")
    plan.schedule("Paint fence")
    plan.mine["bucket"]["tasks"].append({"text": "New idea", "k": "n1", "stage": "ready", "estimate": "s"})
    plan.schedule("New idea", NEXT)
    plan.mine["bucket"]["tasks"].append({"text": "Vague idea", "k": "n2"})
    plan.schedule("Vague idea", NEXT)
    out = twice(plan)
    assert places(client, "Paint fence") == [(THIS, "wed")]
    assert places(client, "New idea") == [(NEXT, "wed")]
    assert places(client, "Vague idea") == [("bucket", "")] and len(out["moves_refused"]) == 1


def test_ticked_elsewhere_stays_done(plan, client):
    plan.park("Write report")
    change(THIS, "- [ ] B1: Write report", "- [x] B1: Write report")
    assert "ticked off" in twice(plan)["moves_refused"][0]["reason"]
    assert places(client, "Write report") == [(THIS, "mon")]
    assert "- [x] B1: Write report" in path(THIS).read_text()


def test_one_live_copy_of_a_recurring_task(plan, client):
    change(THIS, "Write report ~es", "Write report ~es ~rabc123")
    plan.read()
    plan.park("Write report")
    path("bucket").write_text(path("bucket").read_text() + "- Write report again ~ia00009 ~e:s ~s:ready ~rabc123\n")
    assert "already has a copy" in twice(plan)["moves_refused"][0]["reason"]
    assert places(client, "Write report") == [("bucket", ""), (THIS, "mon")]


def test_there_and_back_again_is_no_change(plan, client):
    before = where_is(client)
    task = plan.schedule("Fix tap")
    plan.park(task["text"])
    twice(plan)
    assert where_is(client) == before and "~ia00002" in path("bucket").read_text()


def test_a_write_that_fails_halfway_is_finished_later(plan, client, monkeypatch):
    plan.schedule("Fix tap")
    plan.park("Write report")
    real = _plan._vault_io.write_text_guarded

    def fail(p, *a, **kw):
        if p == path("bucket"):
            raise OSError("disk")
        return real(p, *a, **kw)
    monkeypatch.setattr(_plan._vault_io, "write_text_guarded", fail)
    with pytest.raises(OSError):
        plan.sync()
    monkeypatch.setattr(_plan._vault_io, "write_text_guarded", real)
    twice(plan)
    assert places(client, "Fix tap") == [(THIS, "wed")]
    assert places(client, "Write report") == [("bucket", "")]


# RANDOM_RUNS=1500 for a longer look after changing the merge
@pytest.mark.parametrize("seed", range(int(os.environ.get("RANDOM_FROM", 0)), int(os.environ.get("RANDOM_RUNS", 80))))
def test_moves_lose_nothing_and_double_nothing(plan, client, seed):
    rng = random.Random(seed)
    write_week(path(THIS).name, label(), Mon=[f"- [ ] B1: alpha{i} {rng.random()} ~es" for i in range(4)])
    write_week(path(NEXT).name, label(1), Tue=[f"- [ ] B1: beta{i} {rng.random()} ~es" for i in range(3)])
    path("bucket").write_text("# Planning Bucket\n\n" + "".join(
        f"- B: gamma{i} {rng.random()} ~w2650 ~ia0000{i} ~e:s\n" for i in range(4)))
    plan.read()
    names = [f"{g}{i} " for g, n in (("alpha", 4), ("beta", 3), ("gamma", 4)) for i in range(n)]

    def act(d):
        for name in rng.sample(names, rng.randint(1, 6)):
            at = next((w for w, _d, t in d_places(d) if name in t), None)
            if at == "bucket":
                d.schedule(name, rng.choice([THIS, NEXT]), rng.choice(["wed", "thu"]))
            elif at is not None and rng.random() < 0.6:
                d.park(name, at)
            elif at is not None:
                d.day(1 - at, "fri").append(d.take(at, name))

    def d_places(d):
        return [(o, "", t["text"]) for o in (THIS, NEXT) for day in d.mine[o] for t in day["tasks"]] + \
               [("bucket", "", t["text"]) for t in d.mine["bucket"]["tasks"]]

    other = Device(client)
    act(plan)
    act(other)
    twice(other)
    twice(plan)
    now = [t for _w, _d, t in where_is(client)]
    assert [sum(n in t for t in now) for n in names] == [1] * len(names)
