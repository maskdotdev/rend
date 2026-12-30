# Build order and acceptance tests

> The milestones below include historical targets and examples. See [the game catalog](games.md) for current projects and [the engineering plan](engineering-plan.md) for ongoing work.

For the next supported release, see the [engineering plan](engineering-plan.md). The milestones below preserve the original build order and acceptance tests.

[Plan](../README.md) · [Runtime](architecture.md) · [Verification](verification.md) · [Delivery](delivery.md) · [Evidence](blood-feasibility.md)

**[Milestone 6](milestone-6.md) builds standalone games for desktop, web and mobile.** Start with [headless playtesting](playtesting.md) or a [live preview](preview.md). The [Fractara encounter](milestone-3.md), [shared worlds](milestone-4.md) and [internal updates](milestone-5.md) have separate runners. Each stage records the checks still needed for release.

The stages below depend on evidence. Several can overlap. Estimates should follow measurements of the first working session, the toolchain, and the target devices.

The [shared game session](games.md) now covers the playable catalog. The named milestones below keep their original reproduction commands and evidence. Use `./tools/check-games --full` to exercise current projects and the same unregistered game with each renderer.

## First assignments

One integration owner publishes a tiny shared fixture first. Give every contributor the same two overlapping targets, two viewport sizes, an obstruction, six input events, and an independently written table of expected requests. Freeze the file format for that experiment. Give each agent its own working directory, build outputs, world, and port allocation. Keep one writer per shared interface revision.

| Owner | First assignment | Hand back |
| --- | --- | --- |
| Integration | Define package identity, a single step, input coordinates, event order, and a result schema. Publish examples of success, failure, and an unsupported feature. | Versioned fixture, schema checks, and the command everyone must pass |
| Blood execution | Build the same stateful rule directly and as a replaceable module. Include an ordinary UI state, buffer ownership, and a state migration. | Unchanged host, old and new package hashes, failed-load recovery, timings and differential results |
| Replay and verification | Connect the small Blood model to the actual session. Save a concrete case and find the first wrong command. | Red case, fixed case, drift handling, deterministic seek and retry results, and a deliberately broken rule that the checks catch |
| Graphics and interaction | Draw the two targets, a movable overlapping panel, text, and a stun effect. Hit-test the last presented frame. | Native and browser captures, normal and covered input checks, draw and shader cost, and a failed shader edit that preserves the old view |
| Fractara adapter | Describe the exact minimal message and asset set for one encounter. Start with synthetic data. Keep game knowledge outside Rend. | Recorded-response fixture with synthetic identities, server assertions, and a list of missing restore hooks |
| Platform and delivery | Check SDK, toolchain, and display requirements. Track licensed console access separately. Test package admission and interrupted activation. | Per-target evidence matrix, explicit blockers, module cost report, and recovery cases |

The first merge point is a headless case that both native and portable Blood can run. Only the integration owner changes its contract during that round. Parallel work should test against the same fixture, avoiding competing event formats and project generators.

### First shared fixture

Use logical screen coordinates, origin at the upper left. Start in a 390 × 844 viewport. Draw A at (80, 240) and B at (120, 240), each 80 × 80. B draws last. Pick (140, 270) inside both. Freeze the expected results below before implementing the hit test. Repeat at twice the pixel density and in a 1280 × 720 viewport, converting through the recorded viewport transform.

| Case | Event sequence | Expected observation |
| --- | --- | --- |
| Matching tap | Present both, press in the overlap, release at the same point | Exactly one request for B. Both buttons end idle. |
| Covered release | Press B, present a blocking modal over the point, release | The modal cancels the pending press. No attack. |
| Dropped frame | Press B, prepare the modal, fail to present it, release on the still-visible targets | Route against the last presented frame. With no logical cancellation or focus change, emit B once. |
| Resume | Press B, suspend, resume, release | Capture was cancelled on suspend. No attack. |
| Wrong command | Inject the targeting defect on a matching tap | Both buttons end idle. The first difference names the outgoing target field. |

Those are rules for this fixture. A game can choose different gesture policies and give them their own assertions.

## Milestones

### 0. Establish the toolchain

**Partially verified.** The compiler and test dependency are pinned. The native sample, WebAssembly comparisons, desktop interpreter, internal updates and standalone game builds run locally. Physical mobile budgets, public distribution and private console support remain open.

