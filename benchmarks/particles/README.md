# Measuring particle overdraw

The [Blood fixture](src/particles.blood) uses six particle streams. Hold the inputs fixed and change only the renderer. A win here means that the 3,600-tick clock ran out.

**Latest measurements.** The [revised Metal player](#gpu-work-after-the-surface-change) spent 16–65% less GPU time behind walls at 3024 × 1701. The [last physical 120 Hz test](#what-reached-the-120-hz-display) measured a small drop in average latency and more missed refreshes. After that test we changed [when the player asks for another surface](#timing-the-surface-from-callback-arrival). The [fixed clock](#full-resolution-after-the-surface-change) and [eight-wall follow-up](#eight-walls-in-every-launch-order) measure the revised player offscreen. The new player still needs a physical display comparison.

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

The same test substitutes [two moving shutters](shutters.blood.in) for the fixture’s `draw` method in memory. It leaves the benchmark, recordings and simulation alone. Policy `panels` closes the shutters over a dense stream. `joined` leaves one stage pixel open and `overload` moves them apart and back. Two lights stay in front. The test compares each picture with a full draw, then checks that removing the stream changes only the pictures with an opening.

## Comparing the integrated players

On 30 December 2026 we built `cfeb2272` and `ea19f09a` separately with Blood 0.0.26 on an M5 Pro Mac. Both used the same precompiled Metal library and the same art. The older comparisons below show how we chose and tested [the mask](#gpu-cost-behind-opaque-walls) and [the surface limit](#what-the-second-display-test-found).

### GPU work and list preparation

| Scene | GPU at 1280 × 720 | GPU at 3024 × 1701 | GPU speedup at 3024 | CPU per list |
| --- | ---: | ---: | ---: | ---: |
| Four staggered walls | 0.994 → 0.497 ms | 5.927 → 2.657 ms | 2.23× | 326 → 266 µs |
| Six joined walls | 0.492 → 0.420 ms | 1.862 → 1.620 ms | 1.15× | 286 → 229 µs |
| Eight staggered walls | 1.687 → 0.508 ms | 10.254 → 3.179 ms | 3.23× | 326 → 276 µs |

These offscreen GPU times are medians of eight block medians. Each block ran 50 command buffers per build, alternating which ran first. A second test also reversed the order of renderer creation in 12 separate launches per scene and width. The newer build took less GPU time in **all 108 wall comparisons** across 320, 1280 and 3024 pixels. At 3024 the reductions in the repeat were 55.0%, 17.6% and 68.8%. CPU times are medians of 12 trials, each measuring 1,000 draws on the calling thread after 200 warm draws. These include the changes to Blood and the build settings.

At 3024 pixels the closed shutters took 25.261 → 0.097 ms, **262×** using unrounded times. All but five of 5,289 draws disappeared. With a one-pixel opening the gain was 12.37× and with moving shutters it was 1.39×. Only the fully hidden stream reached 100×.

The two Riftfall recordings never selected the mask in 300 sampled pictures. In 16 additional pairs at 3024 pixels the scout took 0.613 → 0.606 ms on the GPU and Bloom Conservatory took 0.697 → 0.708 ms. Their CPU draw times fell from 22.19 to 20.89 µs and 29.15 to 27.35 µs in eight paired trials.

All 1,925 particle and 300 Riftfall Metal pictures matched byte for byte, including widths of 641 and 1,193. Both builds agreed at 50,400 particle steps, with 100,800 native draw comparisons at two interpolation weights and 10,217 Riftfall inputs. Particles, Driftline and Riftfall each matched over 10,000 ticks on native Mac, the interpreter, Chromium, WebKit, Firefox, an iPhone SE simulator and an Android 11 emulator.

The signed Mac executables changed from 210,608 to 194,384 bytes for Particles and from 623,680 to 508,656 for Riftfall. Web pages grew by 245 and 294 bytes respectively. The current Android release package for Particles went from 693,114 to 680,826 bytes. The stencil option adds 1,096 bytes to the native player but fits in the same aligned package size. Each Android export replayed 100 runs with the same hash.

### Fixed clocks on the integrated Metal player

We ran the recordings at 3024 × 1701 on a real Metal queue with a synthetic 30, 60 or 120 Hz clock. Each pass included six pairs per scene and rate, three in each order. We measured 12 seconds per launch after one second of warm-up. Each pass kept all 108 launches. The repeat used the same binaries, recordings and launch order. Before each repeat launch we checked system-wide CPU use in two-second samples, starting at 50% or below, or after 30 samples.

The first column of counts measures pictures ready by the next scheduled refresh. The second measures gaps between GPU completions, rounded to refresh intervals, counting the intervals beyond the first. A late picture can still arrive close to its neighbor. Readiness is the median time from the scheduled frame start to GPU completion, taking a median per launch first. This test cannot measure presentation to a display.

| Pass | Clock | On time / slots per build | Missed GPU intervals | GPU ready |
| --- | ---: | ---: | ---: | ---: |
| First | 30 Hz | 6,464 → 6,476 / 6,480 | 21 → 13 | 8.63 → 5.87 ms |
| First | 60 Hz | 12,444 → 12,742 / 12,960 | 133 → 136 | 7.34 → 6.04 ms |
| First | 120 Hz | 12,200 → 21,678 / 25,920 | 4,978 → 1,292 | 8.13 → 5.21 ms |
| Repeat | 30 Hz | 6,480 → 6,480 / 6,480 | 1 → 3 | 8.17 → 6.89 ms |
| Repeat | 60 Hz | 12,959 → 12,950 / 12,960 | 0 → 6 | 8.05 → 6.46 ms |
| Repeat | 120 Hz | 19,649 → 25,710 / 25,920 | 217 → 44 | 6.07 → 5.11 ms |

Median host CPU use fell from 76.1% to 38.3% on the repeat. At 120 Hz with four walls, the repeat had 66 → 11 missed intervals and 8,011 → 8,584 pictures ready on time out of 8,640. With eight walls, missed intervals fell from 136 to 4. With six walls, they rose from 15 to 29. One six-wall launch accounted for 25 of the 29, including an 82.93 ms gap. The timer never delivered 11 of its scheduled callbacks.

At 60 Hz the update had six long gaps on the repeat. The callback ending each gap began 2.54 to 14.92 ms late. None of those six callbacks recorded a timeout on a surface or draw list. The updated player still missed nine more deadlines than the reference in this pass. Timing the GPU in isolation would miss that cost.

### Replaying the same callbacks

We saved the callback times from all 108 launches of the repeat. Each of the two players then ran all 108 schedules on the Metal queue. Both saw the same skipped slots, including 19 at 120 Hz. Each scene contributed 12 schedules per rate. Each player supplied six and ran first in three of each six. A timer still adds some delay. Across all 108 launches per player, the median of the 95th percentile wake errors was 0.079 → 0.086 ms.

| Clock | On time / slots per build | Missed GPU intervals | Callback to GPU completion | 95th percentile |
| --- | ---: | ---: | ---: | ---: |
| 30 Hz | 12,960 → 12,960 / 12,960 | 2 → 2 | 8.47 → 7.18 ms | 9.37 → 9.31 ms |
| 60 Hz | 25,906 → 25,909 / 25,920 | 4 → 6 | 7.79 → 6.54 ms | 9.09 → 8.39 ms |
| 120 Hz | 42,237 → 50,690 / 51,840 | 111 → 116 | 6.41 → 5.84 ms | 8.02 → 7.56 ms |

Times here start when the callback actually ran. Both time columns take the median of the 36 launch measurements. The counts keep every picture. A picture that arrived right before its deadline can still leave a long gap after an early one.

At 120 Hz, eight walls accounted for 8,074 of the 8,453 additional pictures ready on time. Missed intervals fell from 37 to 19 there, rose from 43 to 46 with four walls and rose from 31 to 51 with six. Across the 36 schedules there were 12 improvements, 12 ties and 12 regressions in missed intervals.

With six walls, 5 → 12 missed intervals first crossed the 1½-period threshold at GPU completion. Another 3 → 10 first crossed it at wake-up. We counted gaps touching out-of-order completions, missing callbacks and missing submissions separately before comparing the requested time, wake, submission and completion of consecutive frames. The longest original stall explained only part of the variation. Both builds inherited the same 11 skipped callbacks when we replayed that schedule. They missed 22 → 17 GPU intervals and finished 1,376 → 1,392 pictures on time out of 1,440.

### What reached the 120 Hz display

We compared `cfeb2272` with `ea19f09a` in 16 pairs of signed, full-screen Mac players at 3024 × 1701. Each run measured 4.8 seconds after three seconds of warm-up. Every window stayed visible and every confirmed world matched its recording. Times below are means. The latency clock starts when the refresh callback runs and stops at Metal's reported presentation time.

| Scene | Pairs | Presented per second | Missed at 120 Hz | GPU time | Callback to presentation | 95th percentile |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Four walls | 8 | 119.95 → 119.56 | 2 → 17 | 5.62 → 5.37 ms | 24.88 → 25.38 ms | 25.48 → 33.15 ms |
| Six walls | 4 | 119.53 → 119.84 | 9 → 3 | 5.41 → 5.33 ms | 24.83 → 24.79 ms | 25.21 → 25.25 ms |
| Eight walls | 4 | 119.95 → 118.90 | 1 → 21 | 7.38 → 5.50 ms | 29.12 → 26.80 ms | 33.11 → 33.07 ms |
| All | 16 | 119.84 → 119.46 | 12 → 41 | 6.01 → 5.39 ms | 25.93 → 25.59 ms | 33.10 → 33.07 ms |

Mean latency fell in eight pairs. **Ten pairs missed more refreshes**, three tied and three improved. Removing any one pair still leaves 20 to 34 extra missed intervals. Metal confirmed 9,170 → 9,143 presentations, with 50 → 51 callbacks still pending and no explicit drops. The longest gap was 16.67 ms in both builds. Neither missed an interval against a 60 Hz budget on this 120 Hz display.

The macOS process power estimate fell in 15 pairs. CPU use fell in 13 but rose in three of the four eight-wall pairs. The median change in peak process footprint within a pair was +0.12 MiB. The energy estimate covers the process alone. These brief Mac runs cannot establish phone battery life.

The player cut the surface limit from three to two five times. It restored three after just two submissions every time. Fourteen missed refreshes came in the three frames following these cuts. Another 22 fell within six frames before or one frame after the three increases from the initial limit, including the frame of the increase. Five fell outside both windows. These are timing associations. The trace does not tell us when the compositor released a surface.

### Timing the surface from callback arrival

The player checks a presentation with 16 good answers left before reducing the surface limit. In the five runs that tried this reduction, the picture 16 submissions earlier took 24.372 to 24.694 ms from submission to presentation. Counting from callback arrival gave 25.054 to 25.431 ms. All five cross the 25 ms threshold at 120 Hz when frame preparation counts. We know when these pictures appeared. We cannot recover when the handler received the result.

In `1835e24f` the timer starts at callback arrival. Above 80 Hz two successive requests that cost a refresh each while a draw list is free can open a third surface. A single late request counts once even when it takes several refreshes. The new Metal tests failed three assertions on the earlier player and passed at 30, 60, 80, 90 and 120 Hz after this change.

**All results for this revision are offscreen.** We ran four pairs per condition at 960 × 540, comparing `ea19f09a` with `1835e24f`. Each launch ran for eight seconds after a one-second warm-up. Metal drew the recorded game. Under pressure the harness held the next surface until 1.9 periods after an offer at two surfaces, then returned it promptly at three. For the first three rows it cycled through the five observed callback ages when the player asked for a presentation time.

| Condition at 120 Hz | Callbacks without submission | Missed GPU intervals | Reductions to two | Runs ending at two |
| --- | ---: | ---: | ---: | ---: |
| Four walls, recorded delays | 36 → 8 | 44 → 10 | 6 → 0 | 0 → 0 |
| Six walls, recorded delays | 40 → 8 | 45 → 8 | 7 → 0 | 0 → 0 |
| Eight walls, recorded delays | 42 → 8 | 43 → 11 | 8 → 0 | 0 → 0 |
| Six walls, three late offers in 24 | 38 → 8 | 41 → 9 | 0 → 0 | 0 → 0 |
| Four walls, first 40 slots only | 24 → 8 | 25 → 9 | 4 → 4 | 4 → 4 |
| Four walls, first four seconds only | 24 → 8 | 25 → 11 | 4 → 4 | 4 → 4 |
| Four walls, one late offer in 20 | 185 → 184 | 231 → 227 | 0 → 0 | 4 → 4 |
| Four walls, sustained pressure | 26 → 9 | 28 → 12 | 0 → 0 | 0 → 0 |

All 12 pairs using the recorded delays improved on both submission and completion gaps. The revised build finished 11,494 of 11,520 slots on time, up from 11,399. The player requested 21 → 94 presentation samples under this sustained load. The only skipped callbacks in the 120 Hz controls were two on the revised build in the first-four-seconds test. The column for callbacks without a submission excludes these skips.

At 30 and 60 Hz, the sustained and clustered delays produced the same submission counts within all 16 pairs. Missed GPU intervals were 164 → 164 and 273 → 271 respectively. Across these 96 launches all 51,824 per-tick state checks agreed. Run `node tests/pixels/metal.mjs pacing masks cpu` for the policy and image checks. The offscreen test can reproduce bad decisions about the number of surfaces. **Physical 120 Hz pacing after the change remains unverified.**

### Full resolution after the surface change

We ran the three builds on the same Mac at 3024 × 1701 without forcing any delay. Each scene and rate ran in all six launch orders for 12 measured seconds after one second of warm-up. The table gives `cfeb2272` → `ea19f09a` → `1835e24f`. Each rate includes 18 launches per build. Times are medians of the individual launches, from the scheduled callback to GPU completion.

| Clock or scene | Slots per build | Pictures ready on time | Missed GPU intervals | GPU ready |
| --- | ---: | ---: | ---: | ---: |
| 30 Hz | 6,480 | 6,480 → 6,480 → 6,480 | 0 → 0 → 0 | 8.83 → 8.16 → 8.19 ms |
| 60 Hz | 12,960 | 12,960 → 12,960 → 12,960 | 0 → 1 → 0 | 8.69 → 8.03 → 7.97 ms |
| 120 Hz | 25,920 | 19,458 → 23,381 → 23,648 | 13 → 9 → 15 | 7.75 → 7.13 → 7.09 ms |
| Four walls at 120 Hz | 8,640 | 7,629 → 7,712 → 7,661 | 2 → 4 → 5 | 7.44 → 7.24 → 7.35 ms |
| Six walls at 120 Hz | 8,640 | 7,505 → 7,961 → 8,196 | 11 → 1 → 4 | 6.81 → 6.95 → 6.92 ms |
| Eight walls at 120 Hz | 8,640 | 4,324 → 7,708 → 7,791 | 0 → 4 → 6 | 8.63 → 7.18 → 7.09 ms |

All 126,306 per-tick checks agreed. The player kept two surfaces in every launch. At 120 Hz the revised build finished 4,190 more pictures on time than the original, including 3,467 with eight walls. Compared with the displayed build it finished 267 more on time. Leaving out any one group of three launches changes that second difference to between −139 and +688. The revised build still had four to eight more missed intervals between completions after dropping any one group.

The 15 missed intervals came from 14 gaps. One skipped callback and two callbacks without submissions account for four intervals. Three more first crossed the 12.5 ms threshold at callback arrival, seven at submission and one at GPU completion. In four of those seven, `rend_draw` took 3.40 to 5.88 ms. We checked the same slots in the five other runs of each scene. All 20 had matching world hashes, ticks, interpolation and quad counts, and each draw took under 0.85 ms. These samples show where the gap appeared in the timing. They cannot identify what interrupted the work.

### Repeating the same 120 Hz schedule

We took all 18 callback schedules from the original player at 120 Hz. Each later player ran each schedule twice, giving 72 launches. With A for `ea19f09a` and B for `1835e24f`, each scene used ABBA three times and BAAB three times. The timer targeted the recorded arrivals. Its 95th percentile absolute error was 0.085 → 0.092 ms, taking the median across launches. All 56,160 ticks matched. Both builds stayed at two surfaces.

| Scene | On time out of 17,280 | Missed GPU intervals | Callback to GPU finish |
| --- | ---: | ---: | ---: |
| Four walls | 14,469 → 15,325 | 6 → 3 | 7.38 → 7.28 ms |
| Six walls | 15,136 → 15,720 | 8 → 15 | 7.02 → 6.75 ms |
| Eight walls | 14,812 → 13,445 | 5 → 7 | 7.31 → 7.45 ms |

Overall, 44,417 → 44,490 pictures finished on time out of 51,840. The difference was +73. Omitting one schedule at a time gave −540 to +1,340. The corresponding ranges were +335 to +1,179 with four walls, −29 to +852 with six and −1,885 to −100 with eight. **The eight-wall result went backwards in this test.** Six walls had more missed intervals in five of six groups and tied once.

The median absolute change in callback-to-completion time was 0.471 ms between repeats of the same build and 0.470 ms between adjacent runs of different builds. These medians describe 36 pairs of each kind using each launch's median time. One six-wall run reported two completions out of submission order. Gaps use presentation-independent GPU timestamps sorted by completion time. Each deadline check still uses the corresponding submission.

### GPU work after the surface change

We rebuilt `cfeb2272` and `1835e24f` from separate Git archives. Both used Blood 0.0.26, the same compiled shaders and the same recordings. We repeated all 35,200 timed Metal commands. Each result is the median of eight block medians, with 50 commands per build in each block. The two renderers alternated command order. Compare the times within this run because the Mac was under different load in the [earlier comparison](#gpu-work-and-list-preparation).

| Scene | GPU at 320 × 180 | GPU at 1280 × 720 | GPU at 3024 × 1701 | Change at 3024 |
| --- | ---: | ---: | ---: | ---: |
| Four staggered walls | 0.159 → 0.092 ms | 0.828 → 0.420 ms | 4.472 → 2.215 ms | −50.5% |
| Six joined walls | 0.085 → 0.057 ms | 0.335 → 0.284 ms | 1.636 → 1.370 ms | −16.3% |
| Eight staggered walls | 0.425 → 0.102 ms | 1.572 → 0.474 ms | 7.514 → 2.601 ms | −65.4% |

All 96 blocks across those three scenes and four widths, including 640 pixels, used less GPU time. The 16 medians for the short wall, open stream, small particles and translucent veil changed by −0.27% to +0.09%. At 3024 pixels the closed shutters went from 15.512 to 0.082 ms, **190×** using unrounded times. The one-pixel opening measured 10.03× and the moving shutters 1.27×. The closed case removes nearly the entire stream before it reaches the GPU. Its speedup does not extend to a typical frame or to simulation.

The two builds reproduced all 850 input lists and 24 generated headers from their respective sides of the first comparison. We repeated the 1,925 particle and 300 Riftfall image comparisons with zero changed bytes. The Wasm checks and both native interpolation samples still agreed, including every recorded world. The surface change left all measured package sizes unchanged. Smaller targets test pixel cost on this Mac. A physical older phone still needs a separate measurement.

### Eight walls in every launch order

We repeated all six eight-wall schedules at 120 Hz and 3024 × 1701. This time each schedule ran once in every order of the three players. These 108 offscreen launches included 51,840 measured slots per build. Times are medians of the per-launch values.

| Build | Frames ready by the next deadline | Missed GPU intervals | Callback to GPU finish | Process CPU per submission |
| --- | ---: | ---: | ---: | ---: |
| Original `cfeb2272` | 20,195 | 8 | 8.66 ms | 0.419 ms |
| Displayed `ea19f09a` | 39,378 | 40 | 7.48 ms | 1.251 ms |
| Revised `1835e24f` | 39,546 | 14 | 7.80 ms | 1.266 ms |

The revised build beat the original deadline count in 28 of 36 groups. Its lead of 19,351 frames stayed above 13,700 when we omitted any one schedule. Missed intervals between completions rose by six. All 84,240 simulation ticks matched. The three players stayed at two surfaces throughout.

Against the displayed build, the [earlier loss of 1,367 frames](#repeating-the-same-120-hz-schedule) became a gain of 168. The revised player trailed in 21 groups and the median change was −36. Removing one schedule at a time gave −1,880 to +848. The change in deadline count is inconclusive. One launch of the displayed build accounted for 17 missed intervals. Removing its entire schedule still leaves seven fewer misses on the revised player.

### CPU work at 120 Hz

The eight-wall process times prompted a separate comparison of `cfeb2272` and `1835e24f`. We took the 18 original 120 Hz schedules at 3024 × 1701 and alternated which player ran first within each scene. Each launch had a one-second warm-up and 12 measured seconds. All 28,080 simulation ticks matched. Each build submitted all 25,920 pictures.

We read `proc_pid_rusage` with `RUSAGE_INFO_V6` at the start and end of each measurement. The table gives the median across six launches of each process total divided by its submissions. It includes the test harness and system work charged to the player.

| Scene | CPU time | Million instructions | Million cycles | Process energy estimate |
| --- | ---: | ---: | ---: | ---: |
| Four walls | 1.311 → 1.199 ms | 3.895 → 3.187 | 2.005 → 1.832 | 330 → 285 µJ |
| Six walls | 1.269 → 1.121 ms | 3.785 → 3.054 | 1.912 → 1.708 | 307 → 261 µJ |
| Eight walls | 0.430 → 1.212 ms | 4.090 → 3.520 | 1.316 → 2.030 | 1,420 → 335 µJ |

The revised player executed fewer instructions and used less estimated process energy in all 18 pairs. Four and six walls took less CPU time in 11 of 12 pairs. **Eight walls took more CPU time in all six.** In that scene the process needed more cycles, and the median ratio of cycles to CPU nanoseconds fell from 3.06 to 1.68. The share of instructions counted by macOS in `ri_pinstructions` changed from 99.6% to under 0.1%. These measurements include differences in how the Mac scheduled each process.

With eight walls the median callback-to-GPU time fell from 8.67 to 7.00 ms. The revised build met 7,001 deadlines out of 8,640, up from 4,199. The number of missed intervals between completions rose from zero to three. Process energy excludes the display and cannot establish battery use on a phone.

### Four walls on Android 11

The host export check replayed 960,000 ticks per package to `079dd376d2a73363`. We then installed the three signed packages on an Android 11 arm64 emulator at 1280 × 720. Of 12 captures per app, the reference had four black images after returning from the background. Both updated builds restored the exact paused image on both returns, then moved on the next input. These builds link SDL statically. The [earlier export test](#android-export) used a different package layout.

We also built QA versions which select the four-wall policy for automatic play. The first two series each ran the six possible orders of the three builds. With 12 seconds per launch, the reference, default and stencil versions missed 163, 308 and 243 intervals at 60 Hz in the first series and 180, 269 and 283 in the second. In the second series median list time fell from 276 to 221.5 µs with the default build. Host CPU use exceeded 98% in two of the slow launches.

In the next two series, each of eight blocks installed the reference APK twice and each updated build once. Every build occupied each position twice. We compared each update with the midpoint of the two reference readings in its block. The table shows medians of those eight paired differences. The reference gap is the median absolute difference between identical installs.

| Pass | Host CPU use | Reference gap in missed intervals | Change with default | Change with stencil | List time with default | List time with stencil |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Continuous | 88.2% | 60 | −21.5 | −4 | −62 µs | −75 µs |
| CPU check before launch | 37.5% | 1 | −0.25 | 0 | −38 µs | −40 µs |

On the last pass we waited up to a minute for a two-second sample at or below 50% CPU use. We kept all 32 runs, including eight that started at the time limit. The default build prepared the list faster in 14 of 16 blocks across both passes. For swap pacing, the changes in both directions are small compared with the variation between identical installs. These runs used the Mac’s OpenGL ES translator. We still need measurements of presentation and energy use on older phones.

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
./tools/checks/run screen --portable
```

The same 50,400 recorded ticks matched across both layouts. All 800 fixed Metal picture pairs matched byte for byte and all 200 fixed OpenGL picture pairs matched by digest. A timing change can select a different blend at a given wall-clock instant. Compare images at equal state and blend.

## Recovering the latest picture at 120 Hz

On 29 December 2026 UTC we compared the Mac scheduling code and stopwatch from `d503331` with `d02c15a` on a shared M5 Pro Mac on AC power. We linked both to the same game, artwork and shaders. The change is in the native Metal presenter. Neither a late surface nor a GPU completion can advance simulation or read input.

Above 80 Hz the player can wait for both a free draw list and a display surface without blocking the main thread. When a resource becomes available, the player retries only the latest valid picture and only if more than a quarter of the refresh remains. It can also spread two closely spaced submissions apart by delaying the second for at most a third of a refresh. At 120 Hz that is 2.78 ms. The two-list limit stays in place. Repeated surface misses can still enable a third surface.

### Full-screen playback

The signed players ran at **3024 × 1701 and 120 Hz** for 16 pairs. We alternated which build went first in each scene. Each launch had three seconds of warm-up and 4.8 measured seconds. All 32 launches stayed visible. The earlier 1920 × 1080 results above used a different display mode.

| Scene | Pairs | Metal presentations/s | Missed at 120 Hz | Mean submission to presentation (ms) |
| --- | ---: | ---: | ---: | ---: |
| Four staggered walls | 8 | 119.48 → 119.66 | 20 → 13 | 24.28 → 24.42 |
| Six joined walls | 4 | 119.32 → 119.79 | 13 → 4 | 22.78 → 22.74 |
| Eight staggered walls | 4 | 99.75 → 106.74 | 386 → 253 | 32.60 → 33.54 |
| All scenes | 16 | 114.51 → 116.47 | 419 → 270 | 25.70 → 26.08 |

Four walls improved in three pairs, tied in four and worsened in one. Both builds were close to 120 Hz. Leaving out the first pair changes the seven-miss improvement to a two-miss loss. Across all scenes, leaving out any single pair still saves 85 to 156 missed refreshes. Eight walls accounted for 133 of the 149 fewer misses.

Metal confirmed 8,760 → 8,911 presentations with zero reported drops. Another 52 → 51 receipts were pending and break the interval count. The longest confirmed gap fell from 25.00 to 16.67 ms. The new player resumed 5,527 submissions. Main-thread time inside resource checks fell from 47.115 to 0.002 ms/s. This excludes the time the main thread was free to do other work.

### Offscreen controls

We also ran 248 pairs and 104 additional runs of the older blocking control (`4ea5e06`). Each run used a real Metal queue, a simulated display clock, one second of warm-up and four seconds of measurement. We rounded each gap between GPU finishes to the nearest period and counted every period beyond the first as a miss. A finish by the next deadline is a separate measure. Neither clock tells us when a picture appeared on screen.

| Cases | Pairs | Missed GPU intervals |
| --- | ---: | ---: |
| All at 30 Hz | 26 | 690 → 684 |
| All at 60 Hz | 66 | 2,265 → 2,318 |
| All at 120 Hz | 156 | 14,729 → 12,080 |
| 120 Hz, every eighth callback late, 960 × 540 | 22 | 2,387 → 1,701 |
| 120 Hz, GPU held twice a second, 960 × 540 | 22 | 1,405 → 1,308 |
| 120 Hz, four walls without injected stalls, 1920 × 1080 | 22 | 619 → 662 |

The last three rows are included in the 120 Hz total. The late callback arrived 85% of a period late. The GPU holds lasted 4.35 periods. At 120 Hz, 100 pairs improved, 16 tied and 40 worsened. CPU time per submitted picture rose from 0.727 to 0.738 ms. With GPU holds alone, nine pairs improved, four tied and nine worsened. The timer skipped some callbacks under load, so the two builds encountered 174 and 173 of the 176 scheduled holds respectively.

At 30 and 60 Hz the earlier reduction in main-thread waits held. With delayed surfaces, median time spent checking resources on the main thread fell from 271.503 to 6.265 to 6.230 ms/s at 30 Hz and from 145.919 to 6.269 to 6.264 ms/s at 60 Hz. These compare the blocking control, prior player and new player in ten matched sets each. With a delayed GPU at 60 Hz the same comparison gave 33.222 → 0.003 → 0.004 ms/s. The short 60 Hz series still had 53 more misses than the prior player.

In the short 1080p four-wall runs, the number of pictures finished by the next 120 Hz deadline fell from 9,202 to 8,653. We kept those results and ran a separate set of eight pairs per rate with 12 seconds of measurement. Misses fell from 7 to 5 at 30 Hz, 83 to 36 at 60 Hz and 378 to 312 at 120 Hz. At 120 Hz six pairs improved, but the number of pictures finished by the next deadline fell from 10,772 to 10,653. The longer runs saw lower host CPU use. They cannot isolate the effect of duration.

Two conditions accounted for 44 of the 53 additional misses at 60 Hz. We repeated each separately in 12 pairs with six seconds of measurement. Each build ran first six times. The four-wall GPU hold at 960 × 540 recorded 740 → 738 misses, and steady eight-wall playback at 3024 × 1701 recorded 23 → 16. The earlier slowdown did not repeat. Removing a single pair can erase either improvement.

### Correctness

All 50,400 simulation states and interpolated draw lists matched across two layouts and seven recordings. All 800 fixed Metal pictures matched byte for byte. Forced stalls in Particles and Riftfall preserved the world and each of 12,970 submitted lists at its actual blend. The stripped Particles executable grew by 16 bytes. A separate build at `59c6ca2` passed the replay, image and pacing checks. Timings above use only the pinned builds. Physical older devices, energy use and end-to-end input latency remain unmeasured.

## GPU cost behind opaque walls

On 29 December 2026 we compared `7bc9ff97` and `577f0e70` on the same M5 Pro with Blood 0.0.26. Four rebuilds with newer tools reproduced all 212 checked files across both builds. The last compared `bc01951a` and `72ff1b66`. The files include the signed Mac executables, the recorded lists and the mobile game libraries. These results use the same 25 pictures per scene on each side.

Blood can reject a whole shape within the shared area of overlapping panels. On Metal, dense lists can also skip parts of a shape that disappear behind opaque solids. The [drawing rules](../../docs/drawing.md) explain when each path applies. To check both against unmasked pictures, run `node --test tests/pixels/paint.mjs` and, on a Mac, `node tests/pixels/metal.mjs masks`.

### Offscreen Metal at 3024 × 1701

| Scene | Mean draws per picture | Screen areas painted | GPU time per picture | Speedup |
| --- | ---: | ---: | ---: | ---: |
| Four staggered walls | 3,204 → 3,204 | 36.38 → 15.99 | 8.304 → 3.917 ms | 2.12× |
| Six joined walls | 1,676 → 1,676 | 13.26 → 10.84 | 2.710 → 2.197 ms | 1.23× |
| Eight staggered walls | 4,602 → 4,602 | 62.42 → 17.09 | 10.614 → 3.315 ms | 3.20× |
| Shutters closed | 5,289 → 5 | 95.92 → 0.37 | 26.053 → 0.097 ms | 269.28× |
| Shutters open one stage pixel | 5,415 → 5,415 | 111.37 → 3.01 | 30.299 → 2.409 ms | 12.58× |
| Moving shutters | 5,416 → 3,304 | 143.79 → 86.34 | 40.867 → 28.908 ms | 1.41× |

The times are medians of eight block medians, with 50 timed command buffers per block and build. The ratios use unrounded times. A separate pass counted samples passing the Metal visibility test and divided by the number of screen pixels. This counts overlapping layers repeatedly. In a repeat with both library and submission order balanced, the three wall scenes were faster in all 108 pairs across widths of 320, 1280 and 3024.

The last three rows use the same supplementary shutter fixture on both engines. The 269× case requires complete cover. Blood kept the background, two panels and two foreground effects. When a gap opened, the GPU had to draw the light through it. Frame rates, simulation speed and whole games do not scale by these ratios.

The short wall and translucent veil initially took 3.8% and 6.9% longer on the GPU. Both kept the same input and coverage. In 32 additional pairs per control, the median changes within pairs were −0.02% for the short wall, +1.16% for the veil, −0.43% for the open stream and −0.12% for small particles. The veil was faster in only 12 of those 32 pairs. Repeats with two copies of the same renderer also varied.

### CPU and replay controls

The Mac prepared four, six and eight walls in 18.9%, 20.4% and 16.0% less CPU time. The iPhone SE simulator took 17.9%, 19.5% and 15.3% less. The Android 11 emulator took 22.6%, 20.0% and 16.9% less. Each comparison used 12 trials of 1,000 draws after 200 warm-up steps. All three ran on the same Mac.

The stock and eight-wall recordings matched at all 50,400 simulated steps and their interpolated pictures. All 1,650 Metal particle pictures and 550 OpenGL ES pictures per virtual phone matched byte for byte. Two Riftfall recordings replayed 10,217 inputs and matched all 300 Metal pictures. Neither recording used the mask. Drawing on the CPU took 5.8% and 6.4% less time. The GPU timings for both stayed within 2% in the 3024 × 1701 repeat.

### Android export

The signed arm64 Particles APK shrank from 1,844,160 to 1,827,776 bytes. The game library shrank from 110,264 to 97,040 bytes. Adding the Android stencil option left the default player’s instructions byte-identical. The Android surface fix added 16 bytes to the default player library. With `REND_ANDROID_STENCIL=ON`, the final player library grew by another 1,192 bytes, still inside the same APK size after alignment. Switching the setting on and then off in one build directory restored all packaged payloads. Each of eight package checks replayed 28,800 ticks to the same hash.

On the Android 11 emulator, a paused game could leave a black surface until the player pressed a key. We installed seven signed builds. A separate test held Down and Left to show the four walls, took three different pictures, released both keys and sent the game to the background twice. Before `c6e22077`, all eight returns were blank after four seconds. After the change, all six returns showed the game at one second and four seconds. Each time the paused scene stayed identical and then moved after the next key. The [portable player check](../../docs/drawing.md) verifies the extra swap does not consume an input.

We loaded the unmodified player libraries from the signed APKs into an offscreen OpenGL ES 3 test on the Metal-backed Android 11 emulator. The table compares the original with the final opt-in build. Changes are median ratios of paired draw times over eight rounds of 25 pictures per side. The timer includes graphics translation, scheduling and a completion wait used only by the test. The new build drew faster in 71 of the 72 wall pairs.

| Target | Four walls | Six walls | Eight walls |
| --- | ---: | ---: | ---: |
| 320 × 180 | −29.3% | −18.0% | −54.7% |
| 641 × 360 | −34.2% | −5.0% | −44.9% |
| 1280 × 720 | −39.4% | −8.7% | −58.2% |

The emulator supplied 24 depth bits and eight stencil bits even with the option off. Each of 1,925 pictures across three series matched in all four paths, including the fallback without stencil. In the earlier software-only run at 320 × 180 on SwiftShader, paired times changed by −4.1%, −2.1% and **+2.9%**. An older phone might pay extra for the attachment. Check memory, sustained frame times and battery use on the target before enabling the option.

On Linux, `node tests/pixels/quads-native.mjs --stencil` checks 18 lists and 18 ordinary-order controls on each of four ES 3 buffer layouts. The comparisons are exact. Adding a stencil to a 24-bit depth buffer preserved every channel, as did changing the draw order on each layout. In Mesa 25.0.7 with llvmpipe, switching from color alone to a surface with another attachment moved a few channels by one or two levels even when every list used ordinary draw order. Keep the surface layout fixed when looking for a change in blending.

### Frame pacing with the optimized renderer

A fixed clock schedules frames while the real Metal queue draws offscreen. Each pair plays the same recording in both builds. A picture is on time if it finishes within one refresh period of its scheduled callback. To count missed intervals, round each gap between GPU completions to the nearest number of periods and count any beyond the first. A picture can meet its own deadline after a long gap. These numbers cannot establish display latency.

The first series at 3024 × 1701 used eight pairs per scene and rate, with one second of warm-up and 12 measured seconds. Each build ran first in four pairs per scene. The table covers four, six and eight walls together. The final column gives the median of the per-launch median delays from the scheduled callback to GPU completion.

| Clock | Slots per build | On time | Missed intervals | GPU ready |
| --- | ---: | ---: | ---: | ---: |
| 30 Hz | 8,640 | 8,569 → 8,617 | 83 → 44 | 8.762 → 6.820 ms |
| 60 Hz | 17,280 | 14,426 → 16,681 | 960 → 341 | 7.811 → 7.122 ms |
| 120 Hz | 34,560 | 10,249 → 26,122 | 8,498 → 2,848 | 11.281 → 5.933 ms |

At 120 Hz, four walls went from 1,845 to 720 misses and eight walls from 5,640 to 1,025. Six walls regressed from 1,013 to 1,103 despite 89 more pictures finishing on time. A separate 1920 × 1080 four-wall series went from 1,082 to 687 misses. Other jobs were active on the Mac. In the main 120 Hz series, median system CPU use was 77% on the reference and 95% on the candidate.

We repeated six walls at 120 Hz twice more, with 12 pairs per repeat. The quieter comparison improved from 28 to 17 missed intervals. During a later integration run misses rose from 335 to 453. Across all 32 pairs, 40,219 → 40,666 pictures finished on time but 1,376 → 1,573 intervals were missed. The timer skipped 136 → 274 callbacks. No player in these 32 pairs raised its limit to three surfaces.

We also replayed the 64 recorded six-wall schedules on both players. Each received the same 99,372 callbacks, including warm-up, at the same simulation ticks. The real timer could still fire late. Median time from actual callback arrival to GPU completion fell from 5.577 to 5.380 ms, while the 95th percentile rose from 8.359 to 8.474 ms. Both values use the median across launches. Misses fell in 32 pairs, tied in three and rose in 29. In total they rose from 2,952 to 3,103, and on-time frames fell from 77,284 to 77,007. The timer itself missed the requested callback time by 1.016 → 1.211 ms at the 95th percentile. Keep six walls under contention as a regression case.

With the target reduced to 1280 × 720 on the same Mac, six pairs per scene and rate produced the results below. System CPU use was lower in this series. Four walls missed fewer intervals at every rate. Eight walls missed two more at both 60 and 120 Hz.

| Clock | Slots per build | On time | Missed intervals | GPU ready |
| --- | ---: | ---: | ---: | ---: |
| 30 Hz | 6,480 | 6,477 → 6,480 | 7 → 1 | 3.762 → 2.695 ms |
| 60 Hz | 12,960 | 12,918 → 12,948 | 27 → 13 | 4.252 → 2.471 ms |
| 120 Hz | 25,920 | 25,749 → 25,859 | 122 → 68 | 4.251 → 2.799 ms |

### When the surface or GPU is late

At 960 × 540 the four-wall test held either the GPU queue or the next surface for 4.35 refresh periods twice a second. At 120 Hz a third test delivered every eighth callback 85% of a period late. These totals include all three series, with 18 pairs per condition at 30 and 60 Hz and 30 pairs per condition at 120 Hz. Each launch measured six seconds.

| Clock | On time | Missed intervals | Missed with GPU held | Main-thread waits with surface held |
| --- | ---: | ---: | ---: | ---: |
| 30 Hz | 4,724 → 4,941 | 1,896 → 1,705 | 1,023 → 1,009 | 6.866 → 0.002 ms/s |
| 60 Hz | 10,891 → 11,131 | 2,070 → 2,018 | 1,100 → 1,104 | 7.519 → 0.003 ms/s |
| 120 Hz | 45,772 → 50,006 | 10,253 → 10,197 | 3,408 → 3,458 | 0.010 → 0.008 ms/s |

The main thread can now handle input while it waits for a surface at 30 and 60 Hz too. The wait column measures time inside resource checks. At 120 Hz with the GPU held, 730 more frames finished on time but the gaps cost another 50 intervals. The same test with a delayed surface recovered 74 intervals.

After a burst of delays, the reference stayed at a limit of three surfaces. The new player ended at two in four of four trials each at 30 and 60 Hz, and ten of twelve at 120 Hz. After two bursts it ended at two in eight of twelve 120 Hz trials. Across both 120 Hz series, misses rose from 781 to 789 with one burst and from 1,064 to 1,129 with two. With continuous pressure it kept three in every trial and misses fell from 8,674 to 8,657. These are limits on available surfaces. Actual memory use depends on the driver.

### What reached the Mac display

We ran the signed players full-screen on the same M5 Pro on mains power at 3024 × 1701 and 120 Hz. Each launch warmed up for three seconds, then measured 4.8 seconds. Each build ran first in half the pairs for every scene. The table compares `7bc9ff97` and `577f0e70`. It predates the changes to surface recovery below.

| Scene | Pairs | Presented per second | Missed at 120 Hz | Missed at 60 Hz | Mean GPU time | Callback to presentation | Submission to presentation |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Four walls | 8 | 119.69 → 119.03 | 12 → 37 | 4 → 2 | 5.850 → 5.456 ms | 25.63 → 27.43 ms | 25.21 → 26.89 ms |
| Six walls | 4 | 118.74 → 119.06 | 24 → 18 | 7 → 1 | 5.226 → 5.712 ms | 25.66 → 25.33 ms | 25.18 → 24.68 ms |
| Eight walls | 4 | 86.38 → 119.53 | 641 → 9 | 20 → 2 | 11.050 → 5.652 ms | 35.00 → 25.47 ms | 34.25 → 24.97 ms |
| Combined | 16 | 111.14 → 119.16 | 677 → 64 | 31 → 5 | 6.693 → 5.569 ms | 27.45 → 26.41 ms | 26.95 → 25.86 ms |

Metal confirmed 8,498 of 8,549 submissions before and 9,116 of 9,166 after. It reported no dropped frames. The other callbacks were still pending at exit. Gaps stop at an unconfirmed picture. The longest confirmed gap fell from 83.33 to 25.00 ms. The 60 Hz column counts intervals at that threshold on the 120 Hz display. The GPU column averages the command buffers with completion times. The last two columns average confirmed presentations. Measuring a physical button press through to light from the screen needs a different test.

Eight walls accounted for most of the improvement. Every eight-wall pair gained. The six-wall scene took more GPU time per completed command on screen despite using less in the throughput test. Four walls missed more refreshes in six of eight pairs. Removing any single pair still leaves at least 13 additional missed intervals. Two runs accounted for 1,036 of the 1,053 four-wall presentations that took at least 30 ms from callback. A separate run lost every second refresh 12 times in a row as it waited for surfaces. All 32 launches stayed visible and matched the corresponding recorded world.

### Returning to three surfaces

When the player tries two surfaces and the compositor still needs three, waiting for the usual growth threshold can cost 12 missed submissions. In `8694e42b`, two consecutive late requests during the first two seconds after a reduction can restore the third surface. A single slow request counts once however long it takes. Further reductions back off. The initial growth rule stays the same.

We compared `577f0e70` with `8694e42b` offscreen at 960 × 540. The layer returned the next surface 1.9 refresh periods after the offer while limited to two, with no added delay at three. Each rate had four pairs of 12 seconds. The median recovery took **24 → 4 scheduled refresh intervals** and **12 → 2 empty slots** at 30, 60 and 120 Hz. Each launch tried a reduction at 30 and 60 Hz. At 120 Hz three earlier launches and two updated ones tried it. The others stayed at three. When a separate control held surfaces even with three available, 120 Hz misses rose from 2,866 to 2,890. The layer limit alone cannot resolve a sustained stall.

The original display receipts only saved the final surface limit. The [Mac pacing report](../../docs/games.md#measure-how-smoothly-it-runs) now records the limit by submission. An offscreen test changed it at submissions 20 and 40 and checked both transitions. The recorder stays outside shipping builds.

### Offscreen comparison after the recovery fix

We replayed the same three scenes at 3024 × 1701 on the M5 Pro. Each group of three launches ran in all six orders, with one second of warm-up and 12 seconds of measurement per launch. Every checked step matched the reference across the 162 launches. The entries in each cell read from `7bc9ff97` to `577f0e70` to `8694e42b`.

| Clock | Scheduled per build | Finished on time | Missed GPU intervals | Median GPU ready time |
| --- | ---: | ---: | ---: | ---: |
| 30 Hz | 6,480 | 6,477 → 6,480 → 6,479 | 1 → 0 → 1 | 7.90 → 7.14 → 7.29 ms |
| 60 Hz | 12,960 | 12,957 → 12,939 → 12,955 | 3 → 20 → 7 | 8.44 → 6.80 → 6.90 ms |
| 120 Hz | 25,920 | 19,112 → 25,447 → 25,026 | 627 → 48 → 70 | 6.69 → 5.88 → 5.67 ms |

Most of the 120 Hz gain came from eight walls, with 596 → 35 → 28 missed intervals. Four walls missed 8 → 5 → 27. Six walls missed 23 → 8 → 15 but finished 8,358 → 8,538 → 8,084 frames on time. A frame can finish late and still arrive close to its neighbor. The table gives the median across launch medians from scheduled callback to GPU completion. Median host CPU use at 120 Hz was 71% → 49% → 50%. None of these launches needed a third surface, so the two optimized players never exercised the new recovery rule in this series.

We also tried counting a surface returned asynchronously within the acquisition budget toward reducing the limit. At 960 × 540 with prompt callbacks, five of six 120 Hz trials tried two surfaces and four stayed there. In a control that needed three throughout, the same strategy tried to shrink eight times and lost two submissions each time. It remains an experiment.

### What the second display test found

The second full-screen series compared `7bc9ff97` and `8694e42b` with the same recorder from `bda5f25e` on both sides. Each scene had the same number of matched launches in both series. The load changed between series, so compare each result with its own baseline.

| Scene | Pairs | Presented per second | Missed at 120 Hz | Mean GPU time | Callback to presentation | Submission to presentation |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Four walls | 8 | 120.00 → 119.42 | 0 → 22 | 4.947 → 4.633 ms | 29.47 → 29.39 ms | 29.10 → 29.07 ms |
| Six walls | 4 | 116.75 → 109.00 | 62 → 210 | 4.411 → 3.685 ms | 28.21 → 23.93 ms | 27.81 → 23.66 ms |
| Eight walls | 4 | 120.00 → 119.32 | 0 → 13 | 7.395 → 4.468 ms | 29.55 → 29.47 ms | 29.28 → 29.09 ms |
| Combined | 16 | 119.19 → 116.79 | 62 → 245 | 5.432 → 4.370 ms | 29.18 → 28.13 ms | 28.83 → 27.81 ms |

Mean callback latency fell in 12 pairs. **Every pair missed more refreshes.** Neither player missed a 60 Hz interval and the longest confirmed gap was 16.67 ms on both sides. These are still 120 Hz runs. All 32 stayed visible and reached their recorded world. Metal confirmed 9,112 of 9,173 submissions before and 8,927 of 8,993 after. There were 61 pending on each side and zero versus five confirmed drops.

There were two distinct problems.

- The player tried reducing the surface limit 13 times and restored three every time. All five drops occurred on the first submission after a reduction. The preceding frame took 28.73 to 29.61 ms to present, even though the drawing buffers looked ready. In `29ada7be` the player checks one presentation when 16 ready submissions remain before a high-refresh reduction. If the answer arrives in time and shows at least three periods of delay, the quiet period starts over. The main thread never waits for this answer. Looking back 16 submissions in these recordings gives 12 usable frames. Each took 28.71 to 29.67 ms, above the 25 ms threshold, with more than 103 ms left before the change. The other frame fell in warm-up. These timestamps cannot establish when Metal would have delivered the callback.
- Two of the four six-wall launches stayed at two surfaces throughout. A cluster of three delays every 24 submissions can erase its own pressure before the next cluster. In `b7cfe25e` an initial late request above 80 Hz counts twice as much. A request spanning several callbacks still counts once. The pressure weights at 30 and 60 Hz and during recovery are unchanged.

### Reproducing the surface delays offscreen

At 960 × 540 we compared `8694e42b` and `29ada7be` in four pairs of 12 seconds per condition. Both players drew real Metal frames. While the limit was two, the harness could hold a surface until 1.9 periods after its scheduled offer. A second test input modelled the compositor. When asked, it reported a presentation 3½ periods after submission under pressure and 2½ periods after submission otherwise. Only the new build asks, and only at high refresh rates. These are synthetic delays, not display measurements. All 56,144 simulation steps in 72 runs matched the reference.

| Condition at 120 Hz | Empty submission slots | Missed GPU intervals | Launches ending at two | Samples requested by new player |
| --- | ---: | ---: | ---: | ---: |
| Six walls, three delays in 24 submissions | 657 → 37 | 680 → 44 | 4 → 0 | 46 |
| Four walls, sustained demand | 61 → 30 | 65 → 50 | 0 → 0 | 29 |
| Four walls, first 40 slots | 48 → 24 | 55 → 34 | 4 → 4 | 4 |
| Four walls, first four seconds | 54 → 27 | 68 → 47 | 3 → 4 | 16 |
| Four walls, one delay in 20 submissions | 280 → 288 | 307 → 295 | 4 → 4 | 0 |

There were 5,760 scheduled slots per build per row. During sustained demand the previous player tried reducing its limit six times, the latest player zero. In the last row both players stayed at two throughout. Skipped callbacks accounted for 2 → 13 of the empty slots in that row. The GPU gap count also reflects the spacing between completions.

At 30 and 60 Hz each pair submitted the same number of pictures. The six-wall condition left 168 slots empty per build at 30 Hz and 324 at 60 Hz. Sustained pressure left 56 at each rate. GPU misses under sustained pressure went from 56 to 57 at 30 Hz and from 56 to 59 at 60 Hz. Neither rate requested a presentation sample.

Run `node tests/pixels/metal.mjs pacing masks cpu` for the Metal controls. They also check that a missing presentation and a delayed report from before a hide cannot block recovery. The surface changes kept the shipping Mac executable at 177,824 bytes for Particles and 475,680 for Riftfall.
