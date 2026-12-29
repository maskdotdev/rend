"""Compare the external policy API against the ordinary stand-alone native replay."""
import ctypes as c
import json
from pathlib import Path
import subprocess as sp
import sys
from tempfile import TemporaryDirectory
from threading import Thread
import unittest

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from examples.siege.batch import Battles, FIRE, FROST, RESET, ROSTERS, ROOT, Score
from examples.siege.playbook import evaluate, vote
from examples.siege.planner import OPTIONS, plan, defend
from examples.siege.tactics import AIMS, SPELLS, compare, explore, prepare, rank_fields, scan


def replay(exe, fighters, seed, ticks, casts):
    names = ["rally", "fire", "frost"]
    orders = [arg for at, spell, x, y in casts for arg in ("--cast", f"{at}:{names[spell - 1]}:{x}:{y}")]
    with TemporaryDirectory() as folder:
        file = Path(folder) / "state"
        sp.check_output([exe, str(fighters), "state", "--seed", str(seed), "--ticks", str(ticks), *orders, "--save", file])
        return file.read_bytes()


def fill(actions, aims):
    for action, (x, y) in zip(actions, aims):
        action[:] = FIRE, x, y


def conventional(game, ticks, aims):
    rows = []
    for at in range(0, len(aims), game.count):
        group = aims[at:at + game.count]
        fill(game.actions, group)
        scores = game.step(ticks, count=len(group), from_mark=True)
        rows.extend(bytes(scores[i]) for i in range(len(group)))
    return rows


class Interrupt:
    """Raise once, immediately before or after one native call."""
    def __init__(self, batch, name, after):
        self.lib, self.name, self.after = batch._lib, name, after
        batch._lib = self

    def __getattr__(self, name):
        call = getattr(self.lib, name)
        if name != self.name:
            return call

        def interrupted(*args):
            self.name = None
            if self.after:
                call(*args)
            raise KeyboardInterrupt
        return interrupted


