# Two players, two outcomes

[Quickstart](../README.md) · [Solo encounter and setup](milestone-3.md) · [Client replay](preview-protocol.md#record-a-fractara-encounter) · [Checks](verification.md) · [Persistent Blood hunt](../examples/fractara/hunt/README.md)

Give Rowan and Briar the same enemy. Let Briar land the killing blow, then go back and give Rowan that turn. Both results come from real Fractara servers. You can inspect both inventories before you discard the alternate outcome.

## Open both seats

Use the [solo workstation setup](milestone-3.md#start-a-hunt), including the local art and geodata cache, Go and PostgreSQL 16. The same Blood host and worker run both modes without Node.js or Bun. From the Rend checkout, start a shared world and keep `fractara --duo` on every control. `--restart` closes the previous Fractara preview.

~~~sh
./rend dev fractara --duo --restart
./rend live fractara --duo encounter
~~~

| Player | Window | First move |
| --- | --- | --- |
| Rowan | Native | Select the Phase Skitterer, then **Throw Bolas** |
| Briar | Browser | Select the same enemy, then **Attack** while it is stunned |

Briar can now tap the glowing Rift Motes and choose **Pick up**. Open **Items** in each window. Rowan spent one of three Bolas. Briar kept hers and received all the Motes. The amount can vary. Either player can stun or strike. A second attack cannot earn a second drop.

This local QA fixture uses two level 20 characters with boosted damage so one hit will settle the fight. It starts both bags at zero Motes and gives the Skitterer its full health from the server's spawn record. That keeps it from healing in the middle of a pre-fight checkpoint. The two views use the same Blood game and different controls, identities and histories. The desktop and browser share one loopback server on your machine. One browser tab owns Briar at a time. Refreshing it reconnects that seat.

## Give an agent both players

A bare key goes to **both** players. Qualify each action that has an owner. The [key list](milestone-3.md#start-a-hunt) also works by hand. Save before throwing so the server's stun timer does not limit how long you have to decide.

~~~sh
./rend live fractara --duo play T --fresh
./rend live fractara --duo checkpoint
./rend live fractara --duo play native:B web:A web:P --save
./rend live fractara --duo branch
./rend live fractara --duo play native:B native:A native:P --save
./rend live fractara --duo worlds
./rend live fractara --duo return
~~~

The checkpoint contains both selected targets, both action histories and a server image. Each `--save` produces a screenshot and an offline `.rendcase` per player. After `branch`, both windows show the checkpoint. After `return`, they show the original **as you left it**, including Briar's pickup. The alternate database and gateway close. Branch from the same checkpoint again, or replace it with a new one.

For a quicker test, one command starts a hunt and plays it through. This time Briar throws and Rowan attacks.

~~~sh
./rend live fractara --duo play T web:B native:A native:P --fresh --save --json
~~~

`--fresh` or **R** from either window replaces the hunt for both seats. Return from a branch first. `--json` is available on all the commands above. A refused move stops `play`. Use `./rend live fractara --duo encounter --target web --json` for one player's actions and stored result. The agent's local control channel can inspect both players. The game never needs its partner's credentials, inventory total or loot ID.

| After `./rend live fractara --duo` | What it establishes |
| --- | --- |
| `worlds` | Which world is live, the checkpoint, both inventories per world, the loot owner, gameplay receipts and whether a spare hunt is ready |
| `checkpoint` | Both clients were idle on the same build and agreed with the local server at a settled point |
| `branch` | A separate gateway and database rejoined both players and the two hosts reproduced their own saved frames before play continued |
| `return` | The parked original retained its gameplay receipts and both inventories |
| `replay FILE.rendcase --runs 10000` | The recorded client can repeat those inputs and replies offline |
| `fork FILE.png.json` | A process can try other local inputs after a `verify` frame. A new server decision still requires a server |

A successful branch has `prefixMatched`, `matched` and `originalUnchanged` set to true. After a different move, `matched` can turn false. `prefixMatched` records the match on entry and `originalUnchanged` checks the parked result. The report compares the original and the branch side by side, so a legitimate difference does not make `worlds` fail.

## What can be restored

- **One settled encounter.** The [controller](../examples/fractara/host/src/branches.blood) holds input and the simulation clock independently of pause. It refuses a held pointer, suspension, missing partner, pending command, unapplied fact or mismatched build. Let the action finish and try again.
- **A real server image.** The [multiplayer worker](../examples/fractara/server/src/duo.blood) verifies both sessions against [stored gameplay records](../examples/fractara/server/src/proof.blood). A [repeatable-read copy](../examples/fractara/server/src/snapshot.blood) transfers table rows and sequence positions to a private database created from the same template. A sealed image has no active connections. Its fork uses a different database and gateway while the original stays connected. It preserves the two synthetic identities and the server roll secret.
- **Before another input.** Both sessions join the fork. Rend compares their private observations and request histories, the server's kill, reward and command receipts, the mob, stun deadline and stored items. A mob row can arrive before its effects. Rend waits for the saved stun. Each host then redraws its own 32 checkpoint words at the saved revision. Both must match their own logical frame hash, draw count and pause state. Native and browser layouts can differ.
- **While editing.** A new game revision requires a new checkpoint for the next branch. If you edit while on a branch, `return` restores the parked frames in the build that drew them, then applies the edit through normal hot reload. The reply includes `restored` for the old build and `seats` for the current one. An incompatible edit can refuse the switch. Undo the incompatible change before retrying.

Server time continues during pause and while a world is parked. A checkpoint taken during a stun can be used while that effect is still live. An expired stun is refused. Choose a point before throwing or after pickup for a longer comparison. Returning checks durable progress, including both bags, without requiring time or health to stand still.

This is a restore of a settled test fixture. In-flight combat, arbitrary server process memory and future random rolls are outside its contract. Even repeating a move can produce a different quantity. For the original exact client response, use its saved case. A new hunt or a preview restart retires the previous server image. `./rend dev --server --stop` closes the preview and its temporary worlds. Keep test evidence private.

## Repeat the checks

The independent checks use Node.js. For live QA, [install the image reader and Playwright browsers](milestone-3.md#repeat-the-checks) as well.

~~~sh
./tools/check-fractara
./tools/check-fractara --live --duo --browser chromium --pace 8 --resets 5 --evidence .rend/qa/runs
./tools/check-fractara --live --duo --browser webkit --pace 8 --evidence .rend/qa/runs
REND_FRACTARA_STOCK=1 ./tools/check-fractara --live --duo --evidence .rend/qa/runs
~~~

The first command runs offline. The live commands use a private scratch checkout, a real desktop window and a touch browser. Each run keeps both screens at six points, four replayable cases, a JSON report and a local `index.html`. The checks read the winning quantity from the rendered digits and compare it with the actual drop and storage. They repeat the pickup receipt, restore a second checkpoint after collection, refresh the browser on the branch, edit a Blood source file, and check that two simultaneous attacks yield one kill. Each exported case runs 10,000 times offline. Keep each `.png.rendcase` next to its `.png` so replay can verify the screenshot too.

### Where setup time goes

Rend runs Go's build check for each pool and keeps validated seeder and gateway binaries per Fractara checkout and build mode. On one reviewed source revision, a temporary [Go overlay](../examples/fractara/server/src/local_build.blood) defers the cost of generating dungeon layouts until their first use. This outdoor hunt needs none. The Fractara checkout stays unchanged. A different source hash automatically uses stock Go code. Set `REND_FRACTARA_STOCK=1` to force the stock build for a comparison.

A private PostgreSQL cluster hosts a seeded template. New opens refresh it after ten minutes. The preview prepares at most one spare hunt, including both gateway connections when both players are present. It expires after 60 seconds. A player can use a ready spare once. A reset requested earlier may wait for preparation. If preparation fails, Rend opens a fresh world. The preloaded world, its database and the desktop tooling are local development costs.

`--resets 5` measures five pairs of hunts with alternating winners. Each pair waits for a spare before the first request and starts the second immediately after the first pickup. The raw report separates waiting for a spare, setup inside `play`, the four moves and the whole CLI invocation. This keeps prepared latency and sustained throughput visible separately.

## Local measurements

These timings predate the Blood recipe, host and worker. On December 23, 2026 an Apple M5 Pro ran Rend `b58aee6` against Fractara `6c87c3875564` with warm build caches. Each row is one session on a shared machine. Other projects were building during these runs. The stock run checks that the same encounter works with unmodified Go code. These sessions had different loads, so the difference in launch times cannot be attributed to the overlay alone.

### Fresh hunts

Reset measures the time from requesting the hunt to both players being ready. The whole command also includes CLI startup, target selection, a stun, the attack and pickup. The table gives medians for each half of a pair. The prepared column excludes the time spent waiting for a spare before invoking `play`. For continuous playtesting, budget for the immediate second reset.

| Session | Pairs | Prepared reset | Whole command | Immediate second reset | Whole second command |
| --- | ---: | ---: | ---: | ---: | ---: |
| Chromium | 5 | 187 ms | 824 ms | 3.56 s | 4.18 s |
| WebKit | 3 | 155 ms | 559 ms | 3.79 s | 4.21 s |
| Chromium, heavy load | 3 | 1.05 s | 3.07 s | 5.21 s | 7.57 s |

An earlier, quieter preview run with an injured enemy and the previous database copy routine measured 95 ms for a prepared reset and 2.21 s for the next reset across five pairs. Re-run the paired check on your machine to set a budget.

### Launch and forks

Launch includes getting both players into the same world. Each checkpoint copies 618 tables. The first save is before either player throws. Rend then replaces that save during the stun and uses it for the fork.

| Session | Launch | Before throw | During stun | Branch | Return |
| --- | ---: | ---: | ---: | ---: | ---: |
| Chromium | 18.69 s | 1.94 s | 2.07 s | 4.08 s | 47 ms |
| WebKit | 18.49 s | 1.94 s | 1.93 s | 3.80 s | 46 ms |
| Chromium, stock | 49.94 s | 3.29 s | 3.07 s | 19.67 s | 135 ms |
| Chromium, heavy load | 19.48 s | 2.28 s | 2.27 s | 3.44 s | 50 ms |

In a separate test, the injured fixture healed during seven of ten pre-fight saves. Starting at the server's maximum health (236 HP) kept both clients and storage in agreement for 20 consecutive saves across two runs. Eight of those saves were also used to change the winner in a fork and return to the original.

### Copy cost and replay throughput

- **Database copy.** The [snapshot code](../examples/fractara/server/src/snapshot.blood) groups up to 64 PostgreSQL statements per round trip and checks each reply. Across three interleaved trials per method using the same seed (618 tables and 1,014 rows), the median copy fell from 1.73 s to 841 ms. This excludes cloning the database and starting a gateway. A separate comparison matched rows in 705 tables and all 51 sequence states. A forced constraint failure in a batch rolled back the table changes. Failed clones are always discarded because sequence changes can survive a rollback.
- **Client replay.** Four recordings of the two outcomes ran 100,000 times each in sequence. The 10.3 million steps took 7.16 s in simulation and 9.03 s including command startup and image verification. This measures headless clients reading recorded replies. Use a live branch to exercise a different server decision.

### Rendering under load

Eight seconds of shared combat yielded 47.68 native swaps and 60 Chromium WebGL draws per second in the first session. The WebKit session recorded 59 and 30 respectively. Under heavy load the native rate fell to 14.87 while Chromium recorded 60. An earlier busy run fell to 4.08 native swaps per second. Two other samples failed the timing check because the native log missed part of the interval. The cause of the lowest rate is unresolved. These are host submission rates. They cannot establish what a physical display presented.
