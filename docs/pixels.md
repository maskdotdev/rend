# Make a pixel game

See [one game session for every renderer](games.md) for the full catalog, scripted inputs, live controls and the sprite and stage alternatives. A game whose rules live in an ordinary struct uses the [typed contract](worlds.md). The starter project below draws its own pixels. The first walkthrough uses Foxfire’s stage to show how the same recording tools work across renderers.

[Riftfall](../examples/riftfall/) uses 16,384 words, an atlas, sound, saved progress and a practice history. It defaults to Quads. `./rend --renderer pixels run riftfall` selects its CPU painter. [Emberfall](milestone-9.md) imports its combat library, packs local artwork and keeps eleven checkpoints for rewinding a battle.

## Change one jump

In [Foxfire](../examples/foxfire/), hold Space for a longer jump or press Right to dash. Start by recording a run without touching either control. Use a new directory for each attempt. The recorder refuses to overwrite a file.

```sh
run=$(mktemp -d)
./rend playtest foxfire --seed 9 --policy idle --save "$run/idle.fox"
./rend replay foxfire "$run/idle.fox" --at 264 --frame "$run/before.png"
./rend fork foxfire "$run/idle.fox" --at 264 --keys Space --policy pilot --save "$run/leap.fox"
./rend replay foxfire "$run/leap.fox" --target web
```

On seed 9, the idle fox loses after 275 inputs with 23 points. The fork jumps at input 264 with one heart left. The `pilot` agent takes over and wins with 4,644 points. Input numbers start at zero. A fork verifies the original run and restores the world just before the chosen input. Neither run loads a player's profile.

The PNG shows the world **before** input 264. Omit `--at` for the final picture. A corrupt or divergent recording produces no image. To change a different input, pass a key such as `--keys Space`, a combination such as `--keys ArrowLeft+KeyX` in Riftfall, or the numeric mask from the project. In Foxfire, `--keys 4` holds jump and `--keys none` releases it. Use `--point X,Y` in game pixels for pointer input. The fork keeps any input component you leave out.

Use `--target both` on Apple silicon to open the Mac player too. Omit the target to verify the recording without opening a window. To try many seeds without recording, use the native Blood worker.

```sh
./rend playtest foxfire --seed 1 --policy pilot --trials 100 --jobs 4
./rend playtest riftfall --seed 1 --policy scout --trials 100 --jobs 4
./rend replay riftfall tests/riftfall/cases/46-loss.rfr
```

`./rend playtest` uses Blood and the native compiler for every mode. A single run records the inputs of a policy or a JSON script. Use `--save` to keep its tape. Rend publishes a complete recording only after the run succeeds and refuses to replace an existing file. Headless `replay`, `fork`, `inspect` and scripted practice use the same native toolchain. Every run must reach the final world named by the tape, even when you ask for the very first input. A fork saves the state before the chosen input, verifies the rest of the original run, then restores that state to play the new input. Only a successful branch can publish a new recording.

Pictures, interactive players and evidence still need their platform tools. These hosts replay independently with the session they actually display. The native recorder and its inspection code stay out of game exports.

Each job reuses a world. The worker skips the display, art, sound, practice history and per-tick messages. It reduces observations in seed order and reports the first win and loss when present. Run that seed on its own with `--save` to investigate.

## See a whole run at once

```sh
./rend replay foxfire "$run/idle.fox" --sheet "$run/sheet.png"
./rend replay foxfire "$run/idle.fox" --at 95,203,264 --sheet "$run/jump.png"
```

A sheet is one PNG with a few moments of a recording. Under each stand the input number, the time, the keys pressed next and the metrics. It is at most 1,568 pixels wide, so an AI can read it without shrinking it. The command also prints the moments as JSON.

