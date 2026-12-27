# Saves larger than a word

**Experimental.** This prototype covers part of step 2C of the [engineering plan](engineering-plan.md#durable-saves). No player, installer or `save` setting uses it, and its files may change without an upgrade.

```sh
node tests/games/saves.mjs            # everything
node tests/games/saves.mjs crash      # or some of store, damage, crash and game
```

## How a run starts from a save

A save is up to 1,023 unsigned words. The first is the game's schema. The game's Blood code reads, checks and upgrades the rest. [Satchel](../tests/games/satchel/src/satchel.blood) shows both sides.

1. The host sends the save as message 16 with input zero. The game loads it in `receive`, before the first `step`.
2. The game answers in `send`. Request 1 is a save point and holds a new save. Request 2 returns the starting save in the current schema. Request 3 refuses it, with reason 1 for a newer schema and 2 for anything else it cannot read.
3. The recording keeps message 16 like any other [message](worlds.md#hear-from-a-server). The tape format, the 32-bit profile and the session are unchanged. Replay and fork need no store.

The recording holds the whole starting save, so a game must put nothing private in it.

## How a save reaches the disk

[`saves.mjs`](../platform/updates/saves.mjs) keeps generations in the [store used for updates](../platform/updates/files.mjs), in a folder of its own. Each generation is written, synced and read back. It counts once `state.json` names it, which is a single rename.

- `commit` names the generation it follows. A writer with an older number gets `StaleSave` and changes nothing. A second process cannot open the folder while the first has it.
- `load` checks the hash, game, slot and schema. It falls back to an earlier generation and lists what it skipped. If none is usable it reports that recovery is needed and leaves every file alone.
- `commit` first reads every generation in the slot. The new one stays with the newest readable one before it and the newest readable one of every other schema. An older build asks for its own with `through`. Damaged, missing and oversized generations are dropped once the new save counts.
- If no generation is readable, `commit` refuses and changes nothing. If one of them fails to read for any other reason, such as a disk error, the commit removes nothing. A slot holds eight generations, so if the error stays, saving stops with a message once they are used up.
- A damaged list of saves is refused as a whole, for every slot, and left as it is.
- `upgrade` gives a copy to a headless machine of the new build and requires the result to read back unchanged. The caller commits it afterwards.

## Old recordings

A schema change also changes the world, so the game needs a new tape magic. Keep the released module to replay its tapes. The test replays one with the old module after deleting its source.

## What is missing

- The save arrives with the first input. The opening picture and a bot's first decision still show a fresh bag, and a rematch needs the message again. A real interface should pass it to `reset`.
- `load` also falls back when the newest save merely fails to read for a moment. `skipped` says so, but a host that plays on starts a second line of progress, and a later commit without errors removes the save that was passed over. A real host should offer to try again first.
- Only the test acts as a host. There are no web, SDL or Mac saves, and the native Mac player and `./rend devices` refuse games with messages.
- Killing a process does not test a power cut. Browser storage, a full disk on real hardware and Windows are untested.
- The old build and its save are not yet activated or rolled back as a pair by the [update trial](../tools/pixels/updates.mjs).
