# Preview contract

> The frame contract still applies to Fractara. The Wispwake and Driftline examples document older modules. See [the session guide](games.md) for current games.

The development host owns the clock, device input, GL resources and active revision. Blood owns the game, UI, hit testing, effects, draw order and save format. Wispwake uses a fixed 960 × 540 stage. [Fractara](milestone-3.md) switches between landscape and portrait. Fit the stage inside the window preserving aspect ratio, black bars outside. Top left is (0, 0). In Wispwake the pixel art background covers the entire stage. The two targets are luminous hovering fox spirits above the lake, teal on the left, coral on the right. Activate them in the five-colour order shown above them. Play with a touch, a pointer, or two keys. Keep all instructions and UI inside the scene.

## Module

Build `fractara.frame` with Blood 0.0.26 as a native cdylib or a no-import wasm32 cdylib. The exported function is `uint32_t rend_frame(const uint32_t *input, size_t input_len, uint32_t *output, size_t output_len)`. Lengths count little-endian 32-bit words. Use separate arrays. No retained pointers. The native ABI uses the Blood thread and trap API. Web hosts use the exported Blood allocator once per instance. Only status 1 means success. Code 0 is a trap, 2 a bad buffer or ABI, 3 an incompatible state requiring a restart, 4 an invalid checkpoint, 5 stale input and 6 an invalid request. Check every frame before replacing anything.

Input has exactly 40 words. Its first eight are ABI 2, ticks to advance (0–8 at 60 Hz), operation, x, y, pointer, expected tick (0xffffffff for unrestricted), paused (0 or 1). Operations are 0 render or advance, 1 down, 2 up, 3 cancel, 4 new game, 5 toggle help, 6 suspend, 7 resume. Pointer is positive for contacts. Offstage coordinates may be 0xffffffff. The expected tick is compared with the state before advance. While paused, an explicit step advances the requested 1 to 8 ticks. Pausing is a host function. A render with no input and zero ticks must leave the supplied state unchanged. A newly loaded module must validate and render the old state exactly before being allowed to play.

The remaining 32 words are the previous checkpoint. All zeros requests a new game. For Wispwake, checkpoint word 0 is schema 1, 1 tick, 2 score, 3 streak, 4 held control, 5 held pointer, 6 help open (0 or 1), 7 completed rounds, 8 progress (0–4), 9 next target (1 or 2), 10 suspended (0 or 1). The remaining fields belong to the game. Hosts pass them back verbatim. A host must never invent game results.

Output has exactly 12,328 words. Words 0–31 are the new checkpoint. Word 32 counts draw packets (1–1024), 33 is the activated control, 34 the game command (0, 1 or 2 in Wispwake), 35 requests a pause toggle (0 or 1). Wispwake leaves 36–39 zero. Packets start at word 40. A packet has twelve unsigned words in order. Kind, destination x + 4096, y + 4096, width, height, source x, y, width, height, color 0xRRGGBBAA, effect, extra. Destination values are logical pixels, sizes 1–4096, biased positions 0–8191. Atlas coordinates are top left pixel units in a 1024 × 512 PNG. A game that only the browser plays can use up to 2048 × 2048 with `largeAtlas` in [createRenderer](../platform/web/renderer.mjs) and [createGame](../platform/web/game.mjs). Non-atlas source coordinates are zero. Kind 0 is a solid rectangle, 1 an atlas sprite, 2 the lake background, 3 a soft radial glow, 4 a ring, 5 a filled ellipse. Effect and extra range from 0 to 1000. On sprites, effect is a flash strength and extra is an outline strength. On a ring, effect is the thickness in thousandths of radius. Background water begins at normalized y 0.58. Other unused parameters are zero.

## Fractara checkpoint and requests

Schema 3 shares the buffer sizes and call signature. [The game](../examples/fractara/src/frame.blood) validates the entire checkpoint. Hosts read header words 36 and 37 for the presented stage size and pass it to the shader as `uniform vec2 uStage`. Words 35, 38 and 39 stay zero. The landscape stage is 960 × 540 and the portrait stage is 390 × 844. Hit testing uses the last presented viewport. Turning the stage cancels any held press.

| Words | Fields in order |
| --- | --- |
| 0–5 | schema, tick, Motes in bag, Motes on ground, held control, held pointer |
| 6–11 | open panel, selected handle, pending command, requested handle, suspended, connection status |
| 12–18 | mob handle, loot handle, mob HP, max mob HP, stun ticks left, hero HP, max hero HP |
| 19–25 | Bolas, gold, request serial, last fact receipt, hero handle, hero level, mob level |
| 26–31 | feedback, feedback age, hunt phase, error code, distance in meters, portrait flag |

