#!/usr/bin/env python3
"""Plays the public Rend binary the way an outside agent would: JSON lines and exit codes only.

  python3 tests/play.py                     check ./rend, building it if needed
  python3 tests/play.py --rend ./run-rend   check a prebuilt binary
  python3 tests/play.py --bench             also print timings as one JSON line

Exit status: 0 every check passed, 1 a check failed, 2 the binary can't be run.
Needs Python 3.10+ on macOS or Linux. Case files go to a temporary folder.
"""
import argparse
import contextlib
import json
import os
import pathlib
import select
import signal
import subprocess
import sys
import tempfile
import time

# These only catch hangs. `./rend` may rebuild before its first reply.
REPLY_TIMEOUT = 60
BUILD_TIMEOUT = 900

A, B = 1, 2
STATE = ("tick", "frame", "held", "suspended", "connected", "issued", "pending", "acknowledged")


class Failure(Exception):
    pass


def check(passed, message):
    if not passed:
        raise Failure(message)


def expect(reply, **wanted):
    wrong = {name: reply.get(name) for name, value in wanted.items() if reply.get(name) != value}
    check(not wrong, f"wanted {({name: wanted[name] for name in wrong})}, got {wrong} in {json.dumps(reply)}")
    return reply


class Rend:
    def __init__(self, path, folder):
        self.path = path
        self.folder = pathlib.Path(folder)

    @contextlib.contextmanager
    def launch(self, *args, stdin):
        # Its own process group, so a hung build is killed along with the script that started it.
        with subprocess.Popen([self.path, *args], cwd=self.folder, stdin=stdin, stdout=subprocess.PIPE,
                              bufsize=0, start_new_session=True) as process:
            try:
                yield process
            finally:
                if process.poll() is None:
                    with contextlib.suppress(ProcessLookupError, PermissionError):
                        os.killpg(process.pid, signal.SIGKILL)

    def cli(self, *args, status=0, timeout=REPLY_TIMEOUT):
        """Runs one command in a new process and returns its JSON answer."""
        with self.launch(*args, "--json", stdin=subprocess.DEVNULL) as process:
            out, _ = process.communicate(timeout=timeout)
        check(process.returncode == status, f"{args} exited {process.returncode}, wanted {status}: {out!r}")
        check(out.count(b"\n") == 1 and out.endswith(b"\n"), f"{args} didn't print one line: {out!r}")
        return json.loads(out)

    @contextlib.contextmanager
    def play(self, *args):
        """Yields a live session, then checks that `quit` ends it cleanly."""
        with self.launch("play", *args, stdin=subprocess.PIPE) as process:
            game = Session(process)
            yield game
            expect(game.ask("quit"), ok=True)
            check(game.read() == b"", "play kept writing after quit")
            check(process.wait(REPLY_TIMEOUT) == 0, f"play exited {process.returncode} after quit")


class Session:
    def __init__(self, process):
        self.process = process

    def read(self):
        out = self.process.stdout.fileno()
        check(select.select([out], [], [], REPLY_TIMEOUT)[0], f"play was silent for {REPLY_TIMEOUT} seconds")
        return os.read(out, 65536)

    def exchange(self, line):
        """Sends one line and waits for its answer. Input stays open."""
        self.process.stdin.write(line.encode() + b"\n")
        answer = b""
        while b"\n" not in answer:
            chunk = self.read()
            check(chunk, f"play closed its output after {line}")
            answer += chunk
        check(answer.index(b"\n") == len(answer) - 1, f"more than one answer to {line}: {answer!r}")
        return json.loads(answer)

    def ask(self, op, **fields):
        return self.exchange(json.dumps({"op": op, **fields}))

    def refuse(self, code, op, **fields):
        """Asks for something that must be refused and must change nothing."""
        before = self.ask("observe")
        reply = expect(self.ask(op, **fields), ok=False, code=code)
        check(reply.get("message"), f"{code} came without a message")
        check(self.ask("observe") == before, f"a refused {op} ({code}) changed the session")
        return reply

    def points(self):
        """Where each control can be pressed now, as advertised by `observe`."""
        return {a["target"]: {"x": a["x"], "y": a["y"]} for a in self.ask("observe")["actions"] if a["enabled"]}

    def action_codes(self):
        return {a["target"]: a["code"] for a in self.ask("observe")["actions"]}

    def tap(self, target):
        reply = self.ask("tap", target=target)
        return expect(reply, ok=True, code="ok", hit=target, activated=target, target=target,
                      expected=target, request=reply["issued"], pending=target, held=0)

    def settle(self):
        """Answers the outstanding request."""
        waiting = self.ask("observe")["pending"]
        expect(self.ask("reply"), ok=True, code="ok", pending=0, acknowledged=waiting)


