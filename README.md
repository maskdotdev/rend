# Rend

**A game engine in Blood for people and agents who build with code, files, and commands.** The first milestone works headlessly. You can play a small game, discover a bug, save the shortest example Rend finds, and retry a fix against the same input.

## Try it

```sh
./rend demo
./rend test
./rend explore --seed 42 --trials 10000
```

The demo starts with two overlapping controls. You press B. Both controls look idle afterward, but the game sends a request for A. Rend shows the first bad command, retries the same input with the corrected Blood rule, and withholds the reply to the old request.

To inspect the exact frame or run the fix 100 times, use the [checked-in recording](examples/targets/cases/wrong-target.rendcase).

```sh
casefile=examples/targets/cases/wrong-target.rendcase
./rend replay "$casefile" --explain
./rend retry "$casefile" --repeat 100 --json
```

**Setup** requires a native compiler. Use Xcode Command Line Tools on Apple Silicon with macOS 15+, or Clang 16+ on Linux x86-64 or arm64. The launcher uses Blood 0.0.19. If needed, it downloads the pinned release, verifies its SHA-256, and installs it inside `.rend/`. The development compiler download is about 116–120 MiB. An existing compiler can be selected with `BLOOD=/path/to/blood`, or its official release archive with `BLOOD_ARCHIVE=/path/to/archive.tar.gz`. The first build takes longer than later runs.

## Let an agent play

Keep one process open. Each request gets one JSON line back. No display, server, account, or real-time waits are needed.

```sh
./rend play <<'JSON'
{"op":"observe"}
{"op":"tap","target":2}
{"op":"reply"}
{"op":"seek","cursor":1}
{"op":"down","x":140,"y":270}
{"op":"present","modal":true}
{"op":"up","x":140,"y":270}
{"op":"quit"}
JSON
```

The first tap issues a request for B. After the rewind, the panel cancels the press and the release sends nothing. An agent can discover enabled actions from `observe`, use raw contacts or a batch of events, and save a failure for another process to open. For many runs, capture the release executable with `cli=$(./rend build)` and start a worker with `"$cli" play`. Run the build command again after editing source.

| Goal | Command |
| --- | --- |
| Discover all operations, examples, and options | `./rend play --help` or `./rend help --json` |
| Find and shrink the planted targeting bug | `./rend explore --rule faulty --seed 42 --save found.rendcase` (expected exit 1) |
| Explain a saved failure | `./rend explain found.rendcase` |
| Time the replay loop | `./rend bench` |
| Run the Blood tests and play from an external process | `./tools/check` |
| Add generated schedules, guarded release tests, a full history, and agent timings | `./tools/check --full` |

The check scripts use Python 3.10+. [Playtesting guide](docs/playtesting.md) · [What we measured](docs/milestone-1.md) · [Build order and acceptance tests](docs/roadmap.md)

## A tap in Blood

```blood
namespace example

test "the top control receives the tap" {
    let game = rend.open(rend.View { width: 390, height: 844 })
    game.present(1, [
        rend.Region { id: 1, bounds: rend.Rect { x: 80, y: 240, w: 80, h: 80 } },
        rend.Region { id: 2, bounds: rend.Rect { x: 120, y: 240, w: 80, h: 80 } },
    ])
    let touch = rend.Contact { frame: 1, pointer: 1, x: 140, y: 270 }
    let press = game.step(.Press { at: touch })
    assert press.hit == 2
    assert game.step(.Release { at: touch }).activated == 2
}
```

The [engine](engine/src/interaction.blood) resolves the touch against the last presented frame. The [sample game](examples/targets/src/world.blood) decides which command to issue. The [driver](tools/cli/src) keeps replay, search, and test machinery outside the game.

## Where this is going

Today the CLI runs the two-target sample. The portable checks run the same Blood game logic in WebAssembly. The next milestone adds a real display, shaders, and hot reload. A [Fractara encounter](docs/roadmap.md#3-the-first-playable-encounter), disposable server worlds, production updates, and platform exports follow.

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

## Design notes

- [Runtime design](docs/architecture.md) covers game code, agents, the shell, and graphics.
- [Verification](docs/verification.md) connects Blood model checks, property tests, and concrete replays.
- [Blood feasibility](docs/blood-feasibility.md) records the initial compiler and portable execution experiment.
- [Delivery](docs/delivery.md) covers exports, hot reload, and OTA updates.