Header word 34 mirrors the pending command. Only a new serial with a pending request causes a send. An animation or compatible reload showing the same pending state cannot send twice. The driver resolves the hero, mob and drop handles within one client. Only the adapter deals with the full gateway identifiers.

| Operation | Meaning |
| --- | --- |
| 4 | Request a fresh disposable world. Keep the request serial and tick. |
| 8 | Deliver a server fact. The x word is `receipt * 256 + tag`. The y and pointer words carry the value and auxiliary value. |
| 9 | Choose the layout from the width and height in x and y. |
| 10 | Send a key code in x. The game chooses the action. |

Request codes 1–5 mean throw, attack, pickup, reconnect and reset. The [fixture adapter](../examples/fractara/server/src/encounter.blood) translates a real gateway snapshot into numbered facts. Tags 1–7 provide a fresh state, the hero, life, inventory, mob, health and readiness. Tags 8–13 cover stun, drop, bag total, disconnect, rejection and connection in progress. Ignore older and duplicate receipts. Bag and ground values replace earlier totals. The driver turns the gateway's stun deadline into remaining ticks at delivery. Blood never reads the wall clock.

In [duo mode](milestone-4.md), hero handles 4 and 5 mean Rowan and Briar together, 6 and 7 mean the same heroes waiting for their partner. Tag 14 reports the partner's drop (1) or pickup (2). The partner's item identifier and quantity stay private. The two clients keep separate receipt and request counters. A shared reset advances the world even if only one player asked for it.

## Events and seeds

Schema 4 is schema 3 with events. Header words 38 and 39 hold up to eight of them, one per byte from the lowest, as `id * 8 + level`. Ids are 1 to 31, levels 0 to 7, no id repeats and the first zero byte ends the list. They describe what happened during this call, so a render with no ticks and no operation has none. They are not in the checkpoint, and restoring one repeats nothing. A game calls [`Events.emit`](../engine/src/events.blood). A web host calls `readEvents` in [the adapter](../platform/web/game.mjs) and decides how each id sounds. A schema 4 backdrop may also set effect and extra for the game's own backdrop material. Only the web host accepts schema 4. The desktop, mobile and Windows players refuse it.

