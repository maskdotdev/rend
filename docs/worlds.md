# Make a game with a typed world

[Quickstart](../README.md) · [Pixel games](pixels.md) · [Frame format](preview-protocol.md) · [The plan](frontier.md)

A game on this contract keeps its whole run in one Blood struct and draws by returning a list of packets. [The engine module](../engine/src/play.blood) defines it. [Driftline](../examples/driftline/src/world.blood) and [Foxfire](../examples/foxfire/src/world.blood) use it. They play in the terminal and in a browser with WebGL 2, from one offline HTML file. There is no Mac or mobile player yet, so `--target macos` and every other native target refuse.

## Write the four files

Moth is complete. Lights fall and a moth dodges them for thirty seconds. Put the files in `examples/moth/`. The folder, the package and the namespace share the name. The project's check builds and plays this exact text.

`package.blood`

```blood
Package { name: "moth", caps: [], deps: [Dep { name: "rend" }] }
```

`export.json`

```json
{
  "renderer": "stage",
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

The Moth is a page of 27,730 bytes, 22.6 KB with gzip. About 15 KB of that is the compressed player and 8 KB the game with its shaders.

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
./rend playtest driftline --policy daring --seed 73 --save lost.dft
./rend inspect driftline lost.dft --when 'hearts changed'
./rend inspect driftline lost.dft --why --policy daring
```

The first question lists the crashes at moments 507, 1679, 1773 and 2576, and a heart won back at 859. The second plays on from earlier and earlier moments and prints this.

```text
Input 2575 lost it, 42.9 s, events 4. It changed
  tick 2575 -> 2576  outcome 0 -> 1  hearts 1 -> 0  distance 35251 -> 35263  hurt 0 -> 80 ...
The last input whose change wins is 2574, 42.9 s, 2 before the end.
Hold secondary+left there and not primary, and daring, playing on from there, won after 4414 inputs, ...
  ./rend fork driftline lost.dft --at 2574 --keys secondary+left --policy daring
Without a change, daring wins from no moment tried back to 0, skipping up to 38 between two tries.
This is evidence from 359 tries with daring in 0.6 s, not proof. A better player might win from later.
```

Add `--save FILE` to that fork and `--against FILE` shows how the two runs part. When `chauffeur` drives on instead, the car is at `x` -2483 at moment 2576 instead of -2412, 4.4 pixels further left, and the crash becomes a close pass that scores. The bot leaves too little room when it pulls out of a slipstream with one heart left, 737 units before a checkpoint that would have given one back.

The fork is certain, since anyone can repeat it. That nothing later wins is only true of this policy and the moments it tried. The search tries each of the last 128 and then ever fewer. It stops after five seconds, or `--seconds N`, and says so.

**After an edit to the rules** an old recording ends in another world. `inspect` then names the kept build that still reproduces it. Pass that name to see the first field your edit changed.

```sh
./rend inspect driftline lost.dft --against fbbc006eabd5
```

`--rules NAME` answers the other questions under that build. Builds stay in `.rend/pixels/GAME/web` until you delete them, and have other names than the workers of `playtest --against`. When none is left, check out the older rules. Games with a [world of words](pixels.md) have no names to show, so `inspect` refuses them. Use `./rend replay GAME FILE --at N` for their metrics.

## Play in a browser

A run waits. The first press starts it and also reaches the game. **Escape**, a lost focus or a lost picture pauses, and any new press goes on. After the end, a press starts another run once half a second has passed. The waiting is not recorded, so **V** saves a tape that the terminal replays to the same world. **M** mutes and **F** toggles full screen, unless the game binds them.

On a touch screen, every control with a `buttons` label gets a button. Directions sit under the left thumb and actions under the right, below the picture on a phone held upright and beside it otherwise. Without `buttons`, the page labels the masks in `controls` itself. A finger or a mouse on the picture works too. The two sides steer when a game only goes left and right. Without any direction, the left third is `secondary` and the rest `primary`. A game can answer for itself with `touch`, `pad` and `pointer`. A standard controller has `primary` on its lowest face button, `secondary` on the right one and the directions on the pad and the left stick.

While `./rend dev` runs, saved rules, shaders and pictures reach the open run. The page keeps the old game and prints why when new rules trap or refuse the run, a shader doesn't compile or the settings changed. It also refuses any change to the fields of `World`, even one that keeps the size, because old bytes would be read as other fields. Refresh the page for those. Edited sounds need a refresh too.

