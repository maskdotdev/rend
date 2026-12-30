# Milestone 2 · One Blood game on seven clients

> This report includes retired examples and their original commands. See [the current game catalog](games.md) and [verification guide](verification.md) for commands to run today.

[Current preview](preview.md) · [Host protocol](preview-protocol.md) · [Verification](verification.md) · [Roadmap](roadmap.md)

**December 23, 2026.** `./rend dev` opens Wispwake in a native window and a browser tab. Each client runs the Blood game, owns its clock and reports the revision it presented. Change rules, HUD, effects, textures, materials or shaders while playing. The preview service runs on the development machine.

## The test you can repeat

Run `./tools/check-preview --live --evidence .rend/qa/runs` after [installing the browser driver](preview.md#repeat-the-checks). It edits a temporary checkout and leaves a PNG and a self-contained replay for each selected client. The default checks macOS or Linux alongside Chromium. The [other targets](preview.md#repeat-the-checks) need their own hosts. No edits to your game are needed.

1. Tap the left spirit for 100 points. Advance to tick 64 and press the right spirit with pointer 17.
2. Change the Blood rule to give 250 per hit. Require each host to acknowledge the new revision with the same paused state and held contact.
3. Release and check the score of **350**. Advance five ticks and ask for a verified frame. A fresh Wasm instance redraws tick 69 and replays the step to 70.
4. Restore the old source. Replay each saved pair from its own module and compare it with the original receipt.

All seven recordings agreed on all 32 state words, score 350, 279 draw packets, activation, command and **frame hash `4058396507`**. The hash covers logical output. It excludes GPU pixels. Builds for different platforms or CPU features may have different revision IDs. Each saved pair proves one transition. The test script reproduces the earlier edits and actions. We also repeated this edit from the terminal in the workspace’s normal macOS window and default browser. Both independently replayed the same transition.

| Client | What ran |
| --- | --- |
| macOS | Apple Silicon, SDL 3.4.20, OpenGL and a native Blood dynamic library |
| Linux | Ubuntu 24.04.5 arm64 guest, Clang and LLD 20.1.2, SDL, Xvfb and software Mesa, native Blood shared object |
| Windows | Statically linked x64 preview app under Wine 11 on macOS with OpenGL and scalar Wasm. ARM64 compiled and linked only |
| Chromium | Playwright Chromium 151, WebGL 2 and Wasm |
| WebKit | Playwright WebKit 26.5, WebGL 2 and Wasm |
| iOS | iPhone 17 Pro simulator on iOS 26.5. XCTest tapped the running app through the OS |
| Android | ARM64 API 36 emulator. Android system input tapped the running app through SDL |

The macOS, Windows and mobile clients ran together with each browser in turn. After the final clock change, we reran the live macOS and browser checks and rebuilt both mobile apps and both Windows architectures. The Linux, Wine and mobile gameplay captures predate that clock change. Linux also ran with Chromium. The Windows and mobile shells use the WAMR 2.4.6 interpreter. They get the same scalar game module as the browser in their session. The independent replay runs in a fresh Wasm instance on the workstation.

## What the checks catch

- **Broken edits.** The live checks reject invalid Blood and GLSL, a zero point reward, a different checkpoint schema, an oversized packet count, a bad material and a stale action. The previous game remains usable. A valid but dark desktop shader deliberately fails on WebGL and GLES. The test requires the browser's refusal and compares screenshots before and after rollback.
- **Presentation and input.** The 200 preview tests passed on macOS. Live checks compare pixels after real material, image and shader changes, keep the original browser canvas alive, and recover its pixels and checkpoint after WebGL context loss. They exercise resizing, overlapping help, key presses, pointer input, touch and a virtual gamepad. Synthetic clock tests cover 13 refresh rates including 59.94 and 119.88 Hz.
- **Property tests.** `./tools/check --full` passed all 282 Blood tests on macOS and Linux. The six generated properties ran with 256 seeds each. They cover pointer routing, game invariants, splitting portable sessions, draw streams, independent player expectations and equivalence of drawn and headless actions. The 276 non-tape tests also passed with release allocation guards. Separate AddressSanitizer and UndefinedBehaviorSanitizer runs passed on macOS.
- **Model checks.** Blood's [pointer model](../engine/src/verification_tests.blood) covers 3 states and 18 transitions. Its [paused reload model](https://github.com/maskdotdev/rend/blob/78d04ad1/examples/wispwake/src/reload_model_tests.blood) covers 22 states and 482 transitions. Five planted reload defects each produce a two-action witness. The [preview coordinator model](../tests/preview-model.mjs) runs the real queue against simulated clients across 109 states and 2,196 transitions. It catches three planted failures. These results apply within the models' bounds.
- **Portable replay.** `./tools/check-wasm --all-cursors` matched 27 Targets cases, 7,332 events and 7,359 restores. The Wispwake native ABI test checks `rend_step` against `rend_frame` over 4,096 contacts and rejected requests. `./tools/check-preview --interpreter` exercises the scalar interpreter in a desktop test process.

## Performance on this workstation

Apple M5 Pro, macOS 26.7.2, Node 26.15.1, Blood 0.0.19. Results are local samples. CPU timings exclude the GPU unless explicitly measuring a live session.

### Save a change

`./tools/check-preview --live --samples 30` made 3 warmup edits followed by 30 distinct edits per file. The timer starts before writing the file and ends when both macOS and Chromium report the new revision. It includes file watching, building, loading, validation and a status poll every 10 ms. Both clients were paused at an identical checkpoint.

| Changed file | Median | p95 | Slowest |
| --- | ---: | ---: | ---: |
| Material | 84 ms | 97 ms | 97 ms |
| Fragment shader | 48 ms | 50 ms | 50 ms |
| Blood scoring rule | 415 ms | 440 ms | 440 ms |

The material and shader reused the game binaries. The rule rebuilt native and Wasm. In an earlier 30-edit run, the material median was 46 ms and the rule median was 454 ms with a p95 of 493 ms. Competing builds and additional clients can take this over a second.

### Try another action

Run `node benchmarks/preview/fork.mjs FILE.png 30` on a [verified frame](preview.md). The fork opened the tick 70 recording in **65.51 ms**. The warm results include encoding, pipes, parsing, validation, running Blood and receiving the result. Each pair started with a rewind. Three warmup pairs preceded 30 timed pairs with alternating order.

| Actions per request | Draw each action, median / p95 | Draw only the last, median / p95 |
| --- | ---: | ---: |
| 10,000 single ticks | 125.80 / 127.93 ms | 2.84 / 4.59 ms |
| 5,000 alternating taps interleaved with 5,000 eight-tick steps | 193.58 / 194.92 ms | 4.79 / 5.85 ms |

Every reply matched the first full draw, including all 32 state words, activation, command and draw hash. The default draws each action. Use `"draw":"last"` to search for gameplay failures, then repeat interesting paths with all draws. Skipping a draw also skips that frame's visual checks.

### Watch a minute of play

With both clients running on a 120 Hz Mac display, `./tools/check-preview --live --samples 30 --pace 65` measured **59.98 native swaps/s and 60 browser draws/s**. The test starts in a temporary copy, discards a second of warmup and records the clocks independently. The native recording includes the time to start and stop the browser probe, so the two series have slightly different lengths.

| Source | Count | Rate | Median interval | p95 | p99 | Longest |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| macOS, 2304 × 1296, swap returns | 3,902 | 59.98/s | 16.66 ms | 17.93 ms | 18.18 ms | 33.58 ms |
| Chromium, 960 × 540, SwiftShader, WebGL draws | 3,900 | 60/s | 16.7 ms | 16.9 ms | 18.5 ms | 20 ms |
| Chromium animation callbacks | 7,799 | 119.99/s | 8.3 ms | 9.7 ms | 10.3 ms | 16.7 ms |

The longest native interval took about two ticks. A previous 65-second sample had a maximum of 18.76 ms. Treat these as observations from individual runs.

An earlier build could alternate between roughly 8 and 25 ms on the Mac. We varied the start time by 0, 2, 4 and 6 ms, four times each. The p95 swap interval across these trials went from 24.84 ms to 18.21 ms when the native window left half a tick after its previous swap before waking for the next one. This adjustment only applies to macOS display modes reporting 119 to 121 Hz. A backlog of two or more ticks runs immediately. Input and commands still wake the window independently.

We then injected mouse motion every 4 ms in a scratch build. Early wakeups could still produce short and long frames. Making the clock check the same deadline after each wakeup reduced the p99 interval from 25.36 to 18.79 ms across 16 starts per version. Synthetic tests cover changed and missing display modes, the nanosecond before the deadline, a late swap and clock wrap. Physical tests used one Mac display.

In a separate Playwright WebKit run on the Apple GPU, the page received **30 callbacks/s** and drew **30 frames/s**. Simulation still advanced at 60 ticks/s. These signals measure swap returns, draw submissions and browser callbacks. Actual panel timing requires a separate measurement.

In a separate minute of play the native process used 112.2 to 112.6 MiB of resident memory at five-second samples, including SDL, GL and game resources. This short run cannot establish a long-term memory bound.

### Produce a frame without a GPU

`./tools/check-preview --bench` compared 2,281 release frames and their packets. The checksum was `a695e873a935da1c` on both paths. Five alternating rounds each used 50 warmup and 21 timed passes. The table reports median CPU time per frame across whole passes, including adapter validation.

| Phase | Frames per pass | Native | Wasm on Node |
| --- | ---: | ---: | ---: |
| Idle | 600 | 2.079 µs | 3.144 µs |
| Play | 1,080 | 2.215 µs | 3.347 µs |
| Help | 601 | 3.348 µs | 5.543 µs |

The bounded canvas removed one 49,160-byte allocation per frame. The earlier play medians were 2.450 µs native and 4.637 µs on Node. The final run measured zero native `malloc` calls per frame and zero Wasm memory growth. That covers game and adapter work only.

The tradeoff is stack space. In a separate diagnostic, filling the stack with a known pattern and checking the touched region gave about 54 KB on a native release thread, up from 5 KB. Wasm used about 50 KB of its 1 MiB linear stack. Other workloads can use more. WAMR also has a separate 256 KiB execution stack. `./tools/check-preview --interpreter` passed 5,677 checks on this Mac and averaged 29.2 µs across 641 scalar WAMR frames. Measure again on the target device.

### Development footprint

The browser files totaled 51,843 bytes, shared shader sources 7,319 bytes and Wispwake assets 2,197,081 bytes. The lake accounts for 2,181,288 bytes. A local development build produced a 368,595-byte native macOS game library and a 62,725-byte Wasm module. Game modules transfer separately from the assets.

The iOS simulator executable was 1,424,224 bytes, the Android development APK 2,212,375 bytes and the Windows x64 executable 2,468,864 bytes. These measure different package formats. Shipping build sizes and installed sizes remain open.

## Scope still open

These are development hosts. Shipping exports, signed OTA releases, console access and the first Fractara encounter remain separate work. The offline fork can try another input locally. A different server outcome needs a world the server can restore. Test on a Windows installation, physical touchscreens and a physical controller before claiming hardware coverage. The phone power, memory, GPU, thermal and store-size budgets still need device measurements. No existing Fractara or Rift client was changed.