def check_controls(game):
    seen = expect(game.ask("observe"), version=1, ok=True, code="ok", cursor=1, frame=1, connected=True)
    bounds = {r["id"]: r["bounds"] for r in seen["regions"]}
    points = game.points()
    check(set(bounds) == set(points) == {A, B}, f"expected two pressable controls: {seen}")
    for target, at in points.items():
        b = bounds[target]
        check(b["x"] <= at["x"] < b["x"] + b["w"] and b["y"] <= at["y"] < b["y"] + b["h"],
              f"{at} is outside control {target}: {b}")
        expect(game.ask("down", **at), ok=True, reason="pressed", hit=target, held=target)
        game.refuse("busy", "tap", target=target)
        expect(game.ask("cancel"), ok=True, reason="cancelled", held=0)
        game.tap(target)
        game.settle()


def check_bad_input(game):
    before = game.ask("observe")
    for line in ("nope", "", "[]", '{"op":"fly"}', '{"op":"tap"}', '{"op":"tap","target":-1}', '{"op":"cancel","x":4}'):
        expect(game.exchange(line), ok=False, code="bad_request")
    check(game.ask("observe") == before, "bad input changed the session")
    game.refuse("missing", "tap", target=99)


def check_batch(game):
    seen = game.ask("observe")
    tick = seen["tick"] + 1
    contact = {"tick": tick, "frame": seen["frame"], "pointer": 1, **game.points()[B]}
    press = [{"kind": "down", **contact}, {"kind": "up", **contact}]
    expect(game.refuse("bad_time", "batch", events=[*press, {"kind": "tick", "tick": tick - 1}]), event=3)
    expect(game.refuse("bad_event", "batch", events=[*press, {"kind": "nope", "tick": tick}]), event=3)
    done = expect(game.ask("batch", events=press), ok=True, code="ok", cursor=seen["cursor"] + 2, pending=B)
    check([c["target"] for c in done["commands"]] == [B], f"the batch should send one command: {done}")
    game.settle()


def check_stale(game):
    at = game.points()[B]
    old = game.ask("observe")["frame"]
    expect(game.ask("present"), ok=True, frame=old + 1)
    game.refuse("stale", "tap", target=B, frame=old)
    expect(game.ask("down", frame=old, **at), ok=True, reason="stale", hit=0, held=0)


def check_pending(game):
    at = game.points()[A]
    sent = game.tap(B)
    check(game.action_codes() == {A: "pending", B: "pending"}, "controls should wait for the reply")
    game.refuse("pending", "tap", target=A)
    game.refuse("bad_reply", "reply", target=A)
    game.refuse("bad_reply", "reply", request=sent["request"] + 1)
    game.ask("down", **at)
    expect(game.ask("up", **at), ok=True, code="pending", activated=A, target=0, issued=sent["issued"], pending=B)
    game.settle()


def check_modal(game):
    at = game.points()[B]
    expect(game.ask("down", **at), held=B)
    shown = expect(game.ask("present", modal=True), ok=True, held=0)
    panels = [r["id"] for r in shown["regions"] if r["blocks"]]
    check(len(panels) == 1, f"expected one panel: {shown}")
    check(game.action_codes() == {A: "blocked", B: "blocked"}, "the panel should cover both controls")
    game.refuse("blocked", "tap", target=B)
    game.refuse("disabled", "tap", target=panels[0])
    expect(game.ask("up", **at), ok=True, activated=0, target=0)
    game.ask("present")
    game.tap(B)
    game.settle()


def check_suspend(game):
    at = game.points()[B]
    expect(game.ask("down", **at), held=B)
    expect(game.ask("suspend"), ok=True, suspended=True, held=0)
    game.refuse("suspended", "tap", target=B)
    expect(game.ask("resume"), ok=True, suspended=False)
    expect(game.ask("up", **at), ok=True, activated=0, target=0)
    game.tap(B)
    game.settle()


