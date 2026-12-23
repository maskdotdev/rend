# Play Wispwake and change it live

[Quickstart](../README.md) · [Frame format](preview-protocol.md) · [Headless playtesting](playtesting.md) · [Checks](verification.md)

Wispwake is a small game written in Blood. Match the five notes above the lake by tapping the two spirits. Every preview runs its own copy of the game. Your source files drive all of them.

```sh
./rend dev
```

This opens a native SDL window and a browser tab. The terminal prints a loopback URL. Use `./rend dev` again to reopen a closed window. Use `./rend dev --stop` to stop the session for this checkout.

| Action | Controls |
| --- | --- |
| Tap teal on the left | A, left arrow, pointer or touch |
| Tap coral on the right | D, right arrow, pointer or touch |
| First tune | A D D A D |
| Pause or resume | Space or the pause icon |
| Advance one tick while paused | Period |
| Open or dismiss help | H, Escape or the help icon |
| Start again | R |

Each correct tap adds 100 points. A miss clears progress through the current tune and ends the streak. With a gamepad, use the two primary face buttons and Start. The desktop input suite exercises a virtual pad.

## Change a rule between a press and a release

Start the preview and wait for the game to appear in both windows. The following commands apply to every connected client. They pause the clocks and start a new round, then hold the right spirit with pointer 17.

```sh
./rend live pause
./rend live reset
./rend live tap 1
./rend live down 615 290 --pointer 17
```

In [rules.blood](../examples/wispwake/src/rules.blood), change the body of `points_per_hit` and save.

```blood
fn points_per_hit() -> u32 { 250 }
```

Run `./rend live status`. Wait for both clients to show the new revision and no error. The first tap is still worth 100. The second spirit is still held.

```sh
./rend live up 615 290 --pointer 17 --tick 0
./rend live verify
```

Both scores should now be **350**. Verification advances one tick from a paused checkpoint. It saves a screenshot with a replay file beside it, then leaves the game paused. Change the rule back to 100 when done. Use `./rend live resume` to keep playing.

### What reloads

| Edit | What the host changes |
| --- | --- |
| [Rules](../examples/wispwake/src/rules.blood), [HUD](../examples/wispwake/src/hud.blood), [effects](../examples/wispwake/src/effects.blood) or engine Blood sources | Rebuilds the game, checks the portable module, then restores the current checkpoint in the candidate |
| [Material](../examples/wispwake/assets/material.json) | Updates the four uniforms. Try `"hue": 0.8` or `"glow": 1.6` |
| [Vertex](../engine/shaders/stage.vert) or [fragment](../engine/shaders/stage.frag) shader | Compiles and links the program on each graphics backend |
| [Lake](../examples/wispwake/assets/lake.png) or [atlas](../examples/wispwake/assets/atlas.png) | Replaces the edited texture. Keep the atlas at 1024 × 512 |
| Native platform code, browser host or development tools | Restart with `./rend dev --restart`. This opens a new session and resets game state |

A bad edit leaves the last working revision available. Read `./rend live status` for the diagnostic and save a correction. When one GPU refuses a shader after another has accepted it, Rend asks the other hosts to restore the previous revision. A failed restore is reported. Running clients may process input at different times. Pause them before a comparison that requires identical state.

A changed checkpoint schema needs a compatible reader or a clean start. Rend refuses a change that cannot restore the current game. A restart can discard the old checkpoint once the new game and its hosts agree on a schema. The current hosts implement schema 1.

## Play from a terminal

```sh
./rend dev --targets native,web --paused --json
./rend live status --json
./rend live inspect --target native --json
./rend live step 4 --target web
./rend live capture
./rend live --help
```

- `status` returns the most recent receipts, the active revision, `reloadSeq`, timing details and any edit error. A successful status query can report a rejected edit. Check `error` and the revision of **every client you need**.
- `inspect` requests a fresh frame. Use it for a running clock. `capture` saves the current pixels. `verify` also saves the inputs and executable game needed for replay.
- `--target` accepts `native`, `web`, `ios`, `android` or `all`. Web addresses all connected tabs. Separate taps in those windows affect separate worlds. A multi-client command reports each result and can partly succeed.
- `--tick N` rejects an action on a client whose tick has changed. Coordinates use the 960 × 540 stage, with the origin at top left. A semantic tap still issues a down and an up. Use separate calls to test interruption or cancellation.
- `./rend dev --targets web --no-open --paused --json` starts the service for a browser driver. Connect a tab to the returned `url`, then wait for `clients` to contain its receipt. `--no-open` leaves navigation to the caller.
- For independent live sessions use separate worktrees. For many agents starting from one failure, fork its recording as often as needed. Each fork has independent memory and no real-time clock.

## Replay offline and try a different next action

```sh
./rend live verify --json > .rend/verified.json
shot=$(node -p "require('./.rend/verified.json').frames[0].file")
./rend live replay "$shot"
./rend live fork "$shot" <<'JSON'
{"op":"inspect"}
{"op":"tap","spirit":2}
{"op":"step","ticks":8}
{"op":"rewind"}
{"op":"batch","actions":[{"op":"tap","spirit":1},{"op":"step","ticks":8}]}
JSON
```

