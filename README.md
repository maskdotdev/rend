# Rend

**A game engine in Blood for people and agents who build with code, files, and commands.** Play the same scene in a native window and a browser. Save a rule or shader while the game is running. Pause it, capture a frame and let an agent try thousands of different actions from that point.

## Run a game

```sh
./rend dev
```

In **Wispwake**, tap the spirits in the order shown above the lake. Try **A D D A D**. Press **Space** to pause, **.** to step, **H** for help or **R** to reset. Edit [the score rule](examples/wispwake/src/rules.blood) or [the water and light](examples/wispwake/assets/material.json) and save. Each app keeps its own state.

```sh
./rend live status
./rend live verify
./rend live resume
./rend dev --stop
```

The [preview guide](docs/preview.md) walks through a rule change between a press and a release, replaying a capture offline, fast agent batches and adding mobile or Windows previews. The [milestone report](docs/milestone-2.md) lists tested platforms, timings and gaps. The [frame contract](docs/preview-protocol.md) explains how a host loads a game.

**Preview setup** uses Node.js 20+, Clang with wasm32 support and `wasm-ld`. For a native window add `pkg-config` and SDL 3.4. Use `./rend dev --targets web` for a browser alone. See [workstation setup](docs/preview.md#set-up-a-workstation). Blood installs locally on the first build.

## Take over a fight in Riftfall

Let a knight fight through five chambers of Fractara. **Enter** takes the sword from the duelist. Move with **WASD**, hold **Z** to strike, dodge with **X**, and spend full focus with **C**. **Esc** leaves the demo for the main menu.

```sh
./rend riftfall demo --target both
./rend riftfall native
./rend riftfall web
```

To try a six-tick rescue, open this real loss, press **3**, then tap **Left + X** during the swing. The knight has two health left. Turning the shadow's attack takes down two enemies. The original run stays intact.

```sh
./rend riftfall replay tests/riftfall/cases/all-three.rfr --rematch --target web
./rend riftfall rescue tests/riftfall/cases/all-three.rfr --ticks 60
./rend riftfall playtest --policy duelist --trials 1000
```

The [Riftfall guide](docs/milestone-10.md) covers build dependencies, offline exports, the 1,000-enemy Breach, agent play, Last Light practice, and measured size and performance. The Mac player needs Apple silicon and macOS 15 or later. The HTML file runs offline.

## Defend Emberfall

Watch **[Grand Siege](docs/grand-siege.md)**. Forty thousand defenders face sixty thousand invaders. Press **V** twice to go from the whole field to a single squad. Point at a fighter and press **T** to follow them. The same Blood simulation runs on Mac, in an offline browser page and in headless agent battles. [Fork many battles from Python](docs/batch.md) to compare orders at the same moment and watch the winner.

```sh
./rend siege --grand demo
./rend siege --grand demo --target web
./rend siege --grand playtest --agent
```

Compare all 2,268 casts at ten seconds. Open the exported map, switch spells and see which aim saves the most defenders.

```sh
python3 -B -m examples.siege.tactics --spell all --page lab.html --save winner.json
```

Watch **[Emberfall Legions](docs/legions.md)**. Four thousand Citadel defenders face 6,000 invaders at sunset. The camera follows the agent through the first clash and a last stand at the gate.

```sh
./rend siege demo
./rend siege demo --target web
```

Press **H** for an unobstructed view. **V** zooms in at the pointer. Pause with **Space** and tap **L** to compare the same frame with and without terrain lighting. **Z** takes you back five seconds and hands you command. Press **Space** to resume. Freeze a group with **3** and a click, then hit it with **2** and another click for double damage.

For a short challenge, run `./rend siege drill`. The gate has **1 HP** and the next hit lands in one tick. You have [one spell](docs/legions.md#one-last-spell) and as much time as you need to aim.

Run `./rend siege showcase` to put the tour, free play, three replays and the challenge in one browser window. Choose **Replays → Save replay** to hand a battle to an agent. [Save the whole game](docs/legions.md#play-or-share-the-showcase) as one offline HTML file, a ZIP or a static site.

To play the original 1,000-fighter defense or compare possible futures, run the commands below. Add `--legion` after `siege` to do the same thing with 10,000 fighters.

```sh
./rend siege
./rend siege playtest --agent
./rend siege search --trials 1000 --save branch.json
./rend siege watch branch.json
```

The first command opens a native macOS window and a standalone browser game. Building the artwork needs a local Fractara checkout. Set `FRACTARA_ROOT` if it lives outside `~/code/games/fractara`. Headless playtests, searches and [interactive agent sessions](docs/milestone-9.md#control-the-fight-from-another-process) work without the art or a server. See [setup, controls and performance checks](docs/milestone-9.md).

## Export an offline game

```sh
./rend export sunskip
./rend export check sunskip --runs 100
```

Open the printed `index.html` directly. Tap, click or press **Space** to start. Jump just before each crab. After a collision, press again to try for a better score. The [whole game](examples/sunskip/src/sunskip.blood) is 100 lines of Blood. Its art, shaders and rules travel inside the file.

For web exports add Bun, Python 3.9+ and Node.js 22.16+ to the Blood and Wasm tools above. Use `./rend export wispwake` to play the two-button game with water and lighting. To make native builds, see [desktop and mobile setup](docs/milestone-6.md#build-for-a-platform).

```sh
./rend export sunskip --targets macos,web,android
./rend export sunskip --target macos --player light
./rend export sunskip --target macos --player blood
./rend export wispwake --target windows
./rend help export
```

Every build includes a receipt. The [export guide](docs/milestone-6.md) covers creating another game, playing the packaged code, measuring size, testing an upgrade and switching on the perspective demo.

On Apple silicon, **`--player light`** draws Sunskip in Blood and checks [its memory budget](examples/sunskip/memory.json) before packaging. Unzip the download and open `Sunskip.app`. Run `./tools/check-light --live --evidence .rend/qa/runs` to check the signed app against the **10 MiB** limit. The [light player guide](docs/milestone-8.md) explains the sprite grid, memory limits and how to replay a measurement.

To try [direct Metal from Blood, the linked CPU player and Sunskip in a terminal](docs/micro.md), run `./tools/check-micro --metal --evidence .rend/qa/runs`. The printed folder contains three playable ZIPs. The terminal build can also try all 45,150 pairs of jumps and return every save.

For the [Blood loop with OpenGL](docs/milestone-7.md), use `--player blood`. Use `--player both` to build it beside the default SDL player from the same game files. Run `./tools/check-platform` to play the packaged module through the Blood loop in simulated time, or add `--live --benchmark --evidence .rend/qa/runs` to compare the windows on your Mac.

## Update an installed game

Run `./rend ota start` on a Mac to open **Wispwake** in a native window and a browser. This uses the preview tools above plus Node.js 22.16 or newer, CMake and Git. The first build fetches the pinned Wasm interpreter. The two installed games get signed releases from a local feed.

Try one command at a time. Wait for the release in each game before continuing.

~~~sh
./rend ota publish --example aurora
./rend ota publish --example bonus
./rend ota publish --example broken
./rend ota rollback 1
~~~

The lake turns to winter. A correct tap now pays 250 instead of 100. The broken game fails to open the save, so both clients keep the working rules. The signed rollback restores the original art and scoring with your progress intact.

Use `./rend ota publish` to try your own Blood and asset edits. `./rend ota status` shows the offer and the last native receipt. The browser shows its own result. `./rend ota stop` keeps your installation for next time. See [the walkthrough and recovery checks](docs/milestone-5.md). This feed only serves the local machine.

## Play Fractara together

Open the native window as **Rowan** and the browser as **Briar**. Both players see the same Phase Skitterer. Either can stun it. Whoever lands the killing blow gets the only drop. Each player sees their own Items.

Use a [prepared local Fractara checkout and PostgreSQL 16](docs/milestone-3.md#start-a-hunt). Starting with `--restart` closes the previous preview.

~~~sh
npm ci --prefix examples/fractara
./rend dev --duo --restart
~~~

Select the Skitterer in both windows. Throw Bolas on native, then attack and pick up the Motes on web. Or give an agent both seats and try a different winner from the same checkpoint.

~~~sh
./rend live play T --fresh
./rend live checkpoint
./rend live play native:B web:A web:P --save
./rend live branch
./rend live play native:B native:A native:P --save
./rend live worlds
./rend live return
~~~

[Two players, two outcomes](docs/milestone-4.md) covers the verified server fork, hot reload, fast resets and replay. `./rend live worlds` shows both inventories in each world. Return brings back Briar's win and discards the branch.

## Hunt solo in Fractara

With an [authorized Fractara checkout and PostgreSQL 16](docs/milestone-3.md#start-a-hunt), play against the real Go gateway in a disposable world. Each app gets its own hunt. To switch games, `--restart` closes the current preview.

```sh
npm ci --prefix examples/fractara
./rend dev --game fractara --restart
```

Tap the Skitterer, **Throw Bolas**, then **Attack** while it is stunned. Pick up the glowing Rift Motes. Try **Reconnect** and reopen **Items**. The keyboard sequence is **T B A P C I**. Use **R** for a fresh hunt.

An agent can play the same sequence and save the result. `--fresh` replaces the hunt on the selected client. Use `./rend live save --target native` to keep a hunt you played yourself.

```sh
./rend live play T B A P C I --fresh --target native --save
./rend live encounter --target native
./rend live replay PATH.png.rendcase --runs 10000
```

The [encounter guide](docs/milestone-3.md) covers touch controls, recording and retrying a failure, and what to do when a change needs a fresh server. Run `./tools/check-fractara` for the fast checks without a Fractara checkout.

## Find and replay a bug without a display

The **Targets** sample tests input routing, delayed replies and replay. It needs only the native toolchain.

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

**Setup** requires a native compiler. Use Xcode Command Line Tools on Apple Silicon with macOS 15+, or Clang on Linux x86-64 or arm64. The tested Ubuntu build uses Clang 20. Git fetches the locked Blood packages on the first build. The launcher uses Blood 0.0.19. If needed, it downloads the pinned release, verifies its SHA-256, and installs it inside `.rend/`. The development compiler download is about 116–120 MiB. An existing compiler can be selected with `BLOOD=/path/to/blood`, or its official release archive with `BLOOD_ARCHIVE=/path/to/archive.tar.gz`. The first build takes longer than later runs.

## Let an agent play Targets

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
| Test hot reload in a temporary copy and keep the replay files | `./tools/check-preview --live --evidence .rend/qa/runs` |
| Measure save times and 30 seconds of rendering on both clients | `./tools/check-preview --live --samples 30 --pace 30` |
| Play offline exports, replace them and restore their graphics in Chromium and WebKit | `./tools/check-export --live --evidence .rend/qa/runs` |
| Measure the exported files, texture memory and replacement costs | `python3 benchmarks/export/footprint.py .rend/exports` |

The headless checks use Python 3.10+. For live checks, [install the browser driver](docs/preview.md#repeat-the-checks). Run individual [Blood properties and model checks](docs/verification.md#check-a-live-game) while editing.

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

[Wispwake](examples/wispwake/src) exercises the preview, portable runtime and [signed package updates](docs/milestone-5.md). The [Fractara encounter](docs/milestone-3.md) adds a live gateway, a touch layout, inventory checks and replay across a reconnect. [Shared worlds](docs/milestone-4.md) let two players try alternate outcomes. [Sunskip and Wispwake](docs/milestone-6.md) exercise offline exports. Physical phone budgets, Windows hardware and console work remain open.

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
