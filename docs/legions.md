# Emberfall Legions

Two seconds after the battle starts, Frost pins the horde in place. Firestorm lands a quarter of a second later. Press **Space** to pause, **V** to get closer and **.** to follow a single arrow. The gate must survive 60 seconds.

```sh
./rend siege demo
./rend siege demo --target web
```

The first command opens the native player on macOS and the web player elsewhere. The second opens the web player directly. Both run the battle locally. The camera follows the built-in commander. You can move the camera, take command or rewind from the result.

## Play or share the showcase

```sh
./rend siege showcase
./rend siege showcase --save Emberfall.html
```

**Watch** opens on the roaming camera. **Play** gives you the army. **One last spell** lets you [change the outcome](#one-last-spell) with one click. **Replays** has three recorded defenses and a chance to beat the commander's hardest seed. On a portrait screen the larger controls sit below the field. On a keyboard press **?** for help. Switching modes starts a fresh game, so save a moment before leaving it.

In a full battle, open **Replays → Save replay**. The clock pauses while the menu is open. The downloaded JSON contains the seed, orders through that tick, results and a digest covering the fighters. The camera and any future orders stay behind. Replace the sample filename below with yours to check the download and play it back.

```sh
./rend siege --legion replay emberfall-1234-160.json
./rend siege --legion watch emberfall-1234-160.json
```

For a one-spell challenge, save an unfinished battle with at least one spell ready. At tick 160 the commander has just used all three. A drill at that moment can only wait. Try the moment after Frost lands, before Firestorm arrives.

```sh
./rend siege --legion playtest --seed 1234 --ticks 134 --agent --save frozen.json
./rend siege drill frozen.json --save decision.html
```

### Offline ZIP

The HTML file already works offline. For a smaller download, install the optional ZIP compressor once and give Rend a fresh output path.

```sh
python3 -m venv .rend/deps/legions-zip
.rend/deps/legions-zip/bin/python -m pip install zopfli==0.4.3
./rend siege showcase --save Emberfall.zip
unzip Emberfall.zip -d extracted
```

Open `extracted/Emberfall.html` directly. The [ZIP builder](../tools/siege/compact.py) recompresses the embedded program and field and verifies their original bytes. It requires the whole archive to fit below 1 MiB (1,048,576 bytes). Set `REND_PYTHON` to use another Python environment with Zopfli. Players need only a modern browser.

### Static website

```sh
./rend siege showcase --site emberfall-site
```

Choose a directory that does not exist yet. Serve `index.html` and the matching `legions-…bin` from the same origin over HTTPS or localhost. Web Crypto checks the program before it starts and the field before it appears. The [loader](../platform/web/legions-stream.mjs) copies field chunks directly into the game's Wasm allocation. HTTP buffers and digest calculations can use additional browser memory.

For clients that accept Brotli, serve the corresponding `.br` bytes at each original URL with `Content-Encoding: br`. Keep the original content types (`text/html; charset=utf-8` and `application/octet-stream`) and send `Vary: Accept-Encoding`. For everyone else, serve the two raw files. Revalidate the HTML. The binary has its content hash in its name and can use `Cache-Control: public, max-age=31536000, immutable`. When updating, install the new binaries before changing the page and keep older binaries available for existing pages.

The site budget is **1,000,000 bytes** for the two compressed response bodies together. It excludes request headers, connection setup and transport overhead. The directory holds both representations and is larger. The command writes local files only.

## Play

```sh
./rend siege --legion native
./rend siege --legion web
./rend siege --legion watch examples/siege/cases/legions.json --target web
```

| Control | Effect |
| --- | --- |
| Space | Begin, pause or resume. Press **.** to step one tick while paused. |
| V or right-click | Zoom 3× at the pointer. Use the arrow keys to pan. Click the small map to jump to a formation. |
| T | Follow the living fighter nearest the pointer. The **Track** button follows the fighter nearest the center. Press **T** again to return. |
| H | Hide or restore the controls in combat. A click with them hidden only reveals the controls. |
| L | Switch between the lit terrain and its original colors. Pause first to compare at the same instant. Spell circles, fighters and sparks stay visible. |
| 1, 2, 3 and click | Rally heals defenders. Firestorm breaks phase armor. Frost freezes invaders and doubles damage against them. |
| D | On the opening screen, watch the commander with a roaming camera. At the result, replay the battle you just fought. |
| Click the clock | At the result or in a replay, jump to a moment and keep the recorded orders. Colored marks on the blade show the casts. |
| A | Turn the agent on or off. In a recording, take over. Casting a spell also takes over. |
| Z | Rewind five seconds, discard future orders and pause. Repeat to go back further. |
| R | Start over at the same seed. |
| F | Request extra frames on a fast display. The simulation always advances at 60 ticks per second. |

Moving the camera in the demo ends its automatic tour. The commander keeps fighting. **H** and **L** leave the tour running. When you take over a replay, the camera can be anywhere. Blood converts the pointer to world coordinates before it records your cast.

Try **T** on an archer. The outline marks your fighter, the bar shows health and a dotted path leads to the target during a swing. Pause and tap **.** to see the attack develop. The number at the top matches the zero-based ID in the agent's roster. A fallen fighter leaves a marker until reinforcements take that slot. Rewinding follows the same slot back in time. Pan, zoom or use the map to leave tracking.

Try clicking halfway along the sword under the clock after a victory. The battle resumes at 30 seconds and every later order still fires. A defeat uses the actual time the gate fell. Pause and click again to inspect a different moment. **A** hands you control from there. **Z** instead rewinds five seconds and discards the later orders. [Seeking](../examples/siege/src/watch.blood) reuses the existing five-second checkpoints only when the seed and every earlier order match.

Build both offline players on a Mac with `./rend siege --legion build --target both`. Look under `.rend/siege/legion/` for `Emberfall Legions.app` and `Emberfall Legions.html`. These builds use the same [dependencies and local artwork](milestone-9.md#build-once-and-play-offline) as the original. The Mac app is ad hoc signed for local use. The single HTML file needs no server or network. Opening both starts two independent copies.

## One last spell

`./rend siege drill` opens a real battle at tick 3,571. The gate has 1 HP and 29 ticks left to survive. Choose a spell and click the field. You can also press **1**, **2** or **3**, focus the field with **Tab**, aim with the arrow keys and cast with **Enter**. Hold **Shift** for fine adjustments. Time stands still until you act. **Wait** plays out the battle without an order. **R** restores the decision.

At the result, expand **Replay in Rend** for the exact command, including earlier orders. The [starting position](../examples/siege/cases/last-stand.json) and [one winning defense](../examples/siege/cases/one-hp.json) came from seed 5885. The native game and the browser replay both verify the fork.

An agent can hand off any unfinished Legions recording as a standalone HTML file. These commands reproduce the challenge without opening a browser.

```sh
./rend siege --legion playtest --seed 5885 --ticks 3571 --save decision.json
./rend siege drill decision.json --gate --save challenge.html
```

Omit `--gate` for a wide view. Use a new path for each save. Rend checks the recording against native Blood before embedding the orders, the same Wasm game as the full player and its art. The drill keeps one extra 128 KiB checkpoint and redraws only on input while you aim. Its controls and checkpoint cost nothing in the regular player.

## Test a defense without graphics

```sh
./rend siege --legion playtest --agent
./rend siege --legion replay examples/siege/cases/legions.json
./rend siege --legion search --at 600 --ticks 300 --trials 1000 --jobs 10 --save orders.json
./rend siege --legion watch orders.json
```

Give each save a new filename. `search` compares branches starting at tick 600 and saves the winner through tick 900. That covers five seconds of decisions. A full defense lasts 3,600 ticks. Headless play skips artwork, windows and display pacing.

### Find the hardest seed

```sh
./rend siege --legion sweep --seed 1 --trials 10000 --jobs 10 --agent --save hardest.json
./rend siege --legion watch hardest.json
```

A sweep plays fresh battles on consecutive seeds. Leave out `--agent` to measure how long each gate survives unattended, or set `--ticks` to stop early. The default is 100 battles starting at seed 1234. Each worker reuses one state. You can compare the checksum across worker counts. The timer includes the worker threads and excludes the optional recording pass.

Both `sweep` and `search` report elapsed milliseconds in `timing.ms` and CPU milliseconds across all workers in `timing.cpuMs`. On a shared machine, compare CPU time per tick as well as elapsed time. For example, 600 ms of CPU in 100 ms of elapsed time means the process used six cores on average. `timing.realtime` divides the simulated seconds across workers by elapsed seconds. It counts only ticks actually played, including early defeats. Rendering runs separately.

The result counts gates held, breached and still fighting. It reports minimum, median and maximum gate health. A breach ranks worst, then lower health, earlier breach, more allies lost and fewer enemies slain. The lowest seed breaks ties. Only that seed gets a recording. Rend replays its exact orders and checks the digest before saving.

To start a fresh game on a seed from a sweep, add `--seed` to `native`, `web` or `demo`. On seed 2545, try to beat the commander's 304 HP. Press R to retry on the same seed.

```sh
./rend siege --legion native --seed 2545
./rend siege --legion web --seed 2545
./rend siege demo --seed 2545
./rend siege --legion watch examples/siege/cases/rescue.json
```

The [rescue replay](../examples/siege/cases/rescue.json) holds the fourth Frost until tick 2,300 (38⅓ seconds), 380 ticks after it becomes available. Both commanders give 26 orders. The rescue saves 327 defenders and finishes without a scratch on the gate. Take over with **A** or rewind five seconds with **Z** to try a different move.

| Seed 2545 | Gate HP | Defeated attackers | Fallen defenders |
| --- | ---: | ---: | ---: |
| Built-in commander | 304 | 19,479 | 7,874 |
| Rescue replay | 1,000 | 20,037 | 7,547 |


| Seed 1234 | Outcome | Gate HP | Defeated attackers | Fallen defenders |
| --- | --- | ---: | ---: | ---: |
| Wait | Gate falls on tick 3,108 | 0 | — | — |
| Press A | Held | 694 | 19,375 | 8,011 |
| [External agent's 26 orders](../examples/siege/cases/legions.json) | Held | 1,000 | 20,675 | 7,858 |

The gate cannot heal. A full bar at the end means it was never hit. Fighters return as reinforcements, so cumulative losses can exceed the starting army. The external agent tried groups of orders from saved positions, kept several promising branches at a time and prioritized gate health. The case contains the actual orders. The engine can verify and play them without the search program.

For an adaptive agent, keep one [JSON session](milestone-9.md#control-the-fight-from-another-process) open. Send one request per line. This example compares two actions at the same instant.

```sh
./rend siege --legion session <<'END'
{"op":"advance","ticks":120}
{"op":"mark","name":"first"}
{"op":"cast","action":"fire","x":862,"y":339}
{"op":"advance","ticks":60}
{"op":"restore","name":"first"}
{"op":"cast","action":"frost","x":844,"y":378}
{"op":"advance","ticks":15}
{"op":"cast","action":"fire","x":862,"y":339}
{"op":"advance","ticks":45}
END
```

Use `{"op":"observe","fighters":true}` when you need all 10,000 records. Ordinary replies include counts and crowded positions. The session runs the web game's Blood module. Saving replays the decisions independently through the native simulation. Version 1 cases use the [original 1,000 fighters](milestone-9.md). Version 2 requires `--legion`. The readers reject a mismatched ruleset.

## Where the bytes go

- **Combat.** [Each fighter](../examples/siege/src/legion.blood) has three 32-bit words. They hold a subpixel position, health and timers, class, target, swing, velocity and phase armor. That is 120,000 bytes for the roster. The 128 KiB session also holds the seed, clock, camera and orders. Eleven optional rewind checkpoints reserve another 1.375 MiB. The live session fits in 128 KiB without any checkpoints.
- **Crowds.** The two teams share 32,256 bytes of temporary grid storage. Each cell holds density and a rotating target. Every fighter acts each tick. One sixth reconsider their heading. Target selection samples nearby representatives and, for ranged units, a corridor ahead. It does not scan every possible opponent.
- **Movement.** [The formation loop](../examples/siege/src/formation.blood) advances four fighters at once when only movement and timers are due. It stops before each new decision and the boundary between armies. If a strike or reinforcement is due, it leaves all four records untouched for ordinary combat. Invaders also use ordinary combat when fire or frost pulses. [The tests](../examples/siege/src/formation_tests.blood) compare every word with the one-at-a-time rules, including at the edges of the field.
- **Terrain.** A 1,536 × 864 RGBA background alone costs 5.06 MiB. The [packer](../examples/siege/terrain.mjs) gives each 16 × 16 tile 16 local RGB colors and four bits per pixel, for 912,384 bytes total. Alpha is constant on the terrain. Tiles with up to 16 colors stay exact. On busier tiles the packer fits the palette in steps of two per channel, trading a small amount of precision for more repeated differences. It scores both color and brightness to keep fine detail. [Blood](../examples/siege/src/terrain.blood) restores neighboring color and index differences once at launch. Each frame it expands the visible tiles directly into the current display surface. This background is the only lossy part of packing. The [independent reader](../tests/siege/art.mjs) checks the entire foreground against the source and measures terrain error.
- **Interface.** [Labels and panels](../examples/siege/interface.mjs) use tight shadows so long runs of identical colors survive typesetting. A separate test draws the controls on a blank sheet and checks that their shadows cannot land on soldiers, spell effects or the ground.
- **Lighting.** The [software shader](../examples/siege/src/light.blood) shares 56 bytes of parameters across the entire field. In the wide view it lights 16 palette entries per tile for moving clouds, the setting sun, moonlight and spells. [At 3×](../examples/siege/src/magnify.blood), adjacent tiles share the light at each corner. Blood blends those values for each terrain sample before expanding it to the display. The two rows of lighting, palettes and scanline occupy 5,864 bytes in total. [Refraction](../examples/siege/src/impact.blood) visits the outside of a shockwave first, so it can read the original pixels nearer the center. Neither effect needs a lighting texture or a previous frame.
- **Gate.** The [crystal](../examples/siege/src/ward.blood) and the arch above it fade with gate health. The crystal is drawn in the perspective of the gate, so its light stays on the wood when the camera moves.
- **Fighters.** One set of small poses serves the whole field. At 3× the renderer uses 30 full poses and [tints them as it composites](../engine/src/paint.blood). [Spell circles](../examples/siege/src/seal.blood) come from the same radii the combat code uses. Rewinding reproduces the lighting, sparks, flags and impact waves from the tick.
- **Presentation.** A single 1,536 × 864 surface is 5.0625 MiB. The Mac borrows a released surface or grows the pool up to five. It keeps the front surface untouched. If the oldest buffer sits unused for two seconds' worth of frames, the renderer releases it. After 750 ms at rest it releases everything behind the visible picture. A covered window releases those surfaces immediately. The browser writes to a canvas. AppKit, the compositor, runtime, stack and browser each have costs outside the session.

## Measurements

### Reference run on an Apple M5 Pro

These observations come from revision `e088afb` on macOS 26.7.2. Use the checks below to measure another machine. The two native tests used a foreground proof build, a fixed 1,536 × 864 canvas and the same seed. Smooth mode draws an intermediate pose between simulation ticks.

| Native run | Submissions | Elapsed | p95 draw | Active mean | Peak | Settled |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Commander | 3,601 | 60.04 s | 4.05 ms | 23.91 MiB | 29.09 MiB | 18.97 MiB |
| Smooth camera tour | 7,201 | 60.08 s | 3.88 ms | 29.20 MiB | 33.61 MiB | 19.39 MiB |

Neither run needed a retry for a busy surface. Chromium 151 and WebKit 26.5 matched the Mac's pixels and full battle state at all 16 tour checkpoints, including two half ticks. The browser game kept a fixed 9,502,720-byte Wasm allocation. See the browser measurement limits below.

| File or transfer | Bytes |
| --- | ---: |
| Apple silicon app, all files | 1,426,595 |
| Plain game, one HTML file | 1,398,174 |
| Showcase, single file inside the ZIP | 1,404,468 |
| Whole showcase ZIP | 1,037,660 |
| Website, both Brotli response bodies | 971,738 |
| Website, both raw response bodies | 1,746,011 |

The field used 968,844 bytes on disk and 1,509,168 in memory. The independent reader measured 39.06 dB RGB PSNR and 0.9931 average SSIM on the terrain. All 1,572,864 foreground pixels matched the source sheet. For a comparison within the original 1,000-fighter ruleset, the field at `675cbcf` used 11,599,872 decoded bytes. At `9bb412d` it used 1,783,700. The saved battle states at ticks 0, 60, 300, 600, 1,800 and 3,600 were byte-identical across those two builds.

In two headless runs, 15 workers defended seeds 1 through 10,000 in 550.33 seconds (`78007d7`) and 421.75 seconds (`1e06038`) of elapsed worker time. Both produced the same checksum over the results. The second run advanced 36 million ticks at an aggregate 1,423 times real time. The machine was shared. The faster run used more CPU seconds, so the elapsed difference alone cannot establish an improvement in the code. The commander held all 10,000 gates. With no orders, only seeds 131 and 6530 survived. The workers never created a window or loaded the field.

### Browser memory beyond WebAssembly

Blood paints the entire picture before the browser receives it. On the first 2D context request, the [player](../platform/web/siege.mjs) now sets `willReadFrequently` to ask for a canvas suited to CPU access. The game still only writes pixels. To try the browser's original choice, append `?canvas=auto` to the page URL before any `#` fragment and reload. The one-spell drill has its own canvas.

We tested this change in isolation on the `e088afb` showcase. Each row compares a complete one-minute tour with the original context against a separate tour with the hint. Both produced the same final battle and pixels. The hint reduced memory use and preserved the average rate on this Mac. The slowest 1% of Chromium writes were slightly farther apart.

| Browser | Mode | Original MiB | With hint, MiB | Writes/s, both | p99 interval in ms, original / hint |
| --- | --- | ---: | ---: | ---: | ---: |
| Chromium 151 | Normal | 366.7 | 323.8 | 60 | 20.0 / 20.2 |
| Chromium 151 | Smooth | 367.5 | 315.9 | 120 | 10.6 / 11.3 |
| WebKit 26.5 | Normal | 257.1 | 216.9 | 30 | 36 / 36 |
| WebKit 26.5 | Smooth | 261.1 | 221.8 | 30 | 37 / 36 |

These are means of the summed macOS physical footprints of the test browser, page, graphics and helper processes. Samples were taken roughly every 800 ms from seconds 3 through 58 in a focused 1,152 × 720 window with device scale 1. The canvas stayed at 1,536 × 864. Even an empty page in a fresh browser averaged 218.5 MiB in Chromium and 69.6 MiB in WebKit in a separate two-pass check. Shared resources affect process accounting. The measurements cannot predict the marginal cost of a tab in an existing browser or the results on a phone.

### Repeat the checks

For a fresh comparison on an unlocked Apple silicon Mac, keep the proof windows visible and run the two checks in sequence.

```sh
./tools/check-siege --live --full --trials 1000 --jobs 10 --evidence .rend/qa/runs
./tools/check-siege --legion --live --full --trials 1000 --jobs 10 --evidence .rend/qa/runs
```

The commands print a private folder containing `summary.json`, `search.json`, states, screenshots and the winning branches. Remove `--live --full` to exercise gameplay without a window. The [camera model](../examples/siege/src/camera_tests.blood) checks pan, zoom and focus against an independent viewport. Property tests vary seeds, ordering and tick grouping. The full display test compares actual Mac, Chromium and WebKit state and pixels at shared checkpoints. Browser pacing runs separately from the controlled comparisons. Frame submissions measure work delivered to the compositor. They cannot establish physical panel refresh.

For Legions, both the signed Mac bundle and the standalone web page must fit under 1.5 MiB each. The complete page must also fit under 1 MiB with gzip at level 9. The proof records both sizes. That transfer budget includes the game, WebAssembly runtime code, interface and all artwork. The art must take less than 1 MiB on disk and at most 1.5 MiB in memory. Both battle sizes have a 48 MiB peak Mac process budget. After the final frame, the full check waits 1.5 seconds outside the timed run. It verifies that the display clock has stopped, the last picture is still visible, only one surface remains and the Mac process is below 24 MiB.

The Mac proof records the mean physical footprint from one sample in the middle of each simulated second and a separate high-water mark from macOS. The five counts in `frames_by_pool_size` show how many frames had one through five allocated surfaces. The last pool size alone can hide temporary allocations.

Each browser check caps the game's WebAssembly linear memory at 10 MiB and verifies that it never grows after the first picture. This includes the stack, one RGBA image, packed art, the live battle and all eleven rewind slots. Browser code, compiled machine code, canvas backing stores and compositing use separate memory. The browser process and the Mac process cannot be compared using this number.

The live Legions check also drives the [showcase](../tests/siege/showcase.mjs) in Chromium and WebKit. It compares the native tour, plays the three recordings, verifies actual browser downloads through the native game, casts by touch in a phone-sized viewport, rewinds, loses the last hit point and tries again. These are browser tests on the Mac. The [site test](../tests/siege/site.mjs) needs `openssl` and uses a disposable certificate on loopback without changing the system trust store. It tests Brotli, raw delivery, damaged content and cache reuse. To check a separately extracted ZIP against a full run, use `node tests/siege/showcase.mjs extracted/Emberfall.html "$run"`, where `$run` holds the matching Legions `summary.json`.

### Measure lighting and browser pacing separately

Set `run` to the directory containing the Legions `summary.json` from the full check. Run these commands from the checkout that produced it. Each writes JSON to standard output.

```sh
node benchmarks/siege/measure.mjs "$run" > "$run/lighting.json"
node benchmarks/siege/measure.mjs "$run" --browser chromium > "$run/chromium.json"
node benchmarks/siege/measure.mjs "$run" --browser webkit > "$run/webkit.json"
```

The [native benchmark](../benchmarks/siege/lighting.c) draws the captured positions again and compares the pixels with the Mac tour. It alternates the two **L** settings on a warm buffer. `pairedMs` gives the extra CPU milliseconds per draw, taking the median paired difference per position and averaging the positions in each view. It excludes simulation and presentation.

Keep each [browser](../benchmarks/siege/visible.mjs) in front for two minutes. It measures idle animation callbacks and counts actual canvas submissions on the browser clock, first at normal speed and then with **F**. Both tours must match the Mac result, use fixed Wasm memory and stop redrawing at victory. The reported rate and intervals omit the first and last half second. The total submission count includes both.
