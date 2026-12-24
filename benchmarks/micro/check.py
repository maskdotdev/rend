"""Measure the delivered players. The receiver runs in this process, outside the measured game."""
import argparse
import base64
import fcntl
import hashlib
import itertools
import json
import os
from pathlib import Path
import platform
import pty
import re
import select
import signal
import statistics
import struct
import subprocess
import termios
import time
import zlib

# The independently checked Sunskip round in benchmarks/light/report.mjs.
DIGEST = "c7b4041b95e9ebf7fac80e2c0c976a0fa587af3ce131df492e6610f650aceaae"
FRAME_BYTES = 320 * 180 * 4
LIMIT = 1_000_000  # Stricter than one MiB.
ENV = dict(os.environ, LC_ALL="C", MallocSpaceEfficient="1", MallocMaxMagazines="1")
# The public launcher has to set the allocator options for the game itself.
SHELL_ENV = {k: v for k, v in ENV.items() if k not in ("MallocSpaceEfficient", "MallocMaxMagazines")}
END = b"\033[?2026l"
LEAVE = (b"\033\\\033_Gq=2,m=0;\033\\\033_Ga=d,d=I,i=1,q=2\033\\"
         + END + b"\033[<u\033[?1004l\033[?25h\033[?1049l")
PAYLOAD = re.compile(rb"\033_G([^;]+);([a-zA-Z0-9+/=]+)\033\\")


def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)


def measure(log, *, enforce=True):
    """Darwin time(1) collects the lifetime high water marks after the child exits."""
    report = log.read_text()

    def number(label):
        match = re.search(r"^\s*(\d+)\s+" + label + r"\s*$", report, re.M)
        require(match and int(match[1]) > 0, f"no {label} in {log.name}")
        return int(match[1])

    peak = number("peak memory footprint")
    if enforce:
        require(peak < LIMIT, f"{log.stem} peaked at {peak:,} bytes, limit is strictly below {LIMIT:,}")
    return dict(peakBytes=peak, maxResidentBytes=number("maximum resident set size"))


def timed(log, *cmd):
    return ["/usr/bin/time", "-l", "-o", log, *cmd]


def replay(tmp, out, cmd, name):
    """Check all pixels against the same reference. Retain only the title for the live test."""
    log = out / "replay.time" if name == "replay" else None
    if log:
        cmd = timed(log, *cmd)
    path = tmp / "pixels.bgra"
    with path.open("wb") as dest:
        result = subprocess.run(cmd, env=SHELL_ENV if log else ENV, stdout=dest, stderr=subprocess.PIPE, timeout=45)
    info = result.stderr.decode().strip()
    require(result.returncode == 0, f"{name} failed. {info}")
    require(path.stat().st_size == 303 * FRAME_BYTES, f"{name} returned a partial round")
    digest = hashlib.sha256()
    with path.open("rb") as file:
        first = file.read(FRAME_BYTES)
        digest.update(first)
        for block in iter(lambda: file.read(1024 * 1024), b""):
            digest.update(block)
    path.unlink()
    require(digest.hexdigest() == DIGEST, f"{name} pixels differ. Got {digest.hexdigest()}")
    record = dict(frames=303, sha256=DIGEST, result=info)
    if log:
        record.update(measure(log))
    print(info, flush=True)
    title = bytearray(320 * 180 * 3)
    for channel in range(3):
        title[channel::3] = first[2 - channel::4]
    return record, title


def decode(frame):
    """A fresh zlib stream per image, with base64 padding only on the last chunk."""
    chunks = PAYLOAD.findall(frame)
    require(chunks and b"a=T,t=d,f=24,o=z,s=320,v=180," in chunks[0][0], "missing RGB image")
    compressed = bytearray()
    for index, (header, payload) in enumerate(chunks):
        last = index == len(chunks) - 1
        require(header.endswith(b"m=0" if last else b"m=1"), "wrong continuation flag")
        require(0 < len(payload) <= 4096 and (last or len(payload) == 4096), "wrong chunk size")
        compressed.extend(base64.b64decode(payload, validate=True))
    decoder = zlib.decompressobj()
    rgb = decoder.decompress(compressed, 320 * 180 * 3 + 1)
    require(decoder.eof and not decoder.unused_data and len(rgb) == 320 * 180 * 3, "broken image")
    return rgb


