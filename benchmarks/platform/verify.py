"""Recompute the comparison and replay every trace from the two downloaded players. No display needed."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import zipfile

from compare import HERE, PLAYERS, compare_pixels, packages, read_trace, require, schedule, summarize


def verify(folder):
    data = json.loads((folder / "comparison.json").read_bytes())
    require(data["format"] == "rend.platform.1", "unknown report version")
    settings = json.loads((folder / "experiment.json").read_bytes())
    require(all(data[key] == value for key, value in settings.items() if key != "trials"), "experiment changed")
    require(packages(folder) == data["packages"], "package receipt changed")
    paths, rows = [], []
    for mode in PLAYERS:
        trace = folder / f"pixels-{mode}.txt"
        paths.append(trace)
        rows.append(read_trace(trace, mode, 1, 0, True))
    require(rows[0]["surface"] == data["surface"], "different surface")
    hashes = compare_pixels(rows)
    require({str(t): value for t, value in hashes.items()} == data["pixels"], "different pixels")
    count, remainder = divmod(len(data["trials"]), len(PLAYERS))
    require(count and not remainder and count == settings["trials"], "incomplete trial set")
    for (label, mode), cached in zip(schedule(count), data["trials"]):
        trace = folder / f"{label}-{mode}.txt"
        paths.append(trace)
        row = read_trace(trace, mode, data["rounds"], data["idleSeconds"], False)
        require(row == cached and row["surface"] == data["surface"], f"{trace.name} changed")
        rows.append(row)
    require(summarize(rows[len(PLAYERS):]) == data["medians"], "summary changed")
    with tempfile.TemporaryDirectory(prefix="rend-replay-") as scratch:
        wasm = Path(scratch) / "game.wasm"
        for mode in ("sdl", "blood"):
            target = "macos-arm64-blood" if mode == "blood" else "macos-arm64"
            with zipfile.ZipFile(folder / "sunskip/v1" / target / "Sunskip.zip") as archive:
                for entry in data["packages"][mode]["files"]:
                    payload = archive.read("Sunskip.app/Contents/Resources/game/" + entry["name"])
                    require(hashlib.sha256(payload).hexdigest() == entry["sha256"], "game file changed")
                    if entry["name"] == "game.wasm":
                        wasm.write_bytes(payload)
        counts = json.loads(subprocess.check_output(["node", HERE / "replay.mjs", wasm, *paths]))
        require(counts == [r["active"]["swaps"] for r in rows], "incomplete replay")
    print(f"Verified two packages, {len(hashes)} matching RGBA frames, {len(paths)} traces and "
          f"{sum(counts):,} gameplay swaps including the visual checks.")


if __name__ == "__main__":
    try:
        verify(Path(sys.argv[1]))
    except (OSError, ValueError, TypeError, KeyError, IndexError, subprocess.SubprocessError, zipfile.BadZipFile) as error:
        raise SystemExit(f"verification failed: {error}") from None