A replay page plays the recording and stops at the end if the final world differs. Press any control to take over. The [evidence command](pixels.md#compare-the-players) compares the world and the packets with a headless run at eight points and keeps a screenshot of each. Add `--browser chromium` to use one browser.

## Add art and sound

A game without `art` draws with shapes. Paths start at the game's folder and may lead to a neighbor's, so two games can share a file.

```json
"art": { "atlas": "assets/atlas.png", "backdrop": "assets/coast.webp", "material": "road.frag" },
"sounds": { "table": "sound.mjs", "recordings": { "pass": "assets/pass.mp3" } },
"buttons": { "left": "←", "right": "→", "primary": "Drift", "secondary": "Boost" }
```

- **`atlas`** is a PNG of at most 2048 × 2048 for `sprite`. **`backdrop`** is a PNG or WebP for `backdrop`.
- **`material`** is a fragment shader with `main`. It follows [the shared functions](../engine/shaders/draw.frag), and [the plain one](../engine/shaders/plain.frag) shows how to use them.
- **`table`** is a module that exports `cues`, a sound for each event id. [The player](../platform/web/sound.mjs) explains the parts. It can also export `voice` for sounds that never stop, and `reads` with the fields of `World` that `voice` needs. [Driftline's engine](../examples/driftline/sound.mjs) does both. `recordings` names MP3 files.
- **`downloadLimit`** is 1,000,000 bytes unless you set it. The two games allow 1.5 MiB.

The website reads the same files.

## Keep the world honest

- **Mark the world and every struct in it `@derive(Copy) @repr(C)`** and give each field a default. Use fixed-size arrays. There are no pointers, strings or `Vec`.
- **Assign everything in `reset`.** The world holds an earlier run or bytes nobody wrote. `w = World { seed }` covers every field.
- **Leave no gaps.** A lone `bool` before a `u32` leaves three bytes that belong to nobody, and hosts hash every byte. Store a flag as `u32`, or put four `bool` fields next to each other. The build names the field when it finds a gap or a value that `reset` left behind.
- **Change array elements in place.** Write `w.lights[i].y += 1` or pass `mut w.lights[i]`. Copying an element out, changing it and storing it back took nearly twice as long in Wasm. Reading a copy is fine.
- **Use whole numbers in the rules.** Drawing and bots may use floats.
- **Leave out what the rules never read.** Whether a bot plays, a pause and a color theme belong to the host. A setting that changes the rules arrives as `profile` in `reset`, up to the mask in `tape.profile`. Profile 0 should be the normal game. If another one changes who wins, describe its bits under `odds`, or `./rend check` calls the game broken.

## What each function does

`reset`, `step`, `draw` and `keep` are required. `keep` is always `{ to = from }`, since only your game knows that its world can be copied. A `step` after the end of a run should change nothing.

- **`agent`** returns the keys a policy holds next. They go through `step` like a player's. It can read the world and write only its 32 `notes`. The host clears them when a run opens, and so a branch starts without the plans of its parent. A replay runs no bot, so a plan stored in the world would make it end differently.
- **`observe`** writes the metrics in the order of `export.json` and returns their number.
- **`events`** reports the last tick. Keep what it needs in the world. A host reads them once per tick, however often it draws.
- **`describe`** names the screen. A new `id` releases held keys and stops blending. `clock` moves with every tick of play and drives the shader's time.
- **`touch`**, **`pad`** and **`pointer`** turn a place on the picture or a controller's button into keys. They get the `id` of the screen the player was looking at.
- **`draw`** gets the current world, the one a tick earlier and how far between them the display is. [The canvas](../engine/src/canvas.blood) holds up to 1,024 packets.

`tape.magic` has one name. When an edit should refuse older recordings, change it. Any change to the rules or the fields already makes them fail, since they end in another world.

## How a host calls it

[The session](../tools/pixels/play.blood.in) exports the names of a [pixel game](pixels.md#how-a-player-calls-blood) with the same flags. A world is passed as an array of one, so the count is 1 and not its size. `rend_size` returns the bytes to reserve. Fill new memory with zeros before the first `rend_open`, since Blood stops at a `bool` that is neither 0 nor 1.

| Call | Arguments in order |
| --- | --- |
| `rend_open` | Seed, profile, rules version 1, access, then world, earlier world, output. |
| `rend_advance` | Keys, x, y, source, then world, earlier world, output. |
| `rend_draw` | World, earlier world, blend, a frame of 12,328 words, output. |
| `rend_agent` | World, policy, 32 words of notes. |
| `rend_rest` | Output. Holds the run until the next press. |
| `rend_route` | Token of the picture, kind of device, x, y. |

Output word 2 is the outcome. Words 3 and 4 hold the events of the tick, [packed](preview-protocol.md#events-and-seeds) as in a frame. The frame has the layout of `rend_frame`, with zeros for the checkpoint and the events. A script may leave out the earlier world and never waits, and neither does a recording. The build writes `world.json` beside the module with the size, the fields and a hash of the layout.
