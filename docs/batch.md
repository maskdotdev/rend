# Play many battles from one process

Use this when your program chooses what to do **during** a battle. For a predetermined script, a [sweep or search](grand-siege.md) already runs in native code. The [JSON session](milestone-9.md#control-the-fight-from-another-process) remains a good way to inspect one battle, ask for aiming suggestions or see individual fighters.

Run from the repository root with Python 3.9 or newer, Node, the pinned Blood toolchain and a C11 compiler with pthreads. The first call builds a separate local library. The loop needs no pip packages, artwork, browser or server.

## Keep the worlds you want to play further

```python
from examples.siege.batch import Battles, FIRE, FROST

with Battles(3, fighters=100_000) as games:
    games.reset(seed=1234, count=1)
    games.step(600, count=1)
    games.mark()                       # one copy of the ten-second position
    games.actions[1][:] = FIRE, 844, 440
    games.actions[2][:] = FROST, 844, 440
    scores = games.step(60, from_mark=True)  # slot zero waits
    for result in scores:
        assert result.status == 1
        print(result.gate, result.slain, result.fallen)
    winner = max(range(3), key=lambda i: (scores[i].gate, scores[i].kills, -scores[i].losses))
    games.save(winner, "choice.json")   # choose a new file
```

```sh
./rend siege --grand replay choice.json
./rend siege --grand watch choice.json
```

Saving is deliberately off the fast path. Rend replays the recorded orders from the original seed with the ordinary native player and compares every state word before it writes a case. The replay contains the orders, so the switch that enables the built-in agent is cleared for this comparison.

## Keep just the scores

When many choices share a starting point, each worker can reuse a single state. This gives 756 scores from eight workers while keeping only ten complete states, counting the original game and one checkpoint. For Grand Siege, that is about 11.5 MiB of state instead of 868 MiB for 756 full copies.

```python
from examples.siege.batch import Battles, FIRE
from examples.siege.tactics import AIMS

with Battles(1) as game:
    game.reset(seed=1234)
    game.step(600)
    game.mark()
    with game.forks(len(AIMS), jobs=8) as choices:
        for action, (x, y) in zip(choices.actions, AIMS):
            action[:] = FIRE, x, y
        scores = choices.step(60)
        assert all(o.status == 1 for o in scores)
        best = max(range(len(AIMS)), key=lambda i: (scores[i].gate, scores[i].kills, -scores[i].losses))
        print(AIMS[best], scores[best].slain)
    game.actions[0][:] = FIRE, *AIMS[best]
    game.step(60, from_mark=True)       # now continue with the winner
```

Each `choices.step()` starts every submitted option from the same frozen checkpoint. Advancing, closing or marking the parent again has no effect on existing choices. To continue one choice, replay that command in the parent as above. To continue more than one, use the first example.

* Save a new position with `game.mark()`, then call `choices.rebind(game)` to reuse the workers and buffers for that position. Rebinding leaves your pending actions and the previous scores intact. It requires the same library build and roster size.
* Forks use up to eight workers by default. A mapped parent can ask for just the scores with `game.forks(756, maps=False)`. That saves 6,048 bytes per option and skips a population count in each simulation. Both pools expose `scores` and `observations`.
* An interrupt can arrive on either side of a launch. If `pending` is nonzero, call `wait()` to finish the results. Workers continue while Python handles the interrupt. Leaving a fork context abandons unclaimed rows and waits for active ones. Leaving a persistent pool finishes the batch.

## Try every aiming position

```sh
python3 -B -m examples.siege.tactics --at 600 --ticks 60 --spell fire --save best.json --table field.json
./rend siege --grand watch best.json
```

The [example policy](../examples/siege/tactics.py) takes one checkpoint and compares all 756 positions available to the commander. It ranks gate health first, then kills, then fewer losses. Ties go to the first cell in reading order. The comparison is local to the specified time horizon. On the default 100,000-fighter battlefield, the best placement after one second is (964, 576). It kills 6,096 more invaders and costs 19 fewer defenders than waiting. Both keep all 1,000 gate HP.

For a playable comparison of **all 2,268 casts**, export the game, art and measurements as one local file.

```sh
python3 -B -m examples.siege.tactics --spell all --page lab.html --save winner.json
node tests/siege/tactics.mjs lab.html
```

Open the HTML directly. Switch between Firestorm, Frost and Rally. **Most kills** and **Fewest losses** both protect gate HP first. If you are on the best spot, changing the spell or goal follows its new best spot. Otherwise the target stays where you put it. The rank is within the current spell. The page address remembers the target, spell and goal.

Warm dots indicate an improvement over waiting. Select a spot with the arrow keys, a click or a drag. Choose **Play cast** or **Wait instead**. The page restores the checkpoint, plays the choice in WebAssembly and checks five outcome fields against the native result. Changing the selection cancels playback. The test runs every row independently in Wasm and exercises the controls, including touch and reload, in Chromium and WebKit.

For example, at ten seconds on seed 1234, Frost at (740, 512) kills 778 more invaders and saves 579 defenders compared with waiting. Selecting **Fewest losses** and **Find best spot** moves the cast to (772, 544). That saves 620 defenders and kills 735 extra invaders. Both keep the gate at full health.

The default fork mode submits all requested casts at once. All spells share one worker pool, checkpoint, wait result and game instance on the page. Without `--spell all`, only the selected spell is measured. With `--save`, the command records the highest-ranked cast by gate health, kills and fewer losses. Ties across spells favor Firestorm, then Frost, then Rally. The page can re-rank freely without altering a saved case.

The default scan uses up to eight workers. Pass `--jobs 4` to use less memory or `--jobs 15` for a higher ceiling on a larger machine. Add `--worlds 32` to compare with the same search in groups of 32 persistent worlds. The timer covers creating disposable workers, writing the actions, running the game and reading results. Loading Blood, reaching the checkpoint, the no-cast control, verification and export are separate.

```sh
python3 -B benchmarks/siege/branches.py --ticks 1 --maps --session
```

This benchmark prepares each pool before timing the scan. It compares the original JSON session with a single native world, 32 persistent worlds on one or several cores, and disposable forks. It rejects any difference in tick, phase, health, kills or losses across the 756 results. The JSON session computes additional aiming suggestions and handles three request/response pairs per branch. The native modes all compute the same outcomes, including writing the population planes when requested. Compare `forks-one-job` with `forks` to isolate parallel scaling. Both submit the same 756 commands to the same queue API. The one-worker comparison is skipped for `--jobs 1`.

Add `--scores` to time the same three JSON exchanges with `"survey":false`. Use it alongside `--session` to measure how much time goes to suggesting targets. Both modes run the same game in Wasm, use the same pipes and return exactly the same five outcome fields for comparison. The native pool writes its results directly into the caller's arrays.

For a warm median, add `--warmup --repeats 5`. Each mode uses its first scan to touch the worker buffers and establish the result, then repeats on the same checkpoint. The JSON records setup time, the warmup, every measured scan and the median. Every scan has to match, including warmup. Use `--ticks 60` to include a whole second of combat after each order. A single tick emphasizes the cost of dispatching orders and collecting results.

### How much of a decision is simulation?

We recorded this table before optimizing the interactive session’s targeting advice, using the benchmark from `b8c803e`. These are wall seconds for **all 756 Firestorm targets on the commander’s grid** on the same 100,000-fighter checkpoint at tick 600 of seed 1234. One tick puts most of the emphasis on restoring the checkpoint, accepting the command and getting the result. Sixty ticks exercise a full second of combat for each alternative.

| Future per choice | JSON session | Native forks, 1 worker | Native forks, 15 workers | Speedup within the native API |
| --- | ---: | ---: | ---: | ---: |
| 1 tick | 24.978 | 1.746 | 0.484 | 3.6× |
| 15 ticks | 48.860 | 12.107 | 2.443 | 5.0× |
| 60 ticks | 76.912 | 38.639 | 7.961 | 4.9× |

On this run the batch evaluated choices 51.6× as fast as the interactive session at one tick and 9.7× as fast at sixty ticks. Count that as a change to the agent's entire workflow. The last column holds the API, commands, checkpoint and observation fields fixed. The [full-battle comparison](grand-siege.md#same-battles-less-cpu-work) measures the simulation changes separately.

The 15-worker version allocated 22.80 MiB for world, input and output buffers, plus the 1.15 MiB mark. Giving each of the 756 choices a permanent world would take 868 MiB for game state alone. Retain whole worlds when you need to continue playing them. For a sweep, keep the scores and replay the winning order from the mark.

We used the 15-core M5 Pro on December 24, 2026 with Low Power Mode on. These are medians of five scans at one tick and three at each longer horizon, after one untimed warmup per mode. The machine was shared and load varied during the sequential runs. Reproduce on a quiet machine before choosing a worker count.

```sh
for ticks in 1 15 60; do
    repeats=3
    if [ "$ticks" = 1 ]; then repeats=5; fi
    python3 -B benchmarks/siege/branches.py --ticks "$ticks" --jobs 15 --maps --session \
        --warmup --repeats "$repeats"
done
```

### Why does an agent see JSON?

An interactive session takes one command per line so you can send a command by hand, inspect the reply and keep a short record of a failing sequence. A saved replay stores the orders and the expected outcome. Neither format needs to carry every fighter on each tick.

For a policy, use `Battles` or `forks`. When the pool opens, the launcher describes the compiled library and row dimensions once. The caller writes three unsigned words per order. A worker returns sixteen words per score, plus optional counts by map cell. Workers run Blood and write those arrays in place. No text is encoded or parsed per choice.

We timed both endpoints of the original interactive session on the 756-choice, one-tick test above. For each of 2,268 exchanges we timed the Python and JavaScript JSON operations, including request validation. In the middle of three timed scans, those operations took 153 ms of 15.49 s. Of that same scan, 12.07 s went to counting living fighters and finding targets. The rest included combat, state copies, pipe handling and scheduling. Timers add overhead. This separate profile explains why replacing the text format by itself would save little.

The [target search](../tools/siege/worker/src/aim.blood) now counts how many fighters each spell could reach and computes distances only to break ties. We checked all 1,024 pixel offsets inside a 32-pixel cell against an exhaustive search, as well as circle boundaries and ties between distant rows. For each roster we recorded 31 positions on each of seeds 1234 and 74, from tick 0 to 3,600. The same process called the old and new surveys six times each per position, alternating order and checking the full result every time.

| Fighters | Original survey | New survey |
| ---: | ---: | ---: |
| 1,000 | 0.142 ms | 0.122 ms |
| 10,000 | 1.012 ms | 0.595 ms |
| 100,000 | 8.381 ms | 2.508 ms |

These are mean CPU milliseconds on the calling thread in Node 26.15.1, comparing `1792549` with `21664a0`. They exclude combat, the pipe and the JSON operations. When the agent already knows where to cast, `"survey":false` skips that calculation entirely.

We also tried all 756 Firestorm placements from tick 600 on seed 1234 with 100,000 fighters. We called each survey on the same state immediately after each cast and one tick later, alternating which version went first. All 1,512 sets of suggestions matched. The original surveys used 12.493 seconds of CPU time in total. The new ones used 6.678 seconds.

To measure the whole decision, including simulation and communication, run the seven interfaces against those same choices. The benchmark checks the outcome of each choice and reports setup time separately.

```sh
python3 -B benchmarks/siege/branches.py --fighters 100000 --ticks 1 --jobs 15 \
    --maps --session --scores --warmup --repeats 3
```

## Play a full defense with lookahead

```sh
python3 -B -m examples.siege.planner --seed 74 --save defense.json
./rend siege --grand watch defense.json
```

To see the result immediately, run `./rend siege --grand watch examples/siege/cases/planner.json`. Press **Space** to play. Use **Z** to rewind five seconds and try another order.

The [example policy](../examples/siege/planner.py) looks for groups behind the defensive line and on the front. It shortlists up to five targets per ready spell. For Rally, both teams must be close enough for a fight. The agent tries waiting and each cast from one checkpoint. It normally looks ahead three seconds. Within the final five seconds, it plays every option to the finish and ranks gate health before the difference between kills and losses. It applies just the winning order to the live game, then reuses the same workers on a fresh checkpoint. No future inputs or prepared orders are fed to the planner.

On seed 74, the weakest gate in the built-in commander's first 100 battles, this took 30 decisions and 184 short trials totaling 33,930 extra world ticks. The gate finished at **1,000 HP** with 66,035 defenders lost. The built-in commander finished at 651 HP with 72,269 lost. The planner killed 9,834 fewer invaders. That trade can matter if your game rewards kills. This is an offline player that spends more simulation time to make decisions. It doesn't change the in-game commander.

## Turn good defenses into a cheap test opponent

If many runs of a costly policy choose similar orders, try freezing a script. The [playbook example](../examples/siege/playbook.py) takes one vote per demonstration seed. It picks the most common **complete** sequence of timestamps and spells, so the casts use a real cooldown schedule. For each of those times and spells it chooses the most frequent target across the demonstrations. Ties go to the earliest sequence in lexicographic order, then the first cell in reading order.

Generate a few reference games and try four strategies on the same new seeds. Use a new folder for each experiment.

```sh
work=$(mktemp -d)
for i in 1 2 3 4; do
    python3 -B -m examples.siege.planner --seed "$i" --save "$work/planner-$i.json"
done
python3 -B -m examples.siege.playbook "$work"/planner-*.json --seed 101 --games 16 --jobs 8 \
    --save "$work/weakest.json" > "$work/results.json"
./rend siege --grand watch "$work/weakest.json"
```

The command verifies each input through the public native replay, then rejects duplicate sources or overlap with the test range. It compares waiting, the built-in commander, the exact orders from the lowest numbered demonstration and the voted orders. The last two use the same script on every test seed. They cannot react to the battlefield. Use them to test whether a level has a predictable solution. A different map or an opponent that responds to you may still demand lookahead.

The timer for each strategy covers resetting and playing all the games, reading outcomes and crossing the policy boundary. Setup, teaching, verification and saving are separate. Each worker keeps one world. Reports include every seed, even if its gate fell early. Compare total ticks alongside elapsed time. A script that always loses halfway can appear to play twice as many games per second.

### What the 100-battle tests revealed

Each row below uses the 100 integer seeds shown. Every defense begins with 100,000 fighters and a 1,000 HP gate. The numbers measure strategy outcomes. The commander and the planner both reached the end in the first group. The planner had higher gate health and lost fewer defenders on every seed. On average it also killed 13,529 fewer invaders.

| Seeds | Orders | Mean gate HP | Lowest HP | Full gates | Mean defenders lost |
| --- | --- | ---: | ---: | ---: | ---: |
| 1–100 | Built-in commander | 818.15 | 651 | 0 | 70,221 |
| 1–100 | Lookahead planner | 998.94 | 988 | 67 | 65,820 |
| 101–200 | Built-in commander | 817.68 | 615 | 0 | 70,103 |
| 101–200 | Voted orders | 978.64 | 929 | 1 | 66,317 |
| 101–200 | Orders from seed 1 | 999.77 | 995 | 88 | 65,097 |

The planner ran 18,639 trials over 3,437,580 additional ticks on the first 100 seeds. This cost about 9.55 extra ticks per tick played. Seed 74 informed the planner's design. Excluding it, the mean was 998.93 HP versus 819.84. Every saved defense passed a separate native replay.

The second group used the scripts fixed before testing. To repeat it, generate demonstrations 1 through 32 and run the command above with `--games 100`. Making those 32 demonstrations required 1,098,720 forecast ticks. Twenty-nine shared the same spell schedule. The single script uses the lowest seed by design. Both scripts held every gate without extra simulations on the new seeds. Waiting lost all 100. The success of the single script shows that these variations on one map can be solved without responding to the enemy. Vary formations, timing or opponents to test adaptability.

## What we took from PufferLib

[PufferLib's buffer design](https://puffer.ai/blog/2.0/) lets environments fill arrays that a policy can read directly. Its [CPU worker loop](https://github.com/PufferAI/PufferLib/blob/64e45702080a4fd60873ba0fbd0de6f08a16520b/src/pufferl.cu#L1162-L1198) groups environments and overlaps simulation and transfers. In Rend the Blood rules write straight into the caller's result rows. Python can submit a whole batch and work on another policy while native workers advance it. These interfaces are optional development tools. No Python, PufferLib or training runtime ships with the game.

We use a queue because some orders end a battle earlier than others. A worker takes the next available option, restores the common checkpoint and writes the answer to the original index. There is no global wait between ticks or between small groups of alternatives. This keeps ties deterministic even if the last choice finishes first.

One **world tick** advances a whole siege by 1/60 second. A **placement** here is one action followed for a fixed horizon. One **complete defense** reaches tick 3,600 or a breach. Multiplying ticks by 100,000 counts fighter slots, including those waiting to return. These rates describe different amounts of work. See the [comparison with the PufferLib Craftax benchmark](grand-siege.md#what-waiting-costs).

## Control the worlds

* Choose 1,000, 10,000 or 100,000 fighters per world. Set `jobs` to limit parallelism. The default uses up to one core per world. Size the pool for the number of simultaneous alternatives you want to keep in memory. Reuse it for longer searches.
* Call `reset(seed)` to start consecutive seeds or `reset(seed, agent=True)` for the game's own commander. To replace a single world, set its action to `(RESET, seed, 0)` for manual control or `(RESET, seed, 1)` for the commander. A reset always returns tick zero, even when other rows advance.
* Write `(WAIT, 0, 0)`, `(RALLY, x, y)`, `(FIRE, x, y)` or `(FROST, x, y)` into each action row. Coordinates are stage pixels, 0–1535 by 0–863. The first accepted spell takes over from the commander. A step applies the action and then advances at most the requested 0–3,600 ticks at 60 ticks per simulated second. A finished battle stays finished.
* Every submitted row consumes its action once. Zeroed rows wait. Pass `count=n` to submit just the first n rows. Other worlds, pending actions and scores stay untouched.
* Keep a private checkpoint with `mark(index=0)`. Use `step(ticks, from_mark=True)` to start each submitted row from that moment with its new command. Workers copy the checkpoint directly before simulation. Use `restore(i)` to restore one row and clear its action, or `restore()` for all rows. A reset keeps the mark.
* To overlap work, call `launch(ticks)`, work on another pool or a policy, then `wait()` for the scores. Split your CPU budget between the pools. The calling thread participates in `wait()`. With one job, all work happens there. Use a pool from its creating thread. Closing waits for active workers.

## Read the results

`scores`, `actions` and `observations` are **live views**. The next step writes over their contents. Copy anything you want to keep. Never read or write a borrowed view while its pool is running. With NumPy installed, `numpy.ctypeslib.as_array(games.observations)` exposes the same storage.

| Score | Meaning |
| --- | --- |
| `status` | 1 accepted, 2 refused by the rules, 0 invalid request, 0xffffffff Blood trap. Check status first. Refused and invalid commands spend no ticks. A trap clears the other fields. Reset a trapped world. |
| `seed`, `tick`, `phase` | The phase is 0 fighting, 1 held, 2 breached. |
| `gate`, `kills`, `losses` | Current gate health, total invaders slain and total defenders lost. |
| `rally`, `fire`, `frost`, `casts` | Cooldowns in ticks and number of accepted orders. |
| `legal` | Bit i means action i is available at a valid position. Use `score.ready(FIRE)`. Terminal worlds have no legal actions. |
| `advanced`, `damage`, `slain`, `fallen` | Ticks played, gate damage, kills and losses **during this step**. You choose the reward. |

The command and observation matrices use unsigned 32-bit words. Each score has 16 words in the table order. With `maps=True`, each observation also has `cells[team][row][column]`, living fighters in two 18 × 42 planes. Team 0 defends. Each cell covers 32 × 32 pixels starting at (180, 144). This optional scan costs 6,048 bytes per result. `storage_bytes` counts action and result rows, plus one state per world in a persistent pool or per worker in a fork pool. Allow separately for the shared mark, thread stacks, temporary simulation data, loaded code and your policy.

## Adapt another Blood game

`./rend siege --grand batch` prints the library and layout. The opt-in [Blood entry point](../tools/siege/lab/src/main.blood) and [game observation](../examples/siege/src/rollout.blood) define the game's commands and fields. The [worker pool](../platform/agents/worlds.h) and [Python owner](../tools/agents/worlds.py) only know row widths, status and tick count. Keep all game decisions in Blood. Each state must be self-contained and safe to copy. Neither the worker pool nor the Python binding ships in the game.

Run `./tools/check-batch --sanitize` to stress the host under thread, address and undefined behavior sanitizers, then compare the real Blood library with ordinary native replays for all three rosters. Omit the flag for a regular build.
