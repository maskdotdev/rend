# From a failure to a regression

[Plan](../README.md) · [Runtime design](architecture.md) · [Blood evidence](blood-feasibility.md) · [Roadmap](roadmap.md)

**Every failure should leave something another agent can run.** The game defines what must be true. Blood searches for violations. Rend supplies real game sessions, records concrete events, and explains the first difference. Replaying an incident and checking a fix answer different questions.

## Run the checks today

For a pixel game, run `./rend test GAME` to execute its Blood tests. Use [Quiver's missed shot](pixels.md#change-one-shot) to practice recording and changing one input. The [shared checks](../tools/check-pixels) cover game tests, package discovery, worker results, recording formats, frame capture, launch arguments and art. Run `./tools/check-pixels --live` on Apple silicon with [both browsers installed](pixels.md#compare-the-players) to add real player comparisons, hot reload, signed installations and rollback. Keep the Mac window visible.

Use `./rend test` while editing, `./rend explore --seed 42 --trials 10000` to vary the play, and `./rend play` for an agent that chooses its next input based on the response. `./tools/check --full` adds uncached Blood tests, generated schedules in the VM, guarded release tests, and an external command-line player. The [playtesting guide](playtesting.md) gives exact commands and verdicts. See the [headless results](milestone-1.md) and [live preview results](milestone-2.md) for the scope of each check.

## Check an exported game

Run `./rend export check sunskip --runs 100` against a finished build. The checker reopens the downloads, verifies their receipts, runs both Blood entry points and compares checkpoints across platforms. This needs no compiler or display. A game with no scripted playthrough still gets a smoke test. The [export guide](milestone-6.md#repeat-the-checks) covers fault tests, real browser play and mobile upgrades. Keep package verdicts separate from input, frame pacing and device results.

## Check a live game

Run these focused checks from the repository root. Disabling the Blood verdict cache makes the compiler execute each selected test again.

```sh
BLOOD_NO_VERDICT_CACHE=1 ./rend blood test engine/src/verification_tests.blood --format=compact
BLOOD_NO_VERDICT_CACHE=1 ./rend blood test examples/wispwake/src/reload_model_tests.blood --format=compact
BLOOD_NO_VERDICT_CACHE=1 ./rend blood test examples/wispwake/src/ota_model_tests.blood --format=compact
BLOOD_NO_VERDICT_CACHE=1 ./rend blood test examples/fractara/src/encounter_model_tests.blood --format=compact
BLOOD_NO_VERDICT_CACHE=1 ./rend blood test examples/fractara/src/duo_model_tests.blood --format=compact
BLOOD_NO_VERDICT_CACHE=1 ./rend blood test platform/native --format=compact
BLOOD_NO_VERDICT_CACHE=1 ./rend blood test --engine vm --tag tape --seeds 0:256 --format=compact
node --test tests/preview-model.mjs
```

The [Fractara model](../examples/fractara/src/encounter_model_tests.blood) runs the Blood simulation over saved checkpoints. It can repeat earlier server messages and lose a connection. Starting beside the enemy or its drop, it explores 65,059 reachable states and 1,402,212 transitions with up to three requests and one lost link. It must find short counterexamples for four deliberately broken versions. Five property tests vary contacts, requests, snapshots and restoration. The [live encounter check](milestone-3.md#repeat-the-checks) uses the real gateway and compares rendered digits with PostgreSQL.

The [two-player model](../examples/fractara/src/duo_model_tests.blood) starts with a stunned foe and bounds each player to one attack and pickup. It exhausts 6,075 states and 71,767 transitions, including 12 stable cuts. Eight planted bugs must yield counterexamples, including a shared ledger, duplicate rewards and a leaked drop. The [schedule tests](../examples/fractara/src/duo_tests.blood) cover 32,768 orders of five events after simultaneous attacks, 400 generated sessions and a seedable tape. The [live shared-world check](milestone-4.md#repeat-the-checks) verifies real host, gateway and storage behavior beyond the bounded model.

`./tools/check --full` runs generated Blood tapes on 256 seeds per property. [Wispwake's properties](../examples/wispwake/src/frame_tests.blood) compare play with an independently maintained player model and compare the headless path with the drawn one, including damaged requests. [The paused reload model](../examples/wispwake/src/reload_model_tests.blood) exhausts 22 states and 482 transitions using Blood's `verify` package. Five deliberate errors must each yield a two-action witness. The model bounds the number of taps and checks restoration into fresh buffers for the same rules.

The [one-button player model](../platform/native/src/player_tests.blood) checks who owns a press after focus changes, hide/show and interleaved inputs. Its adapter replays the path to every observed transition through the Blood loop. Generated sessions vary timing and failures. [Play the exported game](milestone-7.md#repeat-the-checks) in simulated time, then compare it in two real windows. A finished benchmark folder is independently replayable with `./tools/check-platform --verify DIR`.

`./tools/check-preview` tests the actual host adapters and a [separate model of the coordinator](../tests/preview-model.mjs). It covers 109 reachable states and 2,196 transitions with bounded clocks, builds, refusals and client membership. It uses the real command queue with simulated devices. Three deliberately broken versions must fail. The native checks compare the exported full frame and simulation step across 4,096 contacts.

`./tools/check-preview --live` edits the rule, material, image and shader in a temporary copy. It exercises real graphics contexts, bad changes, rollback, stale actions, input and replay. The [preview guide](preview.md) describes the browser and mobile variations. When testing visual behavior, keep the default full draws. A fast batch that only draws its last action cannot detect an invalid draw in a skipped frame.

The [installed update model](../examples/wispwake/src/ota_model_tests.blood) explores 846 states and 8,588 transitions. It must catch ten planted failures, including a mixed package, losing a save and confirming a withdrawn candidate. A generated tape varies the order of play, staging, crashes and restarts. [Repeat the package checks](milestone-5.md#repeat-the-checks) to test the actual stores, interpreter, browser and recovery after process death. The model abstracts storage and uses a synthetic save migration. The installed game accepts schema 1 only.

## One bug through four lenses

Suppose a player presses the second of two overlapping targets. The UI closes normally, but the outgoing command names the first target.

| Check | What it can establish | Limit |
| --- | --- | --- |
| Blood model check | For a finite model of press, release, occlusion, and cancellation, explore the allowed transitions. Compare the implementation's observed state **and output** to the model. | The result covers the modeled states, actions, and assumptions. A real camera or server can have more states. |
| Blood property test | Generate event sequences, positions, tick offsets, and viewport sizes. Shrink a failure while preserving its identity. | Passing trials cover the samples. A generator can omit the dangerous situation. |
| Rend client replay | Rebuild the presented hit map, route the same press and release, and compare the resulting request with the recorded one. | The recording only contains the server's response to the original request. |
| Real target and server test | Exercise native input, graphics, network integration, and the resulting inventory or world state. | Device timing and server scheduling require their own measurements. |

The [two-target probe](blood-feasibility.md#why-a-blood-token-and-a-game-case-both-matter) caught a wrong command with identical final control state. It also showed why a shorter failing token can cease to be a complete test once the fault is fixed.

## Use Blood's verification tools directly

1. Model a **small protocol** independently. For a held control, use states idle, holding A, and holding B. For loot, use available, pending, committed, and recovered. Check that a duplicate receipt never increases inventory twice. For updates, interrupt each transition between staging, activating, confirming, and restoring. Avoid modeling every pixel, item, or possible MMO state together.
2. Use `verify.spec` and `explore`. A test adapter implements `Sut.reset/apply/observe` around a real session. Use `Snapshot.save/restore` for refinement. Compare the most recent emitted command with `refine_out`. Reset it each action. Omit it from state identity when it cannot affect future behavior. [Blood verification library](https://github.com/anomalyco/blood/blob/v0.0.19/pkg/verify/README.md) · [Conformance source](https://github.com/anomalyco/blood/blob/v0.0.19/pkg/verify/conform.blood)
3. Generate valid and invalid schedules with Blood's tape tests. Sweep seeds, perturb delivery order within protocol constraints, and run the same generated inputs through native and portable adapters. Let Blood shrink failures. Require coverage of the action or state being tested, such as a real release after focus loss.
4. Save the original witness, test identity, seed or replay token when one exists, observed verdict, and a **concrete event list** with an explicit end. Materialize each model action through a deterministic fixture. Preserve the same failure predicate. If the witness cannot be realized, label it a model-only finding and investigate the mismatch.
5. Promote a case to a regression only after the original concrete run fails for the expected reason and the candidate passes its independent assertion. A change in command or pixels is evidence to inspect. Never auto-approve a changed reference.

Keep Blood's verdicts intact. `Proved` applies to the explored model under its stated assumptions. `Sampled` means trials passed. `Bounded` and `Unknown` are inconclusive. `Violated` carries a counterexample. A drifted token, refused test, missing fixture, zero matching tests, or unsupported capability cannot count as a pass. Record actual executions and cache hits separately. Use `assert_proved` for proof requirements. [Testing guide](https://github.com/anomalyco/blood/blob/v0.0.19/docs/guide/testing.md)

## Three ways to run a case

| Mode | Inputs and versions | Effects and success |
| --- | --- | --- |
| **Replay** | Exact shell, game package, assets, initial state, and ordered event stream | Offline. Recreate the incident. Compare recorded outputs, state, and requests. A faithfully reproduced bug is still a bug. Report reproduction separately from the game assertion. |
| **Retry** | Frozen case plus a named candidate build | Evaluate the candidate against the intended outcome. Report the first changed field and command. Stop consuming recorded replies when their request no longer matches. A local assertion about a corrected request may pass while the server outcome stays unverified. |
| **Fork** | A matching client checkpoint and a server restore point with a shared event cursor | Start an isolated world, validate the common past, then permit new input. Return fresh replies and a new case. If the server cannot restore, report `fork_unavailable`. |

A new world seeded to resemble an incident is a **reconstruction**. Label it separately. A video is useful for human review and GPU defects. A case may include a video, but it must also have machine-readable inputs, checks, and results to qualify as runnable.

## What a case contains

Treat `.rendcase` as an immutable directory or archive with a versioned manifest. Keep executable artifacts in a separate trusted build store and refer to them by digest. A case must never grant permission to execute code it carries.

| Record | Required information |
| --- | --- |
| Identity | Format, game ID, shell build and execution path, package and asset hashes, schema versions, capabilities, platform profile, generator and compiler version when relevant |
| Starting point | Canonical game and UI state, camera, contact capture, active timers, stable ID counters, random streams, pending effects, logical time, and event cursor |
| Display | Viewport, scale, safe areas, orientation, fonts, language, device input mode, presentation markers, retained hit map or data to reconstruct it |
| Inputs | Tick, sequence, presented frame ID, coordinates, pointer ID and phase, key or controller value, focus and lifecycle events. Keep semantic intent in addition to physical events. |
| External results | Ordered sanitized message payloads, correlation IDs, relative delivery times, file or asset readiness and failures, explicitly recorded time samples |
| Checks | Expected command and effect digests, assertions, per-module state digests, presentation observations, optional screenshots and performance samples |
| Provenance | Source of the case, redaction policy, recording gaps, optional Blood witness, optional server fixture and restore cursor, branch parent |

Use a canonical encoding with deterministic field and collection order. Normalize time units and disallow unstable numeric values in authoritative fields. Use integer units where exactness matters. Compare at a fixed tick under different render rates and job counts. First guarantee repeatability for the same build and profile. Promote a cross-target guarantee only after running its corpus on each target. Floating-point behavior and hidden state can defeat simplistic rollback. [Box2D's determinism analysis](https://box2d.org/posts/2024/08/determinism/)

### Capture, rewind, and compare

- In development, keep a bounded rolling buffer. Start with 30 seconds, a checkpoint every two seconds, and a byte ceiling. Retain the nearest complete checkpoint when evicting old events. Mark event loss and refuse exact replay across a gap. Measure capture overhead with recording on and off.
- On an assertion, error, named event, or explicit report, freeze the relevant window. Store optional pre-failure frames separately. A crash may leave only the last completed chunk. Keep writes atomic and bounded.
- Seek by restoring a checkpoint and advancing without real-time waits. Test every checkpoint against replay from the beginning. Save enough state to resume pending gestures, random streams, animation, and requests. A state snapshot must describe logical values independently of memory addresses.
- Compare ordered checkpoints, then inspect the first differing interval tick by tick. A state can diverge and later reconverge, so use a cumulative event digest or a sequential scan to locate the first mismatch. Report the smallest useful field path, expected and actual values, last input, and associated effect.
- Replay in a process with no live credentials or outward side effects. Deny purchases, account writes, real network sends, location reads, and notifications. Use recorded outcomes or explicit test adapters. No external service should be contacted merely because a player opened a case.

### Production privacy

The replay contract applies even when recording is off. Keep player capture off by default until privacy review, clear consent, platform indicators, retention limits, deletion, and an access policy exist. Apply source-side allowlists before buffering. Never capture tokens, payment data, chat contents, raw text entry, or precise GPS coordinates by default. For location games, replay a synthetic local coordinate system when it preserves the invariant. If redaction changes the behavior, label the case partial or reconstruct it with synthetic data. Screen and input recording can carry additional obligations. [Apple review guidelines 2.5.14](https://developer.apple.com/app-store/review/guidelines/#software-requirements)

## A server fork that deserves the name

[The Fractara two-player test](milestone-4.md) verifies the narrower case of a settled local encounter. Its two synthetic characters retain their identities across isolated database copies. It checks both gateway views, client frames, command histories, gameplay receipts and inventory. It rejects a timed effect that has expired and does not attempt to rewind a running process.

For Fractara, coordinate a test-only restore point across the Go world's in-memory owner state, database revision, pending requests, idempotency receipts, scheduled work, random streams, connected players, and event cursors. The client and server must agree on the last acknowledged message. Test for duplicates and in-flight commands. Restore into isolated local storage with new synthetic identities. Keep real commerce, chat delivery, and accounts inaccessible.

Before exposing the fork, run an unchanged prefix through both branches and check equivalent starting observations. Reject mismatched builds or unavailable state. Then let an agent change one action. Verify the original world is unchanged. A PostgreSQL snapshot alone can miss acknowledged combat that has yet to be written. Arbitrary mid-fight restore would also require the server to capture pending work and its in-memory state.

## Agents and humans use the same game

An agent owns a player seat. Give it a versioned JSON interface with discoverable actions, stable control IDs, bounds, disabled reasons, frame ID, and last command ID. A separate trusted test driver owns pause, seek, seed, and fault injection. Keep private server state out of player observations. Simultaneous commands need distinct IDs and deterministic ordering. Reject stale input with an explanation. Never blindly repeat a timed-out irreversible command.

```text
observe → frame 421, target B visible, current action Attack
tap B   → down and up through the hit map for the presented frames
explain → selected B, request 73 named A, first difference at tick 818
retry   → request 73 now names B, recorded reply for A withheld
fork    → disposable server resolves B and a second player observes it
```

This example is illustrative. Keep machine output on standard output and diagnostics on standard error. Include schema version, run ID, package ID, step, expected and observed values, status, duration, and relative evidence paths. Distinguish assertion failure, divergence, incompatible case, incomplete recording, and infrastructure failure. Agents should be able to use a warm process or a one-shot command with identical results.

## Which checks run when

| Trigger | Fastest useful feedback | Independent follow-through |
| --- | --- | --- |
| File save | Incremental Blood check, affected tests, affected replay cases | Load validated changes in each connected target and report the presented revision |
| Rule or UI change | Pure state tests, model checks, tape trials, deterministic headless replay | Touch, keyboard, controller, viewport, text size, localization, and GPU checks |
| Protocol or state change | Decode old fixtures, seek every checkpoint, check migration and command identity | Real Go gateway, two players, reconnection, storage readback, server fork if supported |
| Package or host change | Compatibility matrix, corrupted downloads, interruption, rollback, cold boot | Clean install, upgrade, offline recovery, GPU and sustained performance on real devices |
| Release candidate | Clean uncached corpus, version and size budgets, deliberate negative controls | Target-specific testing, accessibility, store requirements, console hardware and certification evidence |

An agent's success report must include what ran, what was refused or skipped, and how to rerun the smallest failing case. A missing device leaves that target unverified.
