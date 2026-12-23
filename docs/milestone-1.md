# Playtest and replay results

[Quickstart](../README.md) · [Playtesting guide](playtesting.md) · [Milestones](roadmap.md)

**The two-target game meets the headless replay milestone.** A second agent used a captured incident in a separate checkout, traced the wrong request to the game rule, edited the Blood source, and verified the fix 100 times offline. The faulty rule remained available for reproduction. The two builds agreed on which event was wrong.

This report covers revision `d49be35` on December 23, 2026 UTC. The reference machine was an Apple M5 Pro with 48 GB of memory and macOS 26.7.2, running Blood 0.0.19, Apple Clang 21, LLD 24, and Node 26.15.1. These are desktop measurements from one machine with other workloads active. Power mode, clock rate, and temperature were uncontrolled.

## Playtesting speed

The long fixture covers 30 logical seconds at 60 ticks per second. It includes 2,400 events and 240 emitted commands, along with held contacts, occlusion, dropped frames, reconnects, and delayed replies. The game advances on input. It never sleeps to match wall time.

| Work measured by an external Python agent | Samples | Median | p95 |
| --- | ---: | ---: | ---: |
| Observe, choose an enabled target, tap, receive the command, and send its reply | 1,000 | 0.090 ms | 0.217 ms |
| Replay the resident 30-second case once | 100 | 0.401 ms | 0.492 ms |
| Replay that same case 100 times in one request | 20 | 24.138 ms | 26.149 ms |
| Launch the release binary, read the file, and replay once | 20 | 9.118 ms | 9.873 ms |

The resident case took 3.463 ms to open. Warm timings run from sending the request through parsing the JSON verdict. Each repeat starts with fresh logical game state. The slowest warm batch took 27.341 ms. The checks enforce the [initial budgets](roadmap.md#proposed-budgets-to-test) of under one second at p95 for a warm replay and under 15 seconds for a batch of 100. [Agent timings](../benchmarks/results/m1-macos-arm64/agent.json)

**Searching for new failures** took 632.746 ms for one release process to try 1,000,000 seeds starting at 42, including launch and result parsing. That covered 22,847,604 events and 2,020,903 commands. Each trial consists of two to five gestures. The timing excludes model inference, rendering, real networks, and compilation. The trials check command targets against independent expectations. The million seeds are sampled evidence.

**Allocation cost** fell from 101 to 2 allocations for a 100-replay batch. Ten paired runs before and after buffer reuse gave median times of 17.36 and 17.32 ms. The improvement is in allocation count. A separate [in-process benchmark](../benchmarks/results/m1-macos-arm64/replay.json) records all 30 single-run times and separates capture, encoding, and decoding. The 597,215-byte case took 2.329 ms to decode. Its batch allocated 76,912 bytes cumulatively. Measure resident memory separately on the target device.

## What the checks caught

| Change made in an isolated checkout | First failing seed | Events through failure | Events after reduction |
| --- | ---: | ---: | ---: |
| Accept a touch while suspended | 0 | 20 | 5 |
| Keep the held press while a modal appears and disappears | 1 | 14 | 7 |
| Allow a second pointer to steal a held press | 4 | 23 | 4 |

Each defect issued an unexpected command. Each seed regenerated the same case byte for byte. The public CLI reproduced each smaller case 100 times. With the original guards in place, the same 4,096-seed search passed. A separate build that refused late replies returned `bad_reply` for seed 2 at event 42. Its suggested one-trial rerun gave the same error.

The [Blood model check](../engine/src/verification_tests.blood) explores three held-control states and 18 transitions. It checks the emitted command as well as the state. A deliberately incorrect implementation produced a two-action witness, press B and release B. The [checked-in case](../examples/targets/cases/wrong-target.rendcase) also includes the initial frame and connection events. Its first wrong command is event 3. This shows how a small model and a runnable game case complement each other.

## Reproduce the checks

```sh
./tools/check --full
./tools/check-wasm --all-cursors
./tools/compare-scene
```

To repeat the separate sanitizer runs, use the native test selection.

```sh
BLOOD_NO_VERDICT_CACHE=1 ./rend blood test --release --asan --skip-tag tape --format=compact
BLOOD_NO_VERDICT_CACHE=1 ./rend blood test --release --ubsan --skip-tag tape --format=compact
```

- **Native and VM checks** completed in 40.5 s for `./tools/check --full` with a populated build cache and Blood verdict caching disabled. All 227 workspace tests, 10 scenarios, 3 VM properties with 256 seeds each, 224 guarded release tests, and 16 external checks passed. The suites overlap. All 224 native tests also passed in separate release runs under AddressSanitizer and UndefinedBehaviorSanitizer. The external checks include concurrent agents, refused inputs, corrupted files, and a 65,536-event history.
- **Portable checks** compared 27 cases with 7,332 events. A fresh restore at every cursor matched the native reference, including 2,190 positions with a held control and 4,005 with a pending reply. The loader rejected incomplete or disallowed modules. The guest rejected 20 malformed batches and accepted a valid batch afterward. [Portable results](../benchmarks/results/m1-macos-arm64/portable.txt)
- **Interpreter checks** compared static Blood with WAMR 2.4.6 in interpreter mode, with JIT and AOT off. Native and portable outputs matched after 1, 30, and 1,800 ticks and on six malformed requests. The workload simulates 768 actors and 64 combat events per tick, with a numeric HUD. One warm 30-tick batch producing final-frame draw packets took a median 0.080 ms natively and 2.090 ms interpreted including buffer copies. These calls include world setup, simulation, and the final digest. There is no GPU, display, font shaping, or physical touch path in this benchmark. [Cold and warm results](../benchmarks/results/m1-macos-arm64/scene.txt)

For WebAssembly use Node 20+, a wasm32-capable Clang, and `wasm-ld`. Put the tools on PATH or set `BLOOD_CLANG` and `BLOOD_WASM_LD` for the portable commands. The build also checks `.rend/llvm/bin/wasm-ld` when a linker is absent from PATH. The interpreter benchmark needs Git, CMake, a native C compiler, and the pinned WAMR checkout. It fetches that checkout into `.rend/scene/` on the first run unless `WAMR_SOURCE` points to an existing checkout at the pinned commit.

## What remains open

The development CLI measured 782,001 bytes. The standalone Targets module was 13,575 bytes and the scene module was 16,364 bytes. These sizes exclude any packaged shell, assets, distribution overhead, and interpreter. Shipping size, device memory, energy, and frame budgets remain open.

The evidence supports fast native playtesting and continued experiments with a portable game layer. The interpreter's relative cost varies with the workload. Choose an execution path per target after measuring the rendered scene and a real device. The next [acceptance test](roadmap.md#2-see-the-change-in-the-game) is a visible, reloadable game with native and web presentation. A server fork, Fractara integration, OTA activation, and platform certification remain future work.
