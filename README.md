# Rend

**A game engine in Blood for people who build with code, files, and agents.** Start with 2D and 2.5D. Preview in the actual game. Make a reported failure as easy to run as a test.

This is the engineering plan as of December 23, 2026. The decisions below come from the planning discussion. The proposed architecture, example commands, and performance targets still need to be tested in a working engine.

## The first thing Rend should make easy

A Fractara player presses a monster. The action card opens, but Attack does nothing. Give an agent one case file. It should be able to answer four questions in order.

1. Which frame did the player see, and what was under the finger?
2. Which control got the press and release? Did it move, lose focus, or become covered?
3. Which command left the client, and what did the server say?
4. After the change, does the same gesture work on the phone, on desktop, and in the browser?

```sh
rend replay attack.rendcase --until tap-17 --explain
rend dev --targets desktop,web,ios,android
rend retry attack.rendcase --candidate working --repeat 100 --json
rend test fractara/loot --world disposable
```

The first command uses the original package, with networking disabled. The third checks a proposed fix. The fourth exercises the real game protocol in a private world. Each tells the agent what it actually verified.

## Decisions

| Area | Direction |
| --- | --- |
| Engine and games | Write both in Blood. Build Rend from scratch. Use low-level libraries where they earn their cost. Rift is a reference. |
| Authoring | Source files and commands own the project. A running desktop, browser, or mobile game is the live preview. Hot reload should preserve compatible state. No separate editor is planned. |
| Shipping | A small installed shell runs a versioned game package. Design the whole game layer for replacement, including UI and new client logic wherever distribution rules allow. Each game explicitly selects capabilities and future headroom. |
| Replay | Game rules, UI, camera, hit testing, and external events participate by default. An exact client replay is offline. A different future requires a disposable world with a compatible restore point. |
| Graphics | Sprites, maps, text, lights, particles, and programmable shaders first. Keep a path to 3D meshes, cameras, and depth without shipping unused 3D modules. |
| Platforms | Native macOS, Linux, Windows, iOS/iPadOS, and Android, plus web, Xbox, PS4, and Switch. Track each export separately, including restricted console work. |
| Slim | Enforce limits on downloads, runtime resources, and the public interface. Every optional feature must explain its cost. Keep test drivers, shader compilers, and inspection servers out of player builds. |
| First game | Use a narrow Fractara client against its existing Go server. Preserve the current clients and the game's authority model. Keep all Fractara-specific code outside the engine. |

## Start here

| If you are working on… | Read |
| --- | --- |
| The first experiment and how to split the work | [Milestones, owners, and acceptance tests](docs/roadmap.md) |
| The Blood toolchain and evidence from the first input experiment | [What we checked](docs/blood-feasibility.md) |
| How game code, agents, graphics, and the shell fit together | [Runtime design](docs/architecture.md) |
| Turning a player report or a Blood counterexample into a regression | [Replay and verification](docs/verification.md) |
| What can be updated and what needs a platform build | [Exports, hot reload, and OTA](docs/delivery.md) |

## What we learned from Blood

Blood can find a short sequence that breaks a rule. Rend should turn that sequence into a game case an agent can run against a fix. In the [first experiment](docs/blood-feasibility.md), pressing and releasing B left both versions of a control idle. One version sent the command for A. A comparison of the final UI alone would have missed the problem.

We ran the rule natively, replaced its WebAssembly version inside an unchanged test host, and restored the original. Next, repeat the experiment with actual layout, a moving panel, state migration, and a live display. The first playable milestone is [one complete Fractara encounter](docs/roadmap.md#3-the-first-playable-encounter). A second tiny offline game must also work with networking and the Fractara code removed.
