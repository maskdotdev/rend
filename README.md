# ![Rend](docs/rend.svg)

Rend is a game engine written in [Blood](https://blood-lang.org/). Play a game in a native window, run thousands of attempts without drawing a frame, then open one of those attempts in a browser and take control. The same game rules drive all three.

[Build your first game](docs/first-game.md) · [All games and commands](docs/games.md) · [Hot reload](docs/pixels.md#edit-a-running-game) · [Playtesting](docs/pixels.md#change-one-jump) · [Signed updates](docs/pixels.md#test-a-signed-update-locally) · [Architecture](docs/architecture.md) · [Engineering targets](docs/frontier-targets.md)

[![Riftfall in the Lost Conservatory. The knight swings as the moths mark the floor.](docs/riftfall.webp)](docs/milestone-10.md)

*Fractara · Riftfall, rendered from [a checked-in winning run](tests/riftfall/cases/46-win.rfr) at input 1,525.*

## Start here

On Apple silicon with macOS 15 or later, install Xcode Command Line Tools. On x86-64 or arm64 Linux, install Clang 19 or newer, LLD, Git, curl and Python 3. On Ubuntu 24.04:

```sh
sudo apt-get update
sudo apt-get install -y clang-19 lld-19 git curl ca-certificates python3
```

The plain `clang` package there is version 18, which cannot build WebAssembly games. Older releases can get Clang 19 from [apt.llvm.org](https://apt.llvm.org). The launcher downloads and verifies Blood 0.0.30 on first use. To reuse an installation, set `BLOOD` to the compiler path or `BLOOD_ARCHIVE` to the official release archive.

```sh
git clone https://github.com/maskdotdev/rend.git
cd rend
./rend test
./tools/check
```

`./rend test` plays ten quick scenarios. The routine `./tools/check` targets less than a minute with the toolchain installed. Use `./tools/check --full` for the longer integration suite. If a compiler is missing or too old, `./rend` stops before building and says what to install.

With Blood and a native compiler you can list games, [play a script or a bot](docs/pixels.md), compare thousands of seeds, replay a recording, [inspect a typed world](docs/worlds.md#find-out-why) and save an alternate branch. Blood also runs [game checks and difficulty tuning](docs/pixels.md#check-that-it-is-not-broken). Try `./rend check foxfire --native` to run with just the native toolchain. [Studio](studio/README.md), the desktop editor, needs nothing more either. [Pictures of a recording](docs/pixels.md#see-a-whole-run-at-once), `./rend run GAME --target web`, `./rend dev GAME --target web`, `./rend live`, `./rend share` and `./rend export GAME --targets web` with its check need `wasm-ld` in addition, on a Mac from `brew install llvm lld`. Exports to other computers and phones need [CMake and the tools of the platform](docs/milestone-6.md#build-for-a-platform).

Blood also runs [live preview](docs/preview.md), [replay with evidence](docs/pixels.md#compare-the-players), [display timing](docs/games.md#measure-how-smoothly-it-runs) and [local signed updates](docs/pixels.md#test-a-signed-update-locally). Install the browsers or platform tools for the players you choose. Blood builds [artwork recipes](docs/pixels.md#pack-and-draw-with-blood) and runs [Fractara’s local multiplayer adapter](docs/games.md#debug-multiplayer). Try `./rend art riftfall --renderer quads` to build an atlas without changing the game. The Fractara hunt also needs [a local checkout, Go and PostgreSQL 16](docs/milestone-3.md#start-a-hunt). Add Node.js 22.16+ with npm for the independent checks in the full suite. See [toolchain setup](docs/preview.md#set-up-a-workstation). The examples that use private Fractara assets read them locally. Generated copies stay under `.rend/`.

## Choose a game

To start your own project, [copy Lantern](docs/first-game.md). Steer a moth through a moonlit forest, change the rules, turn a recorded loss into a win and export a single page you can play offline. When a command fails, it names your file, the line and what to do next, also [as JSON](docs/first-game.md#when-a-command-fails).

Use `./rend games` to see the playable projects, recording formats and agents. Every [game session](docs/games.md) supports the same development commands whether it draws pixels, sprites or a shader stage.

```sh
./rend games
./rend run foxfire --target web
./rend dev foxfire --seed 12 --target web --paused
```

While that tab is open, run `./rend live foxfire step 20 --keys Space` in a second terminal. Use `./rend live foxfire verify` to save a picture and replay the inputs. Try [branching from a checkpoint](docs/games.md#control-a-live-game) or [testing two players on an actual server](docs/games.md#debug-multiplayer).

## Play the game or let an agent try it

```sh
./rend run riftfall --demo --target web
./rend playtest riftfall --policy duelist --trials 1000
```

Riftfall uses Quads by default. Run `./rend run riftfall` and press **C** on the title screen to open the dungeon map. To play the same game with Pixels, use `./rend --renderer pixels run riftfall`.

To let people play, run `./rend share` and open its address. Every run they play [comes back as a recording](docs/games.md#let-people-play), and `./rend runs` shows where they stopped and what they said.

In the demo, press **Enter** to take over. Move with **WASD**, hold **Z** to swing, dodge with **X** and press **C** for Lantern Nova. On a Mac, use `--target both` to open native and web players together.

One run ends with a knight on two health, six ticks from a lethal attack. Load the recording, press **3** for the last dodge, then tap **Left + X** during the swing. You can try again without changing the original loss or the player's profile.

```sh
./rend replay riftfall tests/riftfall/cases/all-three.rfr --rematch --target web
./rend riftfall rescue tests/riftfall/cases/all-three.rfr --ticks 60
```

The [Riftfall guide](docs/milestone-10.md) covers offline builds, controls, branch searches, save isolation and performance checks.

## Turn a loss into a win

In [Foxfire](examples/foxfire/src), the fox runs forward on its own. How late can you jump and still finish the trail?

```sh
run=$(mktemp -d)
./rend playtest foxfire --seed 9 --policy idle --save "$run/idle.fox"
./rend replay foxfire "$run/idle.fox" --at 264 --frame "$run/before.png"
./rend fork foxfire "$run/idle.fox" --at 264 --keys Space --policy pilot --save "$run/leap.fox"
./rend replay foxfire "$run/leap.fox" --target web
```

The idle run loses its last heart after 275 inputs. Open `before.png` to see the trail just before input 264. The fork jumps there and hands control to `pilot`, who finishes the trail. The original recording stays intact. Use [player comparisons](docs/pixels.md#compare-the-players) to check a recording against Mac, Chromium and WebKit.

To tune the rules, [keep a batch open](docs/pixels.md#see-what-an-edit-changed). Each save plays the same thousand seeds again and shows which outcomes changed.

## Build your own game

For a visual start, open [Rend Studio](studio/README.md) with `./rend studio`. Drag a platform or press **B** to [turn an image into a player sprite](studio/README.md#make-a-sprite) or [import an animated sheet](studio/README.md#animate-a-sprite). Press **Enter** to play and **Esc** to return. **Export code** writes a new game under `examples/` with the same Blood rules and artwork you just played.

An [MCP client](studio/README.md#work-with-an-agent) can edit and play the same scene. `./rend studio --mcp` starts in [code mode](studio/README.md#use-code-mode) so an agent can run a sequence of edits or play a level locally and return only the values it needs. Add [`--direct-tools`](studio/README.md#use-the-direct-tools) for the individual tools.

Start with [three files in your own folder](docs/pixels.md#start-a-project). See [Foxfire’s rules](examples/foxfire/src/trail.blood) and [drawing code](examples/foxfire/src/scene.blood) for a larger example. Run `./rend dev foxfire --target web`, change `GRAVITY` from 7 to 5 and try another jump. The same commands work with your game's name. To keep the rules in a typed struct and draw with the GPU, start from [the Moth](docs/worlds.md), a complete game that exports to 28 KB.

```sh
./rend test foxfire
./rend export foxfire --target web
./rend export check foxfire --runs 2
./rend export riftfall --target web
./rend export check riftfall --runs 2
```

Each web download is a single offline HTML file. On Apple silicon, use `--targets macos,web` to build both formats. The check runs the code inside the downloads and compares results across targets. See [session exports](docs/games.md#build-and-update) for mobile, Windows, Linux and the portable Mac player.

## Find and replay a bug without a display

```sh
./rend demo
./rend explore --seed 42 --trials 10000
casefile=tools/cli/targets/cases/wrong-target.rendcase
./rend replay "$casefile" --explain
./rend retry "$casefile" --repeat 100 --json
```

The [Targets test fixture](docs/playtesting.md) has two overlapping controls. A press on B can accidentally activate A. Rend identifies the first wrong command, retries the same input against the corrected rule and withholds the reply to the old request. Use `./rend play` for a persistent process with one JSON request per line.

## Explore the examples

| Example | What to try |
| --- | --- |
| [Foxfire](docs/preview.md) | Run `./rend dev --target web` and change a jump during play. Try a [signed update and rollback](docs/pixels.md#try-an-update-in-foxfire). |
| [Riftfall](docs/milestone-10.md) | Explore 64 chambers in ten dungeons or play the five-room Quick Run. Replay a death and take over. |
| [Vigil](docs/vigil.md) | Keep one light alive with up to sixteen players. Run `./rend dev vigil --players 1 --bots 7`, or play hundreds of nights without a window in seconds. |
| [Crane](examples/crane/src/crane.blood) | Run `./rend dev crane` and stack ten crates with one key. The tilt, the squash and the gull are [animation that no recording has](docs/drawing.md#animation-that-no-recording-has). |
| [Emberfall](docs/milestone-9.md) | Run `./rend playtest emberfall --policy defend --seed 1234` or [compare orders from Python](docs/batch.md). The original game, [Legions](docs/legions.md) and [Grand Siege](docs/grand-siege.md) need local Fractara artwork for graphics. |
| [Fractara encounter](docs/milestone-3.md) | Play [two clients in one world](docs/milestone-4.md) and restore an earlier checkpoint. Live play needs an authorized Fractara checkout and PostgreSQL 16. |

Platform testing varies by game. The [delivery guide](docs/delivery.md) separates compiled exports, tested devices and planned targets.

## Verify a change

For an adaptive web startup edit, run `node tests/pixels/opening.mjs` first for controlled taps, shader and context recovery, and visible pixels. Then run `./tools/check-pixels --opening` for engine tests, upload and residency policy, both browsers, and native and WebAssembly verification of their recorded runs. Both commands need Playwright with Chromium and WebKit.

Before integration, use the broader suites that cover your change. Run quick checks first. Blood serializes builds in one checkout, so a quick check started during a full run can wait behind a long simulation. Use a separate worktree for background checks.

On Ubuntu 24.04, the portable renderer tests in `./tools/check --ci` and `./tools/check --full` need `cmake g++ libgl-dev libegl-dev libegl-mesa0 libgl1-mesa-dri`. The Linux test build of SDL uses its offscreen driver even with a display. To match [the Linux check](.github/workflows/check.yml), set `SDL_VIDEO_DRIVER=offscreen EGL_PLATFORM=surfaceless LIBGL_ALWAYS_SOFTWARE=1 LP_NUM_THREADS=1`.

Set `REND_TIMINGS=1` on `./tools/check` or `./tools/check-pixels` to see elapsed seconds for each phase on stderr, including time spent waiting for the build lock. For example, `REND_TIMINGS=1 ./tools/check-pixels --opening` separates engine, policy, replay and drawing time.

```sh
./tools/check
./tools/check-games --full
./tools/check-pixels
./tools/check-riftfall
```

The routine check covers workspace types, lint, the JavaScript inventory and focused Blood tests. The extended `./tools/check --full` also exercises the public executable from Python 3.10+, generated histories, release guards and game checks, which exercise the whole catalog and switch an unlisted project across renderers. Add `--live` to `./tools/check-games` to check real players. The pixel suite tests typed worlds, the shared player, source editing and local signed updates. The Riftfall checks compare native simulations, Wasm, historical recordings and forks. See [verification](docs/verification.md) for model checks, property tests and replay, and the [test guide](AGENTS.md#before-handing-off) for specific platforms.

## License

The [MIT License](LICENSE) covers code and documentation text only. All artwork and audio, including **Fractara artwork**, have [separate terms](LICENSE-ASSETS.md).
