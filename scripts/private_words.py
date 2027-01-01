#!/usr/bin/env python3
"""Keep private words (customers, people) out of this public repository.

The words live in `private-words.local.txt`, which git ignores. Put it in the
main checkout and every linked worktree uses it too; a worktree may add a list
of its own. One word or phrase per line, `#` starts a comment line:

    Somename       the whole word, in any case
    *somename*     also inside a longer word, such as SomenameConnect

    python3 scripts/private_words.py check      read every tracked file now
    python3 scripts/private_words.py install    block commits and pushes

`install` copies this file into the repository's shared hooks folder, so it
covers every worktree, whatever branch is checked out there. Run it again
after changing this file. CI never runs the check: it has no list.

Reports say where a word is and which line of the list it matches, never the
word itself, so the output is safe to paste. A missing or empty list blocks.

Not read: pictures, clips and other binary files (their names are), and what
only a merge commit's own conflict resolution added and a later one removed.
"""
import re
import subprocess
import sys
from pathlib import Path

LIST = "private-words.local.txt"
HOOKS = ("pre-commit", "pre-merge-commit", "commit-msg", "pre-push")
MARK = "# installed by scripts/private_words.py"
SCISSORS = "# ------------------------ >8 ------------------------"
MEDIA = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".icns", ".mp4",
         ".mov", ".webm", ".pdf", ".woff", ".woff2")


class SetupError(Exception):
    pass


def git(*args, data=None):
    r = subprocess.run(["git", *args], input=data, stdout=subprocess.PIPE,
                       stderr=subprocess.PIPE)
    if r.returncode:
        raise SetupError(f"git {args[0]} failed: {r.stderr.decode('utf-8', 'replace').strip()}")
    return r.stdout


def text_of(blob):
    if blob[:2] in (b"\xff\xfe", b"\xfe\xff"):
        return blob.decode("utf-16", "replace")
    return "" if b"\0" in blob[:8000] else blob.decode("utf-8", "replace")


def list_files():
    """This worktree's list, then the main checkout's (git lists that first)."""
    here = Path(git("rev-parse", "--show-toplevel").decode().rstrip("\n"))
    first = git("worktree", "list", "--porcelain").decode().splitlines()[0]
    main = Path(first[len("worktree "):])
    return [root / LIST for root in dict.fromkeys((here, main))]


def load_rules():
    """[(pattern, where the word is listed)]"""
    rules, paths = [], list_files()
    for path in paths:
        if not path.is_file():
            continue
        for n, line in enumerate(text_of(path.read_bytes()).lstrip("\ufeff").splitlines(), 1):
            word = line.strip()
            core = word.strip("*").strip()
            if not core or word.startswith("#"):
                continue
            # An underscore separates words here, unlike in \b
            before = "" if word.startswith("*") else r"(?<![^\W_])"
            after = "" if word.endswith("*") else r"(?![^\W_])"
            rules.append((re.compile(before + re.escape(core) + after, re.I), f"line {n} of {path}"))
    if not rules:
        raise SetupError(f"no private words found. Put one per line in {paths[-1]}")
    return rules


def scan(text, where, rules):
    return [f"{where}:{n}: matches {source}"
            for n, line in enumerate(text.splitlines(), 1)
            for rule, source in rules if rule.search(line)]


def scan_name(name, what, rules):
    return [f"{what} {name}: the name matches {source}" for rule, source in rules if rule.search(name)]


def scan_tree(rules, commit=None):
    """Every file in a commit, or in the index (what is about to be committed)."""
    raw = git("ls-tree", "-r", "-z", "--full-tree", commit) if commit else git("ls-files", "-s", "-z", "--full-name", ":/")
    found, blobs = [], []
    for entry in raw.decode("utf-8", "surrogateescape").split("\0")[:-1]:
        meta, path = entry.split("\t", 1)
        fields = meta.split()
        found += scan_name(path, "file", rules)
        if Path(path).name == LIST:
            found.append(f"file {path}: the word list itself must never be committed")
        if fields[0] != "160000" and not path.lower().endswith(MEDIA):  # 160000: a submodule
            blobs.append((fields[2] if commit else fields[1], path))
    out = git("cat-file", "--batch", data="".join(f"{sha}\n" for sha, _ in blobs).encode())
    at = 0
    for _, path in blobs:
        end = out.index(b"\n", at)
        size = int(out[at:end].split()[2])
        found += scan(text_of(out[end + 1:end + 1 + size]), path, rules)
        at = end + 1 + size + 1
    return found


