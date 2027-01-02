# Make a game with a typed world

[Quickstart](../README.md) · [All games and commands](games.md) · [Pixel games](pixels.md) · [Drawing](drawing.md) · [The plan](frontier.md)

A game can keep its whole run in one Blood struct with names in place of numbered words. [The engine module](../engine/src/play.blood) defines the contract. [Foxfire](../examples/foxfire/src/trail.blood) uses it. What a game remembers and how its picture is made are separate choices, so a typed world works with every [renderer](games.md#add-a-game-or-another-presenter), command and player. A project without `words` in its `export.json` has a typed world.

## Write the four files

Moth is complete. Lights fall and a moth dodges them for thirty seconds. Put the files in `examples/moth/`, or in [a folder of your own](games.md#keep-a-game-in-its-own-folder). Under `examples/`, the folder, the package and the namespace share the name. The project's check builds and plays this exact text.

`package.blood`

```blood
Package { name: "moth", caps: [], deps: [Dep { name: "rend" }] }
```

`export.json`

```json
{
  "renderer": "quads",
  "id": "org.example.moth",
  "title": "Moth",
  "display": "Moth",
  "description": "Dodge the falling lights with the arrow keys for thirty seconds.",
  "width": 320,
  "height": 180,
  "keys": 3,
  "bindings": { "ArrowLeft": 1, "ArrowRight": 2 },
  "controls": { "left": 1, "right": 2 },
  "policies": ["dodger", "still"],
  "metrics": { "passed": "sum", "ticks": "max" },
  "tape": { "magic": ["MOT1"], "extension": "moth" }
}
```

`src/moth.blood`

```blood
namespace moth

const LEFT: u32 = 1
const RIGHT: u32 = 2
const WIDTH: i32 = 320
const GROUND: i32 = 160
const REACH: i32 = 9 // closer than this is a hit
const LONG: u32 = 1800 // thirty seconds
const HIT: u32 = 1 // the event a host turns into a sound

fn apart(a: i32, b: i32) -> i32 { if a < b { b - a } else { a - b } }

/// `drop` counts how often this light has started again.
@derive(Copy, Eq) @repr(C)
pub struct Light { x: i32 = 0, y: i32 = 0, speed: i32 = 0, drop: u32 = 0 }

@derive(Copy, Eq) @repr(C)
pub struct World {
    tick: u32 = 0, seed: u32 = 0, outcome: u32 = 0, passed: u32 = 0,
    x: i32 = 160,
    lights: [Light; 8] = [Light {}; 8]
}

/// Chance comes from the seed and a number, so it needs no state in the world.
fn Light.start(mut l: Light, seed: u32, index: u32) {
    let n = l.drop * 8 + index
    l.x = rend.below(seed, n, 320).to_i32()
    l.y = 0 - rend.below(seed ^ 0x51ee, n, 160).to_i32()
    l.speed = 1 + rend.below(seed ^ 0x9a3d, n, 3).to_i32()
}

impl rend.play.Game for World {
    fn reset(mut w: Self, seed: u32, profile: u32) {
        w = World { seed }
        for i in 0..8 { w.lights[i].start(seed, i.to_u32()) }
    }

    fn step(mut w: Self, input: rend.play.Input) {
        if w.outcome != 0 { return }
        w.tick += 1
        if input.keys & LEFT != 0 { w.x = std.num.max(w.x - 2, 0) }
        if input.keys & RIGHT != 0 { w.x = std.num.min(w.x + 2, WIDTH - 1) }
        for i in 0..8 {
            // Change the light where it is.
            w.lights[i].y += w.lights[i].speed
            if w.lights[i].y < GROUND { continue }
            if apart(w.lights[i].x, w.x) < REACH {
                w.outcome = 2
                return
            }
            w.passed += 1
            w.lights[i].drop += 1
            w.lights[i].start(w.seed, i.to_u32())
        }
        if w.tick == LONG { w.outcome = 1 }
    }

    fn draw(w: Self, before: Self, blend: u32, mut c: rend.Canvas) {
        c.solid(rend.Area { x: 0, y: 0, w: WIDTH, h: 180 }, 0x141832ff)
        for l in w.lights { c.glow(rend.Area { x: l.x - 8, y: l.y - 8, w: 16, h: 16 }, 0xffd27aff) }
        // Between two ticks the moth is between two places.
        let x = before.x + (w.x - before.x) * blend.to_i32() / 256
        c.ellipse(rend.Area { x: x - 6, y: GROUND - 4, w: 12, h: 8 }, 0xe8ecffff)
    }

    fn keep(from: Self, mut to: Self) { to = from }

    fn outcome(w: Self) -> u32 { w.outcome }

    fn agent(w: Self, policy: u32, mut notes: [u32]) -> u32 {
        if policy == 1 { return 0 }
        // Think ten times a second and remember where to go. A note of 0 means nowhere yet.
        if w.tick % 6 == 0 || notes[0] == 0 { notes[0] = 1 + safest(w).to_u32() }
        let goal = notes[0].to_i32() - 1
        if w.x < goal - 1 { RIGHT } else if w.x > goal + 1 { LEFT } else { 0 }
    }

    fn observe(w: Self, mut fields: [u32]) -> u32 {
        fields[0] = w.passed
        fields[1] = w.tick
        2
    }

    fn events(w: Self) -> rend.Events {
        let e = rend.Events {}
        if w.outcome == 2 { e.emit(HIT) }
        e
    }

    fn describe(w: Self) -> Option<rend.pixels.Scene> {
        let over = w.outcome != 0
        .Some(rend.pixels.Scene { id: if over { 1 } else { 0 }, clock: w.tick, action: !over, home: over })
    }
}

/// The place that costs least, counting the walk and every light that lands near it soon.
fn safest(w: World) -> i32 {
    let best = w.x
    let least: i32 = 0x7fffffff
    for place in 0..33 {
        let x = std.num.min(place.to_i32() * 10, WIDTH - 1)
        let cost = apart(x, w.x)
        for l in w.lights {
            if l.y > 60 && apart(l.x, x) < REACH + 6 { cost += 4 * l.y }
        }
        if cost < least {
            least = cost
            best = x
        }
    }
    best
}
```

`src/moth_tests.blood`

```blood
namespace moth

test "a still moth is hit and the same seed plays the same" {
    let w = World {}
    let again = World { passed: 9 }
    World.reset(mut w, 1, 0)
    World.reset(mut again, 1, 0)
    for _ in 0..LONG {
        World.step(mut w, rend.play.Input {})
        World.step(mut again, rend.play.Input {})
    }
    assert w == again && World.outcome(w) == 2
}
```

Play it.

```sh
./rend test moth
./rend playtest moth --policy dodger --seed 1 --save first.moth
./rend replay moth first.moth --at 200
./rend fork moth first.moth --at 200 --keys ArrowLeft --policy dodger
./rend playtest moth --policy dodger --trials 1000 --watch
```

The last command stays open and [compares every edit](pixels.md#see-what-an-edit-changed) with the rules before it. Run `./rend check moth` to learn whether the game is [broken](pixels.md#check-that-it-is-not-broken). Then open the game.

```sh
./rend run moth
./rend dev moth
./rend replay moth first.moth --target web
./rend export moth --version 1
./rend export check moth --version 1
```

The Moth's complete offline page fits in [a budget of 32,000 bytes](../tests/pixels/worlds.mjs). Run `node tests/pixels/worlds.mjs packages` to check it. The picture is drawn at the full resolution of the screen, whatever its size. [Draw with quads](drawing.md) has everything that `draw` can do, from a hundred thousand sprites to lights, particles and a camera that follows.

## Find out why

`./rend inspect` looks at any moment of a recording by the names in your `World`. Moment N is the world just before input N, so a number from one answer fits `--at` in the next, in `replay` and in `fork`. Add `--json` for a report with every value.

```sh
./rend inspect moth first.moth --at 200 --fields 'x,lights[*].y'
./rend inspect moth first.moth --when 'passed changed and x > 200'
./rend inspect moth first.moth --track x,passed
./rend playtest moth --policy still --seed 1 --save lost.moth
./rend inspect moth lost.moth --against first.moth
./rend inspect moth lost.moth --why --policy dodger
```

A condition compares fields with numbers or each other, or says that a field `changed`. `and` binds before `or`, and there are no parentheses. Long arrays show 16 entries and the text says how to see the rest. What a [`rend.Server`](#know-what-the-server-knows) knows has the names of `export.json`. `server.goods[3][1]` is word 1 in the fourth row as the list stands, next to `server.goods.count` and `server.goods.total`. The recording is played to its end first, and one that ends in another world gets no answer.

How late can the fox recover after missing a jump?

```sh
run=$(mktemp -d)
./rend playtest foxfire --policy idle --seed 9 --save "$run/idle.fox"
./rend inspect foxfire "$run/idle.fox" --when 'hearts changed'
./rend inspect foxfire "$run/idle.fox" --why --policy pilot
```

The fox loses hearts at moments 95, 203 and 275. The second question tries taking over earlier and earlier. A jump at input 272 still wins when `pilot` plays the rest. The agent can also win from that point without changing that input. Repeat the jump and compare the two recordings.

```sh
./rend fork foxfire "$run/idle.fox" --at 272 --keys primary --policy pilot --save "$run/jump.fox"
./rend inspect foxfire "$run/idle.fox" --against "$run/jump.fox"
```

The fork is repeatable. The latest recovery the search finds depends on the policy and the moments it tried. It tries each of the last 128 and then ever fewer. It stops after five seconds, or `--seconds N`, and says so.

**After an edit to the rules** an old recording may end in another world. `inspect` then names the kept build that still reproduces it. Pass that name to `--against NAME` to see the first field your edit changed.

`--rules NAME` answers the other questions under that build. Headless replay and inspection use the 12-character name printed by `inspect`. The native executable and the compiler's field layout stay together in `.rend/recorders/GAME`. A game update can add or move fields, so a comparison reads each build's own layout. Campaign workers for `playtest --against` and WebAssembly builds for pictures have their own names. An older WebAssembly build alone cannot supply a native inspection. For a picture from an older web build use its web name with `--rules` and explicit moments with `--at`. When none is left, check out the older rules. Games with a [world of words](pixels.md) have no names to show, so `inspect` answers only `--against` for them and names a field by its number, such as `words[2]`. Use `./rend replay GAME FILE --at N` for their metrics.

### Read the world of a running game

A test client that copies the memory of a world needs to know where each number is. This needs no recording and prints only JSON.

```sh
./rend inspect moth --layout --fields 'x,lights[3].y'
```

```json
{"game":"moth","words":37,"layout":"a774f572c88d7d10","fields":[{"path":"x","at":16,"kind":"int32_t"},{"path":"lights[3].y","at":72,"kind":"int32_t"}]}
```

`words` is the size of the world and `at` the byte where a number starts, in little-endian order. `kind` is its C type. Without `--fields` every number is listed. `layout` changes with the name, type or place of any field and is the one in `world.json` beside a built module. Compare the two before you read, since a world of another layout has other numbers there. `--rules NAME` describes a kept build.

A row of a [list from a server](#know-what-the-server-knows) stands in a slot, and only the order of the slots follows the list. Its fields have a `row` for that, also in bytes:

```json
{"path":"server.goods[3][1]","at":2100,"kind":"uint32_t","row":{"index":3,"count":2040,"order":8098,"wide":12,"room":500}}
```

The row is there while `index` is less than the `uint32_t` at `count`. Then read the `uint16_t` at `order` and look at `at + slot * wide`. The list has room for `room` rows.

`--compact` names a long array once. `lights[*].y` with `"counts":[8]` and `"steps":[16]` has its entry `i` at `at + i * 16`, and each further index adds its own step. In a row the first index has the step 0. It chooses the slot, whose number is at `order + 2 * index`. A world with 10,000 rows of 8 words takes 10 MB in full and about 1 KB like this.

### Find where a replay went wrong

A recording keeps its inputs and one hash of the last world. When a replay ends in another world, `replay`, `fork`, `--practice` and `inspect` stop with exit code 1, print both hashes and save nothing. If a kept build still reproduces the recording, they also name the first moment and field where the rules here differ.

Compare a recording that fails with an intact copy, or with another run that you trust:

```sh
./rend inspect moth broken.moth --against first.moth
```

The error names the first input that differs, then the first moment whose world does, with both values. "Here" is the recording that failed. The last line is a command that repeats that one input on the intact recording and stops right after it. A fork cannot replace messages, so for those the command is an `inspect` of the field. When every input and world is the same, only the hash in the file is wrong. A damaged or cut file cannot be played at all. Then the error names the first damaged byte and the inputs it belongs to.

Every branch checks the snapshot it starts from against the moment that it copied. If memory changed in between, the command names the word and both values and stops before the first new input.

### Verify many recordings

Name several files, or a folder, to check them all in one command. A folder stands for the recordings in it that end in the game's own extension.

```sh
./rend replay moth runs/
./rend replay moth first.moth lost.moth runs/ --rules NAME
```

One report counts the recordings, their inputs and how they ended. `verified` is true, and the exit code 0, only when every one of them ends in its own world. Otherwise `failed` lists each file with its reason, and the error explains the first as if you had replayed it alone, with a command that repeats it. A recording that is damaged or traps does not keep the others from being checked. A folder without recordings is refused. `--at`, pictures, practice and players are for a single file.

Use this before a release. One program verifies them all, so a thousand short runs take about as long as starting the tools a few dozen times.

A picture says more than fields. `./rend replay moth lost.moth --sheet lost.png` shows a whole run at once and `--when 'passed changed'` picks the moments. [Neither needs a browser](games.md#see-it-without-a-window).

## Practice a moment

Write what you would have done instead and try it from any input of a recording. `dodge.json` holds steps like those of `playtest --inputs`, such as `[{"keys": "ArrowLeft", "ticks": 20}, {"keys": "none", "ticks": 5}]`.

```sh
./rend replay moth lost.moth --at 200 --practice dodge.json --practice wait.json
./rend replay moth lost.moth --at 200 --practice dodge.json --policy dodger --save better.moth
```

The recording is verified to its end first. Every script then starts from the same world, just before input 200, and stops when the run is won or lost. With `--policy` a bot plays on after each script. The report has the outcome, metrics and hash of every try. `--save` keeps a single try as an ordinary recording. `fork` is shorter when one changed input is enough.

An agent can pass several `--practice` paths to compare scripts in one process. Read the JSON `tries` array in argument order. Each try restores the snapshot and starts with empty bot notes. The worker takes only a recording and script files. It has no access to a live session or its profile. Messages recorded with the first input arrive again. Later ones do not, except pictures, which arrive one tick after the request.

### Take over a loss in a player

Record a loss, then open it for practice. Use a new filename each time you record.

```sh
./rend playtest foxfire --policy idle --seed 9 --save loss.fox
./rend replay foxfire loss.fox --rematch --target web
./rend replay foxfire loss.fox --rematch --at 264 --target macos
```

Choose `--target both` on an Apple silicon Mac to open both players. Each player verifies the entire recording, then waits just before the selected input. Without `--at` the start is three seconds before the end, or input zero on a shorter run. The first gameplay press also plays the first tick.

| Control | Result |
| --- | --- |
| `[` or `]` | Move the checkpoint earlier or later by 60 inputs, stopping at the first or last playable input. |
| **R** | Return to the checkpoint and wait for a new press. A restart after a win or loss also returns here. |
| **Escape** | Show the verified original loss. **R** reopens the same checkpoint. |
| **V**, or the [other way to save](pixels.md#use-shift-and-v) if the game binds it | Save another copy of the original recording, even mid-try. Use `fork` or scripted practice above to save an alternative. |

If a game uses one of the practice keys, use the page’s touch buttons or hold **Option** with the key on Mac. A rematch never opens the live save or connects to a live message service. The first changed tick uses the player’s own keys, sticks and triggers. It also delivers the other messages recorded at that input, including any server replies. Later ticks use only the player’s own inputs. The same game can still play normally without any practice setting in its manifest.

Only a typed rematch build exports `rend_practice_at` and `rend_practice`. The player retains the checkpoint and the verified loss, each with the current and previous world, session history and output. Retry and cancel restore one snapshot. Moving forward advances from the checkpoint. Moving backward replays the prefix from reset, so the work grows with the length of that prefix. No per-tick history of worlds is needed.

## Play in a browser

By default a run waits. The first press starts it and also reaches the game. **Escape**, a lost focus or a lost picture pauses, and any new press goes on. After the end, a press starts another run once half a second has passed. The waiting is not recorded, so **V** saves a tape that the terminal replays to the same world. **M** mutes a game with `sounds` or `music` and **F** toggles full screen, unless the game binds them. The Mac and SDL players wait in the same way but show no words, so a still picture there needs a press.

On a touch screen, every control with a `buttons` label gets a button. Directions sit under the left thumb and actions under the right, below the picture on a phone held upright and beside it otherwise. Without `buttons`, the page labels the masks in `controls` itself. A finger or a mouse on the picture works too. The two sides steer when a game only goes left and right. Without any direction, the left third is `secondary` and the rest `primary`. A game can answer for itself with `touch`, `pad` and `pointer`. A standard controller has `primary` on its lowest face button, `secondary` on the right one and the directions on the pad and the left stick.

While `./rend dev` runs, saved rules, shaders and pictures reach the open run. The page keeps the old game and prints why when new rules trap or refuse the run, a shader doesn't compile or the settings changed. It also refuses any change to the fields of `World`, even one that keeps the size, because old bytes would be read as other fields. Refresh the page for those. Edited sounds and vibration patterns need a refresh too.

A replay page plays the recording and stops at the end if the final world differs. Press any control to take over. The [evidence command](games.md#play-inspect-and-change-one-input) compares the world, the draw commands and the picture with a headless run at eight points and keeps a screenshot of each. Add `--browser chromium` to use one browser.

## Follow the screen

By default the stage always has the project's `width` and `height`. A game that draws [quads](drawing.md) can let the web player choose a size at the start and again when the window changes. Keep the default size for play without a screen and add this to `export.json`.

```json
"width": 640, "height": 360,
"screen": { "min": [300, 300], "max": [1920, 1440], "pixel": 1 }
```

Give the smallest and largest width and height in stage pixels, from 16 to 4096. The default must fit between them. `pixel` asks how many CSS pixels wide a stage pixel should be, from 0.25 to 16, by default 1. At 1 a button 48 pixels across takes the space of a 48 CSS pixel button on either phone. The player changes scale only to stay within the limits. It rounds the sides to whole numbers and fits the stage with black around it if the shapes differ. The canvas still uses every real pixel of the display.

The session calls `resize` once just after `reset`, before the first picture or bot decision. It calls it again when the size or safe area changes, before `receive` and `step`. A fixed stage gets the first call too. The default does nothing.

Keep the size in your world so that drawing and the rules agree. For example, add a field to `World`.

```blood
    screen: rend.play.Screen = rend.play.Screen {},
```

Then add this to `impl rend.play.Game for World`. Here you can also move the camera to keep the player in view.

```blood
    fn resize(mut w: Self, screen: rend.play.Screen) { w.screen = screen }
```

All six fields are `i32`. Draw right to the edges of `width` and `height`, but keep controls clear of the browser's unsafe edges. Each distance is rounded up after allowing for any black bar. For example, use the same place for a button in `draw`, `step` and `read`.

```blood
fn button(s: rend.play.Screen) -> rend.Area {
    rend.area(s.width - s.right - 64, s.height - s.bottom - 64, 48, 48)
}
```

Use `w.screen` in `describe` too. The `screen` argument of `touch` is still the scene ID. Its `rules.width` and `rules.height` now describe the picture under the finger. For the full screen button implement `pointer_on(rules: rend.play.Rules, screen: u32, x: u32, y: u32) -> u32` if you need both sides. It calls `pointer` by default. A point, including `input.x` and `input.y`, counts from the top left of that stage.

#### Keep clear of the save button

A game that follows the screen and [binds V](pixels.md#use-shift-and-v) needs nothing more than `screen.top`. Its page puts **Save replay** into a row at the top and counts that row as unsafe, so controls placed from `top` stay below the button. The picture still fills the row.

- The row is 37 CSS pixels high, or 32 below a notch. It takes at most a quarter of the height that notches and black bars leave, so in a window lower than about 150 CSS pixels the button can reach below it. Of the last few pixels it takes none, and large stage pixels count for more there. A black bar above the stage counts toward the row.
- A browser without container units, such as Chrome before 105, has the button but no row.
- Only the web page has the button. `--screen 390x844`, bots and the native players keep the `top` they had, so never write 37 into a game.
- The size travels in the message that the game gets anyway. Recordings made before keep their own sizes, and the row comes with the next size after a takeover.
- The whole width is reserved because the size has one number for each side. Put a title, a score or scenery there, but nothing to press.
- The flag of `./rend share` shares the row and reaches up to 13 pixels below it. Where the button, the flag and the settings do not fit beside each other, the flag and then the settings stand below. So does the bar of a rematch narrower than 1,000 CSS pixels. In a window too low for both, the button lies over the words of that bar.

The page waits for 150 ms of quiet after a change to the visible window, browser bars, keyboard or safe area. It waits for fingers and mouse buttons to lift and the last tap to reach the game. While waiting to start, it can replace the opening picture. During a pause it holds the recorded size until play continues. Touch buttons sit over the bottom of a stage that fills the screen.

The window of the native Mac player follows the same rules, also in full screen, where the camera of a laptop is a safe area at the top. Its paused preview keeps the size until play continues.

No server, adapter or `messages` setting is needed. The web player, the native Mac player and `--screen` record the first size with input zero. With no size there, play starts at the project’s default. Each later change is recorded with the tick that used it. Replaying on a different screen keeps those sizes and fits the pictures as usual. `./rend replay` with `--frame` or `--sheet` [shows them as they were](pixels.md#see-a-whole-run-at-once). The SDL player starts live play at the default size with clear edges. `./rend devices GAME --recording FILE` plays such a recording on other devices with every size in it.

A bot also gets the default size and clear edges. Choose another size in stage pixels to try both layouts. A saved recording needs no further options.

```sh
./rend playtest GAME --screen 390x844 --save phone
./rend playtest GAME --screen 1440x900 --trials 100
./rend check GAME --screen 390x844
./rend replay GAME phone --sheet phone.png
```

## Follow several fingers

Add `"fingers": 5` to `export.json`. Choose 1 to 10 for a typed world with any renderer. The web and SDL players follow real touches. A mouse never counts as a finger.

A Mac has no touch screen, so in the native player somebody holds Option and puts fingers on the trackpad, as in an app from an iPhone on a Mac. The whole trackpad is then the whole stage. A finger that landed with Option counts until it lifts. Without Option the trackpad moves the pointer and scrolls as everywhere. Fingers there press no key by themselves, so somebody starts a run with a key or a click.

Add this to `impl rend.play.Game for World`. Here `w.span` is a `u32` that measures a pinch.

```blood
fn fingers(mut w: Self, list: [rend.play.Finger]) {
    if list.len() != 2 { return }
    let a = list[0]
    let b = list[1]
    if a.phase == .Left || a.phase == .Canceled || b.phase == .Left || b.phase == .Canceled { return }
    w.span = rend.distance(a.x - b.x, a.y - b.y)
}
```

The session calls `fingers` once before `step` when a finger lands, moves or leaves. The list includes fingers that stayed still. Keep what you need in the world. There is no call while nothing changes.

- `id` is a `u32` from zero up to one less than your limit. Follow that number through a drag. Its place in the list can change. A finger beyond the limit stays out until it lifts.
- `x` and `y` are `i32` stage pixels from the top left of the picture the player saw. A drag outside stops at the edge. A [change of size](#follow-the-screen) waits for the last release.
- `phase` is a `rend.play.Phase`. Remember the start at `.Landed`, follow `.Down`, and check the distance at `.Left` to tell a tap from a swipe. At `.Canceled` forget the drag without acting on it. Even a tap between ticks lands on one tick and leaves on the next.

Touch buttons over the picture and [reader controls](#let-someone-read-the-screen) keep touches that start on them. Elsewhere the usual `touch` and pointer routes still work. To avoid a second action, return a key of your own from `touch` there or ignore the pointer key in `step`. Returning zero from `touch` falls back to a click.

A key press still starts or resumes play. A touch that makes that press counts too. A tick that keeps waiting forgets new touches. After a pause or loss of focus, the first tick of play cancels fingers the game saw. A finger held through the pause has to lift and land again. A hidden page or paused preview gathers no new gestures.

## Move a button within one screen

A button in a list that scrolls, or on a bar that slides, moves while the screen stays the same. Keep the `id` in `describe` then. A new one would let go of everything the player holds, move the focus of a screen reader and close an open text field. Name the place in `layout` instead. `pointer`, `pointer_on`, `touch` and `pad` have no world to look into, so they get this code as their `screen`.

Work the place out once, from the same three values that `draw` gets, and let both use it. Here `w.bar` is the left edge of a bar, from 0 to 400, with the button for the full screen at its start.

```blood
fn bar(w: World, before: World, blend: u32) -> i32 { before.bar + (w.bar - before.bar) * blend.to_i32() / 256 }
```

```blood
    fn layout(w: Self, before: Self, blend: u32) -> Option<u32> { .Some(bar(w, before, blend).to_u32()) }

    fn pointer(screen: u32, x: u32, y: u32) -> u32 {
        if x >= screen && x < screen + 24 && y < 24 { rend.pixels.FULLSCREEN } else { 0 }
    }
```

- **The code belongs to one picture.** A click counts for the place that the player saw, also between two ticks.
- **It stands in for the `id` in hits, so it also has to tell the screens apart.** Put the screen into other bits, such as `place | w.menu << 16`. Codes stay below 2,147,483,648, and a picture with a larger one is refused.
- **Answer for every picture or for none.** `.None` passes the `id` on, which is what a game without `layout` does.
- **A row above the stage has a place below zero.** Blood stops when that becomes a `u32`, so add a fixed distance and keep the sum at zero or more.
- **On another screen draw the button where the world has it now.** The world before belongs to the other screen.
- **In `read` put a control where the tick left it.** The page brings the picture there before such a press counts.
- **Let `pad` give the same keys for every code of one screen.** A page asks again in each picture while a button of a controller is held.

It changes no world and no recording. [The ferry](../tests/games/ferry/src/ferry.blood) has such a button, and `./tools/checks/run layout --browser` clicks it on its way.

## Turn the mouse wheel

Add `"wheel": true` to `export.json` for a typed world with any renderer. Give `World` an `i32` field called `scroll`, starting at zero. This moves the [list of 10,000 rows](drawing.md#clip-to-a-box) and stops at either end.

```blood
fn wheel(mut w: Self, turn: rend.play.Wheel) {
    if turn.pinch || turn.x < 20 || turn.x >= 300 || turn.y < 40 || turn.y >= 280 { return }
    w.scroll = std.num.max(0, std.num.min(w.scroll + turn.down, 10000 * 20 - 240))
}
```

`x` and `y` give the last mouse position on the picture the player saw. `across` and `down` give the distance to scroll, positive to the right and down. All four are `i32` stage pixels. A map can zoom around that point when `pinch` is true. Browsers send a trackpad pinch as a wheel turn with Ctrl. Holding Ctrl turns a real wheel into a pinch too.

Before `step`, the session calls `wheel` once for all the scrolling since the last tick, then once for any pinching. The player keeps fractions until they add up to a pixel and limits each distance to ±32,767 pixels. A browser line counts as 16 CSS pixels, a page as one stage width or height and an SDL notch as 48 stage pixels.

A wheel never presses a key. Turns while waiting, paused or hidden are forgotten. The web, SDL and native Mac players record turns. In the Mac player a line of a wheel counts as 40 points of its window, as in the browsers of a Mac, and both a pinch on the trackpad and Ctrl make a pinch.

## Know when the mouse has left

A game that shows something under the mouse, or has a key that acts there, needs to know when nothing is there any more. Without this, `input.x` and `input.y` keep the last place in the picture, and a later key acts on it. Give away one bit of `keys` in `export.json`, in any typed world:

```json
"keys": 7, "controls": { "primary": 1, "point": 2, "away": 4 }
```

```blood
fn step(mut w: Self, input: rend.play.Input) {
    if input.keys & 1 != 0 { w.press(input.x, input.y) }
    w.hover = if input.keys & 4 == 0 { 1 } else { 0 }
}
```

`away` is set in every tick in which nothing points at the picture. It needs `point`, which says that the pointer has moved, and no other control or key in `bindings` may have its bit. The [keys with a word of their own](#bind-more-keys-than-a-mask-holds) have nothing to do with it and may use the same number.

- **It is a state and no event.** There is nothing to remember and nothing to miss. It is set from the start until the mouse is first seen, so 0,0 is no place by itself. It is set in the black bars, outside the window and over anything that the page shows on top of the picture, such as a text field or a button for touch. When such a thing appears under a mouse at rest, some browsers say so only once the mouse moves. In the Mac player it is set over the window's own buttons, and it has not been tried there over a text field.
- **Coming back clears it and sets `point`**, also on the very same pixel.
- **Look at a press first.** A click and the way out can share a tick, which then has `primary`, the place of the click and `away`.
- **A held primary button keeps aiming**, at the nearest edge. `away` is set once the button is up, so a drag that ends outside says so in the tick that lets go. Another held button aims at nothing outside.
- **A finger points while it drags and never after it lifts.** A tap is a press with `away`, in the same tick or the next. To keep what somebody tapped, store its place. The same goes for a press of a [screen reader](#let-someone-read-the-screen).
- **It is no press.** It starts no run, goes on with none and takes over no replay. It lets go of no key, and losing the focus does not set it. A mouse can rest over a window that has no focus. A Mac is different. There, only the active window hears the mouse, so `away` is set with the focus gone, until the mouse moves over the window again.
- **The player may not know where the mouse is** right after somebody took over a replay, tries again from a [checkpoint](#take-over-a-loss-in-a-player) or after the window or the [stage](#follow-the-screen) got another size. Then `away` is set until its next event. On a Mac the same goes for a window that somebody moved by its picture. In a game with `screen`, a click that asks for another run reaches the new one at 0,0.

A recording keeps the bit with the other keys, and rest costs no more with it than without. In a [script](games.md#play-inspect-and-change-one-input) write `{"keys":"away"}`. A script or a bot that never does so has its pointer in the picture all the time. A fork with `--point` and without `--keys` keeps the recorded `away`.

## Steer and aim with a controller

Without this, a controller reaches a game as keys: its buttons through [`pad`](#what-each-function-does) and its left stick as up to two of four directions. Add `"axes": true` to `export.json` for a typed world with any renderer to hear how far both sticks are pushed and both triggers are pulled.

```blood
fn axes(mut w: Self, a: rend.play.Axes) { w.sticks = a }

fn step(mut w: Self, input: rend.play.Input) {
    w.x += w.sticks.left_x * 3 / rend.play.AXES_FULL
    if w.sticks.right_trigger > 60 { w.fire(w.sticks.right_x, w.sticks.right_y) }
}
```

Keep the struct in the world, as `sticks: rend.play.Axes = rend.play.Axes {}`. The session calls `axes` before `step` with all six values whenever one of them changes. There is no call while nothing changes, and a new run begins with everything at rest, so it needs no call then either.

- `left_x`, `left_y`, `right_x` and `right_y` go from -127 to 127, positive to the right and down. `left_trigger` and `right_trigger` go from 0 to 127. All six are `i32`.
- **Nothing is cut off around the middle.** A worn stick at rest can say 10 or more, and a stick pushed into a corner can say more than 127 in total. Choose your own dead zone and curve in the rules, where a recording keeps them.
- **The keys stay as they are.** The left stick still presses the directions in `controls`, and triggers still press what `pad` gives for buttons 6 and 7. Give no direction to `controls`, or return 0 from `pad`, for whatever the game reads from `axes` alone.
- **Axes are no press.** Only keys start a waiting run or take over a replay or a demo. The left stick still does both through its directions, and nothing else that is pushed or pulled does so through `axes`. The first tick after a press hears how the sticks are then.
- **Nobody steers while nobody can.** The sticks rest while another window has the focus, while somebody types into a [text field](#let-someone-type) and once the controller is gone. A run that goes on meanwhile hears so in its next tick. Afterwards it hears of a stick that is still pushed.
- **Whoever takes over a recording** or tries again from a [checkpoint](#take-over-a-loss-in-a-player) starts with the world as it was. The next live tick says how their own sticks are, or that they rest. A policy that goes on with a recording, in a fork or in `./rend inspect --why`, and a script of [`--practice`](#practice-a-moment) leave them at rest too.
- With several controllers the stick that is pushed furthest counts, and the trigger that is pulled furthest.

The web player hears of controllers with the browser's standard layout, and the native Mac player of those that macOS gives a full layout. The SDL player uses the first one that SDL knows. Some controllers have triggers that are only on or off. A bot returns only keys, so a demo, `./rend playtest` and the samples of `./rend check` leave the sticks at rest. Give a [script](games.md#play-inspect-and-change-one-input) `axes` to test them, and let a bot reach the same moves through keys if it has to play well.

A recording takes 24 bytes for each tick in which something changed, at most 4.94 MiB an hour. A stick that trembles between two steps changes nothing.

## Bind more keys than a mask holds

Pointer, touch, controller, reader and keyboard share the 31 bits of `keys`. A game with many keys runs out of them. Give the keys of the keyboard a word of their own in `export.json`, for a typed world with any renderer:

```json
"keys": 15, "bindings": { "Space": 1 }, "controls": { "primary": 1, "secondary": 2, "point": 8 },
"keyboard": { "KeyQ": 1, "KeyW": 2, "Digit1": 4, "ShiftLeft": 8, "ShiftRight": 8 }
```

```blood
fn keyboard(mut w: Self, keys: u32) { w.held = keys }

fn step(mut w: Self, input: rend.play.Input) {
    if input.keys & 1 != 0 && w.held & 8 != 0 { w.pick_all(input.x, input.y) }
}
```

Keep the word in the world. The session calls `keyboard` before `step` with every key that is down, whenever that changes. A new run begins with none down, so it needs no call then.

- **Each key has one bit**, from 1 to 1,073,741,824, which makes 31 in all. They have nothing to do with the bits of `keys`. Two keys may share one. A key stands in `bindings` or in `keyboard` and never in both, so a game can move them one by one.
- **Every press is heard.** A key that goes down and up between two ticks is down for one. A held key that is pressed again is up for one tick first. That tick lifts no other key, and a click or a controller's button at the same moment never lifts one here.
- **These are presses like any other.** They start a waiting run, ask for the next one and take over a replay. Shift [leaves a replay running](pixels.md#use-shift-and-v), and the rest of that section holds here too.
- **Nothing sticks.** Losing the focus, typing into a [text field](#let-someone-type) or a lost release lets go of the keys. The next tick that counts says so.
- **Whoever takes over a recording** lets go of what it held. The key that takes over counts as their first press. At a [checkpoint](#take-over-a-loss-in-a-player) the player's own keys count with the first press, and the recorded ones do not.

Scripts and commands name these keys like the others, as in `--keys KeyQ+Space`. A number stands for bits of `keys` alone. A fork with `--keys` changes both words for that one input. The recorded keys come back with the next input. A policy that goes on instead holds none, also where `./rend inspect --why` looks for what lost a run, and a script of [`--practice`](#practice-a-moment) holds only its own.

A bot returns only `keys`, so a demo, `./rend playtest` and the samples of `./rend check` never press this keyboard. Let a bot reach the same moves through `keys` if it has to play well, and test the rest with a [script](games.md#play-inspect-and-change-one-input). The setting does not go together with [larger saves](save-trial.md) yet, like every other message. A recording takes 20 bytes for each tick in which a key changed, at most 4.12 MiB an hour.

## Hear from a server

Whatever comes from outside enters the world with the input of a tick, and the player records it there. Anyone can play the run again with the server gone.

Say in `export.json` how much there can be of each. Nothing is left out without a word when it is more.

```json
"messages": { "words": 8, "queue": 16, "adapter": "server.mjs", "continuous": true, "requests": 4,
  "facts": { "wind": { "words": 1 }, "goods": { "rows": 500, "words": 3 } } }
```

- **`words`** is the most unsigned 32-bit words in one message or one request, from 1 to 1,024. The kind and length of a message cost no room in this limit.
- **`queue`** is the most messages that may wait, from 1 to 64. A full queue stops the run with an error. Slow the sender or raise the limit.
- **`continuous`** starts the run at once. Losing focus releases the keys and play goes on. The game can use **Escape**. Leave it out for the usual wait for a press.
- **`adapter`** names a local web module in your game. Leave it out if the page needs no connection. Refresh the page after editing it.
- **`connection`** gives the adapter [a connection that looks after itself](#keep-the-connection).
- **`codec`** lets the adapter [read and write a foreign protocol in Blood](#read-a-foreign-protocol-in-blood).
- **`requests`** is the most that the game may [ask for](#ask-for-something) in one tick, from 1 to 64.
- **`facts`** names what the adapter [keeps true](#know-what-the-server-knows) in the world, up to 32 of them. `words` is their length, up to 1,024. With `rows`, up to 65,535, it is a list.

For requests and facts keep one `rend.Server` in the world and add the line that joins it to the session. Without that line the game does not compile.

```blood
pub struct World { tick: u32 = 0, waiting: u32 = 0, server: rend.Server = rend.Server.new() }

fn server(mut w: Self, part: u32, mut words: [u32]) -> u32 { w.server.pass(part, mut words) }
```

There are three ways between a world and its adapter. Something that is true for a while is a fact. Something that happened is a message. Something that the game wants is a request.

### Ask for something

Ask wherever it happens: in `step`, `typed`, `focused`, `receive`, `fingers` or any other function that may change the world.

```blood
if input.keys & BUY != 0 && w.waiting == 0 { w.waiting = w.server.ask([BUY, 7]) }
if input.keys & STEER != 0 { let _ = w.server.latest([STEER, input.x, input.y]) }
```

After the tick each request reaches the adapter once, in the order of asking. There is nothing to clear and nothing to put off until the next tick. Asking for more than `messages.requests` in one tick, or for more words than `messages.words`, stops the run and says which limit to raise.

`ask` returns the number of the request, counted from 1 in each run. Keep it if you wait for an answer. `latest` is for what is worth nothing once a newer one is there, such as where a player steers. The engine hands over every one of them. It only tells the adapter that it may leave out an old one when the line is slow.

```js
export function connect({ onAsk, deliver }) {
  onAsk(async request => {
    const { run, number, latest, words } = request
    const bought = await buy(words)
    request.answer(20, [bought])
  })
}
```

Register one `onAsk` handler. A request is yours to keep, to send later and to send again. `run` counts the runs since the page opened. **`run` and `number` together name a request, and stay the same however often you send it.** [The connection](#keep-the-connection) sends a request until it has an answer. In one of your own, send both along with a random name for the page, and a server can tell a repeated request from a new one.

`answer(kind, words)` delivers a message that begins with the number of the request. If the run that asked is over by then, it delivers nothing and returns `false`. So an answer never reaches the wrong run.

```blood
fn receive(mut w: Self, kind: u32, words: [u32]) {
    if kind == 20 && words.len() == 2 && words[0] == w.waiting { w.waiting = 0; w.bought = words[1] }
}
```

**When a tick may want more than fits, look at `w.server.room()` first.** It says how many more requests this tick has room for. Asking first and looking at the number that comes back is too late, since one too many has already stopped the run.

```blood
while w.sent < w.orders && w.server.room() != 0 { let _ = w.server.ask([ORDER, w.sent]); w.sent += 1 }
```

- **What did not fit is yours to keep.** Nothing waits in the engine and nothing is asked again by itself. Here `sent` stays behind `orders`, and the next tick goes on from there.
- **The whole tick shares the room.** `ask` and `latest` take one place each, and `step` finds only what `receive`, `typed` or `fingers` left. To keep a place for something important, ask for it first or leave the rest at `room() > 1`.
- **It counts requests and not words.** One that is longer than `messages.words` still stops the run.
- **It speaks of this tick alone.** The room is whole again in the next one, whether or not the line is slow. The `room` that an [adapter gets](#tell-what-happened) is about messages on their way into the game.

### Know what the server knows

The adapter says what a fact or a list is now, as often as it likes. Rend brings the world there.

```js
export function connect({ facts }) {
  const goods = [[7, 3, 120], [9, 1, 45]] // one array of 3 whole numbers for each row
  facts.wind.set([4])
  facts.goods.set(goods)
  facts.goods.set(goods.toSorted((a, b) => a[2] - b[2]))
}
```

The world reads it by the same names, in capitals. `friendList` becomes `FRIEND_LIST`. A name that is not in `export.json` does not compile.

```blood
let wind = w.server.fact(rend.facts.WIND)[0]
for i in 0..w.server.count(rend.facts.GOODS) {
    let row = w.server.row(rend.facts.GOODS, i)
    c.number(BODY, row[1], 40, 60 + i.to_i32() * 20, 16, 0xffffffff)
}
if w.server.total(rend.facts.GOODS) > w.server.count(rend.facts.GOODS) { c.text(BODY, "and more", 40, 20, 16, 0xffffffff) }
```

- **All that changed comes with one tick.** The world shows the whole old list or the whole new one, and facts set together arrive together. They need no `room()` and take no place in the queue.
- **Only what changed travels.** `set` may get the same list again and again. Of several between two ticks, the newest counts. A new sorting sends the order and no row. A row that a search leaves out keeps its words in the world, so it comes back without them.
- **The world cannot get out of step.** Rend compares the list with what this very world holds, and not with what it sent before. After a restart, a reload of the rules, a rest or a takeover, and even if the game throws its own world away, the next tick brings what is missing. The adapter has nothing to do for that.
- **A list longer than its room** keeps its first rows. `total` says how long it is, so the game can say so.
- A fact is zero until the adapter first sets it, and `count` tells whether it did. Rows can also come as one `Uint32Array` with all words in a row. A negative number arrives as the same 32 bits, so read it with `.to_i32()`. A fraction or a row of the wrong length stops the game and names the row.

To act on a change, add `told`. It comes first in a tick, before every message, when all facts of the tick are already there.

```blood
fn told(mut w: Self, fact: u32) { if fact == rend.facts.GOODS { w.scroll.at = 0 } }
```

The list is part of the world, and a world is copied once a tick. 10,000 rows of 8 words take 0.006 ms for that on a PC. These are times for `set` and the tick that brings the change, in Chromium on the same PC. A phone takes several times as long.

| Rows of 8 words | A new sorting shows after | One changed row | A new sorting | Words that travel for it |
| --- | --- | --- | --- | --- |
| 160 | 1 tick | under 0.01 ms | 0.02 ms | 85 |
| 600 | 1 tick | 0.01 ms | 0.04 ms | 305 |
| 2,000 | 1 tick | 0.04 ms | 0.13 ms | 1,005 |
| 10,000 | 1 tick | 0.19 ms | 0.73 ms | 5,005 |

A row that comes, goes or changes sends itself and a few words. Two changes far apart in one tick also send the order between them, one word for two rows. A tick in which nothing changes compares nothing and allocates nothing. A recording holds what travelled. The first time that is the whole list, 95,008 words for 10,000 rows, of the two million words that fit into one recording. Measure again with `./tools/checks/run facts --cost`.

**Say when something ends, not how long is left.** What is left is another number in every tick, and a row that is told once more would begin its wait anew. Give the row the server's time instead. Tell the clock itself as a fact now and then, and let the world count on between. Count its milliseconds from the start of the session, since a word holds only 49 days of them.

**Point at a row by a key, not by its place.** Rows move up when one goes, so the fourth creature is soon another one. Put a number that nobody else gets into each row and look for that. For a few dozen rows a list may instead have fixed places, with zeros in an empty one, which saves the search. Even there the key has to tell whether the place was taken again.

In your own Blood tests, `w.server.learn(rend.facts.GOODS, words)` tells the world a list, all rows behind each other, and `w.server.hear(mut words)` takes the oldest request that it asked. `learn` calls no `told`, so call it yourself where it matters.

**A card game** asks seldom and waits. The hand is a list, whose turn it is a fact, and `ask` returns the number that the answer brings back. **An arena** steers with `latest` in every tick and shoots with `ask`. The other players are a list that the adapter sets whenever the server speaks. When its line is slow, [the connection](#keep-the-connection) leaves out what is `latest`.

### Tell what happened

What happened only once is a message, such as a blow, a chat line or an answer. `deliver(kind, words)` hands it over and `receive` gets it.

```blood
fn receive(mut w: Self, kind: u32, words: [u32]) {
    if kind == 16 && words.len() == 1 && words[0] <= 10 { w.gust = words[0] }
}
```

Before `step`, the session checks the whole batch and calls `receive` once per message, in arrival order. Use kinds 16 through 4294967295. Zero is invalid and 1 through 15 are reserved for Rend. A message can be empty. **Check the exact length and every value before you use it.** Keep secrets and personal data out of messages. A recording contains every word you accepted, even one the game ignored.

Put everything that a request needs into its words. The live player passes it to your adapter once, even when several ticks share a picture. A redraw sends nothing. A replay computes the same requests and sends nothing.

Here is a whole `server.mjs` that answers on the same page. The reply reaches the next tick at the earliest.

```js
export function connect({ facts, onAsk, onRest }) {
  let paused
  onRest(resting => { paused = resting })
  facts.goods.set([[7, 3, 120], [9, 1, 45]])
  onAsk(request => {
    if (!paused) facts.wind.set([request.number % 11])
  })
}
```

`deliver(kind, words)` copies a `Uint32Array` before returning. Keep connections, credentials and the wire format in your adapter. Start work inside `connect`. The module can load on a replay page but the player calls `connect` only for live play. A takeover connects at the end of the first tick the player plays, before handing over its requests.

**Try an adapter at the address that a phone opens.** A page from another computer without https is no secure context. `crypto.randomUUID`, the clipboard, service workers and the wake lock are then missing, while everything works at `localhost`. `crypto.getRandomValues` and `WebSocket` are there in both.

`connect` also gets `room`. `room()` says how many more messages fit before the next tick takes them. A full queue stops the game, so a busy sender asks first and keeps the rest for later. On a fast display several pictures pass between two ticks.

**`onTick` calls its handler right before each tick of live play takes its messages.** A tick that ends a rest takes what waited and does not ask. Hand over there what arrived in the meantime, and look at a clock. A loop of your own with `requestAnimationFrame` runs after the player's, so whatever it delivers waits for one more tick, and it goes on when the game rests.

`onRest` calls its handler at once with the current state, then at each change. It reports `true` when play stops and `false` when it resumes. Even a continuous game stops while the page is hidden, has lost its picture or is held for a playtest note or a preview command. A wait for a press, the end of a run or a failed page also stops play. Stop asking for updates during a rest. You can close the connection and ask for a fresh state on return.

A message delivered during a rest waits for the next tick of play. The queue keeps its order across a reload of the rules and even a restart. A reply through `request.answer` never reaches a later run. Give any other message a number of its run if it must not. A full queue is still an error during a rest.

An older game can have `send` in place of `rend.Server`. It writes one request after each tick and returns its length, or zero for none, and the adapter registers `onSend((words, count) => …)`. The player reuses that array, so read only its first `count` words during the call. Both ways work side by side, so a game can change over piece by piece. In a new game use `ask`, which holds more than one.

After an hour of ticks, 8 MiB of message history or a reload of the rules, the player can no longer save this recording. Play goes on. The game still receives every delivery and can still ask. With `"pieces": 60` in `tape` the page and the Mac app record [in pieces](pixel-tape.md#recordings-in-pieces) of a minute and can save the last hour at any time, however long the game has run and however much it has heard.

`./rend replay`, the saved replay page, `inspect` and `fork` all read messages. A fork keeps them through the input you change. With `--recorded` it keeps later messages too. A bot that plays on gets no more replies. If a later message no longer fits the changed world, the fork stops, names that input and saves nothing. The Mac player plays such a recording as well. In live play it needs [a native adapter](#pass-messages-with-a-tick), because `messages.adapter` runs in a page. `./rend devices` plays messages from a [recording](games.md#play-the-same-on-every-device).

### Keep the connection

Add `"connection": true` to `messages` and the adapter gets `open`. It finds a line that died, comes back and repeats what must happen. The server follows [a page of rules](connection.md), in any language and without a library.

For a server whose rules are Blood too, see [rooms for 2 to 16 players](rooms.md). A game with a window [joins one](rooms.md#join-it-from-a-window) with four lines in its world.

```js
const STATES = ["connecting", "connected", "returning", "elsewhere", "refused"], HERE = 3

export function connect({ open, onAsk, facts }) {
  const server = open({
    url: "/play", who: { token },
    onState: state => facts.line.set([STATES.indexOf(state)]),
    onSaid: news => { for (const name in news) facts[name].set(news[name]) },
  })
  onAsk(async ({ words, latest, answer }) => {
    if (words[0] === HERE) return server.retry()
    const got = await server.ask(words, latest)
    if (!latest) answer(20, got ?? []) // nothing when nobody knows
  })
}
```

- **`url`** counts from the page, so `/play` finds the server that the page came from. **`who`** is sent with every greeting. Pass a function, which can be `async`, if a token gets old.
- **`onState(state)`** says what is going on. It begins with `connecting`, then comes `connected`. `returning` means that it is coming back by itself. `elsewhere` means that the player opened another page, and `refused` that the server said no. In these two it does nothing until you call **`retry()`**, so let the player ask for it. Wait half a second before you show `returning`, since most breaks are over by then or soon after.
- **`onSaid(what)`** gets everything that the server says, once and in order. After a break the server either goes on where it stopped or says everything anew. **`onAnew()`** comes before the second kind. Forget there what you keep yourself.
- **`ask(what)`** happens once, however often the line breaks, and resolves with the server's answer. It waits as long as it takes. `undefined` means that nobody knows whether it happened, because the server lost its memory. Look at what the server says next.
- **`ask(what, true)`** is for what only counts now. It is left out when the line is gone. While the line is full, the newest that begins with the same word waits for up to a second. It resolves with `true` if it went out and `false` if not, so a game that already shows it can take it back. Ask in every tick for as long as it is true, since the server stops a player who says nothing for a second.
- **`time()`** is the server's clock in milliseconds and `undefined` before the first answer. To tell the world, take off a moment that you chose at the start, because so many milliseconds do not fit into a word. **`until(moment)`** says how long it is until then. A game that hears of a blow before it lands turns that into ticks: `deliver(BLOW, Uint32Array.of(x, y, Math.round(server.until(at) * 60 / 1000)))`.
- **`keep: "a name"`** lets a request outlive a reload of the page. The new page sends it on, under its old name. The game starts from the beginning then, so its answer goes to `onLeft(what, answer)`. Give each player a name of their own there.
- **`speak`** translates for [a server that speaks something else](connection.md#a-server-that-speaks-something-else).

After a break the first attempt comes within two seconds and later ones within up to fifteen, at a random moment, so that a thousand pages do not return in the same second. If a fight cannot wait that long and the server can take everybody at once, pass a shorter time for the first one, such as `spread: 250`. It connects at once when somebody looks at the page again, the network returns or the player asks for it. A page out of sight says so and then nothing more. The server hangs up after half a minute, and nobody connects until somebody looks.

What the server says waits outside while the game's own queue is half full, so a burst after a break stops nothing. One `onSaid` must not deliver more than the other half. When 10,000 messages wait outside, the page drops them and gets everything anew. While the game rests, facts still go in, but leave out what only happened: `onRest` says when.

A page with it is 3,543 bytes larger and one without it stays the same. On a PC one steering takes 0.7 µs in the page and the server's rules together, and a request with its answer 1.9 µs. The sockets come on top. A page with nothing to do wakes its phone every five seconds. `node tests/connection/cost.mjs` measures both.

### Read a foreign protocol in Blood

A server that exists already speaks its own language. The game can bring the code that reads and writes it, so that the adapter only passes bytes on. Say how many bytes go in and come out at most, each from 1 to 1,048,576.

```json
"messages": { "words": 3, "queue": 4, "adapter": "server.mjs", "connection": true,
  "codec": { "input": 65536, "output": 65536 }, "facts": { "gauges": { "rows": 40, "words": 3 } } }
```

Write one function in the namespace of the game. The operations and what they mean are yours.

```blood
pub fn codec(operation: u32, input: [u8], mut output: [u8]) -> Option<u64> {
    match operation {
        READ => read_lines(input, mut output), // a message of the server to rows of three words
        OPEN => open_gate(input, mut output),  // the words of a request to a line for the server
        _ => .None,
    }
}
```

It returns how many bytes of `output` count, or `.None` to refuse. It gets no world and has no clock, network or files. The same input has to give the same output, so keep nothing between two calls. `output` begins with zeros. **Whatever comes from outside can be wrong**, so check it and return `.None`. An index outside a slice stops the game, as it does everywhere else.

`connect` gets `codec`. Here it stands behind [`speak`](connection.md#a-server-that-speaks-something-else).

```js
export function connect({ codec, open, facts }) {
  open({
    url: "wss://old.example",
    speak: (send, hear) => ({
      tell([kind, page, n, upto, words]) {
        if (kind === "ask") send(codec(2, new Uint8Array(Uint32Array.from(words).buffer)))
        // hello and ping belong here too
      },
      got(data) {
        const rows = codec(1, new Uint8Array(data)) // text needs new TextEncoder().encode(data)
        if (rows) hear(["say", new Uint32Array(rows.buffer)])
      },
    }),
    onSaid: rows => facts.gauges.set(rows),
  })
}
```

- **`codec(operation, bytes)`** takes a `Uint8Array` and returns a new one that is yours, or `null` if Blood refused. Words lie in it with their lowest byte first, so `new Uint32Array(bytes.buffer)` has them.
- **It throws** for more bytes than `input`, for another kind of argument, for bytes that were transferred away and when the function returns more than `output` has room for. The game goes on. A limit that is too small is named. Once a game has stopped, every call throws and none reaches it.
- **It cannot reach the world.** What it read enters like everything else, through a fact, a message or an answer. A recording has only those, so a replay needs neither the server nor the codec. A token can go through a codec without entering a recording, as long as the adapter does not put it into a fact or a message. The bytes of a call stay in the memory of the page until a later call overwrites them.

**Do not ask for more room than you need.** Each call clears all of `output`, so a room of 1 MiB makes even an answer of ten bytes take about 20 µs on a PC, where 64 KiB take 1 to 2. Up to 64 KiB is right for what comes many times in a picture. The two rooms stay in memory from the first call on. A large list that the function makes on its way also makes the memory larger for as long as the page is open, so write straight into `output`.

Test it like any other function, without a world or a socket: `codec(READ, b"7 -120 35\n", mut output)`. `./rend test GAME` runs such tests. A client in Node gets the same function from `machine(project)` and `fromModule(project, bytes)` in `tools/pixels/machine.mjs` as `client.wire(operation, bytes)`, since `client.codec` reads and writes recordings. There it runs beside the world in an instance of its own.

[Weir](../tests/games/weir) has a whole codec with its tests, and `./tools/checks/run codec --browser` plays it against an old server. The portable and the native players have no codec, since they run no adapter.

### Try a bad connection

**A replay and a playtest never see the connection.** They begin where a message reaches the game, so a run can be perfect while the page around it drops out every few seconds. Try the adapter on the line that a phone has.

```sh
./rend line http://127.0.0.1:4000 --delay 200 --uneven 150 --cut 40
```

It prints an address that leads to your server: 200 ms longer there and back, up to 150 more and never the same, and broken off after 40 seconds. With `--still 40` nothing passes after 40 seconds and nobody is told, as when a phone loses its network. With `--loss 2` two packets in a hundred get lost. TCP sends those again, so nothing is missing, but all that comes behind one waits for it, 200 ms at least. Any page and any headless client can use it in place of the real address. A test of your own can start the command too. The first word it prints is the address.

[The connection](#keep-the-connection) takes care of all this. One of your own has to do it itself, so try each and count the connections that every page opens:

- **Two pages of one player.** If the page that lost its player comes back by itself, the two take them from each other for ever, and each shows a line that breaks every few seconds. Let it wait until the player asks for it.
- **A request in flight when the line breaks.** Send it again until the server has answered, always under the same name, and have the server remember what it did.
- **A line that is dead without a word.** The browser says nothing for minutes. Ask the server for a sign of life every few seconds. A phone that stopped the page's timers looks the same, so after a gap in your own timers ask once more before you give up.
- **A page out of sight.** Its timers may not run, so the server has to end the wait.
- **Many pages that lose their line together.** Wait longer before each attempt, by a random part of the time, and begin anew after a connection that held.
- **A finger that never rests.** Send 50 requests a second at 200 ms. Each has to arrive once, in its order. One that is `latest` must not wait behind others in a full line.
- **The server's time.** Take it from an answer, between the question and its arrival. A device that slept or a server that started again has another clock.

**What the connection cannot do for you:** choose between `ask` and `latest`, show the player what is going on, and follow the rules on the server. Try your own server with it at 0, 80 and 200 ms, with `--cut 3` and `--still 10`, and stop and start it in the middle of a purchase.

The rules for coming back need no real server and no waiting. [The connection's own tests](../tests/connection/checks.mjs) let pages, lines and a server run in a world whose clock is a number. An hour in which everything breaks takes a twentieth of a second, and `node tests/connection/hours.mjs` plays 40 of them with new seeds each time. `real.mjs` beside it uses real sockets over this line, `pages.mjs` a browser, and `faults.mjs` breaks the connection in many ways to see whether the tests notice.

## Let someone type

**A password never belongs in a field. Sign in on the page before the game.** Recordings contain the text, including edits the player later erases. Keep private information out. A [playtest page](games.md#let-people-play) stops sending the run before its first text message. A recording saved with **V** still includes the text.

In `export.json`, give a typed world room for 1 to 64 fields and 1 to 4,096 UTF-8 bytes per line. The web player and the native Mac player have fields, and either replays what somebody typed in the other. Headless play and replay work without a keyboard.

```json
"typing": { "fields": 4, "bytes": 200 }
```

Keep the text in the world. For example, give `World` a `name: [u8; 32] = [0; 32]` and a `used: u32 = 0`. Add these functions to `impl rend.play.Game for World`.

```blood
fn fields(w: Self, mut form: rend.Form) {
    form.add(rend.Field { id: 7, area: rend.area(20, 40, 240, 40), size: 20, bytes: 32,
                          color: 0xffffffff, background: 0x243849ff, kind: "text" },
             "Player name", w.name[..w.used.to_u64()])
}

fn typed(mut w: Self, field: u32, text: [u8], state: rend.Edit) {
    if field != 7 || text.len() > w.name.len() { return }
    w.used = text.len().to_u32()
    w.name = [0; 32]
    for i in 0..text.len() { w.name[i] = text[i] }
}
```

- List the visible fields after each tick. Keep a different positive id for each one. Give it a label of up to 256 UTF-8 bytes and its current value. Both can be string literals. A new scene id in `describe` or removing the field closes the editor.
- Use `"text"` (the default), `"number"`, `"search"` or `"email"` to suggest a keyboard. Search asks for a Search key. The others ask for Done. Check the contents yourself. A player can paste anything.
- Draw the whole line inside its rectangle every time, even while the player types. The player puts a transparent input over it. On focus the input paints its own opaque background, text and caret over the game. On blur it becomes transparent again. Use the same background and letter size in stage pixels in both places.
- The player's line starts at the left of its rectangle, in the letters of the device. Set `middle` to center it and `bold` for heavy letters. A focused field has an outline in its text color. Set `framed` when the game draws its own.
- Tapping the input opens the phone keyboard. Selection, undo, paste, accents and the composition of Japanese, Chinese or Korean belong to the browser or to macOS. Held game keys release on focus. Tab visits fields in order, then the [reader controls](#let-someone-read-the-screen) of a page or the game in the Mac window. Play keeps its usual clock. While waiting for a press, the game gets the text when play resumes.
- Before `step`, `typed` gets the whole line as borrowed UTF-8 bytes. Copy what you need. The state is `.Editing` for changes, `.Finished` for Enter or `.Left` for Escape, Tab or a tap away. Composition waits for commitment. Edits to one line before a tick travel together as its latest value. Finishing or leaving ends that group. Up to 64 groups can wait, one delivered per tick.
- `fn focused(mut w: Self, field: u32)` is called when somebody taps into a field, before the first letter. Use it to make room for the keyboard. It has no text because the field still shows what the world says.
- An unfocused input follows the world. During editing, an unchanged world leaves the player alone. A change after delivery replaces the line, unless a newer edit or composition is waiting. After Enter or leaving, the world has the last word. For example, clear a chat line in `.Finished`. See [Guestbook](../tests/games/guestbook/src/guestbook.blood).
- The player cuts at a whole Unicode character before it exceeds `typing.bytes`. A field can ask for a smaller limit with `bytes`. Blood checks the project limit and UTF-8 before changing the world. Check the field id and any smaller limit in `typed` too. Scripts and recordings never need to ask for the form.
- If another window takes the keyboard, the game hears `.Left`. The Mac player goes on in the same field when its window is back. VoiceOver reads the label, the text and whether a field searches, in the order of the form. The keyboard kinds do nothing on a Mac.

### Draw the keys yourself

A phone's keyboard can take half of the screen. The optional package [`keypad`](../packages/keypad) draws smaller keys inside the game, for letters, amounts or phrases. Its four rows take 184 stage pixels. It works beside the phone's keyboard and does not replace it: with these keys nobody has autocorrection, dictation or a way to write Japanese. [Telegraph](../tests/games/telegraph/src/telegraph.blood) uses all of it and measures how fast somebody is with each of the two. Only messages that one keyboard wrote from start to end count there.

Name the package in `package.blood` with `Dep { name: "keypad" }`. In `export.json` ask for `"fingers": 10` and for `typing`. Then keep the keys and the line in the world.

```blood
pad: keypad.Pad = keypad.Pad {}, line: keypad.Line = keypad.Line {}, phone: u32 = 0
```

```blood
fn plan(w: World) -> keypad.Plan { keypad.Plan { area: rend.area(0, w.screen.height - w.screen.bottom - 184, w.screen.width, 184) } }

/// What the keys have done so far.
fn World.write(mut w: World) {
    while w.pad.next() is .Some(press) {
        if press == .Send { w.send() }
        if w.line.take(press, 120) { w.pad.capital(w.line.begins()) }
    }
}
```

```blood
fn fingers(mut w: Self, list: [rend.play.Finger]) { if w.phone == 0 { w.pad.fingers(plan(w), list) } }

fn step(mut w: Self, input: rend.play.Input) {
    w.write() // the letters before whatever else a tap does in this tick
    w.pad.tick(plan(w))
    w.write()
}

fn fields(w: Self, mut form: rend.Form) {
    form.add(rend.Field { id: 1, area: rend.area(12, 400, 300, 40), size: 16, bytes: 120, keys: true }, "Message", w.line.view())
}
fn focused(mut w: Self, field: u32) {
    w.write() // a letter that is already typed belongs to the line that opens
    w.phone = 1
    w.pad.rest()
}
fn typed(mut w: Self, field: u32, text: [u8], state: rend.Edit) {
    w.line.set(text)
    if state != .Editing { w.phone = 0 }
    if state == .Finished { w.send() }
}
```

In `draw`, call `w.line.draw` for the line and then `w.pad.draw` with a font from [`./rend font latin`](drawing.md#text). Its `keypad.Look` has the colors. The package switches on [round corners](drawing.md#round-corners), so `c.round` draws what stands beside the keys. A game with artwork of its own goes through `w.pad.each` and draws every key itself.

- **Say `keys: true` for a field that has keys of yours.** A touch on them is text, and a recording of touches can be read. A [playtest page](games.md#let-people-play) stops sending the run as soon as such a field is there, as it does before its first text message. Without it the page sends what people write to each other.
- **Keep the line in `fields` while the keys show.** A tap on the line then opens the phone's keyboard, with paste, selection and every language, and `focused` tells you to make room. Somebody with a screen reader or a real keyboard finds the same field. Show a small keyboard at the end of the line, so that people know.
- **Leave the keys out of `read`.** A control of the reader takes the touches on its place, and then two thumbs are no longer two fingers.
- Return 0 from `touch`, and let `step` ignore a press inside `plan.holds(x, y)`. For a computer without a touch screen also call `w.pad.mouse(plan, x, y, held)` in `step`, with the key of `primary` for `held`. The key of `point` comes also when a mouse only moves. It leaves out the click that a page makes of every touch.
- `kind: .Amount` has digits, `00`, delete, a key that finishes and three more that reach you as `.Word(0)` to `.Word(2)`, such as the most or half of it. `keypad.Amount` keeps the number. `kind: .Words` has up to eight phrases. `w.line.say` puts one into the line. Send it in the same step for players who want a phrase to go at once.
- `layout` is `keypad.QWERTY`, `QWERTZ`, `AZERTY`, `SPANISH`, `PORTUGUESE` or three rows of your own.
- Give `take` and `say` the same limit as `bytes` of the field. A longer line stops the page.
- Enter can be on its way twice before the game clears the line. Give each message a scene id of its own in `describe` if it must never be sent again. The page then drops what it still has for the old line, and the field closes.
- A letter counts when its finger leaves or the next one lands, so quick thumbs never swap letters. The key that sends waits until its own finger leaves, and a finger that slides off it sends nothing. A held letter shows its digit and accents, a held delete goes on, two taps lock shift, and a finger that slides along the space bar moves the place of the next letter.
- A recording holds the touches and types the same again. It contains what somebody wrote, as with text fields, also one saved with **V**.

## Let someone read the screen

The web player can put real controls over a canvas. Tab reaches them, a keyboard shows a focus ring and a finger still reaches the picture. On a Mac VoiceOver reads only the [text fields](#let-someone-type) of the native player, and the SDL players have no screen reader support.

Give the page room in `export.json`.

```json
"reader": { "entries": 100, "bytes": 4096 }
```

In your implementation of `rend.play.Game`, describe the current screen in reading order. Use the same `rend.Area` in stage pixels and the same UTF-8 `str` as in `draw`. Here the world remembers whether sound is on, whether that changed in the last tick and how many lives are left.

```blood
fn read(w: Self, mut page: rend.Reader) {
    page.add(rend.Control { id: 1, role: .Heading, area: rend.area(20, 10, 200, 24) }, "Café")
    page.add(rend.Control { id: 2, role: .Button, area: rend.area(20, 44, 96, 40), focus: true }, "Play")
    page.add(rend.Control { id: 3, role: .Toggle, area: rend.area(20, 92, 96, 40), pressed: w.sound_on }, "Sound")
    if w.changed { page.say(if w.sound_on { "Sound on" } else { "Sound off" }) }
    if w.lost_life && w.lives == 1 { page.urgent("Last life") }
}
```

- Keep a positive `id` for the same control, even when its name or place changes. Give a different control a new id. Put each area fully on the stage. Leave out what a dialog hides. If a later entry covers the middle of a control, that control cannot be pressed.
- When a control scrolls partly out of a [clip box](drawing.md#clip-to-a-box), give the reader just the visible part in stage pixels. Keep its id and full name. Make a tap in the middle of that part work. Leave it out when none shows.
- Use `.Heading` for a section and `.Text` for words to read. Neither takes a Tab stop. Use `.Button` for an action and `.Toggle` with `pressed` for a setting. Keep the toggle's name the same in both states. Set `disabled` on an unavailable control.
- Consecutive `.Tab` entries form a tab list. Consecutive `.Item` entries form a list of choices. A preceding heading names the list. Set `selected` on the current choice. Tab enters the set once. Arrows, Home and End move within it. Space or Enter makes the choice.
- Set `focus` on one enabled control to focus it when the screen opens. Change the `id` in `describe` for a new screen. Updating a name or a state keeps the reader's place.
- Escape from a control returns to the canvas. There, Escape and bound keys work as usual. Tab and Shift+Tab always move focus. A press on a control takes the same route as a tap in its middle, including `touch` and the fallback to `primary` and `point`. Make that tap work in `step` first. A recording keeps only the ordinary input.

Write the whole list each tick. The engine compares it with the last one. A new screen or a control with keyboard focus gets the latest list every picture. Otherwise the page gathers changes for up to a quarter of a second to keep a moving camera cheap. A press checks the current list first, so it follows a moving control and ignores one that has gone away.

Use `say` for a short message and `urgent` only when it needs to interrupt. Report an event only on the tick it happens. The page reads each tick once even when several run between pictures. Replays, demos and scripts make no game announcements. The page still announces how to take over a replay and when it pauses.

A name in a buffer of bytes needs no `str` of its own. `add_utf8`, `say_utf8` and `urgent_utf8` take a slice and allocate nothing. They fail with `std.Malformed` when it is not whole UTF-8, for example when a buffer ends inside a letter. Then the list stays as it was, and you choose what to say instead.

```blood
page.add_utf8(control, w.line[..w.used.to_u64()]) ?? page.add(control, "Unreadable line")
```

Each control and each announcement uses one entry. Allow 1 to 4,096 entries and 1 to 1,048,576 bytes for all their names and messages together. The list takes 12 bytes plus 28 per entry and the text, rounded up to whole words. Running out stops the page and names the limit to raise. Leave out `reader` to ship without the list or the web code. The default `read` says nothing.

**Try it on a phone.** Use [VoiceOver in Safari](https://support.apple.com/guide/iphone/use-voiceover-gestures-iph3e2e2281/ios) and [TalkBack in Chrome](https://support.google.com/accessibility/android/answer/6006598?hl=en). Swipe through the screen in both directions. Explore by touch with one finger, then rotate and try again. Check names, order, selected and disabled states, and the focus ring over each control. Double-tap away from the control and check it acts exactly once. Open a new screen, change a label and dismiss a dialog. Check where reading resumes. Listen for one polite message, an interruption for an urgent message and only the player’s own instructions on replay. Finally turn the reader off and tap the same places. The controls let touches through with `pointer-events: none`, which [some versions of VoiceOver have had trouble activating](https://webkit.org/blog/18661/webkit-features-for-safari-27-3/). The [Chromium test](../tests/pixels/reader.mjs) can check the accessibility tree and clicks, but only the phone can confirm speech and gestures.

## Add art and sound

A stage without pictures draws with shapes, as the Moth does. Paths start at the game's folder, or with `@examples/NAME/` at a neighbor's, so two games can share a file.

```json
"presentation": { "atlas": "assets/atlas.png", "background": "assets/coast.webp", "largeAtlas": true,
  "fragment": ["@engine/shaders/draw.frag", "road.frag"], "material": [0, 1, 1, 0] },
"sounds": { "table": "sound.json", "recordings": { "pass": "assets/pass.mp3" } },
"vibration": { "1": [20], "2": [80], "3": [25, 40, 25] },
"buttons": { "left": "←", "right": "→", "secondary": "Drift", "primary": "Boost" }
```

- **`presentation`** is [the same for every stage](games.md#add-a-game-or-another-presenter). `draw.frag` holds [the shared functions](../engine/shaders/draw.frag) for a material of your own, and [the plain one](../engine/shaders/plain.frag) shows how to use them.
- **`table`** is a JSON file with `cues`, a sound for each event id from 1 to 31, such as `{ "cues": { "1": { "tone": [587], "time": 0.3, "gain": 0.1 } } }`. A cue is one part or a list of parts. Each has a `tone`, a `noise` or a `sound`, and [the player](../platform/web/sound.mjs) explains the rest. [Lantern's table](../templates/lantern/sound.json) is a complete one. A mistake in it is named before anything is built. `recordings` names MP3 files. A cue with several takes, as in `{ "sound": ["hit-a", "hit-b"] }`, plays them in turn, so that quick repeats don't sound the same.
- For sounds that never stop, `table` can name a JavaScript module instead. It exports `cues`, the function `voice` and `reads` with the fields of `World` that `voice` needs.
- **`buttons`** labels the masks in `controls` on a touch screen.

Sounds from events, vibration, buttons and words over the picture exist in the web player only. `sounds`, `vibration` and `buttons` also work for a world of words, which reports events with `pub fn events(s: [u32]) -> rend.Events`. For sound in every player use `audio` with `art`, as in [a pixel game](pixels.md#choose-extra-features), and return the clips from `sound`. The website reads the art and sounds of Foxfire from these same files.

### Refresh a stage atlas

Foxfire reads `assets/atlas.png` from its game folder. To change it, run the Blood recipe from the repository root. `./rend art` prints a private folder under `.rend/art/` and leaves the game files untouched. The folder includes `inputs.json`, a list of the files the recipe read.

**Foxfire.** Start with the painted 1024 × 512 atlas and [342 × 190 bough](../examples/foxfire/assets/bough.png). The [recipe](../examples/foxfire/recipe/src/main.blood) uses the [painter](../examples/foxfire/art/painter/src) to replace the hanging branch and three crow poses, then stamps the capitals. It keeps the other sprites from the original atlas.

```sh
fox=$(./rend art foxfire)
ls "$fox"
```

Inspect `$fox/atlas.png`. To use it, copy it to `examples/foxfire/assets/atlas.png`. If the letter widths changed, replace the value of `FACE` in [Foxfire's scene](../examples/foxfire/src/scene.blood) with the expression in `$fox/letters.blood`.

### Ask for a picture

A typed game with [quads](drawing.md#load-pictures-during-play) can keep a few places for art it needs later. Use a web or [online](games.md#put-a-game-on-a-site) export, or export for macOS, Windows, Linux, iOS or Android. For a game with `pictures`, native exports select the SDL player automatically, including on Apple silicon. The separate Metal preview still lacks this feature.

```json
"pictures": { "places": 2, "files": ["art/wood.png", "art/bay.webp", "art/hill.png"] }
```

Keep two arrays in `World`, `want` and `ready`, each a `[u32; 2]` starting at zero. After every tick the player asks once per place. Places start at **0**. Files start at **1**. Keep returning the file as long as you need it. Zero gives the place up.

A recording keeps each file’s number in the list. Add new files at the end. Taking a file out of the middle changes the numbers after it and ends old recordings.

```blood
fn picture(w: Self, place: u32) -> u32 { w.want[place.to_u64()] }

fn loaded(mut w: Self, place: u32, file: u32) {
    w.ready[place.to_u64()] = file
}
```

While the player walks through the wood, ask for the bay in the other place. In `step`, clear the old answer whenever the request changes.

```blood
if w.want[1] != 2 {
    w.want[1] = 2
    w.ready[1] = 0
}
```

Draw the bay only when `w.ready[1] == 2`. With one permanent atlas page, choose `c.page(2)` for place 1. Always read the current world for this, even when blending with the last one. Choosing an empty place refuses the draw. For more places, you can keep the tick each was last used and replace the oldest one you no longer draw. [Walk](../tests/games/walk/src/walk.blood) visits six rooms with two places.

By default the browser fetches just the files you ask for. For a color picture the browser opens a bitmap. If only the page can open it, it hands the bitmap to the worker. The worker reads at most 1 MiB of color at a time. When the browser can copy a native frame directly into Blood memory, the worker checks the first pixel where alpha handling matters against the original bitmap. If the browser cannot supply a matching format, it reads strips through a canvas. [Blood](../platform/web/strip/src/strip.blood) premultiplies each strip and builds its three smaller levels. Starting on eight-row boundaries keeps all four levels identical to processing the whole image. At most two strips per picture can wait for upload. The game sees the new texture only after the final strip.

The browser sends strips of up to 64 KiB to the card. It stops after 256 KiB or 1.5 ms per frame across all places, so ask early. Until all of the pictures you first asked for are there, it takes up to 1 MiB or 4 ms. By default a 2048 × 2048 color picture holds 21.25 MiB on the card. Uploading it alone takes at least 22 frames at opening or 85 frames during play. A missing or damaged file leaves the place empty. The browser warns once per file and retries with growing pauses up to 30 seconds. Coming back to the page or going online retries at once. Keep a fallback in the atlas so the game can still play.

`./rend dev`, `./rend share` and an online export serve each file under a name that changes with its contents. Editing a picture in `dev` replaces it in place. An offline page carries all the files inside it, so they count toward `downloadLimit` even if the player never visits those places. Color downloads keep the original PNG or WebP. [Font-only pages](drawing.md#text) carry compressed alpha and use one texture level.

Native exports put each picture in a separate `game/pN.rpi` file. Rebuild the player and its pages together when moving to RPI2. Blood keeps the compressed color data from lossy WebP wherever a row fits the [streaming limits](engineering-plan.md#native-streaming-budgets). It preserves transparency losslessly. Other color pages ship as compressed strips of premultiplied pixels. The worker builds the three smaller levels on demand with the [same arithmetic](../tools/kiln/codec/src/levels.blood) as the web worker. Fonts keep one level of distance bytes.

By default one native worker reads only requested pages. It can queue two decoded strips by default. Smaller GPU-compressed strips share the same 512 KiB limit. The player uploads at most 256 KiB per frame and checks a 1.5 ms time budget between uploads. By default a 2048 × 2048 color page needs at least 85 frames, so request it before the room change. Changing the file cancels the old request. Without [mip-first loading](#show-a-coarse-picture-first), the player keeps the place blank until the final strip. Missing or damaged data stops the player with the file number. Check the package receipt. The decoder adds a fixed cost that can outweigh the savings on small pictures.

Only the arrival goes in the recording. A replay waits at that input if the picture is still on its way. A new headless run, including a bot or `./rend check`, spends one whole tick waiting. A request made after tick 10 arrives before step 12 if step 11 still wanted it. That gives a test time to draw the empty place or cancel the request. To drive a headless machine by hand, pass its `arrivals()` as the fourth argument of `tick` for new inputs. Replay the recorded batch unchanged.

#### Compress streamed textures

For a typed quad game, set `blocks` inside `pictures` in `export.json` to reduce upload traffic and texture storage. It is off by default.

```json
"pictures": { "places": 2, "files": ["bay.webp", "wood.png"], "blocks": true }
```

Both sides must be multiples of 32 so even the smallest level fits whole 4 × 4 blocks. Other sizes keep their ordinary path. The worker can encode a page as it arrives. The desktop SDL player uses BC3 with S3TC support. iPhone and Android prefer ASTC 4 × 4 when the driver advertises it and otherwise use ETC2 RGBA. WebGL 2 tries S3TC, ASTC, then ETC2. Unsupported drivers use RGBA8. WebGL retries a refused compressed upload before reporting arrival. Font pages use R8 and cannot enable blocks.

To move work to export time, try the following settings in a typed quad game. You can enable either option independently.

```json
{
  "presentation": { "atlas": "characters.png", "blocks": true },
  "pictures": { "places": 2, "files": ["bay.webp", "wood.png"], "blocks": true, "bake": "smaller" }
}
```

* **Permanent atlases.** With `presentation.blocks`, exports include compressed companions for aligned atlas pages. The original packet stays available for the CPU reference and fallback. This can increase download size. Sharp atlases have one level and filtered ones have four. The Mac export uses the portable SDL player. Live web preview keeps the original atlas so artwork can change during play.
* **Streamed pictures.** With `pictures.bake` set to `"smaller"`, Blood compares complete payloads for each page and keeps the smaller one. A PNG can shrink while a lossy WebP often stays in its ordinary format. Set `bake` to `true` to pre-encode every aligned page even when it costs more bytes. Omit it to encode at runtime with the smaller queue. Both baking modes require `pictures.blocks`.
* **Fallback.** Desktop and web exports bake BC3. iPhone and Android bake ASTC. Each baked stream ships once. If the driver lacks that format, Blood expands one record at a time to RGBA8. This retains the baked image's compression loss. On a mobile browser without S3TC, choose runtime blocks to use ASTC or ETC2 directly.
* **Timing.** A 2048 × 2048 page uses 5.3125 MiB in blocks across four levels. A runtime-only player needs at least 22 passes during play at 256 KiB per pass. With baking enabled, compressed uploads can use up to 1 MiB per pass in calls of at most 64 KiB. Allow time for decoding, frame pacing and other uploads. Request the next room while the current one is still visible.

Inspect edges and small text on the target hardware. Check the [measured costs](engineering-plan.md#gpu-texture-budgets) and compare actual exports. Selecting a smaller picture alone cannot guarantee a smaller package. Only the existing recorded arrival messages change the world.

#### Show a coarse picture first

Enable `mipFirst` on a game with baked color pages to display distant scenery while the remaining detail loads. Use `prefetch` when you can predict the order of rooms.

```json
{
  "pictures": {
    "places": 2,
    "files": ["harbor.webp", "forest.png", "tower.webp"],
    "blocks": true,
    "bake": "smaller",
    "mipFirst": true,
    "prefetch": [1, 2, 3]
  }
}
```

Blood compiles this order into a table of file numbers. The player predicts the harbor at startup. Asking for the harbor predicts the forest, and asking for the forest predicts the tower. List each file number at most once. With the default residency policy, omit `prefetch` to load only on demand. Speculation keeps at most one extra preview and never claims a place, creates a GPU texture or calls `loaded`. An online player can fetch that preview even if the player never enters the room.

Both sides must be multiples of 32 and the page must have at least 65,536 pixels. Smaller and unaligned pages load as before. The first complete mip is one eighth of each side. Use the original sprite coordinates throughout. The game receives its usual recorded arrival when this mip becomes usable. Further detail changes the picture without another message. A replay still waits for every recorded arrival and ignores unrequested predictions.

With `bake: true`, the player can show four successive levels. With `"smaller"`, a compact source may win. In that case it goes straight from the preview to full quality. The prefix adds bytes when the original source wins. Check [the measurements](engineering-plan.md#first-usable-texture) before choosing a mode. By default the player allocates space for all four levels on demand. Keep fine labels and small, tightly packed sprites on pages that stay legible at the lowest level, or leave this option off. Live web preview keeps the ordinary loading path for hot replacement.

#### Limit streamed texture memory

Add `"residencyMiB": 8` to the `pictures` object above to give streamed pages an 8 MiB target. Set a whole number from 1 through 512. This requires `mipFirst`. Omit the setting for the original four-level allocation. The setting applies to packaged quad games. Live web preview keeps its existing hot replacement path.

Blood starts each requested page at its coarsest usable mip, then adds detail across places in rounds. Earlier places get first choice within a round. Put critical pages first. The player can shrink the physical texture while keeping the original sprite coordinates. On a 2048 × 2048 BC3 page, retaining levels 1 through 3 costs 1.3125 MiB instead of 5.3125 MiB. A change of quality never calls `loaded` again.

The player also keeps the picture steady. A page that stays where it is waits 0.8 seconds before it sharpens. If that detail is soon taken away again, the next wait doubles, up to 6.4 seconds. While the player runs through rooms in under 0.2 seconds each, new pages stop at their coarse level until the run ends. A page that leaves can keep its texture while the target has room, so a look into the next room and back loads nothing. Memory pressure and new pages still take detail away at once.

The budget adapts to the display and pressure signals. Treat it as a target for [resident streamed texture data](engineering-plan.md#adaptive-texture-residency). Small and unaligned pictures must fit whole. Leave headroom for temporary replacements, permanent atlases, framebuffers and the driver. A web export can still fetch an entire detail file even if the GPU keeps only part of it.

The same setting enables [adaptive uploads](engineering-plan.md#adaptive-uploads). The player measures time spent submitting pixels and reduces the amount it sends when submissions are expensive or a frame is late. Compressed pages and RGBA fallbacks have separate limits. The player keeps the last complete level visible while finer detail arrives. Timing changes how quickly the picture sharpens. A replay still waits for the recorded arrival.

With this setting, the loader also learns repeated file transitions. It can predict one preview even without a `prefetch` list. A route supplies a starting guess and a fallback. On the web, the loader can prepare the first preview while the game module opens. The first memory plan can reuse or cancel that work. [Measure when the first pictures and their finer versions finish drawing](engineering-plan.md#time-to-both-opening-pictures). Pressure suppresses new predictions. The prediction history lives in the presenter and never enters a recording.

An offline page with this setting holds its files in the order of their use. The game, its atlas and the first predicted preview come first, and the player opens as soon as the browser has read them. The other pictures follow from the smallest to the largest, then the music. A visitor on a slow line can play while they arrive. Expect `loaded` for a large picture without a preview only when all of it is there. Draw something useful for an empty place. [This changes the first visit](engineering-plan.md#play-during-the-download) and not the size of the page.

#### Show the opening frame during shader compilation

Packaged quad games with `pictures.residencyMiB` can show their first picture while the graphics driver links the shader. Keep the opening list to at most eight opaque, axis-aligned `solid` rectangles if that suits the scene. Their visible edges must land on whole pixels at the actual display size. A single solid covering the stage works at any normal window size.

Blood checks the whole list before the player paints it. A fractional edge, sprite, text, clip, light or material sends the picture through the shader instead. Keep drawing the scene the game needs. There is no separate splash asset, extra simulation step or change to recorded input. The last presented picture stays visible while a replacement program is pending.

The portable SDL player queues presses until its first window swap. If Blood can paint the opening, the game clock can start while the shader compiles. If the first picture needs a shader, its compilation time stays out of the simulation.

Measure [the first picture and the first playable sprite](engineering-plan.md#asynchronous-shaders-and-the-opening-frame) separately. A driver can defer work until the first textured draw.

#### Choose which files to keep

For a changing set of pictures, put `pages: rend.Pictures = rend.Pictures {}` in `World` in place of your arrays. It manages all the places by default. To keep place 0 for the game and let it manage places 1 and 2, use `rend.Pictures { first: 1, count: 2 }` and handle place 0 yourself in both callbacks.

```blood
fn picture(w: Self, place: u32) -> u32 { w.pages.picture(place) }
fn loaded(mut w: Self, place: u32, file: u32) { w.pages.loaded(place, file) }
```

In `step`, count each use of a file on screen. You can count [letters](drawing.md#japanese-korean-and-chinese) with the same list. Choose once, after counting everything.

```blood
let need = rend.Needs {}
need.add(1)
if w.near_water != 0 { need.add(2) }
w.pages.choose(need, w.tick)
```

The files with the most uses win. On a tie the one that is already here stays, then one on its way, then the lower number. `short` counts how many different files did not fit this tick. If it stays above zero, give the game more places or show fewer files together. Each winner keeps its place, even on the way. A new one gets an empty place or replaces the file last needed longest ago. The world remembers `want`, `ready` and the `last` tick for each place.

To release idle pages under a byte budget, call `trim` immediately after `choose`. Give one cost per file in manifest order. For two 2048 × 2048 color pages and a 24 MiB budget, use

```blood
let charged = w.pages.trim(w.tick, 24u64 * 1024 * 1024, [22282240u32, 22282240])
```

Use the same table on every device so a replay makes the same choices. Budget for RGBA fallback with `width * height * 85 / 16` bytes across four levels. A font mask costs `width * height`. Pending requests count too. The oldest idle file goes first. All winners this tick stay, so `charged` can exceed the budget. In that case reduce the visible set or use smaller pictures. The charge covers only the places managed by this `Pictures` value.

In `draw`, choose a page only when ready. The page number already counts the permanent atlas pages.

```blood
if w.pages.page(2) is .Some(page) {
    c.page(page)
    c.sprite(bay, WATER, 0xffffffff)
}
```

### Feel a hit

`vibration` uses the same [events](../engine/src/events.blood) as sound. Either works alone. Above, event 1 taps, 2 hits harder and 3 taps twice with a gap of 40 ms. For each event you want to feel, give its id (1 to 31) a list of one, three or five whole numbers. Alternate pulses and gaps, each from 1 to 120 ms, at most 300 ms in all.

Level 7 gives the full pulse. Lower levels down to 0 shorten it on a phone and turn down the motors on a controller. Of all the named events since the last picture, the strongest wins, the first on a tie. The player leaves at least 150 ms quiet after the pattern. Pausing or leaving the page stops it at once. Demos, replays and scripts are quiet. So is a picture that reaches the limit of five ticks after a stall.

Use **H** unless the game binds it, or **Vibration** under **Settings** while the game waits for a press. A device without a motor has no such switch. The browser remembers your choice for this game when it can. With reduced motion the switch starts off. You can still turn it on if a tap helps you play.

Try Chrome on Android after a tap, or a standard controller with rumble. Only the controller you use should move. Safari on iPhone and Firefox on Android give no phone vibration. Always show what happened too.

### Let the music follow the game

In a typed world, add `music` beside `sounds` in `export.json`. Either can stand alone.

```json
"music": {
  "fade": 0.75,
  "tracks": [
    { "file": "assets/dusk.flac", "volume": 0.6, "loopStart": 4, "loopEnd": 36 },
    { "file": "assets/chase.mp3" }
  ]
}
```

Return a track number from the same `impl rend.play.Game for World` as `step`. For example, change the music halfway through the Moth's run.

```blood
fn music(w: Self) -> u32 {
    if w.outcome != 0 { return 0 }
    if w.tick < LONG / 2 { 1 } else { 2 }
}
```

Tracks count from 1. Zero asks for silence and is the default. The web player reads `rend_music` after each tick of live play. The world never hears whether anything played. Recordings contain no music choices. Replays, scripts, workers and `./rend check` play none. The Mac and SDL players have no music. The older `audio` clips work as before.

- Times are in seconds. The first track plays from the beginning to 36, then repeats from 4 to 36. Without loop points the whole track repeats. Cut the ends where the waves meet so the join sounds smooth.
- `volume` goes from 0 to 1 and defaults to 1. `fade` takes 0.01 to 60 seconds and defaults to 1. Going back during a fade brings the old track up again where it is.
- Press a key or tap to allow sound. A pause or a hidden page stops the music clock. Open **Settings** before the run or while paused to set the levels for music and event sounds. The browser remembers them for this game when storage is available. A game with `sounds` and `vibration` has the level for sounds there too.

### Show the settings from your own button

The page puts **Settings** into the top right corner while the game waits for a press. In a `continuous` game it stays there all the time. To draw the button yourself, add this next to `music` or `vibration`.

```json
"settings": "game"
```

Return `rend.pixels.SETTINGS` from `pointer`, or `pointer_on`, over your button. On a touch screen return 0 from `touch` there too, so that the finger counts as a click. The page then opens its panel for a press there and shows nothing otherwise. Play goes on behind it.

Install FFmpeg with libmp3lame on the computer that builds the page. Give it WAV, FLAC or MP3. Rend makes stereo MP3 pieces of up to four seconds at 160 kbit/s and 48 kHz. [Web Audio decodes whole files](https://developer.mozilla.org/en-US/docs/Web/API/BaseAudioContext/decodeAudioData), so the player can decode one piece ahead and [schedule the join on its clock](https://developer.mozilla.org/en-US/docs/Web/API/AudioBufferSourceNode/start). Each piece has a tenth of a second to spare at either end. The player skips the encoder delay and blends the join over five milliseconds. A [loop on a media element](https://html.spec.whatwg.org/multipage/media.html#attr-media-loop) seeks back and can leave a gap.

The offline page carries every piece. All of them count toward `downloadLimit`. Five minutes of music adds about 8.5 MB to the page. Raise the limit to fit the game and its tracks, up to 32 MiB. Pages from `./rend dev`, `./rend share` and [online exports](games.md#put-a-game-on-a-site) fetch pieces as needed. Give the next piece time to arrive. A slow connection can interrupt playback. A missing or unreadable track gives a warning in the browser console and the game keeps going. Refresh after editing music.

## Keep the world honest

- **Mark the world and every struct in it `@derive(Copy) @repr(C)`** and give each field a default. Use fixed-size arrays. There are no pointers, strings or `Vec`.
- **Assign everything in `reset`.** The world holds an earlier run or bytes nobody wrote. `w = World { seed }` covers every field.
- **Leave no gaps.** A lone `bool` before a `u32` leaves three bytes that belong to nobody, and hosts hash every byte. Store a flag as `u32`, or put four `bool` fields next to each other. The build names the field when it finds a gap or a value that `reset` left behind.
- **Change array elements in place.** Write `w.lights[i].y += 1` or pass `mut w.lights[i]`. Copying an element out, changing it and storing it back took nearly twice as long in Wasm. Reading a copy is fine.
- **Use whole numbers in the rules.** Drawing and bots may use floats.
- **Leave out what the rules never read.** Whether a bot plays, a pause and a color theme belong to the host. A squash, a tail that swings and the picture of a walk belong in [a pose](drawing.md#animation-that-no-recording-has), which no recording has. A setting that changes the rules arrives as `profile` in `reset`, up to the mask in `tape.profile`. Return its bits from `profile` too, since a recording and a save start from them. Profile 0 should be the normal game. If another one changes who wins, describe its bits under `odds`, or `./rend check` calls the game broken.

## What each function does

`reset`, `step`, `keep` and one of `draw` and `paint` are required. `keep` is always `{ to = from }`, since only your game knows that its world can be copied. A `step` after the end of a run should change nothing.

- **`fingers`** gives the [current touches](#follow-several-fingers) and releases before a tick.
- **`wheel`** gives the [scroll and pinch distances](#turn-the-mouse-wheel) before a tick.
- **`axes`** gives the [sticks and triggers of a controller](#steer-and-aim-with-a-controller) before a tick when they change.
- **`keyboard`** gives the [keys with a word of their own](#bind-more-keys-than-a-mask-holds) before a tick when one of them changes.
- **`resize`** gives the [stage size and safe area](#follow-the-screen) after reset and on each change.
- **`agent`** returns the keys a policy holds next. They go through `step` like a player's. It can read the world and write only its 32 `notes`. The host clears them when a run opens, and so a branch starts without the plans of its parent. A replay runs no bot, so a plan stored in the world would make it end differently. The first policy also plays the demo.
- **`observe`** writes the metrics in the order of `export.json` and returns their number.
- **`server`** is one line that every game with a `rend.Server` has. **`told`** hears that [a fact changed](#know-what-the-server-knows), first in the tick.
- **`receive`** takes [messages](#tell-what-happened) before a tick. **`send`** reports one request after it, in an older game.
- **`picture`** asks for [a picture](#ask-for-a-picture) after a tick. **`loaded`** hears when the place holds it.
- **`events`** reports the last tick. Keep what it needs in the world. A host reads them once per tick, however often it draws.
- **`fields`** lists [text fields](#let-someone-type) for the page. **`focused`** hears when somebody taps into one and **`typed`** receives the whole line, both before a tick.
- **`read`** gives the [screen reader](#let-someone-read-the-screen) controls, text and announcements.
- **`describe`** names the screen. A new `id` releases held keys and stops blending. `clock` moves with every tick of play and drives the shader's time. **While it stands still, a fast display shows only 60 pictures a second**, since a picture between two ticks needs `action` and a clock that grew by one. In a hit-stop, [give it a clock that goes on](drawing.md#swings-bounces-and-drawn-movements).
- **`touch`**, **`pad`** and **`pointer`** turn a place on the picture or a controller's button into keys. They get the `id` of the screen the player was looking at.
- **`layout`** gives them [a code for the picture](#move-a-button-within-one-screen) instead, for controls that move while the screen stays the same.
- **`profile`** returns the word to save for a project with just `save.mac` and `save.web`. The two games keep the best score in its low 20 bits and their setting above it.
- **`restore`**, **`snapshot`** and **`checkpoint`** support [larger saves](save-trial.md) with `save.words` and `save.schema`. A replay brings its own opening state.
- **`prepare`** and **`paint`** serve a project with `"renderer": "pixels"` or art of its own. `paint` fills one word per pixel.
- **`draw`** gets the current world, the one a tick earlier and how far between them the display is. It fills [a list of quads](drawing.md), which holds 1,024 unless `export.json` asks for more. The older `sprites` and `stage` renderers take [packets](games.md#add-a-game-or-another-presenter) and only what those can say.
- **`settle`**, **`animate`** and **`draw_posed`** serve a project with [`poses`](drawing.md#animation-that-no-recording-has): springs and drawn movements that the world does not know. `settle` puts them at rest, `animate` moves them after each tick and `draw_posed` takes the place of `draw`.

`tape.magic` has one name. When an edit should refuse older recordings, change it. Any change to the rules or the fields already makes them fail, since they end in another world.

## How a host calls it

Every game exports [the same functions](../tools/pixels/session.blood.in) with the same arguments, so [a player](pixels.md#how-a-player-calls-blood) cannot tell a typed world from a world of words. Two things differ for whoever writes a host.

- **The length of a world.** A struct counts as one element, so its length is 1 and not its number of words. Blood stops when it is larger. Generated headers call it `REND_WORLD_SPAN` and pages `span`. `rend_size` returns the bytes to reserve. Fill new memory with zeros before the first `rend_open`, since Blood stops at a `bool` that is neither 0 nor 1.
- **The history.** It holds the 32 words of a bot's notes. A demo and `rend_agent` use them, and `rend_open` clears them.

A typed run waits while flag 1024 is set and ends with flag 16384 for a win or 32768 for a loss. `rend_rest` holds it until the next press. `rend_events` writes the two words of [events](preview-protocol.md#events-and-seeds) of the last tick for a project with `sounds` or `vibration`. A script may leave out the earlier world and never waits, and neither does a recording or a demo. The build writes `world.json` beside the module with the size, the fields and a hash of the layout.

When you change the fields of a world, change `tape.magic` and give the reason an old recording no longer plays under `tape.retired`, as [Foxfire](../examples/foxfire/export.json) does.

### Pass messages with a tick

The [headless machine](../tools/pixels/machine.mjs) takes `tick(keys, x, y, batch, allow)`. A batch is a `Uint32Array` of consecutive messages, each a kind, a word count and that many words. For instance `new Uint32Array([16, 1, 5, 17, 0])` carries a 5 followed by an empty message. Omit the batch when there is none. On an interactive machine, pass `false` for `allow` to play recorded input. `request()` borrows the last request of `send` until the next tick. The machine never dispatches it. In [facts.mjs](../tools/pixels/facts.mjs), `factsBatch(world, { goods: rows })` returns the batch that makes these facts true, and `asked(world)` lists what the game asked for in the last tick.

The portable player and the native Mac player share [one interface in C](../platform/export/messages.h). It does what an adapter does in a page, and neither player runs a JavaScript adapter.

- Call `rend_on_send(state, callback)` before play. The callback borrows `(state, words, count)` for one call. A game that asks for something while nobody listens stops.
- `rend_deliver(state, kind, words, count)` copies the message. `rend_room(state)` says how many more fit before the next tick takes them. One too many stops the game.
- `rend_on_tick(state, callback)` calls its callback right before each tick of live play takes its messages, like `onTick`. A tick that ends a rest takes what waited and does not ask.
- `rend_on_rest(state, callback)` reports the same as `onRest`, also when the system suspends play. Its callback takes `(state, resting)`.
- For a `rend.Server` there are `rend_on_ask`, `rend_answer` and `rend_fact`, which do the same as `onAsk`, `answer` and `set`.

In the portable player, use the state from `SDL_AppInit` on the player thread. The Mac player has one session, ignores `state` and takes all of these on its main thread. There a call that breaks a rule ends the player with an alert. A recording that is full stops growing and play goes on. With 32 KiB of messages a second that takes about four minutes.

For a host calling Blood directly, let W be `messages.words` and Q be `messages.queue`. Give even a script the full history of `34 + W + Q * (2 + W)` words. Add 8 words for `screen`, `2 + fingers` for a finger list, 6 for `wheel`, 4 for `axes`, 3 for `keyboard` and `5 + ceil(typing.bytes / 4)` for `typing`. Take W and Q as zero without an adapter queue. For P picture places add `2 + 2 * P` words for the message and P more at the very end for the requests. With `poses` the session keeps `1 + 2 * poses` more behind the messages, and with `keyboard` 2 more after that, both before the part of `requests` and `facts`. The first 32 still belong to the bot. For `requests` and `facts` see [below](#compare-facts-with-a-world).

| Word | Contents |
| --- | --- |
| 32 | Used words of the incoming batch, including kinds and lengths |
| 33 | Words of the request |
| 34 | Room for W words of request |
| 34 + W | Room for the packed incoming batch |

Write the batch and its length before `rend_advance`. A waiting tick leaves it alone. On `RECORD`, remove the batch from your queue and append it to the recording if there is room. Blood clears word 32 on consumption. Dispatch a nonempty request once for each live tick with `RECORD`, even after the recording fills up. Clear the queue before dispatch so a reply can wait there.

For `typing`, send `[3, 3 + ceil(N / 4), id, state, N, ...text]` at most once per tick. Use state 0 for editing, 1 for finished and 2 for left. State 3 says that the field got the focus and has N = 0. Pack N bytes of UTF-8 low byte first with zero padding. A line has no CR or LF. Only the live page calls `rend_fields`, with one zeroed `rend.Form` kept between calls. It takes 12 bytes plus `304 + typing.bytes` per field, rounded up at the end to whole words.

For `screen`, send `[1, 6, width, height, top, right, bottom, left]` at most once per tick, anywhere in the batch. The session checks the whole batch and the point before calling the game. The size must fit the limits and leave at least one safe pixel. Only `resize` hears about this kind.

For `pictures`, read the last P words after each tick. The low 30 bits give the file number, bit 31 means it is pending and bit 30 marks the first tick of a request. Send `[4, 2 * N, place, file, …]` once for all N arrivals at a tick. Each pair must name a different place with that file pending. Never send an empty list or an arrival at open. The session checks the whole batch before calling `loaded` in order.

Before `rend_open`, put the first screen message alone in the inbox, or set the length to zero for the default. Record the same message with the first input. The session calls `resize` only once for that size. On the headless machine pass `tape.first` as the fourth argument to `reset` when replaying a recording.

#### Compare facts with a world

With `requests` or `facts`, the session has a part of its own at the end of the history, only followed by the picture places. With R requests, F facts, A words in all their rows, M rows in the longest list and H the next power of two, it takes `2 + R * (2 + W) + F + A + 3 * M + H` words. The message with the facts has its room in the batch, `1 + words` for a fact and `3 + rows * (1 + words) + rows / 2` for a list, rounded up, plus 2.

| Word | Contents |
| --- | --- |
| 0 | How often facts came into this world |
| 1 | Used words of the requests. 4294967295 says that there were too many and 4294967294 that one was too long, after the tick was refused |
| 2 | The requests in order: the length, with bit 31 for `latest`, the number, then the words |
| 2 + R * (2 + W) | For each fact 0, or one more than the rows it should have |
| after that | The rows it should have, as many as fit, one fact after the other |

Before a live tick write what each fact should be and call `rend_facts` with the world and the history. It adds one message to the batch, with kind 6, and returns its length. It is 0 when the world already holds everything. Then advance and record as usual. Call it only when a fact was set or when word 0 is not what you expect: one more after each message with facts, else the same. Any other number belongs to another world, so write every fact you know. After `rend_open` do that always. [server.blood](../engine/src/server.blood) describes the message.

For `rend_route` put the width and height of the last list in the high 16 bits of x and y respectively. The recording reserves bits for coordinates up to the project's maximum size.

For `fingers`, send `[2, count, ...points]` once on each change. Each point packs x in bits 0 to 11, y in 12 to 23, id in 24 to 27 and phase in 28 to 29 (0 landed, 1 down, 2 left, 3 canceled). Leave the top two bits clear. Include every previously down id exactly once and land any new id. A release frees its number for the next tick. Two fingers moving every tick cost 24 bytes a tick in the tail, about 4.94 MiB an hour.

For `wheel`, send `[5, 2, place, distance]` for one turn or `[5, 4, place, distance, place, distance]` for a scroll followed by a pinch. Pack x in bits 0 to 11, y in 12 to 23 and pinch in bit 24. Leave higher bits clear. Pack across in the low 16 bits and down in the high 16, both signed, from -32767 to 32767. At least one must be nonzero.

For `axes`, send `[8, 2, sticks, triggers]` when something changed. Pack left x, left y, right x and right y as signed bytes from -127 to 127, low byte first, then the left and right trigger from 0 to 127 in the low two bytes of the next word. Leave the rest clear. A host gets this message from the game itself: [axes.blood](../engine/src/axes.blood) says when to call `rend_axes_pad`, `rend_axes_take` and `rend_axes_heard`, which only such a game exports.

For `keyboard`, send `[9, 1, keys]` when a key changed, with the bits of the setting alone. A host gets this message from the game itself through `rend_keyboard`, which only such a game exports. [keyboard.blood](../engine/src/keyboard.blood) says what to keep for it. `rend_cancel` with the same words forgets the presses that no tick has heard.

With no messages the file stays unchanged. Otherwise bit 31 of the tick count marks a tail after the usual input runs. Each entry holds a zero-based tick, the batch length in words and the packed batch. List only occupied ticks, once each in increasing order. The last word counts all words of the tail except itself, at most 2,097,152 (8 MiB). All words are little endian. The file checksum covers the tail too. The final world hash still checks the result of playing it.
