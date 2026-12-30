# How Rend runs a game

[Quickstart](../README.md) · [Verification](verification.md) · [Delivery](delivery.md) · [Roadmap](roadmap.md)

Add an enemy or change an input rule in the game’s Blood sources. Run a seeded playtest, inspect the result and take over a recording in a player. These operations share the same game rules.

All [playable examples](games.md) use the same [Blood session](../engine/src/pixels.blood). It reports which inputs to record, what to display and whether saving is allowed. The [clock](../engine/src/pacing.blood) turns display refreshes into fixed steps. The [Mac](../platform/native/macos/pixels.m), [web](../platform/web/pixels.mjs) and [portable](../platform/export/session.c) players pass the same state and input buffers to Blood. Each displays either a finished pixel surface or packets for the sprite or stage presenter. The [headless worker](../tools/pixels/worker/src/run.blood) reuses a world for successive seeds and skips drawing.

A renderer choice sets the [presentation requirements](../tools/export/projects/src/presentation.blood) and asset recipe. The [bindings](../tools/export/projects/src/player_text.blood) and [discovery checks](../tools/checks/src/contract.blood) apply to the whole catalog. Only presentation changes when switching renderers. The [live controls](../tools/export/projects/src/live_control.blood) operate on each player's recorded input and confirmed state. They can reconstruct a local branch without interpreting the contents of a game's world.

The smaller [Targets sample](../examples/targets/src/world.blood) tests input routing. The [interaction core](../engine/src/interaction.blood) tracks what the player saw, the game owns state and commands, and the [driver](playtesting.md) owns time, inputs and history. The [portable check](milestone-1.md) calls the same game through a bounded buffer.

The original [Wispwake preview](preview.md) remains available for earlier recordings and device experiments. Its [session adapter](../examples/wispwake/session.blood) calls the same game through the [checkpoint interface](../engine/src/checkpoint.blood). The macOS and Linux hosts dynamically load a native Blood library. The browser loads WebAssembly. The mobile and Windows shells interpret the same scalar Wasm module used by the browser in a session with those targets. Each host sends time and player input to Blood, validates the returned [checkpoint and draw packets](preview-protocol.md), then displays them. The development service never generates a game result itself. A fork may skip intermediate paint work and use the same Blood step that the live frame uses.

The [two-player Fractara preview](milestone-4.md) connects two Blood clients to one disposable Go server. The client game consumes private facts. The development adapter owns credentials, maps handles, snapshots local storage and coordinates the switch. Each real host has to render its own checkpoint again before the new server becomes active. A server fork is optional for a game. It requires a verifiable restore point from that game's server.

## What every game should get from Rend

A game author writes Blood gameplay, supplies assets and declares the capabilities the game needs. Rend should make that game playable, testable and shippable through the same commands as any other game. **A feature counts as reusable when a second game can use it without changing Rend.** The [Riftfall example](milestone-10.md) puts these goals to the test in a full game.

| Author provides | Rend should provide |
| --- | --- |
| Rules, input meanings, drawing and content | Native and web preview with hot reload, device input, presentation and measured exports for each supported target |
| A deterministic starting state and game actions | Headless execution of the same rules, seeded runs, recording, replay, inspection and disposable forks |
| Optional agent strategies, goals and observations | Fast parallel simulation, repeatable comparisons, failure cases and takeover in a real client |
| Game identity, save compatibility and selected capabilities | Packaging, size and memory checks, signed code and asset updates where supported, recovery and rollback |

The convenience should cost the author no per-game infrastructure. The runtime cost stays visible. Keep playtest workers and development tools out of exports. Account for every included capability and any reserved headroom. A small offline game can leave out the updater entirely. An update-enabled game should use Rend's installer without writing its own.

When a sample needs a missing capability, implement it in Rend, demonstrate it with the sample and exercise it independently in another project. Keep a platform-specific limitation visible until that path passes on the target. A one-off demo establishes feasibility.

## What ships and what stays on the development machine

| Artifact | Contents | Reason to change it |
| --- | --- | --- |
| **Shell** | Blood runtime code, package loader, selected device adapters, renderer, audio mixer, platform lifecycle, approved execution paths, and a known working starter package | A new native capability, incompatible interface, platform fix, or distribution requirement |
| **Game package** | Blood game rules, input decisions, UI, scenes, animation, content, save migration instructions, material definitions, and target-specific assets | An ordinary game change, including a new behavior when allowed |
| **Development tools** | Compiler orchestration, asset import, shader translation, tests, case library, profiling, build and release commands | Changes in how we build and verify the two artifacts above. These tools stay on the development machine. |

