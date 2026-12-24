# Fractara · The Siege of Emberfall

A local battle for the native Mac player, browser and command line. You have one minute and three spells to hold the western gate.

## Command 100,000 fighters

[Grand Siege](../../docs/grand-siege.md) starts with 40,000 defenders and 60,000 invaders. Point at the battle and press **V** twice to see individual fighters at 12×. Press **T** to follow one, or **Z** to rewind five seconds and change a spell.

```sh
./rend siege --grand demo
./rend siege --grand demo --save grand.html
./rend siege --grand playtest --agent
./rend siege --grand watch examples/siege/cases/grand.json --target web
```

Use the matching roster for each recording. Version 3 uses `--grand`, version 2 uses `--legion` and version 1 uses the default game.

## Watch 10,000 fighters

From the Rend root, start [Emberfall Legions](../../docs/legions.md) with a roaming camera or take on the hardest seed from the first 10,000 commanded battles.

```sh
./rend siege demo
./rend siege demo --target web
./rend siege --legion native --seed 2545
./rend siege --legion watch examples/siege/cases/rescue.json
```

The demo opens on 4,000 guards and 6,000 invaders. **T** follows a fighter near the pointer. **H** hides the controls. Press **Space** to pause and **L** to compare the lighting. Click the clock after the battle to replay a moment, then press **A** to take command. The [agent guide](../../docs/legions.md#test-a-defense-without-graphics) covers fast headless searches and sweeps.

## Play the original 1,000-fighter siege

Four hundred Citadel defenders face six hundred invaders. Their recordings and the Legions recordings use separate versions.

Run these from the Rend root. The first opens the two players on a Mac. The second shows a complete winning defense. The last runs a batch without loading any graphics.

```sh
./rend siege
./rend siege watch examples/siege/cases/hold.json
./rend siege search --at 600 --ticks 300 --trials 1000
```

Press **Space** to begin. **1** rallies guards, **2** calls down fire and **3** freezes enemies. Click to cast. **A** toggles the agent, **Z** rewinds five seconds, **.** steps while paused, **F** toggles extra motion frames and **R** resets. See the [play and test guide](../../docs/milestone-9.md) for setup and the agent protocol.

## What counts as a siege

- Every fighter has a position, health and combat state. The opening view shows both formations at the same time. A battlefield effect or a reserve in a queue does not count as a fighter.
- Blood runs the same encounter in all three players. An agent can advance a fight without a window or a clock, compare decisions from the same state and reproduce a selected outcome.
- Compare identical inputs in native and WebAssembly builds. Check both game state and the rendered images. Keep host submission timing separate from display refresh.
- Record launch, steady-state work, peak physical footprint and package size independently. Time headless decisions separately from drawing.

This is a self-contained encounter. No production character, gateway, database or inventory is involved. The [shared Skitterer encounter](../../docs/milestone-4.md) remains the local multiplayer and server-fork example.

## Art

The new Emberfall terrain was generated for this example with Fractara's stone-arch Citadel as the architectural reference. The western wall, tree line and tents belong to the background. Units, hit effects and interface are separate. The build reads Fractara's existing unit and item artwork from a local checkout. Generated game textures stay in `.rend/`.
