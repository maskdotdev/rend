"""Faults must be visible before reporting or comparing timings. These checks need no Mac."""
import copy
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "benchmarks/platform"))
from compare import compare_pixels, read_trace, schedule  # noqa: E402


def simulated():
    yield "surface 2304 1296 120 blood"
    yield "spawn 1000000"
    yield "swap 10000000 0 0 0 0 0 0 1 8000000 9000000"
    yield "begin 20000000 1000 12582912 8000000 20 1"
    for tick in range(301):
        at = 21000000 + tick * 16666666
        yield f"swap {at} 1 {tick} {1 + (tick >= 260)} {int(tick >= 155)} {int(tick == 126)} 0 1 {at-2000} {at-1000}"
        if tick == 125:
            yield f"jump {at+1000} 1 125"
    yield "end 5030000000 251500 12582912 8000000 521 302"
    yield "hidden 6030000000 252000 6291456 7800000 525 302"
    yield "idle 8030000000 252200 6291456 7800000 527 302"


class Metrics(unittest.TestCase):
    def read(self, change=None):
        rows = list(simulated())
        if change:
            change(rows)
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "trial-01-blood.txt"
            path.write_text("\n".join(rows) + "\n")
            return read_trace(path, "blood", 1, 2, False)

    def test_units(self):
        row = self.read()
        playing, idle = row["active"], row["hidden"]
        self.assertEqual(row["launchMs"], 9)
        self.assertEqual(playing["swaps"], 301)
        self.assertEqual(playing["footprintMiB"], 12)
        self.assertAlmostEqual(playing["cpuPercent"], 5)
        self.assertAlmostEqual(playing["frameP95Ms"], 16.666666)
        self.assertAlmostEqual(playing["twoFrameP95Ms"], 33.333332)
        self.assertAlmostEqual(playing["jumpToSwapMs"], 16.665666)
        self.assertEqual(idle["wakeupsPerSecond"], 1)
        self.assertEqual(idle["swaps"], 0)

    def test_incomplete_or_invalid_play(self):
        for change in (
            lambda rows: rows.pop(50),
            lambda rows: rows.pop(),
            lambda rows: rows.remove(next(s for s in rows if s.startswith("jump "))),
            lambda rows: rows.insert(5, "pixels 1 " + "a" * 64),
            lambda rows: rows.append("unexpected"),
            lambda rows: rows.__setitem__(-1, rows[-1][:-1] + "3"),  # A swap while hidden.
            lambda rows: rows.__setitem__(5, rows[4]),  # Backwards time.
        ):
            with self.subTest(change=change), self.assertRaises(ValueError):
                self.read(change)

    def test_visual_comparison(self):
        pair = [self.read(), self.read()]
        for row in pair:
            row["pixels"] = {t: str(t) for t in [30, 70, 115, 140, 165, 265]}
        self.assertEqual(len(compare_pixels(pair)), 6)
        for key, bad in (("pixels", {140: "changed"}), ("surface", [1152, 648, 60]), ("active", {"jumpTicks": [126]})):
            with self.subTest(key=key), self.assertRaises(ValueError):
                altered = copy.deepcopy(pair)
                if key == "pixels":
                    altered[1][key].update(bad)
                else:
                    altered[1][key] = bad
                compare_pixels(altered)

    def test_every_order(self):
        players = [mode for _, mode in schedule(6)]
        self.assertEqual(len({tuple(players[i:i + 3]) for i in range(0, 18, 3)}), 6)
        for i in range(3):
            self.assertEqual(players[i::3].count("blood"), 2)


if __name__ == "__main__":
    unittest.main()
