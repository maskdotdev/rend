# Play many battles from one process

Use this when your program chooses what to do **during** a battle. For a predetermined script, a [sweep or search](grand-siege.md) already runs in native code. The [JSON session](milestone-9.md#control-the-fight-from-another-process) remains a good way to inspect one battle, ask for aiming suggestions or see individual fighters.

Run from the repository root with Python 3.9 or newer, Node, the pinned Blood toolchain and a C11 compiler with pthreads. The first call builds a separate local library. The loop needs no pip packages, artwork, browser or server.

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

## Try every aiming position

```sh
python3 -B -m examples.siege.tactics --at 600 --ticks 60 --spell fire --save best.json --table field.json
./rend siege --grand watch best.json
```

The [example policy](../examples/siege/tactics.py) takes one checkpoint and compares all 756 positions available to the commander. It ranks gate health first, then kills, then fewer losses. Ties go to the first cell in reading order. The comparison is local to the specified time horizon. On the default 100,000-fighter battlefield, the best placement after one second is (964, 576). It kills 6,096 more invaders and costs 19 fewer defenders than waiting. Both keep all 1,000 gate HP.

Add `--page lab.html` for an offline Grand Siege map with the actual game, local Fractara art and all 756 results. Open the HTML directly. Bigger, warmer dots show more kills relative to waiting. Move with the arrow keys or drag across the battlefield. Choose **Play cast** or **Wait instead**. The page restores the checkpoint, plays the choice in WebAssembly and checks the five outcome fields against the native result. A different selection cancels the replay. The number after `#` in the address keeps your selection. Run `node tests/siege/tactics.mjs lab.html` to replay every row independently and exercise the controls in Chromium and WebKit.

Use `--worlds 8 --jobs 4` for a smaller pool. The timer covers the scan, including writing the actions, running the game and reading the results. Setup, reaching the checkpoint, the no-cast control, verification and export are separate.

```sh
python3 -B benchmarks/siege/branches.py --ticks 1 --maps --session
```

This compares the original JSON session with a single native world, a batch on one core and a batch on multiple cores. It rejects any difference in tick, phase, health, kills or losses across the 756 results. The JSON session computes additional aiming suggestions and handles three request/response pairs per branch. The native modes all do the same work as each other, including writing the population planes when requested. Use those modes to isolate parallel scaling.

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
| `status` | 1 accepted, 2 refused by the rules, 0 invalid request, 0xffffffff Blood trap. Check status first. Refused and invalid commands spend no ticks. Reset a trapped row. |
| `seed`, `tick`, `phase` | The phase is 0 fighting, 1 held, 2 breached. |
| `gate`, `kills`, `losses` | Current gate health, total invaders slain and total defenders lost. |
| `rally`, `fire`, `frost`, `casts` | Cooldowns in ticks and number of accepted orders. |
| `legal` | Bit i means action i is available at a valid position. Use `score.ready(FIRE)`. Terminal worlds have no legal actions. |
| `advanced`, `damage`, `slain`, `fallen` | Ticks played, gate damage, kills and losses **during this step**. You choose the reward. |

The command and observation matrices use unsigned 32-bit words. Each score has 16 words in the table order. With `maps=True`, each observation also has `cells[team][row][column]`, living fighters in two 18 × 42 planes. Team 0 defends. Each cell covers 32 × 32 pixels starting at (180, 144). This optional scan costs 6,048 bytes per world. `storage_bytes` counts the three persistent matrices. Allow separately for one mark, thread stacks, scratch space, loaded code and your policy.

## Adapt another Blood game

`./rend siege --grand batch` prints the library and layout. The opt-in [Blood entry point](../tools/siege/lab/src/main.blood) and [game observation](../examples/siege/src/rollout.blood) define the game's commands and fields. The [worker pool](../platform/agents/worlds.h) and [Python owner](../tools/agents/worlds.py) only know row widths, status and tick count. Keep all game decisions in Blood. Each state must be self-contained and safe to copy. Neither the worker pool nor the Python binding ships in the game.

Run `./tools/check-batch --sanitize` to stress the host under thread, address and undefined behavior sanitizers, then compare the real Blood library with ordinary native replays for all three rosters. Omit the flag for a regular build.
