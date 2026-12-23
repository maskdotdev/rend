# What the Blood experiment established

[Plan](../README.md) · [Runtime design](architecture.md) · [Replay](verification.md) · [Delivery](delivery.md) · [Roadmap](roadmap.md)

**Recommendation.** Start with a native Blood host and one Blood game source. Test both a linked game and a replaceable WebAssembly build of that source. Use Blood's verification tools to find failures and Rend's session to preserve them as playable regressions. Keep the portable execution path provisional until it handles real state, UI, and the frame budget on a modest phone.

These are local observations from December 23, 2026. The experiment used a synthetic two-button control, no Fractara code or player data, and no network update. The commands on this page were run with Blood. This page records the early probe. The [working CLI](playtesting.md) and [milestone report](milestone-1.md) now cover a stateful sample and larger workloads.

## Why a Blood token and a game case both matter

One pointer can be idle, holding A, or holding B. The actions are wait, press A, press B, cancel, release over A, and release over B. A press replaces the held target. Releasing clears it. Only a matching release should emit a command.

| Check | Result |
| --- | --- |
| Exact model and implementation | Blood explored three states and 18 edges. `refine_out` checked the implementation's next state and emitted command. A deliberately wrong output produced `ConformOutput` with the two actions press B, release B. |
| Generated inputs | The correct rule passed 256 seeds of 32 actions. In a separate broken build, the first failing seed was 0. Blood shrank nine draws to two, `[2, 5]`. |
| Token replay | Both the original and the reduced token reproduced the broken rule's wrong command. Against the fix, both returned `Drift` and exit code 2. The test continued past the old failure and asked for another draw. The saved witness ended there. |
| Explicit regression | The same finite two-action test failed on the broken build and passed on the fix in both Blood's VM and native tests. Both implementations returned to idle. Only the emitted target distinguished them. |

The model's negative control changes the observed output inside the test adapter. The broken build instead changes the actual transition from `return held * 256` to `return 256` on a matching release. These check different failure paths. The fixture packs held state into the low byte and command into the next byte.

```blood
test "concrete B press and release emits B" {
    let held = transition(0, 2)
    assert held == 2
    let out = transition(held, 5)
    assert out % 256 == 0
    assert out / 256 == 2
}
```

Keep the Blood token for investigation. Also freeze the event list, the end of the case, and the intended outcome. This lets a future build pass for a concrete reason. A real Rend case adds frame identity, geometry, input, external events, and the actual outgoing request.

### Reproduction commands

Run these in the experiment's `case` package with its locked test dependency. Use the mutated `fault` package for the failing token.

```sh
blood pkg fetch
blood check
BLOOD_NO_VERDICT_CACHE=1 blood test --json
blood test --engine native --release -k 'all state' --json
blood test --engine vm -k 'generated input' --seeds 0:256 --json
blood test --engine vm --replay 'bt1_49_probe.generated input sequences respect targeting_0_2_5' --json
```

The uncached automatic run executed and passed all four tests. Forcing the entire suite onto the VM refused the model test. Forcing native execution refused the tape test. Run the intended test using a supported engine and inspect the JSON counts. Blood's test VM and the WebAssembly runtime used to ship a game serve different purposes. [Testing guide](https://github.com/anomalyco/blood/blob/v0.0.19/docs/guide/testing.md) · [Verification library](https://github.com/anomalyco/blood/blob/v0.0.19/pkg/verify/README.md)

## Can the game change inside a fixed host?

**Yes, for this rule.** A native Blood program on Apple silicon staged a second module through a small C binding to the WebAssembly Micro Runtime. It kept the current module active through an invalid file and a loadable rule that failed a known command assertion. It then accepted a third rule with a new behavior. A second press on B now cancels the hold. The old behavior kept B held. The new instance passed 100 checks each for release and cancellation.

The host kept one explicit 32-bit held ID across the change. The assertion was specific to this fixture. Real updates still need compatibility checks, authentication, bounded execution, save migration, crash recovery, and the distribution decision in the [delivery plan](delivery.md). No generic loader can tell whether a new game rule is correct by inspecting its bytes.

