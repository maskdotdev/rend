# Offline games on desktop, web and mobile

> This report includes retired examples and their original commands. See [the current game catalog](games.md) and [verification guide](verification.md) for commands to run today.

[Quickstart](../README.md) · [Build targets](delivery.md) · [Playtesting](playtesting.md) · [Budgets](roadmap.md#proposed-budgets-to-test)

This milestone reproduces the original compact downloads. [Current game sessions](games.md) support recordings, live controls and playtesting on every renderer. Keep the two formats in separate release versions.

**Sunskip is a 100-line Blood game.** A sandpiper runs along the shore. Clear the crabs and beat your best score. Build it and test the actual download with two commands.

~~~sh
./rend export sunskip --player cartridge
./rend export check sunskip --runs 100
~~~

Open `.rend/exports/sunskip/v1/web/index.html`. The single file runs offline. Tap anywhere, click, press **Space** or **↑**, or use the bottom button on a gamepad. Start a run, jump just before the crab, then try again after a collision. **R** restarts. A quick tap during the crash animation cannot accidentally start the next round.

For **Wispwake**, run `./rend export wispwake --player cartridge`. Tap the two spirits in the displayed order, or play **A D D A D** with the letters on your keyboard. **←** and **→** work across layouts. **Space** pauses, **H** opens help and **R** restarts.

## Build for a platform

For the [lightweight Apple silicon player](milestone-7.md), add `--target macos --player blood` to a Sunskip export. It needs only WAMR from the two native libraries below. Use `--player both` for paired downloads. The default and the measurements on this page use SDL.

Start with [Blood 0.0.26](../README.md#find-and-replay-a-bug-without-a-display), [Clang and wasm-ld](preview.md#set-up-a-workstation). `./rend export` and `./rend export check` need no Node.js. The measurements and tests on this page use Node.js 22.16+ and Python 3.9+. Native builds use Git, CMake 3.21+, a target compiler and `zip`. The first native build fetches pinned [SDL 3.4.20 and WAMR 2.4.6](../tools/lib/portable.sh). Set `SDL_SOURCE` and `WAMR_SOURCE` to existing Git checkouts of those commits to build with local sources. Later exports reuse each platform's build directory.

~~~sh
# One compilation of the game, several independent packages on a Mac
./rend export sunskip --player cartridge --targets macos,web,android,ios-simulator,ios,windows --version 2

# Choose another processor
./rend export sunskip --player cartridge --target macos --arch x64 --version 2
./rend export sunskip --player cartridge --target windows --arch arm64 --version 2

# Run these two on Linux with the appropriate compiler and development libraries
./rend export sunskip --player cartridge --target linux --arch arm64 --version 2
./rend export sunskip --player cartridge --target linux --arch x64 --version 2
~~~

Use `--out DIR` to pick another root. Each `GAME/vN/TARGET[-ARCH]` directory contains one download and `receipt.json`. A version defaults to 1. Rend refuses to overwrite an edited download or an unrelated file. Use `--json` for paths, byte counts and hashes, `--verbose` for build logs, and `./rend help export` for all options.

| Target | Build prerequisites and output | How to play |
| --- | --- | --- |
| `web` | [Rend's bundler](../tools/bundle/src/bundle.blood) makes a single `index.html` with an inline Blood Wasm module, art and shaders. | Open the file in a WebGL 2 browser. A browser that disallows file storage can still play. To keep progress, allow storage and replace the file at the same URL. |
| `macos` | Mac with Xcode. ZIP of an ad hoc signed `.app` for arm64 or x64. Needs macOS 12, or macOS 15 with the machine code of a session game. | Extract the bundle and open it locally. Public distribution needs developer signing and notarization. |
| `linux` | Linux, C and C++ compilers, pkg-config and SDL build prerequisites including X11 and OpenGL headers. For a cross build add `aarch64-linux-gnu` or `x86_64-linux-gnu` GCC, G++ and the target development libraries. | Extract the ZIP and run `./Sunskip` or `./Wispwake` with the adjacent `game/` directory. Requires a compatible GNU/Linux system and OpenGL 3.3. |
| `windows` | The [pinned LLVM-MinGW toolchain](../tools/lib/mingw.sh) downloads on supported Mac and Linux hosts. `LLVM_MINGW` selects an existing install. Builds x64 by default or arm64. | Extract the ZIP and launch the `.exe` beside `game/`. Use a driver supporting OpenGL 3.3. |
| `android` | Android SDK platform and build-tools 35+, NDK with 16 KiB support, CMake, a JDK and Ninja or Make. Set `ANDROID_HOME`, `ANDROID_NDK_HOME` and `JAVA_HOME` as needed. | Install the arm64 APK on a test device with API 28+ and OpenGL ES 3. Use `adb -s SERIAL install -r PATH.apk` to upgrade with the same key. |
| `ios-simulator` | Mac with Xcode, arm64 simulator and an iOS 17+ runtime, or 17.4+ for a session game. ZIP of an ad hoc signed simulator app. | Extract the ZIP. Run `xcrun simctl install UDID Sunskip.app` then `xcrun simctl launch UDID org.rend.sunskip`. |
| `ios` | Xcode builds a separate arm64 iPhone/iPad `.app` for iOS 17+, or 17.4+ for a session game, and checks that it is unsigned. | Extract the ZIP for signing and provisioning. It cannot be installed as delivered. |

The Android test key stays under `.rend/export/keys/`. Keep it private and use a separate production signing workflow. These offline packages contain no updater. Version 2 replaces the entire download. [Milestone 5](milestone-5.md) describes an earlier internal channel for signed changes to code and assets. No store upload or console distribution is part of these commands.

## Make another game

Use the [Sunskip project](https://github.com/maskdotdev/rend/tree/78d04ad1/examples/sunskip) as a starting point. Keep the game and engine in Blood. Each target hosts the same portable module. The [default native player](../platform/export/main.c) uses SDL and the Wasm interpreter. The [web player](../platform/export/player.mjs) uses the browser's Wasm engine. The hosts supply input, pacing, graphics and checkpoint storage.

The format below is frozen with Sunskip. **Start a new game as [a typed world](worlds.md).** Use this only to study or repeat the smallest download.

1. Copy `examples/sunskip` to `examples/cove` and add `"examples/cove"` to `workspace.blood`. Change `sunskip` to `cove` in `package.blood` and the Blood namespaces. Keep the two exports `rend_frame` and `rend_step`. Update the namespace in `session.blood` too, and give the new game its own recording magic, extension and save names in `session.json`.
2. Set `export.json` to `{"title":"Cove","id":"org.example.cove","renderer":"sprites","controls":"button"}`. Keep the ID unique and stable. It selects the save. The title names the executable. Use letters and digits, beginning with a letter.
3. Edit the rules and tests, then run `./rend export cove --player cartridge` and `./rend export check cove`. A new game gets a frame and fast-step comparison. Add a game-specific playthrough to [the corpus](../tools/export/projects/src/cartridge_corpus.blood) to enable `--runs`.

The [arcade loop](https://github.com/maskdotdev/rend/blob/78d04ad1/examples/sunskip/src/arcade.blood) owns the title, restart timing, button capture, suspension, score and best score. Implement `start`, `press`, `tick`, `draw`, `save` and `load`. The game gets eight private words inside a 32-word checkpoint. Put every value that determines the next action there. Time advances in 60 Hz ticks. Draw on a 320 × 180 canvas in back-to-front order with a 512 × 256 atlas. The renderer scales those coordinates to a 960 × 540 stage.

The [game file](https://github.com/maskdotdev/rend/blob/78d04ad1/examples/sunskip/src/sunskip.blood) uses eight names of that loop, including `sprite` and `finish`. The 100 lines include comments, blank lines, both entry points and save validation. Tests and the [pixel-art generator](https://github.com/maskdotdev/rend/blob/78d04ad1/examples/sunskip/art/src/main.blood) live separately. Build the generator with `./rend blood build sunskip_art.main --release -o .rend/sunskip-art`. Run `.rend/sunskip-art --check` to compare pixels or `.rend/sunskip-art` to regenerate changed pictures. Wispwake uses `stage` and `pair` with a 1024 × 512 atlas, a lake texture and a material. Its effects and lake are absent from Sunskip's package.

The [native interpreter](../platform/portable/interpreter.c) and [web player](../platform/web/game.mjs) accept a `game.wasm` of up to **8 MiB unpacked**. The exporter checks this when building and reopening a package. The separate 8 MiB compressed content budget covers the game and assets together on every target.

## Repeat the checks

~~~sh
./tools/check-export
./tools/check-export --live --evidence .rend/qa/runs
./rend export check sunskip --version 2 --runs 100 --json
./rend export check wispwake --version 2 --runs 100 --json
python3 benchmarks/export/footprint.py .rend/exports --version 2
node benchmarks/export/web.mjs --seconds 30 --headless --cpu --control
~~~

The first two commands use scratch output. Install [the preview test prerequisites](preview.md#repeat-the-checks), including SDL development files and the two Playwright browsers. The other commands read your exports. The browser benchmark defaults to both v1 pages. Pass one or more paths to measure particular files.

**What a pass means.** The checker opens each ZIP, APK or page, remeasures it, verifies hashes and compares art and shaders. It checks the native CPU and binary type, the Apple bundle’s declared platform, and the web page’s game ID, title, controls and version. It runs the extracted module through the complete frame and simulation-only paths, checks expected outcomes, restores progress, and compares results across packages. A receipt detects changes relative to that local record. It provides no publisher authentication. A successful module replay alone says nothing about the device's input, graphics, window or lifecycle.

**Failure controls.** The suite changes scoring in an otherwise valid game, damages a download, substitutes a receipt, exceeds a content limit and tests interrupted saves. Invalid recordings and checkpoints must be rejected. The [Blood model](https://github.com/maskdotdev/rend/blob/78d04ad1/examples/sunskip/src/arcade_tests.blood) explores the complete finite model of the arcade loop. It catches a held finger lost after two steps and a forgotten best score after four. The [Sunskip properties](https://github.com/maskdotdev/rend/blob/78d04ad1/examples/sunskip/src/sunskip_tests.blood) generate 40 plays of 300 actions. The full suite also tries 256 seeds of 48 actions with a restore at each step.

### Virtual phones

Build versions 1 and 2 of both games with `--targets android,ios-simulator` on a Mac. Use fresh, dedicated virtual devices. The runners refuse unrelated devices and existing installations. They leave their games on the test devices. Choose a new evidence directory each time.

~~~sh
# A booted arm64 Android emulator with an AVD name starting with RendM6
adb -s emulator-5590 shell wm size 720x1600
adb -s emulator-5590 shell wm density 280
"$JAVA_HOME/bin/java" -Djava.awt.headless=true tests/android/Export.java \
  emulator-5590 .rend/exports .rend/qa/runs/android-export-1

# A booted iPhone simulator whose name starts with Rend M6
tests/ios/export "$UDID" .rend/exports .rend/qa/runs/ios-export-1
~~~

[Android](../tests/android/Export.java) uses a recent JDK, `adb` and a 1600 × 720 landscape screenshot. It reads visible scores and streaks using glyphs extracted from the APK. [XCTest](../tests/ios/Touch.swift) compares progress across backgrounding and relaunch, stops both games before saving evidence, checks the files byte for byte on replacement, then continues play. A timing miss on iOS can leave a best of zero. Check the reported best alongside the test verdict.

After the Android test, keep the dedicated virtual device running to sample the same release during a 20-minute run. Use a settled emulator. Android can still be restarting system services just after boot.

~~~sh
python3 benchmarks/export/android.py emulator-5590 \
  .rend/exports/sunskip/v2/android-arm64/Sunskip.apk > sunskip-memory.json
~~~

The sampler compares the installed APK with the receipt before sending any input. It taps every 0.8 seconds when the emulator can keep up and reads Android’s memory summary every 30 seconds. It fails on loss of focus or a process restart. The taps change the game's local progress. Use `--seconds 90` for a quick check.

### Optional perspective scene

~~~sh
benchmarks/perspective/build.sh
node tests/export-depth.mjs .rend/perspective .rend/qa/runs/depth
~~~

Open `.rend/perspective/Sunskip-Depth.html`. The [alternative renderer](https://github.com/maskdotdev/rend/blob/78d04ad1/benchmarks/perspective/renderer.mjs) builds a perspective beach from the same atlas. A textured mesh writes depth. The live sandpiper, crabs and shadows test against it, and the HUD stays flat. The test turns depth testing off, observes the distant sea cover the beach, turns it back on, compares the score lettering with the 2D page and makes a jump. The builder makes the ordinary page before and after this experiment and requires identical bytes. This is a WebGL 2 demonstration specific to Sunskip.

## What the builds showed

Each game was exported as versions 1 and 2. Both versions use the same game rules. The update check replaces the full application and continues the same save. These results use a Mac with an M5 Pro, the pinned Blood compiler and the SDKs available on the test workstation.

### Package size and execution

Figures in the two size columns are complete **version 2 downloads in KiB** (1,024 bytes). Each desktop and mobile row is a separate build for one processor. The browser row measures the raw file. The last column describes the strongest check performed on both games.

| Target | Sunskip | Wispwake | What ran |
| --- | ---: | ---: | --- |
| Web | 60.5 | 2,948.8 | Offline files in Chromium 151 and WebKit 26.5. Touch, keyboard, replacement, reopen, corrupt save, graphics recovery and embedded input. |
| macOS arm64 | 708.4 | 2,776.9 | Apple silicon, macOS 26.7.2. Window, keyboard, hide and resume, save and version replacement. |
| macOS x64 | 802.5 | 2,871.3 | Rosetta on the same Mac. Keyboard play on both games and a Wispwake relaunch. |
| Linux arm64 | 806.6 | 2,895.6 | Ubuntu 24.04 virtual machine with Xvfb and Mesa software graphics. Play, save and version replacement. |
| Linux x64 | 807.9 | 2,895.6 | Same guest with x64 translation by Rosetta. Play, save and version replacement. |
| Windows x64 | 737.6 | 2,825.1 | Wine 11 on macOS. Windows executables played and kept progress across replacement. |
| Windows arm64 | 668.9 | 2,756.6 | Linked PE executable and package checked. No Windows ARM launch. |
| Android arm64 | 1,737.0 | 3,865.1 | Pixel 6 emulator, API 36. Touch, background, reopen, in-place APK upgrade and further play. |
| iOS Simulator arm64 | 488.5 | 2,526.7 | iPhone 17 Pro Simulator, iOS 26.5. Touch, background, reopen, saved bytes across replacement and further play. |
| iOS device arm64 | 479.7 | 2,518.0 | Built and checked the device app. It remains unsigned and needs provisioning before installation. |

**The small game.** Sunskip’s complete page was 61,964 bytes, or 35,199 bytes with gzip. That includes 14,121 compressed bytes for the web player. Its desktop ZIPs were all below 810 KiB. The largest native player among these builds was 1,760,344 bytes in Sunskip’s Android APK. All players came in under the [1 MiB web and 8 MiB native budgets](roadmap.md#proposed-budgets-to-test). All game payloads fit the separate 8 MiB content budget.

The [isolation test](https://github.com/maskdotdev/rend/blob/78d04ad1/tests/export-cli.mjs) builds Sunskip again from a two-package Blood workspace without Fractara, networking, maps, Wispwake, OTA or the stage renderer. The player and art stay byte-identical, the game code stays within the regression allowance, and the run has the same result. Blood can encode a slightly different module in another workspace. The web game modules measured 9,952 bytes for Sunskip and 40,419 bytes for Wispwake in the full workspace. Wispwake’s lake accounts for most of the download difference. The textures occupy 512 KiB for Sunskip and about 8 MiB for Wispwake in RGBA8, before driver overhead.

The optional depth example was 66,373 bytes, or 37,289 bytes with gzip. Switching back restored every byte of the 2D page. In both browsers, the 24-bit depth test kept more than 82,000 sampled beach pixels visible. Disabling it left fewer than 1,500. The counter lettering matched in both scenes.

**Counting bytes.** [Measurement](../tools/export/measure.py) attributes ZIP overhead, signatures, icons and notices to the player. Content is the compressed size of the packaged game files. For HTML the player is the same page with an empty cartridge, compressed at gzip level 9. The content number is the difference. The [footprint report](../benchmarks/export/footprint.py) counts installed bytes separately. It adds the prior install, full new download and any unpacked copy for a conservative replacement estimate. Android maps its libraries directly from the APK. The estimate excludes user saves, filesystem overhead, system caches and installer scratch space. There are no incremental patches in this offline route.

### Playing what shipped

The [package checker](../tools/export/projects/src/cartridge_check.blood) played 40 downloads, ten targets for each game at two versions. Each download got one run comparing drawing and fast steps, then 99 fast runs checking each action against the first. All 4,000 runs matched. The [scripts](../tools/export/projects/src/cartridge_corpus.blood) cover a cancelled press followed by a late release, a relaunch and three refusal cases per download. The refusal cases use a stale tick, a wrong schema and a damaged checkpoint.

| Game | Actions | Ticks | Final score | Frame hash |
| --- | ---: | ---: | ---: | ---: |
| Sunskip | 97 | 522 | 2 | 3102769708 |
| Wispwake | 49 | 76 | 500 | 1637352427 |

A fresh source tree built both games for web, Apple silicon, Windows x64, Android, iOS Simulator and iOS device. All twelve matched the table. Wispwake's page was byte-identical across the two source trees. Sunskip's game module went from 9,952 bytes to 9,949. Comparing the disassemblies showed ten changed constants on paths ending in a trap. The web player, art and shaders were identical. Compare the hash of a download with its own receipt and use replays to compare behavior across builds.

### Time to check ten downloads

Run `./rend export check GAME --version 2 --runs 100 --json` with the ten downloads for that game in place. A single process now inspects the files in order and returns the game bytes it verified. The checker streams the native executable through its CRC check. Each run includes process startup, disk reads, hashes, decompression, web compression measurements and 1,000 plays. The `playMs` field counts just the game work for one package.

| Game | Previous median | New median | New range | Game work, median total |
| --- | ---: | ---: | ---: | ---: |
| Sunskip | 785 ms | 204 ms | 180–313 ms | 38 ms |
| Wispwake | 1,047 ms | 378 ms | 362–467 ms | 35 ms |

These are seven fresh commands per checker revision on the M5 Pro, alternating order against identical v2 files with the OS file cache warm. The comparison used revisions `6449a8c` and `fddba21`. It required identical download hashes and play results. The commands run the extracted modules headlessly and do not launch the ten applications.

### Android memory

Sunskip ran for 20 minutes on the API 36 Pixel 6 emulator with 1,481 taps. The sampler observed the same foreground process throughout and recorded 41 memory samples. Proportional set size (PSS) peaked at 24,614 KiB in those samples. Between minutes 10 and 20, PSS went from 24,590 to 24,598 KiB and resident set size (RSS) went from 138,708 to 138,724 KiB. PSS apportions shared memory among processes. RSS counts shared pages in full.

These are whole-process readings for a running game. They cannot establish an empty scene’s incremental cost or total graphics memory. Physical presentation intervals, input latency, energy and heat still need measurements on a phone.

### Browser frame timing

The [browser benchmark](../benchmarks/export/web.mjs) played each exported page for 30 seconds on the M5 Pro, then measured animation callbacks on an empty page for five seconds. The headless windows had a 1920 × 1080 framebuffer at scale 1. Chromium used ANGLE Metal and WebKit reported Apple GPU. Each run received 60 key presses. The table counts regular game-loop draws, excluding immediate input redraws.

| Page | Browser | Draws/s | Empty callbacks/s | p95 interval | p99 interval | Longest interval |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Sunskip | Chromium 151 | 60.0 | 120.0 | 18.7 ms | 19.7 ms | 20.5 ms |
| Wispwake | Chromium 151 | 60.0 | 120.0 | 18.7 ms | 19.8 ms | 20.6 ms |
| Sunskip with depth | Chromium 151 | 60.0 | 120.0 | 17.6 ms | 18.1 ms | 18.6 ms |
| Sunskip | WebKit 26.5 | 30.0 | 30.0 | 35 ms | 36 ms | 37 ms |
| Wispwake | WebKit 26.5 | 30.0 | 30.0 | 34 ms | 35 ms | 36 ms |
| Sunskip with depth | WebKit 26.5 | 30.0 | 30.0 | 34 ms | 35 ms | 40 ms |

WebKit gave the empty page the same 30 Hz callback rate. Chromium averaged 2.8% main-thread time for Sunskip and 3.1% for Wispwake. The browser counters measure submitted draws. Only device tests can establish sustained physical presentation and power use.
