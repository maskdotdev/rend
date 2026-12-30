"""Exercise the shipped Blood font command in fresh processes. No source atlas is touched."""
import argparse
import ctypes
import hashlib
import json
import os
from pathlib import Path
import statistics
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parents[1]
MIB = 1 << 20


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


# Linux counts what the starting process had in memory as part of the peak of the program that it starts, and this
# interpreter alone has more than the budget. There a small shell starts the worker and ends, and the worker becomes
# a child of this process, whose rusage has nothing but its own peak and that of the shell.
ADOPT = sys.platform == "linux"
if ADOPT:
    PR_SET_CHILD_SUBREAPER = 36
    require(ctypes.CDLL(None).prctl(PR_SET_CHILD_SUBREAPER, *[ctypes.c_ulong(n) for n in (1, 0, 0, 0)]) == 0, "cannot adopt the worker")


def measure(binary, mode, target, options):
    """Use wait4 on the worker alone, excluding the build, shell and test harness."""
    table = target.with_suffix(".blood")
    args = [binary, str(ROOT), mode, str(target), json.dumps(options, ensure_ascii=False)]
    if ADOPT:
        args = ["/bin/sh", "-c", '"$@" &', "sh", *args]
    with table.open("wb") as output, tempfile.TemporaryFile() as diagnostics:
        start = time.monotonic()
        pid = os.posix_spawn(args[0], args, os.environ, file_actions=[
            (os.POSIX_SPAWN_DUP2, output.fileno(), 1),
            (os.POSIX_SPAWN_DUP2, diagnostics.fileno(), 2),
        ])
        if ADOPT:
            require(os.waitpid(pid, 0)[1] == 0, "the shell did not start the worker")
            pid = -1
        _, status, usage = os.wait4(pid, 0)
        ms = (time.monotonic() - start) * 1000
        diagnostics.seek(0)
        require(status == 0, diagnostics.read().decode(errors="replace") or f"font exited with status {status}")
    peak = usage.ru_maxrss * (1 if sys.platform == "darwin" else 1024)
    return table.read_bytes(), peak, ms


def check(binary, label, options, budget, repeats, pages):
    samples, peaks, hashes = [], [], set()
    with tempfile.TemporaryDirectory() as tmp:
        for i in range(repeats):
            path = Path(tmp) / (str(i) if pages else f"{i}.png")
            source, peak, ms = measure(binary, "squares" if pages else "latin", path, options)
            peaks.append(peak)
            samples.append(ms)
            # The comment above the table says which command wrote it and may be worded differently.
            digest = hashlib.sha256(b"".join(line for line in source.splitlines(True) if not line.startswith(b"//")))
            if pages:
                require(b"columns: 19, em: 40" in source, "unexpected cell grid")
                require(len(list(path.glob("*.webp"))) == pages, "wrong number of pages")
                size = 0
                for n in range(1, pages + 1):
                    data = (path / f"kr-{n}.webp").read_bytes()
                    require(data[8:16] == b"WEBPVP8L" and data[20] == 47, "expected lossless WebP")
                    bits = int.from_bytes(data[21:25], "little")
                    width, height = 1 + (bits & 16383), 1 + ((bits >> 14) & 16383)
                    require(width * height <= MIB, "single-level R8 page exceeds 1 MiB")
                    if n == 1:
                        require((width, height) == (992, 992), "fixture no longer fills the page")
                    digest.update(data)
                    size += len(data)
            else:
                data = path.read_bytes()
                require(data[16:24] == bytes.fromhex("0000020000000200"), "expected a 512x512 atlas")
                require(b"512 by 503." in source and len(data) <= 103255, "Latin layout or download size regressed")
                digest.update(data)
                size = len(data)
            hashes.add(digest.hexdigest())
    print(f"{label}  {max(peaks)/MIB:.2f}/{budget} MiB peak RSS  "
          f"{statistics.median(samples):.1f} ms median  {size} image bytes  {repeats} run(s)", flush=True)
    require(len(hashes) == 1, f"{label} output changed across runs")
    require(min(peaks) > 0 and max(peaks) <= budget * MIB, f"{label} missing RSS or over budget")
    if pages == 31:
        require(hashes == {"b4b1d21c6edb4de35157cd6eece70355eaf05810be702c141ca269c9f69d6403"},
                "Hangul table or page bytes changed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--full", action="store_true", help="also verify all 11,172 Hangul syllables")
    parser.add_argument("--latin-only", action="store_true", help="run without the optional Noto install")
    args = parser.parse_args()
    require(not (args.full and args.latin_only), "full verification requires Noto")
    require(sys.platform in ("darwin", "linux"), "RSS measurement requires macOS or Linux")
    binary = subprocess.check_output([ROOT / "rend", "font-path"], text=True).strip()
    check(binary, "Latin", dict(x=0, y=0, w=512, h=512), 8, 3, 0)
    if not args.latin_only:
        check(binary, "Korean page", dict(language="kr", letters="".join(chr(0xac00+i) for i in range(361))), 10, 3, 1)
    if args.full:
        check(binary, "All Hangul", dict(language="kr", set="hangul"), 16, 1, 31)