Keep the `.png` and `.png.json` together. Either path opens the recording after the server stops, the source changes or the build cache is cleared. The sidecar contains the exact Wasm bytes, a manifest, the before and after frames, the step, and checksums. Treat recordings as project code when sharing.

A fresh worker replays the recorded tick from the original checkpoint. It checks the game state, commands, draw count and hash of the ordered draw packets. It also checks the stored screenshot checksum. Different GPUs can produce different pixels. Use screenshots to judge appearance. A single verified step cannot reconstruct events before the saved checkpoint.

The fork starts at the **after** frame. Send one JSON object per line and read one result per line. `rewind` returns to that saved frame. `reset` starts the game from the beginning. A stale `expected` tick or invalid batch leaves the prior state intact and produces a failed result. A fork is local and has no live server authority.

### Run large batches quickly

By default a batch generates and checks draw packets after every host call. For gameplay searches that need only the outcome, set `draw` to `"last"`. Each intermediate action still runs the Blood rules, including contacts, tick guards and pause requests. Rend draws the last action and returns its complete frame. A rewind at the end restores the saved frame. Older game modules without the optional `rend_step` export fall back to drawing every frame.

```sh
./rend live fork "$shot" <<'JSON'
{"op":"batch","draw":"last","actions":[{"op":"step","ticks":4},{"op":"tap","spirit":2},{"op":"step"}]}
JSON
node benchmarks/preview/fork.mjs "$shot"
```

A batch accepts 1 to 10,000 actions and returns one result. Use the default `"all"` when testing effects or looking for a malformed intermediate frame. The benchmark alternates both modes, rewinds between runs, times the entire JSON round trip and rejects any difference in final state, commands or frame hash.

## Set up a workstation

The launcher selects Blood 0.0.19. See [compiler setup](../README.md) to use a local copy. The live tools use Node.js 20+ and require a Clang with wasm32 support and `wasm-ld` even for a native-only session, since verification uses WebAssembly. Set `BLOOD_CLANG` and `BLOOD_WASM_LD` if needed. A linker in `.rend/llvm/bin/wasm-ld` also works. No JavaScript packages are required to play.

For the tested native desktop path, use Apple Silicon, Xcode Command Line Tools, `pkg-config` and SDL 3.4 with its development headers. The browser needs WebGL 2. Run `./rend dev --targets web` if only the web tools are installed. The first build takes longer. The service binds to `127.0.0.1`. Its log is in `.rend/preview/server.log`. Keep the session file private.

### Add native mobile previews

Start an arm64 iOS Simulator or Android emulator first. Choose just the targets you want. These commands install and launch Rend Preview (`org.rend.preview`) on the selected virtual devices. `--restart` replaces the existing preview.

```sh
./rend dev --restart --targets native,web,ios,android
./rend live inspect --target ios
./rend live tap 1 --target android
```

- **iOS** requires an Apple Silicon Mac, full Xcode, an installed iOS 17+ simulator runtime and a booted simulator. Set `REND_IOS_UDID` if several are running.
- **Android** requires an arm64 emulator on API 28+, the Android SDK with platform and build-tools 35+, the NDK, a JDK, `adb` and `zip`. Use `ANDROID_HOME`, `ANDROID_NDK_HOME` and `JAVA_HOME` as needed. Select an emulator with `ANDROID_SERIAL=emulator-5554`, substituting its actual serial. Dismiss Android's first-run fullscreen prompt before testing taps.
- Both builds use Git and CMake. The first build fetches pinned SDL 3.4.20 and WAMR 2.4.6 sources. Set `SDL_SOURCE` and `WAMR_SOURCE` to reuse local checkouts at those commits. `./tools/build-mobile ios android` builds the shells without launching them.

The apps use SDL, OpenGL ES and the WAMR interpreter. Selecting a mobile client builds one scalar Wasm module for the session. The desktop still executes native Blood. The mobile tools select simulators and emulators only. These are development builds, with no production OTA or store distribution.

## Repeat the checks

```sh
./tools/check --full
./tools/check-preview
./tools/check-preview --bench
./tools/check-preview --interpreter
./tools/check-preview --live --browser chromium
./tools/check-preview --live --browser webkit --mobile ios,android
./tools/check-preview --live --samples 30
```

The combined preview suite uses Node.js 22.15+, a C compiler and SDL3. The interpreter check also needs Git and CMake. Live checks use Playwright with its matching browser installed. They edit files in a disposable copy and start real app windows. The mobile variant also installs and drives the simulator apps. Reserve those devices for the test.

For a local Playwright install outside the project, run these commands in the same shell as the live checks.

```sh
npm install --prefix .rend/qa playwright
export NODE_PATH="$PWD/.rend/qa/node_modules"
.rend/qa/node_modules/.bin/playwright install chromium webkit
```

For web alone, `node tests/live.mjs --web-only` skips the native suite. For more on the separate Targets sample and its incident recordings, see [headless playtesting](playtesting.md).
