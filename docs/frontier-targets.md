# Rend engineering targets

**Build a small persistent Fractara world in Blood.** Two players hunt a Phase Skitterer, collect the drop, craft an item, trade it and cross into another region. Stop the server during the trade. After reconnecting, both players see the same owner. Replay the match offline, change one decision and explain the first difference. Change one room, update a phone, interrupt the download and play again with progress intact.

**The finish line is one build that does all of this.** Get 100 players into a shared encounter. Keep the first playable download under 2 MB, cold start under two seconds and a busy scene smooth on the oldest supported phones. Compare 1,000 runs within a second of an edit. Then give a different game the same capabilities without adding game-specific branches to Rend.

[Parallel work](#what-can-start-now) · [Simulation](#simulation-and-iteration) · [Devices](#devices-and-rendering) · [Bytes](#downloads-storage-and-updates) · [Online play](#online-play-and-recovery) · [Release proof](#how-we-decide)

## What can start now

As of December 31, 2026, `main` at `f1f93419` includes [2–16 player rooms](rooms.md), browser and Mac clients, network simulation, replay and forks. Orchard and Arena are test fixtures. [Fractara's two-player hunt](milestone-4.md) still uses a disposable Go server and PostgreSQL. Keep that fixture as an independent reference. Build the Blood version locally alongside it, with synthetic players and local artwork.

| Milestone | What must work together before moving on |
|---|---|
| **1 · Trust the numbers** | Catch a false pass in each of duration, state, size and pacing. Publish a reproducible baseline for Lantern, Riftfall, Orchard and the Fractara hunt, with every missing device named. |
| **2 · Finish one hunt** | Two Blood clients, one Blood authority and a durable store. Hunt, loot, trade, restart, rejoin, replay and fork. Repeat with 16 players on impaired connections. |
| **3 · Cross a border** | A phone and browser travel between two regions, keep their items through a server handoff and recover from a failed content update. Meet the phone, storage and patch budgets together. |
| **4 · Hold the world open** | Run the 100-player encounter and the 1,000-player world test below. Rehearse an upgrade and rollback while people play. Reproduce the core workflow in a second game. |

### First assignments

These are independent starting points. Each row owns its changes and supplies evidence to the named milestone. If staffing is limited, start measurement, simulation, phone testing and persistence alongside networking first. Phone access and crash recovery are the longest dependencies.

| Owner and starting area | First deliverable while networking continues | First integration |
|---|---|---|
| **Measurement** · [room reports](../tools/room/src/report.blood), [release proof](../tools/kiln/measure/src/proof_command.blood) | Reproduce the duration error below, fix the denominator and plant false passes. Keep the existing limits. | 1, before accepting new speed or bandwidth claims |
| **Simulation** · [build](../tools/kiln/build/src/build.blood), [watch](../tools/kiln/play/src/watch.blood), [workers](../tools/pixels/worker/) | Time every part of an unseen rules edit. Publish 30 paired comparisons and a cached control. | 1, then run the same experiment on the hunt |
| **Devices** · [pace](games.md#measure-how-smoothly-it-runs), [Swarm](../benchmarks/swarm/), [Voyage](../benchmarks/voyage/) | Select physical devices, record offline launch, thermal, input, energy and frame traces. Start with Lantern and Riftfall. | 1 for baseline, 3 for the online route |
| **Assets** · [portable export](../tools/kiln/export/src/export_portable.blood), [streaming](../platform/pieces/) | Compare current PNG backdrops with on-demand compressed decoding. Measure the full package, first frame, peak memory and visual agreement. | 3 with map streaming and updates |
| **Persistence** · [room orders](rooms.md#write-a-room), [saves](save-trial.md) | Write a trade, inventory and reward test against a disposable store. Kill the writer around each commit. Drive it with recorded orders before any socket is needed. | 2 through the same order interface |
| **Delivery** · [installer](../tools/kiln/deliver/src/installation.blood), [recorder](recorder.md) | Use a private fixture to change one room, interrupt staging and recover the previous save. Reproduce a crash without collecting private text. | 3 with the same release on two devices |
| **Game and tools** · [Fractara](../examples/fractara/), [Studio](../studio/README.md) | Freeze a hunt with expected outcomes and make it playable offline. Run the authoring exercise below on a separate small game. | 2 with the authority, 4 with an independent developer |
| **Networking** · [rooms](../packages/rooms/), [transports](../platform/net/) | Maintain the 16-seat reference, measure failover, bring up phone clients and expose connection evidence to the game. | 2 with storage, 3 with phones, 4 with world handoff |

**Agree on four things at the start.** The game owns the actions, visibility and expected inventory. Networking owns how a seat joins and resumes. Persistence owns an order ID, its durable result and how to look it up after a timeout. Measurement owns the build ID, tick range, clock and byte counts in every report. Freeze a small example of each before splitting work. Change one shared session interface at a time. Use separate checkouts and serialize timed runs on the same host.

### First review

Bring four results to the first review, even when they fail.

1. **Measurement** shows a rejected short match, a changed state hash, one byte over budget and a 101 ms stall hidden by an otherwise fast average. Restore the correct inputs and show all four checks pass.
2. **Simulation** names the slowest stage between saving a rule and seeing results. Show which seeds changed and replay one loss that became a win.
3. **Devices and assets** bring one cold-start trace, one full frame trace and a byte breakdown from the same build. Record any unavailable phone as blocked with a named owner.
4. **Game, persistence and networking** play a recorded trade through the store twice. A dropped acknowledgment must still leave exactly one item, one owner and one receipt.

Start with these existing commands on a prepared checkout. Run the slow suites separately. They cover parts of the plan. New checks are needed for the end-to-end budgets.

```sh
./rend playtest riftfall --policy duelist --seed 1 --trials 1000 --jobs 8
./rend playtest grand_siege --policy defend --seed 1 --trials 4 --jobs 4
./rend replay riftfall tests/riftfall/cases/46-loss.rfr
./rend devices riftfall --on native,interpreter --ticks 10000 --draw 0,1,10
./rend blood test packages/rooms packages/net
./tools/checks/run rooms
```

For the local Go comparison use [the duo check](../AGENTS.md#before-handing-off). For the remaining tests use [the live transport lab](rooms.md#how-it-is-kept), [packaged downloads](games.md#build-and-update) and [physical device receipts](games.md#prove-it-on-real-devices). Never attach the replay or fault runner to a live economy.

## What the last measurements tell us

These local M5 Pro observations guide the first experiments. They came from `4dad21bb` and the room work at `60bafa76`. Background work was active. Repeat them on the pinned candidate before declaring a pass.

| Observed | Implication |
|---|---|
| 1,000 Riftfall Duelist runs took 205 ms median inside eight workers. Five new Rush edits took 3.15–3.53 s from save to report. Returning to cached rules took 0.32 s. | Measure detection, staging, compilation, linking, play and comparison separately. The policies differ. Compare each with itself. |
| Four simultaneous Grand Siege defenses took 1.92 s median. Each ran 3,600 ticks with 100,000 fighter slots. | Preserve this workload. Count independent worlds, active fighters and waiting slots separately. |
| Riftfall was 869,078 bytes on web, 879,814 in a Mac ZIP and 4,580,218 in an Android APK. Artwork took 3,415,164 of the APK bytes. | Start with artwork. The Android player and packaging already fit the 700,000-byte cap. |
| Orchard ran 30 minutes of simulated play in 24 seconds. The command peaked at 896 MiB including verification. | Measure the server, bots, retained observations and verification separately before multiplying rooms. |
| [Earlier update trial](platform-baseline.md#what-an-update-transfers) transferred 871,939 bytes on web for one changed room. [Earlier Metal tests](../benchmarks/particles/README.md) reduced GPU work while physical refresh misses could rise. | Count actual transfers and displayed frames. Faster components alone cannot pass. |

### First regression to catch

Orchard ends after [108,000 ticks](../tests/games/orchard/room/src/orchard.blood). A 1,800-second and a 3,600-second request produced **identical 988,197-byte recordings**. Replay confirmed 1,800 seconds. The [simulator](../tools/room/src/play.blood) passed requested seconds to the rate calculation, so the reported hourly rate fell from 1.976 to 0.988 MB and reported bandwidth halved.

Run from the repository root. An uncorrected build can report success for both commands. After the fix, keep the short-run report even if the duration check exits unsuccessfully.

```sh
mkdir -p .rend/qa
run=$(mktemp -d .rend/qa/duration.XXXXXX)
./rend room tests/games/orchard --players 16 --seconds 1800 --delay 150 --loss 5 --save "$run/half.rpc" --json
./rend room tests/games/orchard --players 16 --seconds 3600 --delay 150 --loss 5 --save "$run/hour.rpc" --json
./rend replay tests/games/orchard "$run/hour.rpc"
cmp "$run/half.rpc" "$run/hour.rpc"
```

Require requested duration, active ticks, tick rate, measured transport interval and stop reason separately. Derive recording rate from verified active play and network rates from the corresponding active wire interval. A short run cannot prove an hour. Keep partial recordings visible after a crash. Repeat at 60, 65 and 120 seconds to expose snapshot overhead. Remove the correction in [the independent check](../tools/checks/src/rooms.blood) and require a failure. Repeat with a real socket and a server restart.

## Simulation and iteration

Use frozen workloads on an M5 Pro and a named Linux x64 reference host, eight workers unless specified. Pin the starting inventory, policy and seeds. Record throughput and total CPU cost separately. These are proposed targets. A p95 limit means at least 95% of samples must meet it. Apply the same rule at 99% for p99.

| Target | Proof |
|---|---|
| **Under 1 s p95 from save to 1,000 compared outcomes** on each host. Cached return under 350 ms p95. | In an isolated copy change Riftfall's starting health to 30 previously unbuilt values. Use Rush, seeds 1–1,000 and [watch mode](pixels.md#see-what-an-edit-changed). Start at the file replacement and stop when the complete report is readable. Match each row to an independent run. Report first build separately. |
| **1,000 Duelist campaigns in ≤250 ms median**, ≤0.5 µs CPU per input. **Four Grand Siege defenses in ≤2 s median** with four workers. | Ten batches per machine after one warmup. Check all outcomes and hashes against one worker. For siege require 14,400 world ticks. Report p99 tick and peak memory. Run unmodified historical tapes. |
| **Exact replay** over 10,000 ticks per target and **p95 ≤100 ms** to restore and branch a minute-long recording in a warm worker. | Compare world and session bits across native, Wasm, interpreter and draw intervals 0, 1 and 10. Check 100 fork points against a replay from reset. Mutate one input and locate the first differing tick and field. Preserve the original tape and save. |
| **1 million recorded sessions in ≤10 minutes** on a fixed eight-worker host. **1,024 concurrent independent small worlds** in ≤512 MiB. | Freeze a corpus of distinct valid runs averaging ≥3,600 ticks. Include reads and result verification, count every file and reject omissions. Separately keep 1,024 Lantern worlds live for 10,000 ticks each. Compare every ending to serial play. |
| **30 minutes of Orchard in ≤20 s and ≤256 MiB peak** including the judge, with 16 players, 150 ms round trip and 5% loss. | Retain every visibility check. Measure at 1, 5, 15 and 30 minutes. Compare a streaming judge with the full trace on identical input, including planted bad views and late packets. Publish live server memory separately. |

### Experiments that inform game decisions

- **Balance.** Find three rule settings within five percentage points of three predeclared win rates in 45 seconds. Rebuild each result and verify on 1,000 unseen seeds per setting. Report wins gained and lost separately. Inspect a contrary case, such as Rush seed 897 when HP went from 120 to 130 in the earlier run.
- **Human relevance.** Before trusting a bot for balancing, predict the direction of change in completion and median survival for three unseen changes. Compare with opt-in playtests of at least 30 independent players per version. Require agreement on five of six outcomes, publish uncertainty and count inconclusive results separately. Keep [human judgments of fun](fun.md) separate.
- **Economy.** Run 24 simulated hours for 1,000 synthetic accounts in ≤60 seconds, then 90 days in ≤90 minutes on the same host. Exercise gathering, crafting, trades and sinks. Use the authoritative transaction rules. Check every balance against an independent ledger and compare one day against a tick-by-tick reference. Report event counts and idle time skipped. This is an economy experiment, distinct from rendering or simulating continuous combat.
- **Distributed runs.** Split the same 10,000 seeded hunts over four equal hosts. Target ≥3× one-host throughput including dispatch, collection and retries. Stop one worker, recover every job and count each result once. Pin bot versions and record observations and actions so an external training process can reproduce a run.

## Devices and rendering

At milestone 1 name the oldest supported physical iPhone, a 4 GB Android phone, an older integrated-GPU PC and the reference Mac. Record model, OS, power mode, resolution, refresh, brightness and starting thermal state. The phone tests below apply to **each** minimum device. Record the same route with combat, a crowded market, ten room changes, water and a return trip. Use a fixed camera and a human-operated pass. Record quality tier and actual internal resolution on every run.

| Target | Proof |
|---|---|
| **60 Hz for 20 minutes**, <1% missed intervals, no stall >100 ms. Final two minutes' p95 frame time ≤110% of the first two. | Three runs per device. Keep raw intervals, CPU and GPU times, displayed frames where observable, and heat readings. Each run must pass. Use [pace and proof](games.md#prove-it-on-real-devices). Keep 30 Hz results separate. |
| **Cold installed start <2 s p95**, resume <500 ms p95. **Tap to local visual response ≤80 ms p95**. | 30 process-cold launches and 30 resumes per phone, including first shader use. Record first install separately. Film 100 taps with a high-speed camera. Measure authoritative confirmation separately from local feedback. |
| **≤192 MiB steady and ≤256 MiB peak** native app footprint. ≤64 MiB requested texture storage. Zero allocations in the steady simulation tick. | Measure platform process footprint, graphics allocations and simulation allocations independently. After 100 region changes and a pressure warning, return within 8 MiB of the warmed starting scene in 30 s. Count crashes and OS terminations. |
| **≤15% of measured usable battery capacity per hour** in active play. Background rendering stops within 1 s. | Three unplugged 60-minute repeats at fixed brightness, audio, Wi-Fi and ambient temperature. Report watt-hours, capacity, screen-on idle control and thermal throttling. Retain gross consumption. No power instrumentation means no energy pass. |
| **100,000 quads at 60 Hz** on both phones at the full game viewport. **120 Hz** on the reference Mac with <1% misses over 20 minutes. | Replay Swarm and compare pictures against the [CPU reference](drawing.md#how-close-is-the-same). Run particle overdraw and Grand Siege separately. Match backend, size and quality for comparisons. Reject dropped actors, hidden cues or cheaper workloads. |

In the streamed route require **zero blank frames over playable ground**, p99 ≤250 ms from entering view to full target detail at 8 Mbit/s and 100 ms round trip, and no change to simulation hashes. Start with an empty cache. Pan back, cancel requests, lose the graphics context and recover. Compare [Voyage](../benchmarks/voyage/) and the hunt against offline reference frames. Keep browser process memory distinct from native app budgets.

## Downloads, storage and updates

Use decimal KB and MB for downloads, binary MiB and GiB for memory and disk. Keep stricter per-game limits. Ship without tools, Studio, test instrumentation or unused networking. A game that opts out of a feature must pay **zero extra bytes** for that feature on a pinned reproducible build.

| Target | Proof |
|---|---|
| **Offline web** · Empty typed game <32 KB, Lantern ≤55 KB, Riftfall <900 KB, Foxfire <1 MB. **Mac** · Riftfall ZIP <900 KB and installed ≤1.25 MiB. | Export with fixed art and toolchain, measure final files and unpacked totals, then run 100 packaged seeds on each target. Report raw and compressed bytes separately. Compare pictures, controls, sound and historical runs before accepting smaller assets. |
| **Android** · Riftfall APK <2 MB, player and packaging <700 KB under the [existing accounting](../tools/kiln/export/src/export_inside.blood). **Online hunt** · <2 MB through the first playable encounter on web, iOS and Android. | Measure the complete required download including shell, first map, default equipment, fonts and audio. Count later requests during the first fight. Report install size and peak unpacking separately. Require ≤5 s p95 to first action on the shaped connection above across 30 cold visits. |
| **One changed room <100 KB**, unchanged check ≤4 KB metadata and zero payload. **Ten releases** with ≤2× the clean installed footprint after cleanup, excluding separately measured user saves. | Change a 32 KB room to a 37 KB room on a second machine. Count all bytes including manifests and signatures. Require no unrelated asset fetch. Measure temporary disk high-water mark, retained rollback generation and caches after each release. |
| **Developer storage** · ≤2 GiB regenerable build cache after 100 edits across six examples, routine check ≤60 s p95 on a prepared host. | Inventory caches separately from private evidence, installed tools, exports, keys, recordings and active builds. Run ten clean-to-warm cycles, test concurrent users and compare rebuilt files and replay hashes. Publish full-suite time separately and keep its coverage. |

**Recovery blocks release.** Today's [bounded save](save-trial.md) tops out at 1,023 words and shares storage with incoming messages. First separate those paths and prove old saves and recordings still load. Then combine a 64 KiB versioned save with touch, text, room messages and streamed art in one fixture. Run 1,000 interruption schedules across writes, migrations, download, activation and rollback. Include low disk, stale writers and a newer schema. Require zero lost acknowledged progress, zero duplicate rewards and a playable previous version offline.

Test [paired build and save recovery](engineering-plan.md#durable-saves) on each target, including portable players. Use disposable local trials first. Follow the [delivery rules](engineering-plan.md#over-the-air-delivery-is-a-core-engine-feature) for eligible data packs and established signing infrastructure before any remote exercise. Keep production and test keys separate.

## Online play and recovery

**A short match can end when its process dies. A permanent reward must survive.** Preserve the existing [room behavior](rooms.md#when-the-server-dies). Offer persistent worlds as an explicit capability. Game and authority rules live in Blood. Real storage, transport and platform calls stay behind adapters. Record decisions, inputs and store replies so the same match can run without a clock, database or socket.

| Target | Proof |
|---|---|
| **16 seats at 60 ticks/s** · p99 server tick ≤5 ms, p99 position age ≤150 ms, p99 own error ≤0.5 body, no gap >1 s during steady play. ≤32 KiB/s down and ≤10 KiB/s up for the busiest player. ≤2 MB per active hour recorded. | Run three complete 30-minute matches at 150 ms round trip and 5% loss per transport. Compare every view and check sent records against seat permissions. Require zero mismatches. Use [the lab](rooms.md#try-it) for real packets. Report simulation, QUIC, browser WebTransport and WebSocket separately. A failed fallback stays visible. |
| **Join and recover** · p95 join ≤2 s with UDP, ≤5 s without. Mid-match fallback ≤2 s p95. ≤1 s p95 to resume after wake. Room code adds ≤10 KB Brotli to the reference page. | Measure 200 joins per route and 100 switches. Include burst loss, a 15 s sleep, network changes and mixed client versions. Test actual Safari, Android, iPhone, Mac, Chromium and Firefox. Count failed joins and compare the exact same game with rooms disabled. |
| **Durable authority** · zero duplicate or lost acknowledged transactions over 10,000 orders. Restore control ≤5 s p95 after a server restart. | Exercise loot, trade and crafting. Kill before commit, after commit and before reply. Repeat after a storage restart. Compare the independent ledger, both inventories and replay. Resolve unknown results by order ID. Fork against isolated storage and confirm live balances never change. |
| **100 players in one fight** · 60 ticks/s, p99 server work ≤8 ms. **1,000 connected players across regions** for 24 hours with ≤1 s p95 handoff. | First show 100 mutually interacting players under one authority. Then cross borders 10,000 times while 1,000 clients travel, fight and trade. Require one owner per entity, no lost actions or duplicate grants, and ≤5% steady memory growth from hour 2 to 24. Log CPU, memory, egress and cost per 1,000 player-hours on a fixed published host configuration. |

For milestone 2 compare target selection, Bolas, attack, pickup, ownership and reconnect with the [local Fractara reference](milestone-4.md). Verify both client recordings and the server recording. A fork keeps other players' recorded inputs. For a behavioral prediction, rerun with reactive agents and label the difference.

Before an external pilot, replace the [lab-only admission and store](rooms.md#before-this-meets-the-internet) with real account, transport and durable storage adapters. In an isolated rehearsal run two neighboring game versions, drain one server, restore a backup and roll back a failed deployment. Reconcile all confirmed orders. Measure downtime and require service restoration within 5 minutes for the backup exercise.

## Developer experience and support

- **First playable game.** Four of five developers new to Rend should build, modify, record, fork and export a standalone game in 60 minutes with the guide and an installed toolchain. Time setup separately. Have an agent complete the same task through public commands. Studio must export editable Blood without a runtime editor dependency.
- **Find a bug in under five minutes.** Give a developer ten unseen reports from real browser, Mac and phone builds. Require nine correct first failing ticks and causes within five minutes each. Keep three minutes in ≤1 MiB for the small reference game. Plant private text and credentials in controlled fixtures, inspect the report and require zero disclosure. Mark an incomplete replay explicitly.
- **Second game.** A separate author builds a cooperative delivery game using the same rooms, saves, patches, replay and device commands. Require zero changes to Rend or its hosts. Run the same recovery tests. Preserve an offline Lantern build as the cost control.
- **Later research.** After milestone 3, prototype 100,000 independently moving 3D instances at 60 Hz for 20 minutes on the reference Mac. Require exact native and Wasm simulation digests and zero growth in unrelated 2D exports. Keep console work conditional on access to approved hardware. Neither experiment blocks the 2D release.

## How we decide

**One report per candidate.** Record revision, toolchain, content digest, build flags, device, power mode, workload, seeds, active ticks, elapsed time, raw samples, failures and reproduction command. Keep private evidence under `.rend/qa/`. Check in small synthetic fixtures and expected outcomes. Use **passed**, **missed**, **unmeasured** or **blocked** per target. Superseded builds keep their own results. Dates and thresholds here are planning decisions, separate from current enforcement.

1. **Every change** runs focused Blood tests, the fast scenarios and [affected integration checks](engineering-plan.md#verification-before-integration). Implement new tools and checks in Blood. Plant a failure before trusting a new guard. Fail on any state divergence, data loss or declared byte overrun.
2. **Nightly** run the frozen simulations, package checks, room faults and memory sweeps. Alternate baseline and candidate order on quiet hosts. Publish every run, median, p95, p99 where sample sizes support them, and worst case. Investigate repeatable regressions above 5% even inside a budget.
3. **Weekly** review the weakest device, largest cost increase, first divergent recording and one failed recovery. Each owner shows raw evidence, remaining gap and next experiment. Keep a proposed target fixed for the comparison. Record any later revision and its reason alongside the original.
4. **Release** requires one candidate across the [six targets](games.md#prove-it-on-real-devices). Report built, replayed, launched, played, sustained, recovered and updated separately. A waiver documents a gap. Simulators, bots and offscreen tests cannot establish physical play. Keep 24-hour load tests outside the edit loop.

**Before claiming a lead over other engines**, publish a reproducible comparison with at least two independently implemented alternatives. Hold rules, art, quality, active entities, input traces, hardware, storage and network conditions fixed. Compare total installed and transferred bytes, cold start, sustained frame gaps, energy per minute, simulation throughput and time from edit to answer. Publish losses and unsupported cases. Claim only the measured advantage on the named workload.