The shell runs **one game identity**. Each release binds a game ID, platform, channel, versions of required capabilities, and immutable package identity. A game can contain many zones, seasonal releases, or downloadable chapters. Publishing a different title gets its own shell and identity.

The native shell calls the game through the same interface whether the Blood code is linked or loaded. On web, compile the Blood parts of the shell to WebAssembly and keep browser bindings small. The test runner can substitute a virtual display and recorded replies without changing the game.

```text
real device or test driver              local fixture or real service
            │                                         │
     input and display events                    ordered replies
            └──────────────────┬──────────────────────┘
                         Blood session  ←→  case recorder
                               ↕
                     selected Blood game
                               │
                 ┌─────────────┴──────────────┐
          view and hit geometry         requested effects
                 ↓                            ↓
         display or inspector        live or replay adapter
```

## Choose a small session interface

Three approaches are worth distinguishing.

1. **Open and step.** A caller opens a session once and advances it with an ordered batch. This gives a test direct control over every step. A caller would otherwise have to implement seeking and diagnostics.
2. **Composable event tracks.** Each subsystem declares the events it consumes and produces. This helps schedule delayed replies and faults, but exposes too much ordering machinery if every game author has to compose a scheduler.
3. **A live session with history.** An agent can ask what was under a finger, seek to a moment, and retry the case. A large session interface could hide changes in time or external effects behind convenient calls.

**Recommendation.** Put the two operations at the execution seam. Keep typed events, scheduling, snapshots, and history in one session module. Build developer commands on top. A new event source changes one adapter. A new command uses an existing session. Game code never has to implement a debugger.

```text
open(package, start | checkpoint, capabilities) -> session | error
step(session, next_tick, ordered_events)        -> result  | error

result = { observations, requested_effects, interaction_map, view, state_digest }
```

This is protocol notation. Data can stay in owned buffers. A step does not imply copying a world, encoding JSON, creating every sprite, or writing a full checkpoint. The diagnostic view can be requested on demand.

### A single step

1. **Admit events.** The host sequences external inputs, viewport changes, lifecycle events, completed asset reads, and server messages. Stamp each with a logical tick and sequence. Bind a physical press to the presented frame that was on screen. Retain its hit geometry long enough to route it.
2. **Route input.** Use that frame's viewport, camera, clipping, draw order, focus, and capture. A semantic action resolves to real input through the same path. Stale or covered targets return an explanation. They never give an agent permission to call a hidden button.
3. **Advance.** Use a fixed logical clock, stable entity IDs and iteration order, and named, seeded random streams. Game code updates the world, UI, camera, animation clocks, and timers. Parallel jobs use a deterministic merge order. Real thread completion times enter as recorded events only if they matter.
4. **Publish.** Validate the state transition and its bounded output buffers, then publish the result. Queue external effects with stable IDs. A renderer that fails to present retains the previous interaction map and reports the failure. A render retry must never repeat a game step or a purchase.
5. **Observe.** Compute a canonical digest for the state and outgoing requests. Retain per-module detail when diagnosing a failure. A delayed reply re-enters through the first step. No untracked callback mutates game state.

Begin at 60 simulation ticks per second for the reference case. Render independently at the device refresh rate. Preserve input order within a tick. Record frame presentation, suspension, elapsed-time policy, and any dropped work that changes input or game behavior. A long pause produces an explicit resume event with a bounded catch-up policy. Headless execution advances logical time without sleeping.

A headless test must still perform layout, picking, and interaction-map publication. Use the captured presentation schedule when reproducing a failure. For generated tests, define a virtual display schedule. Animation that can change hit testing is part of the replayable state. Rendering may interpolate appearance without mutating it.

## What belongs in Blood

