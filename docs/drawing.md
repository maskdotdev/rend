# Draw with quads

[Quickstart](../README.md) · [Typed worlds](worlds.md) · [All games and commands](games.md) · [The plan](frontier.md)

A game draws by filling a list. Every entry is a quad of 32 bytes, back to front, and the host hands the whole list to the graphics card in one call. There is no scene to keep in step with the rules, so any moment of any recording can be drawn on its own. The list says where things are to 1/256 of a pixel, and the host draws it at the full resolution of the screen.

Choose it in `export.json`. It needs a [typed world](worlds.md).

```json
"renderer": "quads",
"presentation": { "quads": 20000 }
```

`quads` is the most that one picture may hold, lights included. Without it there is room for 1,024. One more than fits refuses the picture, so nothing goes missing silently. `atlas` names a PNG whose sides are multiples of 8 and at most 4096, by default `assets/atlas.png`. `background` names a PNG or WebP, by default `assets/lake.png`.

## Draw from the world

```blood
fn draw(w: Self, before: Self, blend: u32, mut c: rend.Canvas) {
    c.backdrop(rend.area(0, 0, 960, 540), 0xffffffff)

    // From here on, places and sizes are in units of the world. 256 of them make a pixel.
    c.look(rend.Camera { x: w.hero.x, y: w.hero.y, unit: 256 })
    for i in 0..w.foes.len() {
        let x = rend.between(before.foes[i].x, w.foes[i].x, blend)
        let y = rend.between(before.foes[i].y, w.foes[i].y, blend)
        c.put(FOE, rend.Put { x, y, turn: rend.bearing(w.foes[i].vx, w.foes[i].vy) })
    }
    c.light(w.hero.x, w.hero.y, 90 * 256, 0xffd090ff)
    c.dusk(0x304060ff)

    // Back to the pixels of the stage. What follows the dusk stays bright.
    c.stage()
    c.solid(rend.area(20, 20, w.hero.health, 6), 0xff5040ff)
}
```

