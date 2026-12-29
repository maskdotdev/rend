# The frontier plan

[Quickstart](../README.md) · [Architecture](architecture.md) · [Roadmap](roadmap.md) · [Delivery](delivery.md)

**A Rend game is a pure function over one flat block of memory, so the engine can play it thousands of times between two frames.** Every ambitious feature below follows from that. Engines built on object graphs, floating point physics and wall-clock callbacks would have to break their existing games to follow.

This plan came from three independent proposals, a round of criticism and a day of tests at `639e13b`. Each number is marked **measured** (run on December 25, 2026, on an i7-13700K under Linux with Clang 19), **documented** (from this repository, on an Apple M5 Pro) or **estimated**.

## What developers should not believe

| Demo | Target | Today |
| --- | --- | --- |
| **Save the file, see a thousand playthroughs.** Edit a rule and watch win rates, deaths and choices shift. | Under 1 s from save to a comparison of 1,000 full runs | **About 1.0 s** on six cores, down from 2.3 to 3.5 s (measured). [Try it](pixels.md#see-what-an-edit-changed). |
| **Draw the difficulty curve you want.** The engine searches for the rules that produce it. | An answer in under 45 s | **40 to 42 s** for Driftline on five busy cores (measured), for three settings confirmed on fresh seeds, built from source and checked. [Try it](pixels.md#make-it-as-hard-as-you-want). |
| **The link is the moment.** Open a URL inside a stranger's boss fight, one second before they died, and take over. | Playable on a phone in under 1 s | A short Riftfall loss is 120 bytes and a full win is 15.9 KB (measured). The game itself is 995 KB. No phone has been tested. |
| **The same battle everywhere, bit for bit.** | 100,000 units shared by a Mac and a browser, sending only inputs | Runs at 120 Hz on one Mac in under 28 MiB (documented). No networking exists. |
| **Ask a new question about every game ever played.** | A million sessions replayed in under 10 minutes | 2.1 ms of CPU time per Riftfall run (measured), so about 6 minutes on six cores (estimated). |

One core can simulate about 38,000 Riftfall ticks in a single 60 Hz frame. That is ten minutes of play.

## Decisions

**1. One contract, with a typed world.** The world is an ordinary Blood struct with fixed-size arrays and no pointers.

```blood
// A sketch. Names will change.
@repr(C)
pub struct World { tick: u32, seed: u32, hero: Hero, foes: [Foe; 512] }

pub fn reset(mut w: World, seed: u32, profile: u32)
pub fn step(mut w: World, input: rend.Input)
pub fn draw(w: World, before: World, blend: u32, mut out: rend.Draw)
```

A prototype with 1,024 typed actors came out as one 24,592-byte block and rewound to identical bytes. It took 0.93 µs per tick natively, against 2.29 µs for the same rules on a hand-indexed `[u32]`. In Wasm the loop style decides. Copying each actor out and back took 2.81 µs per 1,024 actors, updating it in place took 1.54 µs, and the hand-indexed version took 1.80 µs (all measured). The compiler writes the field layout into a C header, which gives the inspector and save migration real names. The world type implements the trait itself, because Blood 0.0.19 has no associated types. A bot keeps its notes outside the world, since a replay runs no bot and would end in a different world. Practice, sound and touch become optional parts. We rejected a general entity system because a snapshot would no longer be one copy.

**2. Rules use integers or fixed point.** Drawing, bots and hosts may use floats. This costs little today. Only Riftfall's scout bot and the engine's pacing clock use them.

**3. Games return a draw list.** [It exists](drawing.md). A game fills one flat list of 32-byte quads, and the host draws all of them with one call at the full resolution of the screen. In Wasm a flock of 100,000 birds takes 0.5 ms a tick and 1.3 ms to write as quads (measured). The CPU rasterizer stays, both as the reference that checks the GPU and as the smallest thing to ship. It already draws 100,000 fighters in 1.7 ms (documented). The [reference for quads](../platform/quads) was written from the document alone, by someone who had not seen the shaders. That found two places where the two disagreed.

The rasterizer cannot run a game's own material, so tools use [a second CPU path](games.md#see-it-without-a-window). It compiles the GLSL itself into WebAssembly, four pixels at a time, and draws a 960 × 540 frame of Driftline in 30 ms (measured). On one test loop that took 24 ns per pixel. Scalar JavaScript with the same 32-bit rounding took 133, and Blood's `shader` package, which has no textures, took 8,000. [The same reader](../tools/shade/glsl.mjs) now also [writes Metal](../tools/export/projects/src/metal.blood), so GLSL ES 3.00 stays the one language for shaders.

**4. We write thin GPU backends.** Blood's `gpu` package is a contract and a simulator with no drivers. WebGL 2, OpenGL with OpenGL ES, and Metal are here, at 200 to 360 lines each. Add Vulkan for Android, Linux and Windows only if a phone shows that OpenGL ES costs pictures, then WebGPU when something needs compute. `sokol_gfx` is acceptable as Windows scaffolding. Bundling Dawn or wgpu would dwarf a 25 KB game.

**5. Native code at install, interpreted rules for updates.** The interpreter is about 26 times slower than native, but costs only 0.07 ms per tick with 768 actors (documented). At 100,000 units that becomes roughly 27 ms on a phone (estimated), so large battles get data updates only. A game must pass a device budget to opt in.

- **Android.** Google Play [allows code that runs in an interpreter](https://support.google.com/googleplay/android-developer/answer/16559646?hl=en) and bans downloaded native code.
- **iPhone.** Ship data updates by default. Apple's [developer agreement](https://developer.apple.com/support/terms/apple-developer-program-license-agreement/) allows interpreted code within conditions, while [guideline 2.5.2](https://developer.apple.com/app-store/review/guidelines/#software-requirements) restricts downloaded code that changes features. Only a real submission will settle it.
- **Trust.** An update carries signed expected results. The device replays them and refuses a mismatch. Use platform cryptography, since Blood's is unaudited.

**6. Recordings replay under the rules that made them.** They are never migrated. Saves are, using the generated field names. Old rules therefore have to stay available, so load them on demand and keep them out of the download budget.

**7. Share inputs over the network.** Use rollback for small worlds, where eight ticks and a restore cost about 4.5 µs (estimated from measured parts), and lockstep for large battles.

**8. 3D is in the plan, last.** It uses the same rules, replays and draw list, with fixed-point simulation, art baked from Blood models and very large crowds. We are not chasing Unreal's look.

## The quality gate

An automatic fun score does not work. We gave one generic search bot, which knew nothing about the rules, a deliberately dull 145-line dodging game and two of ours.

| Game | Moments where the choice mattered | Variety of input | Does removing an input hurt? |
| --- | ---: | ---: | --- |
| Dull dodging game | 85% | 1.9 bits | Yes, every input |
| Riftfall | 91% | 4.2 bits | Barely |
| Quiver | 3% | 0.5 bits | One key only |

The dull game passes, Quiver fails, and the test that deletes a mechanic would have flagged Riftfall. This was a small probe with 2 to 10 seeds per game and a progress score chosen by hand. In Riftfall the bot appears to have picked the Breach challenge, so its result says little about the main run. It is enough to rule out trusting a number. The gate has three layers.

1. **Broken. The machine decides.** Crashes, unwinnable seeds, dead ends, missed frame budgets and differing results between native and Wasm. [`./rend check`](pixels.md#check-that-it-is-not-broken) does this, except for frame budgets. It names seeds that nobody won and leaves the verdict to you.
2. **Flat. The machine reports.** Skill curves, dominant inputs, unused mechanics, and how differently seeds play. These start a conversation. They never add up to a score.
3. **Dull. People decide.** [`./rend share`](games.md#let-people-play) puts a game on a phone and keeps every run. `./rend runs` shows who started another run, who left halfway and what they marked, and names up to five moments to look at. There is no form, because the first one we tried got in the way of playing.

[Games worth playing again](fun.md) lists the checks in each layer, the evidence behind them and the reasons to return that Rend refuses to reward. In one study, agents that improved games against automatic checks raised the score and lowered human ratings, so no check may become a goal for the authoring agent.

Gate bots are pinned, use fresh seeds and live where the authoring agent cannot edit them. At least one must play from the picture with human delay, because a search bot sees through a screen no person could read.

## Phases

Each phase ends when its test passes.

| | Phase | Exit test | Frozen or removed |
| --- | --- | --- | --- |
| 0 | **Reproducible.** Compiler check, CI, license. | A clean Linux container clones, builds and passes `./tools/check` in CI | New games and milestones stop |
| 1 | **The one-second loop.** The first public demo. | Under 1.0 s from save to a paired-seed comparison of 1,000 Riftfall runs, on Linux and Mac | |
| 2 | **One contract.** Done, except for the siege window. | Quiver, Riftfall, Foxfire and Driftline all support `run`, `dev`, `playtest`, `test`, `fork` and `export` (done). All ten Riftfall recordings verify (done). Riftfall costs at most 0.5 µs per tick native and 1.25 µs in Wasm (0.44 with its bot and 0.60, measured on Linux). An empty game exports under 32 KB (done, [the Moth](worlds.md) takes 29.3 KB). | Cabinet and the arcade contract left the engine. Targets, Sunskip and Wispwake are frozen. The siege bridge stays until the shared player [draws on two cores](#start-here). |
| 3 | **Evidence and tuning.** The gate, a [field-level time machine](worlds.md#find-out-why) (done), [curve search](pixels.md#make-it-as-hard-as-you-want) (done) and [playtests with people](games.md#let-people-play) (done). | The search hits a drawn curve within 45 s (done). Two games change because of what people did in them, and the next runs show whether it helped. The [three predictions](fun.md#the-test-of-these-ideas) stay advisory until someone rates the blind variants. | New JavaScript tools |
| 4 | **Real devices.** The existing CPU surface on native hosts. | The [same digest](games.md#play-the-same-on-every-device) after 10,000 ticks on a physical iPhone, an Android phone, Windows, Mac, Linux and two browsers. The computers and browsers agree in every bit, for every game that builds there. So does Chrome on an Android phone, for the eight games without private artwork (measured at `59d36f7`). Machine code has not run on a physical phone yet, only in an Android emulator and an iPhone simulator, where it agrees. **No iPhone has been tested.** We assume for now that it behaves like the Android phone. | SDL and interpreter-only shells, as each is replaced. The portable player runs machine code now and interprets only updates. |
| 5 | **Draw list and GPU.** Text, particles, lighting and cameras arrive here as optional packages. | 100,000 separate instances at a phone's native resolution and 60 Hz, within a [set image difference](drawing.md#how-close-is-the-same) of the CPU reference. An RTX 4060 Ti in Chrome held 60 with none of 900 late at 1744 × 981. A MacBook on battery drew 3024 × 1964 with 8.4 ms of its graphics card a picture, but Low Power Mode showed only 30 a second. On mains power an M5 Pro showed 118.4 to 119.6 a second at the same size over three runs of 12 seconds. An Android phone with an Adreno 830 showed 120.7 a second in Chrome at 1920 × 1080, all that a 16:9 game can fill of its screen, with none of 2,414 late. That run took 20 seconds, so it says nothing about heat. All three pictures are within the limits (measured). **No iPhone has been measured.** We assume for now that it keeps up too. | Separate GLSL and Metal shaders. Metal is translated from the GLSL now. The siege window and the packet renderers of the older games are still there |
| 6 | **Phone updates.** | An Android phone takes a new rules release, matches its signed results with a p99 tick under 2 ms, and survives being killed halfway. An iPhone does the same with data. | The Wispwake-only updater |
| 7 | **Links and multiplayer.** | A link opens in play in under 1 s on a phone. Two browsers and a Mac hold equal digests for ten minutes at 150 ms and 5% loss. | |
| 8 | **Every session, replayable.** Opt-in recordings, crashes included. | A million recordings re-examined in under 10 minutes | |
| 9 | **3D.** | 100,000 instanced 3D units at 60 Hz with equal native and Wasm digests | |

After phase 5, someone outside the project builds a game from the guide alone. Their problems outrank the next phase.

## Start here

1. **Check the compiler up front.** Done. `./rend` refuses an old Clang with one clear line. Native builds need Clang 16 and WebAssembly needs [Clang 19](preview.md#set-up-a-workstation).
2. **Add CI.** [The workflow](../.github/workflows/check.yml) runs `./tools/check` and `./tools/check-pixels`. The [MIT license](../LICENSE) covers code and documentation text only. [Separate terms](../LICENSE-ASSETS.md) cover artwork and audio.
3. **Finish the one-second loop.** `--watch` and `--against` work on Linux. The last build step costs about 0.68 s, nearly all of it LLVM optimizing the one unit that changed. Try smaller units first. Development builds compile in 0.23 to 0.29 s, but the runs then take at least that much longer. The curve search avoids the build. Compiling many copies of Driftline into one worker took 6.0 s for 4 and 9.0 s for 16, and one warm build for each setting about 1.2 s. Instead, one build reads the constants from a table in the executable, and writing another setting into those bytes takes 0.6 ms (all measured on a busy machine). Then measure it on a Mac, where the worker links with full LTO.
4. **Play the games.** Put them on a phone with [`./rend share`](games.md#let-people-play), play what you feel like and fix what the runs show. This replaces the blind rating of about 20 variants, which is ready but paused.
5. **One way to write a game.** The website plays [Driftline and Foxfire](worlds.md) through the same session as the terminal, and `cabinet` is gone. Each game's rules now stand directly on its `World`, 270 lines shorter in all and with modules about 9% smaller. Every tick, picture, recording and save stayed the same (483,000 ticks compared). Sunskip keeps the old one-button loop as [a file of its own](../examples/sunskip/src/arcade.blood). One piece is left. [`tools/siege/bridge`](../tools/siege/bridge) serves the window with 100,000 fighters, which draws on two cores. The shared Mac player draws on one, so moving now would give up the 120 Hz result. The draw list is ready for it.

## What would change the plan

- **Blood.** Everything rests on a pre-alpha compiler. If phase 4 cannot get equal digests from native builds on every device, run Wasm there and keep native for the renderer. So far they are equal on x64 and on Apple silicon.
- **People disagree with every metric.** Then Rend sells speed and evidence, and human playtests carry the whole third layer.
- **Apple refuses interpreted rules.** iPhone games keep data updates and ship rules through the store.

The council disagreed on two points. One member would build the GPU renderer before real devices, and would never ship interpreted rules in an App Store game. The device order won because the CPU renderer already meets its budget on the desktop. The iPhone question stays open until a submission answers it.