A separate C comparison harness linked native Blood and loaded good, faulty, then good modules into the same process. It checked every transition against an independent table. The respective scores were 18/18, 17/18, and 18/18. Releasing the saved B press emitted B, A, then B. The browser test used the same table and modules.

| Target | Actual evidence | Still open |
| --- | --- | --- |
| macOS arm64 | Native Blood host, standalone native rule and interpreted modules ran | A windowed or signed game, graphics, audio, lifecycle and frame cost |
| Browser | Chromium 151 and WebKit 26.5 passed the module checks offline. Node 26 also passed. | Browser shell, mobile browsers, live input and graphics |
| iOS arm64 | The comparison program ran in iOS Simulator 26.5. The device version linked against SDK 27.2 with a 17.0 minimum. | Installing an app, running on physical devices and platform review |
| Android arm64 | The comparison program ran in an API 36 emulator using native code built for API 28 | App bundle, physical devices, graphics and platform review |
| Linux and Windows x64 | Emitted IR for a smoke entry, then compiled 31 ELF and 31 COFF objects with Clang. Some target triples were normalized with warnings. | Linking, running, packaging and device tests on both systems |
| Xbox, PS4, Switch | No console build tested | Vendor-specific feasibility, tools, hardware and approval |

The working release module was **2,461 bytes** and imported no host functions. Its WebAssembly memory initially exposed **1,114,112 bytes** in Node. Neither figure measures a process's resident memory. Account separately for each module instance, overlap during updates, decoded assets, graphics memory, and the host.

## How fast was a real edit?

Three warmups and 30 timed edits per configuration on the same Mac. Rotate the order, keep separate workspaces and a stable output path per configuration, change the returned revision each time, then execute every output to check it. All 165 builds returned the requested revision. Invalid edits were rejected on both direct development paths.

| Local edit path | Median | p95 |
| --- | ---: | ---: |
| Wasm development build | 170 ms | 243 ms |
| Separate check, then Wasm development build | 172 ms | 235 ms |
| Separate check, then frozen Wasm development build | 857 ms | 1,104 ms |
| Native macOS development library | 178 ms | 242 ms |
| Wasm release build | 194 ms | 273 ms |

Use the ordinary incremental build for local preview. Keep frozen checks for reproducibility work. In an earlier run the frozen development path reached 2.39 s at p95. Load on the machine varied. The paired comparison above is more useful than any single timing. It measures compiler commands for a tiny changed function, excluding the watcher, module verification, network transfer, state restore, and first visible frame. The [full hot reload budget](roadmap.md#proposed-budgets-to-test) remains unproven.

## Toolchain and next checks

- Apple M5 Pro, macOS 26.7.2, Xcode 27.2, NDK 29.0.14206865, LLVM 24 development tools for WebAssembly. Blood reported `0.0.19 (#54f5e63e, store vintage #c0ae8ad1)`. The `verify` package lock pinned `2d107f137191b2c89b36998034017627a48fbf34`. [Blood](https://blood-lang.org/) calls the language early pre-alpha. Keep a known working toolchain and regression corpus.
- [WAMR 2.4.6](https://github.com/wasm-micro-runtime/wasm-micro-runtime/releases/tag/WAMR-2.4.6), fast interpreter enabled, JIT, AOT, WASI, built-in libc, and SIMD disabled. Larger game modules must respect the selected feature profile. The [Blood FFI guide](https://github.com/anomalyco/blood/blob/v0.0.19/docs/guide/ffi.md) describes exports, buffers, WebAssembly flags, and separate native reload images. The timings used `--emit cdylib`.
- Next, move from a scalar to a bounded event buffer, state checkpoint, and UI result. Test stale frames, interrupted gestures, malformed responses, memory growth, and restore under a changed schema. Compare the native and portable versions with the same game workload. Keep the SDK and store questions separate from this technical test.
