# Fractara in Rend

[Quickstart](../README.md) · [Frame contract](preview-protocol.md#fractara-checkpoint-and-requests) · [Verification](verification.md) · [Roadmap](roadmap.md#3-the-first-playable-encounter)

Hunt a Phase Skitterer in a native window or browser. The Blood game draws the world, handles a crowded tap, lets you throw Bolas and shows the actual drop in Items. In solo mode each window or tab gets a disposable copy of the Fractara server. Two solo clients can roll different loot. For one shared hunt and a server fork, [use duo mode](milestone-4.md).

Use `./rend dev fractara` for [offline practice](../examples/fractara/session.blood) with recorded replies. Drawing the game still requires the local artwork. To check a real server decision, use the local fixture below. Keep `fractara --server` on every solo control. Unnamed `live` commands address Foxfire.

## Start a hunt

The [Blood worker](../examples/fractara/server/src/pool.blood) builds and runs `./cmd/server` from the local Fractara Go checkout. It prepares disposable worlds and manages the server lifecycle. Set `REND_FRACTARA_STOCK=1` to build without the local preview optimization. The artwork recipe, development host and worker run without Node.js or Bun. Follow [Rend's workstation setup](preview.md#set-up-a-workstation) for Blood, Clang and `wasm-ld`. For live play you also need the following.

- **Local checkout.** Use a trusted Fractara checkout with the Go server, authorized art under `assets/runtime-source` and `packages/client/public/sprites`, and the generated catalog at `packages/shared/src/aoi-v3/catalog.gen.ts`. Blood reads the catalog as data.
- **Prepared map data.** The checkout's `.cache/playtest/geodata` must contain the terrain and biome manifests and the cached ranges for this encounter. The [local mirror](../examples/fractara/server/src/geodata.blood) serves only those cached files over loopback. Prepare the cache before starting Rend.
- **Server tools.** Install the Go toolchain specified by the checkout's `server/go.mod` and matching PostgreSQL 16 programs `initdb`, `pg_ctl` and `postgres`. The first build may download the Blood toolchain, the worker's pinned PostgreSQL library and Go modules. Run as a regular user. The worker creates a temporary PostgreSQL cluster and synthetic accounts on this machine. It needs no existing database or player credentials.
- **Players.** The native window needs a C compiler, `pkg-config`, SDL 3.4 development files and OpenGL. The browser needs WebGL 2.

From the Rend checkout, set either path only if its default differs. For Homebrew PostgreSQL, use `export FRACTARA_PLAYTEST_POSTGRES_BIN="$(brew --prefix postgresql@16)/bin"`.

```sh
export FRACTARA_ROOT="$HOME/code/games/fractara"
export FRACTARA_PLAYTEST_POSTGRES_BIN="$PWD/.rend/deps/pg16/bin"
./rend dev fractara --server --restart
```

By default both players start. For a single window or browser, add `--targets native` or `--targets web` to the start command.

Wait for **Select the Skitterer**. The window can render the clearing while the fixture is still starting. If it looks stuck, `./rend live fractara --server encounter --json` shows connection state and any server error. A healthy client has `status: 1`, `online: true` and `pending: 0`. Use `./rend dev --server --stop` to shut down the clients, gateways and temporary databases.

| To do this | Tap or click | Key |
| --- | --- | --- |
| Select the enemy directly | Skitterer | T |
| Resolve an overlap | Between the two actors, then choose a portrait | 1 for hero or 2 for enemy |
| Immobilize the Skitterer | Throw Bolas | B |
| Strike during the stun | Attack | A |
| Collect the actual drop | Glowing Motes, then Pick up | P |
| Check the bag | Items | I |
| Rejoin the same hunt | Reconnect in Items | C |
| Start a new disposable hunt | New hunt after collecting | R |
| Follow the current objective | Highlighted action | Enter |
| Get help or dismiss a panel | ? or × | H or Esc |

Space pauses the client and period steps it. The server keeps time. A stun can expire while the client is paused. If a fixture session expires, press R to create a fresh world. Reloading the browser opens a new client. Use Reconnect to check persistence in the existing one.

## Let an agent play

```sh
./rend live fractara --server play T B A P C I --target native --save
./rend live fractara --server encounter --target native --json
./rend live fractara --server redeliver --target native
```

`play` accepts up to 64 keys. It waits for the chosen clients to come online and for each issued request to settle. It stops on a disabled key, server refusal, connection failure or a conflicting request. At the end, it compares bag and ground counts with storage. `--save` keeps the case if those totals disagree. The JSON result separates setup from play, reports the actions per client and gives the file paths. `--target web` addresses every connected browser tab. Without a target, all requested host types must be connected.

For a new hunt on both hosts, including when the last one is finished, use the following command. A fresh save starts at this reset. Ordinary `save` retains the longer history.

```sh
./rend live fractara --server play T B A P C I --fresh --save --json
```

For individual inputs, `./rend live fractara --server key T` selects the foe. Follow server commands with `./rend live fractara --server encounter --json` to check their results. On a 390 × 844 touch stage, press and release (188, 355) to open the chooser, then choose the enemy at (279, 718). On the 960 × 540 stage use (423, 242) and (849, 328). The live integration test uses real browser touch events and sends logical press and release coordinates to the native app.

```sh
./rend live fractara --server down 423 242 --target native
./rend live fractara --server up 423 242 --target native
./rend live fractara --server key 2 --target native
./rend live fractara --server inspect --target native
```

## Replay a failure

```sh
./rend live fractara --server save --target native
casefile="/path/from/save.png.rendcase"
./rend live fractara --server replay "$casefile" --runs 10000
./tools/build-wasm fractara.frame .rend/candidate.wasm
./rend live fractara --server retry "$casefile" --module .rend/candidate.wasm --json
```

The recording embeds the Wasm build that corresponds to the native or browser game. Offline replay works after the preview closes. It checks the screenshot checksum when the adjacent PNG is present. A fresh game instance checks every recorded presentation, including the ordered draw hash. Additional runs simulate without rendering and check state, activation and command after every step. Keep trusted cases private. These files include executable game code and test identifiers.

Read `matched` and `passed` separately. An exact reproduction of a broken inventory has `matched: true` and `passed: false`. A repaired module can have `matched: false` and `passed: true`. A recording taken while a request is pending may lack a storage assertion. If needed, supply an explicit expectation with `./rend live fractara --server save --bag N`. A failed or absent assertion returns a nonzero exit code.

To change an action, find its zero-based step under **Recorded steps** or in `case.requests` in the JSON output. For example, if step 20 issued the throw, run `./rend live fractara --server retry "$casefile" --change 20:C`. A different outgoing command, serial or target stops the retry before its recorded replies. `needsServer: true` means a fresh server must answer. Use `./rend live fractara --server play T C --fresh --target native` to try that alternative. Check its own result. Here the mob survives, there is no stun and the bag is empty.

For a one-step capture, run `./rend live fractara --server verify --target native`. Pass its sidecar to `./rend live fractara --server fork FILE.png.json` and send one JSON request per line on standard input. Try `{"op":"inspect"}`, `{"op":"key","key":"T"}` and `{"op":"rewind"}` to inspect the frame, select the enemy and rewind. This offline fork cannot decide whether an attack killed the mob. Use a new hunt or reconnect to the current one for live decisions. Only [duo mode](milestone-4.md#what-can-be-restored) can restore a settled server checkpoint.

## Repeat the checks

Run `./tools/check-fractara --native` for the game, recipe, preview and worker tests using the Rend toolchain alone. `./tools/check-fractara` also runs independent WebAssembly and preview checks with Node.js 22.15+. Both work without a Fractara checkout, display or prepared world.

Run `./tools/check-fractara-worker --postgres` to test snapshot rollback in a temporary PostgreSQL 16 cluster. It uses the server programs described above and needs neither the Go server nor a Fractara checkout.

The separate **live QA suite** needs the live setup above, Node.js and [Playwright with its browsers](preview.md#repeat-the-checks). Install the image reader for the screenshot checks before running the suite.

```sh
npm ci --prefix tools/art
./tools/check-fractara --live --pace 8 --evidence .rend/qa/runs
./tools/check-fractara --live --browser webkit --pace 8 --evidence .rend/qa/runs
```

Each live pass uses a scratch copy of Rend, a new native window and one 390 × 844 browser. The existing developer preview stays separate.

After the temporary worlds close, open the printed `index.html` path to compare captures, stored quantities and replay results. Select a frame to see the full PNG. Each run also keeps a machine-readable `report.json` and offline cases beside the images. Keep the folder private.

1. Start with the level 20 loot fixture and check an empty bag. Select the enemy directly, dismiss it, then make a choice in the overlap.
2. Compare the selected ID, sent ID and returned ID for `combat.throw_bolas`, `combat.attack_mob` and `inventory.pickup_world_item`. Require a real stun, a kill and a drop of 20–30 Motes.
3. Read PostgreSQL separately. Require one kill, the whole drop on the ground and zero in the bag. After pickup require one kill, zero on the ground and the whole drop in the bag.
4. [Read the digits in each PNG](../tests/encounter-digits.mjs) against the packed font. Repeat after delivering the same pickup receipt again, then reconnect and reopen Items. Verify the server saw only one pickup.
5. Hot-load a deliberately faulty inventory rule in the scratch copy. The fault adds an absolute total on rejoin for a level 20 character. Save the failure, reproduce it offline, restore the original Blood file, rerun the saved inputs and reconnect in the live app.
6. Replace a throw with a reconnect. Require every later server input to be withheld. Repeat the new action in a fresh world. Finish with an independent six-key agent run on each client.

The five Fractara property tests generate contacts, delays, commands, facts and checkpoint round trips. The [Blood model](../examples/fractara/src/encounter_model_tests.blood) exhausts 65,059 reachable states and 1,402,212 transitions up to three requests and one lost link. It starts either beside the foe or beside a drop. Four planted errors must produce witnesses. This bounds the modeled protocol. The live test covers the actual game server, rendered numbers, reload and reconnect.

## What we measured

These measurements predate the Blood recipe, host and worker. The original Fractara phone scenario and the Rend browser both ran at 390 × 844 on December 23, 2026. Both used Fractara `6c87c3875564` and the boosted level 20 character. The reference took 82.3 seconds to set up and 22.9 seconds to play. Its 21 Motes moved from ground to bag and survived a page reload. Rend keeps both actors visible above the action sheet and uses the gateway's reconnect path. In each test we checked that the bag held exactly that world's drop. The timings cover different actions and checks.

Two local samples on an Apple M5 Pro paired a 2304 × 1296 macOS window with a headless browser. Each sample started in a new scratch checkout with existing machine caches. The last column measures the same six actions across both clients, excluding setup and saving the case.

| Browser | Initial setup | Native / web Motes | Native swaps/s | Web draws/s | New worlds | T B A P C I |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Chromium 151 | 43.5 s | 28 / 30 | 60.1 | 60.1 | 9.7 s | 508 ms |
| WebKit 26.5 | 48.1 s | 27 / 24 | 60.0 | 30.0 | 9.2 s | 542 ms |

The eight-second stun samples count buffer swaps and WebGL draws. WebKit also supplied 30 animation callbacks per second. A busy repeat took 60.5 seconds to set up and 771 ms to play. For fast iteration use the saved case. The four 556–557 tick recordings above took 216–223 ms each for 10,000 warm simulation runs. These repeats check the client offline. They skip drawing, world startup and server work.

## What runs where

- [Blood](../examples/fractara/src) owns input, targeting, command decisions, the two layouts, animation, text and render packets. [The stun shader](../examples/fractara/shaders/stage.frag) runs in OpenGL and WebGL 2. Edit gameplay, shaders or `examples/fractara/assets/material.json` and save to reload in place.
- [The Blood recipe](../examples/fractara/recipe/src) packs the character rig, weapon, enemy, vegetation and item sprites with Cinzel and Fira Sans into a 1024 × 512 atlas. The painted backdrop shows one Mediterranean Scrub clearing. The distance label uses server positions. Run `./rend art fractara` to repack the art and print its private output directory. After a sprite edit, restart the preview to load the new artwork.
- [The Blood host](../examples/fractara/host/src) builds the native and web players, serves the local preview, watches for edits and handles terminal controls and replay. At startup it runs the same recipe as offline practice and copies `atlas.png` and `lake.png` into `.rend/fractara/assets/`.
- [The Blood worker](../examples/fractara/server/src) builds the real Go seeder and gateway from the configured checkout. A private PostgreSQL cluster hosts a seeded template. The worker clones one database per solo client, or one per [shared hunt](milestone-4.md). New opens refresh the template after ten minutes. The worker exchanges commands and facts with the gateway over a local Phoenix connection. The server decides stun, kill, loot and inventory.
- Keep generated assets, cached server binaries and QA evidence private under `.rend/`. The earlier release Wasm module measured about 92 KiB before compression, excluding textures, the browser host and tools. Production distribution, physical device budgets and balance are separate work.
