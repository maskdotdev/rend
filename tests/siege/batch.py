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
from examples.siege.tactics import AIMS, prepare, explore, scan


def replay(exe, seed, ticks, casts):
    orders = [len(casts), *(value for cast in casts for value in cast)]
    data = sp.check_output([exe, "snapshot", str(seed), str(ticks)],
                           input=" ".join(map(str, orders)).encode())
    return data.split(b"\n", 1)[1]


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
        class Interrupt:
            """Raise where Python delivers a signal: between two rows."""
            def __init__(self, lib):
                self.lib, self.calls = lib, 0

            def __getattr__(self, name):
                return getattr(self.lib, name)

            def rend_poll(self, pool):
                self.calls += 1
                ran = self.lib.rend_poll(pool)
                if self.calls == 1:
                    raise KeyboardInterrupt
                return ran

        aims = AIMS[::9]
        with Battles(4, fighters=1000) as game:
            prepare(game, 903, 34)
            expected = conventional(game, 7, aims)
            for jobs in (1, 3):
                with game.forks(len(aims), jobs=jobs) as f:
                    fill(f.actions, aims)
                    f._lib = Interrupt(f._lib)
                    with self.assertRaises(KeyboardInterrupt):
                        f.step(7)
                    with self.assertRaises(RuntimeError):
                        f.actions
                    self.assertEqual([bytes(r) for r in f.wait()], expected)
                    fill(f.actions, aims)
                    f.launch(7)  # abandoned by close
            self.assertEqual(conventional(game, 7, aims), expected)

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
            before = replay(agent, 903, 34, [])
            for i in range(7):
                self.assertEqual(bytes(game._states[i]), before)
                game.actions[i][:] = (FIRE, 660 + i * 38, 445)
            game.step(7, count=6)
            self.assertEqual(game.actions[6][0], FIRE)
            self.assertEqual(bytes(game._states[6]), before)
            for i in range(6):
                self.assertEqual(tuple(game.actions[i]), (0, 0, 0))
                self.assertEqual(bytes(game._states[i]), replay(agent, 903, 41, [(34, FIRE, 660 + i * 38, 445)]))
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
