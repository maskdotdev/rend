# One game session for every renderer

[Quickstart](../README.md) · [First project](pixels.md#start-a-project) · [Session code](../engine/src/pixels.blood) · [Server worlds](milestone-4.md)

Choose a renderer for the picture. Use the same commands for input, playtesting, recordings, live control, delivery and recovery. The Blood game owns its rules. A presenter receives either an RGBA surface or a bounded list of draw commands. The rules live in numbered words or in [an ordinary struct](worlds.md). Either works with every renderer, command and player.

## Find a game

```sh
./rend games
./rend games --json
./rend run foxfire --seed 12 --target web
./rend dev foxfire --target web
```

`dev` watches a disposable session until you press Ctrl-C. `run` without a seed uses the game's own save when it declares one. `--demo` uses the first policy and starts another game when `outcome` reports a win or loss. A game can supply `spectator` for custom timing or set `"demo": false` to opt out. Without a policy, a demo needs `"demo": true` and `spectator`. Run `./rend test GAME --format=compact` to test one game's Blood sources, including games outside the root workspace.

| Game | Picture | Try this | Recording |
| --- | --- | --- | --- |
| [Emberfall](milestone-9.md) | Pixels | Defend the gate with 1,000 fighters | `.emb` |
| [Foxfire](../examples/foxfire) | Stage | Hold Space to leap or press right to dash | `.fox` |
| [Fractara Practice](../examples/fractara/session.blood) | Stage | Play a client encounter with recorded replies | `.fcp` |
| [Grand Siege](grand-siege.md) | Pixels | Command 100,000 fighters | `.gsg` |
| [Legions](legions.md) | Pixels | Command 10,000 fighters | `.leg` |
| [Riftfall](milestone-10.md) | Quads (default), Pixels | Press C at the title to explore ten dungeons, or replay a fight and try another dodge | `.rfr` |

Write a new game as [a typed world](worlds.md). See [Foxfire’s rules](../examples/foxfire/src/trail.blood) for a complete example. The [Targets fixture](playtesting.md) exercises the headless CLI separately.

The [setup guide](preview.md#set-up-a-workstation) covers the compiler, Wasm linker, browser and Mac prerequisites. Fractara and the siege games need local, authorized Fractara artwork to draw. Run simulations without loading that artwork. Keep private packages and evidence under `.rend/`.

### Read what a game resolves to

```sh
./rend games riftfall --json
./rend games ../moth --json
```

This validates one game, here or in [its own folder](#keep-a-game-in-its-own-folder), and prints the settings that the tools share. The first call builds a small native [Blood program](../tools/kiln/) with the pinned toolchain. Later calls reuse it until its sources or the pinned Blood version change. Neither Node nor Bun is required. The game itself is never compiled by this command.

Rend reads the manifests and asset settings on each request. The catalog checks the dependencies and source paths of all games together. Asking about just one game reads its settings even if another project is broken. Session builds and campaign workers use the same [package discovery](../tools/kiln/build/src/discovery.blood) before staging their files.

| Field | What it holds |
| --- | --- |
| `game`, `folder` | What to type for this game in a command, and where it is |
| `project` | The validated settings with defaults filled in: size, keys, bindings, controls, tape, save keys, policies, metrics and `downloadLimit`. An optional feature that the game does not use, such as `save` or `music`, is absent or `false`. `history` includes the words that Rend adds for messages and [poses](drawing.md#animation-that-no-recording-has). A typed world has no `words`, since only its build knows its size |
| `renderers` | Each renderer that the game declares, which one is the default, its presentation and `frameWords`, the size of its drawing buffer. `pixels` has neither of the last two |
| `recording` | The longest recording in ticks and the most bytes that a recording file may have |
| `targets` | For each export target and architecture either the `player` that `./rend export` uses without `--player`, or `refused` with the reason |

`session` is the page or the native Mac app and `portable` is the SDL player. [One Blood function](../tools/kiln/build/src/catalog.blood) decides this for the description and for session exports, so a refused export stops before anything is built. The answer is about the settings of the game. It does not say which SDKs this computer has, whether the artwork exists or whether the rules compile.

## Keep a game in its own folder

A game can live anywhere on this computer, for example in a private repository of its own. Give its folder where a command takes a name.

```sh
./rend dev ../moth
cd ../moth && ../rend/rend playtest . --policy dodger --seed 1
```

`run`, `dev`, `live`, `test`, `playtest`, `replay`, `inspect`, `fork`, `check`, `tune`, `share`, `runs`, `devices`, `pace`, `export` and `games --json` all take one. A folder has a slash in it, or is `.` or `..`. Anything else is a name from `./rend games`, whose list has only the games in this repository.

- The game holds the [same files](worlds.md#write-the-four-files) as one under `examples/`. Its name is the one in `package.blood`, whatever the folder is called, and no game here may have it already. Two of your own need different names too, since builds and playtests are kept by name.
- It uses the packages of this checkout, such as `rend`, and packages in its own folder with `.Path`. Links and other folders are refused. Shared files keep their `@engine/shaders/...` and `@examples/NAME/...` paths.
- Nothing is written into its folder. Builds, recordings of [playtests](#let-people-play) and exports go to `.rend/` of this checkout under the game's name. A compiler message calls its files `games/NAME/src/...`.
- A patch from `tune` counts from the game's folder, so its own Git can apply it.
- Compact cartridges and [signed updates](#build-and-update) stay in this repository for now.

Two copies of the same external game can share a web or portable module in this Rend checkout. The compiler sees the same `games/NAME` in both. The sources, package manifests, resolved settings and build tools must match. Even a comment in `package.blood` changes the build name. A setting that includes the folder, such as a local sound table, also keeps the builds separate. Native builds and artwork still use the game's folder.

`./tools/checks/run elsewhere` uses a game this way with every command.

## Play, inspect and change one input

Use an agent listed by `./rend games` or a JSON list of ordinary player inputs. A game needs no agent to record, replay, fork or run a live debugging session.

```sh
run=$(mktemp -d)
./rend playtest foxfire --policy pilot --seed 26 --ticks 240 --save "$run/trail.fox"
./rend replay foxfire "$run/trail.fox" --at 60 --frame "$run/before.png"
./rend fork foxfire "$run/trail.fox" --at 60 --keys ArrowRight --recorded --save "$run/dash.fox"
./rend replay foxfire "$run/dash.fox" --target web
./rend playtest legions --policy defend --trials 4 --ticks 120 --jobs 2
```

The other commands also take any game. `check` says whether it is [broken](pixels.md#check-that-it-is-not-broken), `playtest --against` and `--watch` show [what an edit changed](pixels.md#see-what-an-edit-changed), and `tune` finds constants that make it [as hard as you want](pixels.md#make-it-as-hard-as-you-want). A patch from `tune` works with `--patch` in all of them. `inspect` [answers by field name](worlds.md#find-out-why) and needs a typed world. `share` and `runs` show [what people do](#let-people-play) with a game.

Inputs are numbered from zero. `--at 60` inspects the state just before that input. The fork verifies the parent, preserves the first 60 inputs, changes one and follows the recorded suffix. Use `--policy NAME` instead of `--recorded` to let an agent react. The result includes the parent hash, the state at the decision and the new outcome. Never overwrite the original file.

```sh
cat > "$run/commands.json" <<'JSON'
[{"keys":"none","ticks":20},{"keys":"Space","ticks":12},{"keys":"none","ticks":20}]
JSON
./rend playtest foxfire --inputs "$run/commands.json" --save "$run/jump.fox"
./rend fork foxfire "$run/jump.fox" --at 20 --keys none --recorded --save "$run/later.fox"
./rend replay foxfire "$run/later.fox"
```

The fork delays the jump by one tick. A step has `keys` and optionally `point` (for example `"42,42"`) and `ticks` (default 1). A key can be a numeric mask, `none`, or physical keys and named controls joined with `+`. Scripts carry the last point forward. The limit is 216,000 ticks per recording.

With [fingers](worlds.md#follow-several-fingers), add `"fingers": [[0,100,80],[1,200,80]]` to a step for two touches, each `[id,x,y]`. Move them apart in the next step, omit the field to hold them or use `[]` to lift both.

With a [wheel](worlds.md#turn-the-mouse-wheel), add `"wheel": {"x":80,"y":100,"across":0,"down":20,"pinch":false}` to scroll down 20 stage pixels on the first tick of a step.

With [axes](worlds.md#steer-and-aim-with-a-controller), add `"axes": {"left":[127,0],"right":[0,-90],"triggers":[0,127]}` to push both sticks and pull the right trigger from the first tick of a step. They stay so until another step has `axes`. What it leaves out rests, so `"axes": {}` lets go of everything.

A key with [a word of its own](worlds.md#bind-more-keys-than-a-mask-holds) stands in `keys` with the others, as in `{"keys":"KeyQ+Space","ticks":5}`. It stays down until a step leaves it out.

For a game with [text fields](worlds.md#let-someone-type), add `"typed"` to a step, for example `{"keys":"none","typed":{"field":7,"text":"Zoé","state":"finished"}}`. The first tick of the step gets it. Send the whole line. Choose `editing` (default), `finished` or `left`.

### See it without a window

```sh
./rend replay foxfire "$run/trail.fox" --at 60 --frame "$run/moment.png"
./rend replay foxfire "$run/trail.fox" --sheet "$run/sheet.png"
```

`--frame` saves one moment and `--sheet` puts nine labelled ones of a run into one picture, with [other ways to choose them](pixels.md#see-a-whole-run-at-once). Both work for every renderer and need no Node.js, window or GPU. **Look at a sheet after every change to the drawing.** It takes about a second. For something that moves, [look closer](pixels.md#look-closely-at-a-movement): every tick of a range, a part of the stage, the pictures between two ticks, two builds or a video.

[The painter](../tools/pixels/painter/src/painter.blood) runs the game's own shaders on the processor. It covers the usual GLSL, with functions, loops, arrays, matrices, `discard` and `fwidth`. It refuses the rest with its file and line, such as `struct`, `switch`, `#if` and variables outside functions. A game with quads gets its [own materials](drawing.md#a-shader-of-your-own) drawn the same way. A [vertex shader](pixels.md#look-closely-at-a-movement) may move and grow packets but not turn or bend them. WebGL has the last word on what is valid, since the painter accepts a few things that it does not.

`./tools/check-pictures` plays two recordings each of Foxfire and Riftfall in Chromium and WebKit. It compares eight moments of each with the pictures that Blood draws from the same frames. Fractara needs its own artwork for a picture and says so.

Blood decodes still WebP backgrounds without installing canvas. For a constant whole exponent up to 16, `pow` multiplies, as drivers do. GLSL gives a negative base no meaning.

`./rend replay GAME FILE --target web` or `macos` opens a verified recording in a player and needs no Node.js. For [cross-player evidence](pixels.md#compare-the-players), run `./rend replay GAME FILE --target both --evidence .rend/qa/runs` on an unlocked Apple silicon Mac with Chromium and WebKit. Blood drives the players directly. Browser worlds and draw commands must match the headless replay. Pixel surfaces compare exactly. The [GPU comparison](../tools/kiln/play/src/witness_picture.blood) permits a mean channel difference of 2 out of 255 and at most one percent of pixels with a summed RGB difference over 48.

## Let people play

```sh
./rend share                              # every game that builds here, for this computer
./rend share foxfire --host 192.168.1.20   # one game, for a phone on the same network
./rend runs                               # what was played
./rend runs foxfire                     # what happened, and which moments to look at
```

Open the address on a phone and play. **Runs come back as ordinary recordings**, so `replay`, `inspect` and `fork` work on it. There is nothing to fill in. Whether someone starts another run, and how soon, already says a lot. A tap on ⚑ holds the game and marks the moment as fun, dull, unfair or confusing, with a few words if the player likes. The flag appears with the first key, at the top left. If it covers something of the game there, choose `--flag top`, `bottom-left` or `bottom-right`. Buttons on the screen are usually at the bottom and a headline at the top.

`runs` replays each recording under the rules that made it. It lists how long the run lasted, how it ended, whether another one followed and what the player said. A recording of a game with its own title screen can hold several rounds. Below that, it suggests up to five sheets: first the marked moments, then runs that someone left halfway, the last end before they stopped and the quickest loss. It has no score. `--json` gives an agent the same facts.

```sh
./rend replay foxfire .rend/share/foxfire/RUN.fox --rules NAME --sheet moment.png --at 1704,1764,1824
```

- **Edit while they play.** A page has the latest rules when it opens. After an edit, open it again. A broken edit leaves the last page that worked. `--rules` replays a run from before the edit for as long as that build is in `.rend/pixels`.
- **A crash keeps its cause.** When the rules stop a game, the recording ends with the input that did it, so a replay stops there too. If the drawing failed or it happened in practice, only the message is kept.
- **Little gets lost.** A page sends a copy every 15 seconds, when a run ends and when the player leaves. Without a network it tries again until the page closes. A run counts from its first key and ends with the hour that a recording can hold.
- **What is kept.** Recording stops before the first text entered in a game field. The server keeps the recording, the marks, the size of the screen, whether it has touch and a random number that tells two browsers apart. A browser that blocks storage counts as a new one each time. It all stays in `.rend/share`. There are no names, and nothing is sent anywhere else.
- **Choose the network.** Anyone who can reach the address can play and add runs, without a limit, but nobody can change the runs of another page. The connection is plain HTTP. The default is this computer alone.

A page from `./rend export` contains none of this. Saves work as in ordinary play and belong to the address, so another port starts with an empty one.

## Play the same on every device

```sh
./rend devices foxfire                                  # machine code, Windows and three browser engines
./rend devices foxfire --on native,windows,chrome       # only these
./rend devices --on page --host 100.64.0.7             # any phone that opens the address it prints
./rend devices foxfire --on android-app --host 100.64.0.7   # machine code on an Android phone without a cable
./rend devices foxfire --recording run.fox --draw 10,0,1    # a recording, drawn every 10 ticks, never and always
```

A recording, a link or a match between two people is only worth something if the game plays out the same everywhere. This plays **one fixed course of 10,000 ticks** on each device and compares a digest of the world and the session after every tick and of every tenth picture. All bits count. Nothing is allowed to be nearly right.

- **The course.** The game's own policies play the first runs and the simple players of `./rend check` the others. It is written down once, on this computer, by the WebAssembly machine in Blood that also checks packages. No device uses that machine, so it is the reference. A device only repeats the inputs, so a bot may use floating point.
- **A recording as the course.** `--recording FILE` plays a recording of one game with everything in it: the first size or save, pictures that arrived, facts and messages. Repeat it for several. Before any device plays, the reference has to end in the world hash that the file names. A game that hears messages has no other course.
- **Drawing changes nothing.** `--draw 10,0,1` plays the course once for each number of ticks between pictures, and 0 draws none. The worlds, the sessions and what the game asks for have to be the same each time. Only the flag that waits for the next picture may differ. A game whose picture changes its rules is reported before any device plays.
- **The devices.** `native`, `windows`, `android`, `android-app`, `ios-simulator` and `ios` run machine code that Blood compiled for them, behind the interface that the [portable player](../platform/portable/session.h) calls. `interpreter` runs the module as an installed phone game runs an update. The rest are browsers. `--help` lists all of them.
- **A difference has a name.** The report says whether the world, the picture or the session differs, and between which digests. For a program it then finds the tick and, in a typed world, the field with both values and the input that made it. The last line is a command that repeats only this difference.
- **What did not run is not claimed.** A device that this computer can only build for is listed as not run. With `page` every phone that answers gets its own line with the name of its browser, and the first that has played every game ends the command.

Windows code can be built on any computer. The linker's libraries come from the pinned LLVM-MinGW, so a game needs nothing that Windows does not already have. Under WSL the course runs on Windows itself. `android` needs the Android NDK and a phone that `adb` can reach. If `adb` has several, choose one with `ANDROID_SERIAL`.

Blood uses full link-time optimization for the native Mac game library and the ARM64 libraries for Android, iPhone and the iPhone simulator. This lets the compiler optimize calls between a game and the engine. Measure the linked game for size. On iPhone the intermediate `game.a` can grow even when the app gets smaller. Exercise `interpreter` separately to check the update path.

**On a phone** the course can also be a small app, one for each game, in [platform/course/](../platform/course). It plays once when it opens and says in words whether it was the same as on the computer. It knows the digests it should end with, so it needs no connection for that.

- `android-app` also needs the Android SDK with platform and build-tools 35 or newer and a JDK. It installs the app through `adb`, starts it, waits for its result and removes it. With `--host` it needs no cable. Open the printed address on a phone in the same private network, install the app from that page and tap the link that plays the course. The app sends its result only to a private address. To find the tick of a difference, play the game again with `--on android`.
- `ios-simulator` needs a Mac with Xcode and one booted simulator. If several are booted, choose one with `REND_IOS_UDID`. A simulator runs the code on the Mac's processor, so it says nothing about the processor of a phone.
- `ios` builds the app for an iPhone. To run it, connect the phone, name your signing identity in `REND_IOS_IDENTITY` and a provisioning profile that covers `org.rend.course.*` in `REND_IOS_PROFILE`. Without them the game is listed as not run.

`./rend devices` needs no Node. A page can start WebAssembly only from JavaScript, so it has a few lines of it, and everything else there is Blood.

`BLOOD_TEST_TIMEOUT_MS=600000 ./rend blood test tests/commands -k "devices:" --engine native` plants faults that exist only in machine code and requires that each one is found. `REND_DEVICES=windows,chromium` chooses where. For the planted faults, include at least one of `native`, `windows`, `android` or `ios-simulator`. To check only ordinary play and recordings, for example on `interpreter` or `android-app` alone, add `--skip-tag planted`.

## Measure how smoothly it runs

```sh
./rend pace foxfire                               # Chrome on this computer, with its graphics card
./rend pace swarm --on mac                       # the Mac player, over the whole screen for the time it takes
./rend pace swarm --on page --host 100.64.0.7    # any phone that opens the address it prints
./rend pace foxfire --replay run.fox             # the same run on every device and after every change
```

Blood launches the players and collects measurements without Node.js. Choose installed Chrome or Edge for `--window`. For headless runs, `--on` also accepts `chromium`, `firefox` and `webkit` with the same browser discovery as `./rend devices`. For WebKit use the browser from `npx playwright install webkit`. The Mac window requires Apple silicon and the Quads renderer.

The game plays itself at the full resolution of the screen. After three seconds of warming up, the next twenty seconds (`--seconds` up to 1800) measure when the display asked for each picture and how long the ticks, drawing and showing took. The report flags any time in the background. If the display changed its rhythm, it says how many pictures it got for how long.

**Do not touch the phone while it measures.** A touch makes many phones faster for a few seconds, and then the number is not that of a game that is only watched. A phone that shows 60 this way can still show 120 right after a tap.

Nobody sees the console of a phone. The command therefore prints which browser opened the page and what went wrong in it: a shader that does not compile, a painter that stopped, a lost graphics card or a picture that has one color all over.

To measure what people see while they play, add `--touch` to `--on page`. The page then asks for a finger that keeps moving. The game never hears of it, so the bot plays on, and the report counts the pictures with a finger on the screen.

**A game with [painted pieces](drawing.md#paint-parts-of-the-picture) or a [library](drawing.md#show-pictures-by-name)** also hears in a browser whether they came in time:

```text
  nothing to show for a place on 0 pictures, at most 0 at once and 0 ms on end
  something coarser on 14 pictures, at most 3 at once and 90 ms on end
  painted pieces: at most 127 cells taken, 48.0 MiB on the card, 57.0 MiB sent there while measuring
  sending 0.05 ms a picture, at most 0.30, on top of the work, tiles kept 6.4 MiB, script memory 12.8 MiB, at most 24.6
```

The bytes on the card are those of the textures that the player asked for. A page cannot see how much memory the card has or what a driver adds. Script memory comes from browsers that tell it and leaves out the workers that paint. Tiles with a relative address need a server beside the page. `--files FOLDER` serves the files of a folder there, and the report says how many the page fetched.

[`benchmarks/voyage`](../benchmarks/voyage/src/make.blood) makes three games for this, one with painted ground from tiles, one with a library that does not fit into memory and one with both. They travel over a made-up sea by themselves, slowly, fast and with jumps, once around in a minute.

```sh
./rend blood run voyage.main -- .rend/voyage
./rend pace ./.rend/voyage/both --files .rend/voyage/tiles --on chrome --seconds 60
```

Compare missed intervals against a fixed target. A steady 30 pictures a second misses one interval per picture at 60 Hz (`lateAt60`) and three at 120 Hz. The Mac also reports `lateAtMax` against the screen's stated maximum (`refresh`). A variable refresh screen can run below that maximum. These counts estimate missed opportunities from gaps between submissions. They cannot tell you how often the panel actually refreshed. The median interval gives the observed rhythm (`display` in Hz), so a steady 30 can show zero misses against its own rhythm (`late`).

The portable player asks the graphics driver for vertical sync. If the driver refuses, Rend asks SDL to schedule callbacks at the display's current rate, or 60 Hz when the rate is unknown. It checks again on a screen change or resume and respects an explicit `SDL_MAIN_CALLBACK_RATE`. Some platforms control the callback loop themselves and ignore this hint.

For games that interpolate motion, the portable player looks at pairs of refresh intervals. Four consecutive pairs under 32 ms start blending. A pair averaging at least 80 Hz can start it sooner if the newest interval is under 15 ms or the previous pair also took less than 32 ms. This keeps a single catch-up followed by a normal 60 Hz refresh from switching modes. Three consecutive slow pairs turn blending off, so one missed refresh on a fast display can recover without snapping to a whole tick. The Blood simulation still runs at 60 ticks a second.

Before it measures, a game with quads hears where its pixels go, from a playthrough on this computer:

```text
Its pictures paint their screen 2.6 times over: material 100 1.00, sprites 0.55, material 26 0.31, material 1 0.08, ...
```

The estimate adds up quad rectangles on the stage after [occlusion culling](drawing.md#let-a-still-picture-rest). It includes transparent areas, even corners the GPU can trim. Use it to find expensive layers and measure their actual cost on the device. What covers most of the screen should have the shortest material, in [the right program](drawing.md#a-shader-of-your-own). The command also says so when things move between two ticks but `describe` keeps a fast display from showing it.

**To see whether a change made the game faster, pass a recording.** A bot can play another run as soon as the rules change, and a game that waits for people or a server may have no bot. With `--replay` each player gets the same inputs. The recording keeps its stage, so take one in the shape of the screen you want to measure, at least five seconds long. Three seconds warm up the player and the last second keeps it from running past the recording.

On a phone the recording waits for you to tap and turn the screen the right way. Both browsers and the Mac player report how many inputs they played and the hash of the world they reached. Rend checks that exact point against a headless replay before saving a measurement. If you take over from the recording, start the measurement again.

For a game with [quads](drawing.md), the headless survey also checks the complete recording against its final world before timing. A browser sends the last list with the pixels it drew, and this computer draws the same list on the CPU at the same size. One visit from a phone tells you whether it keeps up and whether it shows the right picture. The [limits](drawing.md#how-close-is-the-same) are the same for every device. This comparison does not compile [a game's own materials](drawing.md#a-shader-of-your-own) yet, so such a game hears that nobody compared its picture.

`swarm` is no game to win. It is [a flock of 100,000 birds](../benchmarks/swarm), each with its own place, speed, turn and color, and it exists for this measurement. A browser without a window has no display to keep up with. Its milliseconds mean something and its lateness little.

Use [`particles`](../benchmarks/particles/src/particles.blood) to measure transparent overdraw. Six streams run for a minute. The default `covered` policy puts an opaque gate in front of them. Compare with `veil` (alpha 254), `open` (no gate), `tiny` (small sparks) and `overload` (more and larger glows behind a taller gate). A veil must keep every glow that the open scene draws. On the same device, compare one policy at a time at the same resolution and seed.

Two more policies use the same heavy stream as `overload`. In `panels`, light must stay visible through three gaps between four staggered walls. In `joined`, six overlapping panels must show exactly the same picture as the single gate in `overload`. The [particle benchmark](../benchmarks/particles/README.md) records how much work these walls saved, what the search cost on the CPU and how to compare builds.

In a playable build, press an arrow to start. Hold right to open the gate, left for the veil, up for tiny sparks or down for overload. While holding down, add left for separate panels or right for joined panels. Release for the opaque gate. In the mobile player, start a drag on the left half of the picture and slide in the same directions.

The benchmark marks completion as a win after 3,600 ticks regardless of input. Expect `./rend check particles` to flag idle wins and no losses. `node --test tests/pixels/paint.mjs` checks the submitted layers, the hints for partly covered glows and the unchanged world during drawing.

```sh
./rend pace particles --on mac
./rend playtest particles --policy overload --seed 1 --save overload.sparks
./rend pace particles --replay overload.sparks --on mac,chrome
./rend playtest particles --policy panels --seed 1 --save panels.sparks
./rend pace particles --replay panels.sparks --on mac,chrome
./rend playtest particles --policy joined --seed 1 --save joined.sparks
./rend pace particles --replay joined.sparks --on mac,chrome
./rend playtest particles --policy veil --seed 1 --save veil.sparks
./rend pace particles --replay veil.sparks --on chrome
./rend pace particles --replay veil.sparks --on page --host 100.64.0.7
```

Use this computer's local address for `--host`, then open the printed page on the phone. The Mac player and browsers can take any of the seven recordings. Omit `--replay` for the default policy.

`--on chrome --window` opens a visible window over the whole screen, which follows the display. Without it Chrome has none.

`mac` opens the Mac player over the whole screen. It adds GPU time, the time from process start to the first presentation, and once a second the process's memory, processor time, energy as macOS estimates it and the thermal state. The Metal quad player starts with two display surfaces. After repeated delays it can ask for a third. Once both drawing buffers and a surface are regularly ready, it tries two again to reduce the queue and memory use. That takes at least 120 ready callbacks. Two consecutive late surface requests within two seconds of a reduction restore the third surface. The player then waits longer before another try, up to 1,920 ready callbacks.

On displays faster than 80 Hz, repeated delays count more toward opening a third surface. A missed refresh while the draw list was ready is a stronger signal than a short wait. Two consecutive surface requests that cost a refresh each are enough. One request counts once even if it stays late for several callbacks.

Near a return to two, Rend asks Metal when one frame reached the screen. It measures from the start of the display callback, including time spent preparing the frame. If the answer arrives before the change and at least three refresh periods elapsed, the player starts counting ready callbacks again. It never waits for that answer. A missing report leaves the usual readiness test in charge. At 30 and 60 Hz there is no extra presentation check.

In a Mac report, `surfaceChanges` starts at the first measured submission and records each change as `[submission, limit]`. Submission numbers start at zero and line up with `rows` and `receipts`. For example, `[[0,3],[5,2],[7,3]]` means Metal allowed two surfaces for submissions 5 and 6. `allowedThree` counts submissions with a limit of three. The limit says how many surfaces the player can use. It cannot tell you how many the system allocated.

The Mac report also counts how often the [opaque wall mask](drawing.md) ran. `mask.pictures` counts submissions that used it after warm-up. `mask.panels` totals the opaque panels drawn first in those submissions, including repeated walls in different pictures. A high count tells you the renderer used the mask. Compare GPU time at the same size and with the same recording to measure its benefit.

Read these three measurements together.

- `waiting` adds all waits since the previous submission, including failed refreshes. `stalls.list` measures time spent checking or waiting for a reusable buffer. `stalls.drawable` measures the same for a display surface. Time spent doing other work before a resource calls back is excluded. `stalls.longest` is the largest **single** wait in milliseconds. The two miss counts include unsuccessful polls. A picture can miss both resources and still go out in the same refresh. `stalls.resumed` counts each such submission once, including recoveries from just one late resource. `unusedLists` counts lists built and discarded before a successful submission.
- `presented` counts images that Metal reported as displayed or dropped. Callbacks still outstanding at the end stay pending. The gap calculation spans a known drop and stops at an unknown result. `presented.latency` measures submission to reported presentation. `presented.fromRefresh` starts when the display callback runs, so it also counts game work and waits before submission. It covers presented pictures only. Check the gaps and drops alongside it. Older receipts lack this start time. Measuring a physical button press through to a change on the panel needs a separate test.
- The file in `.rend/pace/GAME/` keeps the raw rows and the timestamps for each submission in `receipts`. Mac entries give the submission time, reported presentation time and display callback arrival, all in milliseconds from the first measured submission. A second value of `-1` means dropped and `null` means pending. Older Mac files have only the first two entries.

Battery power and Low Power Mode slow a Mac down, so name them with the result. In Low Power Mode macOS shows an application of the games category less often than any other. A MacBook Pro showed the swarm 30 times a second at 3024 x 1964, and 60 times when the same player was marked as a utility. On mains power without that mode it showed 118 to 120.

## Prove it on real devices

These examples assume you have [created Lantern](first-game.md#create-and-play) under `examples/lantern` with `./rend new examples/lantern`. Substitute your own game or its folder to check a different release.

```sh
./rend export lantern --targets macos,web --version 3
./rend export check lantern --version 3 --runs 100
./rend devices lantern --on native,chrome
./rend pace lantern --on mac --seconds 1200
./rend proof lantern                                       # what version 3 has shown, and the next command for the rest
./rend proof lantern --require macos:sustained,web:played  # ends with 1 while one of them is open
```

`./rend proof` reads what the other commands left in `.rend` and says how far one exported version has come on each target. It starts no game and installs nothing.

| Stage | What it takes |
| --- | --- |
| `built` | The package on the disk matches its receipt and has the same content as the others of its version |
| `replayed` | `./rend devices` agreed on that target, or `./rend export check` played the package here |
| `launched` | Somebody saw the package open on physical hardware |
| `played` | A person finished a round with the real controls and heard it, and the recording from the device replays here |
| `sustained` | 20 minutes at 60 Hz with less than 1% missed intervals and no wait over 100 ms |
| `sustained3` | Three distinct sustained runs on the same setup. Each final two-minute p95 must be at most 110% of its own first two-minute p95 |
| `sustained30` | A steady 30 pictures a second with 60 ticks. It never repairs a failure at 60 Hz |
| `recovered` | Focus, interruption, background, termination and save |
| `updated` | A signed test update and its rollback |

- **Evidence belongs to one build.** Every receipt names the digest of the game's rules, art and sound. An edit makes the old receipts `stale`. A note from a device names the digest of the package it used. A damaged or incomplete receipt is listed with the reason and counts for nothing.
- **A simulator is no phone.** `ios-simulator` never fills the row of `ios`, and an emulator never counts as launched or played. A script can show that a game launches and recovers, but never that somebody played it.
- **A failure stands** until the same device passes. Another device that passes does not repair it, and a waiver cannot hide it.
- **`contested`** means that the computer was busy with other work, with a load above half its processors, or that a desktop did not note it. The stopwatch of the portable package notes it on Windows, Linux and the Mac. Measure again.

**The judge counts every interval again** from the raw rows and compares the first two minutes with the last two. On the Mac it uses the times at which Metal reported each picture as presented. A browser and any other player only know when the display asked for a picture, so their intervals are an estimate, and the report says so. The time from a press to its picture is an estimate everywhere. `pace` builds a player with a stopwatch around the same content. It is not the package itself, and its receipt names the digest of what it ran.

A page does not know what it runs on. Name it, or its answer stays `incomplete`. Turn off automatic locking of the screen for twenty minutes:

```sh
./rend pace lantern --on page --host 100.64.0.7 --seconds 1200 --hardware physical --device "iPhone 12" --os "iOS 18.5" --power "battery, normal"
```

Windows, Linux, iOS and Android play the portable package, and `--pace` puts a stopwatch into it. The result has a name and an identity of its own, so it installs beside the game and never touches its save. Open it on the device and leave it alone. The game's bot plays for 20 minutes and the player closes. Then fetch `pace.json` and hand it in where you exported:

```sh
./rend export lantern --target android --pace --version 3   # into .rend/measure, which export check and proof never take for a release
adb pull -a /sdcard/Android/data/ID.pace/files/pace.json
./rend pace lantern --from pace.json --hardware physical --power "battery, normal"
```

On iOS copy it from `Library/Application Support/Rend/` of the app's container with `xcrun devicectl device copy from`. Windows has it in `%APPDATA%\Rend\ID.pace` and Linux in `~/.local/share/Rend/ID.pace`. `--from` finds the package by a number that only this one has, and refuses a file that is cut off, too short or from other content. The device says its model and system itself, and also when it is an emulator, which `--hardware physical` cannot overrule. This player counts a picture when the swap returns, so its intervals are an estimate. It knows its processor time and memory, the thermal state on iOS and Android, and nothing about energy or the graphics card. Its own rows take up to 6 MB of the memory it reports.

### Repeat the phone measurement

Start with a read-only check. The default version is the newest under `.rend/measure/GAME`, even when only one platform was exported for that version. Pick a version explicitly when comparing devices.

```sh
./rend pace lantern --phone ios --version 3
./rend pace lantern --phone android --version 3 --json
```

The checklist reads Xcode or adb and verifies the measured package against its local receipt. It never installs or starts a game. A connected link does not establish that the phone is unlocked or that it has this build. Check those on the phone. A missing tool, an unauthorized connection and an emulator each have their own status. The report omits serial numbers, device identifiers and personal device names.

Pin the two values the stopwatch uses. On iOS use the product type and OS, such as `iPhone18,3` and `iOS 26.5`. On Android use the manufacturer followed by the model, and the OS including `Android`. Copy the values from the inventory exactly, including case and spaces. An unpinned inventory does not select a device for you. Two phones with the same values require separate test logs.

```sh
./rend pace lantern --phone ios --version 3 --device iPhone18,3 --os 'iOS 26.5'
./rend pace lantern --phone android --version 3 --device 'Google Pixel 6a' --os 'Android 15'
```

Export one instrumented build per target. On each minimum phone, run that installed build three times for 20 minutes. Copy the new `pace.json` after every run and import it with the same power mode. Keep the same physical phone, quality tier, route, brightness and starting conditions. Record the phone label and starting thermal state in the test log. The receipt identifies the model and OS. Use a separate test log for individual handsets of the same model.

```sh
./rend pace lantern --phone android --version 3 --device 'Google Pixel 6a' --os 'Android 15' \
  --from pace.json --hardware physical --power 'battery, normal'
```

This import works offline. The model and OS must match the file. The measured package, stopwatch and game content must agree. A simulator cannot enter the physical checklist. The import keeps the original bytes and a checksum of the derived receipt in `.rend/pace/GAME/raw/`. It stores the receipt with the original finish time in `.rend/pace/GAME/`. Keep both folders together. Both the checklist and `proof` recheck the two files before counting a run. Missing or changed files appear as rejected evidence. The checks detect accidental changes and do not authenticate the handset. Reimporting identical bytes keeps the first time. Ordinary `pace --from` is unchanged.

Read `matchingRuns`, `remainingRuns`, `reason` and `next` in the JSON report. The checklist describes one instrumented build. Its exit status tells you whether the check ran. Use the release gate below to require the evidence against an exported candidate.

```sh
./rend proof lantern --version 3 --require ios:sustained3,android:sustained3
./rend proof lantern --version 3 --require ios:sustained3,android:sustained3 --json
```

The original `sustained` result still describes one run. For `sustained3`, the build digest, target, model, OS, renderer, resolution, refresh rate, power mode, playback and timing method must match. Each run must pass on its own. The judge compares unrounded frame times. A copied trace cannot count twice, even with a new file date.

On Android and iOS, keep both the release and the matching stopwatch package for the selected version. The judge compares the platform, renderer, compilation setting and game files, then reads measurements for that stopwatch build. Two packages can have the same rules and different encoded artwork. A measurement from one cannot qualify the other, even if they share a version. A standalone phone checklist can track a stopwatch before you build the release.

Keep the original modification time when copying a stopwatch file. It supplies the UTC finish time. The judge checks for overlap using the measured duration of each run. An invalid timestamp, an overlap, a change of setup or a contested or incomplete attempt breaks the series. A failure needs three new passes on that device. Look for the reason in the gate and the first and last windows in `measurements`.

A slowdown can have several causes. The report recalculates CPU time, the highest observed memory and thermal state from raw samples when available. An unavailable sample series cannot establish these costs. Even a complete series can miss a memory spike between samples.

**Write down what you saw on a device** right after the session. Install the package only on a test device, with a save you can lose. The command checks the package and replays the recording before it keeps the note:

```sh
./rend proof note lantern --target ios-arm64 --hardware physical --input person --device "iPhone 12" --os "iOS 18.5" \
  --renderer "OpenGL ES 3" --screen 2532x1170@60 --power "battery, normal" --by NAME \
  --saw launched,controls,audio,round --failed resume --recording run.lantern
```

**A waiver** lets a release pass without one piece of evidence, and only until a day. Give a list of them to `--waivers`. The cell shows `waived`, the report prints all of it, and the next candidate needs a new one. It cannot cover a failure, a package or a replay.

```json
[{ "format": "rend.waiver.1", "game": "lantern", "version": 3, "content": "THE DIGEST FROM --json", "target": "ios", "stage": "sustained",
   "scope": "iPhones older than the 12", "reason": "The test phone is away", "owner": "NAME", "risk": "It may run warm and slow down",
   "until": "2027-01-15", "next": "Measure it for 20 minutes" }]
```

Consoles always show as blocked. Each one needs approved access and its own proof on approved hardware. Receipts name models and system versions, so they stay in `.rend` and out of Git.

## Control a live game

Start this in one terminal. The first frame stays at tick zero. Omit the game name in both `dev` and `live` for [Foxfire](preview.md).

```sh
./rend dev foxfire --seed 12 --paused --target web
```

Leave the tab visible. In another terminal, try two jumps from the same checkpoint.

```sh
run=$(mktemp -d)
./rend live foxfire step 30 --keys Space
./rend live foxfire checkpoint
./rend live foxfire step 15 --keys none
./rend live foxfire record --save "$run/first.fox"
./rend live foxfire branch
./rend live foxfire step 6 --keys Space
./rend live foxfire step 15 --keys none
./rend live foxfire verify --out "$run"
./rend live foxfire worlds
./rend live foxfire return
./rend live foxfire record --save "$run/returned.fox"
cmp "$run/first.fox" "$run/returned.fox"
./rend live foxfire resume
```

`pause` stops a running clock. `step` holds one input for 1 to 600 ticks. `capture` pauses and reads the player's current surface. `verify` also reconstructs the run from its recording in a fresh simulation and checks the final state. `record` and `checkpoint` require the same verification. A restore replays the saved inputs in the real client and checks the resulting hash. `reset` starts again with the preview seed and clears its restore points. Reset after adopting a code change before recording again. Inputs that span two builds cannot prove either one. While a branch is open, edits wait until you return or reset. Verification uses the module from that preview revision, even if the source on disk has changed.

A preview can run on `macos`, `web` or `both`. Each window has its own clock, inputs and history. Use `--target` to address one. If the histories differ, save them individually. Use `--pid` when several previews of a game are open. Keep one browser tab per controlled preview. Each status reports `paused` for an explicit pause and `suspended` when the Mac window is covered or the browser tab is hidden. A suspended Mac window stops automatic play and still answers explicit commands. Keep it visible to see reloads and check display timing. Before stepping both clients, Rend checks that both are paused on the same build. The operation can still be interrupted if a client disappears. Use `status` to inspect each client's revision, input count and hash before retrying a timed-out step.

## Debug multiplayer

Two local windows running a game independently are useful for comparisons. A shared world needs a server that owns outcomes. A project in this checkout can declare `"server": { "seats": ["native", "web"] }` and supply a Blood package in `host/`. The [launcher](../tools/kiln/deliver/src/server_command.blood) builds that package's `main` and passes it the Rend root, the resolved project as JSON, the operation (`dev` or `live`) and the remaining arguments. `./rend dev GAME --server` starts the host. `./rend live GAME --server COMMAND` sends a command through it. `--duo` requests both seats of a two-seat host. The host owns the connection, credentials, private replies and any server checkpoint or restore operation.

[Fractara's host](../examples/fractara/host/src) runs its [art recipe](../examples/fractara/recipe/src) and starts a [multiplayer worker](../examples/fractara/server/src). All three run in Blood without Node.js or Bun. The worker builds the real Go server from the local Fractara checkout and creates disposable PostgreSQL worlds. With the [required tools and data](milestone-3.md#start-a-hunt), try [two outcomes of one hunt](milestone-4.md).

```sh
./rend dev fractara --duo
./rend live fractara --duo play T --fresh
./rend live fractara --duo checkpoint
./rend live fractara --duo play native:B web:A web:P --save
./rend live fractara --duo branch
./rend live fractara --duo play native:B native:A native:P --save
./rend live fractara --duo worlds
./rend live fractara --duo return
```

These commands check the game and two-seat mode before acting on the disposable world. Keep the game and `--duo` on every command. An unnamed `./rend live COMMAND` controls Foxfire. Verify both private inventories, the actual drop and the original receipts after returning. For solo play use `./rend dev fractara --server` and `./rend live fractara --server COMMAND`. Stop the host in either mode with `./rend dev --server --stop`.

The regular `./rend run fractara`, `playtest`, `dev fractara` and exports run **offline practice**. A recorded reply can be consumed only by its matching request. It proves no server action or reward. Use [the host's offline replay commands](milestone-3.md#replay-a-failure) for older `.rendcase` files.

## Add a game or another presenter

Start with the [three-file example](pixels.md#start-a-project). Give the game its own ID, an unused recording magic such as `["ORB1"]`, a key mask and bindings. Use `controls.primary` for a click or a tap. The manifest declares optional capabilities such as policies, metrics, save keys, touchscreen routing, controller buttons, audio and history. Each may be used with any renderer. A game that offers a practice rematch must also offer it at the end of that specific replay.

| Renderer | Drawing buffer | Assets supplied to the presenter |
| --- | --- | --- |
| `quads` | [A list of up to a million quads](drawing.md), for either kind of world | Up to 14 PNG atlas pages, 1 to 64 PNG or WebP backgrounds and shaders with a function of the game's own. Start new games here |
| `pixels` | One word per pixel, top left first | The game may use its own [packed art](pixels.md#choose-extra-features) |
| `sprites` | 40 header words and up to 1,024 twelve-word packets | A 512 × 256 PNG atlas and the shared sprite shaders |
| `stage` | The same command buffer | A 1,024 × 512 PNG atlas, a PNG or VP8 WebP backdrop, stage shaders and a material |

For a game with multiple [presentations](drawing.md), select one before the command, for example `./rend --renderer pixels run riftfall`. The manifest's `renderer` is the default. A world of words supplies `draw` for quads and `paint` for pixel and packet renderers.

The project’s width and height set the default logical canvas. A typed game that draws quads can [follow the screen](worlds.md#follow-the-screen). For `sprites` and `stage` write packets at word 40 and put the count in word 32. The session supplies the dimensions in words 36 and 37. A custom vertex shader can read them through `uniform vec2 uStage`. The [cartridge adapter](../engine/src/checkpoint.blood) lets an existing game implement `reset`, `tick` and `paint` through its original checkpoint and zero-time draw calls. A new game may draw directly with `rend.Canvas` as in the [renderer switch test](../tools/checks/src/switch.blood).

Set `presentation.atlas`, `background`, `vertex`, `fragment` and `material` in the project for a custom stage. Fragment files concatenate in order. The material has four numbers for water, glow, exposure and hue. A larger sheet uses `largeAtlas: true`. See [Foxfire](../examples/foxfire/export.json). Paths are relative to the game. A shared file may use `@examples/NAME/...`, `@engine/shaders/...` or `@site/public/...`. A prepared atlas names its `from` project and PNG `art` output. Only `atlas` is configurable on the sprite presenter.

Without settings, `assets/atlas.png` and `assets/lake.png` are used when they exist. A game without them draws with shapes. A stage without a background gets [a plain material](../engine/shaders/plain.frag) that knows every shape.

The web player adds `buttons` on a touch screen and `sounds` made from events for [a project that asks](worlds.md#add-art-and-sound). It draws packets at the resolution of the display.

The [manifest reader](../tools/kiln/build/src/resolve.blood) creates one project and the [session generator](../tools/kiln/build/src/player_text.blood) binds the same functions to every player, worker and simulator. The historical `pixels` namespace and directory names remain for compatibility. An optional packed block of game art stays at offset zero. Shaders and presenter textures follow in the same download. The game sees only its own words. `paint` receives read-only game state, and a simulation needs neither textures nor a display. A change to the renderer or buffer shape requires restarting the preview.

## Build and update

```sh
./rend export riftfall --targets macos,web --version 1
./rend export check riftfall --version 1 --runs 100
./rend export foxfire --target web --version 2
./rend export check foxfire --version 2 --runs 100
```

New releases use the session player automatically. An export contains the game, its player and selected assets. The debugger and publisher stay out of the download.

| Target | Player and checks |
| --- | --- |
| `web` | Single offline page with Wasm. Try it in Chromium and WebKit. |
| [`online`](#put-a-game-on-a-site) | A folder for a static site. For a typed world with any renderer. |
| `macos` on Apple silicon | Direct native Blood code by default. `--player portable` exercises the SDL and Wasm player on the same Mac. |
| `windows`, `linux`, Intel Mac | SDL with machine code where Blood can compile it, and the scalar Wasm interpreter. Choose an architecture with `--arch`. Build Linux on Linux. |
| `android`, `ios-simulator`, `ios` | The portable player with touch input. Android uses a local test key. Sign and provision the iOS device app separately. |

**An installed game runs as machine code, and an update is interpreted.** A portable package holds the module and, where Blood can compile for the target, the same game in machine code. [The player](../platform/portable/either.c) compares the module with the one it was built from. They match until an update replaces the module. From then on the interpreter plays the new one, which needs no new installation. A session does the same either way. In Riftfall the interpreter took 20 times as long for a tick and 24 times for a picture (measured on Linux). Blood compiles for Linux on the processor it runs on, for Windows x64, for Android and for Apple silicon. Everything else is interpreted from the start, as is a package made with `--interpret`.

Use the [target setup](milestone-6.md) for SDKs and packaging prerequisites. `export check` examines finished files, runs the packaged game code and compares simulation and drawing results. This happens in Blood and needs no Node.js. A Mac app is unpacked, its signature is verified and its own program plays. For portable packages it extracts the module and plays it the same way as the one of a page. Launch the app separately to verify native display, controls, sound, persistence and platform behavior. The portable desktop executable accepts `--watch PATH` to verify a tape and exit, or `--replay PATH` to take over. Press **V** to save a recording with a keyboard.

For [Foxfire](pixels.md#try-an-update-in-foxfire), `./rend ota start` creates a local installation and follows its signed offers. For any session game on Mac or web, [sign and install updates](pixels.md#test-a-signed-update-locally) with `./rend ota game create GAME`, `sign GAME --targets web,macos` and `activate GAME --target web` or `macos`. `ota pixels` remains an alias. Activation needs a receipt from the trial client. The installer checks the game ID, controls, save keys, dimensions and capabilities. Replacing a presenter can keep the same contract, and so can moving from numbered words to a typed world with the same save. A change to a protected field needs a separate installation. The standalone mobile packages do not include this installer.

If an earlier build used different controls or capabilities, choose a separate `--dir` from `create` onward. The earlier installation and save can stay in place.

### Try smaller Android backdrops

For a compiled Android arm64 game that draws quads, try keeping the original WebP backdrops in the package. Use a fresh version for this comparison. Build the stopwatch with the same setting.

```sh
REND_ANDROID_WEBP=1 ./rend export riftfall --target android --version 8
REND_ANDROID_WEBP=1 ./rend export riftfall --target android --version 8 --pace
./rend export check riftfall --version 8 --runs 100
```

The exporter decodes every VP8 picture with the Blood decoder that goes into the game. When all the backdrops use this format, the native player can match the whole bank to that checked copy and check the largest picture against the device’s texture limit. It only needs to decode the opening room at launch. If the bank changes, contains PNGs too or exceeds the limit, the player checks every room at launch as usual. A player built with `--interpret` keeps the usual PNG path.

The extra decoder costs space, and opening a room can take longer. Compare launch, room changes, memory and sustained play on the phone before choosing it. A successful package replay tests the rules and drawings in the module. It cannot time the Android player. Leave the variable unset for the usual build.

### Try a smaller web module

If `game.wasm` is close to the 8 MiB limit, try `"webOptimization": "size"` in `export.json`. If it still does not fit, try `"smallest"`. Leave the setting out for the usual release build.

| `"webOptimization"` | What Blood gets | When to try it |
| --- | --- | --- |
| left out | its usual level for a release | always first, because it is usually the fastest |
| `"size"` | `--opt s` | the module is too large |
| `"smallest"` | `--opt z` | `"size"` is not enough |

**Smaller code can be slower.** Blood can put less code in a hot loop at the cost of extra calls on each tick or picture. Even `"smallest"` can produce a larger module or download than `"size"`. Build each choice, compare both the module and the compressed download, and time each build on your slowest device. Worlds, recordings and pictures stay the same.

The 8 MiB limit applies to the uncompressed module. The whole offline page or the first visit to an online game must still fit under `downloadLimit`. [Measure the game on each device](#play-the-same-on-every-device) before deciding.

The choice covers the game's own web module in previews, `web` and `online` exports, and the replays and checks that use it. It leaves the separate painter of [painted pieces](drawing.md#paint-parts-of-the-picture) and the native and portable builds alone.

Older projects can keep `"compactWeb": true` with either setting. It asks `wasm-ld` to remove padding from code references with `--compress-relocations`. Since Blood 0.0.27 the usual link already does this.

Every player uses the web module to identify the game in its [release evidence](#prove-it-on-real-devices). If a change of setting changes the module, export all targets again and collect fresh evidence. This includes native and portable targets even when their own code stayed the same.

### Put a game on a site

```sh
./rend export foxfire --target online --version 1
./rend export check foxfire --version 1
```

Serve the contents of `.rend/exports/foxfire/v1/online/site/` at any path ending in a slash. `receipt.json` stays on your computer. The check reads every file, plays the game and compares it with the other downloads of that version.

A game that shows [pictures by name](drawing.md#show-pictures-by-name) gets more checks, both when the site is made and whenever `export check` opens it.

- **The table and the paths** come from the program that the page delivers. Every picture needs a number of its own in rising order, sides from 1 to 2,048 and one path of the form `files/HASH.png` or `.webp`. The memory limit and `blocks` have to be those of the project.
- **Every file** is opened to its last pixel. Its type, its sides and its average color have to fit the table. Two pictures may share a file. A file that is missing, damaged or that nothing names stops the check.
- **The receipt** counts the pictures and their files under `library`, besides the hash of every file and of the page.
- **The names** are known only while the site is made. `export` compares every number and file with the folder of the game then. `export check` relies on the hash of the page for that, so keep the receipt.

The check does not start a browser, so it cannot say whether a page shows the pictures or how soon. `firstPictures` counts pictures by number only. For the offline page `web` neither command checks the pictures by name yet.

- Send `Cache-Control: public, max-age=31536000, immutable` for `files/`. Each file takes its name from its contents and can be kept forever.
- Send `Cache-Control: no-cache` for `index.html`, so the browser asks for the latest page on every visit.
- Upload `files/` first, then `index.html`. Leave old files in place for anyone who still has the old page open.

The first visit fetches the page, code and packed art. Together they must fit `downloadLimit`, and the export says how much each of them takes. Recorded sounds follow after the first picture. For a game that [loads pictures](worlds.md#ask-for-a-picture) the export also says how many it asks for in its first second, before a player or a server has said anything. A picture that only some players see does not belong there. Pictures and music come as needed. Blood encodes each quad atlas page as lossless WebP and keeps the PNG whenever it is smaller or the same size. Rend compares every pixel before it uses one. After a change to the rules only the page and code need to travel again. A [message adapter](worlds.md#hear-from-a-server) travels in the page and chooses its own server.

## Keep the paths together

- `./tools/checks/run contract NAME...` checks only those games, so several can run side by side.
- `./tools/checks/run describe` checks `./rend games GAME --json`, and that an export refuses what it says is refused.
- `./tools/check --full` includes `./tools/check-games --full`. Every playable project under `examples/` must be discoverable. Only imported libraries may omit a session. Each game has to record, verify, branch, preserve its prefix and refuse wrong-game or damaged data.
- `./tools/check-games --full` compares single runs and parallel workers, and requires the same picture from all three renderers. An unlisted project with no bot changes renderer while keeping its source, input script, recording, save contract, custom art, server entry and fork behavior.
- `./tools/check-pictures [GAME...]` compares the pages of Chromium and WebKit with the pictures that Blood draws.
- `./tools/check-games --live` exercises recordings in Mac, Chromium and WebKit, live commands in Mac and Chromium, hidden Mac previews and downloaded portable Mac apps. It requires an unlocked Apple silicon Mac, Playwright, local assets and the [portable build tools](milestone-6.md). Keep the windows visible.
- `./tools/check-games --packages android,ios-simulator,windows` builds every game for the requested targets in a temporary folder and verifies the code inside the downloads. Use any comma-separated list your workstation can build. Here `macos` means the portable SDL player, also on Apple silicon. This check does not start device windows.
- On Linux, `xvfb-run -a ./tools/checks/run portable` checks the packaged SDL applications with a virtual display. On either Linux or Mac, append game names to select a subset. The check also builds the matching web downloads.
- `./tools/check-games --full --live` also installs a signed release of the unlisted game, changes its renderer twice and confirms that Mac and web clients keep the same saved profile.
- `./tools/check-pixels --live` edits running games, tests invalid builds and checks signed updates and recovery across renderers. For actual server outcomes use `./tools/check-fractara --live --duo --evidence .rend/qa/runs`.

When adding a feature, put its state and input decisions in the session or a game callback. Isolate the graphics work behind the presenter. Extend the shared tests so an unregistered game exercises the feature too.
