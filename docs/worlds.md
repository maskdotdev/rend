# Make a game with a typed world

[Quickstart](../README.md) · [All games and commands](games.md) · [Pixel games](pixels.md) · [Drawing](drawing.md) · [The plan](frontier.md)

A game can keep its whole run in one Blood struct with names in place of numbered words. [The engine module](../engine/src/play.blood) defines the contract. [Driftline](../examples/driftline/src/road.blood) and [Foxfire](../examples/foxfire/src/trail.blood) use it. What a game remembers and how its picture is made are separate choices, so a typed world works with every [renderer](games.md#add-a-game-or-another-presenter), command and player. A project without `words` in its `export.json` has a typed world.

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

The Moth is a page of 26,656 bytes, 22.0 KB with gzip. The picture is drawn at the full resolution of the screen, whatever its size. [Draw with quads](drawing.md) has everything that `draw` can do, from a hundred thousand sprites to lights, particles and a camera that follows.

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

A condition compares fields with numbers or each other, or says that a field `changed`. `and` binds before `or`, and there are no parentheses. Long arrays show 16 entries and the text says how to see the rest. The recording is played to its end first, and one that ends in another world gets no answer.

For example, Driftline's `daring` bot wins 199 of the first 200 seeds. Why does it lose seed 73?

```sh
./rend playtest driftline --policy daring --seed 73 --save lost.drf
./rend inspect driftline lost.drf --when 'hearts changed'
./rend inspect driftline lost.drf --why --policy daring
```

The first question lists the crashes at moments 507, 1679, 1773 and 2576, and a heart won back at 859. The second plays on from earlier and earlier moments and prints this.

```text
Input 2575 lost it, 42.9 s, events 4. It changed
  tick 2575 -> 2576  outcome 0 -> 1  hearts 1 -> 0  distance 35251 -> 35263  hurt 0 -> 80 ...
The last input whose change wins is 2574, 42.9 s, 2 before the end.
Hold primary+left there and not secondary, and daring, playing on from there, won after 4414 inputs, ...
  ./rend fork driftline lost.drf --at 2574 --keys primary+left --policy daring
Without a change, daring wins from no moment tried back to 0, skipping up to 38 between two tries.
This is evidence from 359 tries with daring in 0.6 s, not proof. A better player might win from later.
```

Add `--save FILE` to that fork and `--against FILE` shows how the two runs part. When `pilot` drives on instead, the car is at `x` -2483 at moment 2576 instead of -2412, 4.4 pixels further left, and the crash becomes a close pass that scores. The bot leaves too little room when it pulls out of a slipstream with one heart left, 737 units before a checkpoint that would have given one back.

The fork is certain, since anyone can repeat it. That nothing later wins is only true of this policy and the moments it tried. The search tries each of the last 128 and then ever fewer. It stops after five seconds, or `--seconds N`, and says so.

**After an edit to the rules** an old recording ends in another world. `inspect` then names the kept build that still reproduces it. Pass that name to see the first field your edit changed.

```sh
./rend inspect driftline lost.drf --against fbbc006eabd5
```

`--rules NAME` answers the other questions under that build. Headless replay and inspection use the 12-character name printed by `inspect`. The native executable and the compiler's field layout stay together in `.rend/recorders/GAME`. A game update can add or move fields, so a comparison reads each build's own layout. Campaign workers for `playtest --against` and WebAssembly builds for pictures have their own names. An older WebAssembly build alone cannot supply a native inspection. For a picture from an older web build use its web name with `--rules` and explicit moments with `--at`. When none is left, check out the older rules. Games with a [world of words](pixels.md) have no names to show, so `inspect` refuses them. Use `./rend replay GAME FILE --at N` for their metrics.

A picture says more than fields. `./rend replay moth lost.moth --sheet lost.png` shows a whole run at once and `--when 'passed changed'` picks the moments. [Neither needs a browser](games.md#see-it-without-a-window).

## Practice a moment

Write what you would have done instead and try it from any input of a recording. `dodge.json` holds steps like those of `playtest --inputs`, such as `[{"keys": "ArrowLeft", "ticks": 20}, {"keys": "none", "ticks": 5}]`.

```sh
./rend replay moth lost.moth --at 200 --practice dodge.json --practice wait.json
./rend replay moth lost.moth --at 200 --practice dodge.json --policy dodger --save better.moth
```

The recording is verified to its end first. Every script then starts from the same world, just before input 200, and stops when the run is won or lost. With `--policy` a bot plays on after each script. The report has the outcome, metrics and hash of every try. `--save` keeps a single try as an ordinary recording. `fork` is shorter when one changed input is enough.

An agent can pass several `--practice` paths to compare scripts in one process. Read the JSON `tries` array in argument order. Each try restores the snapshot and starts with empty bot notes. The worker takes only a recording and script files. It has no access to a live session or its profile. Messages recorded with the first input arrive again. Later ones do not, except pictures, which arrive one tick after the request.

Pages and the Mac player do not offer this yet, so `--rematch` still refuses a typed game.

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

The page waits for 150 ms of quiet after a change to the visible window, browser bars, keyboard or safe area. It waits for fingers and mouse buttons to lift and the last tap to reach the game. While waiting to start, it can replace the opening picture. During a pause it holds the recorded size until play continues. Touch buttons sit over the bottom of a stage that fills the screen.

No server, adapter or `messages` setting is needed. The web player and `--screen` record the first size with input zero. With no size there, play starts at the project’s default. Each later change is recorded with the tick that used it. Replaying on a different screen keeps those sizes and fits the pictures as usual. The SDL and native Mac players start live play at the default size with clear edges. The Mac player still cannot run a game with its own `messages`. Device courses cannot carry messages yet.

A bot also gets the default size and clear edges. Choose another size in stage pixels to try both layouts. A saved recording needs no further options.

```sh
./rend playtest GAME --screen 390x844 --save phone
./rend playtest GAME --screen 1440x900 --trials 100
./rend check GAME --screen 390x844
./rend replay GAME phone --sheet phone.png
```

## Follow several fingers

Add `"fingers": 5` to `export.json`. Choose 1 to 10 for a typed world with any renderer. The web and SDL players follow real touches. A mouse never counts as a finger. The native Mac player replays recorded touches but sends none.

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

A wheel never presses a key. Turns while waiting, paused or hidden are forgotten. The web and SDL players record turns. The native Mac player replays them but sends none.

## Hear from a server

When a fact comes from outside the game, put it in a message. The player records the fact with the input that used it. Anyone can play the run again with the server gone.

Give `export.json` a limit in each direction and enough room for the messages that can arrive between two ticks.

```json
"messages": { "words": 8, "queue": 16, "adapter": "server.mjs", "continuous": true }
```

- **`words`** is the most unsigned 32-bit words in one message or one request, from 1 to 1,024. The kind and length of a message cost no room in this limit.
- **`queue`** is the most messages that may wait, from 1 to 64. A full queue stops the run with an error. Slow the sender or raise the limit.
- **`continuous`** starts the run at once. Losing focus releases the keys and play goes on. The game can use **Escape**. Leave it out for the usual wait for a press.
- **`adapter`** names a local web module in your game. Leave it out if the page needs no connection. Refresh the page after editing it.

Add either or both of these functions to `impl rend.play.Game for World`. Here a game asks for a wind speed every second and accepts a speed from 0 to 10.

```blood
fn receive(mut w: Self, kind: u32, words: [u32]) {
    if kind == 16 && words.len() == 1 && words[0] <= 10 { w.wind = words[0] }
}

fn send(w: Self, mut words: [u32]) -> u32 {
    if w.tick % 60 != 0 { return 0 }
    words[0] = w.tick
    1
}
```

Before `step`, the session checks the whole batch and calls `receive` once per message, in arrival order. Use kinds 16 through 4294967295. Zero is invalid and 1 through 15 are reserved for Rend. A message can be empty. **Check the exact length and every value before you use it.** Keep secrets and personal data out of messages. A recording contains every word you accepted, even one the game ignored.

After `step`, `send` writes one request and returns its length, or returns zero for none. Put everything it needs in the world. The live player passes that request to your adapter once, even when several ticks share a picture. A redraw sends nothing. A replay computes the same request and sends nothing.

Here is a `server.mjs` that answers on the same page. The reply reaches the next tick at the earliest.

```js
export function connect({ deliver, onSend, onRest }) {
  const speed = new Uint32Array(1)
  let paused
  onRest(resting => { paused = resting })
  onSend((words, count) => {
    if (count !== 1) throw Error("Expected a tick")
    if (paused) return
    speed[0] = (words[0] / 60) % 11
    deliver(16, speed)
  })
}
```

Register one `onSend` handler. Read only its first `count` words during the call. The player reuses the array. `deliver(kind, words)` copies a `Uint32Array` before returning. Keep connections, credentials and the wire format in your adapter. Start work inside `connect`. The module can load on a replay page but the player calls `connect` only for live play. A takeover connects at the end of the first tick the player plays, before handing over its request.

**Try an adapter at the address that a phone opens.** A page from another computer without https is no secure context. `crypto.randomUUID`, the clipboard, service workers and the wake lock are then missing, while everything works at `localhost`. `crypto.getRandomValues` and `WebSocket` are there in both.

`connect` also gets `room`. `room()` says how many more messages fit before the next tick takes them. A full queue stops the game, so a busy sender asks first and keeps the rest for later. On a fast display several pictures pass between two ticks.

`onRest` calls its handler at once with the current state, then at each change. It reports `true` when play stops and `false` when it resumes. Even a continuous game stops while the page is hidden, has lost its picture or is held for a playtest note or a preview command. A wait for a press, the end of a run or a failed page also stops play. Stop asking for updates during a rest. You can close the connection and ask for a fresh state on return.

A message delivered during a rest waits for the next tick of play. The queue keeps its order across a reload of the rules and even a restart. **Number your runs** so the game can ignore a reply meant for an earlier run. A full queue is still an error during a rest.

After an hour of ticks, 8 MiB of message history or a reload of the rules, the player can no longer save this recording. Play goes on. The game still receives every delivery and can still send a request each tick.

`./rend replay`, the saved replay page, `inspect` and `fork` all read messages. A fork keeps them through the input you change. With `--recorded` it keeps later messages too. A bot that plays on gets no more replies. The native Mac player and `./rend devices` refuse games with messages for now.

## Let someone type

**A password never belongs in a field. Sign in on the page before the game.** Recordings contain the text, including edits the player later erases. Keep private information out. A [playtest page](games.md#let-people-play) stops sending the run before its first text message. A recording saved with **V** still includes the text.

In `export.json`, give a typed world room for 1 to 64 fields and 1 to 4,096 UTF-8 bytes per line. Only the web player has fields. Headless play and replay work without a keyboard.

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
- Draw the whole line inside its rectangle every time, even while the player types. The page puts a transparent input over it. On focus the input paints its own opaque background, text and caret over the game. On blur it becomes transparent again. Use the same background and letter size in stage pixels in both places.
- Tapping the input opens the phone keyboard. Selection, paste and composition belong to the browser. Held game keys release on focus. Tab visits fields in order, then the [reader controls](#let-someone-read-the-screen). Play keeps its usual clock. While waiting for a press, the game gets the text when play resumes.
- Before `step`, `typed` gets the whole line as borrowed UTF-8 bytes. Copy what you need. The state is `.Editing` for changes, `.Finished` for Enter or `.Left` for Escape, Tab or a tap away. Composition waits for commitment. Edits to one line before a tick travel together as its latest value. Finishing or leaving ends that group. Up to 64 groups can wait, one delivered per tick.
- An unfocused input follows the world. During editing, an unchanged world leaves the player alone. A change after delivery replaces the line, unless a newer edit or composition is waiting. After Enter or leaving, the world has the last word. For example, clear a chat line in `.Finished`. See [Guestbook](../tests/games/guestbook/src/guestbook.blood).
- The page cuts at a whole Unicode character before it exceeds `typing.bytes`. A field can ask for a smaller limit with `bytes`. Blood checks the project limit and UTF-8 before changing the world. Check the field id and any smaller limit in `typed` too. Scripts and recordings never need to ask for the form.

## Let someone read the screen

The web player can put real controls over a canvas. Tab reaches them, a keyboard shows a focus ring and a finger still reaches the picture. The Mac and SDL players have no screen reader support.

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
- For sounds that never stop, `table` can name a JavaScript module instead. It exports `cues`, the function `voice` and `reads` with the fields of `World` that `voice` needs, as [Driftline's engine](../examples/driftline/sound.mjs) does.
- **`buttons`** labels the masks in `controls` on a touch screen.

Sounds from events, vibration, buttons and words over the picture exist in the web player only. `sounds`, `vibration` and `buttons` also work for a world of words, which reports events with `pub fn events(s: [u32]) -> rend.Events`. For sound in every player use `audio` with `art`, as in [a pixel game](pixels.md#choose-extra-features), and return the clips from `sound`. The website reads the art and sounds of its two games from these same files.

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

Native exports put each picture in a separate `game/pN.rpi` file. Rebuild the player and its pages together when moving to RPI2. Blood keeps the compressed color data from lossy WebP wherever a row fits the [streaming limits](engineering-plan.md#native-streaming-budgets). It preserves transparency losslessly. Other color pages ship as compressed strips of premultiplied pixels. The worker builds the three smaller levels on demand with the [same arithmetic](../tools/export/projects/src/packet_levels.blood) as the web worker. Fonts keep one level of distance bytes.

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

The budget adapts to the display and pressure signals. Treat it as a target for [resident streamed texture data](engineering-plan.md#adaptive-texture-residency). Small and unaligned pictures must fit whole. Leave headroom for temporary replacements, permanent atlases, framebuffers and the driver. A web export can still fetch an entire detail file even if the GPU keeps only part of it.

The same setting enables [adaptive uploads](engineering-plan.md#adaptive-uploads). The player measures time spent submitting pixels and reduces the amount it sends when submissions are expensive or a frame is late. Compressed pages and RGBA fallbacks have separate limits. The player keeps the last complete level visible while finer detail arrives. Timing changes how quickly the picture sharpens. A replay still waits for the recorded arrival.

With this setting, the loader also learns repeated file transitions. It can predict one preview even without a `prefetch` list. A route supplies a starting guess and a fallback. On the web, the loader can prepare the first preview while the game module opens. The first memory plan can reuse or cancel that work. [Measure when the first pictures and their finer versions finish drawing](engineering-plan.md#time-to-both-opening-pictures). Pressure suppresses new predictions. The prediction history lives in the presenter and never enters a recording.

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
- **Leave out what the rules never read.** Whether a bot plays, a pause and a color theme belong to the host. A setting that changes the rules arrives as `profile` in `reset`, up to the mask in `tape.profile`. Return its bits from `profile` too, since a recording and a save start from them. Profile 0 should be the normal game. If another one changes who wins, describe its bits under `odds`, or `./rend check` calls the game broken.

## What each function does

`reset`, `step`, `keep` and one of `draw` and `paint` are required. `keep` is always `{ to = from }`, since only your game knows that its world can be copied. A `step` after the end of a run should change nothing.

- **`fingers`** gives the [current touches](#follow-several-fingers) and releases before a tick.
- **`wheel`** gives the [scroll and pinch distances](#turn-the-mouse-wheel) before a tick.
- **`resize`** gives the [stage size and safe area](#follow-the-screen) after reset and on each change.
- **`agent`** returns the keys a policy holds next. They go through `step` like a player's. It can read the world and write only its 32 `notes`. The host clears them when a run opens, and so a branch starts without the plans of its parent. A replay runs no bot, so a plan stored in the world would make it end differently. The first policy also plays the demo.
- **`observe`** writes the metrics in the order of `export.json` and returns their number.
- **`receive`** and **`send`** take [messages](#hear-from-a-server) before a tick and report a request after it.
- **`picture`** asks for [a picture](#ask-for-a-picture) after a tick. **`loaded`** hears when the place holds it.
- **`events`** reports the last tick. Keep what it needs in the world. A host reads them once per tick, however often it draws.
- **`fields`** lists [text fields](#let-someone-type) for the page. **`typed`** receives the whole line before a tick.
- **`read`** gives the [screen reader](#let-someone-read-the-screen) controls, text and announcements.
- **`describe`** names the screen. A new `id` releases held keys and stops blending. `clock` moves with every tick of play and drives the shader's time. **While it stands still, a fast display shows only 60 pictures a second**, since a picture between two ticks needs `action` and a clock that grew by one.
- **`touch`**, **`pad`** and **`pointer`** turn a place on the picture or a controller's button into keys. They get the `id` of the screen the player was looking at.
- **`profile`** returns the word to save, for a project with `save`. The two games keep the best score in its low 20 bits and their setting above it.
- **`prepare`** and **`paint`** serve a project with `"renderer": "pixels"` or art of its own. `paint` fills one word per pixel.
- **`draw`** gets the current world, the one a tick earlier and how far between them the display is. It fills [a list of quads](drawing.md), which holds 1,024 unless `export.json` asks for more. The older `sprites` and `stage` renderers take [packets](games.md#add-a-game-or-another-presenter) and only what those can say.

`tape.magic` has one name. When an edit should refuse older recordings, change it. Any change to the rules or the fields already makes them fail, since they end in another world.

## How a host calls it

Every game exports [the same functions](../tools/pixels/session.blood.in) with the same arguments, so [a player](pixels.md#how-a-player-calls-blood) cannot tell a typed world from a world of words. Two things differ for whoever writes a host.

- **The length of a world.** A struct counts as one element, so its length is 1 and not its number of words. Blood stops when it is larger. Generated headers call it `REND_WORLD_SPAN` and pages `span`. `rend_size` returns the bytes to reserve. Fill new memory with zeros before the first `rend_open`, since Blood stops at a `bool` that is neither 0 nor 1.
- **The history.** It holds the 32 words of a bot's notes. A demo and `rend_agent` use them, and `rend_open` clears them.

A typed run waits while flag 1024 is set and ends with flag 16384 for a win or 32768 for a loss. `rend_rest` holds it until the next press. `rend_events` writes the two words of [events](preview-protocol.md#events-and-seeds) of the last tick for a project with `sounds` or `vibration`. A script may leave out the earlier world and never waits, and neither does a recording or a demo. The build writes `world.json` beside the module with the size, the fields and a hash of the layout.

When you change the fields of a world, change `tape.magic` and give the reason an old recording no longer plays under `tape.retired`, as [Driftline](../examples/driftline/export.json) does.

### Pass messages with a tick

The [headless machine](../tools/pixels/machine.mjs) takes `tick(keys, x, y, batch, allow)`. A batch is a `Uint32Array` of consecutive messages, each a kind, a word count and that many words. For instance `new Uint32Array([16, 1, 5, 17, 0])` carries a 5 followed by an empty message. Omit the batch when there is none. On an interactive machine, pass `false` for `allow` to play recorded input. `request()` borrows the last request until the next tick. The machine never dispatches it.

In the [portable player](../platform/export/messages.h), use the state from `SDL_AppInit` on the player thread. Call `rend_on_send(state, callback)` before play. The callback borrows `(state, words, count)` for one call. `rend_deliver(state, kind, words, count)` copies the message and returns false on an error that stops play. Call `rend_on_rest(state, callback)` for the same reports as `onRest`, including when SDL suspends play. Its callback takes `(state, resting)`. The portable player runs no JavaScript adapter.

For a host calling Blood directly, let W be `messages.words` and Q be `messages.queue`. Give even a script the full history of `34 + W + Q * (2 + W)` words. Add 8 words for `screen`, `2 + fingers` for a finger list, 6 for `wheel` and `5 + ceil(typing.bytes / 4)` for `typing`. Take W and Q as zero without an adapter queue. For P picture places add `2 + 2 * P` words for the message and P more at the very end for the requests. The first 32 still belong to the bot.

| Word | Contents |
| --- | --- |
| 32 | Used words of the incoming batch, including kinds and lengths |
| 33 | Words of the request |
| 34 | Room for W words of request |
| 34 + W | Room for the packed incoming batch |

Write the batch and its length before `rend_advance`. A waiting tick leaves it alone. On `RECORD`, remove the batch from your queue and append it to the recording if there is room. Blood clears word 32 on consumption. Dispatch a nonempty request once for each live tick with `RECORD`, even after the recording fills up. Clear the queue before dispatch so a reply can wait there.

For `typing`, send `[3, 3 + ceil(N / 4), id, state, N, ...text]` at most once per tick. Use state 0 for editing, 1 for finished and 2 for left. Pack N bytes of UTF-8 low byte first with zero padding. A line has no CR or LF. Only the live page calls `rend_fields`, with one zeroed `rend.Form` kept between calls. It takes 12 bytes plus `304 + typing.bytes` per field, rounded up at the end to whole words.

For `screen`, send `[1, 6, width, height, top, right, bottom, left]` at most once per tick, anywhere in the batch. The session checks the whole batch and the point before calling the game. The size must fit the limits and leave at least one safe pixel. Only `resize` hears about this kind.

For `pictures`, read the last P words after each tick. The low 30 bits give the file number, bit 31 means it is pending and bit 30 marks the first tick of a request. Send `[4, 2 * N, place, file, …]` once for all N arrivals at a tick. Each pair must name a different place with that file pending. Never send an empty list or an arrival at open. The session checks the whole batch before calling `loaded` in order.

Before `rend_open`, put the first screen message alone in the inbox, or set the length to zero for the default. Record the same message with the first input. The session calls `resize` only once for that size. On the headless machine pass `tape.first` as the fourth argument to `reset` when replaying a recording.

For `rend_route` put the width and height of the last list in the high 16 bits of x and y respectively. The recording reserves bits for coordinates up to the project's maximum size.

For `fingers`, send `[2, count, ...points]` once on each change. Each point packs x in bits 0 to 11, y in 12 to 23, id in 24 to 27 and phase in 28 to 29 (0 landed, 1 down, 2 left, 3 canceled). Leave the top two bits clear. Include every previously down id exactly once and land any new id. A release frees its number for the next tick. Two fingers moving every tick cost 24 bytes a tick in the tail, about 4.94 MiB an hour.

For `wheel`, send `[5, 2, place, distance]` for one turn or `[5, 4, place, distance, place, distance]` for a scroll followed by a pinch. Pack x in bits 0 to 11, y in 12 to 23 and pinch in bit 24. Leave higher bits clear. Pack across in the low 16 bits and down in the high 16, both signed, from -32767 to 32767. At least one must be nonzero.

With no messages the file stays unchanged. Otherwise bit 31 of the tick count marks a tail after the usual input runs. Each entry holds a zero-based tick, the batch length in words and the packed batch. List only occupied ticks, once each in increasing order. The last word counts all words of the tail except itself, at most 2,097,152 (8 MiB). All words are little endian. The file checksum covers the tail too. The final world hash still checks the result of playing it.
