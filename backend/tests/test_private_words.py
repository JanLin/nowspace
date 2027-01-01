"""The local private-words check blocks files, messages and pushes.

Every word here is invented; the real list never enters the repository.
"""
import os
import subprocess
import sys
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "private_words.py"
LIST = "private-words.local.txt"


def run(cwd, *args):
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_SYSTEM=os.devnull,
               GIT_AUTHOR_NAME="t", GIT_AUTHOR_EMAIL="t@example.com",
               GIT_COMMITTER_NAME="t", GIT_COMMITTER_EMAIL="t@example.com")
    return subprocess.run(args, cwd=cwd, env=env, capture_output=True, text=True)


def ok(cwd, *args):
    r = run(cwd, *args)
    assert r.returncode == 0, r.stdout + r.stderr
    return r


@pytest.fixture
def repo(tmp_path):
    root = tmp_path / "repo"
    root.mkdir()
    ok(root, "git", "init", "-q", "-b", "main")
    (root / ".gitignore").write_text(LIST + "\n")
    (root / "a.txt").write_text("hello\n")
    (root / LIST).write_text("# customers\nZorblax\n*quuxly*\n")
    ok(root, "git", "add", ".")
    ok(root, "git", "commit", "-qm", "start")
    ok(tmp_path, "git", "init", "-q", "--bare", "remote.git")
    ok(root, "git", "remote", "add", "origin", str(tmp_path / "remote.git"))
    ok(root, sys.executable, str(SCRIPT), "install")
    ok(root, "git", "push", "-q", "origin", "main")
    return root


def blocked(r):
    assert r.returncode != 0, r.stdout + r.stderr
    assert "Private words:" in r.stderr, r.stderr
    assert "zorblax" not in r.stderr.lower()  # the report never repeats the word
    return r.stderr


def commit_file(root, text, *flags, message="change", name="a.txt"):
    (root / name).write_text(text, encoding="utf-8")
    ok(root, "git", "add", name)
    return run(root, "git", "commit", "-qm", message, *flags)


def test_blocks_a_file(repo):
    assert "a.txt:2: matches line 2" in blocked(commit_file(repo, "x\ncall ZORBLAX today\n"))


def test_blocks_a_message_and_allows_a_clean_commit(repo):
    assert "commit message:1" in blocked(commit_file(repo, "x\n", message="Call zorblax"))
    ok(repo, "git", "commit", "-qm", "Call Acme")


def test_whole_word_unless_starred(repo):
    assert commit_file(repo, "zorblaxian\n").returncode == 0
    blocked(commit_file(repo, "see zorblax_notes\n"))
    assert "line 3" in blocked(commit_file(repo, "QuuxlyConnect\n"))


def test_blocks_a_file_name_and_the_list_itself(repo):
    (repo / "Zorblax.png").write_bytes(b"\0")
    ok(repo, "git", "add", "Zorblax.png")
    r = run(repo, "git", "commit", "-qm", "x")
    assert r.returncode != 0 and "the name matches" in r.stderr
    ok(repo, "git", "rm", "-q", "--cached", "Zorblax.png")
    ok(repo, "git", "add", "-f", LIST)
    assert "must never be committed" in blocked(run(repo, "git", "commit", "-qm", "x"))


def test_worktree_uses_the_main_checkouts_list(repo):
    tree = repo.parent / "tree"
    ok(repo, "git", "worktree", "add", "-q", "-b", "side", str(tree))
    blocked(commit_file(tree, "zorblax\n"))


def test_push_catches_what_skipped_the_commit_hooks(repo):
    # Added and removed again: the final files are clean, the history is not
    assert commit_file(repo, "zorblax\n", "--no-verify").returncode == 0
    assert commit_file(repo, "clean\n").returncode == 0
    assert "changes in" in blocked(run(repo, "git", "push", "origin", "main"))
    ok(repo, "git", "reset", "-q", "--hard", "origin/main")
    ok(repo, "git", "commit", "-qm", "zorblax", "--allow-empty", "--no-verify")
    assert "message of" in blocked(run(repo, "git", "push", "origin", "main"))


def test_push_catches_branch_and_tag_names(repo):
    r = run(repo, "git", "push", "origin", "main:refs/heads/zorblax-fix")
    assert r.returncode != 0 and "the name matches" in r.stderr
    ok(repo, "git", "tag", "-a", "v1", "-m", "for zorblax")
    assert "tag refs/tags/v1" in blocked(run(repo, "git", "push", "origin", "v1"))


def test_removing_an_already_published_word_can_be_pushed(repo):
    assert commit_file(repo, "zorblax\n", "--no-verify").returncode == 0
    ok(repo, "git", "push", "-q", "--no-verify", "origin", "main")
    assert commit_file(repo, "Acme\n").returncode == 0
    ok(repo, "git", "push", "-q", "origin", "main")


def test_missing_list_blocks(repo):
    (repo / LIST).unlink()
    assert "no private words found" in blocked(commit_file(repo, "y\n"))


def test_install_leaves_other_hooks_alone(repo):
    hook = repo / ".git" / "hooks" / "pre-commit"
    hook.write_text("#!/bin/sh\n")
    r = run(repo, sys.executable, str(SCRIPT), "install")
    assert r.returncode == 1 and hook.read_text() == "#!/bin/sh\n"
