# Fractara · The Siege of Emberfall

Defend the western gate for 60 seconds. Four hundred Citadel guards start opposite 600 invaders. Every fighter has its own health, position, target and attack timing. Fallen fighters return as reinforcements, so the number slain can pass 600. The battle ends when the gate falls or 3,600 ticks have elapsed.

This is a local encounter. Opening both players starts two independent copies. For a shared server and disposable PostgreSQL worlds, use [the two-player hunt](milestone-4.md). Emberfall needs no account or gateway and changes no player inventory.

For the larger encounter, see [Emberfall Legions](legions.md). Run `./rend siege demo` to watch 10,000 fighters, or add `--legion` to the commands below to play, search and replay that ruleset. This guide covers the original 1,000 fighters.

## Play

The [game](../examples/emberfall/) uses Rend’s [pixel game interface](pixels.md). To play on an Apple silicon Mac or in a browser, set up the [toolchain](preview.md#set-up-a-workstation) and an authorized local Fractara checkout for the artwork. Run the following from Rend.

```sh
./rend run emberfall --seed 1234
./rend run emberfall --seed 1234 --target web
./rend dev emberfall --seed 1234 --target both
```

Press **A** on the opening screen to watch the agent or **Space** to command the defense yourself. Use **1**, **2** or **3** and click the field. You can also tap the ability and the target. The ring shows which fighters will be in range.

| Ability | Where to aim | Ready again |
| --- | --- | --- |
| 1 · Rally | Wounded guards. Restores half their maximum health and boosts attacks for five seconds. | 8 s |
| 2 · Firestorm | Packed invaders. Deals damage immediately, shoves them and burns the ground. | 5 s |
| 3 · Frost | The leading edge of the horde. Frozen enemies stop moving and take double damage. | 10 s |

Try casting Frost and then Firestorm on the same group. Watch for skitterers that slip through the front line. Fire near the gate when they emerge.

- **Space** starts, pauses or resumes. **.** steps a paused fight by one tick. **R** starts over.
- **A** toggles the built-in controller. A successful manual cast takes over. During a recording, **A** hands control to you.
- **Z** returns to five seconds earlier and pauses, even after a victory or a breach. The agent stops and later orders are discarded. Press **Space** to try a different defense.
- **F** toggles extra poses on fast displays. At most one halfway pose is drawn between ticks. Blood predicts the next tick on a copy and interpolates the positions of fighters alive in both. Commands and attack timing stay at 60 Hz.

## Compare two defenses without artwork

The public playtest and replay commands work without a display or Fractara checkout. On seed 1234 the commander holds the gate with 936 HP. At input 600, press A to turn the commander off and leave the guards to fight on their own. The gate survives with just 12 HP.

```sh
mkdir -p .rend/runs
run=$(mktemp -d .rend/runs/defense.XXXXXXXX)
./rend playtest emberfall --seed 1234 --policy defend --save "$run/defend.emb"
./rend fork emberfall "$run/defend.emb" --at 600 --keys KeyA --policy idle --save "$run/branch.emb"
./rend replay emberfall "$run/branch.emb"
./rend playtest emberfall --seed 1234 --policy defend --trials 100 --jobs 4
```

Each result reports the battle tick, gate HP, kills, losses, casts, phase and two halves of the original case digest. Input numbers start at zero. A pause, rewind or extra cast at the same moment can make the input number differ from the battle tick. With artwork available, add `--target both` to replay in the players or `--frame "$run/branch.png"` to save a picture.

## Build once and play offline

```sh
./rend export emberfall --version 1 --targets macos,web
./rend export check emberfall --version 1 --runs 100
```

- **Mac** unpacks from `.rend/exports/emberfall/v1/macos-arm64/Emberfall.zip`. The local build requires Apple silicon, macOS 15 or later and Xcode command line tools. It is ad hoc signed for local use.
- **Web** opens directly from `.rend/exports/emberfall/v1/web/index.html`. The single file embeds WebAssembly and compressed art.
- **Agent** needs a C compiler and the pinned Blood compiler, which the launcher prepares. An agent that uses `playtest`, `search`, `session` and `replay` needs no Node.js, graphics, browser, Wasm or Fractara assets. The web build also needs Clang with Wasm support and `wasm-ld`.

The art builder reads a local Fractara checkout at `~/code/games/fractara`. Set `FRACTARA_ROOT` to use a different checkout. Only the terrain and the [program that paints the sheet](../examples/siege/art/src/sheet.blood) are here. It is written in Blood, draws with [a small canvas](../tools/art/easel/src/board.blood) and [the outlines of both fonts](../tools/art/strikes/README.md), takes a third of a second and needs no npm package. It reads Breaker, Ranger, Cinder, Phase Skitterer, goblin archer and hobgoblin art locally. Generated atlases stay in `.rend/`.

The original shortcuts `./rend siege`, `./rend siege native` and `./rend siege web` open the same players with seed 1234 by default. `./rend siege build --target both` prints the cached player paths. Use `./rend dev emberfall` to preview edits. Press **V** during play to save a recording.

## Compare decisions

```sh
./rend siege playtest
./rend siege playtest --agent --save defense.json
./rend siege playtest --ticks 600 --cast 60:frost:900:420 --cast 61:fire:900:420
./rend siege search --at 600 --ticks 300 --trials 1000 --jobs 10 --save branch.json
./rend siege replay branch.json
./rend siege watch branch.json
```

One tick is 1/60 second. Coordinates are pixels on the 1,536 × 864 field, with the origin at the top left. The default seed is 1234. Each `--cast` is a tick, action, x and y separated by colons. Orders at a tick apply in the order supplied. A search can take earlier orders as a prefix. Its trial window starts at `--at` and lasts up to `--ticks` additional ticks. At the defaults, it branches 10 seconds into the game and compares results at 15 seconds.

The search includes a separate no-cast baseline. It ranks more gate health first, then a longer defense, more kills and fewer losses. A tie favors the baseline, then the earlier trial. Each worker skips repeated waits by advancing a private copy to the next first cast. A branch runs until its horizon or an earlier breach. The search reports how many distinct scripts were possible and how many distinct outcomes occurred. Its best script must replay from the seed before saving. Winning a five-second comparison does not establish that the gate will last a minute.

`playtest`, `search` and `replay` each print one JSON object. Exit code 0 means the request succeeded, 1 signals a replay mismatch and 2 rejects an unusable request or file. Check `verdict` to distinguish `held`, `breached` and `fighting`. Saves require a new path. A checksum detects edits to the recording. The replay checks the score and a digest of the battle, including fighter positions and movement. Cases record the actual casts so an updated agent can still replay its old decisions.

Try [the original winning case](../examples/siege/cases/hold.json), [the breach](../examples/siege/cases/breach.json) or [the perfect defense](../examples/siege/cases/perfect.json) without generating new files. In the last case, an external agent changed four of the built-in controller's 26 orders. The first change moves Frost to the lower approach 30 seconds into the battle. The gate takes no damage.

```sh
./rend siege convert examples/siege/cases/perfect.json --save perfect.emb
./rend replay emberfall perfect.emb
./rend siege watch examples/siege/cases/perfect.json --target web
./rend siege replay examples/siege/cases/breach.json
```

`watch` verifies the recording before opening it. Short recordings pause at the last recorded tick. **Space** continues as a new branch. A complete battle ends on its result screen.

## Control the fight from another process

To see an external agent find a defense, run the [Python example](../examples/siege/coach.py) from the Rend root with Python 3.9 or later. Give it a new filename.

```sh
python3 examples/siege/coach.py coached.json
./rend siege watch coached.json
```

The example reads the original `hold.json` and reconsiders four orders. It tries freezing the lower approach, rallying guards in the north and holding the next two freezes for enemies that slip past. Every time the gate takes damage, the agent restores a mark and tries another plan. A branch can cover just part of the remaining battle. On the default seed the search found a second flawless defense after 76 branches. Change the candidate lists to test another tactic.

Keep `./rend siege session` running and exchange one JSON object per line over stdin and stdout. The first request opens on the default seed. Only `advance` moves time. This example compares the next second with fire against the same second with no order.

```sh
./rend siege session <<'ORDERS'
{"op":"advance","ticks":600}
{"op":"mark","name":"line"}
{"op":"cast","action":"fire","x":850,"y":420}
{"op":"advance","ticks":60}
{"op":"save","path":"fire.json"}
{"op":"restore","name":"line"}
{"op":"advance","ticks":60}
{"op":"observe"}
ORDERS
./rend siege replay fire.json
```

By default each success includes the tick, verdict, gate health, kills, losses, living counts, cast count and cooldowns in ticks. `crowds` suggests up to three aim points per team. Each `[x, y, count]` is the best sampled circle in one region. Count is the number of guards in Rally range or invaders in Firestorm range. Ties favor a better-centered spell. Each failure returns `ok: false` and a message, leaving the fight in place.

| Request | Effect |
| --- | --- |
| `{"op":"observe","fighters":true}` | Includes all fighter rows as `[id, team, class, x, y, hp]`. Zero HP means waiting to return. |
| `{"op":"reset","seed":42}` | Starts another siege using an unsigned 32-bit seed. Keeps the marks. |
| `{"op":"advance","ticks":60}` | Runs 1 to 3,600 ticks, stopping at the result. Returns the actual number advanced. |
| `{"op":"cast","action":"frost","x":800,"y":460}` | Issues one order immediately. Use `fire`, `frost` or `rally`. |
| `{"op":"mark","name":"line"}` | Saves or replaces a named position. Up to 32 marks, each with a 64 KiB battle and a small observation. |
| `{"op":"restore","name":"line"}` | Restores a copy of the position, its seed and its own order log. Reuse the mark for another branch. |
| `{"op":"save","path":"line.json"}` | Replays the orders in a fresh native game and requires all 65,536 state bytes to match before creating a case. |

Add `"survey":false` to any request to skip the army scan for that reply. The response omits just `living` and `crowds`. For example, send `{"op":"advance","ticks":15,"survey":false}` to check the score, then `{"op":"observe"}` for current suggestions. You can request the fighter list independently. For high-throughput play in one process, [use the native arrays](batch.md).

A name has 1–32 letters, digits, underscores or hyphens. A request can contain up to 4,096 characters. Close stdin to end the session. For large batches of complete scripts use `search`, which runs the native game across worker threads. For a policy that adapts after every observation, keep the session open. A mark in this session is local to the process. A saved case survives closing it.

## Where the work happens

- [Battle rules](../examples/siege/src/battle.blood) use fixed-point positions. Each tick builds rows of nearby fighters. Agents and players run the same combat and cooldown rules.
- [Commands and the built-in agent](../examples/siege/src/control.blood) own every accepted cast. [Eleven checkpoints](../examples/siege/src/history.blood) accelerate rewinds. The [game](../examples/emberfall/src/emberfall.blood) maps key presses, clicks and recorded orders into these same commands. The [case importer](../tools/siege/worker/src/cases.blood) checks the original checksum, replays the converted tape and verifies the final score and digest.
- [Drawing](../examples/siege/src/armies.blood) orders fighters by screen row and paints through [Rend’s pixel operations](../engine/src/paint.blood). The [Mac](../platform/native/macos/pixels.m) and [web](../platform/web/pixels.mjs) players receive the same field. The [asset recipe](../examples/emberfall/assets/pack.json) selects the shared field packer.
- [Search](../tools/siege/worker/src/scripts.blood) generates scripts and ranks their results. The [interactive session](../tools/siege/worker/src/session.blood) keeps marks to return to. Both are part of one native program that calls the [rules](../examples/siege/src/rollout.blood) directly and needs no artwork. Python steps the same worlds through a [library](../tools/siege/lab/src/main.blood).

## Original measurements

The table records the original milestone before art compression, surface reuse and the move to the public pixel players. See [Legions](legions.md#measurements) for the earlier comparison with the larger battle.

These are local results for revision `675cbcf` on an Apple M5 Pro running macOS 26.7.2. The field is 1,536 × 864. All three players used seed 1234.

| Check | Result |
| --- | --- |
| Mac, complete agent defense | 3,601 frames submitted in 60.01 s including the opening frame. The process peaked at 50.02 MiB. |
| Mac, smooth replay | 601 submissions in 5.02 s. The process peaked at 49.67 MiB. |
| Chromium 151, normal and smooth | 60 and 120 canvas submissions per second. Idle callbacks ran at 119.9 Hz. |
| WebKit 26.5, normal and smooth | 30 and 30 submissions per second. The headless browser also ran at 29.6 Hz when idle. |
| Game files | 234.5 KiB Mac executable, 4.30 MiB compressed field, 69.7 KiB Wasm. The complete offline HTML was 5.84 MiB. |
| Interactive agent | Of 200 warm restores, 95% took at most 0.073 ms including JSON and pipe I/O. Each restored a 64 KiB battle. |

Seven consecutive searches each compared 1,000 five-second branches from tick 600 on ten workers. Each produced 1,000 distinct outcomes and saved the identical winning file. Median worker time was 1.13 s. Total command time including verification and saving ranged from 0.70 to 1.50 s with a median of 1.31 s. All commands reused the compiled game. Sharing the wait before each first cast reduced the work to about 210,260 simulated ticks per search.

At tick 900, the winning branch left the gate at 988 HP versus 940 with no casts. In separate full battles, the gate fell at tick 3,107 without intervention, held at 936 HP with the built-in agent and held at 1,000 HP with the external agent's four changes.

## Reproduce the checks

```sh
./tools/check-siege
npm install --prefix .rend/qa playwright@1.62.1
.rend/qa/node_modules/.bin/playwright install chromium webkit
./tools/check-siege --live --full --trials 1000 --jobs 10 --evidence .rend/qa/runs
```

The first command is headless. It runs the guarded Blood suite, browser host checks, public agent protocol and native versus Wasm comparisons. A generated property explores input sequences. A bounded [model check](../examples/siege/src/battle_model_tests.blood) compares spell answers and cooldowns for all reachable orders in a reduced final 12 seconds with no active fighters. The suite also checks that the model catches deliberately incorrect cooldown and refusal handling. The full 1,000-fighter game has separate scenario, replay and differential tests.

For a quick edit, use `./rend blood test examples/siege --skip-tag campaign`. For every battle, use `./rend blood test examples/siege --release --guard`. Both `./tools/check` and `./tools/check --full` include the long campaigns with allocation guards. The unoptimized compiler can take more than its default 30 seconds per case for a multi-battle property. To debug one of those cases without optimizations, use `./rend blood test examples/siege -k 'any play keeps' --timeout 240`.

Use `--live` for a shorter display check on a Mac with a visible desktop. Adding `--full` runs the unit suites and a complete one-minute defense. Keep the Mac window visible. The command prints a private evidence directory with the following files.

| Receipt | What to inspect |
| --- | --- |
| `summary.json` | Revision, file hashes, bytes, gate outcomes, warm interactive latencies, browser versions, frame hashes and peak process footprint. |
| `search.json`, `winner.json` | Wall time from the CLI call through verification and saving, worker time, actual simulated ticks and the winning case. |
| `session.json`, `agent.json`, `coach.json` | One external agent fork, the built-in defense and the Python agent's saved solution. The last runs in headless and full checks. Pass any case to `./rend siege watch`. |
| `emberfall/` | Public tapes, Mac surface captures, browser comparisons, memory measurements and takeover recordings. |

The [display test](../tests/siege/emberfall.mjs) replays 300 inputs in the shared Mac player, Chromium and WebKit. With `--full` it plays the entire defense and the undefended breach. It compares sampled pictures and recordings, then takes over from a replay through player input. The browsers use a controlled clock. The Mac reports submissions and process footprint. Neither measures physical panel refresh.

The Mac process must peak below 48 MiB and rest below 24 MiB on the result screen. The executable must stay under 512 KiB, the packed field under 1.5 MiB and both the installed app and offline page under 1.75 MiB.
