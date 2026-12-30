# Sunskip in a terminal, a Mac window and Metal

> This report includes retired examples and their original commands. See [the current game catalog](games.md) and [verification guide](verification.md) for commands to run today.

[Quickstart](../README.md) · [Light player](milestone-8.md) · [Build and test](../tools/check-micro) · [Measurements](../benchmarks/micro/check.py)

Use the terminal build for fast local searches. Use the CPU window for the smallest standalone Mac app in this comparison. Use the Metal window to test the GPU path. These are experiments with Sunskip and its atlas compiled into a specific build. The normal `rend export` choices stay the same. Replacing game code in these experiments requires a new build.

## Build and play

Start on Apple silicon with the [light player prerequisites](milestone-8.md#play). The GPU tests also need the [Xcode Metal Toolchain](https://developer.apple.com/documentation/xcode/downloading-and-installing-additional-xcode-components). If `xcrun -sdk macosx metal --version` fails, install the component in Xcode.

~~~sh
./tools/check-micro --metal --evidence .rend/qa/runs
~~~

The command prints a new evidence folder. Omit `--metal` for CPU and terminal tests only. In that folder, extract the players into separate directories.

~~~sh
ditto -x -k terminal.zip .
ditto -x -k cpu.zip cpu
ditto -x -k metal.zip metal
open cpu/Sunskip.app
~~~

Click or press **Space** or **↑** to jump. **R** restarts. **Esc** saves and quits. Then run `open metal/Sunskip.app`. Both apps use Sunskip’s usual [checkpoint and controls](milestone-8.md#play). Close one before opening the other. Each bundle targets macOS 14.4+ and is signed ad hoc for local testing.

Run `./terminal/play` in Ghostty or Kitty for an interactive game with [terminal graphics](https://sw.kovidgoyal.net/kitty/graphics-protocol/). **Space**, **Return** and **↑** jump. **R** restarts and **Q** or **Esc** quits. Each run starts fresh and leaves desktop saves alone. Use the launcher to get the measured allocator settings. Running the binary directly can exceed the budget.

## Search from any terminal

~~~sh
./terminal/play --sweep
./terminal/play --sweep --states > jumps.json
./terminal/play --pairs
./terminal/play --pairs --raw > pairs.bin
./terminal/play --replay > round.bgra
~~~

Each search taps Space at tick zero and runs for 300 ticks at 60 Hz. An Up tap consists of a press and release at the same tick. The [Blood search](../benchmarks/micro/src/micro.blood) copies the complete game checkpoint before each tap and advances up to eight ticks per call. The search includes ticks 0 and 300. Taps after death may start another round.

- `--sweep` finds all single taps that score. Add `--states` for all 301 final saves.
- `--pairs` finds all two-point pairs. `--raw` writes all 45,150 saves, including misses. The first tick runs from 0 to 299. For each first tick, the second runs from the following tick to 300. Each save contains 32 little-endian unsigned 32-bit words. Word 2 is the current score, counting from zero. The player holds at most one row of results at a time.
- `--replay` writes 303 raw BGRA frames, 320 × 180 each. Its tap at tick 125 clears the first crab.

In the measured version, first taps at ticks **117–134** and second taps at **221–238** cleared both crabs. Those are observed outcomes. The search tries every pair, including boundary cases.

## Reproduce the comparison

~~~sh
./tools/check-micro --metal --pairs --live --evidence .rend/qa/runs
~~~

- The default checks compare single taps with the packaged interpreter and every pair with an independent native replay. They decode terminal images, check input and interruption, compare the full pixel stream and enforce **less than 1,000,000 bytes** for the measured linked headless and terminal runs. The receiver and terminal host run separately.
- `--pairs` adds five fresh processes per method for the two-tap search. All return the same 5,779,200 bytes. [The reference](../tests/micro-sweep.c) starts every trial from the title. Timings include launch, the search, pipe transfer and exit. The host compares all bytes after timing. Each process measures row computation separately from writing. The raw command prints that time on standard error. This can take several minutes.
- `--metal` adds a real GPU test, a second pass with Metal API validation and a playable Metal bundle. `metal.json` separates CPU raster time, GPU execution and CPU time from submission through completion. The first frame is reported separately from the 302 warm frames. None measures display refresh.
- `--live` opens three fresh instances per player in rotating order, one at a time. Leave the Mac unlocked and idle with Accessibility access for the test. Each round starts, jumps, scores, ends and saves in a temporary home. The script saves `report.json` and the raw traces before applying the [light player limits](https://github.com/maskdotdev/rend/blob/78d04ad1/examples/sunskip/memory.json) to the reference. Use `node benchmarks/micro/control.mjs DIR` from the checkout to repeat that last check. The [release check](milestone-8.md#repeat-the-checks) still applies to the light export.

## What the numbers cover

Measurements below are from one Apple M5 Pro on macOS 26.7.2. Recheck on the intended hardware. A MiB here is 1,048,576 bytes. [Physical footprint](https://developer.apple.com/videos/play/wwdc2021/10180/) and maximum resident size are separate readings.

| Process in the terminal comparison | Peak footprint in bytes | Max resident bytes |
| --- | ---: | ---: |
| Empty executable linked to libSystem | 835,896 | 1,245,184 |
| Single jump search | 852,280 | 1,277,952 |
| Pair search, JSON or raw saves | 852,280 | 1,277,952 |
| Full replay | 852,280 | 1,409,024 |
| Interactive game in a test PTY | 917,840 | 1,507,328 |
| Interactive game in Ghostty | 917,840 | 1,507,328 |

The separate Ghostty process already used about **144 MiB** before the game started. A one-minute PTY session with 12 resets decoded all 3,613 pictures, ended with a score of two and peaked at the same 917,840 bytes. The PTY receiver runs outside the game. Neither a full windowed game nor the combined game and terminal fit in 1 MB.

Sunskip reuses a 15,360-byte buffer for 12 rows of pixels, compresses one RGB image at a time and sends it to the terminal. A full 320 × 180 BGRA image would occupy 230,400 bytes. The 132,096-byte indexed atlas is read-only and file-backed.

| Mac window | Median active footprint | Highest peak in three launches |
| --- | ---: | ---: |
| Light, interpreted game | 9.34 MiB | 12.80 MiB |
| CPU, linked game | 9.08 MiB | 9.16 MiB |
| Metal, linked game | 62.33 MiB | 65.58 MiB |

Active footprint is the median from 250 to 3,750 ms after the round starts, then the median across launches. The peak includes startup and shutdown. The second light trial exceeded the 10 MiB limit and dropped back near 9 MiB at about 4.6 seconds. Four immediate diagnostic repeats stayed below 9.3 MiB. The next three-launch comparison passed with a peak of 9.24 MiB. The cause of the spike remains unresolved. A separate empty AppKit window measured 5.61 MiB before display, with no game or renderer.

### Where Metal spends memory

[Blood](../platform/metal/src/renderer.blood) owns the device, queue, pipeline, atlas, surface textures and [compute dispatch](https://developer.apple.com/documentation/metal/performing-calculations-on-a-gpu) through [typed bindings](../platform/metal/src/metal.blood). The GPU program is a compiled [Metal shader](../engine/shaders/arcade.metal). AppKit and Core Animation still present the window. Both backends draw into the same kind of shared surface.

Without a window, the test process measured 2.14 MiB before Metal setup, 3.66 MiB with the pipeline ready and 56.95 MiB after the first completed picture. A separate executable that only filled a 230,400-byte buffer reached a median of 47.91 MiB after its first Metal command across three launches. This happened without a game, sprite shader or atlas.

In the original comparison, median CPU raster time was 51.5 µs. [GPU execution](https://developer.apple.com/documentation/metal/mtlcommandbuffer/gpustarttime) took 51.8 µs and submission through completion took 387.6 µs. The 303 game frames and 65 synthetic cases matched the CPU renderer exactly. This tiny workload favors the CPU. Larger scenes need their own comparison.

### What the agent speedup means

| Method | Simulation, ms | Full command, ms |
| --- | ---: | ---: |
| Interpreted, draw packets on every tick | 22,233.94 | 22,242.00 |
| Native, draw packets on every tick | 1,933.05 | 1,940.11 |
| Native, simulation only on every tick | 488.28 | 494.72 |
| Native, up to eight ticks per call | 98.83 | 105.05 |
| Interpreted, shared checkpoints and batches | 524.69 | 531.90 |
| Native, identical C search and batches | 35.27 | 41.21 |
| Native Blood search, direct executable | 24.57 | 30.61 |
| Native Blood search through the supplied launcher | 24.42 | 37.27 |

The columns are independent medians of five runs. Each search tried the same 45,150 pairs and produced the same saves. None rasterized pixels. A separate three-run pilot took 37.39 s for the original method and 85.36 ms for the launcher. Load and startup costs vary.

- **41.8×** came from changing the algorithm while keeping the packaged Wasm game. It skipped draw packets, took multiple steps per call and reused checkpoints.
- **12.9×** separated the interpreter and linked Blood game when both used the same C search. Moving the search loop into Blood reduced the native command from 41.21 ms to 30.61 ms before the launcher.
- **597×** compares the original method with the complete launcher command. Against the optimized Wasm search the launcher was **14.3×** faster. In the original window comparison, a separate test of 120 ordinary headless rounds with draw packets on both sides measured **7.5×**. These are CPU tests. They do not measure displayed frame rate.