The [isolated Blood probe](blood-feasibility.md) covers a single pure rule. Reproduce it in a clean environment. Lock Blood, libraries, target profiles, and tools. Keep a known working compiler, track upstream defects with small reproductions, and rerun the corpus before upgrading.

- Check the compiler's support for the actual libraries, effects, generation, debugging, and target exports the session needs. Verify interop with explicit buffers, traps, missing exports, denied imports, memory limits, and failure recovery.
- Compare static Blood and interpreted Wasm with representative text, UI, 768 actors, and a burst of 64 combat events. Test both cold startup and steady state. Split game logic, memory transfers, and drawing costs.
- Start private console feasibility work immediately. Obtain the applicable access and establish whether a supported execution path exists for each target. Leave that target pending until it does.

**Exit** when a second developer can reproduce the small case and the team knows which execution path to try on each public target. If the interpreted game layer misses budget, measure batching, data layout, compilation settings, and reusable native operations. Preserve Blood game sources and retain a fully bundled route where required. Revisit a missing compiler target before investing in an unsupported export.

### 1. Make an incident runnable

**Verified for Targets.** Run `./tools/check --full` and `./tools/check-wasm --all-cursors` to repeat the checks. The game and the two rules are linked into the CLI. Portable comparison uses the same source. A packaged historical build loader comes later.

