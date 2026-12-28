# Measuring particle overdraw

The [Blood fixture](src/particles.blood) uses six particle streams. Hold the inputs fixed and change only the renderer. A win here means that the 3,600-tick clock ran out.

## Replay the same work

From the repository root, record once. Use these same files with each build.

```sh
./rend playtest particles --policy panels --seed 1 --save .rend/panels.sparks
./rend playtest particles --policy joined --seed 1 --save .rend/joined.sparks
./rend pace particles --replay .rend/panels.sparks --seconds 12 --on mac
./rend pace particles --replay .rend/joined.sparks --seconds 12 --on mac
```

Keep the window visible. Match resolution, power mode, refresh rate and temperature between builds. Alternate which version goes first. For [other devices and controls](../../docs/games.md#measure-how-smoothly-it-runs), use the same recordings with `--on chrome` or `--on page`. Check the gaps between submissions even when both versions hit the display limit.

Run `node --test tests/pixels/paint.mjs` to compare against an independent CPU picture with every glow left in. Light should show through all three gaps in `panels`. The six overlapping rectangles in `joined` must look like the single gate in `overload`. The one-step change in opacity in `veil` must keep all the particles.

## Single panel and multiple panels

On 28 December 2026, the same seed and recordings ran on an M5 Pro Mac with 48 GB of memory, on mains power with Low Power Mode off. The arrows go from `429087d` (one panel) to `98455cc` (up to eight). The following observations are specific to this machine.

| Scene | World hash | Quads per picture | Covered screens at 720p | Metal GPU time at 720p | Native list time |
| --- | ---: | ---: | ---: | ---: | ---: |
| Four staggered walls | 152615161 | 4,931 → 3,204 | 82.26 → 36.33 | 2.060 → 0.864 ms | 125 → 146 µs |
| Six joined walls | 102282304 | 5,110 → 1,676 | 86.83 → 13.26 | 2.127 → 0.345 ms | 124 → 135 µs |

Separate offscreen probes sampled 25 lists at tick 72 and every 144 ticks thereafter. One covered screen is 1280 × 720 Metal visibility samples, counting repeated coverage and excluding clears. The estimate printed by `./rend pace` counts the enclosing rectangles, including corners and edges the GPU can skip. It will generally be higher.

A separate pass disabled the counter and timed completed command buffers. On the same queue, each list ran in ABBA or BAAB order. After 50 warm draws per build, the table reports the median of eight groups of 50 draws per build. Native list times are medians of eight runs of 1,000 draws after 200 warm draws each. CPU and GPU work can overlap.

The visible player ran at 3024 × 1701 on a 120 Hz display. Each version ran four times per scene, with three seconds to warm up and twelve seconds to measure per run. Rates use total submissions divided by measured seconds. The missed counts are totals over the four runs. Physical display refresh and battery use were not measured.

| Scene | Submissions/s | Missed intervals at 60 Hz | Missed at 120 Hz | Median peak process footprint |
| --- | ---: | ---: | ---: | ---: |
| Four staggered walls | 93.58 → 119.96 | 56 → 0 | 1,270 → 2 | 188.4 → 141.3 MiB |
| Six joined walls | 87.42 → 120.01 | 246 → 0 | 1,566 → 0 | 190.7 → 137.7 MiB |

All seven recordings kept their final world hashes. The other five scenes kept identical lists and sample counts. In 200 Metal picture pairs across four sizes, 559 channel values changed by one step out of 255. The CPU comparison above was exact. Two Riftfall recordings had identical lists across 10,217 frames, so there was no additional coverage to save there.

In that comparison, the extra panels added CPU work. In the portable interpreter on this Mac, the staggered case took 2.38 → 2.74 ms per list and the joined case took 2.35 → 2.46 ms. The iPhone simulator and Android emulator checked reproducibility. Measure a physical older device before drawing conclusions about its frame pacing or energy use.

## CPU cost of up to eight panels

On 28 December 2026, we used the same M5 Pro Mac to compare `182cd5a` with `fa33506`. Both builds remember up to eight panels. Times below are median elapsed microseconds per list. Finishing the list includes searching, trimming and packing. The whole draw also includes generating the particles. Neither includes simulation, upload or GPU work.

| Scene | Native finish | Native whole draw | Interpreter finish | Interpreter whole draw |
| --- | ---: | ---: | ---: | ---: |
| Four staggered walls | 81.6 → 65.8 (-19.5%) | 153.3 → 138.8 (-9.5%) | 790.4 → 624.8 (-21.0%) | 2,957.2 → 2,746.5 (-7.1%) |
| Six joined walls | 29.3 → 25.5 (-12.7%) | 133.5 → 127.3 (-4.6%) | 580.4 → 491.0 (-15.4%) | 2,993.9 → 2,864.7 (-4.3%) |
| Eight staggered walls | 100.1 → 67.2 (-32.8%) | 193.3 → 165.5 (-14.4%) | 1,166.0 → 841.4 (-27.8%) | 3,213.4 → 2,855.0 (-11.2%) |

We also interleaved builds within each trial and timed the thread itself. Native CPU time to finish the list fell by 19.1%, 10.6% and 31.7% in the same order. Across the whole draw, the reductions were 5.4%, 1.9% and 14.5%.

The four walls stay separate. The six form one rectangular cover. To exercise the grid, repeat the `panels` recording in a test copy of each build. In the `PANELS` branch of [the fixture](src/particles.blood), use eight walls at `x = 3 + 80 * i`, each 73 pixels wide including the top border. Keep the heights and vertical offsets. This preserves the total wall area and the streams. Each of the 3,600 frames uses all eight panels.

- For list finishing, capture 25 inputs at tick 72 and every 144 ticks thereafter just before culling. In a test build, restore each input outside the timer and call `finish_list`. Verify the active words against the release before timing. Alternate build order over 16 trials, with 900 calls per native trial and 75 per interpreter trial.
- For whole draws, time unmodified release entry points in 12 alternating trials. Measure 1,000 native draws after 200 warm draws and 96 interpreted draws per trial. Check the replay states and list lengths. Compare the two builds within each column.
- A separate WAMR 2.4.6 run counted interpreter dispatches. Finishing a list took 23.0% fewer with four walls, 15.4% fewer with six joined walls and 27.3% fewer with eight. Whole draws took fewer dispatches on all 18,000 frames with opaque cover. The other 10,800 particle frames were unchanged.

The two builds produced identical active draw lists and world states over 28,800 particle frames and 10,217 Riftfall frames. All 800 pairs of Metal pictures matched byte for byte at the four sizes from 320 × 180 to 3024 × 1701.

A synthetic case puts 4,992 large glows behind the first of eight panels tested. Here the grid can cost more than a single successful comparison. In separate native trials, the median went from 20.1 to 21.5 µs. Interleaving the builds gave 12.6 → 11.8 µs of thread CPU time per list. Under heavy load that time went from 17.6 to 18.6 µs. In the eight-wall recording, at most two large glows in a row were completely hidden by the first wall tested.

The eight-wall case took 30.8% less time to finish on a two-vCPU Android emulator after startup and 33.4% less in an iPhone SE simulator. All ten pairs on each virtual device were faster. Both ran on this Mac. Physical phone performance and energy use remain unmeasured.

### Full recordings and visible playback

We also drew each of the 3,600 ticks twice in the native releases, at interpolation weights 0 and 128 out of 256. All 21,600 comparisons per pass matched on the world, history, previous world, output and active list. Over four passes the median thread CPU time per whole draw fell by 5.3% for four walls, 2.0% for six joined walls and 13.5% for eight.

The same two builds ran in the visible Mac player at 3024 × 1701 and 120 Hz. Each scene had four runs per build, alternating which build ran first in each pair. Each run had three seconds of warmup and twelve measured seconds. Rates use total submissions divided by measured time. The missed counts cover all four runs per build.

| Scene | Submissions/s | Missed at 60 Hz | Missed at 120 Hz | Longest gap (ms) |
| --- | ---: | ---: | ---: | ---: |
| Four staggered walls | 118.74 → 120.01 | 3 → 0 | 61 → 0 | 25 → 8.33 |
| Six joined walls | 119.92 → 119.94 | 0 → 1 | 4 → 3 | 16.67 → 25 |
| Eight staggered walls | 117.97 → 119.49 | 1 → 1 | 98 → 25 | 25 → 33.33 |

Every accepted run stayed visible and matched its replay. We discarded an interrupted series and repeated two hidden attempts at the same slot. The pause split one four-wall pair. The median of the four per-run draw medians rose from 195.5 to 269 µs in this scene, even though three of the four pairs drew faster. Other builds were running on the Mac. The eight-wall player missed fewer intervals but had a longer worst gap. These results measure submission timing, with no measurement of physical scanout.

## Frame pacing under load

On 28 December 2026 we compared `f8ae264` with `5296872` on a shared M5 Pro Mac, on AC power with Low Power Mode off. The Metal timing baseline used `4ea5e06` to add the same measurement hooks to the original scheduler. The two builds used the same recordings, artwork and shaders.

### Full-screen playback

The signed players reported a **1920 × 1080** drawing surface at 120 Hz. Each scene ran four pairs, alternating order, with three seconds of warm-up and 5.5 seconds of measurement. We repeated one hidden six-wall launch and kept every visible run. The earlier 3024 × 1701 series above measured a different change at a different resolution.

| Scene | Metal presentations/s | Missed at 60 Hz | Missed at 120 Hz | Mean submission to presentation (ms) |
| --- | ---: | ---: | ---: | ---: |
| Four staggered walls | 118.49 → 108.45 | 12 → 32 | 33 → 253 | 19.99 → 18.35 |
| Six joined walls | 117.40 → 118.95 | 13 → 2 | 57 → 23 | 18.66 → 17.14 |
| Eight staggered walls | 108.48 → 116.94 | 41 → 22 | 252 → 67 | 22.66 → 18.12 |

Metal confirmed 7,554 → 7,560 presentations. It reported zero drops on both builds. Another 31 → 27 callbacks were still pending and break the interval count. The combined rate was 114.79 → 114.78/s. Two first-round runs contributed 233 misses on the original eight-wall build and 221 on the new four-wall build at 120 Hz. The eight-wall worst gap rose from 41.67 to 50 ms.

Mean submission-to-presentation time fell from 20.37 to 17.86 ms and improved in 10 of 12 pairs. The longest single main-thread resource wait fell from 7.51 to 1.64 ms. Total wait per second rose in eight pairs, even though the original player's slowest run brought the pooled average to 78.97 → 63.22 ms/s. These are Metal timestamps and CPU waits. They exclude physical input and panel response.

### Controlled stalls

Two offscreen series used byte-identical Mac players. Each condition had ten pairs in all, with one second of warm-up and four measured seconds. At 960 × 540 the harness delayed either the next display surface or the GPU queue for 4.35 periods twice a second. Wait is median main-thread time inside resource checks per second. Missed intervals count extra periods between GPU completions, rounded to the nearest period. They include time when the CPU did not submit.

| Condition | Wait (ms/s) | Submitted frames | Missed GPU intervals |
| --- | ---: | ---: | ---: |
| 30 Hz, surface delayed | 276.92 → 6.51 | 881 → 880 | 349 → 324 |
| 60 Hz, surface delayed | 148.73 → 7.00 | 2,049 → 2,070 | 431 → 380 |
| 60 Hz, GPU delayed | 37.70 → 0.40 | 2,158 → 2,214 | 415 → 405 |
| 120 Hz, GPU delayed | 387.39 → 22.57 | 4,323 → 4,185 | 690 → 885 |

Across all 21 conditions, waits fell in 208 of 210 pairs. Unused draw lists fell from 2,797 to zero. Gaps over 1.5 periods became more frequent (8,263 → 8,930), while total missed intervals fell (14,023 → 13,674). When every eighth callback arrived 85% of a period late at 120 Hz, misses rose in all ten pairs (742 → 1,110).

In five portable pairs at 960 × 540 with a driver refusing vertical sync and a 60 Hz target, median CPU time fell from 582.5 to 63.5 ms/s. Median submissions fell from 1,075.6 to 58.1/s. This used real SDL callbacks and offscreen OpenGL on the Mac. Physical older devices and energy use remain unmeasured.

### Repeat the checks

Use the [recordings above](#replay-the-same-work) and [pace receipts](../../docs/games.md#measure-how-smoothly-it-runs) for a visible comparison. For the resource, clock and replay checks run these commands on a Mac with the browser and portable player dependencies installed.

```sh
node tests/pixels/metal.mjs pacing
node --test tests/pixels/pace.mjs
node tests/pixels/pace-replay.mjs --browser
node tests/games/screen.mjs --portable
```

The same 50,400 recorded ticks matched across both layouts. All 800 fixed Metal picture pairs matched byte for byte and all 200 fixed OpenGL picture pairs matched by digest. A timing change can select a different blend at a given wall-clock instant. Compare images at equal state and blend.