def check_disconnect(game):
    at = game.points()[A]
    issued = game.ask("observe")["issued"]
    expect(game.ask("disconnect"), ok=True, connected=False)
    game.refuse("offline", "tap", target=A)
    game.ask("down", **at)
    expect(game.ask("up", **at), ok=True, code="offline", activated=A, target=0, issued=issued, pending=0)
    game.ask("reconnect")
    game.tap(A)
    game.ask("disconnect")
    game.refuse("bad_reply", "reply")
    expect(game.ask("reconnect"), ok=True, connected=True, pending=A)
    game.settle()


def check_seek_and_branch(game):
    game.tap(B)
    end = game.ask("observe")
    last = end["cursor"]
    forward = [game.ask("seek", cursor=n) for n in range(last + 1)]
    backward = [game.ask("seek", cursor=n) for n in range(last, -1, -1)]
    check(forward == backward[::-1], "seeking backward and forward disagree")
    expect(forward[0], ok=True, cursor=0, history=last, tick=0, frame=0, regions=[])
    game.ask("seek", cursor=last)
    check(game.ask("observe") == end, "seeking to the end didn't restore the session")
    game.refuse("out_of_range", "seek", cursor=last + 1)

    expect(game.ask("seek", cursor=last - 2), ok=True, history=last, pending=0)
    expect(game.tap(A), cursor=last, history=last, issued=end["issued"])


def check_save_and_replay(game, rend):
    case = "session.rendcase"
    live = expect(game.ask("save", path=case), ok=True, code="ok", path=case)
    saved = (rend.folder / case).read_bytes()
    game.refuse("exists", "save", path=case)
    game.refuse("bad_path", "save", path="session.json")
    check((rend.folder / case).read_bytes() == saved, "a refused save changed the file")
    expect(rend.cli("replay", case), ok=True, code="reproduced", rule="working", assertion_passed=True,
           count=live["cursor"], cursor=live["cursor"], commands=live["issued"])
    check_saved_state(rend, case, live)


def check_saved_state(rend, case, live):
    """A separate process must restore the state the live session showed."""
    world = rend.cli("seek", case, str(live["cursor"]))["world"]
    world.update(world["ui"])
    expect(live, **{name: world[name] for name in STATE})


def check_injected_failure(rend):
    case = "incident.rendcase"
    with rend.play("--rule", "faulty") as game:
        wrong = expect(game.ask("tap", target=B), ok=True, code="diverged", activated=B, expected=B, target=A)
        game.settle()
        expect(game.ask("save", path=case), ok=True)
        count = game.ask("observe")["cursor"]
        for cursor in range(count + 1):
            check_saved_state(rend, case, game.ask("seek", cursor=cursor))

    failed = {"count": count, "cursor": count, "repeats": 100, "assertion_passed": False,
              "first_failure": wrong["cursor"], "expected": B, "actual": A}
    again = ("--repeat", "100")
    expect(rend.cli("replay", case, *again), ok=True, code="reproduced", rule="faulty", **failed)
    expect(rend.cli("retry", case, "--candidate", "faulty", *again, status=1),
           ok=False, code="assertion_failed", rule="faulty", **failed)
    # The recorded reply answered the wrong request, so a fixed run must not consume it.
    expect(rend.cli("retry", case, "--candidate", "working", *again),
           ok=True, code="passed", rule="working", count=count, cursor=count, repeats=100,
           assertion_passed=True, first_failure=0, first_change=wrong["cursor"],
           changed_field="command.target", before=A, after=B, withheld=1, server_result="unverified")