Implement the [session interface](architecture.md#choose-a-small-session-interface) without a window. Run the two-target case, apply a covering panel between press and release, disconnect and reconnect, and inject a delayed response. Record complete events and interaction geometry. Expose inspect, step, seek, explain, and retry through a versioned command protocol.

**Exit** when a second agent can open the case with no server, reproduce the planted failure, identify the first bad command, fix it, and replay it 100 times. Require the same result when seeking from every valid checkpoint. A missing event, corrupt case, or unmatched reply must fail visibly. A disconnected player must never create a real purchase or network write during playback.

### 2. See the change in the game

**Working for Wispwake.** [Run the preview](preview.md), change a rule under a held press, then save and independently replay a frame. The [milestone report](milestone-2.md) covers native macOS, Linux in an arm64 VM, Windows x64 under Wine, Chromium, WebKit, iOS Simulator and Android emulator. XCTest and Android system input exercise the mobile touch paths. Physical touchscreens, physical gamepads and Windows on a real Windows installation still need evidence.

Show the same scene on macOS and web first, then iOS and Android. Get Windows and Linux runners in parallel. Save a rule, material, image, or shader. Reload only the affected pieces. Report the revision each target actually presented. Show why an edit that cannot preserve state requires a restart.

**Exit** when a developer can edit under a paused clock, step one frame, and compare a live capture against an independent replay. Reject a bad shader, a bad rule, a migration error, an oversized buffer, and a stale action. Keep the previous valid game usable in each case. Test real touch and controllers as well as injected input.

### 3. The first playable encounter

**Working on macOS, Chromium and WebKit.** [Play the solo encounter and reproduce the checks](milestone-3.md). Each solo client has a separate disposable world. The server can start a fresh hunt or reconnect to the current one.

Build a narrow Fractara test client using real assets and protocol in the game's authorized workspace. Keep the current clients intact.

1. Start a prepared character inside a disposable world. Show the relevant map area and HUD. Exercise a single target and an overlap that requires a choice under the selected control mode.
2. Select a Phase Skitterer, throw Bolas, observe Stunned, and attack. Draw the stun with a custom shader. Compare the selected target, transmitted ID, server response, and visible result.
3. Pick up the Rift Motes. Let `q` be the actual drop. In the current fixture, `20 ≤ q ≤ 30`. Expect one kill, `q` on the ground, and zero in the bag before pickup. Expect one kill, zero on the ground, and `q` in the bag afterward.
4. Reopen Items after reconnect. Independently verify the displayed total and the stored inventory. Replay a duplicate receipt and prove the UI never credits it twice. Check the durable state separately.
5. Capture a failure, replay offline, fix it, and rerun the case. If the proposed request changes, obtain the new result from a fresh server test. Verify the old recorded reply was withheld.

Use the existing browser scenario as a behavioral reference. Its damage boost makes this an interaction and persistence check. Keep combat balance out of its conclusions. Compare equivalent player states, commands, layout at a common viewport, and server-observed results. Do not point test clients at player accounts.

One passing Fractara loot run on December 21 used a 390 × 844 browser viewport. It spent 297 seconds in setup and 37 seconds in play. This single local run motivates keeping server startup out of routine replay. Measure setup and play separately, reuse a prepared isolated world when safe, and retain clean-start integration tests. The source is the local report under `output/playtests/2026-12-21T23-16-15-249Z-loot-phone-2204e1/`.

**Reference locations.** In the independent Fractara checkout at `71180b46ed6f`, start with `docs/agents/playtesting.md`, `packages/client/tests/playtest/loot.ts`, `world.ts` and `agents.ts` alongside it, `server/internal/world/zone/checkpoint.go`, and `docs/runbooks/FRACTARA_MOBILE_OTA.md`. Recheck the game revision before integration. Rift's `docs/agents.md` and `docs/verification.md` are useful comparisons for input, hot reload, and benchmark reporting.

### 4. Test two players and alternate outcomes

**Working for settled Fractara encounters on macOS, Chromium and WebKit.** [Play both seats and change the winner](milestone-4.md). One local server hosts two real sessions. Each seat has its own inventory, credentials, commands, screen and replay. Both clients must match a restored checkpoint before the new gateway receives another move.

**Exit check** reached for this fixture. An agent can checkpoint during a live stun, give the killing blow to a different player, compare both screens and both databases, and return to the untouched original. Unsupported cuts fail closed. Arbitrary in-flight server state, frozen server time and whole-world deterministic resimulation remain open.

### 5. Exercise real package updates

**Working on the internal Wispwake channel.** [Update the installed games](milestone-5.md) on macOS and web, keep playing while content downloads, reject a broken trial and withdraw an accepted release. The checks cover Chromium and WebKit. The process termination checks use native and Chromium. A third test installation disables Wasm in its profile and refuses the game before writing a save. Public release channels remain closed.

Use two compatible shells and one deliberately incompatible shell. Test a data-only change, a rule change, and a change that needs an absent capability. Install the base game, stage a verified update, activate it, kill the process at each transition, and recover. Repeat after low storage, bad metadata, stalled downloads, a failed migration, and unavailable servers.

**Exit** when a change report explains the eligible delivery route for every target. Prove local recovery and an authorized withdrawal. Require release-profile review before permitting a real downloadable logic update. No public distribution is part of this plan.

### 6. Prove portability and reuse

**[Offline exports and measurements](milestone-6.md) are working.** Sunskip and Wispwake build for desktop, web and mobile. Their package tests run inside the downloaded game modules. The guide lists separate results for actual app launches, simulator upgrades, the optional perspective scene and the remaining device checks. Physical phones, native Windows hardware and licensed consoles still need their own evidence.

Produce actual desktop, web, and mobile game exports from a clean checkout. Run the same corpus on those artifacts and on physical devices. Add console builds as each licensed route becomes available. Build a tiny offline game with different controls and no Fractara dependencies. Check the size difference when networking, maps, and extra effects are omitted.

**Exit** per target when the game installs, updates, resumes, plays, renders the reference effects, and passes its performance and platform checks. Keep console certification as a separate status. After the 2D targets hold up, add a small perspective scene with a textured mesh, depth occlusion, and the existing 2D HUD. Verify that omitting it restores the original 2D footprint.

### 7. Build a lightweight Blood player

**[Sunskip runs on Apple silicon](milestone-7.md).** The Blood loop drives a macOS window without SDL. Both players share the packaged game, shaders, renderer and checkpoint format. The comparison measures signed download size, memory, process CPU time and swap timing on the same screen. Gamepad support and other native platforms remain with SDL.

**Exit check** requires a real jump and save transfer in both directions, identical pixels at shared sample ticks and independent replay of every measured gameplay swap. Keep the default player available for games outside this profile.

### 8. Run Sunskip below 10 MiB

**[The light player](milestone-8.md)** draws into small shared buffers with a Blood sprite renderer. A game declares its limits in `memory.json`. The exporter checks the fixed buffers, starts the interpreter and plays the game before it replaces a package. Use `--player light` on Apple silicon. Shader games keep their current renderer.

**Exit check** requires the same 303 frames as the OpenGL reference, a headless peak below 1,363,148 bytes and three independent foreground games with each active median and peak strictly below 10 MiB. Replay the saved measurements against the ZIP and current project limits with `./tools/check-light --verify DIR --live`.

### 9. Defend Emberfall with 1,000 fighters

The [Fractara siege](milestone-9.md) brings 400 guards and 600 invaders to one field. A native Mac window, a single offline HTML file and a headless agent play the same Blood game. Compare one minute of combat, take over a recorded defense and try alternate orders from a checkpoint.

**Exit check** requires 1,000 distinct living fighters at the start, the same state and pixels at the sampled ticks across macOS, Chromium and WebKit, a replayable search result, a branch under human control and a peak Mac footprint below 64 MiB. Report actual search time separately from display pacing.

The [Legions stress test](legions.md) extends that check to 10,000 fighters, a camera tour, per-fighter tracking, terrain lighting and replay seeking. Both sizes now enforce 48 MiB peak and 24 MiB settled Mac budgets. Legions also caps the signed Mac bundle and offline HTML at 1.5 MiB each.

### 10. Take a Lantern into the Fracture Point

[Fractara · Riftfall](milestone-10.md) is a standalone action roguelite. A knight fights through five chambers, chooses a boon after each of the first four and faces the Phase Lord. Shards from completed runs unlock new weapons. The Breach starts with 1,000 live attackers. Victory opens Eclipse, where the knight's shadow copies earlier moves. Last Light turns the closing seconds of a real defeat into a playable practice fork. No Fractara account, server or player inventory is involved.

**Exit check** requires a complete human-controllable run on Apple silicon and in an offline browser file. Use one Blood simulation for both and for headless agents. Reproduce a win and a loss, fork at a boon choice, compare state and pixels, and check that progression survives a restart and stays isolated from practice. Check presentation work and missed refreshes in a real window with effects on. Separate the 64 KiB game state, native physical footprint, Wasm linear memory, browser processes, installed size and download. Enforce a Mac peak under 24 MiB, at most 7 MiB of Wasm memory, and less than 1,000,000 bytes each for the Mac ZIP, offline HTML, demo and two reference rematches. Keep an uncapped measurement and report any misses.

## Proposed budgets to test

Use these initial thresholds for design reviews. The hard requirement is to budget all three dimensions of slimness. Pick an actual modest phone, reference workstation, browser version, screen resolution, and fixed scene before converting these numbers into release gates. Record device temperature, power mode, toolchain, and revision.

| Measure | Initial target | Measurement |
| --- | --- | --- |
| Warm client replay | p95 under 1 s for 30 logical seconds | 1,800 ticks, actual UI and hit testing, no display, no server. Time from the command to the JSON verdict with the process warm. |
| Repetition | 100 identical headless outcomes in under 15 s as a batch | One warm process, reset to the same checkpoint, no cached verdicts. Also run across fresh processes and job counts. |
| Small hot edit | p95 under 1 s on the local desktop, under 2 s to each attached test device over local Wi-Fi | Save to first presented matching revision. Report checks, compilation, transfer, restore, and presentation separately. Never time a no-op edit. |
| Interactive performance | 60 Hz on the chosen phone. Below 1% missed frames during a 20-minute run. | Measure actual presentation intervals, p50/p95/p99 CPU and GPU times, input latency, memory growth, energy use, and thermal state. Inspect the worst frames. |
| Power and memory | No sustained growth after warmup. Initially budget 32 MiB incremental resident memory for the empty native scene and 128 MiB for the reference encounter. | Compare equivalent builds on the same device using one defined platform memory metric. Also report graphics allocations and absolute peak memory separately. Compare energy per minute with a fixed reference build, flag regressions over 10%. |
| Distribution | At most 8 MiB compressed native shell for one architecture and 1 MiB compressed web bootstrap. Start with a separate 8 MiB compressed content allowance to play the first encounter. | Include required libraries and the boot screen in the shell. Count each byte once even if a package ships in the app. Report first playable download, installed bytes, peak update storage, and incremental patch bytes separately. |
| Interface and project size | A tiny offline game in at most 100 hand-written Blood lines using at most 10 public engine names | Include input, a sprite, an animated effect, and a restart. Review generated code and public surface growth. Require a cost and a removal test for each optional module. |

Report the time of a single cold run as well as the warm distribution. Keep sample counts, raw results, and a deliberately broken control. If a target fails, first identify the slow stage or expensive feature. Change the design or record an explicit budget decision. Never silently redefine the workload.

## Next decision after the evidence

Use the first stateful experiment to decide whether the full Blood game layer fits an interpreted portable module, which operations belong in reusable native modules, and whether development needs a faster reload path. Keep physics library, entity storage strategy, shader compiler, and definitive minimum device list open until the relevant workload exists. No general-purpose editor, new MMO backend, custom cryptography, or separate programming language is required for the first encounter.
