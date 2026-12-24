"""Defend the gate by trying orders on short forks of the live battle."""
import argparse
import json
from pathlib import Path
from time import perf_counter

from .batch import Battles, FIGHTING, FIRE, FROST, HELD, RALLY, WAIT
from .tactics import AIMS

HORIZON = 180  # three seconds, long enough for a full freeze and thaw
REPLAN = 45    # don't wait a whole cooldown if we decided to save a spell
# The gate is on the left. Check one crowd behind our line (x < 600),
# then up to four on the front (x from 612 to 868 on the 32-pixel grid).
ZONES = ((range(13), 1), (range(13, 22), 4))
PRICE = {WAIT: 0, RALLY: 1, FIRE: 2, FROST: 4}  # gate HP a cast must be worth
OPTIONS = 1 + 3 * sum(count for _, count in ZONES)


def crowd(plane, row, col):
    """Count fighters in a seven-cell square, about the diameter of a Firestorm."""
    return sum(sum(line[max(col - 3, 0):col + 4]) for line in plane[max(row - 3, 0):row + 4])


def aims(guards, beasts, spell):
    """Look for separate crowds. Rally wants defenders in contact with the enemy."""
    def heat(tile):
        foes = crowd(beasts, *tile)
        return min(foes, crowd(guards, *tile)) if spell == RALLY else foes

    for columns, limit in ZONES:
        tiles = [(r, c) for r in range(18) for c in columns]
        picked = []
        for r, c in sorted(tiles, key=heat, reverse=True):
            if all(max(abs(r - y), abs(c - x)) > 2 for y, x in picked):
                if not heat((r, c)):
                    break
                picked.append((r, c))
                yield AIMS[42 * r + c]
                if len(picked) == limit:
                    break


def plan(game, forks):
    """Evaluate the shortlist from one mark. Waiting wins ties."""
    now = game.scores[0]
    guards, beasts = ([list(row) for row in plane] for plane in now.cells)
    orders = [(WAIT, 0, 0)] + [(spell, x, y) for spell in (RALLY, FIRE, FROST) if now.ready(spell)
                               for x, y in aims(guards, beasts, spell)]
    game.mark()
    forks.rebind(game)
    for action, order in zip(forks.actions, orders):
        action[:] = order
    # Once the match has less than one Firestorm cooldown left, play to the end.
    left = game.tick_limit - now.tick
    horizon = left if left <= 300 else HORIZON
    rows = forks.step(horizon, count=len(orders))[:len(orders)]
    if any(row.status != 1 for row in rows):
        raise RuntimeError("A trial order was refused")
    wait = rows[0]

    def profit(i):
        row, spell = rows[i], orders[i][0]
        advantage = (row.kills - wait.kills) - (row.losses - wait.losses)
        if horizon == left:  # no reason to save spells past the finish
            return row.gate, advantage
        # In a quiet spell or when healing, saving 500 soldiers is worth
        # one gate HP. Under attack, prioritize stopping damage to the gate.
        weight = 10 if wait.damage <= 2 or spell == RALLY else 1
        return 5000 * (row.gate - wait.gate - PRICE[spell]) + advantage * weight

    best = max(range(len(rows)), key=profit)
    return orders[best], len(orders), sum(row.advanced for row in rows)


def defend(game, jobs):
    """Play one reset, mapped game. Keep only the chosen branch."""
    now = game.scores[0]  # a live view, refreshed by each step
    game.mark()
    plans = trials = ticks = 0
    with game.forks(OPTIONS, jobs=jobs, maps=False) as forks:
        while now.phase == FIGHTING:
            order = WAIT, 0, 0
            waits = [n for n in (now.rally, now.fire, now.frost) if n]
            if len(waits) < 3:
                order, count, advanced = plan(game, forks)
                plans += 1
                trials += count
                ticks += advanced
                waits.append(REPLAN)
            game.actions[0][:] = order
            # A successful cast starts its cooldown. Replan at the same tick
            # if another spell is ready, otherwise jump to the next decision.
            game.step(min(waits) if order[0] == WAIT else 0)
            if now.status != 1:
                raise RuntimeError(f"Order {order} was refused at tick {now.tick}")
    return dict(seed=now.seed, tick=now.tick, gate=now.gate, kills=now.kills, losses=now.losses,
                held=now.phase == HELD, casts=now.casts, plans=plans, trials=trials,
                forecast_ticks=ticks, jobs=forks.jobs)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--seed", type=int, default=74)
    p.add_argument("--jobs", type=int, default=4)
    p.add_argument("--save", type=Path, help="write the verified replay to a new JSON file")
    args = p.parse_args()
    if args.save and args.save.exists():
        p.error("Choose a new file for --save")
    if not 1 <= args.jobs <= OPTIONS:
        p.error(f"Choose 1 to {OPTIONS} workers")
    if not 0 <= args.seed < 2**32:
        p.error("Choose an unsigned 32-bit seed")
    with Battles(1, maps=True) as game:
        game.reset(args.seed)
        begin = perf_counter()
        result = defend(game, args.jobs)
        result["seconds"] = perf_counter() - begin
        if args.save:
            result["replay"] = game.save(0, args.save)
    print(json.dumps(result))


if __name__ == "__main__":
    main()
