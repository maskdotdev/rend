# Your first game

[Quickstart](../README.md) · [Set up a workstation](preview.md#set-up-a-workstation) · [Typed worlds](worlds.md) · [Draw with quads](drawing.md)

Start from [Lantern](../templates/lantern), a small finished game. A moth glides over a forest pond for thirty seconds, gathers sparks and keeps clear of thorns. Copy it, play it, then change it into yours.

You write the game in Blood and keep its settings and sounds in JSON. Rend still uses Node and Bun to build the browser game.

## Copy and play

Run this in your Rend checkout.

```sh
cp -R templates/lantern ../my-game
./rend dev ../my-game
```

Press **Space** to begin. Steer with ← and →, or **A** and **D**. On a phone, use the two buttons or either half of the picture. Four sparks in a row make the next ones worth more, and a missed spark or a thorn ends the row. The third thorn ends the night. Press **Space** for another try. Your best score stays.

Leave `dev` running. A saved change to a Blood file reaches the open game. Refresh the page after an edit to the sounds, `export.json` or the fields of `World`.

## Change something

| File | What it holds |
| --- | --- |
| [`src/lantern.blood`](../templates/lantern/src/lantern.blood) | The rules, the world and the bot |
| [`src/scene.blood`](../templates/lantern/src/scene.blood) | The picture |
| [`src/lettering.blood`](../templates/lantern/src/lettering.blood) | Digits and a few letters, made of lines |
| [`sound.json`](../templates/lantern/sound.json) | One sound for each event |
| [`src/lantern_tests.blood`](../templates/lantern/src/lantern_tests.blood) | Tests of the rules |
| [`export.json`](../templates/lantern/export.json) | Title, keys, buttons and size |

Try these in order. Each takes one edit.

1. **Make the moth quicker.** In `src/lantern.blood`, set `GLIDE` to `1500`. A smaller `EASE` makes it turn faster.
2. **Give the night another color.** In `forest` in `src/scene.blood`, change `0x2b8583ff`, the light in the sky, to `0x7a4a8cff`. Colors are red, green, blue and opacity.
3. **Change a wave.** `World.row` in `src/lantern.blood` drops a row of things every quarter of a second. In wave `1`, change `beat == 6` to `beat % 3 == 0` for more thorns.
4. **Change a sound.** In `sound.json`, cue `1` is a spark. Set its first `tone` to `[392]` for a deeper bell.
5. **Change a key.** In `export.json`, replace `"KeyA": 1` with `"KeyJ": 1` to steer left with **J**. The left arrow still works.

Match each cue number to an event at the top of `src/lantern.blood`. See [Add art and sound](worlds.md#add-art-and-sound) for the fields you can use. If a cue is invalid, Rend names it before building the game.

To add an event, give it a number beside `DARK`, call `w.tell` where it happens, raise the end of the loop in `events` and add a cue with that number.

Keep everything that decides the game in `step`, and take chance only from `rend.below`, `rend.roll` and `rend.deal`. Then the same seed and keys always play the same game. Nothing in `scene.blood` can change the rules.

## Test and record

```sh
./rend test ../my-game
./rend playtest ../my-game --policy pilot --seed 1 --save first.lantern
./rend inspect ../my-game first.lantern
./rend replay ../my-game first.lantern --sheet first.png
./rend replay ../my-game first.lantern --target web
```

`pilot` is the bot in `agent`. Use `inspect` to see the final score, sparks and lights by name. The sheet shows nine moments of the run, so look at it after every change to the picture. The last command plays the recording in the browser, and any key takes over. In the game, **V** saves your own run as such a file.

After a change to the rules an old recording ends differently and `replay` says so. Record a new one. A change to the picture keeps every recording.

```sh
./rend playtest ../my-game --policy pilot --trials 200
./rend check ../my-game
```

The first shows how often the bot wins. `check` finds [what is broken](pixels.md#check-that-it-is-not-broken), such as a game that cannot be lost or that flashes. Neither knows whether it is fun. Read [Games worth playing again](fun.md) and [let someone play](games.md#let-people-play).

## Keep it light

Set `DETAIL` in `src/scene.blood` to `0` to leave out the mist, the light in the sky, the far trees, the reflected trees and the fireflies. A picture then paints its screen 3.1 times over instead of 5.3 times. The rules and recordings stay the same. [`./rend pace ../my-game`](games.md#measure-how-smoothly-it-runs) says what paints the most and whether your screen keeps up.

## Make it yours

Do this before you share the game or copy the template again. Rend keeps builds by the name in `package.blood`, and players keep their best score by the names in `export.json`.

1. In `package.blood`, change `name` to a short name in small letters, such as `mygame`.
2. In all four files in `src/`, change `namespace lantern` to `namespace mygame`. The files can have any names.
3. In `export.json`, change `id`, `title`, `display`, `description` and both names under `save`. An `id` has small letters, like `org.example.mygame`. A `title` is one word, and `display` is what players read. Under `tape`, choose four other characters for `magic` and another `extension`.

## Give it to someone

```sh
./rend export ../my-game --version 1
./rend export check ../my-game --version 1
```

The first command prints where the page is. It is one file that plays without a network. The original Lantern page is about 49 KB, or 42 KB with gzip. Check the export receipt for the exact size of your version. Use a higher version for the next release, or [put the game on a site](games.md#put-a-game-on-a-site).

`node tests/games/starter.mjs` follows this guide in a new folder outside the repository.
