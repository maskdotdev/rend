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

## The same battle in quads

`./rend run grand_siege_quads` shows the same rules through the [quad list](drawing.md), so the graphics card draws it at the full resolution of the window. Everyone in view is one quad with a real pose at every zoom, sorted by the ground they stand on, and moves smoothly between two ticks. Keys, inputs and results are those of Grand Siege. Its recordings start with `GSQ1`.

`draw_quads` in `examples/siege/src/quad_scene.blood` is the way in. It draws up to about 104,000 quads. The atlas comes from `examples/grand_siege_quads/art.mjs`, needs the local Fractara art and stays in `.rend/`. The ground has its own shader, so `--frame` and `--sheet` need Chromium.

## Playtest without a display

[Play from Python](batch.md) for live decisions in many worlds, or [try every spell placement](batch.md#try-every-aiming-position) from one checkpoint. Add `--spell all --page lab.html` to compare 2,268 casts on a playable map. [Run the planner](batch.md#play-a-full-defense-with-lookahead) to let an agent evaluate alternatives throughout a full minute.

```sh
./tools/compare-siege 85b18ff
```

This compares the current checkout against a local revision without switching branches. It builds both versions with the pinned compiler, runs three agent victories and one unattended loss, and compares all 301,056 words on every tick including tick zero. A difference stops the test and prints the seed, tick and word. Only time spent in the simulation calls counts towards each thread CPU measurement. First-to-run alternates each tick. Neither player loads art or renders during this test. Add `--all` before the revision to compare every tick at all three sizes. Each JSON line identifies the roster by its state size of 301,056, 32,768 or 16,384 words.

```sh
./rend siege --grand playtest --agent --save defended.json
./rend siege --grand replay defended.json
./rend siege --grand watch defended.json --target web
./rend siege --grand sweep --seed 1 --trials 30 --ticks 3600 --jobs 6 --agent --save hardest.json
```

A sweep gives each worker its own world. It reports actual ticks played, includes a checksum in seed order and can save the hardest battle after independently replaying it. A saved case contains the orders and the expected outcome. The [reference case](../examples/siege/cases/grand.json) is a complete example.

To find out whether one good defense works on other seeds, pass its recording to `--orders`. Try [the planner’s first defense](../examples/siege/cases/first-defense.json) on 100 other battles.

```sh
./rend siege --grand sweep --orders examples/siege/cases/first-defense.json \
  --seed 101 --trials 100 --jobs 15 --save weakest.json
./rend siege --grand watch weakest.json
```

Rend replays the source once, checking its roster, checksum and result before starting the timer. Each worker starts a new world and takes just the spell orders, in order and at the original timestamps. There is no aiming or lookahead during the sweep. Choose `--agent` for the built-in commander instead. The two modes are mutually exclusive.

The default limit is 3,600 ticks. A shorter recording leaves the remaining time to play out. A shorter `--ticks` includes orders due at that exact tick. A gate may fall before the next order, in which case the sweep records the loss and the saved replay contains only the prefix actually played. The `orders` field reports the source case and number of scheduled casts. Source verification and saving are outside the worker timing.

To try a thousand different ways to play five seconds, fork at ten seconds. Save a case for the test suite and a playable page for another player.

```sh
./rend siege --grand search --at 600 --ticks 300 --trials 1000 --jobs 10 --save winner.json
./rend siege --grand watch winner.json --save winner.html
```

Open the page and press **Space**. The recording pauses at tick 900. **Z** takes you back to tick 600. **Space** resumes play. Export verifies the recording from the seed before writing a new file. It refuses a damaged case or an existing destination.

On seed 1234 this search found 995 different outcomes. Of the 1,000 trials, 927 improved on waiting. Trial 385 cast Frost at tick 655, Rally at 685 and Firestorm at 820. Both the waiting branch and the winner had 1,000 gate HP at tick 900. The winner had 35,633 kills and 16,506 losses, improving those counts by 9,817 and 1,950 respectively. Workers shared the wait before each first cast. These five-second trials are a separate measure from full battles.

In the reference run, ten workers advanced 210,260 ticks in 35.61 seconds. The whole search took 37.46 seconds. Across 200 separate restores, the 95th percentile was 0.1873 ms including the JSON request and response.

For a few manual choices, use the JSON session. Every ordinary reply includes suggested targets. If you already know where to aim, send `{"op":"advance","ticks":60,"survey":false}` to skip counting both armies and scoring the 756 aim points. You still get the tick, gate health, kills, losses, cooldowns, casts and verdict. Request `{"op":"observe"}` when you need suggestions again.

For hundreds of choices, [use native forks](batch.md). The policy and workers share arrays in one process. Only the setup manifest and any cases you choose to save need a JSON boundary. No game state crosses a pipe between decisions.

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

If a run misses the rate, check `realtime.surface_wait` in `summary.json`. Each attempt starts when there is no safe buffer to draw into. The total includes waits that succeeded and the `abandoned_ms` spent on `busy_retries` that produced no frame. The longest retry streak counts consecutive attempts that failed. Frame work percentiles only include committed frames, so they can look healthy even during a shortage of buffers. `commits_past_target` counts flushes that finished after the display link's target timestamp. It can overlap with a high submission rate. Neither counter measures panel scanout.

To separate late callbacks from drawing cost, look at `realtime.callback_lead`. It groups requested pictures by time left when macOS called the game. The [display link target](https://developer.apple.com/documentation/quartzcore/cadisplaylink/targettimestamp) had already passed, less than half the advertised interval remained, or at least half remained. At 120 Hz the midpoint is about 4.17 ms. Each row splits the requests into on-time commits, late commits and retries for a busy buffer. These counts explain how much time the app had to work with. A timely commit still needs the compositor to present it.

All three Mac runs must stay below 30 MiB of process physical footprint, including startup and the final screen. The lifetime high-water mark comes from macOS `proc_pid_rusage`. This is a charge to the game process. It excludes other processes such as WindowServer and differs from RSS. Launch the app through Rend or Finder so Launch Services applies its [allocator settings](../platform/native/macos/siege.plist). For direct execution set both `MallocSpaceEfficient=1` and `MallocMaxMagazines=1`.

The [split drawing check](../tests/siege/grand.mjs) deliberately paints the lower half first in Wasm. After each pass it checks that the other half and the guard bytes are intact. The two halves together must match a single full-frame draw. It exercises both whole and half ticks with the controls visible and hidden. Both live Mac passes must use the worker.

Use the directory printed by the live run in place of `RUN_DIR`. The lighting probe checks the captured state and picture before timing both lighting settings on that state. The browser runs need foreground focus for a minute each. They measure real canvas submissions and verify the final state and pixels.

```sh
node benchmarks/siege/measure.mjs RUN_DIR
node benchmarks/siege/measure.mjs RUN_DIR --browser chromium
node benchmarks/siege/measure.mjs RUN_DIR --browser webkit
node benchmarks/siege/measure.mjs RUN_DIR --browser chromium --footprint
unzip tour.zip -d extracted
node tests/siege/grand.mjs extracted/Emberfall.html RUN_DIR
```

On macOS, add `--footprint` to either browser command to measure the entire browser. Run one Playwright instance of that browser at a time. The probe uses a separate blank launch and takes one sample per second between seconds 3 and 58 of smooth playback. It checks the executable directory and the process tree. The report contains no process IDs or paths.

The last two commands verify a saved tour of the reference seed. Both browsers must play the extracted game offline and reproduce the entire checkpoint sequence.

### Why did WebKit run at 30 Hz?

Open the [standalone clock test](../benchmarks/siege/clock.html) directly in the browser you want to check. Keep the tab focused. It hides everything for two seconds and counts `requestAnimationFrame` intervals. Repeat to compare rates. The last six readings stay in that tab until reload. To test the meter against known intervals, run `node tests/siege/clock.mjs`.

For a controlled empty-page test from the terminal, these commands need the Playwright browsers and foreground focus. They run without a build, a game or a canvas.

```sh
node benchmarks/siege/measure.mjs --clock --browser webkit
node benchmarks/siege/measure.mjs --clock --browser chromium
```

With macOS Low Power Mode active, the same Mac measured 30.005 Hz in WebKit 26.5 and 120 Hz in Chromium 151. WebKit delivered the same rate on the empty page, on the title screen and in the battle. Its [page scheduler](https://github.com/WebKit/WebKit/blob/7302a32583e92e627a750e3416fa77a915236100/Source/WebCore/page/Page.cpp#L574-L575) recognizes Low Power Mode and the [frame rate policy](https://github.com/WebKit/WebKit/blob/7302a32583e92e627a750e3416fa77a915236100/Source/WebCore/platform/graphics/AnimationFrameRate.cpp#L30-L75) includes it among the reasons to halve a nominal 60 Hz rate. [WebKit tests animation callbacks in that mode](https://github.com/WebKit/WebKit/blob/7302a32583e92e627a750e3416fa77a915236100/LayoutTests/fast/animation/request-animation-frame-throttling-lowPowerMode.html).

The full browser benchmark records `blank_refresh_hz`, `idle_refresh_hz`, game submissions and the Mac's effective `low_power_mode` (null if unavailable). A blank page isolates the browser limit. A separate run with Low Power Mode off would isolate its contribution. Plugging in can leave that setting active. Rend keeps advancing the battle at 60 ticks per second even when the browser provides only 30 drawing opportunities.

In a separate test we alternated WebKit’s [near-60 preference](https://github.com/WebKit/WebKit/blob/7302a32583e92e627a750e3416fa77a915236100/Source/WTF/Scripts/Preferences/UnifiedWebPreferences.yaml#L5412-L5420) in fresh, nonpersistent developer web views. Low Power Mode stayed on and the display reported a maximum of 120 Hz. With the preference on, off, on and off, the blank page measured 29.98, 59.82, 30.21 and 59.55 Hz in the bundled framework. System WebKit showed the same pattern. A full tour in the bundled framework went from 30.01 to 49.74 writes/s under load. Both finished on identical pixels and state. This isolates the preference in those views. A normal webpage cannot set that preference. No setting on the Mac or in Safari changed.

To see how much of a drawing opportunity the game actually uses, run the tour again with profiling. This separate run puts timers around the game in the browser. The game file stays unchanged.

```sh
node benchmarks/siege/measure.mjs RUN_DIR --browser webkit --profile
node benchmarks/siege/measure.mjs RUN_DIR --browser chromium --profile
```

Look under `cadence.smooth.work`. For each picture after the opening, `play` covers the ticks since the last picture, `draw` covers producing the pixels, and `canvas` measures the synchronous write. The total runs from the first game call through the return from `putImageData`. It excludes waiting for the callback, later browser compositing and scanout. `ticks_per_picture` counts pictures by the number of simulation ticks they contain. A zero is an intermediate pose and a two is typical on a 30 Hz clock. The browser can round the timer to whole milliseconds. Use means across the run for short stages.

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

## Measured on an Apple M5 Pro

The reference run used a 15-core Mac with 48 GiB of RAM, macOS 26.7.2, a 120 Hz display and game revision `06006f8`. The game drew at 1536 × 864 with lighting on. The camera visited all three zoom levels. On seed 1234 the gate held at 819 HP with 172,308 kills, 71,126 losses and digest `63fcaa31a59a1f6c`.

| Player | Display or idle callback Hz | Unique pictures | Seconds | Submissions/s | p95 interval in ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Mac, real-time | 120 | 7,199 | 59.989 | 119.988 | 9.461 |
| Chromium 151 | 119.995 | 7,200 | 59.986 | 120.011 | 9.80 |
| WebKit 26.5 | 30.000 | 1,802 | 60.031 | 30.001 | 35.00 |

Each total includes the opening picture. The rate counts intervals from the first submission through the last. The Mac missed 2 of 7,200 possible slots and spent at most 3.640 ms in 95% of callbacks that submitted a picture. Missed callbacks and busy retries count against the full-run rate. Browser rates count completed canvas writes. The observer checks strictly increasing pose numbers. These are submission measurements. The operating system and physical display can drop a submitted picture.

| Mac measurement | Peak MiB | Mean active MiB | Idle MiB |
| --- | ---: | ---: | ---: |
| Real-time run | 26.063 | 26.003 | 15.938 |
| Separate all-frame run, 7,201 frames in 60.017 s | 26.329 | 25.902 | 15.766 |
| Input, rewind, zoom and 14 occlusions | 26.360 | — | 16.235 |
| Signed Mac app from the ZIP, sampled externally | 26.501 | 26.120 | 15.985 |

The signed app was launched with `open` and `--demo`. Its active mean covers seconds 1 through 60. The peak is the kernel's lifetime high-water mark. Files in the signed bundle total 1,482,733 bytes. The offline web ZIP contains 1,023,973 bytes.

Both browsers reproduced the Mac state and image at all 18 checkpoints. Their Wasm linear memory stayed at 21.3125 MiB. The browser rates above were measured without the process sampler. A second set of measurements sums a dedicated browser's process footprints, including its page, graphics and helper processes. The game launch loaded the title screen to measure idle callbacks before opening the tour. The blank launch has its own baseline. During this second run Chromium submitted 119.70 pictures/s and WebKit submitted 28.24. The largest sample can miss brief peaks. Even the blank browser exceeds the 30 MiB process budget on this Mac.

| Browser | Blank mean MiB | Playing mean MiB | Largest playing sample MiB |
| --- | ---: | ---: | ---: |
| Chromium | 257.3 | 292.1 | 333.5 |
| WebKit | 61.0 | 197.9 | 201.1 |

### Did faster simulation change the pictures?

We repeated the tour after the simulation changes. Comparing the captures at `06006f8` and `7e28ebf` gave **23,887,872 identical RGBA pixels**. All 18 states matched byte for byte, including the frames at 300.5, 748.5 and 3159.5. Both browsers also matched the Mac at every checkpoint. The Mac app stayed at 1,482,733 bytes. The web player grew from 1,041,405 to 1,043,480 bytes with gzip.

These are the five full real-time Mac tests in order, including the misses. The machine also ran builds and other applications. The final run reached the target under lighter load. This demonstrates the rate on this machine. Four misses leave a clear limit on how reliably it can do that while sharing CPU and display resources.

| Run | Unique submissions/s | Missed half steps | No surface available | Work p95 in ms | Peak MiB |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 119.080 | 56 | 10 | 6.82 | 26.69 |
| 2 | 117.802 | 133 | 124 | 5.77 | 26.28 |
| 3 | 118.576 | 87 | 0 | 7.76 | 26.64 |
| 4 | 96.458 | 1,412 | 1,409 | 7.74 | 26.49 |
| 5 | 119.904 | 6 | 0 | 3.01 | 27.72 |

The rate counts commits to Core Animation over the full minute. The display can still show fewer frames. On run 4 the app often had all three buffers in use at the end of the wait. On run 3 it always found a buffer and still missed refreshes. The proof now records how much time remained before the target when the callback began, and which commits ran late.

| Browser | Empty page Hz | Title Hz | Battle submissions/s | Mean work per picture | Playing mean MiB | Largest sample MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| WebKit 26.5 | 29.985 | 30.000 | 29.925 | 6.82 ms | 189.4 | 196.8 |
| Chromium 151 | 120.000 | 119.994 | 119.880 | 3.13 ms | 298.4 | 340.1 |

Each browser ran three times for cadence, profiling and sampled process memory. In the WebKit profile, 1,676 of 1,763 pictures followed two simulation ticks. In Chromium, 3,600 pictures advanced the simulation and 3,599 showed the intermediate pose. The 21.31 MiB Wasm buffer fits under 30 MiB. Whole-browser memory exceeds it.

### How much quicker is the drawing?

In 15 saved states we compared the renderer at `8305eab` with `f7e02de` using the same field, camera and buffer size. Each full-frame draw was checked byte for byte. A fighter now needs one range check for its whole sprite. The 3× view rejects distant ranks before projecting fractional movement. At 1× the shader lights the packed color planes directly, then looks up 16 pixels at a time in byte vectors. No extra framebuffer is needed.

| Whole frame, CPU time | Before | After | Saving |
| --- | ---: | ---: | ---: |
| Mac, 1× | 2.085 ms | 1.723 ms | 17.4% |
| Wasm in Node, 1× | 2.729 ms | 2.255 ms | 17.3% |
| Mac, 3× | 2.324 ms | 2.185 ms | 6.0% |
| Wasm in Node, 3× | 3.2125 ms | 2.8148 ms | 12.4% |

Results are means of per-state medians in an existing buffer, excluding simulation and presentation. Each sample drew three pictures. We rotated the rendering order and used 12 samples per state on Mac and 10 in Node. At 3× the camera centered on (780, 420). A separate nine-scene test of the 12× Mac view reduced median wall time from 2.182 to 1.696 ms by drawing the two halves concurrently. That trade cost 5.3% more CPU time in the close-ups.

A short drawing time alone cannot guarantee an on-time picture. In a loaded run at `8305eab`, the Mac missed 183 slots, reached 116.971 submissions/s and peaked at 28.438 MiB. With a quieter system that same game reached 119.917 submissions/s at 26.610 MiB. The first run with the faster renderer under load missed 45 slots at 119.263 submissions/s and a 27.095 MiB peak. The optional performance check runs after the evidence is saved, so a missed budget still leaves a report.

## Measuring battles and training steps

A **world tick** advances one entire battle by 1/60 second. A complete defense plays 3,600 ticks. A breach can end early. A **fighter slot tick** counts one slot visited for one tick, including waiting reinforcements. A **frame** is one picture from the current battle. Use actual simulated ticks in the sweep report when comparing runs. A world with a hundred fighters still produces one battle outcome.

PufferLib moves the environment loop out of Python, allocates buffers at startup, writes observations directly into training memory and can overlap stepping with policy inference. It also trades memory for speed. Its authors describe a 250 MB pathfinding cache for one MOBA environment. [PufferLib's environment design](https://puffer.ai/blog/2.0/) Its current training implementation uses CUDA C and reports 15 million steps per second for its standard model on an RTX 5090. [PufferLib 4.0 training results](https://puffer.ai/blog/4.0/) The trainer increments its step counter by rollout length times total agents. [Rollout counter](https://github.com/PufferAI/PufferLib/blob/64e45702080a4fd60873ba0fbd0de6f08a16520b/src/pufferl.cu#L2485-L2489)

The [CPU environment loop](https://github.com/PufferAI/PufferLib/blob/64e45702080a4fd60873ba0fbd0de6f08a16520b/src/pufferl.cu#L1177-L1187) steps a group of worlds with OpenMP. Rend's built-in commander runs in the same Blood program as the battle. It has no external inference to wait for. The [schedule benchmark](../benchmarks/siege/schedule.mjs) isolates the effect of synchronization on the same seeds, rules and outcomes. It compares the dynamic worker queue with static OpenMP groups that synchronize every tick, at each 15-tick command opportunity, every second or once per battle. Both schedules use the built-in Blood commander and the same rules. PufferLib is a reference for the scheduling experiment.

```sh
./rend siege --grand sweep --seed 1 --ticks 3600 --trials 100 --jobs 15 --agent
./rend siege --legion sweep --seed 1 --ticks 3600 --trials 1000 --jobs 15 --agent
node benchmarks/siege/schedule.mjs --grand --sweep-only --worlds 100 --jobs 15 --repeats 1
node benchmarks/siege/schedule.mjs --grand --worlds 30 --jobs 15 --repeats 2
node benchmarks/siege/schedule.mjs --worlds 120 --jobs 15 --repeats 2
```

Use a job count no larger than the number of available CPUs. The optional comparison needs OpenMP (`libomp` with Apple Clang). The ordinary sweep and `--sweep-only` only need pthreads. On macOS, the benchmark also collects peak footprint and retired instructions for the worker program via `/usr/bin/time -l`. This excludes Node and the compiler. Compare `sweep_checksum` with the public CLI's `checksum` on the same seeds.

### Same battles, less CPU work

On December 24, 2026 we compared `85b18ff` with the optimized game at `7b05837`. Each release executable played the same 100 complete defenses twice on the 15-core M5 Pro with Low Power Mode on. We reversed the order on the second pass. Each run visited 36 billion fighter slots. All four runs produced identical results for every seed, including the final fighter digests. The table reports the worker interval, total worker CPU, process instructions and highest process footprint. The launcher and compiler are separate.

| 100 Grand Siege defenses | Before | After |
| --- | ---: | ---: |
| First pass, original ran first | 64.98 s | 41.97 s |
| Second pass, optimized ran first | 62.15 s | 41.89 s |
| Mean elapsed time in workers | 63.57 s | 41.93 s |
| Mean total worker CPU | 485.11 s | 325.00 s |
| Mean instructions per fighter slot per tick | 128.2 | 86.1 |
| Highest physical footprint for all workers | 21.36 MiB | 22.48 MiB |

This is **33% less CPU time** for the same work. Instructions per slot divide all process instructions by 36 billion, including shared work and time spent on reinforcements. A separate public CLI run took 44.00 seconds in workers and 44.10 seconds end to end. Wall time depends on what else is running. An earlier build has also finished in under 41 seconds on a quieter machine.

The largest changes are in Blood. The [commander](../examples/siege/src/control.blood) lets the simulation run to the next decision instead of returning every tick. The [crowd count](../examples/siege/src/muster.blood) combines fighters in four-pixel bins before distributing pressure. The [sight checks](../examples/siege/src/sight.blood) skip empty cells without changing which fighter a shot hits. During a [march](../examples/siege/src/grand_march.blood), the game groups four fighters' positions, conditions and orders in place to handle quiet movement and timers together. [Returning from the march](../examples/siege/src/grand_layout.blood) restores the original packed records. No duplicate roster is needed.

Run `./tools/compare-siege 85b18ff` to check the more demanding case of stopping after every tick. The four campaigns matched all 301,056 words at the start and after every one of 13,074 ticks. With both executables called one tick at a time, the simulation used 13.46 and 9.47 thread CPU seconds respectively. This excludes setup and comparisons and gives the new version no advantage from larger calls.

For all three battle sizes, `./tools/compare-siege --all 85b18ff` compared every state word on every tick. The twelve runs covered 40,611 ticks and checked 4,612,952,064 words including the starting positions. All matched.

We also repeated the 100-defense comparison after adding support for saved orders. While other builds were running, worker wall time rose to 153.33 and 142.70 seconds for the earlier version and 106.17 and 103.40 seconds for the new one. Total CPU time averaged 486.86 and 324.75 seconds respectively. All four sets of 100 results matched the original set exactly, including the fighter digests.

### How many battles fit in a minute?

The first two commands ran back to back on revision `06006f8`. Each run started ten million fighter slots across independent worlds. Every battle lasted all 3,600 ticks and every gate held. Each run visited 36 billion slots, including fighters waiting to respawn. The games have different rules, so the cost of one visit can vary.

| Game | Fighters per battle | Battles | World ticks | Worker wall time | Entire command |
| --- | ---: | ---: | ---: | ---: | ---: |
| Grand Siege | 100,000 | 100 | 360,000 | 55.138 s | 55.21 s |
| Legions | 10,000 | 1,000 | 3,600,000 | 52.086 s | 52.14 s |

### Repeating the 100,000-fighter test

All 100 gates held on seeds 1–100, totaling **360,000 world ticks**, or 6,000 seconds of play. Seed 74 had the lowest final gate health at 651 HP. The following runs used 15 workers on the same M5 Pro.

| Run | Time in workers | Worker CPU seconds | Entire command | Simulated seconds per worker wall second |
| --- | ---: | ---: | ---: | ---: |
| Before the grid optimization | 84.872 s | 492.9 | 84.93 s | 70.7 |
| Optimized, including a build | 40.829 s | 456.2 | 42.76 s | 147.0 |
| Independent `--sweep-only` run on battery | 85.555 s | 469.9 | — | 70.1 |
| Optimized, cached executable | 58.670 s | 468.6 | 58.72 s | 102.3 |
| Reference run above | 55.138 s | 473.8 | 55.21 s | 108.8 |

The fastest run in that table advanced 8,817 whole worlds by one tick per second across all workers. That is about 882 million fighter slots visited per second. A slot visit can be as simple as counting down a timer. The grid optimization reduced CPU time by about 7% in the first comparison. Most of the wall-time difference came from how much CPU time was available to the game on this shared machine.

The independent `--sweep-only` run peaked at **21.33 MiB** for the worker process. The 15 workers kept 1.5 million fighter slots live at once. All five runs produced checksum `35661ec0358c881b81261d4e539287ce1835663756a0dd0b4f8b53ab149c5f57`.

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
