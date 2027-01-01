# Sunskip under 10 MiB on macOS

> This report includes retired examples and their original commands. See [the current game catalog](games.md) and [verification guide](verification.md) for commands to run today.
>
> **Sunskip no longer fits with Blood 0.0.30.** Its code grew from 10,461 to 11,616 bytes, and the interpreter then needs more than the 114,688 bytes of its fixed pool: between 116,737 and 118,784. With 0.0.26 it needed at most 112,640. We measured this on 1 January 2027 on an Apple silicon Mac with the game from the history. The limit stays. Use a commit before the move to 0.0.30 to build the app of this report.

[Quickstart](../README.md) · [Blood renderer](../platform/raster/src/raster.blood) · [Game budget](https://github.com/maskdotdev/rend/blob/78d04ad1/examples/sunskip/memory.json) · [Measurement code](../tests/light-play.swift)

## Play

On an Apple silicon Mac, follow the [native build setup](milestone-6.md#build-for-a-platform). The light player needs Xcode, Blood, the Wasm tools, CMake and WAMR 2.4.6. Its tests and measurements also need Node.js 22.16+ and Python 3.9+. The first export fetches WAMR if needed. It skips SDL.

~~~sh
./rend export sunskip --target macos --player light
folder=$(mktemp -d .rend/sunskip.XXXXXX)
ditto -x -k .rend/exports/sunskip/v1/macos-arm64-light/Sunskip.zip "$folder"
open "$folder/Sunskip.app"
~~~

**Click, press Space or press ↑** to start and jump. Clear the first crab, then try to beat your score. **R** starts over. **⌘−** and **⌘=** change the window by one whole step. Right-drag or hold **⌘** while dragging to move it. **⌘H** hides the game. **Esc**, **⌘W** or **⌘Q** saves and quits.

Open the app from Finder or use `open`. The signed bundle sets `MallocSpaceEfficient=1` and `MallocMaxMagazines=1` for this process. The game runs on the main thread and can share a small allocation pool across CPU cores. [Launch Services sets these options when opening a bundle](https://developer.apple.com/library/archive/documentation/General/Reference/InfoPlistKeyReference/Articles/LaunchServicesKeys.html). Running `Contents/MacOS/Sunskip` directly skips this step. [Apple’s allocator](https://github.com/apple-oss-distributions/libmalloc/blob/main/src/malloc.c) can change between OS versions, so repeat the measurement on each target Mac.

The app targets macOS 14.4 or later and is signed ad hoc for local use. Developer signing and notarization are separate distribution steps. The SDL, Blood OpenGL and light versions use the same save at `~/Library/Application Support/Rend/org.rend.sunskip/checkpoint.bin`. Close one player before opening another.

## Choose a renderer

| Export option | Use it for |
| --- | --- |
| `--player light` | One-button sprite games on Apple silicon that fit the grid and memory budget below. The loop and CPU rasterizer are native Blood. |
| `--player blood` | The same [Blood loop](milestone-7.md) with the OpenGL sprite shaders on Apple silicon. |
| `--player sdl` (default) | The existing platform targets, gamepads, Wispwake and shader effects. |
| `--player both` | The original paired comparison of SDL and Blood OpenGL. Export `light` separately. |

**What OpenGL does.** Blood decides whether the sandpiper cleared the crab and produces draw commands. The [desktop OpenGL renderer](../platform/desktop/draw.c) hands the GPU a batch of rectangles and sprites. The [sprite shader](../engine/shaders/sprites.frag) reads a color from the atlas and applies a tint. The GPU blends it into the picture. In Wispwake the [stage shader](../engine/shaders/stage.frag) also animates water and glints. This [graphics pipeline](https://wikis.khronos.org/opengl/Rendering_Pipeline_Overview) works with either an SDL or an AppKit window. Changing the window library alone leaves the rendering work in place.

For Sunskip the entire picture is 57,600 pixels. Blood can draw those directly on the CPU. The light player creates no OpenGL context. macOS still composites the window and can use the GPU for that. The browser and mobile renderers are unchanged.

The [game](https://github.com/maskdotdev/rend/blob/78d04ad1/examples/sunskip/src/sunskip.blood) stays the same. The light exporter links it with two fixed Wasm pages and packs its 512 × 256 PNG as an 8-bit index per texel plus a palette. Use non-interlaced, 8-bit RGBA input with at most 256 distinct colors including alpha. The [packer](../tools/kiln/export/src/cartridge_light.blood) preserves every color. The app maps the packed atlas read-only and never inflates a PNG or uploads a texture.

The game still uses the [960 × 540 packet interface](preview-protocol.md). Each 3 × 3 block corresponds to one 320 × 180 output pixel. Align rectangle and sprite positions and sizes to multiples of three. Each texel must occupy a whole number of output pixels along each axis. The renderer checks the complete packet list before writing. It clips, tints, composites straight alpha and draws in packet order without allocating per frame. Bad coordinates or an unsupported packet fail instead of rounding away detail. The export check explains the offending packet on the tested path. Other game states still need tests.

The [macOS presenter](../platform/native/macos/light.m) hands a BGRA surface directly to Core Animation with nearest-neighbor scaling. Up to three small surfaces are shared with the compositor. The current and preceding pictures stay protected. If the [oldest surface is still being read](https://developer.apple.com/documentation/IOSurface/IOSurfaceIsInUse%28_%3A%29), the Blood loop keeps the old picture visible, continues game time and retries with the newest frame. After four busy attempts the presenter submits the current picture again to get a stalled transaction moving. It does this at most once every 16 further attempts. A sustained drawing failure still saves and exits. Zooming never allocates a window-sized game buffer.

## What can fail a build

The five values in [memory.json](https://github.com/maskdotdev/rend/blob/78d04ad1/examples/sunskip/memory.json) are byte counts. Copy the file beside another eligible game's `export.json` and tighten them as needed. The [profile](../tools/kiln/export/src/cartridge_light.blood) rejects missing, duplicated, unknown or oversized limits. The active limit must fit under or equal the peak limit.

| Setting | Sunskip limit | Enforcement |
| --- | ---: | --- |
| `namedLimitBytes` | 1,572,864 | The sum of named buffers can equal this limit. Rechecked from the packaged game files and again during verification. |
| `poolLimitBytes` | 114,688 | The physical WAMR arena includes the 64 KiB interpreter stack and allocator bookkeeping. The interpreter cannot fall back to an unbounded allocator. |
| `headlessLimitBytes` | 1,363,148 | The export preflight and the larger headless playtest must each peak **below** this value. |
| `activeLimitBytes` | 10,485,760 | Each foreground trial’s median while playing must be **below** this value. |
| `peakLimitBytes` | 10,485,760 | Each foreground trial’s highest reported process peak must be **below** this value. |

**Export** first checks the sizes, then the [preflight](../tools/export/light-smoke.c) runs 600 simulated ticks in the real interpreter and repeats with the Blood renderer. An unusable pool, headless overrun or rejected draw prevents replacement of the previous package. The preflight and probes stay out of the ZIP. **Foreground memory** is a separate release check. It needs a display and the actual app. These gates reject a result over budget. They do not terminate a running game when the OS needs extra memory.

| What Sunskip reserves or maps | Bytes |
| --- | ---: |
| Game module, maximum 16 KiB | 9,950 |
| Palette and atlas indices | 132,096 |
| Wasm linear memory, two 64 KiB pages including the guest stack | 131,072 |
| Interpreter pool | 114,688 |
| Published and candidate packet buffers | 98,624 |
| Three display surfaces, up to 245,760 bytes each | 737,280 |
| **Total in the receipt** | **1,223,710** |

This is a capacity check. The [process footprint](https://developer.apple.com/videos/play/wwdc2022/10106/) also accounts for other memory charged to the app, such as private framework allocations. Clean file-backed pages and memory charged to WindowServer are different accounting categories. Never add the buffer total to the footprint or treat it as total system RAM.

**Later measurements.** The [linked CPU, terminal and Metal comparison](micro.md) also tested this same light player. One light run reached 12.80 MiB and failed the limit. A subsequent three-launch comparison passed with a high of 9.24 MiB. Keep the per-launch check and the failed trace when evaluating headroom.

## Repeat the checks

~~~sh
# Inspect and play every packaged module, including the light ZIP.
./rend export check sunskip --runs 100

# Run without a visible game window.
./tools/check-light

# For a release, play three independent instances of the signed download.
./tools/check-light --live --evidence .rend/qa/runs

# On any development host, substitute the printed folder name.
./tools/check-light --verify .rend/qa/runs/light.XXXXXX --live
~~~

- The headless check exercises the release libraries, the packaged module, allocation failures, interpreter recovery, native input, display contention and a batch of 120 five-second games. It compares **303 complete 320 × 180 BGRA frames** with the digest derived from the OpenGL reference. These are raw game pixels before display scaling or color management. The printed raster timings cover the first draw separately, then the next 302 draws. They exclude simulation, presentation and file output.
- The live check needs an unlocked Mac, Accessibility permission for the terminal and a layout with an R key. Leave the game in front for about 30 seconds. Each process has a fresh temporary home. The driver restarts, starts, jumps, clears the first crab, hits the second and quits. It checks the final score, tick count and 128-byte save. Losing focus or exposing another window over the game invalidates the trial.
- A second process reads `ri_phys_footprint` about every 50 ms, more frequently around quit. It takes the median from 250 to 3,750 ms after Space. The [kernel high-water mark](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/kern/kern_resource.c) (`ri_lifetime_max_phys_footprint`) includes spikes between samples through the last successful read. Occasionally the current value is ahead of the kernel peak. The monitor immediately reads the same process again and records both observations. The second peak must cover both footprints. An inconsistent pair fails the check. The summary takes the largest active median and highest peak across all three games.
- With `--evidence` the command keeps the ZIP, receipt and `proof.json`. Verification plays the packaged Wasm, checks its atlas, recomputes the budget and rebuilds the summary from the raw samples. Adding `--live` to **verification** requires a complete live record and opens no window. Node and Python are enough. The proof establishes internal consistency and its link to the download. It cannot attest to another machine’s memory use.

## Results on Apple silicon

Apple M5 Pro, macOS 26.7.2 (25G320), 960 × 540 point starting window. The release check opened the signed app from the ZIP through Launch Services three times. Each game saved one point, a best score of one and a completed round.

| Launch | Readings | Final tick | Active median | Peak |
| --- | ---: | ---: | ---: | ---: |
| 1 | 106 | 303 | 9.06 MiB | 9.09 MiB |
| 2 | 110 | 302 | 9.03 MiB | 9.05 MiB |
| 3 | 109 | 302 | 9.13 MiB | 9.14 MiB |

The highest peak left **879 KiB** below the 10 MiB gate. Across six comparison launches with the same input driver, active medians for the Blood OpenGL player ranged from 163.49 to 165.24 MiB. Even the highest light median was 94.4% lower than the lowest OpenGL median. This compares complete player configurations. It cannot assign every byte of the difference to a particular framework. The light ZIP was 166.1 KiB and its extracted files totaled 488.5 KiB. The [earlier OpenGL ZIP](milestone-7.md#results-on-apple-silicon) was 162.9 KiB. The indexed art trades some installed space for direct access at runtime.

**Speed in this run.** Headless play completed 36,000 ticks in 130.8 ms (917 rounds/s), peaking at 1.20 MiB. Drawing the first frame took 265.0 µs. The following 302 draws took 54.0 µs at the median, 129.7 µs at p95 and 310.0 µs at p99. Times vary with machine load. These are CPU draw times, separate from the time to display each frame.

In a separate paired test, skipping fully transparent blocks cut Sunskip’s median draw time from 27.2 to 25.1 µs. A synthetic scene of tinted sprites went from 42.8 to 49.1 µs. Both versions produced identical pixels. This test drew each frame 12 times. Compare times within the paired test because the machine load differs between runs.

**Stress checks.** In a separate 71-second foreground session the signed app changed window size 100 times between 320 × 180 and 1280 × 720 points, then played 12 rounds without relaunching. The process peaked at **9.31 MiB** (9,765,680 bytes) during resizing. Its peak did not increase across the rounds. This test used 1,336 readings and left 703 KiB of headroom.

A longer headless run at 17,280 rounds completed 5,184,000 ticks in 13.47 seconds and peaked at 1,261,880 bytes. A separate offscreen test with the recovery change drew 36,360 frames through macOS surfaces, retried 675 busy responses and stayed within the 737,280-byte display allocation. Neither experiment is a long foreground memory measurement.

**Scope.** The three live results apply to this Mac, OS and short gameplay sequence. Other display setups, OS versions, long sessions and opening system UI can change the footprint. This profile makes no memory claim for a shader game, another platform, or a process started by executing the binary directly.

The verified ZIP’s SHA-256 was `4ed5cd8b7def457d76b2aca5ae222bedb96f9dfd97446ae87159499634886c1d`. The reference for the 303 raw frames is in [the proof checker](../benchmarks/light/report.mjs). End-to-end replay needs the corresponding ZIP, receipt and raw readings from the same run.
