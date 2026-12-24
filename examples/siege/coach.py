#!/usr/bin/env python3
"""Search for a defense in which the gate takes no damage, using only `./rend siege session`.

  python3 examples/siege/coach.py NEW_CASE.json

Starts from the orders in cases/hold.json and looks for better places and times for four of them.
Each stage branches from a mark, so a new idea never replays the battle before it.
"""
import json
import subprocess
import sys
from itertools import product
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HOLD = ROOT / "examples/siege/cases/hold.json"
GATE, END = 1000, 3600  # full health, and the last tick at 60 Hz

REPLACED = {1800, 2010, 2400, 3000}  # ticks of the orders to rethink
LOW_FROSTS = list(product((520, 555), (595, 640)))
NORTH_RALLIES = list(product(range(480, 641, 32), range(237, 334, 32)))
# Skitterers slip along the lower route, so hold Frost back until they show. It recharges in 600 ticks.
LATE_FROSTS = [(2850, 300, 665), (2700, 440, 620), (2775, 385, 575),
               (2800, 348, 625), (2670, 500, 640), (2670, 560, 555)]


class Siege:
    def __init__(self, process):
        self.process, self.view, self.branches = process, {}, 0

    def ask(self, op, **fields):
        """Send one request and keep the reply as the current view of the battle."""
        self.process.stdin.write(json.dumps({"op": op, **fields}) + "\n")
        self.process.stdin.flush()
        line = self.process.stdout.readline()
        if not line:
            raise RuntimeError(f"the session closed before answering {op}")
        reply = json.loads(line)
        if not reply["ok"]:
            raise RuntimeError(f"{op} was refused: {reply['message']}")
        self.view = reply

    def reach(self, tick):
        if tick > self.view["tick"]:
            self.ask("advance", ticks=tick - self.view["tick"])
        return self.view["gate"] == GATE

    def play(self, orders, until):
        """Cast each order on its tick. Stop and return False if the gate has been hit."""
        for tick, action, x, y in sorted(orders, key=lambda order: order[0]):
            if not self.reach(tick):
                return False
            self.ask("cast", action=action, x=x, y=y)
        return self.reach(until)

    def branch(self, mark, orders, until):
        self.branches += 1
        self.ask("restore", name=mark)
        return self.play(orders, until)


def search(siege, orders):
    """Return the four new orders of the first flawless defense, leaving the siege at its end."""
    def kept(start, end):
        return [order for order in orders if start <= order[0] < end and order[0] not in REPLACED]

    if not siege.play(kept(0, 1800), 1800):
        raise RuntimeError("the gate was already hit before tick 1800")
    siege.ask("mark", name="approach")
    for low in LOW_FROSTS:
        frost = (1800, "frost", *low)
        if not siege.branch("approach", [frost, *kept(1800, 2010)], 2010):
            continue
        siege.ask("mark", name="line")
        for north in NORTH_RALLIES:
            rally = (2010, "rally", *north)
            if not siege.branch("line", [rally, *kept(2010, 2600)], 2600):
                continue
            siege.ask("mark", name="leak")
            for tick, x, y in LATE_FROSTS:
                late = [(tick, "frost", x, y), (tick + 600, "frost", 950, 250)]
                if siege.branch("leak", late + kept(2600, END), END) and siege.view["verdict"] == "held":
                    return [frost, rally, *late]
    return None


def main():
    if len(sys.argv) != 2:
        sys.exit("usage: python3 examples/siege/coach.py NEW_CASE.json")
    path = Path(sys.argv[1]).absolute()
    if path.exists() or path.is_symlink() or not path.parent.is_dir():
        sys.exit(f"coach: {path} must be a new file in an existing folder")
    try:
        case = json.loads(HOLD.read_text())
        orders = [(c["tick"], c["action"], c["x"], c["y"]) for c in case["casts"]]
        with subprocess.Popen([ROOT / "rend", "siege", "session"], text=True,
                              stdin=subprocess.PIPE, stdout=subprocess.PIPE) as process:
            siege = Siege(process)
            siege.ask("reset", seed=case["seed"])
            found = search(siege, orders)
            if not found:
                sys.exit(f"coach: no flawless defense in {siege.branches} branches. Nothing was saved.")
            siege.ask("save", path=str(path))
    except (OSError, RuntimeError, ValueError) as error:
        sys.exit(f"coach: {error}")
    print(f"Held at {GATE} HP after {siege.branches} branches. Saved {path}")
    for order in found:
        print("  {}:{}:{}:{}".format(*order))


if __name__ == "__main__":
    main()
