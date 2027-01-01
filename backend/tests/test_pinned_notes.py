"""Pinned notes: the vault browser's Pinned list, kept in the vault settings.

The routes existed for months with nothing behind them in Config, and the
client swallows the error, so these go through the API.
"""

import pytest

from backend.config import config

URL = "/api/vault/pinned-notes"


@pytest.fixture(autouse=True)
def no_legacy_pins(monkeypatch):
    monkeypatch.setattr(config, "_fallback_pinned_notes", None)


def _reread():
    config._vault_cfg_cache = None
    config._vault_cfg_mtime = None


def test_nothing_pinned_is_an_empty_list(client):
    r = client.get(URL)
    assert r.status_code == 200
    assert r.json() == {"pinned": []}


def test_a_pin_survives_a_restart_and_keeps_its_order(client):
    pins = ["2-Areas/b.md", "1-Projects/a.md"]
    assert client.put(URL, json={"pinned": pins}).json() == {"pinned": pins}
    _reread()
    assert client.get(URL).json() == {"pinned": pins}


def test_saving_pins_leaves_other_settings_alone(client):
    config._save_vault_settings({"contexts": {"work": ["acme"]}, "someaddon": {"enabled": True}})
    client.put(URL, json={"pinned": ["a.md"]})
    _reread()
    assert config.contexts == {"work": ["acme"]}
    assert config.addon_settings == {"someaddon": {"enabled": True}}


def test_saving_note_tabs_keeps_the_pins(client):
    client.put(URL, json={"pinned": ["a.md"]})
    config.save_notes({"max_open": 7})
    _reread()
    assert config.pinned_notes == ["a.md"]


def test_pins_from_config_yaml_show_until_the_vault_has_its_own(client, monkeypatch):
    monkeypatch.setattr(config, "_fallback_pinned_notes", ["old.md"])
    assert client.get(URL).json() == {"pinned": ["old.md"]}
    client.put(URL, json={"pinned": []})
    _reread()
    # Unpinning the last one must not bring the old pin back
    assert client.get(URL).json() == {"pinned": []}


def test_duplicates_and_a_broken_hand_edit_are_tolerated(client):
    many = [f"{i}.md" for i in range(12)]
    assert client.put(URL, json={"pinned": ["0.md", *many]}).json()["pinned"] == many[:10]
    config._save_vault_settings({"pinned_notes": ["a.md", None, 3, "  "]})
    assert client.get(URL).json() == {"pinned": ["a.md"]}