[Turntable](../engine/src/turntable.blood) draws a solid thing that was painted from many angles, without 3D in the game. `Pose.of` finds the paintings around an angle, and `Canvas.turned` draws the nearer one stretched to the size between them. [The archived Driftline recipe](https://github.com/maskdotdev/rend/tree/78d04ad1/examples/driftline/recipe/src) shows how to render, pack and place such a set.

[Chance](../engine/src/chance.blood) has no state of its own. `roll`, `below` and `deal` derive every value from a seed and an index, so a checkpoint and a recording need only the seed. The two stage games on the site keep it in [their World](worlds.md).

## Renderer

Use one ordered instanced triangle strip with 4 vertices per instance. Wispwake uses `engine/shaders/stage.vert` and `stage.frag`. Fractara uses its own pair under `examples/fractara/shaders`. Supply sources without version directives. Prepend `#version 150` and a newline on desktop, `#version 300 es`, precision highp float and int, and newlines on WebGL 2 and OpenGL ES 3. Bind uvec4 attributes aRect, aSource, aStyle to locations 0, 1, 2 before link. They read consecutive groups of 4 uints in the packet, stride 48 bytes. Uniforms are sampler2D uLake (unit 0), sampler2D uAtlas (unit 1), float uTime (tick / 60), vec4 uMaterial (water, glow, exposure, hue). Require all attributes and uniforms and their types. Use straight alpha, SRC_ALPHA and ONE_MINUS_SRC_ALPHA, no sRGB conversion, CLAMP_TO_EDGE and NEAREST (LINEAR for the Fractara background), RGBA8 texture data in top-to-bottom order. Validate a whole revision before presenting any part of it.

## Controls

In Wispwake, A or left arrow taps (345,290). D or right arrow taps (615,290). Space pauses, period steps while paused, H or Escape toggles help, R resets. A gamepad's primary buttons mirror the two keys, Start pauses. Focus loss cancels a press. Pause and step preserve a held contact. A semantic tap always passes through down and up. Update the window or document title after a frame reaches the display.

## Simulate an action without drawing

The optional `rend_step` export has the same signature, input and status codes as `rend_frame`. Its output is exactly 40 words. Word 32 is zero. All other words must match the full frame for the same request. Both exports call the same Blood step in [Wispwake](https://github.com/maskdotdev/rend/blob/78d04ad1/examples/wispwake/src/frame.blood) and [Fractara](../examples/fractara/src/frame.blood). A rejected call leaves the output header untouched. Only a full successful frame can replace a displayed frame.

In an offline batch with `"draw":"last"`, the fork uses this entry for intermediate actions, then requests a full frame for the last action. A final rewind restores the saved frame. Modules without this entry draw every action. A failed batch leaves the fork at its starting checkpoint. Use the default mode to check every draw.

## Connect a host

These are internal development protocols. Game authors and agents use [the command line](preview.md#play-from-a-terminal).

The desktop host reads one line per command on stdin and writes one JSON receipt per line on stdout. The service stages files in the host's working directory. Mobile shells use the same lines over a local socket after a one-use connection handshake. Their adapter copies changed files into app storage before loading. The service sends only one outstanding request per host.

```text
LOAD id revision game vertex fragment lake atlas water glow exposure hue
CALL id ticks op x y pointer expected paused capture
HOLD id held
RESTORE id revision paused state0 ... state31
STOP
```

- `id` is a positive unsigned 32-bit integer. Separate fields with a single space. End the line with LF.
- A revision and all five object names are 16 lowercase hex characters each. Append `.dylib` or `.so` for native Blood, `.wasm` for the interpreter, `.vert` and `.frag` for the shaders, and `.png` for both textures. Material values are finite decimal numbers.
- `CALL` uses the input words above. The service may send 2 for `paused` to retain the current mode. The host resolves it before calling Blood. `capture` is 0 or 1. A capture writes `<id>.png` before sending the receipt. Windows uses `windows-<id>.png` so that both desktop processes can share a directory.
- Desktop and web support a temporary input and tick barrier for shared worlds. `HOLD` takes 1 to enter and 0 to leave, preserving the user's pause setting. `RESTORE` requires that barrier, the exact revision, a pause bit and all 32 words. It refuses an active press, suspension, a pending command or a state the game cannot round-trip. The controller compares each returned logical frame to that seat's saved frame before switching servers. The mobile and Windows protocols do not participate in duo mode.
- Only the [installed desktop game](milestone-5.md) accepts an optional release number in `HOLD id 0 sequence`. The supervisor sends a positive integer through 9,007,199,254,740,991 after confirmation. This changes the window title. The receipt still carries the revision. The preview rejects the extra field.
- `ready` signals that the host can accept its first load. A `frame` reports the ID, active revision, paused flag, 32-word state, hash, draw count, activation and command. `rejected` reports the ID, active revision and error. Unsolicited frames carry ID 0 and cannot satisfy a request. `STOP` or end of input closes the host.

The web host opens `GET /events` and receives a per-tab key. Its load messages contain same-origin object URLs. It posts receipts to `/ack/<key>` in presentation order with an increasing serial. A late post cannot replace a newer input. A serial gap starts a fresh recording from the next complete checkpoint. A capture returns a PNG data URL. The separate `POST /api` control endpoint requires the session's bearer token. The service binds to loopback and checks the host and origin. Only use game code you trust.

## Compare a displayed frame

The logical hash begins at 2166136261. For each word in the 40-word header and every used packet, XOR the word into the hash, multiply by 16777619 and keep the low 32 bits. Unused packet space and GPU pixels are outside this hash.

`live verify` pauses the host, records its checkpoint and requests one tick with a screenshot. A fresh Wasm instance replays that call. The service compares the checkpoint, activation, command, draw count and hash. The screenshot and Wasm module have separate SHA-256 checksums in the adjacent `.png.json` file. The file includes the module, both receipts, call, manifest and proof. This checks one transition. Keep a longer input history separately when earlier decisions matter. A visual assertion still needs the PNG or a render test.

## Record a Fractara encounter

`live save` records the current PNG and a versioned `.png.rendcase`. The adjacent case contains a Wasm game, revision, asset digests, screenshot checksum, initial checkpoint, ordered steps, assertions and a local encounter report. It omits the private sprites and gateway credentials. The case can run without the image. A present image must match its checksum. Treat the embedded program like other local project code.

Each step records the idle ticks since the last presentation, one or more calls and the resulting frame. Each call has six words in this order — ticks, operation, x, y, pointer, pause bit. An unsolicited input receipt carries `input` or a batch in `inputs`. A paused explicit step advances, while a suspended game declines ticks until resumed. Duplicate observations of a still frame are compacted. Repeated server facts remain distinct.

The window retains at most 2,048 steps and 72,000 ticks. A step holds at most 16 calls. An idle gap longer than 7,200 unobserved ticks starts a new history. The recorded boundary explains whether it began at join, reload, a gap or the retention limit. Exact replay checks state, pause, activation, command, draw count and logical hash at every recorded step. A benchmark first performs that replay, then repeats the simulation without drawing and compares the checkpoint and command outputs after each step.

A retry may differ. It stops if the request serial, command or target changes or a reply can no longer be attributed safely. It returns `needsServer`, the conflicting step and the number of withheld facts. The [encounter guide](milestone-3.md#replay-a-failure) shows how to obtain the outcome in a fresh world.