- **Game rules and game UI** use ordinary Blood with explicit state. Keep the deterministic module free of ambient access. Request work by returning values. Use typed effects and supplied implementations for necessary clocks, files, and external adapters. Blood's [package permissions](https://github.com/anomalyco/blood/blob/v0.0.26/docs/guide/packages.md) and [effect system](https://github.com/anomalyco/blood/blob/v0.0.26/docs/guide/effects.md) help enforce the design. Check the full dependency graph and foreign bindings too.
- **Portable package interface** starts with a small versioned exchange of input batches, commands, view data, and checkpoint bytes. Use explicit widths, lengths, limits, byte order, and error codes. Keep native handles, object layouts, live closures, and device pointers out of that exchange. Validate the whole batch before using it. Reacquire views after WebAssembly memory growth.
- **Execution adapters** first compare directly linked Blood with Blood compiled to WebAssembly. Native shells can interpret the portable module without JIT when supported. Browsers can instantiate the same logical game module. Statically include code when a platform requires it. Keep one game source and compare outputs on both paths.
- **Platform bindings** are small and replaceable. Allow C ABI bridges, OS startup glue, or vendor SDK calls where required. Keep rules and content decisions in Blood. Use [Blood's foreign-function guide](https://github.com/anomalyco/blood/blob/v0.0.26/docs/guide/ffi.md) to keep exports separate from ordinary functions shared by tests.

Start with one game module per session. Pass a batch per tick and a compact view per presentation. Keep high-volume operations such as sprite expansion, clipping, texture upload, mixing, and text shaping on the host. Profile before moving a rule into the shell, since doing so could make its next update require a platform release. Avoid one cross-runtime call per entity or glyph.

## Module ownership

| Module | What its caller asks for | What stays inside |
| --- | --- | --- |
| Session | Open a start point and advance events | Logical clock, ordering, state lifetimes, checkpoint scheduling, comparisons |
| Interaction | Hit-test a presented view or resolve a semantic action | Layout, text metrics, camera transforms, focus, gestures, occlusion, cancellation |
| Presentation | Draw or inspect a view | Batching, materials, atlases, culling, GPU resources, readback, missing-feature fallback |
| Host effects | Submit requests and supply results | Local files, platform lifecycle, audio, device inputs, network transports, denied effects during replay |
| Packages | Check, stage, activate, recover | Compatibility, update policy, verification, storage limits, reversible state migration |
| Tools | Build, play, inspect, prove, replay, export | Project discovery, asset cooking, caching, diagnostics, structured results, isolated worlds |

Keep the Fractara gateway protocol, equipment rules, map data, NPCs, and test-world adapter in Fractara's game package or test harness. The core should understand an effect ID and an ordered reply without knowing what a Rift Mote is. Retain the existing Go server's authority over attacks, movement, inventory, and rewards.

## The graphics path

Start with one sprite batch, one text run, one world camera, an independent UI camera, and one custom effect. Add atlas regions, tile layers, particle emitters, lights, masks, and offscreen passes as the reference game uses them. Make coordinate spaces explicit. A 2D layer may sort by layer, ground position, then stable ID. An elevated sprite can move visually without moving its ground anchor.

Use a world transform, a view and projection, a mesh or sprite draw, and a material as the durable vocabulary. Orthographic projection and sprite quads are the default. Depth testing, perspective, mesh skinning, and 3D physics can be separate features. Do not make every 2D sprite pay for a 3D scene graph.

**Shaders are source assets.** Support authored vertex and fragment programs, typed material parameters, textures, and offscreen effects. Start with a stun outline and water distortion. Give both deterministic time inputs and a simple fallback. Compile and reflect bindings during development and export. Validate a new pipeline before replacing the old one. Record the source hash, compiler version, target profile, and generated variants. Track shader variants and pipeline creation time in release reports.

For the first comparison, try a thin native GPU adapter with SDL3 and a WebGL 2 browser adapter. Exercise Metal, Vulkan, and Direct3D 12 through the native path where available. Compare a shared shader source translated offline against the two reference effects on each backend. [SDL's GPU documentation](https://wiki.libsdl.org/SDL3/CategoryGPU) describes the native shader formats. [Sokol's shader tooling](https://github.com/floooh/sokol-tools/blob/master/docs/sokol-shdc.md) illustrates translation to browser and native formats. These are candidates. Prove the chosen compiler, reflection layout, target licensing, and generated pixels before adopting any dependency.

Test actual GPU output against per-backend reference images with documented tolerances. Keep a separate exact comparison for logical draw order, material inputs, interaction geometry, and commands. Mobile backgrounding, device loss, text input, accessibility, controller reconnect, and surface resize belong in platform tests from the first playable scene.

## Project layout to try

```text
engine/           Blood session, interaction, presentation and package modules
platform/         Host adapters and packaging for public targets
tools/            Commands, asset processing, verification and benchmark drivers
examples/tiny/    Offline game with no network dependency
contracts/        Versioned data formats, compatibility fixtures and test vectors
```

Keep licensed console code and Fractara's private assets in their authorized projects. Each game should contain human-editable sources, named scenes and assets, capability choices, assertions, and a lockfile. Generated textures, binaries, machine-local paths, credentials, and build caches stay out of source control. Prefer one small file per independently edited asset or scene fragment, with stable IDs and a deterministic merge order.
