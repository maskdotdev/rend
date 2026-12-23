#!/usr/bin/env python3
"""Play the two probe builds of Sunskip and the SDL control. Run through tools/check-platform."""
import argparse
import hashlib
import itertools
import json
import math
import os
from pathlib import Path
from statistics import median
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
PLAYERS = ("sdl", "blood", "keys")
ORDERS = tuple(itertools.permutations(PLAYERS))
MIB = 1 << 20
WIDTHS = {"spawn": 1, "swap": 10, "jump": 3, "begin": 6, "active": 6, "end": 6, "hidden": 6, "idle": 6}


def require(holds, reason):
    if not holds:
        raise ValueError(reason)


def percentile(series, fraction):
    return sorted(series)[math.ceil(len(series) * fraction) - 1]


def usage(start, finish):
    # Timestamps are monotonic ns. getrusage returns microseconds consumed by all threads.
    seconds = (finish[0] - start[0]) / 1e9
    require(seconds > 0, "zero-length sample")
    require(all(finish[i] >= start[i] for i in (1, 4, 5)), "usage counters went backwards")
    require(min(*start[2:4], *finish[2:4]) > 0, "missing memory samples")
    return {"seconds": seconds, "cpuPercent": (finish[1] - start[1]) / (seconds * 10000),
            "wakeupsPerSecond": (finish[4] - start[4]) / seconds, "swaps": finish[5] - start[5]}


def read_trace(file, mode, rounds, idle_seconds, capture):
    records = {}
    pixels = {}
    surface = None
    for line in file.read_text().splitlines():
        require(bool(line.strip()), "empty row in trace")
        kind, *values = line.split()
        if kind == "surface":
            require(len(values) == 4 and not surface, "invalid surface")
            require(values[-1] == mode, f"expected {mode}, got {values[-1]}")
            surface = list(map(int, values[:3]))
        elif kind == "pixels":
            require(len(values) == 2 and len(values[1]) == 64 and len(bytes.fromhex(values[1])) == 32,
                    "malformed pixel hash")
            tick = int(values[0])
            require(tick not in pixels or pixels[tick] == values[1], f"two images at tick {tick}")
            pixels[tick] = values[1]
        else:
            require(WIDTHS.get(kind) == len(values), f"unexpected or incomplete {kind} row")
            records.setdefault(kind, []).append(list(map(int, values)))

    def one(kind):
        rows = records.get(kind, [])
        require(len(rows) == 1, f"expected one {kind} record")
        return rows[0]

    require(surface and min(surface[:2]) > 0, "missing drawable size")
    require(bool(pixels) == capture, "pixel readback must be isolated from the timed trials")
    swaps = records.get("swap")
    require(swaps, "no swaps")
    started, = one("spawn")
    begin, end = one("begin"), one("end")
    active = usage(begin, end)
    measured = [s for s in swaps if s[1] != 0]
    require(active["swaps"] == len(measured) and started < swaps[0][0] < begin[0] and
            begin[5] == len(swaps) - len(measured) and end[5] == len(swaps), "invalid timing markers")
    require(all(s[8] <= s[9] <= s[0] for s in swaps), "invalid draw timestamps")
    require(all(a[0] < b[0] for a, b in zip(swaps, swaps[1:])), "swap clock went backwards")
    require(all(begin[0] <= s[0] <= end[0] and 1 <= s[1] <= rounds for s in measured), "swap outside gameplay")
    require(len(records.get("jump", [])) == rounds, "missing jump")
    require([s[1] for s in measured] == sorted(s[1] for s in measured), "rounds out of order")
    skipped = repeated = 0
    intervals, pairs, responses = [], [], []
    for index, (sent, number, tick) in enumerate(records["jump"], 1):
        frames = [s for s in measured if s[1] == index]
        require(frames and index == number and 125 <= tick <= 132, f"unexpected jump in round {index}")
        require(frames[0][2] <= 8 and frames[0][3:5] == [1, 0], f"round {index} did not start")
        require(300 <= frames[-1][2] <= 307 and frames[-1][3:5] == [2, 1], f"round {index} did not clear one crab")
        response = next((s[0] for s in frames if s[5] > 0), 0)
        require(any(s[2] == tick and s[0] <= sent for s in frames), f"mistimed input in round {index}")
        require(response > sent, f"round {index} did not jump after Up")
        responses.append((response - sent) / 1e6)
        for a, b in zip(frames, frames[1:]):
            delta = b[2] - a[2]
            require(0 <= delta <= 8 and a[0] < b[0], f"bad clock in round {index}")
            skipped += max(0, delta - 1)
            repeated += delta == 0
            intervals.append((b[0] - a[0]) / 1e6)
        pairs.extend((b[0] - a[0]) / 1e6 for a, b in zip(frames, frames[2:]))
    require(intervals, "no frame intervals")
    samples = [begin, *records.get("active", []), end]
    require(all(a[0] <= b[0] for a, b in zip(samples, samples[1:])), "usage samples out of order")
    active.update(
        swapsPerSecond=active["swaps"] / active["seconds"],
        frameP50Ms=median(intervals), frameP95Ms=percentile(intervals, .95),
        frameP99Ms=percentile(intervals, .99), frameMaxMs=max(intervals),
        twoFrameP95Ms=percentile(pairs, .95), over25Ms=sum(ms > 25 for ms in intervals),
        skippedTicks=skipped, repeatedTicks=repeated,
        jumpToSwapMs=median(responses), jumpTicks=[j[2] for j in records["jump"]],
        footprintMiB=median(s[2] for s in samples) / MIB, peakSampleMiB=max(s[2] for s in samples) / MIB,
        residentMiB=median(s[3] for s in samples) / MIB,
    )
    result = {"player": mode, "trace": file.name, "startNs": started, "surface": surface,
              "launchMs": (swaps[0][0] - started) / 1e6, "active": active}
    if idle_seconds:
        hidden = usage(one("hidden"), one("idle"))
        require(one("hidden")[0] > end[0], "overlap between hidden and active windows")
        require(hidden["swaps"] == 0 and hidden["seconds"] >= idle_seconds * .99, "hidden game drew or woke early")
        result["hidden"] = hidden
    if pixels:
        result["pixels"] = pixels
    return result


