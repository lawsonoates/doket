"""Compare Doket's Bun builds, optionally alongside Blood."""

import argparse
import json
import os
import subprocess
from pathlib import Path
from statistics import median
from tempfile import TemporaryDirectory
from time import perf_counter_ns


def fixtures(root):
    home = root / "issues"
    home.mkdir()
    issues = [home / f"ENG-{n}" for n in range(100, 600)]
    issue = issues[0]
    files = [issue / f"note-{n:03}.md" for n in range(500)]
    for directory in reversed(issues):
        directory.mkdir()
    for file in reversed(files):
        file.touch()

    payload = bytes(range(256)) * 4096
    (root / "input.bin").write_bytes(payload)

    def structured(items):
        return json.dumps(items, separators=(",", ":"), ensure_ascii=False)

    directories = [{"issue": d.name, "path": str(d)} for d in issues]
    artifacts = [{"issue": issue.name, "name": f.name, "path": str(f)} for f in files]
    yield "path", home, None
    yield "path ENG-100", issue, None
    yield "path ENG-100 note-000.md", files[0], None
    yield "ls", "\n".join(d.name for d in issues), None
    yield "ls --json", structured(directories), None
    yield "ls ENG-100", "\n".join(map(str, files)), None
    yield "ls ENG-100 --json", structured(artifacts), None
    yield "new ENG-1 notes.md", home / "ENG-1" / "notes.md", b""
    yield "add ENG-1 input.bin", home / "ENG-1" / "input.bin", payload


def validate(result, expected, output, data, root):
    if result.returncode or result.stderr or result.stdout != expected:
        raise SystemExit(
            f"{result.args}: exit {result.returncode}, stderr={result.stderr[:300]!r}, "
            f"stdout={result.stdout[:120]!r}, expected={expected[:120]!r}"
        )
    if data is None:
        return
    if output.is_symlink() or output.stat().st_nlink != 1 or output.read_bytes() != data:
        raise SystemExit(f"{result.args}: invalid file at {output}")
    if result.args[1] == "add" and (root / "input.bin").read_bytes() != data:
        raise SystemExit(f"{result.args}: changed source")
    # Restore the same absent issue and absolute paths for the next invocation.
    output.unlink()
    output.parent.rmdir()


def compare(binaries, root, runs):
    env = dict(os.environ, HOME=str(root), ISSUE_HOME=str(root / "issues"))
    labels = list(binaries)
    print(f"500 issues, 500 files in ENG-100, 1 MiB input; medians of {runs} runs after 2 warmups")
    print(f"{'command':26}", *(f"{label + ' ms':>16}" for label in labels))
    for command, output, data in fixtures(root):
        expected = f"{output}\n".encode()
        samples = {label: [] for label in binaries}
        for i in range(-2, runs):
            # Rotate the starting build, reversing direction after each full cycle.
            cycle, offset = divmod(i, len(labels))
            order = labels[offset:] + labels[:offset]
            if cycle % 2:
                order.reverse()
            for label in order:
                args = [binaries[label], *command.split()]
                start = perf_counter_ns()
                result = subprocess.run(args, cwd=root, env=env, capture_output=True)
                elapsed = perf_counter_ns() - start

                validate(result, expected, output, data, root)
                if i >= 0:
                    samples[label].append(elapsed)
        times = [median(values) / 1e6 for values in samples.values()]
        print(f"{command:26}", *(f"{ms:16.3f}" for ms in times), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("bun", type=Path)
    parser.add_argument("aot", type=Path)
    parser.add_argument("blood", type=Path, nargs="?")
    parser.add_argument("--trim", type=Path)
    parser.add_argument("--bytecode", type=Path)
    parser.add_argument("--bytecode-trim", type=Path)
    parser.add_argument("--aot-trim", type=Path)
    parser.add_argument("--runs", type=int, default=30, help="samples per median (default: 30)")
    args = parser.parse_args()
    if args.runs < 1:
        parser.error("--runs must be positive")
    paths = {"Bun": args.bun, "Trim": args.trim, "Bytecode": args.bytecode,
             "Bytecode+trim": args.bytecode_trim, "AOT": args.aot,
             "AOT+trim": args.aot_trim, "Blood": args.blood}
    binaries = {label: path.resolve(strict=True) for label, path in paths.items() if path}
    for label, binary in binaries.items():
        print(f"{label}: {binary} ({binary.stat().st_size:,} bytes)")
    with TemporaryDirectory(prefix="doket-bench-") as temp:
        compare(binaries, Path(temp).resolve(), args.runs)


if __name__ == "__main__":
    main()