def settings(fd):
    mode = termios.tcgetattr(fd)
    # Darwin sets PENDIN when it returns to canonical input to reprocess any queued bytes.
    mode[3] &= ~termios.PENDIN
    return mode


def receive(child, master, title, interrupt):
    data, photos = bytearray(), set()
    count = transferred = 0
    deadline, start = time.monotonic() + 12, None
    # Hold, repeat, release, then jump over the first crab. Split an arrow over two reads.
    script = iter([(0.06, b"\033[32;1:2u"), (0.15, b"\033[32;1:3u"), (2.080, b"\033[1;"),
                   (2.084, b"1:1A"), (2.17, b"\033[1;1:3A"), (5, b"q")])
    next_at, key = next(script)
    while True:
        now = time.monotonic()
        require(now < deadline, "timed out waiting for a terminal frame or quit")
        if start and not interrupt and now - start >= next_at:
            os.write(master, key)
            next_at, key = next(script, (float("inf"), b""))
        if not select.select([master], [], [], 0.003)[0]:
            if child.poll() is not None:
                break
            continue
        block = os.read(master, 65536)
        if not block:  # A controlling terminal can stay readable at EOF after the session leader exits.
            break
        data.extend(block)
        while END in data:
            stop = data.index(END) + len(END)
            frame = bytes(data[:stop])
            del data[:stop]
            if b"\033_Ga=T," not in frame:  # Cleanup also ends synchronized output.
                continue
            rgb = decode(frame)
            photos.add(hashlib.sha256(rgb).digest())
            count += 1
            transferred += len(frame)
            if not start:
                require(rgb == title, "terminal title differs from the replay")
                start = time.monotonic()
                if interrupt:
                    child.send_signal(signal.SIGTERM)
                else:
                    os.write(master, b"r\033[32;1:1u")
    require(count and b"\033[?1049l" in data, "terminal did not leave the alternate screen")
    return dict(frames=count, differentImages=len(photos), wireBytes=transferred)


def interrupt_write(child, master, held):
    # Do not signal the shell or the mode switch. Wait for bytes from an actual image.
    pending = bytearray()
    deadline = time.monotonic() + 5

    def until(marker, size):
        while marker not in pending:
            require(time.monotonic() < deadline and select.select([master], [], [], 1)[0], "missing image bytes")
            block = os.read(master, size)
            require(block, "PTY closed before the interruption")
            pending.extend(block)
        del pending[:pending.index(marker) + len(marker)]

    if held:
        until(END, 65536)
        os.write(master, b"\033[32;1:1u")  # A press with no release. Player.save must cancel it.
        for _ in range(5):
            until(END, 65536)
    until(b"\033_Ga=T,", 128)
    # On Darwin a compressed picture exceeds the PTY queue. Keep it full during shutdown.
    time.sleep(0.06)
    child.send_signal(signal.SIGTERM)
    child.wait(timeout=2)
    tail = bytearray()
    while select.select([master], [], [], 0)[0]:
        block = os.read(master, 65536)
        if not block:
            break
        tail.extend(block)
    require(tail.endswith(LEAVE), "partial image, keyboard, cursor or screen left unrestored")


def terminal(launcher, out, title, interrupt=None):
    log = out / "play.time"
    cmd = [launcher] if interrupt else timed(log, launcher)
    master, slave = pty.openpty()
    try:
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 110, 1100, 660))
        before = settings(slave)
        # A session leader running /bin/sh can acquire the PTY and block in the kernel on exit
        # until the master drains. The interrupt tests signal the exec'd game directly.
        child = subprocess.Popen(cmd, stdin=slave, stdout=slave, stderr=subprocess.PIPE,
                                 env=dict(SHELL_ENV, TERM="xterm-ghostty"), start_new_session=not interrupt)
        try:
            if interrupt in ("blocked", "held"):
                interrupt_write(child, master, interrupt == "held")
            else:
                result = receive(child, master, title, interrupt)
            child.wait(timeout=2)
            info = child.stderr.read().decode().strip()
            require(child.returncode == 0, f"terminal run failed. {info}")
            if interrupt == "blocked":
                require(info.startswith("Sunskip  frames=0 "), f"expected interruption during the title. {info}")
            if interrupt == "held":
                require(re.search(r"tick=[1-9]\d* score=0 best=0 phase=1$", info), f"missed the held press. {info}")
            require(settings(slave) == before, "terminal settings changed on exit")
        finally:
            if child.poll() is None:
                if interrupt:
                    child.kill()
                else:
                    os.killpg(child.pid, signal.SIGKILL)
                child.wait()
            child.stderr.close()
    finally:
        os.close(master)
        os.close(slave)
    if interrupt:
        return
    saved = re.fullmatch(r"Sunskip  frames=(\d+) tick=(\d+) score=1 best=1 phase=2", info)
    require(saved and int(saved[1]) == result["frames"] and 288 <= int(saved[2]) <= 312, f"incomplete play. {info}")
    require(result["differentImages"] > 220, "too few changes on screen")
    result.update(measure(log), result=info)
    print(f"{info}, {result['peakBytes']:,} bytes peak, {result['wireBytes'] / result['frames']:,.0f} bytes/frame", flush=True)
    return result