def play(app, trace, mode, rounds, idle, capture):
    # Keep an interrupted window's partial trace out of the next comparison.
    partial = trace.with_suffix(f".{time.monotonic_ns()}.partial")
    env = {k: v for k, v in os.environ.items() if not k.startswith("REND_")}
    env.update(REND_TRACE=str(partial), REND_ROUNDS=str(rounds), REND_IDLE=str(idle))
    if mode == "keys":
        env["REND_SKIP_PAD"] = "1"
    if capture:
        env["REND_PIXELS"] = "1"
    with tempfile.TemporaryDirectory(prefix="rend-save-") as home:
        env.update(HOME=home, CFFIXED_USER_HOME=home)
        started = time.monotonic_ns()
        subprocess.run([app / "Contents/MacOS/Sunskip"], env=env, check=True, timeout=5 * rounds + idle + 20)
    with partial.open("a") as report:
        report.write(f"spawn {started}\n")
    partial.rename(trace)


def run(apps, output, mode, label, rounds, idle, capture=False):
    trace = output / f"{label}-{mode}.txt"
    app = apps / ("sdl" if mode == "keys" else mode) / "Sunskip.app"
    print(f"  {label}  {mode}" + ("  replay" if trace.exists() else ""), flush=True)
    if not trace.exists():
        play(app, trace, mode, rounds, idle, capture)
    result = read_trace(trace, mode, rounds, idle, capture)
    wasm = app / "Contents/Resources/game/game.wasm"
    counts = json.loads(subprocess.check_output(["node", HERE / "replay.mjs", wasm, trace]))
    require(counts == [result["active"]["swaps"]], f"incomplete replay of {trace}")
    return result


def compare_pixels(checks):
    reference = checks[0]
    for other in checks[1:]:
        require(other["surface"] == reference["surface"], "the players used different displays or drawable sizes")
        require(other["active"]["jumpTicks"] == reference["active"]["jumpTicks"], "visual trials jumped at different ticks")
    shared = set.intersection(*(set(c["pixels"]) for c in checks))
    require(len(shared) >= 6 and any(134 <= tick <= 146 for tick in shared) and any(tick >= 265 for tick in shared),
            "too few common pixel samples from the jump and crash")
    for tick in shared:
        require(len({c["pixels"][tick] for c in checks}) == 1, f"framebuffer mismatch on tick {tick}")
    return {tick: reference["pixels"][tick] for tick in sorted(shared)}