| Choice | Moments |
| --- | --- |
| Nothing | Five over the whole run, then 2 s, 1 s and half a second before the end, and the end |
| `--at 95,203,264` | These inputs. The length of the recording means its end |
| `--count 12` | Twelve at equal distances, the start and the end included |
| `--when 'hearts changed'` | Where a [condition](worlds.md#find-out-why) starts to hold, the first 12 times or `--count`. Typed worlds only |

A sheet holds up to 24. Like `--frame`, it is only written when the whole recording replays to its end. Otherwise both say what a [replay without a picture](worlds.md#find-out-why) says, with the first moment and field that differ if an earlier build still reproduces the run.

In a game that [fits the screen](worlds.md#follow-the-screen), `--frame` is as large as the stage was at that moment, so a run at 408 x 872 gives 408 x 872 pixels. A sheet shows each moment whole and in its own shape, also when the size changes during the run. Its cells suit the widest and the highest stage on it, and a picture with another shape has the color of the sheet beside it. Where a very high stage would make the sheet too long, it gets more columns with smaller pictures. A video keeps one size for all of its pictures. Without `--crop` that is the `width` and `height` of the project, with black around a stage of another shape.

A game that [lets a device choose how much to draw](drawing.md#let-a-device-choose-how-much-to-draw) also takes `--detail high`, `balanced` or `low`, and `--calm`, with either of them.

## Look closely at a movement

A swing that is drawn after its hit has landed passes every test. Look at it tick by tick.

```sh
./rend replay riftfall run.rfr --sheet swing.png --at 298-310 --crop 380,200,200,150 --zoom 2
./rend replay riftfall run.rfr --sheet stop.png --at 302-305 --between 4 --crop 380,200,200,150
./rend replay riftfall run.rfr --sheet both.png --at 298-310/2 --against 3f2a91c0
./rend replay riftfall run.rfr --sheet swing.mp4 --at 290-340 --between 2 --slow 4
```

- **`--at FROM-TO`** takes every tick of a range, and `FROM-TO/STEP` every one of so many. Ranges and single inputs mix, as in `0,298-310/2`.
- **`--crop X,Y,WIDTH,HEIGHT`** shows only this part of the stage, in game pixels. A sheet then holds as many moments as fit into 1,568 x 3,136 pixels and says how many that are. It never shrinks them.
- **`--zoom N`** enlarges a crop up to eight times. A game with quads is really drawn at that size, as long as its whole stage would then have no side above 4,096 pixels. Other games have no more pixels, so each is repeated.
- **`--between N`** gives N pictures for each tick, as a display with N times 60 pictures a second shows them. `302.25` is a quarter of the way from tick 302 to 303. Where players show a tick only as a whole, there is one picture and the label says `whole`. That happens when the clock of [`describe`](worlds.md#what-each-function-does) stands still or skips.
- **`--against RULES`** puts the same moments of an earlier build below these. Every report of a sheet names its `build`, so make one before an edit and pass its name afterwards. Both builds must reach the final world of the recording, which holds as long as only the drawing changed. Otherwise `./rend inspect --against` finds the first difference. Only the Blood code is the earlier one. Both rows use today's artwork and shader.
- **A name that ends in `.mp4`** makes a silent video of one range, or of the whole recording, with up to 3,600 pictures. `--slow N` makes it up to 16 times as slow. It needs an installed `ffmpeg`. With `--against` the two builds stand side by side.

The game's own shaders are compiled to Blood and drawn on the processor, so no picture needs a browser or a graphics card, and two computers make the same one. Slopes from `dFdx`, `dFdy` and `fwidth` are those of a square of 2 x 2 pixels, as in Chromium without a graphics card. Many cards take finer ones, so a thin line that a shader draws with them can look a little different there. A game with packets may have a vertex shader of its own that moves a packet, grows it or fills what the fragment shader reads. One that turns or bends a packet is refused, and so is anything else that cannot be drawn faithfully, with its file and line.

The first picture after an edit builds the game and its shaders once. A large world, such as Grand Siege, then gets a program of its own for its pictures, which takes about five seconds. Later sheets reuse it.

## See what an edit changed

Keep a batch open while you change the rules.

```sh
./rend playtest riftfall --policy rush --trials 1000 --watch
```

Rend checks source and folder metadata every 125 ms while idle. It groups nearby saves, plays the same seeds and compares them with the last rules that worked. If sources change during a run, Rend discards the stale result and runs the latest edit. Giving the knight 40 more health prints this.

```text
166 wins in 1000 runs (16.6%), +15.9 points ± 2.27, 1.01 s
  159 seeds now won, 0 no longer won, 0 unchanged. Started at 7 wins.
  Average per run: ticks 3836.09 to 4198.47, kills 181.47 to 195.36, shards 195.78 to 213.32, perfectDodges 0.34 to 0.35
  See one that changed: ./rend playtest riftfall --policy rush --seed 8 --save FILE
```

The time runs from detecting an edit to reporting the result. The margin is the 95% range you could expect on other seeds. It says how sure the change is for this agent. It cannot say whether the game got better. An error in the code leaves the last good rules in place. Add `--json` for one report per line.

An agent can ask once instead. Each batch names its `rules`. After an edit, pass that name back.

```sh
./rend playtest riftfall --policy rush --trials 1000
./rend playtest riftfall --policy rush --trials 1000 --against a49682b961d2
```

Campaign builds stay in `.rend/workers` so an earlier rules ID can still be used. Single runs reuse native builds in `.rend/recorders`. The first build also checks a typed world for padding and reset errors. Removing these caches between runs forces a rebuild and discards the earlier rules available to `--against`. Saved recordings live at the paths you chose.

### Speed up a watch session

For short edit cycles, start the watcher with `REND_WATCH_FAST=1`. The development build uses optimization level 3 without link-time optimization. Blood keeps its incremental compiler state in the private worker folder. The watcher reuses a successful native tool check until the launcher or compiler changes or a report fails. After a report it polls every 8 ms for about a second, then every 40 ms for about half a minute, then every 125 ms. A cached worker still plays every seed. The worker can take longer to play the same seeds. The development flags and optional table name get separate cache entries. Ordinary playtests, recorders and exports keep their usual builds.

```sh
REND_WATCH_FAST=1 ./rend playtest riftfall --policy rush --trials 1000 --jobs 8 --watch
REND_WATCH_FAST=1 REND_WATCH_TABLE=KIT_HEALTH ./rend playtest riftfall --policy rush --trials 1000 --jobs 8 --watch
```

Use the second form when repeatedly balancing one array. With `priv const KIT_HEALTH: [u32; 3] = [100, 85, 135]`, try changing any of the three numbers. The first launch costs **two builds**. Rend compiles the actual source, then builds a template with the same mechanism as [`./rend tune`](#make-it-as-hard-as-you-want). A new set of numbers gets its own executable and rules ID. Rend still plays every seed. Returning to an earlier edit can reuse that executable.

This shortcut works for games with a word array for their world. Choose a private, fixed-length array of 1–16 decimal `u32` literals, declared as above and read by index in the same file. Other edits to the game or its dependencies require compilation. Unsupported declarations and typed worlds use the regular development build. A failed edit keeps the previous good comparison. Use the first command for general code changes.

### Measure the wait after a save

First check that a quick second save wins. `./tools/checks/run iteration --saves` edits a private copy of Riftfall during a build and again when a new worker is ready. It also changes a second file, breaks an engine dependency and repairs it. It checks the order of published revisions and compares each new result with a separate ordinary build. Leave this check out of timing runs.

```sh
REND_WATCH_TIMINGS=1 ./rend playtest riftfall --watch --json --policy rush --seed 1 --trials 1000 --jobs 8
./tools/checks/run iteration --smoke
./tools/checks/run iteration
REND_WATCH_FAST=1 ./tools/checks/run iteration
REND_WATCH_FAST=1 ./tools/checks/run iteration --logic
REND_WATCH_FAST=1 REND_WATCH_TABLE=KIT_HEALTH ./tools/checks/run iteration
```

The first command adds `timings` and `rowsHash` to successful reports. The five phases in nanoseconds cover preparation after detection, finding or building the worker, play, comparison and the final check for edits. Their sum is `totalNs`. Inside `workerNs`, `worker` lists the number of compiler builds, source staging, tool lookup, the Blood command and typed validation. Blood's own profiler measures `linkNs` **inside** `bloodNs`. A missing linker measurement is `null`. Enabling the profiler can affect build time.

The `worker.attempts` list has one entry per compiler invocation. Compare `rechecked` source items with `compiled` output units and `ir_bytes` of intermediate code. A small edit can still cause a large unit to be optimized. Each entry gives the exclusive compiler times for checking, closing the dependency graph, committing the store, emitting code, running Clang and linking. Missing measurements are `null`. A cached return has no invocations.

The other commands use a private checkout and worker cache. The smoke check tries one edit and one cached return. The full check tries starting health 101 through 130, returning to 100 after each. With `--logic` it inserts a conditional in the assignment to set the same starting health for kit 0 and leaves the array untouched. Do not set `REND_WATCH_TABLE` for this case. Each JSON line includes the watch report and `wallNs` from the start of the atomic save through reading the entire line, including polling. The first line measures launch separately. After timing, the check repeats the sequence with one worker. It compares each report and the digest of all seeds' outcomes, input counts and final state hashes in order, then prints the two p95s. Only the full run supplies 30 pairs.

Compare the three modes separately. In `normal` and `fast`, every unseen edit must build once. In `table`, every unseen edit after launch must create one setting without invoking the compiler. `worker.settings` and `worker.settingNs` count these copies and the time to prepare them, including signing on a Mac. All cached returns must use zero builds and zero settings. For both development modes the serial check recompiles each distinct source with the ordinary flags, outside the timing window. It checks that the rules IDs differ across modes and that each comparison points to the preceding rules within its own mode.

### Measure play without an edit

Run the same policy for seeds 1 through 1,000. The check plays once with one worker, warms up eight workers, then measures ten batches of eight workers. Each batch must match the first run's ordered outcomes, input counts, final state hashes and metric totals. A different answer or a rebuild during measurement stops the check.

```sh
./tools/checks/run batches riftfall duelist
./tools/checks/run batches riftfall rush
./tools/checks/run batches riftfall rush --fast
```

Use the same game and policy on both sides of a comparison. The default uses ordinary release builds. `--fast` times the development build against the one-worker release reference. The final line gives median elapsed milliseconds and median CPU nanoseconds per input. A fast machine can spend several CPU seconds in a fraction of a second of elapsed time.

Every measured watch report includes the worker's own `campaignWallNs` and `campaignCpuNs` inside `timings`. The first runs inside `playNs`, which also includes launching the worker and reading its output. The second adds CPU time across workers. Neither is an extra phase of `totalNs`. Watchers keep each seed's outcome, input count and hash. They combine metrics while playing, so a watcher only needs to receive their totals. Ordinary reports and comparisons against old builds stay readable.

## Keep the last minutes before a stop

A typed game with `"recorder": {}` in its `export.json` can record itself in memory of a fixed size. When its rules stop, the last minutes become a file that stops again at the same input.

```sh
./rend playtest GAME --policy NAME --seed 3 --report stop.report
./rend replay GAME stop.report
./rend replay GAME stop.report --rules current   # after a fix
```

[The bug recorder](recorder.md) explains what a report holds, what it survives and what it cannot do yet.

## Pack and draw with Blood

Run `./rend pack foxfire` to make a presentation without Node or Bun. The command prints the path of the finished `game.rpk` under `.rend/pixels/`. It reads the selected renderer, shader parts, material, atlas pages and backgrounds. For games with `"art": true`, Blood reads `assets/pack.json`. It accepts plain PNG sprite grids with optional `count`, nearest-neighbor `scaled` sizes and `diamond`, MRL backdrops and mono PCM16 WAV cues. An empty recipe produces the version-six header. Blood decodes still WebP sprite sheets directly, including lossy VP8 with raw or compressed alpha and lossless VP8L. Images are limited to 4096 × 4096 and lossless streams to 1024 entropy groups. Browser packages retain the original backgrounds. Blood smooths PNG and WebP sheets with a Mitchell filter at original or scaled sizes. It samples across neighboring cells and clamps at the sheet boundary. The two bundled bitmap fonts, `cinzel` and `fira-sans`, support sizes 4 through 128. Blood reads the requested sizes from [the font data](../tools/art/strikes/README.md) and includes only the selected glyphs and metrics. Both paths use the same Blood sprite, backdrop and sound encoders.

Use `./rend plate painting.png assets/sky.mrl --size 960x540 --quality 76` to make a backdrop. The size and quality shown are the defaults. The command reads PNG (including interlaced and 16-bit files) and WebP. A painting can have up to 100 million pixels and 16,384 pixels on either side. A plate can be up to 4096 × 4096, with quality from 7 to 100. Only the finished plate belongs in the game.

For a project font put a TrueType file inside `assets/` and use `"fonts": [{"file": "face.ttf", "size": 24}]` in the recipe. Blood rasterizes printable ASCII at build time with nonzero winding and four-bit coverage. It reads Unicode cmap 4 or 12 and quadratic glyf outlines, including composites. It ignores hinting and uses the default outlines of variable fonts. WOFF2 and CFF containers are unsupported here. The player receives only the masks and advances. Keep a bundled family for exact historical pixels.

Every build uses the same packer, also after running an artwork recipe. For a recipe that already produced its files, pass `--art PATH.rpk` for the game block and `--atlas PATH.png` for a generated atlas when the presentation declares one. Blood validates the exact zlib stream, normalizes a word count to bytes and keeps the original compressed bytes for standalone blocks. `./rend art NAME [--renderer pixels|quads|stage]` runs the game's Blood recipe in a private directory, prints the output path and leaves source files untouched. The game must declare the requested renderer. [Riftfall](milestone-10.md#refresh-the-artwork) has two presentations. [Foxfire](worlds.md#refresh-a-stage-atlas) uses this command to regenerate checked-in artwork for review.

For raw frame capture, pipe **one to 64 complete frames** from a sprite or stage session into `./rend render GAME`. This is a binary interface. A frame contains 12,328 little-endian 32-bit words, including unused packet slots, as in the [preview protocol](preview-protocol.md). Each output picture has width × height × 4 bytes in RGBA order, top row first. Provide a fresh output file. A recording contains inputs and needs replay before it can supply frames.

```sh
./rend render foxfire < packets.bin > frames.rgba
./rend check foxfire --native
```

Use `./rend render GAME --stream` for a long-running tool. Prefix each batch with a single unsigned byte holding the number of frames (1–64). Read exactly that many complete pictures in input order before sending another batch. There is no output header. Close stdin at a batch boundary to finish. The worker loads textures once, so restart it after an artwork or shader edit.

The native renderer compiles the fragment program into the recorder. It takes the stock vertex projections, or one of the game's own that keeps packets upright, and reads PNG textures and single WebP backgrounds. A change to the fragment program rebuilds the measured worker. A changed picture is read on the next launch. The raw renderer refuses unsupported input and the native check reports missing coverage.

## Check that it is not broken

```sh
./rend check foxfire
./rend check foxfire --native
./rend check riftfall --full
./rend check GAME run.tape another.tape   # for a game that hears from a server
```

The command plays the game with its own policies and with simple players that hold a key, press at random or interrupt a policy. It works for every game. It fails when something is broken and prints a command that shows each problem, mostly a recording in `.rend/check/`. **Passing means "not broken", not "good".** There is no score.

Blood plays the batches, records samples and replays them in used memory. It can measure games that draw their own pixels, typed quads with a single PNG atlas and background, and [sprite and stage shaders](#pack-and-draw-with-blood) with standard vertices. The default command also builds the game's WebAssembly module and plays it in [Blood's own machine](engineering-plan.md#blood-self-sufficiency), so machine code and the module check each other. That pass draws every other renderer too, including dynamic screens and quads with a material of their own. Only the selected pixels go to the flash meter. No part of it needs Node or a browser.

Use **`--native`** for a fast local pass with just Blood and a native compiler. The report lists the skipped Wasm comparison and any missing picture coverage. Run the default command before claiming cross-target agreement.

| Check | What counts as broken |
| --- | --- |
| It can end | No policy finishes a seed within ten minutes of play, nobody presses anything and the run never ends, or a typed world still changes after the end |
| It can be won and lost | Nobody wins or nobody loses. That is no proof, and the report says so |
| Play without thought does not win | Doing nothing, holding one input or pressing at random surely wins over 5% of runs |
| It is the same everywhere | Native, Wasm, a replay or a second run in the same memory ends in another world |
| The odds are honest | A profile changes a win or a loss and `export.json` does not say so |
| It does not flash dangerously | More than three flashes within a second over a quarter of a 341 × 256 area, on a picture 1024 pixels wide ([WCAG 2.3.1](https://www.w3.org/WAI/WCAG21/Understanding/three-flashes-or-below-threshold.html)) |
| It never stops working | A trap or a refused input |
| It takes its messages at any moment | The same, while a recording plays with the game's [messages](worlds.md#pass-messages-with-a-tick) later, twice or never |

**A game that hears messages needs recordings for the last one**, since no player here can say what a server does. In a recording everything came in one order, and a game can rely on it without knowing. An arrow that takes longer than a bite may land after it, and the difference of the two is below zero. So the check plays each recording 24 times, or until one of them stops, and draws what follows on a message. Every message of a kind from 16 comes up to a second later, twice or never, while the inputs and the facts of the server stay in place. The world ends up elsewhere, which is fine. It must not stop. Use a recording in which much happens.

Each line gives its sample size, and what could not be checked is listed as **not checked**. A slow game gets fewer runs. The flashing is not checked of a game whose artwork is missing, though everything else still runs. `--full` plays about ten times as long, `--seed N` starts from other seeds and `--json` prints one report for a tool.

Flashing is judged on real pictures of every renderer. The shaders of [sprites and stages](games.md#see-it-without-a-window) run only on the pixels that the measurement reads, 20,736 of them at 960 × 540. Each has the same color as in the whole picture, so nothing the full size would report can hide. The command under a finding makes a sheet of the second that failed. Fast scenery with many small lights can fail too, so look before you decide what to change.

A material that the painter refuses leaves flashing **not checked**, with the file and line that it refused.

**A game with a [room](rooms.md) is over when its room says so**, and the players of this check have none. If no run ended, the first three checks are **not checked** and name the command that plays whole matches. Everything else is checked as usual.

Two settings in `export.json` answer what no bot can know. The report repeats them.

```json
"waits": "The title screen waits for a choice.",
"odds": { "7": "How hard the car steers, from 1 to 5. 0 is the same as 3." }
```

- **`waits`** says why a run may go on forever without input.
- **`odds`** describes a mask of profile bits that changes results. With 16 profiles or fewer, all are played. Otherwise the check tries each bit alone, all bits, and all but one. A game that draws its own pixels can also carry something into its next run inside its world, which is not checked. Neither is how the host picks seeds.

## Make it as hard as you want

Say who should find the game how hard, and name a few constants that may change. `./rend tune` looks for values that get there. **It aims at your target and at nothing else.** It cannot tell whether the game got better, and it never edits the game.

```sh
./rend tune foxfire --goal 'survivor wins 40..60%' --knob GRAVITY:5..10 --knob GLIDE:30..50
```

For a short native search, try `./rend tune foxfire --native --goal 'survivor wins 40..60%' --knob GRAVITY:5..10 --seconds 1`. Blood builds one search worker and reuses each distinct setting. The time limit applies to search. Verification and the build from source take additional time. The default command also replays the answer in Wasm when the host is available.

Two settings can meet the same goal and play differently. Compare distance and hearts as well as wins. Watch the typical loss that comes with it, and apply a patch with `git apply` only if you like the game better.

| Goal | Meaning |
| --- | --- |
| `survivor wins 40..60%`, `survivor loses ..10%` | The share of runs. Leave out one end for at least or at most |
| `survivor lasts 30s 80%..` | The share that wins or is still going after 30 seconds |
| `survivor reaches distance 36000 50..70%` | The share that ends with at least this much of a metric |
| `pilot distance ..20000` | The average of a metric |

Repeat `--goal` for more. A curve fits better in a file, used with `--plan curve.json`.

```json
{
  "goals": { "survivor reaches distance": { "12000": "90%..", "36000": "50..70%" }, "pilot wins": "80%.." },
  "knobs": { "GRAVITY": "5..10", "GLIDE": "30..50/10" }
}
```

- **A knob** is a whole-number constant in the game's own package, up to six at once. Its value may be arithmetic, and constants made from it follow. `/10` sets the step. A name that is missing or declared twice is refused, and so is one that Blood needs while compiling, such as a pattern in `match`.
- **An answer** changes as little as it can, as a share of each range. A second one must differ from it by a fifth of some range, so there may be only one. Each is confirmed on 1,000 seeds that the search never played, then built from the patched source, which must match the outcome, input count, final hash and metrics on all 1,000 seeds per goal policy.
- **No answer** fails the command. It shows the closest setting and the limits that hold it back. If the current rules already meet the goal, it says so and stops.
- **Any command that plays the game takes `--patch FILE`**, so you can run, compare, check or replay an answer before you apply it.

Results go to `.rend/tune/GAME/`, and `--json` prints them for a tool. The same command gives the same answers unless the search runs out of time, which the report mentions. `--seconds` allows more than 30.

## Start a project

Create three files under `examples/yourname/`. The folder name, package name and Blood namespace must agree. Use lowercase letters, digits and underscores, beginning with a letter. Rend discovers the game directly. You can leave `workspace.blood` alone.

In `package.blood`, declare the engine dependency and give the game no system access.

```blood
Package { name: "yourname", caps: [], deps: [Dep { name: "rend" }] }
```

In `export.json`, set the resolution, world size and controls. `keys` is the union of all allowed input bits. Two physical keys can share a bit.

```json
{
  "renderer": "pixels",
  "id": "org.example.yourname",
  "title": "YourName",
  "display": "Your Game",
  "description": "Hold Space to light up the screen.",
  "width": 320,
  "height": 180,
  "words": 1,
  "keys": 8,
  "tape": { "extension": "ysg", "magic": ["YSG1"] },
  "bindings": { "Space": 8 }
}
```

Pick a unique four-character recording header in `tape.magic` so the player can refuse another game’s recordings. Run `./tools/check-games` to catch duplicate headers and app IDs.

Use physical key codes such as `KeyA`, `ArrowLeft`, `Space`, `Enter`, `Escape`, `Digit1` and `Numpad1`. The [key table](../tools/kiln/build/src/core.blood) lists the codes all players understand. **V** saves a recording unless the game [binds it](#use-shift-and-v).

`KeyF` toggles full screen unless the game binds it. A bound F reaches `tick` like any other key. Full screen then stays on Control-Command-F on the Mac. To offer it with the mouse in both players, define `pub fn pointer(screen: u32, x: u32, y: u32) -> u32` and return `rend.pixels.FULLSCREEN` over your own button. The Mac also has [window buttons](#window-buttons). In a typed world `rend.pixels.SETTINGS` opens the [settings](worlds.md#show-the-settings-from-your-own-button).

### Use Shift and V

Bind `ShiftLeft`, `ShiftRight` or `KeyV` like any other key. The binding is the whole opt-in, and a game without it keeps the same players to the last byte.

```json
"keys": 31,
"bindings": { "Space": 1, "ShiftLeft": 2, "ShiftRight": 2, "KeyV": 4, "KeyQ": 8, "KeyE": 16 }
```

Give both sides one bit for "either Shift", or a bit each to tell them apart. There are no chords to declare. `tick` and `step` get every held key in one mask, so `keys & 2 != 0 && keys & 4 != 0` is Shift and V. The recording has the same mask, and scripts name the keys as in `--keys ShiftLeft+KeyV`.

- **A held Shift stays held.** On a shared bit, pressing or releasing one side while the other is down changes nothing. Key repeats are ignored.
- **It never sticks.** Losing the focus, entering a [text field](worlds.md#let-someone-type) or taking over a replay lets go of it. It counts again after a new press. If a release gets lost, the next key or mouse movement lets go of it. A finger on the screen leaves it alone.
- **It leaves a replay running**, since it may begin a shortcut of the system. Any other bound key still takes over. The words over a page never name Shift, so give `primary` another key too.
- **It stays out of shortcuts.** While Ctrl, Alt or the system key is down, no new key reaches a game that binds Shift or V, in any player. A key that was down before stays down, except behind Command on the Mac.
- **On the Mac a click with Shift plays.** Without the binding it moves the window. The bars and the [window buttons](#window-buttons) still do.

A typed world that runs out of bits can give its keys [a word of their own](worlds.md#bind-more-keys-than-a-mask-holds). Shift and V behave the same there.

A game that binds V gets another way to save. V itself then only plays, and the paste shortcut of the platform is never a press.

| Player | How to save a recording |
| --- | --- |
| Web, also in a replay or a rematch | The button **Save replay** in the upper left corner. It works with the mouse, a finger, or **Tab** and **Enter**. A stage that [follows the screen](worlds.md#keep-clear-of-the-save-button) hears of its place. With a fixed stage, keep that corner free of anything a player has to press. |
| Mac app | **File → Save Replay…** or **Command-S** |
| SDL on Windows and Linux | **Ctrl+S**, which the window title names. The message about the saved file lets go of every key. |
| SDL on the Mac | **Command-S**, also in the title |

What the platforms do not allow:

- On Windows, and in Safari and Chrome on the Mac, a page hears only the last of two Shift keys go up. With a bit for each side, the first one stays down until then.
- In Chrome on Linux the release of one Shift does not say whether the other is still down. If the release of the other got lost, it stays down until the next key or mouse movement.
- On Windows with Num Lock on, Shift with a key of the number pad releases Shift for that key. Do not build chords from these.
- Five quick presses of Shift offer Sticky Keys on Windows. Prefer holding to tapping.
- Firefox opens its own menu on a right-click with Shift, and browsers may turn the wheel sideways while Shift is down.
- Ctrl, Alt and Command cannot be bound.
- A game that binds **Tab** takes it from the button. The button then needs a mouse or a finger.
- Android and iOS show no way to save in the SDL player. V needed a keyboard there too.

`./tools/checks/run keys --browser --portable` presses these keys in Chromium, WebKit and SDL, and imitates what other systems report. On a Mac, `./rend blood test tools/kiln -k "keys: "` presses the keys in its view.

### Write the rules

In `src/game.blood`, supply three functions. They return 1 on success and 0 on refusal. Rend generates the player bindings under `.rend/`.

```blood
namespace yourname

pub fn reset(seed: u32, profile: u32, mut s: [u32]) -> u32 {
    s[0] = 0
    1
}

pub fn tick(keys: u32, x: u32, y: u32, mut s: [u32]) -> u32 {
    s[0] = keys & 8
    1
}

pub fn paint(s: [u32], prev: [u32], alpha: u32, mut pixels: [u32]) -> u32 {
    let rgb: u32 = if s[0] == 0 { 0x141832 } else { 0xffb070 }
    let color = rend.pixels.opaque(rgb)
    for i in 0..pixels.len() { pixels[i] = color }
    1
}
```

Run `./rend dev yourname --target web` and hold **Space**. The screen turns amber. Change `0xffb070` to another color, save the file and press Space again. Use `./rend run yourname` to play without watching for edits. It opens a native window on Apple silicon or the web player elsewhere and needs no Node.js. An open page keeps its address and its save when you build it again.

`reset` must initialize every word, including when handed a previous run's state. At 60 ticks per second, `tick` receives held keys and pointer coordinates in game pixels. To detect release, store the previous key mask in the world.

## Draw a frame

The session lends `paint` two read-only world slices and a writable surface with one u32 per pixel in row order. Fill the surface every time. Keep no borrowed buffer beyond the call. Interpolation runs from 0 for the previous tick to 256 for the current one. A draw can be skipped, repeated or retried, so keep effects, scoring and random decisions in the simulation.

For direct stores, `rend.pixels.opaque(0xRRGGBB)` packs an opaque word for the target’s byte order. For [drawing functions](../engine/src/ink.blood), pass `rend.pixels.color(0xRRGGBB)` and a separate opacity from 0 to 255. Put these lines after the background fill.

```blood
let gold = rend.pixels.color(0xffb070)
rend.rect(mut pixels, 320, 140, 96, 40, 2, gold, 200)
rend.halo(mut pixels, 320, 160, 72, 32, gold, 120)
rend.disc(mut pixels, 320, 160, 72, 9, 9, gold, 255)
rend.hoop(mut pixels, 320, 160, 72, 16, 16, gold, 180)
```

The first number is the surface width. Coordinates start at the top left and grow right and down. A rectangle takes its top left corner, width and height. A halo takes its center and radius. A disc or hoop takes its center and two radii. All four clip to the frame.

## Window buttons

The Mac window has no title bar. Move the pointer toward the top left of the window and close, minimize and full screen fade in there. The engine draws them at the display's resolution on a layer of their own, so they are the same size in every game and never reach its picture, a browser, a recording or a replay. They stay away while a screen's `describe` reports `action`, unless it is also `home`. Once the action ends, they wait for half a second without a click and for the pointer to move off them, so a player who is still clicking cannot close the game. A game without `describe` always offers them. A window under 240 × 120 points has none. This works for every renderer and for typed worlds.

`pointer` can offer the same actions over anything the game drew. Return `rend.pixels.CLOSE`, `MINIMIZE`, `FULLSCREEN` or `MOVE`. To replace the standard buttons, a game of words also defines `window`. It runs after every `paint` on the Mac and draws over the finished picture.

```blood
pub fn pointer(screen: u32, x: u32, y: u32) -> u32 {
    if y >= 12 { return 0 }
    if x < 12 { rend.pixels.CLOSE } else if x < 24 { rend.pixels.MINIMIZE }
    else if x >= 308 { rend.pixels.FULLSCREEN } else { rend.pixels.MOVE }
}

pub fn window(screen: u32, hover: u32, full: bool, mut pixels: [u32]) -> u32 {
    if hover == 0 { return 1 }
    let bright = rend.pixels.color(0xfff3d6)
    rend.disc(mut pixels, 320, 6, 6, 4, 4, bright, if hover == rend.pixels.CLOSE { 255 } else { 120 })
    rend.disc(mut pixels, 320, 18, 6, 4, 4, bright, if hover == rend.pixels.MINIMIZE { 255 } else { 120 })
    rend.disc(mut pixels, 320, 313, 6, 4, 4, bright, if hover == rend.pixels.FULLSCREEN { 255 } else { 120 })
    1
}
```

`hover` is the answer under the pointer, or 0 when it is elsewhere. `full` is true in full screen, where minimize and move do nothing. A button acts when the press is released over it, and the press never reaches `tick`. With your own `window` you also decide which screens offer the buttons, so return 0 from `pointer` where a stray click could end a fight. In a browser only `FULLSCREEN` has an effect. Every other press there goes to the game.

## Choose extra features

- **Policies** use names in `policies` array order. Supply `pub fn agent(s: [u32], policy: u32) -> u32` for the next key mask, `pub fn start_profile(policy: u32) -> u32` for the disposable starting profile and `pub fn outcome(s: [u32]) -> u32` for running (0), won (1) or lost (2). The single-run tool and the batch worker use these same functions.
- **Observations** use `metrics` in declaration order. Each value selects `sum`, `max` or `last`. Supply `pub fn observe(version: u32, s: [u32], mut fields: [u32]) -> u32`. Return the number written, or zero on an unsupported version or capacity. The `observations` version defaults to 1. Change it when the meaning or order of fields changes.
- **Recordings** store the seed, initial profile, input runs, final world hash and checksum. Without `tape`, the format is `RND1`, the file extension is `.tape` and the profile mask is zero. Without `metrics`, a playtest reports an empty metrics object. To version the rules, set `tape` as in [Foxfire's project](../examples/foxfire/export.json). List four-character identifiers oldest first. The position plus one selects the rule version. Add `tick_version` to support older rules. New recordings use the last version. The duration limit is one hour. A game that hears much from outside can record [in pieces](pixel-tape.md#recordings-in-pieces), each of which plays alone.
- **Sprites and sound** use `art: true` and [an asset list](../examples/riftfall/assets/pack.json). The [packer](../tools/kiln/art/src/parts.blood) reads the listed files. The [atlas](../engine/src/atlas.blood) prepares them in Blood. `audio` supplies the sample rate. Return a bit per requested clip from `sound`, in the order of the sound list. The player delivers cues on a tick, independently of drawing.
- **Custom art** can use a single prepared block in place of the asset list. For example, put `{"prepared":{"from":"field","art":"scene.rpk","icon":"Scene.icns"}}` in `assets/pack.json`. The builder compiles `examples/field/recipe/package.blood` and calls `field_recipe.main` with the checkout root, output directory, renderer and requested name. The recipe writes the named files there plus `inputs.json`, a nonempty array of absolute paths to every file it read. The cache follows both the source code and those inputs. A variant can share the [Siege recipe](../examples/siege/recipe/src) with a [recipe.json](../examples/legions/recipe.json) in its own folder. The block starts with a little-endian 32-bit length in bytes or words, followed by one zlib stream of whole words. Blood receives the inflated words in `prepare`. The icon is optional and requires `icon: true`.
- **Demos** use the first policy and restart on a win or loss by default. A game can supply `spectator(s)` to choose other inputs or return `rend.pixels.AGAIN`. With no policies, set `"demo": true` to use that callback. Set `"demo": false` to opt out.
- **Saves** require a pair of storage keys in `save`, a profile mask in `tape.profile`, and a `profile` function. Only live play can offer a write. A failed write is retried. Seeded runs, demos, replays and practice stay disposable.
- **Screens and controls** can supply `describe`, `pointer`, `touch` and `pad`. A screen change releases held keys. Pointer hits use the last presented screen. A pad receives its device layout explicitly. See [Riftfall's input rules](../examples/riftfall/src/session.blood).
- **Practice** in a [typed world](worlds.md#take-over-a-loss-in-a-player) works from a recording with no extra game hooks. A game with numbered words reserves `history` words. Implement `open_history`, `live` and `practice` to keep a branch distinct from the genuine run. A jump changes its stamp and resets interpolation. [Last Light](../examples/riftfall/src/last_light.blood) uses this to replay a defeat.

[The session](../engine/src/pixels.blood) defines the shared behavior. [The bindings](../tools/kiln/build/src/player_text.blood) show how optional art, backdrop and history slices extend the three functions. Keep the game's namespace free of foreign exports.

## Build and verify

```sh
./rend test foxfire --format=compact
./rend export foxfire --version 1 --targets macos,web
./rend export check foxfire --version 1 --runs 100
node tests/pixels/agent.mjs riftfall
./tools/check-pixels --live
```

Put Blood tests next to the rules in `src/game_tests.blood`. Run `./rend test yourname` with Blood options such as `--tag`, `--seeds` or `--replay`. Rend keeps the test workspace and cached results under `.rend/tests/`. Test dependencies must be in the root lockfile. To update snapshots in the original files, include the package in `workspace.blood` and use `./rend blood test examples/yourname --update`.

The same export commands work for `riftfall` or `yourname`. Choose a fresh version when building a changed release. A web export is a single offline HTML file. The Mac target requires macOS 15 or newer on Apple silicon and Xcode command line tools. See [all targets](games.md#build-and-update) for Windows, Linux and mobile. The check reads all targets for that version.

Each ZIP or HTML file must be smaller than 1,000,000 bytes by default. A project can set its own byte budget with `downloadLimit` in `export.json`. [Emberfall](../examples/emberfall/export.json) uses 1,835,008 bytes (1.75 MiB) to include the battlefield and sprites.

An Android package has a second limit. Everything beside the game's own rules, machine code, art and icon must stay below 700,000 bytes. An export that exceeds it names the five largest parts. To see all parts of a package, which add up to the file, run `python3 tools/export/measure.py android FILE.apk --parts`. It also reads the archives of the other native targets.

The export check reads the downloads, verifies their receipts, runs the packaged Wasm module and the Mac executable, and compares simulation and draw checkpoints. The live test separately checks actual Mac surfaces, Chromium and WebKit. It needs Playwright and the two browsers installed, with the test windows visible.

## Compare the players

Blood drives each player directly and checks its recording against the original. To try [the Foxfire jump](#change-one-jump) with just an installed Chromium browser, run the first command. The second also checks the Mac player and WebKit.

```sh
./rend replay foxfire "$run/leap.fox" --target web --browser chromium --evidence .rend/qa/runs
./rend replay foxfire "$run/leap.fox" --target both --evidence .rend/qa/runs
```

The witness runs without Node.js. Set `REND_BROWSER=/path/to/browser` to select a Chromium executable. WebKit needs the browser that `npx playwright install webkit` downloads. The Mac player needs an unlocked Apple silicon Mac.

Each successful run writes a new folder with the original recording, the players’ recordings, captures and `report.json`. Keep the Mac window visible. It plays in real time and compares captured surfaces with a headless replay. Chromium and WebKit use a simulated clock and compare the complete world and canvas at up to eight points. A game that draws packets must send the same ones, and its picture may differ by what a GPU rounds. This checks correctness. Measure [display speed](games.md#measure-how-smoothly-it-runs) separately. Choose `--target macos` for the Mac alone or `--target web --browser webkit` for WebKit alone.

## Edit a running game

```sh
./rend dev foxfire --seed 41 --target both
```

Use `--target web` for just the browser or `--target macos` for just the Mac. The command stays open until you press Ctrl-C. Each player starts with the same seed and its own disposable session. For example, change `GRAVITY` from 7 to 5 in [Foxfire’s rules](../examples/foxfire/src/trail.blood) and try the next jump.

Rend watches the game and the packages it depends on, including the engine. Each client tries the new rules and art on a copy of its own world, previous tick and history, checks the profile, draws and runs up to 60 quiet ticks. The Mac player also asks them for every [painted piece](drawing.md#paint-parts-of-the-picture) in view or soon to come, without painting it. The terminal prints the revision each player accepted or the reason it kept playing the old one. A compiler error leaves both players alone. A successful swap ends the current recording because one tape cannot describe two sets of rules.

Restart after changing the controls, storage keys, buffer sizes or meaning of any world fields. A successful trial cannot detect every change to a word's meaning. A [typed world](worlds.md) refuses any change to its fields. The Mac keeps loaded libraries mapped until exit. Restart to release them. Exported players omit the reload hooks.

```sh
node tests/pixels/preview.mjs both counter riftfall
```

This check needs Chromium through Playwright and a visible Mac window. It edits a scratch copy and checks both the world and samples from the displayed picture. Pass `web` for a browser alone.

## How a player calls Blood

The [generated session](../tools/pixels/session.blood.in) is the only part of the project that exports these calls. A platform build generates its own `game.h`. This sketch omits the pointer and count pair for each slice.

| Call | Work the host requests |
| --- | --- |
| `rend_prepare` | Prepare the supplied art and optional backdrop storage. |
| `rend_open` | Start a session with a seed, profile, rules version and access mode. |
| `rend_route` | Map a device event using the token from the last presented frame. |
| `rend_advance` | Consume one tick and return the effects for that tick. |
| `rend_draw` | Render the current view into a caller-owned surface. |
| `rend_buttons_at` and `rend_buttons_draw` | Name the standard window button under the pointer and draw all three on a clear picture. Native builds only. |
| `rend_window_draw` | Let a game draw its own window buttons over a finished surface. Native builds only. |
| `rend_profile` and `rend_agent` | Read the save value or request a policy's next input. The agent also gets the history, where a typed game keeps notes. |
| `rend_rest` | Hold a [typed run](worlds.md#how-a-host-calls-it) until the next press. Other games ignore it. |
| `rend_size` | Return the bytes of one world. |

The host owns the storage and keeps it alive for the entire call. State, history, previous state and output are distinct slices. Counts are in 32-bit words, except that a typed world counts as one. The web player refreshes its views when Wasm memory grows. Open, advance, prepare and draw return 1 for success. A refusal stops the operation. Handle effects only after a successful tick, even if the surface is busy. The [Mac host](../platform/native/macos/pixels.m) and [web host](../platform/web/pixels.mjs) deliver those effects without reading game fields.

## Test a signed update locally

This opt-in workflow installs complete builds on the developer's computer. It is written in Blood and needs no Node.js. A web trial opens Chrome, Chromium, Edge or Brave, and `REND_BROWSER=/path/to/browser` chooses another one. A Mac trial needs Apple silicon and an unlocked screen that no other app fills. For web alone, remove `,macos` and the Mac activation step. The older `ota pixels` spelling still works.

```sh
./rend ota game create foxfire
./rend ota game sign foxfire --targets web,macos
./rend ota game activate foxfire --target web
./rend ota game activate foxfire --target macos
./rend ota game status foxfire --target web
./rend ota game play foxfire --target web
```

Create the keys once. Keep `.rend/updates/GAME/publisher` private. They sign with Blood's own Ed25519, which nobody has audited. That is fine for trying updates on your own computer and [not for a public release](delivery.md#player-update-and-recovery). Each target has its own installation and save under `.rend/updates/GAME/installed`. The Mac trial uses a separate bundle identifier. A normal `./rend export` contains no installer or signing key.

To sign a page that you already exported and tested, use `./rend ota game sign foxfire --page Foxfire.html`.

With the window open, edit the game and run the sign command again in a second terminal. The running launcher follows the feed. A closed client can take the latest offer with `activate`. Look for the installed sequence in `status`. A signed offer alone does not mean the client started it.

Each trial runs the exact installed files with a copy of the current save. It must produce a picture with more than one color and leave that save intact. The Mac checks a surface held by the compositor or copies a Metal drawable and waits for confirmation that it appeared. A browser can discard its WebGL drawing buffer after presentation. In that case the trial also checks the displayed canvas, by itself at the expected size. A blank opening screen that lasts 15 seconds will fail this check. A failed trial leaves the previous game available.

A release can change a [painter](drawing.md#paint-parts-of-the-picture), the pictures in a [library](drawing.md#show-pictures-by-name) or their settings. A trial fails if a painter fails or a rule stops while listing what a piece needs. A Mac trial also fails if a library picture it requested is damaged. Running out of memory on the Mac does not by itself count against the release.

A painter must be able to draw without tiles. During the trial, every configured tile request gets an empty response. This includes relative addresses. The trial never reads tiles from the page's folder. Other network requests still fail the trial.

After two or more releases, offer the first again under a new sequence with the following commands.

```sh
./rend ota game rollback foxfire 1
./rend ota game activate foxfire --target web
```

An update copies every file that the installed release or the one before it already holds, and fetches the rest. Each copy must have the signed size and hash, so a damaged one is fetched again. A web release is one HTML file, so any change fetches the whole page. On the Mac a new asset pack also fetches the executable and the bundle's seal, because the app's signature covers the pack.

An interrupted download leaves the installed game and its save alone. The next attempt fetches everything that changed from the start, including files that had already arrived. No file may exceed 16 MiB, so a page or a Mac app with a larger library cannot be signed. `play` tries again by itself, and `activate` tries once each time you run it. An update that failed its trial, or was cut off during it, is not tried again on that installation. Sign a new release instead. A Mac trial whose window was hidden, for example behind another app in full screen, does not count as a failure. Try it again when the screen is free.

A new application identity, resolution, save key, input mapping or set of player capabilities needs a new installation. Use a separate `--dir` for that installation from `create` onward. Changes to system integrations require rebuilding the player. These commands do not distribute games to other devices.

`./tools/check-updates` repeats the failure and recovery tests in disposable folders. Foxfire and Riftfall each go through six releases, two broken on purpose. A test game with painted pieces does the same, and one with a library is updated and rolled back. On Apple silicon the same games also run as Mac apps, which `--web` leaves out. The WebKit tests need the browser that `npx playwright install webkit` downloads.

### Try an update in Foxfire

`./rend ota` uses the same local installer for Foxfire. These commands assume a fresh installation in `.rend/updates/foxfire`, so the first release is number 1. For a separate installation, add the same `--dir DIR` to every command. Keep this terminal running.

```sh
./rend ota start
```

In another terminal, change `GRAVITY` in [trail.blood](../examples/foxfire/src/trail.blood) from 7 to 5 and save. Publish the edit, then wait for `status` to show that the installed sequence has caught up with the offer.

```sh
./rend ota publish
./rend ota status
```

Play the new rule, then offer the first build again. The rollback gets a new sequence. Check the installed sequence before stopping the player. Restore the source edit separately.

```sh
./rend ota rollback 1
./rend ota report
./rend ota stop
```

The default target is web. For both builds use `./rend ota init --targets web,macos` before starting and the same `--targets` with each publish. Choose `--target macos` on `start`, `status`, `report` and `stop` for the Mac installation. `start --no-open` runs the activation trial and exits. `report` adds expiry and build sizes.

The [old two-server lab](milestone-5.md) is no longer in the repository. `./rend ota status --dir .rend/ota` still reads the signed offer of an existing one and leaves its keys and saves alone. The new commands use a local folder and build from the checkout, so omit the old port and example flags.
