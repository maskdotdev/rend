"""Control independent Rend siege worlds in one Python process."""
import ctypes as c
import json
from pathlib import Path
import subprocess

from tools.agents.worlds import Word, Worlds

ROOT = Path(__file__).resolve().parents[2]
ROSTERS = {1000: [], 10000: ["--legion"], 100000: ["--grand"]}
WAIT, RALLY, FIRE, FROST, RESET = range(5)
FIGHTING, HELD, BREACHED = range(3)


class Score(c.Structure):
    """A live view. Read fields before the next step overwrites them."""
    _fields_ = [(key, Word) for key in (
        "status", "seed", "tick", "phase", "gate", "kills", "losses",
        "rally", "fire", "frost", "casts", "legal", "advanced", "damage", "slain", "fallen",
    )]

    def ready(self, spell):
        return bool(self.legal & (1 << spell))


class Mapped(Score):
    """A score followed by the live counts selected with maps=True."""
    _fields_ = [("cells", ((Word * 42) * 18) * 2)]


class Battles(Worlds):
    """Use Battles(N, fighters=100_000) as a context manager. Set maps=True for live counts."""

    tick_limit = 3600

    def __init__(self, worlds, *, fighters=100_000, jobs=None, maps=False):
        if type(fighters) is not int or fighters not in ROSTERS:
            raise ValueError("Choose 1000, 10000 or 100000 fighters")
        self.command = [str(ROOT / "rend"), "siege", *ROSTERS[fighters]]
        spec = json.loads(subprocess.check_output([*self.command, "batch"]))
        self.fighters = spec["fighters"]
        width = spec["observation_words"]
        shape = spec["map_shape"]
        if spec.get("schema") != 1 or self.fighters != fighters or spec["action_words"] != 3 \
                or width * 4 != c.sizeof(Score) or shape != [2, 18, 42]:
            raise RuntimeError("Incompatible siege policy layout")
        view = Mapped if maps else Score
        super().__init__(spec["library"], worlds, jobs=worlds if jobs is None else jobs,
                         action_words=3, state_words=spec["state_words"],
                         observation_words=c.sizeof(view) // c.sizeof(Word), view=view)

    def forks(self, options, *, jobs=None, maps=None):
        """Try orders from this mark. Pass maps=False to collect just scores."""
        view = None if maps is None else Mapped if maps else Score
        return super().forks(options, jobs=jobs, view=view)

    def reset(self, seed=1, *, agent=False, count=None):
        """Start consecutive seeds. Use count=1 to prepare a common prefix once."""
        n = self.count if count is None else count
        if type(agent) is not bool:
            raise ValueError("Choose agent=True or agent=False")
        if type(n) is not int or not 1 <= n <= self.count:
            raise ValueError("Choose a count within the batch")
        if type(seed) is not int or not 0 <= seed <= 2**32 - n:
            raise ValueError("Every seed must fit in 32 bits")
        actions = self.actions
        for i in range(n):
            actions[i][:] = RESET, seed + i, int(agent)
        return self.step(0, count=n)

    def save(self, index, path):
        """Replay the recorded orders from the seed before writing a new case."""
        self._idle()
        if type(index) is not int or not 0 <= index < self.count or self.scores[index].status != 1:
            raise ValueError("Save a world after a successful step")
        reply = subprocess.check_output([*self.command, "batch", "--save", str(path)],
                                        input=bytes(self._states[index]))
        return json.loads(reply)