def playtests(tmp, game):
    """Time only the same 120 warm rounds in tests/native-loop.c. No raster or real-time sleeps."""
    modes = {"linked": [tmp / "linked-loop"], "light": [tmp / "light-loop", game / "game.wasm"]}
    runs = {kind: [] for kind in modes}
    for i in range(8):
        for kind in list(modes)[::1 if i % 2 == 0 else -1]:
            run = json.loads(subprocess.check_output(modes[kind], env=ENV, timeout=15))
            require((run["rounds"], run["ticks"]) == (120, 36000) and run["elapsedNs"] > 0, "wrong playtest workload")
            require((run["poolBytes"] == 0) == (kind == "linked"), "wrong game runner")
            if kind == "linked":
                require(0 < run["headlessBytes"] < LIMIT, "linked playtest exceeded the memory limit")
            runs[kind].append(run)
    medians = {k: statistics.median(x["elapsedNs"] for x in v) for k, v in runs.items()}
    ratio = medians["light"] / medians["linked"]
    print(f"120 rounds, median of eight. Linked {medians['linked']/1e6:.2f} ms, "
          f"interpreter {medians['light']/1e6:.2f} ms. {ratio:.2f}x", flush=True)
    return dict(runs=runs, medianNs=medians, ratio=ratio)


def jumps(tmp, out, assets, player):
    """Try every possible Up tap in a five-second run and preserve the complete save for each."""
    commands = {
        "wasmFrame": [tmp / "light-sweep", assets / "game.wasm"],
        "linkedFrame": [tmp / "linked-sweep", "frame"],
        "linkedStep": [tmp / "linked-sweep", "step"],
        "batchedStep": [tmp / "linked-sweep", "batch"],
        "bloodFork": [player, "--sweep", "--states"],
    }
    elapsed = {name: [] for name in commands}
    wall = {name: [] for name in commands}
    order, reference = list(commands), None
    for i in range(len(order)):  # Balance the start order. Each invocation is a fresh process.
        for name in order[i:] + order[:i]:
            start = time.monotonic_ns()
            run = subprocess.run(commands[name], env=ENV, capture_output=True, timeout=15)
            wall[name].append(time.monotonic_ns() - start)
            require(run.returncode == 0, f"{name} sweep failed. {run.stderr.decode()}")
            if name == "bloodFork":
                data = json.loads(run.stdout)
                require(data["cases"] == len(data["checkpoints"]) == 301, "incomplete jump sweep")
                states = b"".join(struct.pack("<32I", *save) for save in data["checkpoints"])
                require(data["winningTicks"] == list(range(117, 135)), "winning jump range changed")
                duration = data["elapsedNs"]
            else:
                states, duration = run.stdout, int(run.stderr)
            require(len(states) == 301 * 128 and duration > 0, f"{name} missing results")
            elapsed[name].append(duration)
            if reference is None:
                reference = states
            if states != reference:
                at = next(j for j, (a, b) in enumerate(zip(states, reference)) if a != b)
                raise RuntimeError(f"{name} differed at jump {at // 128}, checkpoint word {at % 128 // 4}")
    log = out / "sweep.time"
    summary = json.loads(subprocess.check_output(timed(log, player.with_name("play"), "--sweep"),
                                                 env=SHELL_ENV, timeout=10))
    winners = [tick for tick, save in enumerate(struct.iter_unpack("<32I", reference)) if save[2] > 0]
    require(summary["cases"] == 301 and summary["winningTicks"] == winners and "checkpoints" not in summary,
            "sweep summary differs")
    (out / "jumps.bin").write_bytes(reference)
    medians = {mode: statistics.median(times) for mode, times in elapsed.items()}
    print("301 jumps matched. Median simulation time in ms", {k: round(v / 1e6, 3) for k, v in medians.items()}, flush=True)
    return dict(cases=301, winningTicks=winners, statesSha256=hashlib.sha256(reference).hexdigest(),
                elapsedNs=elapsed, processNs=wall, medianNs=medians, **measure(log))