| Call | What it draws |
| --- | --- |
| `put` | A piece of the atlas around a point, with `scale`, `turn`, `color`, `flash`, `mirror` and `add`. `sharp` keeps the edges of pixel art. |
| `sprite` | A piece of the atlas over an area |
| `solid`, `ellipse`, `ring`, `glow` | A shape over an area |
| `bar`, `line`, `disc` | A shape around a point or between two, with soft edges |
| `backdrop` | The background picture over an area |
| `dusk`, `light` | [Darkness and lights](#light-and-dark) |
| `material` | An area that the game's [own shader](#a-shader-of-your-own) fills |
| `look`, `stage` | Where the following calls count from |

A camera has a place, a `zoom` and a `turn`. What it cannot see takes no room in the list. Colors are `0xRRGGBBAA`. Angles are in 65536ths of a circle, clockwise. `rend.sin`, `rend.cos`, `rend.bearing` and `rend.distance` use whole numbers and give the same result on every device, so rules may use them too.

Nothing outside a source is ever read, so neighbors in the atlas cannot bleed in. A picture that turns or moves needs a soft edge of its own. Leave one empty texel around it, inside the source. If it is ever drawn smaller than its painting, its source should also start and end at a multiple of 8.

Use `sprite` and `solid` for tiles and floors. Areas that share an edge in the world share it on the screen, whatever the camera does. `put`, `bar` and `line` have soft edges, and two of those side by side let a little of the ground through.

## Light and dark

`dusk` darkens everything drawn before it. A channel of `0x80` leaves a color alone, 0 is black and `0xff` doubles it. `light` brightens that dark around a point, wherever in the list it stands, and light and dark together never do more than double a color. What is drawn after `dusk` keeps its own colors, so words and buttons belong there. A second `dusk` takes the place of the first.

## A shader of your own

Water, a waving flag or a road to the horizon need their own formula for every pixel. Name a file in `presentation`, such as `"fragment": ["water.frag"]`, and define one function in it.

```glsl
vec4 material(int which, vec2 uv, uint data, vec2 effects) {
    float wave = 0.5 + 0.5 * sin(uv.x * 40.0 + uTime * 2.0);
    return vec4(vec3(0.1, 0.3, 0.5) * wave, 1.0);
}
```

`c.material(0, area, data)` draws an area with it. `which` tells several materials of one game apart, `uv` runs from 0 to 1 over the area, and `data` and `effects` are what the call passed. Return a color multiplied by its alpha. `uTime` is the clock of the scene in seconds, so a paused or replayed tick looks the same. `uBack` is the background picture and `atlas(place, level)` reads the source of a sprite. The language is GLSL ES 3.00, and `./rend` translates it for Metal. Every quad runs through the same program, so keep a costly material short when the picture also has a crowd.

## The list

A list is a header of 40 words, then the quads and then the lights, 8 words each and all little-endian. Whatever the memory holds behind them is left over from earlier pictures.

| Word | Header |
| ---: | --- |
| 0 | Schema, 5 |
| 1 | The clock of the scene, one more for each tick that moves something |
| 32 | How many quads there are, from the start |
| 33 | How many lights there are. They follow the quads |
| 34 | How many quads lie in the dark |
| 35 | The color of the dark as `0xRRGGBBff`, or 0 without any |
| 36, 37 | Width and height of the stage |

The other words belong to the engine. A host must ignore them. A list without any quads is valid and shows black.

| Word | Bits | Quad |
| ---: | ---: | --- |
| 0, 1 | 0 to 23 | The middle, x and y, signed, in 256ths of a stage pixel |
| | 24 to 31 | The upper 8 bits of the width (word 0) and the height (word 1) |
| 2 | 0 to 15, 16 to 31 | The lower 16 bits of the width and the height, in 128ths of a stage pixel |
| 3 | 0 to 15, 16 to 31 | Left and top in the atlas, in texels |
| 4 | 0 to 15, 16 to 31 | Width and height in the atlas |
| 5 | | The color, `0xRRGGBBAA`, not premultiplied |
| 6 | 0 to 9, 10 to 19 | Effect and extra, 0 to 1000 each |
| | 20 to 31 | 0. Kept for a page of the atlas (4 bits) and a clip (8 bits) |
| 7 | 0 to 7 | The kind |
| | 8, 9, 10 | The flags add, fine and mirror. 11 to 15 are 0 |
| | 16 to 31 | The turn, in 65536ths of a circle |

Kinds are 0 solid, 1 sprite, 2 backdrop, 3 glow, 4 ring and 5 ellipse, and 128 to 255 are the game's materials. Fine means something only for kinds 0 and 1, and mirror only for kind 1. The engine writes nothing else, so a host need not look. A tool that takes lists from elsewhere should refuse other kinds and bits.

A game's `rend_draw` takes the memory for the list as one element, although it has `40 + 8 * quads` words. It must start at a multiple of 16 bytes.

## What every pixel looks like

Every renderer follows these rules. [quads.vert](../engine/shaders/quads.vert) and [quads.frag](../engine/shaders/quads.frag) are the version for WebGL 2 and OpenGL.

**Place.** The stage is shown as large as it fits, `w` by `h` whole pixels of the screen, rounded down, with black around it. One stage pixel is then `w / width` by `h / height` pixels. Everything below is in pixels of the screen. A quad is a rectangle around its middle. A turn moves its corners clockwise about the middle after that scaling.

**Edges.** Kinds 4 and 5, and kind 0 when it is fine, are soft. Their rectangle is larger by half a pixel on each side, which leaves room for the edge, and the formulas below say what a pixel gets. All others are hard, and draw a pixel completely or not at all.

- A hard quad without a turn starts at column `ceil(left - 0.5 - 1/512)` and ends before column `ceil(right - 0.5 - 1/512)`. The same goes for its rows. So it has the pixels whose middle lies between its edges, and the last term settles an edge that lies right on a middle, where rounding would otherwise decide.
- A turned quad draws the pixels whose middle lies in it. A graphics card may place its corners up to 1/16 of a pixel away.

Below, `(x, y)` is the middle of the pixel seen from the middle of the quad, along the quad's own sides. `(hw, hh)` is half its size, without the extra half pixel. `color` is premultiplied, so its red, green and blue are already multiplied by its alpha. Colors are used as they are stored, without any conversion to linear light.

**Kind 0, solid.** `color`. When it is fine, multiply by the part of the pixel that is covered, taken along each side alone: `clamp(min(x + 0.5, hw) - max(x - 0.5, -hw), 0, 1)` and the same for `y`.

**Kind 1, sprite.** The place in the atlas runs linearly over the quad from the source's left and top edge to its right and bottom edge, or from right to left with mirror.

- *Fine* reads the smaller copies of the atlas. Level `L` is `log2` of the larger of source width / width and source height / height, held between 0 and 3, and a value between two levels mixes both. Each copy has half the width and height of the one before, and each of its texels is the mean of four premultiplied ones. A host may let its graphics card make them.
- *Not fine* reads level 0. First move the place towards the middle of its texel, so that the border between two texels is one pixel wide. For each side, with `n = max(width / source width, 1)` and `s = floor(place + 0.5)`, the place becomes `s + clamp((place - s) * n, -0.5, 0.5)`.

Then hold the place inside the source, `0.5 * 2^ceil(L)` texels from each edge, or in its middle where the source is smaller than that. Read the premultiplied atlas there with linear filtering and multiply by `color`. Then move red, green and blue towards alpha by `effect / 1000`, which flashes white. With `extra` above 0 the sprite gets an outline in (1, 0.9, 0.48), which ends where the quad ends. Its strength is the largest alpha of 8 places around this one, at (±2, 0), (0, ±2) and (±1, ±1) texels, read from level 0 in the same way, with those outside the source empty. Multiply that by `extra / 1000`, by the alpha of `color` and by 1 minus the alpha so far, and add it.

**Kind 2, backdrop.** The background picture stretched over the quad, read with linear filtering and held at its edges, times `color`. The other words of a backdrop mean nothing yet.

**Kind 3, glow.** `color` times `max(1 - (x / hw)² - (y / hh)², 0)³`.

**Kinds 4 and 5, ring and ellipse.** With `u = (x / hw, y / hh)` and `r = |u|`, the depth inside is `d = (1 - r) r / |(x / hw², y / hh²)|`, or the smaller half size when `r` is under 0.001. The cover is the part of a pixel around that depth that lies in the band, `clamp(min(d + 0.5, b) - max(d - 0.5, 0), 0, 1)`. The band `b` of a ring is `effect / 1000` of the smaller half size, and that of an ellipse has no end. Multiply by `min(2 hw, 1) * min(2 hh, 1)`, because what is smaller than a pixel fills only that much of it.

**Kinds 128 to 255, materials.** Whatever the game's shader returns for `uv = (x / (2 hw) + 0.5, y / (2 hh) + 0.5)`. The CPU reference cannot run it. [tools/shade](../tools/shade) can.

**Blend.** With add, alpha becomes 0. Then the pixel becomes `result + pixel * (1 - alpha)` for red, green and blue, held at 1 and rounded to 8 bits after every quad. The picture starts black.

**Dark.** When word 35 is not 0, the first word 34 quads are drawn, then the dark is laid over them, then the rest. The light is a picture of `ceil(w / 4)` by `ceil(h / 4)` pixels with 10 bits for each color, and it covers the whole stage. It starts with half of what each channel `c` of the dark stands for, which is `c / 128` up to 128 and `1 + (c - 128) / 127` above. Each light is then drawn onto it as a quad on a picture of that size, and half of its red, green and blue is added, held at 1 and rounded to 10 bits each time. A light too faint for one step therefore adds nothing. Laying it over multiplies every pixel by twice the light, read with linear filtering and held at its edges.

## How close is the same

Graphics cards differ in rounding and in the last bits of filtering, so no two pictures are equal in every bit. The world and the list are. [The comparison](../tests/pixels/quads.mjs) allows a renderer the following against the CPU reference, measured on every pixel and channel.

- At most 1 in 1,000 pixels is off by more than 8 of 255.
- The mean difference is at most 0.25 of 255.

The first limit is for the edges of turned quads. The tests plant faults and expect each to break a limit, such as one missing bird among a hundred thousand.
