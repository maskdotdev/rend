# ![Rend](docs/rend.svg)

Rend is a game engine written in [Blood](https://blood-lang.org/). Play a game in a native window, run thousands of attempts without drawing a frame, then open one of those attempts in a browser and take control. The same game rules drive all three.

[Build a game](docs/pixels.md) · [Hot reload](docs/preview.md) · [Playtesting](docs/playtesting.md) · [Signed updates](docs/milestone-5.md) · [Architecture](docs/architecture.md)

[![Riftfall in the Lost Conservatory. The knight swings as the moths mark the floor.](docs/riftfall.webp)](docs/milestone-10.md)

*Fractara · Riftfall, rendered from [a checked-in winning run](tests/riftfall/cases/46-win.rfr) at input 1,525.*

## Start here

On Apple silicon with macOS 15 or later, install Xcode Command Line Tools. On x86-64 or arm64 Linux, install Clang and Git. The launcher downloads and verifies Blood 0.0.19 on first use. To reuse an installation, set `BLOOD` to the compiler path or `BLOOD_ARCHIVE` to the official release archive.

```sh
git clone https://github.com/maskdotdev/rend.git
cd rend
./rend test
```

For the examples below, add Node.js 22.16+ with npm, Clang with wasm32 support and `wasm-ld`. Web exports also use Bun. See [toolchain setup](docs/preview.md#set-up-a-workstation). The artwork and sound effects are included.

## Play the game or let an agent try it

```sh
./rend riftfall demo --target web
./rend playtest riftfall --policy duelist --trials 1000
```

In the demo, press **Enter** to take over. Move with **WASD**, hold **Z** to swing, dodge with **X** and press **C** for Lantern Nova. On a Mac, use `--target both` to open native and web players together.

One run ends with a knight on two health, six ticks from a lethal attack. Load the recording, press **3** for the last dodge, then tap **Left + X** during the swing. You can try again without changing the original loss or the player's profile.

```sh
./rend riftfall replay tests/riftfall/cases/all-three.rfr --rematch --target web
./rend riftfall rescue tests/riftfall/cases/all-three.rfr --ticks 60
```

The [Riftfall guide](docs/milestone-10.md) covers offline builds, controls, branch searches, save isolation and performance checks.

## Turn a loss into a win

[Quiver](examples/quiver/src) gives you five arrows to hit three moving rings. The `snap` agent aims at the ring’s current position. The `lead` agent predicts where the ring will be when the arrow arrives.

```sh
run=$(mktemp -d)
./rend playtest quiver --seed 2 --policy snap --save "$run/miss.qvr"
./rend replay quiver "$run/miss.qvr" --at 57
./rend fork quiver "$run/miss.qvr" --at 57 --keys none --policy lead --save "$run/hit.qvr"
./rend replay quiver "$run/hit.qvr" --target web
```

The first run loses. The fork releases Space one tick earlier, then hands the remaining shots to `lead`. It wins. Replay either recording at any time.

## Build your own game

Start with [Quiver’s project](examples/quiver/export.json), [rules](examples/quiver/src/quiver.blood) and [drawing code](examples/quiver/src/view.blood). Follow the [Blood game guide](docs/pixels.md) to add your own. Rend provides the players, input timing, recording, replay, and parallel simulation.

```sh
./rend export quiver --target web
./rend export check quiver --runs 2
./rend export riftfall --target web
./rend export check riftfall --runs 2
```

Each web download is a single offline HTML file. On Apple silicon, use `--targets macos,web` to build both formats. The check runs the code inside the downloads and compares results across targets. For mobile, Windows or Linux, start with [Sunskip and the drawing commands API](docs/milestone-6.md#make-another-game).

## Find and replay a bug without a display

```sh
./rend demo
./rend explore --seed 42 --trials 10000
casefile=examples/targets/cases/wrong-target.rendcase
./rend replay "$casefile" --explain
./rend retry "$casefile" --repeat 100 --json
```

The [Targets example](docs/playtesting.md) has two overlapping controls. A press on B can accidentally activate A. Rend identifies the first wrong command, retries the same input against the corrected rule and withholds the reply to the old request. Use `./rend play` for a persistent process with one JSON request per line.

## Explore the examples

| Example | What to try |
| --- | --- |
| [Sunskip](docs/milestone-8.md) | Compare [desktop, browser and mobile exports](docs/milestone-6.md), the [Blood player](docs/milestone-7.md) and [direct Metal](docs/micro.md). |
| [Wispwake](docs/preview.md) | Run `./rend dev --targets web` and reload a shader while playing. Install a [signed game update](docs/milestone-5.md) and recover from a bad one. |
| [Quiver](examples/quiver/src) | Hold Space to draw the bow and release to shoot. Try the [recording and fork test](tests/pixels/quiver.mjs). |
| [Riftfall](docs/milestone-10.md) | Fight through five rooms, fork a card choice, replay a death and take over. |
| [Siege](docs/milestone-9.md) | Run `./rend siege --grand playtest --agent` for 100,000 fighters or [compare orders from Python](docs/batch.md). [Legions](docs/legions.md) and [Grand Siege](docs/grand-siege.md) need Fractara source artwork for graphics. |
| [Fractara encounter](docs/milestone-3.md) | Play [two clients in one world](docs/milestone-4.md) and restore an earlier checkpoint. Live play needs an authorized Fractara checkout and PostgreSQL 16. |

Platform coverage varies by game. The [delivery guide](docs/delivery.md) separates compiled exports, tested devices and planned targets.

## Verify a change

```sh
./tools/check
./tools/check-riftfall
```

The first command checks the Blood workspace and exercises the public executable from Python 3.10+. The second compares Riftfall's native simulations, Wasm, historical recordings and forks. Add `--full` to `./tools/check` for generated histories, release guards and longer runs. See [verification](docs/verification.md) for model checks, property tests and replay, and the [test guide](AGENTS.md#before-handing-off) for specific platforms.
