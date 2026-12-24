# Working on Rend

The engine and the sample game are Blood. Start with [the quickstart](README.md), [live preview](docs/preview.md) and [headless playtesting](docs/playtesting.md). Source files and commands are the authoring interface.

## Find the owner

- `engine/src/interaction.blood` owns the last presented frame, hit testing, capture, and cancellation. It knows nothing about the sample's targets or server.
- `examples/targets/src/` owns the layout, rules, commands, connection state, and deterministic digest. Keep the game free of clock, network, and file access.
- `tools/cli/src/` owns fixtures, case encoding, playback, exploration, agent requests, and command output. Keep protocol examples executable and version observable changes deliberately.
- `platform/guest/` exposes the same game to WebAssembly. `benchmarks/scene/` stresses Blood simulation and draw packet production. C and JavaScript here are measurement and interop hosts.
- `examples/wispwake/src/` owns the live game's rules, checkpoints, UI and ordered draws. `rend_frame` and `rend_step` share the same simulation. Preserve the [buffer contract](docs/preview-protocol.md).
- `examples/fractara/src/` owns the [encounter](docs/milestone-3.md) in Blood. Its local adapter in `examples/fractara/server/` owns gateway requests, numbered facts and disposable PostgreSQL worlds. Keep the generated atlas in `.rend/`. Use only the local fixture. Keep all Fractara source changes in this repository.
- `engine/shaders/` contains shared GLSL. `platform/desktop/` owns SDL, input, packet validation and GL for desktop and mobile. `platform/portable/` owns the interpreter shared by the `platform/mobile/` and `platform/windows/` shells. `platform/web/` owns the browser, Wasm adapter and WebGL 2.
- `tools/preview/` owns builds, revision delivery, control, captures, replay and forks. Keep proof files self-contained. `tests/live.mjs` makes actual source edits in its own temporary copy.
- `tools/ota/` owns the internal Wispwake publisher, installation and CLI. `platform/shell/` starts the installed games. `platform/updates/` checks signed releases, transfers files, saves progress and runs trials. Keep signing material out of installed folders, captures and commits.
- `engine/src/arcade.blood` owns the one-button loop and sprite packets. `examples/sunskip/` owns the game and its artwork. For [offline builds](docs/milestone-6.md) see `tools/export/` for packaging and verification, `platform/export/` for players, `benchmarks/export/` for measurements and `benchmarks/perspective/` for the optional scene. Keep test keys and exports under `.rend/`.
- `platform/native/src/` owns the [Blood player](docs/milestone-7.md) for one-button sprite games. Keep timing, input rules, saving and recovery in Blood. `platform/native/macos/` implements the system calls in `bridge.h`. Keep SDL out of this build and benchmark controls out of shipped apps.
- `platform/raster/` draws [light player](docs/milestone-8.md) packets in Blood. Keep the presenter in `platform/native/macos/light.m`, the fixed interpreter pool in `platform/portable/` and the package limits in `tools/export/budget.mjs`. A change to the reference pixels needs an independent rendering comparison.
- `platform/metal/` owns the Blood Metal backend and `engine/shaders/arcade.metal` owns GPU pixels. `benchmarks/micro/` owns [fixed Sunskip experiments](docs/micro.md). Use `./tools/check-micro` for terminal and search changes. Add `--metal` for GPU parity, `--pairs` for exhaustive interpreter comparisons, and `--live --evidence .rend/qa/runs` for window measurements.
- `tests/play.py` acts as a player using only the public executable. Keep expected commands independent of the implementation under test.

## Before handing off

Use `./rend blood` for the pinned compiler. The launcher serializes builds in a shared checkout. Use separate worktrees for concurrent source edits. For parallel play, run one process per world from the same release executable and give each writer its own case path.

1. Run the affected Blood tests, for example `BLOOD_NO_VERDICT_CACHE=1 ./rend blood test engine --format=compact`. Check the executed count, failures, and refusals.
2. Run `./rend test` for fast scenario feedback. For a behavior change, save a failing case or add a test that detects the old behavior, then verify the fix. Preserve historical cases. Invalid recordings must fail visibly.
3. Run `./tools/check` before integration. Use `./tools/check --full` for replay or performance changes and `./tools/check-wasm --all-cursors` for portable state, input, or ABI changes.
4. Run `./tools/check-preview` for game or host changes and `./tools/check-preview --live` for window, shader, input or reload changes. Use `--interpreter` for scalar Wasm changes. For durable proof use `--live --evidence .rend/qa/runs`. Keep mobile checks on dedicated virtual devices. A display test needs fresh receipts from each client.
5. For encounter changes, `./tools/check-fractara` runs offline and `./tools/check-fractara --live --evidence .rend/qa/runs` plays both clients in a scratch tree. Add `--duo` for the [shared encounter](docs/milestone-4.md). Require proof of the unchanged prefix, each private inventory and the original receipts on return. Verify the displayed and stored quantities against the actual drop. Keep generated fixture evidence private.
6. For installed updates run `./tools/check-ota`, then [check both games and process recovery](docs/milestone-5.md#repeat-the-checks). These tests use disposable projects. Keep the developer's `.rend/ota` intact. Distinguish a signed offer from an update a client actually confirmed.
7. For offline games, run `./tools/check-export` and add `--live --evidence .rend/qa/runs` for browsers. Check real downloads with `./rend export check GAME --version N --runs 100`. A passing module replay cannot establish a window, input or upgrade result. Use the [platform tests](docs/milestone-6.md#repeat-the-checks) on dedicated virtual devices.
8. For Apple silicon players use `./tools/check-platform`. Add `--live` for signed applications and two-way save handoff. For performance use `--benchmark --evidence .rend/qa/runs` on an unlocked Mac with the windows visible. Replay the resulting folder with `./tools/check-platform --verify DIR`.
9. Check the light player with `./tools/check-light`. To establish the foreground memory result use `./tools/check-light --live --evidence .rend/qa/runs` and replay the printed folder with `./tools/check-light --verify DIR --live`. A headless run alone cannot establish the 10 MiB result.
10. Describe what ran, what changed, and what remains unverified. A successful reproduction can contain a failed gameplay assertion. A local retry cannot establish a server outcome.
