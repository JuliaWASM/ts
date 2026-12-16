#!/usr/bin/env python3
"""Check all reachable blobs, paths, commits and package archive entries."""
import argparse
import os
from pathlib import Path, PurePosixPath
import re
import subprocess
import tarfile


RULES = {
    "machine path": re.compile(
        rb'(?:[/]home[/](?!web(?:[/":\x27\s]|$)|user(?:[/":\x27\s]|$))'
        rb'|[/]Users[/]|[/]mnt[/]|[A-Za-z]:\\Users\\|file:[/]{3})'),
    "URL credentials": re.compile(rb'https?://[^/\s"\x27<>]+:[^/\s"\x27<>]+@', re.I),
    "private key": re.compile(rb'-----BEGIN (?:OPENSSH |RSA |EC |DSA |ENCRYPTED )?PRIVATE KEY-----'),
    "credential format": re.compile(
        rb'\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|npm_[A-Za-z0-9]{30,}'
        rb'|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_=-]+\.eyJ[A-Za-z0-9_=-]+\.[A-Za-z0-9_=-]{16,})\b'),
}


def git(*args):
    return subprocess.check_output(["git", *args])


def content(rule_label, data, denied, *, blob=False):
    for name, rule in RULES.items():
        if rule.search(data):
            raise SystemExit(f"{rule_label}: {name}")
    lowered = data.lower()
    if any(term in lowered for term in denied):
        raise SystemExit(f"{rule_label}: denylist match")
    if blob:
        data.decode("utf-8")
        if b"\0" in data or len(data) > 1_000_000:
            raise SystemExit(f"{rule_label}: binary or oversized file")


def history(denied):
    refs = git("for-each-ref", "--format=%(refname)")
    content("refs", refs, denied)
    entries = git("rev-list", "--objects", "--all").splitlines()
    blobs = commits = 0
    with subprocess.Popen(["git", "cat-file", "--batch"], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as cat:
        try:
            for entry in entries:
                oid, _, path = entry.partition(b" ")
                content(f"{oid.decode()} path", path, denied)
                cat.stdin.write(oid + b"\n")
                cat.stdin.flush()
                _, kind, size = cat.stdout.readline().split()
                data = cat.stdout.read(int(size))
                cat.stdout.read(1)
                if kind in (b"blob", b"commit", b"tag"):
                    content(oid.decode(), data, denied, blob=kind == b"blob")
                if kind == b"commit":
                    for name in git("ls-tree", "-r", "--name-only", "-z", oid.decode()).split(b"\0"):
                        content(f"{oid.decode()} tree path", name, denied)
                blobs += kind == b"blob"
                commits += kind == b"commit"
        finally:
            cat.stdin.close()
    print(f"History: {commits} commits and {blobs} unique blobs across all reachable objects")


def archives(paths, denied):
    for path in paths:
        count = 0
        with tarfile.open(path, "r:gz") as archive:
            for member in archive:
                posix = PurePosixPath(member.name)
                if not member.isfile() or not posix.parts or posix.parts[0] != "package" or ".." in posix.parts:
                    raise SystemExit(f"{path.name}: unexpected archive member type or path")
                content(f"{path.name} member name", member.name.encode(), denied)
                content(f"{path.name} member {count + 1}", archive.extractfile(member).read(), denied, blob=True)
                count += 1
        print(f"Archive {path.name}: {count} paths and file bodies")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archives-only", action="store_true")
    parser.add_argument("archive", nargs="*", type=Path)
    options = parser.parse_args()
    file = os.environ.get("JULIAW_PRIVACY_DENY_FILE")
    denied = [line.strip().lower() for line in Path(file).read_bytes().splitlines() if line.strip()] if file else []
    if not options.archives_only:
        history(denied)
    archives(options.archive, denied)
    print(f"Privacy scan passed with {len(denied)} additional local deny terms")


if __name__ == "__main__":
    main()
