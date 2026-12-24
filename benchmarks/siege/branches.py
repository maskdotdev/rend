"""Time one external decision across the same 756 possible placements, after setup."""
import argparse
from contextlib import contextmanager
from hashlib import sha256
import json
from pathlib import Path
from statistics import median
import subprocess
import sys
from time import perf_counter

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from examples.siege.batch import Battles, ROOT, ROSTERS
from examples.siege.tactics import AIMS, Outcome, prepare, explore, scan, SPELLS


@contextmanager
def session(fighters, seed, at, *, survey=True):
    """Run the resident Wasm game with or without its targeting suggestions."""
    with subprocess.Popen([str(ROOT / "rend"), "siege", *ROSTERS[fighters], "session"],
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as proc:
        def call(op, **fields):
            if not survey:
                fields["survey"] = False
            print(json.dumps(dict(op=op, **fields)), file=proc.stdin, flush=True)
            reply = json.loads(proc.stdout.readline())
            if not reply["ok"]:
                raise RuntimeError(reply.get("message", "Invalid session response"))
            return reply
        try:
            call("reset", seed=seed)
            if at:
                call("advance", ticks=at)
            call("mark", name="start")
            def run(spell, ticks):
                rows = []
                for x, y in AIMS:
                    call("restore", name="start")
                    call("cast", action=spell, x=x, y=y)
                    d = call("advance", ticks=ticks)
                    phase = ("fighting", "held", "breached").index(d["verdict"])
                    rows.append(Outcome(d["tick"], phase, d["gate"], d["kills"], d["losses"]))
                return rows
            yield run
        finally:
            proc.stdin.close()
    if proc.returncode:
        raise RuntimeError("Session failed")


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--fighters", type=int, choices=list(ROSTERS), default=100000)
    p.add_argument("--seed", type=int, default=1234)
    p.add_argument("--at", type=int, default=600)
    p.add_argument("--ticks", type=int, default=1)
    p.add_argument("--spell", choices=SPELLS, default="fire")
    p.add_argument("--jobs", type=int, default=15)
    p.add_argument("--worlds", type=int, default=32)
    p.add_argument("--maps", action="store_true", help="also compute two dense population planes")
    p.add_argument("--session", action="store_true", help="also time the line-oriented JSON interface")
    p.add_argument("--scores", action="store_true", help="also time the JSON interface with survey:false")
    p.add_argument("--warmup", action="store_true", help="verify one first scan outside the median")
    p.add_argument("--repeats", type=int, default=1, help="timed scans of the same prepared checkpoint per mode")
    args = p.parse_args()
    if args.repeats < 1 or not 1 <= args.jobs <= len(AIMS):
        p.error("Use a positive repeat count and 1 to 756 jobs")
    if not 1 <= args.ticks <= 3600 or not 0 <= args.at < 3600 or not 1 <= args.worlds <= len(AIMS):
        p.error("Invalid horizon, starting tick or pool size")

    reference = None
    def measure(name, run, jobs, storage):
        nonlocal reference
        setup = perf_counter() - start
        times = []
        for _ in range(args.repeats + int(args.warmup)):
            begin = perf_counter()
            rows = run()
            times.append(perf_counter() - begin)
            if reference is None:
                reference = rows
            if reference != rows:
                raise RuntimeError(f"Different outcomes for {name} on scan {len(times)}")
        warmup = times.pop(0) if args.warmup else None
        elapsed = median(times)
        print(json.dumps(dict(mode=name, fighters=args.fighters, seed=args.seed, at=args.at,
                              ticks=args.ticks, spell=args.spell, jobs=jobs, storage_bytes=storage,
                              setup_seconds=setup, warmup_seconds=warmup, samples_seconds=times,
                              scan_seconds=elapsed,
                              placements=len(rows), placements_per_second=len(rows) / elapsed,
                              simulated_ticks=sum(r.tick - args.at for r in rows),
                              distinct_outcomes=len(set(rows)),
                              checksum=sha256(json.dumps(rows).encode()).hexdigest())), flush=True)

    for name, wanted, survey in [("session", args.session, True), ("session-scores", args.scores, False)]:
        if not wanted:
            continue
        start = perf_counter()
        with session(args.fighters, args.seed, args.at, survey=survey) as run:
            measure(name, lambda: run(args.spell, args.ticks), 1, None)
    for name, worlds, jobs in [("one", 1, 1), ("batch-one-job", args.worlds, 1), ("batch", args.worlds, args.jobs)]:
        start = perf_counter()
        with Battles(worlds, jobs=jobs, fighters=args.fighters, maps=args.maps) as group:
            prepare(group, args.seed, args.at)
            measure(name + ("-maps" if args.maps else ""), lambda: explore(group, SPELLS[args.spell], args.ticks),
                    group.jobs, group.storage_bytes)
    # Match the queue, outputs, checkpoint and Python calls exactly.
    # Only the number of workers changes between these two scans.
    fork_runs = [("forks", args.jobs)]
    if args.jobs > 1:
        fork_runs.insert(0, ("forks-one-job", 1))
    for name, jobs in fork_runs:
        start = perf_counter()
        with Battles(1, fighters=args.fighters, maps=args.maps) as parent:
            prepare(parent, args.seed, args.at)
            with parent.forks(len(AIMS), jobs=jobs) as forks:
                measure(name + ("-maps" if args.maps else ""), lambda: scan(forks, SPELLS[args.spell], args.ticks),
                        forks.jobs, parent.storage_bytes + forks.storage_bytes)


if __name__ == "__main__":
    main()
