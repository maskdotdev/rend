# Two players, two outcomes

[Quickstart](../README.md) · [Solo encounter and setup](milestone-3.md) · [Client replay](preview-protocol.md#record-a-fractara-encounter) · [Checks](verification.md)

Give Rowan and Briar the same enemy. Let Briar land the killing blow, then go back and give Rowan that turn. Both results come from real Fractara servers. You can inspect both inventories before you discard the alternate outcome.

## Open both seats

Use the [solo workstation setup](milestone-3.md#start-a-hunt), including an authorized Fractara checkout, its local art, Bun, Go and PostgreSQL 16. From the Rend checkout run the following. `--restart` closes any existing preview.

~~~sh
npm ci --prefix examples/fractara
./rend dev --duo --restart
./rend live encounter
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
./rend live play T --fresh
./rend live checkpoint
./rend live play native:B web:A web:P --save
./rend live branch
./rend live play native:B native:A native:P --save
./rend live worlds
./rend live return
~~~

The checkpoint contains both selected targets, both action histories and a server image. Each `--save` produces a screenshot and an offline `.rendcase` per player. After `branch`, both windows show the checkpoint. After `return`, they show the original **as you left it**, including Briar's pickup. The alternate database and gateway close. Branch from the same checkpoint again, or replace it with a new one.

For a quicker test, one command starts a hunt and plays it through. This time Briar throws and Rowan attacks.

~~~sh
./rend live play T web:B native:A native:P --fresh --save --json
~~~

`--fresh` or **R** from either window replaces the hunt for both seats. Return from a branch first. `--json` is available on all the commands above. A refused move stops `play`. Use `./rend live encounter --target web --json` for one player's actions and stored result. The agent's local control channel can inspect both players. The game never needs its partner's credentials, inventory total or loot ID.

| Command | What it establishes |
| --- | --- |
| `live worlds` | Which world is live, the checkpoint, both inventories per world, the loot owner, gameplay receipts and whether a spare hunt is ready |
| `live checkpoint` | Both clients were idle on the same build and agreed with the local server at a settled point |
| `live branch` | A separate gateway and database rejoined both players and the two hosts reproduced their own saved frames before play continued |
| `live return` | The parked original retained its gameplay receipts and both inventories |
| `live replay FILE.rendcase --runs 10000` | The recorded client can repeat those inputs and replies offline |
| `live fork FILE.png.json` | A process can try other local inputs after a `live verify` frame. A new server decision still requires a server |

A successful branch has `prefixMatched`, `matched` and `originalUnchanged` set to true. After a different move, `matched` can turn false. `prefixMatched` records the match on entry and `originalUnchanged` checks the parked result. The report compares the original and the branch side by side, so a legitimate difference does not make `worlds` fail.

## What can be restored

- **One settled encounter.** The [controller](../examples/fractara/branches.mjs) holds input and the simulation clock independently of pause. It refuses a held pointer, suspension, missing partner, pending command, unapplied fact or mismatched build. Let the action finish and try again.
- **A real server image.** The [adapter](../examples/fractara/server/duo.ts) verifies both sessions against [stored gameplay records](../examples/fractara/server/proof.ts). A [repeatable-read copy](../examples/fractara/server/snapshot.ts) transfers table rows and sequence positions to a private database created from the same template. A sealed image has no active connections. Its fork uses a different database and gateway while the original stays connected. It preserves the two synthetic identities and the server roll secret.
- **Before another input.** Both sessions join the fork. Rend compares their private observations and request histories, the server's kill, reward and command receipts, the mob, stun deadline and stored items. A mob row can arrive before its effects. Rend waits for the saved stun. Each host then redraws its own 32 checkpoint words at the saved revision. Both must match their own logical frame hash, draw count and pause state. Native and browser layouts can differ.
- **While editing.** A new game revision requires a new checkpoint for the next branch. If you edit while on a branch, `return` restores the parked frames in the build that drew them, then applies the edit through normal hot reload. The reply includes `restored` for the old build and `seats` for the current one. An incompatible edit can refuse the switch. Undo the incompatible change before retrying.

Server time continues during pause and while a world is parked. A checkpoint taken during a stun can be used while that effect is still live. An expired stun is refused. Choose a point before throwing or after pickup for a longer comparison. Returning checks durable progress, including both bags, without requiring time or health to stand still.

This is a restore of a settled test fixture. In-flight combat, arbitrary server process memory and future random rolls are outside its contract. Even repeating a move can produce a different quantity. For the original exact client response, use its saved case. A new hunt or a preview restart retires the previous server image. `./rend dev --stop` closes the preview and its temporary worlds. Keep test evidence private.

## Repeat the checks

~~~sh
./tools/check-fractara
./tools/check-fractara --live --duo --browser chromium --pace 8 --resets 5 --evidence .rend/qa/runs
./tools/check-fractara --live --duo --browser webkit --pace 8 --evidence .rend/qa/runs
REND_FRACTARA_STOCK=1 ./tools/check-fractara --live --duo --evidence .rend/qa/runs
~~~

The first command runs offline. The live commands use a private scratch checkout, a real desktop window and a touch browser. Each run keeps both screens at six points, four replayable cases, a JSON report and a local `index.html`. The checks read the winning quantity from the rendered digits and compare it with the actual drop and storage. They repeat the pickup receipt, restore a second checkpoint after collection, refresh the browser on the branch, edit a Blood source file, and check that two simultaneous attacks yield one kill. Each exported case runs 10,000 times offline. Keep each `.png.rendcase` next to its `.png` so replay can verify the screenshot too.

### Where setup time goes

Rend runs Go's build check for each pool and keeps validated seeder and gateway binaries per Fractara checkout and build mode. On one reviewed source revision, a temporary [Go overlay](../examples/fractara/server/local-build.ts) defers the cost of generating dungeon layouts until their first use. This outdoor hunt needs none. The Fractara checkout stays unchanged. A different source hash automatically uses stock Go code. Set `REND_FRACTARA_STOCK=1` to force the stock build for a comparison.

A private PostgreSQL cluster hosts a seeded template. New opens refresh it after ten minutes. The preview prepares at most one spare hunt, including both gateway connections when both players are present. It expires after 60 seconds. A player can use a ready spare once. A reset requested earlier may wait for preparation. If preparation fails, Rend opens a fresh world. The preloaded world, its database and the desktop tooling are local development costs.

`--resets 5` measures five pairs of hunts with alternating winners. Each pair waits for a spare before the first request and starts the second immediately after the first pickup. The raw report separates waiting for a spare, setup inside `play`, the four moves and the whole CLI invocation. This keeps prepared latency and sustained throughput visible separately.

## Local measurements

On December 23, 2026 an Apple M5 Pro ran the macOS window and a touch browser against Fractara `6c87c3875564` with warm build caches. The launch column includes getting both clients into one world. Each checkpoint copied 618 tables. Each row is one run. Other builds were running on the same machine during the last five runs.

| Browser and Go build | Launch | Checkpoint | Branch | Return |
| --- | ---: | ---: | ---: | ---: |
| Chromium, stock | 23.59 s | 845 ms | 7.30 s | 24 ms |
| Chromium, preview | 9.33 s | 782 ms | 2.49 s | 17 ms |
| Chromium, preview under load | 21.90 s | 3.76 s | 7.70 s | 64 ms |
| WebKit, preview under load | 16.87 s | 1.57 s | 3.76 s | 50 ms |
| Chromium, stock at `971f98f` | 31.01 s | 2.77 s | 13.74 s | 57 ms |
| Chromium, preview at `971f98f` | 19.86 s | 2.49 s | 4.74 s | 42 ms |
| WebKit, preview at `971f98f` | 28.78 s | 2.45 s | 4.43 s | 35 ms |

For agents, the useful question is how often a new hunt can start. The table gives medians within each preview run. The whole command starts a new hunt, selects, stuns, attacks and collects. Time spent waiting for a spare **before** launching the command is excluded.

| Browser | Pairs | Ready spare, reset | Ready spare, whole command | Immediate second reset | Immediate second command |
| --- | ---: | ---: | ---: | ---: | ---: |
| Chromium | 5 | 95 ms | 391 ms | 2.21 s | 2.53 s |
| Chromium under load | 5 | 159 ms | 594 ms | 3.62 s | 4.02 s |
| WebKit under load | 3 | 109 ms | 611 ms | 3.45 s | 3.85 s |
| Chromium at `971f98f` | 5 | 529 ms | 1.36 s | 4.39 s | 5.27 s |
| WebKit at `971f98f` | 3 | 329 ms | 908 ms | 3.99 s | 4.65 s |

The five preview runs each measured eight seconds of shared combat. They recorded 51.28 to 59.69 native swaps per second, 60 WebGL draws per second in Chromium and about 30 in WebKit. A separate busy run fell to 4.08 native swaps per second. Another sample failed the timing check because the native log missed part of the interval. The cause of the low outlier is unresolved. These are host submission rates. They cannot establish what a physical display presented.
