"""Exercise the Android report reader without starting a phone or installing an SDK."""
import sys
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "benchmarks/export"))
import android  # noqa: E402

APP = "org.rend.sunskip"
DUMP = f"""** MEMINFO in pid 6584 [{APP}] **
    Native Heap: 13492
       TOTAL PSS:    24692            TOTAL RSS:   129012       TOTAL SWAP PSS:      321
"""


class Memory(unittest.TestCase):
    def test_tracks_the_process_and_all_three_totals(self):
        self.assertEqual(android.usage(DUMP, APP), ("6584", {"pssKiB": 24692, "rssKiB": 129012, "swapPssKiB": 321}))

    def test_rejects_other_apps_and_incomplete_data(self):
        for dump in ("", DUMP.replace(APP, APP + ".other"), DUMP.split("SWAP")[0]):
            with self.assertRaises(ValueError):
                android.usage(dump, APP)

    def test_refuses_a_physical_phone_before_reading_files_or_using_adb(self):
        with self.assertRaisesRegex(ValueError, "dedicated Android emulator"):
            android.measure("phone", Path("Sunskip.apk"), 10)


if __name__ == "__main__":
    unittest.main()
