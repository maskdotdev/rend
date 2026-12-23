# Working on Rend

The engine and the sample game are Blood. Start with [the quickstart](README.md) and [playtesting guide](docs/playtesting.md). Source files and commands are the authoring interface.

## Find the owner

- `engine/src/interaction.blood` owns the last presented frame, hit testing, capture, and cancellation. It knows nothing about the sample's targets or server.
- `examples/targets/src/` owns the layout, rules, commands, connection state, and deterministic digest. Keep the game free of clock, network, and file access.
- `tools/cli/src/` owns fixtures, case encoding, playback, exploration, agent requests, and command output. Keep protocol examples executable and version observable changes deliberately.
- `platform/guest/` exposes the same game to WebAssembly. `benchmarks/scene/` stresses Blood simulation and draw packet production. C and JavaScript here are measurement and interop hosts.
- `tests/play.py` acts as a player using only the public executable. Keep expected commands independent of the implementation under test.

## Before handing off

Use `./rend blood` for the pinned compiler. The launcher serializes builds in a shared checkout. Use separate worktrees for concurrent source edits. For parallel play, run one process per world from the same release executable and give each writer its own case path.

1. Run the affected Blood tests, for example `BLOOD_NO_VERDICT_CACHE=1 ./rend blood test engine --format=compact`. Check the executed count, failures, and refusals.
2. Run `./rend test` for fast scenario feedback. For a behavior change, save a failing case or add a test that detects the old behavior, then verify the fix. Preserve historical cases. Invalid recordings must fail visibly.
3. Run `./tools/check` before integration. Use `./tools/check --full` for replay or performance changes and `./tools/check-wasm --all-cursors` for portable state, input, or ABI changes.
4. Describe what ran, what changed, and what remains unverified. A successful reproduction can contain a failed gameplay assertion. A local retry cannot establish a server outcome.
