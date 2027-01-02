# A trade with a lost reply

Run from the root of Rend on a local machine. The only required tools are those for a native Blood build. The hunt uses synthetic players and loopback sockets. Choose a new folder for each run.

```sh
mkdir -p .rend/qa
./rend blood build hunt.main --release -o .rend/qa/hunt
.rend/qa/hunt run .rend/qa/skitterer reply
.rend/qa/hunt replay .rend/qa/skitterer/offline
.rend/qa/hunt sheet .rend/qa/skitterer/offline .rend/qa/skitterer/hunt.svg
```

For the portraits and Skitterer on the sheet, run `./rend blood run fractara_recipe.main` first with the [local art](../../../docs/milestone-3.md). The sheet works without it. Keep the art, recordings and stores local.

## What plays

The supervisor launches two headless Blood players and a separate Blood authority. Each player owns one TCP connection and drives the [Fractara cartridge](../src/logic.blood) through `fractara.simulate`. The players use their own checkpoints. They receive a public outcome, their own bag and only the winning player's private drop. The three item controls and item slot belong to this game adapter. The existing browser and Mac windows still play the [Go fixture](../../../docs/milestone-4.md).

| Turn | Key | Result |
|---|---|---|
| 1, 2 | T, T | Rowan and Briar select the same Phase Skitterer. |
| 3 | B | Rowan throws Bolas. Rowan has two left and Briar has three. |
| 4 | A | Briar attacks the stunned foe. Only Briar sees the drop. |
| 5 | P | Briar picks up 24 Rift Motes. |
| 6 | F | Briar spends all 24 to craft item 42. |
| 7 | G | Briar gives the item to Rowan. This is Briar's fifth order. |
| 8 | E | Rowan equips it. Both clients observe the same owner. |

Each turn contains one active input and one idle input. The clock advances by action, so waiting for a connection spends no stun time. Both clients keep their inputs and the 32 encounter words for each turn. The fight follows the [practice](../hunt.json) reward and stun. The Go fixture rolls its own quantity. Compare its winner's bag to its actual drop.

## How the interruption works

Within one private world the ID is the actor and that actor's consecutive order number. New orders and both bags enter one replacement file. A repeated ID must have identical terms and returns the original receipt. A writer holds an exclusive lock. Reopening replays the whole book before accepting a connection. The store replaces the entire small history on each new order, following the [trade experiment](../../../tests/fixtures/trade). Its cumulative write volume grows quadratically.

| Mode | When the authority dies | Receipts on reopen | Owner on reopen |
|---|---|---|---|
| `clean` | Runs uninterrupted | No restart | — |
| `partial` | Half the draft written | 6 | Briar |
| `before` | File synced, before rename | 6 | Briar |
| `after` | Renamed, before directory sync | 7 | Rowan |
| `reply` | Directory synced, before either reply | 7 | Rowan |

The supervisor requires signal 9 and reads the closed store before starting the replacement. A timeout, crash at a different turn or normal failure cannot stand in for it. Each surviving player observes EOF, reconnects and resends its pending packet byte for byte. The replacement checks the expected resume point. The supervisor checks the attempt files and every receipt of the old prefix. The [independent audit](src/audit.blood) checks all eight transitions against explicit expectations, including who saw the loot, the amount actually collected, the reconnect control and both inventories. Once both clients have seen the equip, no pending order remains.

## Replay and fork

Copy just the three files in `offline/` to another folder and use `hunt replay FOLDER`. Version 2 stores canonical JSON inside one bounded zlib stream per file. The server records every order and resulting world, the crash point, the number of restored turns and both attempts. The players each record keys, sent and retried orders, answers, observed inventory and checkpoints. A truncated or extra stream, changed order, wrong checkpoint or missing turn fails the command.

[Replay](src/replay.blood) has no file, network, process or clock access. It starts from empty bags, regenerates requests from the inputs, checks the authority's results and feeds each recorded answer back to the correct client. A crash before publication discards an in-memory draft. A later crash requires the identical receipt on retry.

The fork gets new clients and its own empty in-memory ledger. It changes only Briar's fourth input from Attack to Bolas. The target is already stunned, so no request is sent. Both players still consume all eight keys. Pickup, craft, trade and equip have nothing to act on. The branch stays at three accepted orders. The command reports the first changed order, both worlds and input count. The live harness rereads the original store after the fork.

## Repeat and measure

```sh
BLOOD_NO_VERDICT_CACHE=1 ./rend blood test examples/fractara/hunt --engine native
.rend/qa/hunt measure .rend/qa/series 835
cat .rend/qa/series/results.tsv
```

One series runs the five modes serially, rotating their order. With 835 series this produces 4,175 fresh worlds, including 3,340 kills and 10,020 pickup, craft and trade orders in interrupted worlds. No failure is dropped. The last pass rereads the stored samples, both clocks, the book, all three recordings and the fork. It checks every run again before writing the table.

