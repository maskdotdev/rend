# Sunskip on the Blood player

[Quickstart](../README.md) · [All export targets](milestone-6.md) · [The player loop](../platform/native/src/player.blood) · [Measurement code](../benchmarks/platform)

## Play on a Mac

On an Apple silicon Mac with Xcode, use the [offline export tools](milestone-6.md#build-for-a-platform). The build uses Blood 0.0.19 and WAMR 2.4.6. Building the Blood player alone skips SDL entirely.

~~~sh
./rend export sunskip --target macos --player blood
folder=$(mktemp -d .rend/sunskip.XXXXXX)
ditto -x -k .rend/exports/sunskip/v1/macos-arm64-blood/Sunskip.zip "$folder"
open "$folder/Sunskip.app"
~~~

Press **Space**, **↑** or click in the game to start. Jump just before the first crab. **R** restarts and keeps your best score. Close one player before opening the other. The two apps share the same game ID and save in `~/Library/Application Support/Rend/org.rend.sunskip/checkpoint.bin`.

**Choose a player at export time.** The default `sdl` includes gamepads. The `blood` player handles keyboard and mouse for one-button sprite games with an 8-bit RGBA atlas. Use `both` to compile the game once and put the two downloads side by side. Each ZIP contains an ad hoc signed Mac app for local testing. The app targets macOS 12 or later. Only the listed hardware and OS were measured. There is no developer signature, notarization or public distribution.

~~~sh
./rend export sunskip --target macos --player both
./rend export check sunskip --runs 100
~~~

The SDL build stays in `macos-arm64/`. The new one lives in `macos-arm64-blood/`. The regular export checker opens the actual ZIPs and plays the game module from each one. The window check below covers the rest of the path.

## What runs where

- **Blood** owns the [60 Hz clock](../platform/native/src/clock.blood), input ownership, suspension, save scheduling, checkpoint restoration, recovery and shutdown. The loop accepts a [Host service](../platform/native/src/bridge.blood) so a test can supply a clock and a stream of events. The compiled player exports `rp_run` as native arm64 code.
- **macOS** delivers events and provides the [window and display link](../platform/native/macos/window.m). The [AppKit adapter](../platform/native/macos/player.m) reads the bundle, submits frames, writes saves atomically and reports errors. The adapter reads at most 128 bytes of checkpoint data. An unreadable file or a failed move to `checkpoint.rejected` leaves the original in place and disables saving for that run.
- **Both exports** use the same Blood game compiled to Wasm, WAMR interpreter, validated drawing packets, OpenGL renderer, GLSL shaders and sprite atlas. The Blood player decodes the atlas with Core Graphics. The app contains no development server, live reload controller or benchmark probe. The preview, updater, other games and other targets keep their existing hosts.

## Repeat the checks

~~~sh
# 16 tests in Blood, including a state model and 200 generated sessions
BLOOD_NO_VERDICT_CACHE=1 ./rend blood test platform/native --format=compact

# Both signed packages, 100 corpus runs each, simulated player, disk and window input
./tools/check-platform

# Real presses, save handoff, then a three-way benchmark
./tools/check-platform --live --benchmark --evidence .rend/qa/runs

# Use the exact folder printed by that run
./tools/check-platform --verify .rend/qa/runs/platform.XXXXXX
~~~

The [Blood tests](../platform/native/src/player_tests.blood) exhaust the button ownership model and compare each transition with the real loop. Generated sessions vary event order, time, swap cost and disk or screen failure.

The [linked test](../tests/native-loop.c) runs the exported Wasm in the real interpreter and simulates time. It first checks 36,000 title ticks for excessive wakeups. It then times 120 five-second runs through the first jump and second crab, with 36,000 gameplay ticks in total. Every round must save a score of one. Each restart consumes the prior checkpoint. The timing excludes compilation, graphics and disk access. Separate checks cover hiding, a damaged save and a persistent display failure.

The [live test](../tests/mac-player.swift) launches unmodified, signed apps in temporary homes. It sends macOS key events to those processes, clears a crab, hides and resumes, then verifies that the other player can keep the score. It repeats the handoff in reverse. Leave the Mac unlocked and the games in front. Keyboard events require Accessibility permission. Window screenshots are optional and use Screen Recording permission. Captures and receipts are kept when `--evidence` is set.

### Measure and replay

`--benchmark` builds separate instrumented copies using the same host targets and release settings. It runs the normal SDL build, the Blood build and an SDL control that skips gamepad initialization. The control keeps SDL linked, so it has the same download size as the default. It helps separate the cost of initializing controllers from the rest of the player.

1. Warm each variant with a visual run. Hash the full RGBA framebuffer at selected game ticks. Compare only shared ticks, including a jump and a crash. Readback can stall a frame, so the timed passes contain no pixel reads.
2. Run all six launch orders. Each process warms up for 60 ticks. Each of three rounds starts with R and Space, sends Up after reaching tick 125, clears the first crab and collides with the second. Stop each round at tick 300. Test inputs enter each player's event queue. The normal clocks, rendering, file writes and event pumps keep running.
3. Hide the app, allow one second to settle and sample for at least four seconds. Check for zero hidden swaps. Divide CPU time and interrupt wakeups by actual elapsed time. These short samples describe immediate background behavior.
4. [Replay](../benchmarks/platform/replay.mjs) the recorded inputs and tick deltas in an independent Wasm host. Compare the checkpoint and draw packet hash for every gameplay swap. [Verify](../benchmarks/platform/verify.py) the downloads, assets, traces, matching pixels and summary without opening a window. This needs Python and Node, and no native build.

Keep windows visible during the benchmark. If another app covers one, run `./tools/check-platform --resume DIR` with the printed evidence folder. Completed trials are replayed. An interrupted trial is recorded as `.partial` and starts again. The tool checks both signed builds, probe executables and experiment settings before combining results. For a short smoke test use `--benchmark --trials 1 --rounds 1 --idle 2`.

## Results on Apple silicon

**The signed download shrank by 558,384 bytes (77.0%).** Both players ran the same 9,952-byte Wasm module. The executable accounted for 558,031 bytes of the difference. The desktop icon alone accounts for 59.0 KiB in either ZIP.

| Size | Blood | SDL |
| --- | ---: | ---: |
| Executable inside ZIP | 78.3 KiB | 623.3 KiB |
| Game files inside ZIP | 17.7 KiB | 17.7 KiB |
| Whole ZIP | 162.9 KiB | 708.2 KiB |
| Extracted file bytes | 360.9 KiB | 1,681.6 KiB |

Apple M5 Pro, macOS 26.7.2, Apple Clang 21.0.0, 2,304 × 1,296 backing pixels, 120 Hz maximum. Short runs on a shared machine. The table reports the first four complete launch orders, with four runs per variant. A covered window interrupted the fifth order. The first four orders never launch the SDL control first. Treat the launch and CPU differences as directional. Each entry is a median except for the two totals. Each timing percentile is calculated within a run before taking the median.

| Measurement | Blood | SDL | SDL without gamepad startup |
| --- | ---: | ---: | ---: |
| Warm process launch to first swap | 179.6 ms | 215.9 ms | 200.8 ms |
| Gameplay swaps per second | 60.37 | 60.09 | 60.18 |
| Swap interval, p95 | 17.60 ms | 17.56 ms | 17.44 ms |
| Swap interval, p99 | 20.32 ms | 18.93 ms | 17.72 ms |
| Process CPU during play | 5.14% | 5.63% | 5.15% |
| Physical footprint during play | 164.9 MiB | 163.1 MiB | 162.8 MiB |
| CPU while hidden | 0.012% | 0.195% | 0.176% |
| Interrupt wakeups per second while hidden | 1.0 | 122.2 | 122.2 |
| Total gameplay intervals above 25 ms | 15 | 27 | 2 |
| Total gameplay swaps verified | 3,620 | 3,585 | 3,621 |

CPU uses 100% for one fully occupied core. The physical footprint is the median of process samples during play. Swap intervals measure time between returns from the host swap operation within a round. Pressing a button can produce an extra swap between ticks. The launch clock starts just before spawning the instrumented process. Caches were warm. No cold boot, display scanout, input-to-photon latency or battery measurement was attempted.

The strongest differences were the smaller package and fewer background wakeups. Blood used 1.8 MiB more during play and its p99 swap interval was 1.39 ms longer than SDL’s. The first order had several long stalls in both players. Every hidden sample recorded zero swaps. An independent Wasm host matched all 10,826 timed gameplay swaps. The separate visual passes matched all 8 shared RGBA samples. Every jump started at tick 125. Real keyboard play on the uninstrumented apps cleared the first crab and transferred the high score in both directions.

The linked headless test took a median **62.9 ms for 120 five-second games** in seven consecutive standalone runs (61.5–63.0 ms). The first pass during other build and test activity took 411.7 ms. Use the batch timing to estimate local playtest throughput after setup. The native desktop game still runs in real time.