def packages(output):
    """Read the verified release receipts. Measurement builds never determine package size."""
    deliveries = {}
    for mode in ("sdl", "blood"):
        target = "macos-arm64" + ("-blood" if mode == "blood" else "")
        folder = output / "sunskip/v1" / target
        receipt = json.loads((folder / "receipt.json").read_bytes())
        payload = (folder / "Sunskip.zip").read_bytes()
        require(receipt.get("player", "sdl") == mode and receipt["downloadBytes"] == len(payload) and
                receipt["sha256"] == hashlib.sha256(payload).hexdigest(), f"invalid {mode} package")
        deliveries[mode] = {key: receipt[key] for key in ("sha256", "downloadBytes", "installedBytes", "shellBytes",
                                                         "contentBytes", "files")}
    require(deliveries["blood"]["files"] == deliveries["sdl"]["files"], "different game files")
    return deliveries


def summarize(trials):
    result = {}
    for mode in PLAYERS:
        runs = [row for row in trials if row["player"] == mode]
        stats = {"launchMs": median(r["launchMs"] for r in runs)}
        for part in ("active", "hidden"):
            stats[part] = {key: median(r[part][key] for r in runs) for key in runs[0][part] if key != "jumpTicks"}
        stats["verifiedFrames"] = sum(r["active"]["swaps"] for r in runs)
        result[mode] = stats
    return result


def schedule(trials):
    for i in range(trials):
        for mode in ORDERS[i % len(ORDERS)]:
            yield f"trial-{i + 1:02}", mode


def compare(apps, output, trials, rounds, idle):
    releases = packages(output)
    settings = output / "experiment.json"
    experiment = {"trials": trials, "rounds": rounds, "idleSeconds": idle, "packages": releases,
                  "probes": {m: hashlib.sha256((apps / m / "Sunskip.app/Contents/MacOS/Sunskip").read_bytes()).hexdigest()
                             for m in ("sdl", "blood")},
                  "chip": subprocess.check_output(["sysctl", "-n", "machdep.cpu.brand_string"], text=True).strip(),
                  "os": subprocess.check_output(["sw_vers", "-productVersion"], text=True).strip()}
    if settings.exists():
        require(experiment == json.loads(settings.read_bytes()), "different build, system or settings. Start a new comparison")
    else:
        require(not list(output.glob("*.txt")), "unexpected traces in a fresh comparison")
        settings.write_text(json.dumps(experiment, indent=2) + "\n")
    # One visual trial per variant doubles as warmup. Readbacks are never timed.
    checks = [run(apps, output, mode, "pixels", 1, 0, True) for mode in PLAYERS]
    hashes = compare_pixels(checks)
    print(f"  {len(hashes)} matching RGBA frames at {checks[0]['surface'][:2]}")
    results = []
    for label, mode in schedule(trials):
        row = run(apps, output, mode, label, rounds, idle)
        require(row["surface"] == checks[0]["surface"], "display changed during benchmark")
        results.append(row)
    summary = summarize(results)
    data = {"format": "rend.platform.1", **experiment, "surface": checks[0]["surface"],
            "pixels": hashes, "medians": summary, "trials": results}
    (output / "comparison.json").write_text(json.dumps(data, indent=2) + "\n")
    print(f"  Medians of {trials} runs per player. CPU at 100% uses one core. Keys skips SDL gamepad initialization.")
    print("  player    launch ms  swaps/s    p95 ms    CPU %    MiB*    hidden CPU %    hidden wakeups/s")
    for mode, stats in summary.items():
        a, h = stats["active"], stats["hidden"]
        print(f"  {mode:<8} {stats['launchMs']:10.1f} {a['swapsPerSecond']:8.2f} {a['frameP95Ms']:9.2f}"
              f" {a['cpuPercent']:8.2f} {a['footprintMiB']:7.1f} {h['cpuPercent']:15.3f} {h['wakeupsPerSecond']:19.2f}")
    print("  * Median physical footprint during play. Swap timings are CPU observations, not scanout.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("apps", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--trials", type=int, default=6)
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--idle", type=int, default=4)
    parser.add_argument("--resume", action="store_true")
    args = parser.parse_args()
    try:
        if args.resume:
            settings = json.loads((args.output / "experiment.json").read_bytes())
            args.trials, args.rounds, args.idle = settings["trials"], settings["rounds"], settings["idleSeconds"]
        if not (1 <= args.trials <= 50 and 1 <= args.rounds <= 120 and 1 <= args.idle <= 300):
            parser.error("expected 1–50 trials, 1–120 five-second rounds and 1–300 idle seconds")
        compare(args.apps.resolve(), args.output.resolve(), args.trials, args.rounds, args.idle)
    except (OSError, ValueError, TypeError, KeyError, subprocess.SubprocessError) as error:
        raise SystemExit(f"comparison failed: {error}") from None


if __name__ == "__main__":
    main()
