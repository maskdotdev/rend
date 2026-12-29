# Your first game

[Quickstart](../README.md) · [Set up a workstation](preview.md#set-up-a-workstation) · [Typed worlds](worlds.md) · [Draw with quads](drawing.md)

In [Lantern](../templates/lantern), you guide a moth over a forest pond for thirty seconds, gather sparks and dodge thorns. Start with a playable copy and make it yours.

You write the game in Blood and keep its settings and sounds in JSON. Nothing on this page needs Node.js, from the live preview to the finished page.

## Create and play

Run this in your Rend checkout.

```sh
./rend tools starter
./rend new ../my-game
./rend dev ../my-game
```

The first command checks the web build tools and prepares the pinned Blood compiler and packages. The second uses Blood alone. It chooses `mygame` from the folder name, updates the package, namespaces, title, app ID and save keys, and refuses an existing destination. The parent directory must exist. To choose a different package name, pass `--name firefly`. Use up to 40 lowercase letters and digits starting with a letter. Give separate projects different names so their builds and saves stay separate.

For automation, `./rend new ../my-game --json` returns the target directory, name, quality and next command on success. On failure check for a nonzero exit status and read `error` in the JSON. Run `./rend help new` for the options.

Press **Space** to begin. Steer with ← and →, or **A** and **D**. On a phone, use the two buttons or either half of the picture. Four sparks in a row make the next ones worth more, and a missed spark or a thorn ends the row. The third thorn ends the night. Press **Space** for another try. The standalone export keeps your best score when storage is available. The seeded development preview leaves your save alone.

Leave `dev` running. A saved change to a Blood file reaches the open game. Refresh the page after an edit to the sounds, `export.json` or the fields of `World`.

## Test and record

```sh
./rend test ../my-game
./rend playtest ../my-game --policy pilot --seed 1 --save first.lantern
./rend inspect ../my-game first.lantern --at 200 --fields tick,score
./rend fork ../my-game first.lantern --at 200 --keys ArrowLeft --policy pilot --save other.lantern
./rend replay ../my-game other.lantern
./rend replay ../my-game first.lantern --sheet first.png
./rend replay ../my-game first.lantern --target web
```

`pilot` is the bot in `agent`. The original run ends at tick 1,800 with 1,410 points. Inspect the score at tick 200, then use `fork` to replace that input and let the bot finish. The original stays intact. The sheet shows nine moments of the run, so look at it after every change to the picture. The last command plays the recording in the browser, and any key takes over. In the game, **V** saves your own run as such a file.

If a later edit changes the final world, `replay` reports it. Record the changed rules under a new file name. A change to the picture keeps every recording.

```sh
./rend playtest ../my-game --policy pilot --trials 200
./rend check ../my-game
```

The first shows how often the bot wins. `check` finds [what is broken](pixels.md#check-that-it-is-not-broken), such as a game that cannot be lost or that flashes. Neither knows whether it is fun. Read [Games worth playing again](fun.md) and [let someone play](games.md#let-people-play).

## Keep it light

Choose a build when you create the project. The default uses built-in glows. The light version drops mist, distant trees, tree reflections, fireflies and the large sky glow. Both can draw a replay sheet on the CPU. The optional [pond shader](../templates/materials/pond.frag) draws the bottom 640 × 50 pixels in one quad, using the scene clock, light count and moth position. It samples no textures and adds no full-screen pass.

```sh
./rend new ../my-light --quality light
./rend new ../my-pond --quality shader
./rend replay ../my-light first.lantern --sheet light.png
./rend replay ../my-pond first.lantern --sheet pond.png
```

The shader sheet needs Chromium through [Playwright](preview.md#set-up-a-workstation). For the pond, `./rend check` uses the same WebGL presenter in headless Chromium when the CPU cannot render the material. Read the flash row for the renderer and sample count. If Chromium is missing or the shader fails, the row says **not checked** and gives the reason. To switch an existing shader project to the cheap picture, change `DETAIL` in `src/scene.blood` from `2` to `0` and remove `fragment` from `presentation` in `export.json`. Use `1` for the standard picture. This is a build choice. It never changes the simulation or the recording.

### Measured offline builds

All three examples used the project name `lantern` and produced a byte-identical seed 1 recording. Export versions 1, 2 and 3 each passed 100 packaged runs. File sizes can change with the name, compiler and bundler.

| Build | HTML bytes | Gzip bytes | Mean area drawn per frame |
| --- | ---: | ---: | ---: |
| Standard | 50,313 | 43,261 | 5.26 screens |
| Light | 49,732 | 42,721 | 3.07 screens |
| Shader | 51,038 | 43,769 | 5.22 screens |

The area estimate adds the rectangles drawn at 24 moments, including overlaps. Light reduces that work by 42%. Shader math also costs time per pixel. Use [`./rend pace ../my-game`](games.md#measure-how-smoothly-it-runs) to measure actual timing on a device.

In one check of the shader project on an M5 Pro, Chromium 151 drew 5,472 frames for seed 1 and sampled 20,736 pixels per frame. The software run took 676 seconds and the Metal run took 31 seconds. Both cleared all seven checks. Other tests were running, so treat these as observed check times only. The Mac sampler now requests Metal first. This choice affects the developer tool only.

For one Mac comparison, `./rend pace ../my-game --on mac --seconds 10` ran the pilot on an M5 Pro at 3024 × 1701 and 120 Hz while other tests ran. The light build averaged 2.06 ms of GPU time per frame, standard 3.24 ms and shader 3.62 ms. Light and standard each submitted 1,201 pictures without a late interval. Shader submitted 1,198 and missed three intervals, with a longest gap of 25 ms. Repeat on your target hardware before choosing a default for older devices.

## Read the game loop

Open `src/lantern.blood` and follow one tick through `World.step`. The session calls it 60 times a second. `mut w` lets the function update the world. The renderer reads it later in `draw`.

- `tick` is an unsigned count. The moth's speed is signed because it travels both ways. `PX` is 256, so moving by 128 units advances half a pixel without floating-point drift.
- `Moth.fly` reads the held left and right bits in `input.keys`. For an action that fires once per press, compare the current bit with its previous value stored in the world. Plan that field before recording a new format.
- `things: [Thing; 48]` reserves 48 slots. `World.drop` reuses the first empty slot. A new spark needs no allocation.
- `World.row` calls `rend.below` with a seed and an index. Reusing both gives the same value on every replay. Change the index for a separate choice.

## Change something

| File | What it holds |
| --- | --- |
| [`src/lantern.blood`](../templates/lantern/src/lantern.blood) | The rules, the world and the bot |
| [`src/scene.blood`](../templates/lantern/src/scene.blood) | The picture |
| [`src/lettering.blood`](../templates/lantern/src/lettering.blood) | Digits and a few letters, made of lines |
| [`sound.json`](../templates/lantern/sound.json) | One sound for each event |
| [`src/lantern_tests.blood`](../templates/lantern/src/lantern_tests.blood) | Tests of the rules |
| [`export.json`](../templates/lantern/export.json) | Title, keys, buttons and size |

Try a failed edit first. Pause the web preview with **Escape**, replace the number after `GLIDE: i32 =` with `missing_speed` and save. The terminal points to the line and keeps the last working build. Set the number to `1500`, wait for the new build and press an arrow to continue. Reload the page before recording a fresh run.

Here are five edits to try.

1. **Make the moth quicker.** In `src/lantern.blood`, set `GLIDE` to `1500`. A smaller `EASE` makes it turn faster.
2. **Give the night another color.** In `forest` in `src/scene.blood`, change `0x2b8583ff`, the light in the sky, to `0x7a4a8cff`. Colors are red, green, blue and opacity.
3. **Change a wave.** `World.row` in `src/lantern.blood` drops a row of things every quarter of a second. In wave `1`, change `beat == 6` to `beat % 3 == 0` for more thorns.
4. **Change a sound.** In `sound.json`, cue `1` is a spark. Set its first `tone` to `[392]` for a deeper bell.
5. **Change a key.** In `export.json`, replace `"KeyA": 1` with `"KeyJ": 1` to steer left with **J**. The left arrow still works.

Match each cue number to an event at the top of `src/lantern.blood`. See [Add art and sound](worlds.md#add-art-and-sound) for the fields you can use. If a cue is invalid, Rend names it before building the game.

To add an event, give it a number beside `DARK`, call `w.tell` where it happens, raise the end of the loop in `events` and add a cue with that number.

Keep the rules in `step` and the picture in `scene.blood`. Run the pilot again after editing `GLIDE`. Inspect both recordings to see where the moth changed course.

## Make it yours

Edit `display` and `description` in `export.json` for the title players see and the goal. Replace the example app ID before distribution. Keep the same save keys if players should keep their scores.

All three copies start with the same rules and share `LAN1` and the `.lantern` extension so you can exchange recordings. Before changing the layout of `World` or publishing incompatible rules, choose a new four-character tape magic and extension. Changing the position of fields changes the recorded world. Keep a build of the original if you need to replay its recordings.

## Give it to someone

```sh
./rend export ../my-game --version 1
./rend export check ../my-game --version 1 --runs 100
```

The first command prints where the page is. It is one file that plays without a network. Open the page, gather a spark and reopen the same file to check your best score. A browser that blocks local storage cannot keep it. Check the export receipt for the exact size of your version. Use a higher version for the next release, or [put the game on a site](games.md#put-a-game-on-a-site).

`node tests/games/starter.mjs` creates all three builds outside the repository, compares the recording bytes and checks the export sizes. Add `--browser` to replay the shader version in Chromium.