- `trade_to_equip_ns` starts at the earlier client's input for turn 7 and ends when the later client has applied turn 8. It includes the trade itself, the interruption, supervisor checks, replacement, reconnect, retry and a newly accepted action. The same interval is measured in controls. The recovery limit is 5 seconds at p95. Each row uses nearest rank.
- `live_ns` includes process launch, the eight turns and orderly shutdown. `replay_and_fork_ns` measures the in-memory comparison after reading and auditing the recordings. Eight decisions cannot prove the minute-long fork target.
- `raw_bytes` and `tape_bytes` count all three uncompressed and compressed recordings. The separate store and diagnostic files are outside these counts. No active-hour rate follows from an eight-turn encounter.

This is an opt-in game fixture. A private folder and an assigned local port stand in for world and seat identity. The test exercises process death on a working filesystem, with the players still running. It cannot prove survival of a power cut, a lost disk, a client restart or concurrent authorities. It leaves short rooms unchanged. For the separate 16-player, transport and device targets see [the engineering plan](../../../docs/frontier-targets.md#online-play-and-recovery).

## Sixteen hunters on an impaired link

Build the same executable as above. Start a fresh local world with 16 separate Blood clients. A positive seed selects **150 ms round trip and 5% loss in each direction**. Seed zero is an unshaped control.

```sh
H=.rend/qa/hunt
D=.rend/qa/party-example
"$H" party "$D" reply 51
"$H" party-sheet "$D" "$D/hunt.svg"
cp -R "$D/offline" "$D-tapes"
"$H" party-replay "$D-tapes"
```

The authority and clients use UDP on loopback. Each seat keeps one port for the whole hunt. A private folder supplies the port numbers. A per-hunt identifier in every packet keeps late traffic from an earlier user of a recycled port out of the new hunt. Every request, reply, rejoin prompt and acknowledgement follows the same [link rules](src/party_link.blood). A seeded draw for each packet, seat, direction and server generation decides loss before send. Survivors carry a same-host monotonic send time. The receiver holds them until at least 75 ms after send. Actual turn times include scheduling, 60 Hz polling, retransmission, waiting for the last player and storage. Loss fluctuates around 5%. This fixture assumes trusted local processes and clocks. It does not authenticate an Internet peer.

Rowan and seats 3–16 select the Skitterer on turn one. Briar selects it on turn two. The fifteen throwers each spend one Bola on turn three. Their orders all see the same pre-volley state. Briar finishes the fight, collects the private drop, crafts and gives the item to Rowan, who equips it. The extra hunters use Rowan's encounter avatar. Every seat has its own input sequence, bag, checkpoint, socket and recording. The [rules](src/party_rules.blood) apply the eight batches atomically. There are 36 non-idle orders in all.

The server sends only the last committed private view while a single writer task saves the next batch. Every client repeats its outstanding input until it receives the next numbered turn. When the authority dies, all 16 clients stay alive. The replacement reopens the book and binds a fresh ephemeral port. A new generation number asks each player to reconnect. The new port must match the published replacement address. Old-generation traffic cannot fill a slot. The clients take the game's offline and reconnect transitions and resend the same orders. A post-publication retry must recover the original turn without another write. All 16 must acknowledge turn eight over the impaired link.

The [independent inventory check](src/party_audit.blood) compares all 128 client frames with the expected ledger, private drop and all 32 checkpoint words. The [offline reader](src/party_record.blood) requires one authority tape and all 16 client tapes. These contain every game input and applied result, including the lost reply and exact retry. They omit redundant network transmissions. [Replay and fork](src/party_replay.blood) run from reset with no live services. Changing only Briar's fourth key leaves all 16 hunters without Motes or items. The original still ends with Rowan equipped.

### Compare runs

```sh
"$H" party-measure .rend/qa/party-five 1
"$H" party-summary .rend/qa/party-five 1
# Optional longer stress run with 16 independent worlds at a time
"$H" party-measure .rend/qa/party-stress 835 16
```

Each series rotates through the five crash modes. Workers partition the numbered series and keep separate processes, ports and storage. The default is one worker. Use one for latency comparisons and record concurrent load when interpreting stress runs. Every mode and seed must be present for the final table. The summary rereads the original meters, trade attempts, interrupted and final books, recordings and fork. It counts each accepted order once. A full 835-series run has 3,340 interrupted worlds and 10,020 pickups, crafts and trades in those worlds.

- **Recovery** runs from the first turn-seven input through the last applied equip. The maximum gap includes joining, turn barriers and crashes.
- **Server work** is wall time inside each completed 60 Hz receive, process and send iteration. It excludes pacing sleeps, the interrupted iteration and final acknowledgement-only exit. The separate submit timer includes the writer's game rules and storage or deduplication. It counts eight completed calls per hunt and excludes the call killed in flight.
- **Traffic** charges all attempted packets, including drops, final acknowledgements, hunt identifiers, timestamps and IPv4/UDP headers, to each seat's first input through equip interval. Rates are bytes per second. Recording sizes cover all 17 compressed files.
- **Scope** is eight action turns. The [fixed targets](../../../docs/frontier-targets.md#online-play-and-recovery) for movement, sustained recording rate, minute-long forks and three 30-minute matches per transport require other workloads. A 60 Hz network loop does not imply 60 durable actions per second. The ordinary short rooms and players have no dependency on this game fixture.
