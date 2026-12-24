# Emberfall Grand Siege

There are **100,000 fighters** on the field at the start. The gate is on the left. Keep it standing for one minute. At two seconds, the commander freezes a section of the invading army. Watch where the fire lands, then rewind five seconds and try a different cast.

```sh
./rend siege --grand demo
./rend siege --grand demo --target web
```

The first command opens the native player on macOS and the browser elsewhere. The second opens the self-contained HTML file. For a battle you control from the start, use `./rend siege --grand native` or `./rend siege --grand web`. Run `./rend siege --grand build --target both` to get the paths without opening a window. The build needs the [Legions toolchain and local Fractara art](legions.md).

To share a playable tour with no build tools at the other end, save it to a new file. The HTML opens directly. The ZIP uses the [optional Zopfli dependency](legions.md#offline-zip). It checks both decompressed streams and enforces a 1 MiB limit on the entire archive.

```sh
./rend siege --grand demo --save tour.html
./rend siege --grand demo --save tour.zip
./rend siege --grand demo --seed 74 --save hardest.html
```

| To do this | Use |
| --- | --- |
| Pause or resume | **Space** |
| Advance a single tick while paused | **.** |
| Choose Rally, Firestorm or Frost | **1**, **2** or **3**, then click the field |
| Hand control to the agent or take over | **A** |
| Rewind five seconds or start over | **Z** or **R** |
| Visit the whole field, a formation and the front line | **V** or right-click at the pointer for 1× → 3× → 12× |
| Follow the nearest fighter, then release them | Point at a fighter and press **T** twice, once to follow and once to stop |
| Pan | Arrow keys or click the map |
| Hide the controls or switch terrain lighting | **H** or **L** |
| Switch between 60 Hz and smooth presentation | **F** |
| Start the tour from the opening screen or replay a finished battle | **D** |

The tour moves the camera. Zooming or tracking lets you direct the view. On Mac, drag the clock or a black bar to move the window and drag an edge to resize it. The **Window** menu provides Zoom, Move to Center, Minimize (**⌘M**) and Close (**⌘W**). Changing focus pauses the battle. Press **Space** to resume.

The original 1,000-fighter game, the 10,000-fighter `--legion` game and this `--grand` game have separate recordings. The [one-spell drill and showcase](legions.md) use Legions cases.

## What actually runs

- Every fighter has an ID, position, health, class, timers, velocity and an order. Forty thousand guard the gate and sixty thousand attack. Fallen soldiers return as reinforcements. The cumulative slain count can exceed the starting population.
- The [simulation](../examples/siege/src/grand_march.blood) advances **60 fixed ticks per second**. Each tick rebuilds a 16-pixel spatial grid for both armies. Every slot advances, including movement and timers. Groups of four take turns reconsidering orders once every eight ticks. A nearby cell contributes a rotating representative. This bounds targeting work in dense crowds. Hits resolve in ID order.
- **Smooth** starts on. A 120 Hz display can receive an extra pose halfway between ticks. The [renderer](../examples/siege/src/grand_view.blood) projects velocities and projectile flight from the current tick. It never advances the rules to draw a frame. Pausing, replaying and switching frame rates preserve the same battle.
- At 1×, the lit helmet, cloak and shadow fit in a few pixels. At 3×, fighters carry recognizable weapons. At 12×, [full-size poses](../examples/siege/src/grand_detail.blood) draw in depth order over [filtered terrain](../examples/siege/src/grand_ground.blood). Fighters outside the camera still simulate. All three views share one 1536 × 864 software framebuffer format.
- The browser receives RGBA through Canvas 2D. The [Mac host](../platform/native/macos/siege.m) lets Blood draw BGRA straight into an IOSurface for Core Animation. Neither player needs a second full-size copy for lighting.
- At 12× the Mac splits the image along row 432. The main thread paints the upper half and one worker paints the lower half. They finish the terrain before lighting the gate, then draw the soldiers in each half before a single pass for spells and controls. Both draw directly into the same frame. The worker sleeps at other zoom levels. If it cannot start, the ordinary single-threaded renderer still draws all three views.

## Playtest without a display

```sh
./rend siege --grand playtest --agent --save defended.json
./rend siege --grand replay defended.json
./rend siege --grand watch defended.json --target web
./rend siege --grand sweep --seed 1 --trials 30 --ticks 3600 --jobs 6 --agent --save hardest.json
```

A sweep gives each worker its own world. It reports actual ticks played, includes a checksum in seed order and can save the hardest battle after independently replaying it. A saved case contains the orders and the expected outcome. The [reference case](../examples/siege/cases/grand.json) is a complete example.

To try a thousand different ways to play five seconds, fork at ten seconds. Save a case for the test suite and a playable page for another player.

```sh
./rend siege --grand search --at 600 --ticks 300 --trials 1000 --jobs 10 --save winner.json
./rend siege --grand watch winner.json --save winner.html
```

Open the page and press **Space**. The recording pauses at tick 900. **Z** takes you back to tick 600. **Space** resumes play. Export verifies the recording from the seed before writing a new file. It refuses a damaged case or an existing destination.

On seed 1234 this search found 995 different outcomes. Of the 1,000 trials, 927 improved on waiting. Trial 385 cast Frost at tick 655, Rally at 685 and Firestorm at 820. Both the waiting branch and the winner had 1,000 gate HP at tick 900. The winner had 35,633 kills and 16,506 losses, improving those counts by 9,817 and 1,950 respectively. Workers shared the wait before each first cast, so the run advanced 210,265 ticks. These five-second trials are a separate measure from full battles.

For a fork, keep one session alive. This example gives two candidate attacks exactly the same starting state. Each mark costs one session copy. Request the entire roster with `{"op":"observe","fighters":true}` only when you need it.

```sh
./rend siege --grand session <<'ORDERS'
{"op":"reset","seed":1234}
{"op":"advance","ticks":120}
{"op":"cast","action":"frost","x":1156,"y":416}
{"op":"advance","ticks":15}
{"op":"mark","name":"frozen"}
{"op":"cast","action":"fire","x":1124,"y":416}
{"op":"advance","ticks":60}
{"op":"restore","name":"frozen"}
{"op":"cast","action":"fire","x":984,"y":416}
{"op":"advance","ticks":60}
ORDERS
```

At tick 195 the first branch has 7,695 kills. The second has 7,019. Resetting from the mark restores the same cooldowns and 434 kills at tick 135.

## Reproduce the measurements

A Blood model check covers combinations of camera, tracking, lighting and HUD controls. Separate tests cover all 17 bits of a target ID, the last invader and the two corners where a projected weapon can just enter the screen. This generated test compares 16-color terrain against a scalar shader, checks channel order and verifies the guard pixels beside each row.

```sh
./rend blood test examples/siege -k 'packed terrain paints' --engine vm --seeds 0:256 --format=compact
```

Run the headless suite first, then add actual display and browser checks.

```sh
./tools/check-siege --grand --trials 30 --jobs 6
./tools/check-siege --grand --live --full --performance --trials 1000 --jobs 10 --evidence .rend/qa/runs
```

The live check needs macOS, the local assets, Playwright Chromium and WebKit and a visible window. For the performance gate use a 120 Hz display. On other displays omit `--performance` to keep the memory, replay and pixel checks and report the actual cadence.

1. The parity pass waits for all 7,201 frames including tick zero. It saves selected real frames and states. Both browser engines must match the Mac at 18 points, including half ticks. A rewind must restore the previous fighters. This run can last longer than a minute.
2. The pacing pass uses the ordinary display clock, skips late slots, and rejects duplicate or out-of-order frame IDs. It records frame intervals separately from time spent in the callback. The gate requires at least 119.4 submissions/s for a 60-second battle within 100 ms, with p95 work under 8.33 ms. These are unique submissions to Core Animation. The compositor and panel can still omit a frame.
3. The controls pass drives the Mac player's input and visibility handlers over 420 frames. It zooms, tracks, switches lighting and the HUD, briefly covers and uncovers the window 14 times, steps and rewinds. The pool must survive the brief interruptions without allocating a fourth surface. A long pause must leave just the front picture.

All three Mac runs must stay below 30 MiB of process physical footprint, including startup and the final screen. The lifetime high-water mark comes from macOS `proc_pid_rusage`. This is a charge to the game process. It excludes other processes such as WindowServer and differs from RSS. Launch the app through Rend or Finder so Launch Services applies its [allocator settings](../platform/native/macos/siege.plist). For direct execution set both `MallocSpaceEfficient=1` and `MallocMaxMagazines=1`.

The [split drawing check](../tests/siege/grand.mjs) deliberately paints the lower half first in Wasm. After each pass it checks that the other half and the guard bytes are intact. The two halves together must match a single full-frame draw. It exercises both whole and half ticks with the controls visible and hidden. Both live Mac passes must use the worker.

Use the directory printed by the live run in place of `RUN_DIR`. The lighting probe checks the captured state and picture before timing both lighting settings on that state. The browser runs need foreground focus for a minute each. They measure real canvas submissions and verify the final state and pixels.

```sh
node benchmarks/siege/measure.mjs RUN_DIR
node benchmarks/siege/measure.mjs RUN_DIR --browser chromium
node benchmarks/siege/measure.mjs RUN_DIR --browser webkit
unzip tour.zip -d extracted
node tests/siege/grand.mjs extracted/Emberfall.html RUN_DIR
```

The last two commands verify a saved tour of the reference seed. Both browsers must play the extracted game offline and reproduce the entire checkpoint sequence.

## Memory per game

| Component | Allocation |
| --- | ---: |
| Fighter records, 3 words each | 1,200,000 bytes |
| Other session data, including orders, camera and replay | 4,224 bytes |
| Prepared artwork | 1,512,704 bytes |
| One 1536 × 864 framebuffer | 5,308,416 bytes |
| Maximum three Mac framebuffers | 15,925,248 bytes |
| Eleven snapshots for seeking | 13,246,464 bytes |

The first two rows make up the complete 1.1484 MiB session. The render pool includes the front picture and drops back to one surface when idle. A fourth surface alone would add 5.06 MiB. The remaining process footprint includes AppKit, the runtime, code, stacks, scratch space and allocator pages.

A covered window used to release spare surfaces immediately. macOS could still be displaying one, so its replacement briefly charged another 5.06 MiB. A stress test reached 34.24 MiB this way. The host now stops the display clock, keeps the pool for 750 ms and checks whether the compositor has finished with each spare surface. The timer makes at most four attempts. If any are still busy, the pool keeps them for reuse.

In a separate input test, the original titled window reached 31.81 MiB. Two tests with the title bar and opening animation disabled measured 26.31 and 26.38 MiB. The comparable runs with just the opening animation disabled measured 29.33 and 29.05 MiB. Grand Siege uses the resizable frameless window. The other two games retain their title bars.

On Mac the eleven snapshots reside in a temporary file. The game maps it read-only while seeking, checks the seed and prior orders, and can replay from the beginning if no snapshot is available. Temporary storage and reclaimable filesystem cache still cost resources outside the process. On web those slots are inside the fixed Wasm memory. Its size excludes JavaScript, the browser, the canvas and the compositor. A worker sweep or a session with many agent marks has a different memory budget than one player.

## Measuring battles and training steps

A **world tick** advances one entire battle by 1/60 second. A complete defense plays 3,600 ticks. A breach can end early. A **fighter slot tick** counts one slot visited for one tick, including waiting reinforcements. A **frame** is one picture from the current battle. Use actual simulated ticks in the sweep report when comparing runs. A world with a hundred fighters still produces one battle outcome.

PufferLib moves the environment loop out of Python, allocates buffers at startup, writes observations directly into training memory and can overlap stepping with policy inference. It also trades memory for speed. Its authors describe a 250 MB pathfinding cache for one MOBA environment. [PufferLib's environment design](https://puffer.ai/blog/2.0/) Its current training implementation uses CUDA C and reports 15 million steps per second for its standard model on an RTX 5090. [PufferLib 4.0 training results](https://puffer.ai/blog/4.0/) The trainer increments its step counter by rollout length times total agents. [Rollout counter](https://github.com/PufferAI/PufferLib/blob/64e45702080a4fd60873ba0fbd0de6f08a16520b/src/pufferl.cu#L2485-L2489)

The [CPU environment loop](https://github.com/PufferAI/PufferLib/blob/64e45702080a4fd60873ba0fbd0de6f08a16520b/src/pufferl.cu#L1177-L1187) steps a group of worlds with OpenMP. Rend's built-in commander runs in the same Blood program as the battle. It has no external inference to wait for. The [schedule benchmark](../benchmarks/siege/schedule.mjs) isolates the effect of synchronization on the same seeds, rules and outcomes. It compares the dynamic worker queue with static OpenMP groups that synchronize every tick, at each 15-tick command opportunity, every second or once per battle. Both schedules use the built-in Blood commander and the same rules. PufferLib is a reference for the scheduling experiment.

```sh
./rend siege --grand sweep --seed 1 --ticks 3600 --trials 100 --jobs 15 --agent
node benchmarks/siege/schedule.mjs --grand --sweep-only --worlds 100 --jobs 15 --repeats 1
node benchmarks/siege/schedule.mjs --grand --worlds 30 --jobs 15 --repeats 2
node benchmarks/siege/schedule.mjs --worlds 120 --jobs 15 --repeats 2
```

Use a job count no larger than the number of available CPUs. The optional comparison needs OpenMP (`libomp` with Apple Clang). The ordinary sweep and `--sweep-only` only need pthreads. On macOS, the benchmark also collects peak footprint and retired instructions for the worker program via `/usr/bin/time -l`. This excludes Node and the compiler. Compare `sweep_checksum` with the public CLI's `checksum` on the same seeds.

All 100 gates held on seeds 1–100, totaling **360,000 world ticks**, or 6,000 seconds of play. Seed 74 had the lowest final gate health at 651 HP. The following runs used 15 workers on the same M5 Pro.

| Run | Time in workers | Worker CPU seconds | Entire command | Simulated seconds per worker wall second |
| --- | ---: | ---: | ---: | ---: |
| Before the grid optimization | 84.872 s | 492.9 | 84.93 s | 70.7 |
| Optimized, including a build | 40.829 s | 456.2 | 42.76 s | 147.0 |
| Independent `--sweep-only` run on battery | 85.555 s | 469.9 | — | 70.1 |
| Optimized, cached executable | 58.670 s | 468.6 | 58.72 s | 102.3 |

The fastest run advanced 8,817 whole worlds by one tick per second across all workers. That is about 882 million fighter slots visited per second. A slot visit can be as simple as counting down a timer. The grid optimization reduced CPU time by about 7% in the first comparison. Most of the wall-time difference came from how much CPU time was available to the game on this shared machine.

The independent `--sweep-only` run peaked at **21.33 MiB** for the worker process. The 15 workers kept 1.5 million fighter slots live at once. All four runs produced checksum `35661ec0358c881b81261d4e539287ce1835663756a0dd0b4f8b53ab149c5f57`.

### What waiting costs

Each entry below gives wall time in seconds for two runs on the same Mac, in opposite test orders. These are complete battles with 15 workers, identical seeds within each column and the same final fighter digests. OpenMP used passive waiting. Compare the two one-tick rows to isolate waiting while keeping the calls into Blood the same.

| When the workers wait for one another | 30 Grand Siege defenses | 120 Legions defenses |
| --- | ---: | ---: |
| Rend queue, pick up another battle when ready | 14.91 / 17.71 | 6.00 / 5.83 |
| Static groups, one-tick calls with no wait | 14.95 / 19.68 | 6.56 / 5.70 |
| Static groups, wait every tick | 20.84 / 23.40 | 9.30 / 8.36 |
| Static groups, wait every 15 ticks | 19.84 / 19.48 | 6.93 / 6.95 |
| Static groups, wait every 60 ticks | 19.74 / 16.61 | 6.38 / 6.14 |
| Static groups, wait at the end | 16.46 / 15.79 | 5.75 / 5.38 |

The static Grand Siege group kept 30 states resident, peaking around 38.8 MiB. The queue reused one state per worker and peaked around 21.3 MiB. A learned policy could benefit from grouping requests for inference. In this test, the commander can act entirely within each world. Making worlds wait for the slowest one on every tick added elapsed time in both runs.

For comparison, the [PufferLib CPU Craftax benchmark](https://github.com/PufferAI/PufferLib/blob/64e45702080a4fd60873ba0fbd0de6f08a16520b/tests/bench_craftax_sps.c) ran 8,192 environments on 15 threads here. The three repeats measured 969,451, 919,723 and 1,005,978 environment steps/s. An earlier run measured 615,460. This build used Apple Clang with `-O3 -mcpu=native` and libomp. For headless play three Raylib functions returned false (`IsWindowReady`, `IsKeyDown` and `IsKeyPressed`). The benchmark uses random actions, 32 warmup steps and 128 timed steps per environment. It does no policy training or siege simulation.

The [10,000-fighter benchmark](legions.md) ran 10,000 complete defenses in 421.75 seconds. Running 100 times **that many battles** in one minute would require 60 million whole-world ticks per second, about 703 times that measured throughput. A training step rate alone cannot establish that speed.
