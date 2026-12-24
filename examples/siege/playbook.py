"""Turn saved defenses into one fixed script, then test it on new seeds."""
import argparse
from collections import Counter, defaultdict
import json
import os
from pathlib import Path
from statistics import mean, median
import subprocess
from time import perf_counter

from .batch import Battles, FIGHTING, HELD
from .tactics import SPELLS


def verify(command, path):
    """Use Rend's ordinary checks for roster, checksum, legal orders and final state."""
    case = json.loads(subprocess.check_output([*command, "replay", str(path.resolve())]))
    if case["verdict"] != "held" or case["tick"] != Battles.tick_limit:
        raise ValueError(f"{path} must be a complete successful defense")
    return case["seed"], [(c["tick"], c["action"], c["x"], c["y"]) for c in case["casts"]]


def vote(demos):
    """Keep one real sequence of times and spells. Only the targets can change."""
    timelines = Counter()
    positions = defaultdict(Counter)
    for casts in demos:
        timelines[tuple(order[:2] for order in casts)] += 1
        for tick, spell, x, y in casts:
            positions[tick, spell][y, x] += 1

    def mode(counts):
        # Resolve ties independently of file order. Locations use reading order.
        return min(counts, key=lambda k: (-counts[k], k))

    book = []
    for tick, spell in mode(timelines):
        y, x = mode(positions[tick, spell])
        book.append((tick, spell, x, y))
    return book


def play(games, first, count, book):
    """None runs the built-in commander. An empty list waits for the entire match."""
    def check(rows):
        for row in rows[:count]:
            if row.status != 1:
                raise RuntimeError(f"Seed {row.seed} refused a step at tick {row.tick}")

    check(games.reset(first, agent=book is None, count=count))
    previous = 0
    for i, (tick, spell, x, y) in enumerate(book or ()):
        # Even simultaneous orders need separate calls to consume the last action.
        if i or tick:
            check(games.step(tick - previous, count=count))
        for slot in range(count):
            if games.scores[slot].phase == FIGHTING:
                games.actions[slot][:] = SPELLS[spell], x, y
        previous = tick
    check(games.step(games.tick_limit - previous, count=count))
    if any(r.phase == FIGHTING for r in games.scores[:count]):
        raise RuntimeError("Incomplete defense")
    return [dict(seed=r.seed, tick=r.tick, held=r.phase == HELD, gate=r.gate,
                 kills=r.kills, losses=r.losses, casts=r.casts) for r in games.scores[:count]]


def evaluate(games, seed, count, book):
    start = perf_counter()
    rows = []
    for offset in range(0, count, games.count):
        rows.extend(play(games, seed + offset, min(games.count, count - offset), book))
    elapsed = perf_counter() - start
    gates = [r["gate"] for r in rows]
    return dict(seconds=elapsed, game_ticks=sum(r["tick"] for r in rows), forecast_ticks=0,
                held=sum(r["held"] for r in rows), full_health=gates.count(1000),
                mean_gate=mean(gates), median_gate=median(gates), min_gate=min(gates), rows=rows)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("cases", type=Path, nargs="+", help="Grand Siege cases, one per demonstration seed")
    p.add_argument("--seed", type=int, default=101, help="first new seed")
    p.add_argument("--games", type=int, default=16)
    p.add_argument("--jobs", type=int, default=8)
    p.add_argument("--save", type=Path, help="save the playbook's weakest defense as a new replay")
    args = p.parse_args()
    if args.games < 1 or args.jobs < 1 or not 0 <= args.seed <= 2**32 - args.games:
        p.error("Use positive counts and a range of unsigned 32-bit seeds")
    if args.save and args.save.exists():
        p.error("Choose a new file for --save")

    with Battles(min(args.games, args.jobs, os.cpu_count() or 1)) as games:
        demo = {}
        for path in args.cases:
            key, casts = verify(games.command, path)
            if key in demo or args.seed <= key < args.seed + args.games:
                p.error(f"Duplicate demonstration or test seed {key}")
            demo[key] = casts
        book = vote(demo.values())
        policies = {"wait": [], "commander": None, "single": demo[min(demo)], "playbook": book}
        report = dict(source_seeds=sorted(demo), single_seed=min(demo), book=book, jobs=games.jobs,
                      results={name: evaluate(games, args.seed, args.games, orders)
                               for name, orders in policies.items()})
        if args.save:
            weakest = min(report["results"]["playbook"]["rows"], key=lambda r: r["gate"])
            if play(games, weakest["seed"], 1, book) != [weakest]:
                raise RuntimeError("The selected defense changed on replay")
            report["replay"] = games.save(0, args.save)
    print(json.dumps(report))


if __name__ == "__main__":
    main()
