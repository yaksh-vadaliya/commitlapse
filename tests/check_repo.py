#!/usr/bin/env python3
"""Check commitlapse against git itself on one repository.

    check_repo.py COMMITLAPSE REPO [--fast]

For both readers: the commits equal `git log --first-parent --reverse`, every change has the counts
of `git log --numstat` (or the same net change, since diff methods can pair lines differently), and
the file sizes after the last commit equal the real files. Then: both readers agree, and two
exports are identical.
"""
import json
import subprocess
import sys


def run(*args):
    done = subprocess.run(args, capture_output=True)
    if done.returncode:
        sys.exit(f"{' '.join(args)}\n{done.stderr.decode()}")
    return done.stdout


def git(repo, *args):
    return run("git", "-c", "core.quotePath=false", "-C", repo, *args).decode("utf8", "replace")


def read_export(raw):
    """Commits as (id, summary, {path: (kind, added, removed)}), and the final size of each file."""
    lines = raw.decode().split("\n")
    paths, sizes, commits = [], {}, []
    for line in filter(None, lines[1:]):
        c = json.loads(line)
        changes = {}
        for ref, kind, *counts in c["c"]:
            if isinstance(ref, str):
                paths.append(ref)
            path = ref if isinstance(ref, str) else paths[ref]
            changes[path] = (kind, *counts)
            added, removed = counts or (0, 0)
            if kind == "D":
                del sizes[path]
            else:
                sizes[path] = (0 if kind == "A" else sizes[path]) + added - removed
                assert sizes[path] >= 0, f"negative size: {path}"
        commits.append((c["id"], c["msg"], changes))
    assert json.loads(lines[0])["commits"] == len(commits)
    return commits, sizes


def git_numstat(repo):
    out, commits = git(repo, "log", "--first-parent", "-m", "--reverse", "--numstat", "--no-renames", "-z", "--format=tformat:%x01"), []
    for field in out.split("\0"):
        field = field.lstrip("\n")
        if field == "\1":
            commits.append({})
        elif field:
            added, removed, path = field.split("\t", 2)
            commits[-1][path] = (added, removed)
    return commits


def main():
    commitlapse, repo = sys.argv[1:3]
    fast = "--fast" in sys.argv
    flags = ["--fast"] if fast else []
    log = [l.split(" ", 1) for l in git(repo, "log", "--first-parent", "--reverse", "--format=%H %s").splitlines()]
    want = None if fast else git_numstat(repo)
    failures, exports = [], []
    for reader in ("blood", "git"):
        raw = run(commitlapse, "export", repo, "--reader", reader, "-o", "-", *flags)
        exports.append(raw)
        if raw != run(commitlapse, "export", repo, "--reader", reader, "-o", "-", *flags):
            failures.append(f"{reader}: two exports differ")
        commits, sizes = read_export(raw)
        if [(i, m) for i, m, _ in commits] != [(h[:7], m) for h, m in log]:
            failures.append(f"{reader}: commits differ from git log")
        same = net = flips = 0
        for (cid, _, ours), theirs in zip(commits, want or []):
            if set(ours) != set(theirs):
                failures.append(f"{reader}: {cid} changed files differ: {set(ours) ^ set(theirs)}")
                continue
            for path, (added, removed) in theirs.items():
                counts = ours[path][1:]
                if added == "-":
                    flips += bool(counts)  # turned from text to binary or back
                elif counts == (int(added), int(removed)):
                    same += 1
                elif counts and counts[0] - counts[1] == int(added) - int(removed):
                    net += 1
                else:
                    failures.append(f"{reader}: {cid} {path}: {counts}, git says {added} {removed}")
        if not fast:
            empty = run("git", "-C", repo, "hash-object", "-t", "tree", "/dev/null").decode().strip()
            real = {}
            for field in filter(None, git(repo, "diff", "--numstat", "--no-renames", "-z", empty, "HEAD").split("\0")):
                added, _, path = field.split("\t", 2)
                real[path] = 0 if added == "-" else int(added)
            wrong = {p for p in real.keys() | sizes.keys() if real.get(p) != sizes.get(p)}
            if wrong:
                failures.append(f"{reader}: final sizes differ: {sorted(wrong)[:5]}")
        print(f"  {reader:5} {len(commits):,} commits, identical counts {same:,}, same net {net:,}, text/binary flips {flips}")
    a, b = (read_export(e) for e in exports)
    if a[1] != b[1] or [c[:2] for c in a[0]] != [c[:2] for c in b[0]]:
        failures.append("the two readers disagree")
    for f in failures[:10]:
        print("  FAIL", f)
    sys.exit(bool(failures))


main()