def scan_message(text, rules):
    # Comment lines are read too: with `-m`, git keeps them in the message.
    # Below the scissors is the diff that `git commit -v` shows, never kept.
    return scan(text.split(SCISSORS)[0], "commit message", rules)


def scan_push(remote, updates, rules):
    """What a push would publish: names, every new commit, and the final files."""
    known = remote in git("remote").decode().split("\n")
    found = []
    for update in updates:
        _, sha, ref, remote_sha = update.split()
        if not sha.strip("0"):
            continue  # deleting a branch publishes nothing
        found += scan_name(ref, "branch or tag", rules)
        if git("cat-file", "-t", sha).strip() == b"tag":
            found += scan(text_of(git("cat-file", "tag", sha)), f"tag {ref}", rules)
        have = [f"--remotes={remote}" if known else "--remotes"]
        if remote_sha.strip("0") and not subprocess.run(
                ["git", "cat-file", "-e", remote_sha], stderr=subprocess.DEVNULL).returncode:
            have.append(remote_sha)
        for commit in git("rev-list", sha, "--not", *have).decode().split():
            short = commit[:9]
            found += scan(text_of(git("log", "-1", "--format=%B", commit)), f"message of {short}", rules)
            # Only added lines: a commit that removes a word must be pushable
            diff = git("diff-tree", "-p", "-U0", "--root", "--no-commit-id", "--no-color",
                       "--no-ext-diff", "--no-textconv", commit).decode("utf-8", "replace")
            added = "\n".join(l[1:] for l in diff.split("\n") if l.startswith("+"))
            found += [f"{hit} (an added line)" for hit in scan(added, f"changes in {short}", rules)]
        found += scan_tree(rules, sha)
    return list(dict.fromkeys(found))


def install():
    load_rules()  # a hook without a list would block everything
    if subprocess.run(["git", "config", "core.hooksPath"], stdout=subprocess.DEVNULL).returncode == 0:
        raise SetupError("core.hooksPath is set, so git ignores the shared hooks folder. Nothing installed")
    folder = Path(git("rev-parse", "--git-common-dir").decode().rstrip("\n")).resolve() / "hooks"
    taken = [h for h in HOOKS if (folder / h).exists() and MARK not in (folder / h).read_text(errors="replace")]
    if taken:
        raise SetupError(f"{folder} already has its own {', '.join(taken)}. Nothing installed")
    folder.mkdir(exist_ok=True)
    (folder / "private_words.py").write_bytes(Path(__file__).read_bytes())
    for hook in HOOKS:
        path = folder / hook
        path.write_text(f'#!/bin/sh\n{MARK}\nexec python3 "$(dirname "$0")/private_words.py" {hook} "$@"\n')
        path.chmod(0o755)
    print(f"Installed in {folder}, for every worktree of this repository")


def main(args):
    command = args[0] if args else ""
    if command == "install":
        install()
        return 0
    if command not in ("check", *HOOKS):
        print(__doc__)
        return 2
    rules = load_rules()
    if command == "commit-msg":
        found = scan_message(text_of(Path(args[1]).read_bytes()), rules)
    elif command == "pre-push":
        found = scan_push(args[1], sys.stdin.read().splitlines(), rules)
    else:
        found = scan_tree(rules)
    if found:
        print(f"Private words: {command} stopped, {len(found)} found", file=sys.stderr)
        print("\n".join(f"  {hit}" for hit in found).encode("utf-8", "replace").decode(), file=sys.stderr)
        return 1
    if command == "check":
        print(f"No private words in the tracked files ({len(rules)} listed)")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except SetupError as e:
        print(f"Private words: {e}", file=sys.stderr)
        sys.exit(1)
