# Saves larger than a word

Typed games on the web and native Apple silicon players can opt into [Phase 2C](engineering-plan.md#durable-saves). Games with just `mac` and `web` keep their single-word profile. To save an inventory like [Satchel](../tests/games/satchel/src/satchel.blood), use this setting in `export.json`.

```json
"save": { "mac": "SatchelTrial", "web": "satchel.trial", "words": 16, "schema": 2 }
```

Choose a stable game ID and keys. Reserve 1 to 1,023 unsigned words, including a positive schema in the first word. Set `tape.profile` to zero or omit it. This first implementation reserves the engine message buffer for the save. The project reader rejects combinations with a dynamic screen, fingers, wheel, text, downloadable pictures or a game message queue. SDL exports and Mac update trials cannot yet carry this slot.

## How a run starts from a save

Implement three callbacks on `rend.play.Game`. See [the bag](../tests/games/satchel/src/bag.blood) for range checks, inventory validation and a five-word to sixteen-word upgrade.

1. `restore(mut w: Self, words: [u32]) -> bool` reads a supported schema into the fresh world. Return false if data is invalid. Rend calls it after reset, before drawing, stepping or asking a bot. With no save, reset alone supplies the starting state.
2. `snapshot(w: Self, mut words: [u32]) -> u32` writes the current schema and payload and returns their total length. At startup Rend reloads this result after reset and requires an identical second snapshot before a migration can be stored.
3. `checkpoint(w: Self) -> bool` signals a safe save point such as clearing a room. Only live play can request a write. The player copies the words before the next tick. If a write is busy, the latest waiting checkpoint replaces the previous waiting one.

**Recordings contain the original opening words.** Keep private data and credentials out of them. Engine message 7 is reserved for input zero. Opening the session applies it once. Replaying, forking or practicing uses the recording without reading or writing the local slot. A fresh run with no save needs no message. Keep the original build for recordings whose rules or world layout have changed.

## Player storage

The [web player](../platform/web/save-store.mjs) uses an IndexedDB transaction per commit. It keeps the two newest intact saves and one per other schema, up to eight generations. The [Mac player](../platform/native/macos/pixel_saves.h) keeps two files in Application Support under the game ID. A serial queue writes, syncs, reads back and renames the replacement. An earlier schema can age out after another checkpoint on Mac.

Both check the game, slot, generation and contents. An intact newer schema blocks the old player. A damaged newest generation can fall back to an earlier intact one. An unreadable slot with no usable copy stops startup. A writer that lost a race cannot overwrite the winner.

```sh
./tools/checks/run bounded                   # startup, migration, replay and input-zero fork
./tools/checks/run bounded --browser --mac   # disposable Chromium, WebKit and Mac players on Apple silicon
node --test tests/pixels/save-store.mjs      # transaction failures and competing writers in a test store
./tools/checks/run saves                     # the separate update-store prototype and process kills
```

## Update-store prototype

The original experiment uses game message 16 with the first press. It tests an independent file store for update trials. Its request and reply protocol belongs to the experiment alone.

[`saves.blood`](../tools/export/projects/src/saves.blood) keeps generations in the [store used for updates](../tools/export/projects/src/store.blood), in a folder of its own. Each generation is written, synced and read back. It counts once `state.json` names it, which is a single rename.

- `saves_commit` names the generation it follows. A writer with an older number gets `Stale` and changes nothing. A second process cannot open the folder while the first has it.
- `saves_load` checks the hash, game, slot and schema. It falls back to an earlier generation and lists what it skipped. If none is usable it reports that recovery is needed and leaves every file alone.
- `saves_commit` first reads every generation in the slot. The new one stays with the newest readable one before it and the newest readable one of every other schema. An older build asks for its own with `through`. Damaged, missing and oversized generations are dropped once the new save counts.
- If no generation is readable, `saves_commit` refuses and changes nothing. If one of them fails to read for any other reason, such as a disk error, the commit removes nothing. A slot holds eight generations, so if the error stays, saving stops with a message once they are used up.
- A damaged list of saves is refused as a whole, for every slot, and left as it is.
- `saves_upgrade` gives a copy to a headless machine of the new build and requires the result to read back unchanged. The caller commits it afterwards.

## What remains

The [Mac crash test](../tests/games/bounded_crash.m) kills a disposable writer on either side of the rename and reopens the result with the player. The update-store test also kills processes during writes. Neither establishes power-loss safety. Test quota and disk exhaustion, suspension and physical devices before claiming support there. Activating a build and its save together and rolling both back belong to the [update trial](../tools/export/projects/src/installation.blood).