def jump_pairs(tmp, out, assets, launcher, thorough):
    """Compare full commands with identical binary results, including pipe transfer and process exit."""
    commands = {
        "wasmFrame": [tmp / "light-sweep", assets / "game.wasm", "--pairs"],
        "linkedFrame": [tmp / "linked-sweep", "frame", "--pairs"],
        "linkedStep": [tmp / "linked-sweep", "step", "--pairs"],
        "batchedStep": [tmp / "linked-sweep", "batch", "--pairs"],
        "wasmFork": [tmp / "light-sweep", assets / "game.wasm", "--forks"],
        "linkedFork": [tmp / "linked-sweep", "batch", "--forks"],
        "bloodDirect": [launcher.with_name("Sunskip"), "--pairs", "--raw"],
        "bloodFork": [launcher, "--pairs", "--raw"],
    }
    # Always test the new command against independent runs. --pairs adds the slow reference and timings.
    order = list(commands) if thorough else ["batchedStep", "wasmFork", "linkedFork", "bloodFork"]
    wall = {mode: [] for mode in order}
    simulation = {mode: [] for mode in order}
    reference = None
    for i in range(5 if thorough else 1):
        shift = i * 3 % len(order)
        for name in order[shift:] + order[:shift]:
            start = time.monotonic_ns()
            result = subprocess.run(commands[name], env=SHELL_ENV if name == "bloodFork" else ENV,
                                    capture_output=True, timeout=240, check=True)
            wall[name].append(time.monotonic_ns() - start)
            timing = re.fullmatch(rb"simulationNs=(\d+)\s*", result.stderr)
            require(timing and 0 < int(timing[1]) <= wall[name][-1], f"invalid {name} timing")
            simulation[name].append(int(timing[1]))
            require(len(result.stdout) == 45150 * 128, f"{name} did not return 45,150 complete saves")
            if reference is None:
                reference = result.stdout
            elif result.stdout != reference:
                at = next(j for j, (a, b) in enumerate(zip(result.stdout, reference)) if a != b)
                pair = next(itertools.islice(itertools.combinations(range(301), 2), at // 128, None))
                raise RuntimeError(f"{name} differed at jumps {pair}, checkpoint word {at % 128 // 4}")
    log = out / "pairs.time"
    summary = json.loads(subprocess.check_output(timed(log, launcher, "--pairs"), env=SHELL_ENV, timeout=10))
    saves = struct.iter_unpack("<32I", reference)
    winners = [list(pair) for pair, save in zip(itertools.combinations(range(301), 2), saves) if save[2] >= 2]
    require(summary.pop("simulationNs", 0) > 0 and summary == dict(cases=45150, winningPairs=winners)
            and len(winners) == 324, "wrong two-jump summary")
    raw_log = out / "pairs-raw.time"
    raw = subprocess.run(timed(raw_log, launcher, "--pairs", "--raw"), env=SHELL_ENV,
                         timeout=15, check=True, capture_output=True)
    require(raw.stdout == reference, "measured binary pair stream diverged")
    (out / "pairs.bin").write_bytes(reference)
    medians = {name: statistics.median(times) for name, times in wall.items()}
    print("45,150 jump pairs matched. Complete command in ms", {k: round(v / 1e6, 2) for k, v in medians.items()},
          flush=True)
    return dict(cases=45150, winners=len(winners), statesSha256=hashlib.sha256(reference).hexdigest(),
                processNs=wall, medianProcessNs=medians, simulationNs=simulation, raw=measure(raw_log),
                summary=measure(log))


def metal(tmp, out, assets):
    program = [tmp / "metal-test", tmp / "arcade.metallib", assets / "atlas.r8"]
    path = out / "metal.json"
    result, _ = replay(tmp, out, [*program, path], "gpu")
    readings = json.loads(path.read_text())
    times = readings.pop("timingsNs")
    require(len(times) == 303 and all(len(row) == 3 for row in times), "incomplete draw times")
    result["footprint"] = readings
    for name, samples in zip(("cpu", "gpu", "submitToCompletion"), zip(*times)):
        warm = sorted(samples[1:])
        result[name] = dict(firstNs=samples[0], medianNs=statistics.median(warm), p95Ns=warm[286])
        print(f"{name} median {result[name]['medianNs'] / 1000:.1f} µs, p95 {warm[286] / 1000:.1f} µs", flush=True)
    # Validate calls in another process. Validation overhead never enters the performance samples.
    subprocess.run(program, stdout=subprocess.DEVNULL, check=True, env=dict(ENV, MTL_DEBUG_LAYER="1"), timeout=45)
    return result


def windows(tmp, out, kinds):
    print("Playing three rounds per app in real windows. Leave the Mac idle.", flush=True)
    by_app = {kind: [] for kind in kinds}
    for trial in range(3):
        for kind in kinds[trial:] + kinds[:trial]:
            app = tmp / "install" / kind / "Sunskip.app"
            name = f"{kind}-{trial + 1}"
            home = tmp / name
            result = json.loads(subprocess.check_output([tmp / "light-play", app, home], timeout=45))
            save = home / "home/Library/Application Support/Rend/org.rend.sunskip/checkpoint.bin"
            state = struct.unpack("<32I", save.read_bytes())
            require(state[:4] == (3, result["ticks"], 1, 1) and state[4:7] == (0, 0, 2), f"{name} save differs")
            require(result["peakBytes"] >= result["activeBytes"] > 0, "missing window memory samples")
            (out / f"{name}.json").write_text(json.dumps(result) + "\n")
            del result["samples"]
            by_app[kind].append(result)
            print(f"{name} active {result['activeBytes']:,} peak {result['peakBytes']:,} bytes", flush=True)
    return by_app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tmp", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("--metal", action="store_true")
    parser.add_argument("--pairs", action="store_true")
    parser.add_argument("--live", action="store_true")
    args = parser.parse_args()
    tmp, out = args.tmp.resolve(), args.out.resolve()
    install = tmp / "install"
    terminal_game = install / "terminal/Sunskip"
    launcher = install / "terminal/play"
    assets = install / "light/Sunskip.app/Contents/Resources/game"
    apps = ["light", "cpu"]
    report = dict(version=1, system=platform.mac_ver()[0], arch=platform.machine(), limitExclusiveBytes=LIMIT)
    report["downloads"] = {
        path.name: dict(bytes=path.stat().st_size, sha256=hashlib.sha256(path.read_bytes()).hexdigest())
        for path in sorted(out.glob("*.zip"))
    }
    # A launch from Terminal.app must fail without printing image data or switching screens.
    unsupported = subprocess.run([launcher], capture_output=True, timeout=3,
                                 env=dict(SHELL_ENV, TERM="dumb", TERM_PROGRAM="Apple_Terminal"))
    require(unsupported.returncode == 1 and not unsupported.stdout and b"Ghostty" in unsupported.stderr,
            "unsupported terminal was not refused cleanly")
    log = out / "empty.time"
    subprocess.run(timed(log, tmp / "empty"), env=ENV, check=True, timeout=5)
    report["empty"] = measure(log, enforce=False)
    report["playtests"] = playtests(tmp, assets)
    report["sweep"] = jumps(tmp, out, assets, terminal_game)
    report["pairs"] = jump_pairs(tmp, out, assets, launcher, args.pairs)
    report["replay"], title = replay(tmp, out, [launcher, "--replay"], "replay")
    terminal(launcher, out, title, interrupt="blocked")
    terminal(launcher, out, title, interrupt="held")
    terminal(launcher, out, title, interrupt="after")
    report["pty"] = terminal(launcher, out, title)
    if args.metal:
        apps.append("metal")
        report["gpu"] = metal(tmp, out, assets)
    if args.live:
        empty = [json.loads(subprocess.check_output([tmp / "empty-app"], env=ENV, timeout=10)) for _ in range(3)]
        report["emptyAppKit"] = empty
        print("Empty AppKit window, bytes", [e["emptyWindowBytes"] for e in empty], flush=True)
        report["windows"] = windows(tmp, out, apps)
    (out / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    print("The linked playtests, jump search, replay and game in a PTY stayed under one million bytes.")


if __name__ == "__main__":
    main()
