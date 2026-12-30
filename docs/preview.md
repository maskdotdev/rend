# Play Wispwake and change it live

[Quickstart](../README.md) · [Game sessions](games.md#control-a-live-game) · [Headless playtesting](playtesting.md) · [Signed updates](pixels.md#try-an-update-in-wispwake)

Wispwake is a small game written in Blood. Match the five notes above the lake by tapping the two spirits. Every preview runs its own copy of the game. Your source files drive all of them.

```sh
./rend dev
```

Leave this command running. It opens a browser and, on Apple silicon, a Mac window. Choose `--target web` for the browser alone. Press Ctrl-C to stop, or run `./rend dev --stop` from another terminal. Without a game name, `dev` and `live` always mean Wispwake. For a networked game, name [Fractara's local server](games.md#debug-multiplayer) explicitly.

| Action | Controls |
| --- | --- |
| Tap teal on the left | A, left arrow, pointer or touch |
| Tap coral on the right | D, right arrow, pointer or touch |
| First tune | A D D A D |
| Pause or resume the game | P or the pause icon |
| Open or dismiss help | H or the help icon |

Each correct tap adds 100 points. A miss clears progress through the current tune and ends the streak.

## Change a rule between a press and a release

Keep one preview tab open and the players visible. In another terminal, pause their clocks, start a fresh round, tap the left spirit and press the right one.

```sh
./rend live pause
./rend live reset
./rend live step --keys left
./rend live step --keys none
./rend live step --keys primary --point 615,290
```

In [rules.blood](../examples/wispwake/src/rules.blood), change the body of `points_per_hit` and save.

```blood
fn points_per_hit() -> u32 { 250 }
```

Wait for the first terminal to report that each player accepted the new revision. Check `./rend live status`. The first tap is still worth 100. Release the pointer at the same place and save a picture.

```sh
./rend live step --point 615,290
./rend live capture
```

The score should now be **350**. Restore the rule to 100 and wait for the reload. **Reset before recording or verifying after an edit.** A run that spans two versions of the rules cannot be replayed under either one.

### What reloads

Edit [rules](../examples/wispwake/src/rules.blood), the [HUD](../examples/wispwake/src/hud.blood), [effects](../examples/wispwake/src/effects.blood), the [material](../examples/wispwake/assets/material.json), [lake](../examples/wispwake/assets/lake.png) or [atlas](../examples/wispwake/assets/atlas.png). Try `"hue": 0.8` or `"glow": 1.6`. Keep the atlas at 1024 × 512.

A bad build leaves the last working revision available. Each player tries [the new build](pixels.md#edit-a-running-game) independently. Read the diagnostic in the preview terminal and check each player's revision before comparing results. Restart the preview after a change to the controls, layout of the saved state or player itself.

## Play from a terminal

Use `./rend dev --restart --target web --paused` to start a new web session at tick zero. Add `--no-open --json` for a browser driver. Open the printed loopback address in one tab. Leave the preview running while you use these commands in another terminal.

```sh
./rend live status --json
./rend live step 4 --target web
./rend live inspect
./rend live capture
./rend live --help
```

- `status` and `inspect` report the seed, revision, input count, world hash and pause state. `pause` and `resume` control the preview clock independently of the game's P key.
- A paused `step` applies one input for 1 to 600 ticks. Coordinates use the 960 × 540 stage, with the origin at top left. Use `--keys none` to release keys.
- Commands apply to all selected players unless you choose `--target web` or `--target macos`. If several previews of the same game are running, select one with `--pid PID`. See [live controls](games.md#control-a-live-game) for branching and returning to a saved run.

## Replay offline and try a different next action

Start with the original scoring rule. The following commands reset the game, play the first two notes and save both a picture and a recording. They work with the web preview above.

```sh
run=$(mktemp -d)
./rend live reset
./rend live step --keys left
./rend live step --keys none
./rend live step --keys right
./rend live verify --out "$run"
./rend live record --save "$run/tune.wsp"
./rend replay wispwake "$run/tune.wsp"
./rend fork wispwake "$run/tune.wsp" --at 2 --keys left --policy tune --save "$run/other.wsp"
./rend replay wispwake "$run/other.wsp" --sheet "$run/other.png"
```

`verify` pauses, saves a PNG and checks the whole recording against the running revision in a fresh simulation. `record` saves the verified inputs separately. With the same rules, the last three commands also work after the preview stops. The fork changes input 2, the third tick, to play the wrong note. The tune policy takes over from there. The original recording stays intact.

The [earlier preview](milestone-2.md) paired a screenshot with a `.png.json` file containing one step and its executable. That is a different format. The [Fractara adapter](games.md#debug-multiplayer) still has its own `./rend live fractara --server replay FILE` and `fork FILE` commands for those captures.

## Set up a workstation

The launcher selects Blood 0.0.26. See [compiler setup](../README.md) to use a local copy. The session preview runs in Blood without Node.js or Bun. Blood also builds [Riftfall’s artwork](milestone-10.md#refresh-the-artwork) and runs the [Fractara multiplayer host](milestone-3.md#start-a-hunt). Use Clang 19 or newer and `wasm-ld` even for a Mac-only session, since verification uses WebAssembly. A linker in `.rend/llvm/bin/wasm-ld` also works. The browser needs WebGL 2. The Mac player needs Apple silicon and Xcode Command Line Tools.

These Clang versions were tested on x86-64 Linux with Blood 0.0.19. LLVM 19 was the first to accept an instruction that Blood writes for WebAssembly.

| Clang | `./rend test`, game tests, batches | `./tools/check` | WebAssembly |
| --- | --- | --- | --- |
| 14, 15 | No | No | No |
| 16, 17 | Yes | No | No |
| 18 | Yes | Yes | No |
| 19, 20 | Yes | Yes | Yes |

Blood uses `clang-23` if it exists, then the newest `clang-N` on `PATH`, then `clang`. It picks `wasm-ld` in a similar way. To choose others, set `BLOOD_CC` and `BLOOD_WASM_LD`. Use a matching pair, since an older linker cannot read the output of a newer Clang. Blood 0.0.26 ignores `BLOOD_CLANG`. Run `./rend tools wasm` to see and check the current choice.

```sh
# Only needed to override the automatic choice
export BLOOD_CC=clang-20 BLOOD_WASM_LD=wasm-ld-20
./rend dev
```

## Earlier preview hosts

The [original preview checks](#repeat-the-checks) exercise separate SDL and browser hosts, including the [buffer protocol](preview-protocol.md) used by the Fractara development adapter. They need Node.js, `pkg-config`, SDL 3.4 development headers and OpenGL. For faster SDL screenshots, install the optional libpng 1.6 development package. These hosts and the mobile and Windows checks below are separate from the Mac and web session opened by `./rend dev`. Use [exports](games.md#build-and-update) to play the game on other platforms.

### Add native mobile previews

Start an arm64 iOS Simulator or Android emulator first. `./tools/check-preview --live --mobile ios,android` installs and launches Rend Preview (`org.rend.preview`) on the selected virtual devices.

- **iOS** requires an Apple Silicon Mac, full Xcode, an installed iOS 17+ simulator runtime and a booted simulator. Set `REND_IOS_UDID` if several are running.
- **Android** requires an arm64 emulator on API 28+, the Android SDK with platform and build-tools 35+, the NDK, a JDK, `adb` and `zip`. Use `ANDROID_HOME`, `ANDROID_NDK_HOME` and `JAVA_HOME` as needed. Select an emulator with `ANDROID_SERIAL=emulator-5554`, substituting its actual serial. Dismiss Android's first-run fullscreen prompt before testing taps.
- Both builds use Git and CMake. The first build fetches pinned SDL 3.4.20 and WAMR 2.4.6 sources. Set `SDL_SOURCE` and `WAMR_SOURCE` to reuse local checkouts at those commits. `./tools/build-mobile ios android` builds the shells without launching them.

The apps use SDL, OpenGL ES and the WAMR interpreter. Selecting a mobile client builds one scalar Wasm module for the session. The macOS or Linux host still executes native Blood. The mobile tools select simulators and emulators only. These are development builds, with no production OTA or store distribution.

### Add the Windows app

Cross-build the development app on macOS or Linux. Use Git, CMake 3.21+, Ninja, curl and a tar that can read xz. The first build downloads a checksum-verified LLVM-MinGW toolchain and the same pinned SDL and WAMR sources as mobile. Set `LLVM_MINGW` to an existing toolchain root to reuse it. Neither Windows nor mobile adds a dependency to the default session.

```sh
./tools/build-windows
REND_WINDOWS_RUNNER=wine ./tools/check-preview --live --windows
```

The x64 app has passed under Wine 11 on macOS. Install Wine separately for this route. `REND_WINDOWS_RUNNER` accepts a single executable name or path. Omit it when the workstation can launch Windows executables directly. That path remains untested. The app needs a working OpenGL driver. It interprets the same scalar Wasm as mobile and uses the desktop window and renderer.

`./tools/build-windows arm64` builds the ARM64 variant. Either build selects its result at `.rend/windows/RendPreview.exe`. Set `REND_WINDOWS_HOST` to choose a different executable. Rebuild the app and restart after changing the host itself. Game, image, shader and material changes use the normal live path.

## Repeat the checks

```sh
./tools/check --full
./tools/check-preview
./tools/check-preview --bench
./tools/check-preview --interpreter
./tools/check-preview --live --browser chromium --evidence .rend/qa/runs
./tools/check-preview --live --browser webkit --mobile ios,android
./tools/check-preview --live --samples 30
./tools/check-preview --live --pace 30
```

The combined preview suite uses Node.js 22.15+, a C compiler and SDL3. The interpreter check also needs Git and CMake. Live checks use Playwright with its matching browser installed. They edit files in a disposable copy and start real app windows. The mobile variant also installs and drives the simulator apps. Reserve those devices for the test.

Add `--windows` to a live check to include the selected Windows build and runner. Add `--evidence DIR` to save a fresh `wispwake-*` directory containing each PNG and its verified replay. The test presses at tick 64 and checks the edited score at tick 70. It runs the copies through the offline replay command before reporting success.

Use `--samples 30` to time 30 saves of each material, shader and rule after warmup. Use `--pace 30` to measure 30 seconds of unobstructed play. It accepts 1 to 300 whole seconds and reports JSON with the rate and interval distribution of native SDL swaps, browser draws and animation callbacks. The test instruments a temporary desktop build and a Playwright page only. Other connected devices add load but have no timing probe. Keep the window visible at a constant size. These timings cannot establish when a physical panel lit up.

Install the browser driver inside this checkout with these commands.

```sh
npm install --prefix .rend/qa playwright@1.62.1
.rend/qa/node_modules/.bin/playwright install chromium webkit
```

For web alone, `node tests/live.mjs --web-only` skips the native suite. Add `--browser webkit --pace 10` for a ten-second sample. For more on the separate Targets sample and its incident recordings, see [headless playtesting](playtesting.md).
