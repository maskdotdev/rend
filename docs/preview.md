# Play Foxfire and change it live

[Quickstart](../README.md) · [Game sessions](games.md#control-a-live-game) · [Headless playtesting](playtesting.md) · [Signed updates](pixels.md#try-an-update-in-foxfire)

```sh
./rend dev --target web --seed 9
```

Leave this terminal open. The fox runs on its own. Press **Space** to jump, hold for a longer leap or press again in the air. Press **Right** to dash. Stop the preview with Ctrl-C. On Apple silicon you can use `--target both` to open the Mac player too.

With no game name, `dev` and `live` select Foxfire. Use `./rend dev fractara` for offline practice or [start Fractara’s Go server locally](games.md#debug-multiplayer) for a live hunt.

## Change a jump

In [trail.blood](../examples/foxfire/src/trail.blood), change `GRAVITY` from 7 to 5 and save. Wait for the preview to accept the new revision. Try the same jump again. The fox should stay in the air longer. You can also edit [the scene](../examples/foxfire/src/scene.blood) or [the shader](../examples/foxfire/forest.frag).

A bad build leaves the last working revision available. Each player tries [the new build](pixels.md#edit-a-running-game) independently. Read the diagnostic in the preview terminal and check each player's revision with `./rend live status`. Restart the preview after a change to the controls, layout of the saved state or player itself.

Restore gravity to 7 and wait for the reload. **Reset before recording or verifying after an edit.** A run that spans two versions of the rules cannot be replayed under either one.

## Play from a terminal

Keep the tab visible. In another terminal, stop the clock, reset to the preview seed and record a jump.

```sh
run=$(mktemp -d)
./rend live pause
./rend live reset
./rend live step 20 --keys none
./rend live step 12 --keys Space
./rend live step 20 --keys none
./rend live verify --out "$run"
./rend live record --save "$run/jump.fox"
./rend live resume
```

Change the first jump input and keep the rest of the run. Compare the two jumps from the same starting point.

```sh
./rend replay foxfire "$run/jump.fox" --sheet "$run/jump.png"
./rend fork foxfire "$run/jump.fox" --at 20 --keys none --recorded --save "$run/later.fox"
./rend replay foxfire "$run/later.fox" --sheet "$run/later.png"
```

Read [live controls](games.md#control-a-live-game) for checkpoints and branches and [change one jump](pixels.md#change-one-jump) for a full run. The [Fractara adapter](games.md#debug-multiplayer) has separate commands for its server captures.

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

## Repeat the checks

```sh
./tools/check-preview
./tools/check-preview --interpreter
./tools/check-preview --live
```

The headless checks exercise the host and [frame protocol](preview-protocol.md). They need Node.js 22.16+, a C compiler, SDL 3 development headers, OpenGL and `pkg-config`. Use `--interpreter` to test scalar WebAssembly with Fractara. The interpreter also needs Git and CMake. Keep the window visible for the live checks. Use `./tools/check-preview --live --web foxfire` for just the Foxfire page. The [earlier preview measurements](milestone-2.md) describe the original hosts. Use [exports](games.md#build-and-update) for Windows and mobile.

Install the browser driver inside this checkout with these commands.

```sh
npm install --prefix .rend/qa playwright@1.62.1
.rend/qa/node_modules/.bin/playwright install chromium webkit
```

See [headless playtesting](playtesting.md) for the separate Targets fixture and its incident recordings.
