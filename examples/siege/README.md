# Fractara · The Siege of Emberfall

A local battle for the native Mac player, browser and command line. Four hundred Citadel defenders have one minute to hold the western gate against six hundred invaders. The player commands the defenders with three area abilities.

## What counts as a siege

- Each of the 1,000 fighters has a position, health and combat state. The opening view shows both formations at the same time. A battlefield effect or a reserve in a queue does not count as a fighter.
- Blood runs the same encounter in all three players. An agent can advance a fight without a window or a clock, compare decisions from the same state and reproduce a selected outcome.
- Compare identical inputs in native and WebAssembly builds. Check both game state and the rendered images. Keep host submission timing separate from display refresh.
- Record launch, steady-state work, peak physical footprint and package size independently. Time headless decisions separately from drawing.

This is a self-contained encounter. No production character, gateway, database or inventory is involved. The [shared Skitterer encounter](../../docs/milestone-4.md) remains the local multiplayer and server-fork example.

## Art

The new Emberfall terrain was generated for this example with Fractara's stone-arch Citadel as the architectural reference. The western wall, tree line and tents belong to the background. Units, hit effects and interface are separate. The build reads Fractara's existing unit and item artwork from a local checkout. Generated game textures stay in `.rend/`.