class BatchTest(unittest.TestCase):
    def test_forks_match_step(self):
        aims = AIMS[::9]
        for fighters in players:
            for maps in (False, True):
                with Battles(11, fighters=fighters, jobs=3, maps=maps) as game:
                    prepare(game, 903, 34)
                    expected = conventional(game, 7, aims)
                    self.assertTrue(all(Score.from_buffer_copy(r).status == 1 for r in expected))
                    kept = bytes(game._states), bytes(game.observations)
                    for jobs in (1, 3, len(aims)):
                        with self.subTest(fighters=fighters, maps=maps, jobs=jobs), \
                                game.forks(len(aims), jobs=jobs) as f:
                            for _ in range(2):  # reused scratch must start clean
                                fill(f.actions, aims)
                                self.assertEqual([bytes(r) for r in f.step(7)], expected)
                                self.assertFalse(any(bytes(f.actions)))
                    self.assertEqual(kept, (bytes(game._states), bytes(game.observations)))

    def test_forks_outlive_parent(self):
        aims = AIMS[:5]
        with Battles(2, fighters=1000) as game:
            with self.assertRaises(ValueError):
                game.forks(5)
            prepare(game, 903, 34)
            for options in (0, -1, True, 1.5):
                with self.assertRaises(ValueError):
                    game.forks(options)
            with self.assertRaises(ValueError):
                game.forks(5, jobs=0)
            expected = conventional(game, 7, aims)
            f = game.forks(5, jobs=2)
            game.mark()  # a different checkpoint, then the parent closes
        with f:
            with self.assertRaises(ValueError):
                f.step(3601)
            fill(f.actions, aims)
            f.actions[2][:] = FROST, 1536, 0  # rejected, without affecting the others
            scores = f.step(7)
            self.assertEqual([s.status for s in scores], [1, 1, 0, 1, 1])
            self.assertEqual([bytes(scores[i]) for i in (0, 1, 3, 4)], [expected[i] for i in (0, 1, 3, 4)])
        f.close()
        for use in (lambda: f.step(1), f.wait, lambda: f.actions):
            with self.assertRaises(RuntimeError):
                use()

    def test_forks_interrupt(self):
        aims = AIMS[::9]
        with Battles(4, fighters=1000) as game:
            prepare(game, 903, 34)
            expected = conventional(game, 7, aims)
            for jobs in (1, 3):
                for name in ("rend_launch", "rend_poll", "rend_wait"):
                    for after in (False, True):
                        with self.subTest(jobs=jobs, name=name, after=after), \
                                game.forks(len(aims), jobs=jobs) as f:
                            fill(f.actions, aims)
                            Interrupt(f, name, after)
                            with self.assertRaises(KeyboardInterrupt):
                                f.step(7)
                            if name == "rend_launch" and not after:
                                self.assertEqual(f.pending, 0)
                                with self.assertRaises(RuntimeError):
                                    f.wait()
                                self.assertEqual(tuple(f.actions[0]), (FIRE, *aims[0]))
                                f.launch(7)  # the actions were not consumed
                            self.assertEqual(f.pending, len(aims))
                            with self.assertRaises(RuntimeError):
                                f.scores
                            self.assertEqual([bytes(r) for r in f.wait()], expected)
                            self.assertEqual(f.pending, 0)
                            self.assertFalse(any(bytes(f.actions)))
                            self.assertEqual([bytes(r) for r in f.scores], expected)
                            fill(f.actions, aims)
                            f.launch(7)  # abandoned by close

    def test_worlds_interrupt(self):
        aims = AIMS[:4]
        with Battles(4, fighters=1000) as game:
            prepare(game, 903, 34)
            expected = conventional(game, 7, aims)
            for name, after in (("rend_launch", False), ("rend_launch", True),
                                ("rend_wait", False), ("rend_wait", True)):
                with self.subTest(name=name, after=after):
                    fill(game.actions, aims)
                    Interrupt(game, name, after)
                    with self.assertRaises(KeyboardInterrupt):
                        game.step(7, from_mark=True)
                    if not game.pending:
                        self.assertEqual((name, after), ("rend_launch", False))
                        game.launch(7, from_mark=True)
                    self.assertEqual([bytes(r) for r in game.wait()], expected)
                    self.assertFalse(any(bytes(game.actions)))

    def test_forks_rebind(self):
        aims = AIMS[:5]

        def run():
            fill(f.actions, aims)
            return [bytes(r) for r in f.step(7)]

        with Battles(2, fighters=1000) as game:
            prepare(game, 903, 34)
            old = conventional(game, 7, aims)
            f = game.forks(5, jobs=2)
            self.addCleanup(f.close)
            pool = f._pool
            game.restore()
            game.step(60)
            game.mark()
            new = conventional(game, 7, aims)
            self.assertNotEqual(old, new)
            self.assertEqual(run(), old)  # a new mark alone changes nothing
            f.launch(7)
            with self.assertRaises(RuntimeError):
                f.rebind(game)
            f.wait()
            self.assertEqual(run(), old)
            f.rebind(game)
            self.assertEqual([bytes(r) for r in f.scores], old)
        self.assertEqual(run(), new)  # the source is closed
        self.assertEqual(f._pool, pool)
        with self.assertRaises(RuntimeError):
            f.rebind(game)
        with Battles(1, fighters=10000) as other:
            with self.assertRaises(ValueError):
                f.rebind(other)  # no mark
            other.reset()
            other.mark()
            with self.assertRaises(ValueError):
                f.rebind(other)  # another game size
        self.assertEqual(run(), new)

    def test_score_only_forks(self):
        aims = AIMS[:5]
        with Battles(2, fighters=1000, maps=True) as game:
            prepare(game, 903, 34)
            rows = conventional(game, 7, aims)
            with game.forks(5) as full, game.forks(5, maps=False) as lean:
                for f in (full, lean):
                    fill(f.actions, aims)
                    f.step(7)
                self.assertEqual([bytes(r) for r in full.scores], rows)
                self.assertEqual([bytes(r) for r in lean.scores], [r[:c.sizeof(Score)] for r in rows])
                self.assertIs(type(lean.scores[0]), Score)
                self.assertLess(lean.storage_bytes, full.storage_bytes)

    def test_ownership(self):
        with Battles(5, fighters=1000, jobs=3) as left, Battles(3, fighters=1000, jobs=1) as right:
            with self.assertRaises(ValueError):
                left.restore()
            with self.assertRaises(ValueError):
                left.mark()
            with self.assertRaises(ValueError):
                left.step(1, from_mark=True)
            for count in (-1, 0, 6, True):
                with self.assertRaises(ValueError):
                    left.step(1, count=count)
            for ticks in (-1, 3601, 1.5):
                with self.assertRaises(ValueError):
                    left.launch(ticks)
            with self.assertRaises(ValueError):
                left.reset(0xffffffff)
            with self.assertRaises(ValueError):
                left.reset(7, agent=2)
            with self.assertRaises(ValueError):
                left.mark(True)
            self.assertEqual(left.step(1)[0].status, 0)
            left.reset(71, agent=True)
            right.reset(71, agent=True)
            # Overlap two independent launches, consume them in reverse order.
            left.launch(180, count=3)
            for read in (lambda: left.actions, lambda: left.scores, left.mark, left.restore, lambda: left.step(1)):
                with self.assertRaises(RuntimeError):
                    read()
            right.launch(180)
            right.wait()
            left.wait()
            for i in range(3):
                self.assertEqual(bytes(left._states[i]), bytes(right._states[i]))
                self.assertEqual(bytes(left.scores[i]), bytes(right.scores[i]))
            self.assertEqual(left.scores[3].tick, 0)
            with self.assertRaises(RuntimeError):
                left.wait()
            rejected = []
            def other_thread():
                try:
                    left.launch(1)
                except RuntimeError:
                    rejected.append(True)
            thread = Thread(target=other_thread)
            thread.start()
            thread.join()
            self.assertTrue(rejected)
            result = left.scores
            left.launch(1)
        self.assertEqual(result[0].tick, 181)
        left.close()
        with self.assertRaises(RuntimeError):
            left.step(1)

    def test_trap_isolation(self):
        # Corrupt a private state deliberately. The ordinary invalid command in
        # the next row must not inherit this thread's trap, even on one core.
        with Battles(3, fighters=100000, jobs=1, maps=True) as game:
            game.reset()
            game._states[0][128] = 0xffffffff
            game.actions[1][0] = 100
            self.assertEqual([o.status for o in game.step(0)], [0xffffffff, 0, 1])
            self.assertFalse(any(game.observations[0][1:]))
            self.assertEqual(game.scores[1].seed, 2)  # invalid command, intact state
            game.reset()
            self.assertEqual([o.status for o in game.step(1)], [1, 1, 1])

    def test_placement_scan(self):
        # A non-divisible final batch, a different worker count and reverse
        # ordering must give the same outcomes for every aim point.
        self.assertEqual(len(set(AIMS)), 756)
        with Battles(11, fighters=1000, jobs=3) as pool, Battles(1, fighters=1000) as single:
            self.assertEqual(prepare(pool, 1234, 600), prepare(single, 1234, 600))
            rows = explore(pool, FIRE, 1)
            self.assertEqual(rows, explore(single, FIRE, 1, AIMS[::-1])[::-1])
            with single.forks(len(AIMS), jobs=3) as choices:
                self.assertEqual(rows, scan(choices, FIRE, 1))
                self.assertEqual(rows[:3], scan(choices, FIRE, 1, AIMS[:3]))
                self.assertLess(choices.storage_bytes, pool.storage_bytes)
            best = max(range(len(rows)), key=lambda k: rows[k].rank())
            self.assertEqual(AIMS[best], (932, 288))
            self.assertEqual(list(rows[best]), [601, 0, 996, 184, 70])

    def test_compare_all_spells(self):
        # One submission, three spells, including ties. Compare with replaying
        # each order separately on the same state. The source must stay put.
        with Battles(1, fighters=1000) as game:
            prepare(game, 1234, 600)
            waiting = explore(game, 0, 1, [(0, 0)])[0]
            before = bytes(game._states[0])
            names = list(SPELLS)
            fields, jobs, states, storage = compare(game, names, 1, 4, False)
            self.assertEqual(bytes(game._states[0]), before)
            self.assertEqual(states, jobs + 1)
            self.assertLess(storage, 1024 * 1024)
            self.assertEqual(fields, compare(game, names, 1, 1, True)[0])
            reports, spell, target, score = rank_fields(fields, waiting)
            self.assertEqual(len(reports), 3)
            self.assertEqual((spell, target), ("fire", (932, 288)))
            self.assertEqual(explore(game, FIRE, 1, [target]), [score])
            ties = {key: [waiting] * 2 for key in names}
            self.assertEqual(rank_fields(ties, waiting)[1:3], (names[0], AIMS[0]))

    def test_planner(self):
        # Let a complete match run cheaply. Changing the scheduling must not
        # change any decision, including a tie with waiting.
        with Battles(1, fighters=1000, maps=True) as game:
            game.reset(74)
            first = defend(game, 1)
            expected = bytes(game._states[0])
            self.assertGreater(first["trials"], first["plans"])
            game.reset(74)
            second = defend(game, 4)
            self.assertEqual(first, dict(second, jobs=1))
            self.assertEqual(bytes(game._states[0]), expected)
        if 100000 in players:
            with Battles(1, maps=True) as game:
                game.reset(74)
                opening = bytes(game._states[0])
                game.mark()
                with game.forks(OPTIONS, jobs=4, maps=False) as choices:
                    order, count, ticks = plan(game, choices)
                self.assertEqual(order, (FIRE, 868, 416))
                self.assertEqual(ticks, count * 180)
                self.assertEqual(bytes(game._states[0]), opening)

    def test_playbook(self):
        # Casting at the most popular time for each spell separately could
        # combine incompatible cooldowns. Use a single demonstrated timeline.
        left, right = (0, "fire", 932, 288), (0, "fire", 964, 288)
        frost = (0, "frost", 932, 288)
        demos = [[right, frost], [left, frost], [(15, "fire", 964, 288)]]
        self.assertEqual(vote(demos), [left, frost])
        self.assertEqual(vote(reversed(demos)), [left, frost])
        self.assertEqual(vote(demos[1:]), [left, frost])
        with Battles(3, fighters=1000, jobs=2) as games:
            # The first gate falls before the final order. Preserve that
            # loss and keep playing the remaining seeds, including a tail.
            late = [left, frost, (3500, "rally", 932, 288)]
            result = evaluate(games, 1234, 4, late)
            rows = result["rows"]
            self.assertEqual([r["seed"] for r in rows], [1234, 1235, 1236, 1237])
            self.assertEqual((rows[0]["tick"], rows[0]["gate"], rows[0]["casts"]), (3224, 0, 2))
            self.assertEqual(result["game_ticks"], sum(r["tick"] for r in rows))
            self.assertEqual(result["forecast_ticks"], 0)
            self.assertEqual(rows[-1:], evaluate(games, 1237, 1, late)["rows"])
            with self.assertRaises(RuntimeError):
                evaluate(games, 1234, 2, [left, right])

    def test_player(self):
        for fighters, agent in players.items():
            with self.subTest(fighters=fighters), TemporaryDirectory() as folder:
                self.check_player(fighters, agent, Path(folder))

    def check_player(self, fighters, agent, folder):
        with Battles(7, fighters=fighters, jobs=3, maps=True) as game:
            out = game.reset(903, count=1)
            self.assertEqual(sum(map(sum, out[0].cells[0])), fighters * 2 // 5)
            self.assertEqual(sum(map(sum, out[0].cells[1])), fighters * 3 // 5)
            self.assertEqual(c.sizeof(out[0]), c.sizeof(Score) + 1512 * 4)
            self.assertEqual(game.observations[0][11], 15)
            game.step(34, count=1)
            game.mark()
            game.restore()
            before = replay(agent, fighters, 903, 34, [])
            for i in range(7):
                self.assertEqual(bytes(game._states[i]), before)
                game.actions[i][:] = (FIRE, 660 + i * 38, 445)
            game.step(7, count=6)
            self.assertEqual(game.actions[6][0], FIRE)
            self.assertEqual(bytes(game._states[6]), before)
            for i in range(6):
                self.assertEqual(tuple(game.actions[i]), (0, 0, 0))
                self.assertEqual(bytes(game._states[i]), replay(agent, fighters, 903, 41, [(34, FIRE, 660 + i * 38, 445)]))
                self.assertFalse(out[i].ready(FIRE))
                self.assertEqual(out[i].advanced, 7)
                self.assertEqual(out[i].slain, out[i].kills - out[6].kills)
            # The parallel restore and step must agree with the two separate operations.
            expected = bytes(game._states), bytes(game.observations)
            for i in range(6):
                game.actions[i][:] = FIRE, 660 + i * 38, 445
            game.step(7, count=6, from_mark=True)
            self.assertEqual(expected, (bytes(game._states), bytes(game.observations)))
            untouched = bytes(game._states[0])
            game.actions[0][:] = FIRE, 670, 445  # cooling down
            game.actions[1][:] = FROST, 1536, 0  # outside the stage
            game.actions[2][:] = RESET, 77, 0
            game.step(1)
            self.assertEqual([o.status for o in out], [2, 0, 1, 1, 1, 1, 1])
            self.assertEqual([o.tick for o in out], [41, 41, 0, 42, 42, 42, 35])
            self.assertEqual([out[2].seed, out[2].casts], [77, 0])
            self.assertEqual(bytes(game._states[0]), untouched)
            with self.assertRaises(ValueError):
                game.mark(1)
            game.restore(1)
            self.assertEqual(bytes(game._states[1]), before)
            self.assertEqual(bytes(game._states[0]), untouched)
            self.assertEqual([out[1].tick, out[1].casts, out[1].legal], [34, 0, 15])
            for name in ["manual", "agent"]:
                if name == "agent":
                    game.reset(92, agent=True, count=1)
                    game.step(91, count=1)
                choice = 0 if name == "agent" else 6
                path = folder / (name + ".json")
                saved = game.save(choice, path)
                playback = json.loads(sp.check_output([*game.command, "replay", str(path)]))
                self.assertEqual(saved["digest"], playback["digest"])
                self.assertEqual(playback["kills"], out[choice].kills)
            # The export path replays the complete state, including coordinates.
            game._states[0][128] ^= 1
            rejected = folder / "damaged.json"
            failure = sp.run([*game.command, "batch", "--save", rejected], input=bytes(game._states[0]),
                             capture_output=True)
            self.assertNotEqual(failure.returncode, 0)
            self.assertIn(b"disagree", failure.stderr + failure.stdout)
            self.assertFalse(rejected.exists())


if __name__ == "__main__":
    if len(sys.argv) == 3:
        players = {int(sys.argv[1]): sys.argv[2]}
    else:
        players = {n: json.loads(sp.check_output([str(ROOT / "rend"), "siege", *flags, "build",
                                                 "--target", "agent"]))["agent"] for n, flags in ROSTERS.items()}
    unittest.main(argv=sys.argv[:1])
