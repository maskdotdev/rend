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

The search has a CPU cost. In the portable interpreter on this Mac, the staggered case took 2.38 → 2.74 ms per list and the joined case took 2.35 → 2.46 ms. The iPhone simulator and Android emulator checked reproducibility. Measure a physical older device before drawing conclusions about its frame pacing or energy use.
