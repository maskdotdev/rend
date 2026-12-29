"""Ask where a spell makes the most difference, then replay that choice."""
import argparse
import json
import subprocess
from pathlib import Path
from time import perf_counter
from typing import NamedTuple

from .batch import Battles, FIRE, FROST, RALLY, ROOT, ROSTERS

SPELLS = {"fire": FIRE, "frost": FROST, "rally": RALLY}
# The exact aim points of the built-in Blood commander, in reading order.
AIMS = tuple((196 + 32 * col, 160 + 32 * row) for row in range(18) for col in range(42))


class Outcome(NamedTuple):
    tick: int
    phase: int
    gate: int
    kills: int
    losses: int

    @classmethod
    def read(cls, score):
        if score.status != 1:
            raise RuntimeError(f"World returned status {score.status}")
        return cls(score.tick, score.phase, score.gate, score.kills, score.losses)

    def rank(self):
        return self.gate, self.kills, -self.losses


def prepare(game, seed, at):
    game.reset(seed, count=1)
    start = Outcome.read(game.step(at, count=1)[0])
    if start.phase:
        raise ValueError(f"The battle already ended at tick {start.tick}")
    game.mark()
    return start


def explore(game, spell, ticks, aims=AIMS):
    """Branch from the last mark. Snapshot five output words before reusing each slot."""
    result = []
    commands = game.actions
    for offset in range(0, len(aims), game.count):
        group = aims[offset:offset + game.count]
        for i, (x, y) in enumerate(group):
            commands[i][:] = spell, x, y
        scores = game.step(ticks, count=len(group), from_mark=True)
        result.extend(Outcome.read(scores[i]) for i in range(len(group)))
    return result


def orders(forks, commands, ticks):
    """One dispatch. Keep all the scores while workers recycle their state."""
    if not 1 <= len(commands) <= forks.count:
        raise ValueError("Choose at least one order and at most one per option")
    for action, command in zip(forks.actions, commands):
        action[:] = command
    scores = forks.step(ticks, count=len(commands))
    return [Outcome.read(scores[i]) for i in range(len(commands))]


def scan(forks, spell, ticks, aims=AIMS):
    return orders(forks, [(spell, x, y) for x, y in aims], ticks)


def compare(game, names, ticks, jobs, persistent):
    """Share the same immutable mark, even when comparing different spells."""
    if persistent:
        fields = {name: explore(game, SPELLS[name], ticks) for name in names}
        return fields, game.jobs, game.count, game.storage_bytes
    size = len(AIMS)
    commands = [(SPELLS[name], x, y) for name in names for x, y in AIMS]
    with game.forks(len(commands), jobs=jobs) as forks:
        results = orders(forks, commands, ticks)
        fields = {name: results[i * size:(i + 1) * size] for i, name in enumerate(names)}
        return fields, forks.jobs, game.count + forks.jobs, game.storage_bytes + forks.storage_bytes


def rank_fields(fields, waiting):
    """Keep the first spell and first aim on a tie, independent of worker order."""
    reports, best = [], {}
    for name, rows in fields.items():
        best[name] = max(zip(AIMS, rows), key=lambda pair: pair[1].rank())
        (x, y), score = best[name]
        reports.append(dict(spell=name, best=dict(x=x, y=y, **score._asdict()),
                            better_than_waiting=sum(r.rank() > waiting.rank() for r in rows)))
    winner = max(best, key=lambda name: best[name][1].rank())
    target, expected = best[winner]
    return reports, winner, target, expected


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--fighters", type=int, choices=list(ROSTERS), default=100000)
    p.add_argument("--seed", type=int, default=1234)
    p.add_argument("--at", type=int, default=600, help="tick to issue the order")
    p.add_argument("--ticks", type=int, default=60, help="how long to follow each placement")
    p.add_argument("--spell", choices=[*SPELLS, "all"], default="fire")
    p.add_argument("--worlds", type=int, help="use batches of N persistent worlds instead of disposable forks")
    p.add_argument("--jobs", type=int, default=8, help="worker limit, including the calling thread")
    p.add_argument("--save", type=Path, help="write the verified best replay to a new JSON file")
    p.add_argument("--table", type=Path, help="write all the results to a new JSON file")
    p.add_argument("--page", type=Path, help="export an offline Grand Siege map with playable decisions")
    args = p.parse_args()
    if args.page and (args.fighters != 100000 or args.page.suffix.lower() != ".html"):
        p.error("Use --page FILE.html with 100000 fighters")
    if not (0 <= args.at < 3600 and 1 <= args.ticks <= 3600):
        p.error("Choose a starting tick from 0 to 3599 and a horizon from 1 to 3600")
    if args.worlds is not None and not 1 <= args.worlds <= len(AIMS):
        p.error("Choose 1 to 756 simultaneous worlds")
    if not 1 <= args.jobs <= len(AIMS):
        p.error("Choose 1 to 756 workers")
    names = list(SPELLS) if args.spell == "all" else [args.spell]
    with Battles(args.worlds or 1, jobs=args.jobs, fighters=args.fighters) as game:
        start = prepare(game, args.seed, args.at)
        waiting = Outcome.read(game.step(args.ticks, count=1)[0])
        begin = perf_counter()
        fields, jobs, worlds, storage = compare(game, names, args.ticks, args.jobs, bool(args.worlds))
        elapsed = perf_counter() - begin
        reports, winner, target, expected = rank_fields(fields, waiting)
        result = dict(fighters=game.fighters, seed=args.seed, at=args.at, ticks=args.ticks,
                      spell=args.spell, jobs=jobs, worlds=worlds, storage_bytes=storage,
                      mode="batch" if args.worlds else "forks", placements=len(AIMS) * len(fields),
                      simulated_ticks=sum(r.tick - start.tick for rows in fields.values() for r in rows),
                      scan_seconds=elapsed, start=start._asdict(), waiting=waiting._asdict(),
                      best=dict(x=target[0], y=target[1], **expected._asdict()),
                      better_than_waiting=sum(r["better_than_waiting"] for r in reports))
        if len(reports) > 1:
            result["fields"] = reports
            result["best"]["spell"] = winner
        if args.save:
            # The winning slot may be long gone. Re-run just that choice and
            # ask the ordinary player to check the entire case from its seed.
            if explore(game, SPELLS[winner], args.ticks, [target]) != [expected]:
                raise RuntimeError("The winning order changed on replay")
            result["replay"] = game.save(0, args.save)
    if args.table or args.page:
        def records(name):
            return [[*point, *row] for point, row in zip(AIMS, fields[name])]

        data = {**result, "columns": ["x", "y", *Outcome._fields]}
        if len(reports) > 1:
            data["fields"] = [dict(r, rows=records(r["spell"])) for r in reports]
        else:
            data["rows"] = records(args.spell)
        table = json.dumps(data)
        if args.table:
            with args.table.open("x", encoding="utf-8") as file:
                file.write(table + "\n")
        if args.page:
            subprocess.run([str(ROOT / "rend"), "siege", "tactics", str(args.page.resolve())],
                           input=table, text=True, check=True)
            result["page"] = str(args.page)
    print(json.dumps(result))


if __name__ == "__main__":
    main()
