# Your first game

[Quickstart](../README.md) · [Set up a workstation](preview.md#set-up-a-workstation) · [Typed worlds](worlds.md) · [Draw with quads](drawing.md)

In [Lantern](../templates/lantern), you guide a moth over a forest pond for thirty seconds, gather sparks and dodge thorns. This page takes a copy from its first start to a file you can give to someone. On the way you change a rule, break the build, record a loss, turn it into a win and check that the score survives a restart.

You write the game in Blood and keep its settings and sounds in JSON. You need no Node.js from the live preview to the finished page.

## Check your tools

Run every command on this page in your Rend checkout.

```sh
./rend tools starter
```

It downloads the pinned Blood compiler if needed, looks for the rest and says how to install what is missing.

| To | You need |
| --- | --- |
| `new`, `test`, `playtest`, `replay`, `inspect`, `fork`, `check --native` | Blood and Clang |
| a `--sheet`, and `dev`, `run`, a recording in a player and `export` for the web | also `wasm-ld` |
| `run`, a recording in a player and `export --target macos` as a Mac app | Apple silicon and the Xcode Command Line Tools |
| the optional WebAssembly comparison in `check` | also `wasm-ld` and Node.js |
| `replay --evidence`, `pace` | `wasm-ld` and the [players you choose](games.md#measure-how-smoothly-it-runs) |

Without Node.js, `check` compares native runs only and says so. On a Mac, `wasm-ld` comes from `brew install llvm lld`. If it is somewhere else, set `BLOOD_WASM_LD` to its path.

## Create and play

```sh
./rend new ../my-game
./rend dev ../my-game --target web
```

The first command chooses the package name `mygame` from the folder. It sets the title, app ID and save keys and never writes into an existing folder. The parent folder must exist. Spaces and accents are fine when you quote the path, as in `"../My first game"`. For a name in another script, add `--name` with up to 40 lowercase letters and digits. Give separate projects different names so their builds and saves stay separate.

Press **Space** to begin. Steer with ← and →, or **A** and **D**. On a phone, use the two buttons or either half of the picture. Four sparks in a row make the next ones worth more, and a missed spark or a thorn ends the row. The third thorn ends the night. Press **Space** for another try.

Leave `dev` running and open a second terminal for the other commands. A saved change to a Blood file reaches the open game. Refresh the page after an edit to the sounds, `export.json` or the fields of `World`.

## Change a rule and a color

1. In `src/lantern.blood`, set `GLIDE` to `1500`. The moth flies faster.
2. In `forest` in `src/scene.blood`, change `0x2b8583ff` to `0x7a4a8cff`. The sky turns violet. Colors are red, green, blue and opacity.

Now break it. Replace the number after `GLIDE: i32 =` with `missing_speed` and save. The terminal names the file and line, and the page keeps the last game that worked. Set the number to `1500` again and play on.

```sh
./rend test ../my-game
./rend playtest ../my-game --policy pilot --trials 200
```

The tests cover the rules. `pilot` is the bot in `agent`, and the second command shows how often it wins with your change.

## Record a loss and turn it into a win

The policy `still` never moves, so it soon loses. In the game, **V** saves your own run as such a file.

```sh
./rend playtest ../my-game --policy still --seed 1 --save loss.lantern
./rend inspect ../my-game loss.lantern --track lights
./rend inspect ../my-game loss.lantern --at 200 --fields tick,score,moth.x
./rend inspect ../my-game loss.lantern --why --policy pilot
```

The run ends after 487 inputs. `lights` falls to 2, 1 and 0 at ticks 269, 356 and 487. The last command looks for the latest input that could still have saved the run and prints a `fork` command that proves it.

A fork replaces one input and lets a bot play on. The original recording stays as it was.

```sh
./rend fork ../my-game loss.lantern --at 200 --keys ArrowLeft --policy pilot --save other.lantern
./rend replay ../my-game other.lantern
./rend replay ../my-game other.lantern --sheet other.png
./rend replay ../my-game other.lantern --target web
```

With `GLIDE` at 1500 the new run wins with 870 points. `replay` plays it again from the first input and compares the final world. The sheet shows nine moments, so look at it after every change to the picture. The last command plays the recording in the browser, and any key takes over.

A recording belongs to the rules it was made with. If a later edit to the rules or the fields of `World` changes how the run ends, `replay` stops and tells you to undo the edit or record again. A change to the picture keeps every recording.

## Give it to someone

```sh
./rend check ../my-game
./rend export ../my-game --version 1
./rend export check ../my-game --version 1 --runs 100
```

`check` finds [what is broken](pixels.md#check-that-it-is-not-broken), such as a game that cannot be lost or that flashes. It cannot tell whether the game is fun. Read [Games worth playing again](fun.md) and [let someone play](games.md#let-people-play).

`export` prints where the page is. It is one file that plays without a network. Copy it out of the checkout, open it, gather a spark and lose. Then close the browser and open the same file again. **BEST** still shows your score. A browser that blocks local storage cannot keep it, and the preview in `dev` never touches it.

Use a higher version for the next release, or [put the game on a site](games.md#put-a-game-on-a-site).

## When a command fails

A failed command exits with a status other than 0 and ends with one thing to do next. Add `--json` for the same facts on standard output. Scripts and agents should read this and not the text.

```sh
./rend playtest ../my-game --policy pilot --json
```

```json
{
  "feature": "playtest",
  "target": "/home/mina/my-game",
  "ok": false,
  "error": "Blood build failed\n[load] rejected unbound_name: missing_speed …",
  "cause": "unbound_name: missing_speed",
  "file": "/home/mina/my-game/src/lantern.blood",
  "line": 17,
  "column": 20,
  "next": "Correct /home/mina/my-game/src/lantern.blood:17 and run the same command again"
}
```

`file`, `line` and `column` are left out when no line is at fault, as with a missing tool. `new`, `games`, `dev`, `live`, `run`, `playtest`, `replay`, `inspect`, `fork`, `check`, `tune`, `export`, `share` and `runs` all answer like this. `test` prints the compiler's text with the same file and line and exits with 2 if the game does not build.

`./rend dev ../my-game --json` prints one object per line: the address and revision first, then each new revision or refused edit. A refused edit has `"ok": false` and the revision that is still playing.

## Change something else

| File | What it holds |
| --- | --- |
| [`src/lantern.blood`](../templates/lantern/src/lantern.blood) | The rules, the world and the bot |
| [`src/scene.blood`](../templates/lantern/src/scene.blood) | The picture |
| [`src/lettering.blood`](../templates/lantern/src/lettering.blood) | Digits and a few letters, made of lines |
| [`sound.json`](../templates/lantern/sound.json) | One sound for each event |
| [`src/lantern_tests.blood`](../templates/lantern/src/lantern_tests.blood) | Tests of the rules |
| [`export.json`](../templates/lantern/export.json) | Title, keys, buttons and size |

- **Change a wave.** `World.row` in `src/lantern.blood` drops a row of things every quarter of a second. In wave `1`, change `beat == 6` to `beat % 3 == 0` for more thorns.
- **Change a sound.** In `sound.json`, cue `1` is a spark. Set its first `tone` to `[392]` for a deeper bell. The numbers match the events at the top of `src/lantern.blood`. See [Add art and sound](worlds.md#add-art-and-sound) for the fields.
- **Change a key.** In `export.json`, replace `"KeyA": 1` with `"KeyJ": 1` to steer left with **J**. The left arrow still works.
- **Add an event.** Give it a number beside `DARK`, call `w.tell` where it happens, raise the end of the loop in `events` and add a cue with that number.

Keep the rules in `step` and the picture in `scene.blood`.

## Read the game loop

Open `src/lantern.blood` and follow one tick through `World.step`. The session calls it 60 times a second. `mut w` lets the function update the world. The renderer reads it later in `draw`.

- `tick` is an unsigned count. The moth's speed is signed because it travels both ways. `PX` is 256, so moving by 128 units advances half a pixel without floating-point drift.
- `Moth.fly` reads the held left and right bits in `input.keys`. For an action that fires once per press, compare the current bit with its previous value stored in the world. Plan that field before recording a new format.
- `things: [Thing; 48]` reserves 48 slots. `World.drop` reuses the first empty slot. A new spark needs no allocation.
- `World.row` calls `rend.below` with a seed and an index. Reusing both gives the same value on every replay. Change the index for a separate choice.

## Make it yours

Edit `display` and `description` in `export.json` for the title players see and the goal. Replace the example app ID before distribution. Keep the same save keys if players should keep their scores.

All copies start with the same rules and share `LAN1` and the `.lantern` extension so you can exchange recordings. Before changing the layout of `World` or publishing incompatible rules, choose a new four-character tape magic and extension. Changing the position of fields changes the recorded world. Keep a build of the original if you need to replay its recordings.

## Keep it light

Choose a build when you create the project. The default uses built-in glows. The light version drops mist, distant trees, tree reflections, fireflies and the large sky glow. Both can draw a replay sheet on the CPU. The optional [pond shader](../templates/materials/pond.frag) draws the bottom 640 × 50 pixels in one quad, using the scene clock, light count and moth position. It samples no textures and adds no full-screen pass.

```sh
./rend new ../my-light --quality light
./rend new ../my-pond --quality shader
./rend playtest ../my-light --policy pilot --seed 1 --save first.lantern
./rend replay ../my-light first.lantern --sheet light.png
./rend replay ../my-pond first.lantern --sheet pond.png
```

The shader sheet needs an installed Chrome, Chromium, Edge or Brave. For the pond, `./rend check` uses the same WebGL presenter in headless Chromium when the CPU cannot render the material. Read the flash row for the renderer and sample count. If Chromium is missing or the shader fails, the row says **not checked** and gives the reason. To switch an existing shader project to the cheap picture, change `DETAIL` in `src/scene.blood` from `2` to `0` and remove `fragment` from `presentation` in `export.json`. Use `1` for the standard picture. This is a build choice. It never changes the simulation or the recording.

### Measured offline builds

All three examples used the project name `lantern` and produced a byte-identical seed 1 recording. Export versions 1, 2 and 3 each passed 100 packaged runs. File sizes can change with the name, compiler and bundler.

| Build | HTML bytes | Gzip bytes | Mean area drawn per frame |
| --- | ---: | ---: | ---: |
| Standard | 51,154 | 47,073 | 5.26 screens |
| Light | 50,596 | 46,560 | 3.07 screens |
| Shader | 52,204 | 48,060 | 5.22 screens |

The area estimate comes from `./rend replay ../my-game FILE --paint`, which adds the rectangles drawn at moments all over a recording, including overlaps. Light reduces that work by 42%. Shader math also costs time per pixel. Use [`./rend pace ../my-game`](games.md#measure-how-smoothly-it-runs) to measure actual timing on a device.

In one check of the shader project on an M5 Pro, Chromium 151 drew 5,472 frames for seed 1 and sampled 20,736 pixels per frame. The software run took 676 seconds and the Metal run took 31 seconds. Both cleared all seven checks. Other tests were running, so treat these as observed check times only. The Mac sampler now requests Metal first. This choice affects the developer tool only.

For one Mac comparison, `./rend pace ../my-game --on mac --seconds 10` ran the pilot on an M5 Pro at 3024 × 1701 and 120 Hz while other tests ran. The light build averaged 2.06 ms of GPU time per frame, standard 3.24 ms and shader 3.62 ms. Light and standard each submitted 1,201 pictures without a late interval. Shader submitted 1,198 and missed three intervals, with a longest gap of 25 ms. Repeat on your target hardware before choosing a default for older devices.

## Repeat the checks

`./tools/checks/run starter` follows this page outside the repository. It breaks the game in each way described here, creates all three builds, compares the recording bytes and checks the export sizes. Add `--browser` to replay the shader version in Chromium and to play the export there: a loss, another try and the best score after the browser was closed. The check is [written in Blood](../tools/checks/src/starter.blood) and runs without Node. With `--browser` it drives an installed Chromium or Chrome itself, and only the replay of the shader version, which `./rend replay --evidence` witnesses, still needs Node and Playwright.