def check_corruption(rend):
    rend.cli("record", "wrong-target", "original.rendcase")
    text = (rend.folder / "original.rendcase").read_text()
    row = rend.cli("explain", "original.rendcase")["first_failure"] - 1

    def write(name, content):
        (rend.folder / name).write_text(content if isinstance(content, str) else json.dumps(content))
        return name

    # An unedited copy must still load, or the refusals below could come from the rewriting itself.
    expect(rend.cli("replay", write("copy.rendcase", json.loads(text))), code="reproduced", assertion_passed=False)

    hidden = json.loads(text)
    hidden["rows"][row]["expected"] = hidden["rows"][row]["target"]
    gap = json.loads(text)
    del gap["rows"][1]
    for name, content, code in (("hidden", hidden, "bad_checksum"), ("gap", gap, "missing_event"),
                                ("cut", text[:len(text) // 2], "bad_case")):
        case = write(f"{name}.rendcase", content)
        for verb in ("replay", "retry"):
            expect(rend.cli(verb, case, status=2), ok=False, code=code)


def spread(samples):
    """Nearest-rank percentiles of nanosecond samples, in milliseconds."""
    ranked = sorted(samples)
    p50, p95 = (round(ranked[(len(ranked) * p + 99) // 100 - 1] / 1e6, 3) for p in (50, 95))
    return {"samples": len(ranked), "p50_ms": p50, "p95_ms": p95, "max_ms": round(ranked[-1] / 1e6, 3)}


def bench_processes(rend, samples=20, batches=5):
    """Whole commands on the long fixture, from launch to parsed answer."""
    def timed(times, *args):
        start = time.monotonic_ns()
        reply = rend.cli(*args)
        times.append(time.monotonic_ns() - start)
        return reply

    record, replay, repeat = [], [], []
    for i in range(samples):
        count = timed(record, "record", "long", f"long-{i}.rendcase")["count"]
    for i in range(samples + batches):
        times, repeats = (replay, 1) if i < samples else (repeat, 100)
        expect(timed(times, "replay", "long-0.rendcase", "--repeat", str(repeats)),
               code="reproduced", assertion_passed=True, cursor=count, repeats=repeats)
    return {"long_events": count, "record_process": spread(record), "replay_process": spread(replay),
            "replay_100_process": spread(repeat)}


def bench_round_trips(rend, cycles=1000, warmups=50):
    """One warm session. Each request waits for the previous answer, as an agent's would."""
    times = {"observe": [], "tap": [], "reply": [], "observe_tap_reply": []}
    with rend.play() as game:
        for i in range(warmups + cycles):
            start = time.monotonic_ns()
            seen = game.ask("observe")
            observed = time.monotonic_ns()
            ready = [a["target"] for a in seen["actions"] if a["enabled"]]
            target = ready[i % len(ready)]
            tapped = game.ask("tap", target=target, frame=seen["frame"])
            sent = time.monotonic_ns()
            settled = game.ask("reply", request=tapped["request"], target=tapped["target"])
            end = time.monotonic_ns()
            expect(tapped, ok=True, code="ok", target=target, request=i + 1)
            expect(settled, ok=True, pending=0, acknowledged=target)
            if i >= warmups:
                for name, spent in zip(times, (observed - start, sent - observed, end - sent, end - start)):
                    times[name].append(spent)
    return {f"warm_{name}": spread(spent) for name, spent in times.items()}


def main():
    parser = argparse.ArgumentParser(description="Check the public Rend binary from the outside.")
    parser.add_argument("--rend", default=pathlib.Path(__file__).resolve().parent.parent / "rend",
                        help="binary to check (default: this project's ./rend)")
    parser.add_argument("--bench", action="store_true", help="also print timings as one JSON line")
    options = parser.parse_args()
    path = os.path.abspath(options.rend)
    if not (os.path.isfile(path) and os.access(path, os.X_OK)):
        parser.error(f"{path} isn't an executable file")

    passed = 0

    def run(step, *args):
        nonlocal passed
        name = step.__name__.removeprefix("check_").replace("_", " ")
        try:
            step(*args)
        except (Failure, subprocess.TimeoutExpired, OSError, ValueError, LookupError) as error:
            raise Failure(f"{name}: {type(error).__name__}: {error}") from error
        passed += 1
        print(f"ok  {name}", flush=True)

    with tempfile.TemporaryDirectory(prefix="rend-play-") as folder:
        rend = Rend(path, folder)
        try:
            expect(rend.cli("help", timeout=BUILD_TIMEOUT), version=1, ok=True, code="help")
        except (Failure, subprocess.TimeoutExpired, OSError, ValueError) as error:
            print(f"Can't run {path}: {error}", file=sys.stderr)
            return 2
        try:
            with rend.play() as game:
                for step in (check_controls, check_bad_input, check_batch, check_stale, check_pending, check_modal,
                             check_suspend, check_disconnect, check_seek_and_branch):
                    run(step, game)
                run(check_save_and_replay, game, rend)
            run(check_injected_failure, rend)
            run(check_corruption, rend)
            print(f"{passed} checks passed", flush=True)
            if options.bench:
                print(json.dumps({**bench_processes(rend), **bench_round_trips(rend)}))
        except (Failure, subprocess.TimeoutExpired, OSError, ValueError, LookupError) as error:
            print(f"FAILED after {passed} checks. {error}", file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
