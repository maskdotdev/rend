# Draw with quads

[Quickstart](../README.md) · [Typed worlds](worlds.md) · [All games and commands](games.md) · [The plan](frontier.md)

A game draws by filling a list. Every entry is a quad of 32 bytes, back to front, and the host hands the whole list to the graphics card in one call. There is no scene to keep in step with the rules, so any moment of any recording can be drawn on its own. The list says where things are to 1/256 of a pixel, and the host draws it at the full resolution of the screen.

Choose it in `export.json`. It needs a [typed world](worlds.md).

```json
"renderer": "quads",
"presentation": { "quads": 20000 }
```

`quads` is the most that one picture may hold, lights included. Without it there is room for 1,024. One more than fits refuses the picture, so nothing goes missing silently. `atlas` names a PNG whose sides are multiples of 8, by default `assets/atlas.png`, and `background` a PNG or WebP.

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
| `look`, `stage` | Where the following calls count from |

A camera has a place, a `zoom` and a `turn`. What it cannot see takes no room in the list. Colors are `0xRRGGBBAA`. Angles are in 65536ths of a circle, clockwise. `rend.sin`, `rend.cos`, `rend.bearing` and `rend.distance` use whole numbers and give the same result on every device, so rules may use them too.

Give every picture in the atlas a border of empty texels. One is enough for a soft edge. A picture that is ever drawn smaller than half its size needs as many as it shrinks, up to 8.

## Light and dark

`dusk` darkens everything drawn before it. A channel of `0x80` leaves a color alone, 0 is black and `0xff` doubles it. `light` brightens that dark around a point, wherever in the list it stands. What is drawn after `dusk` keeps its own colors, so words and buttons belong there.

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

The other words belong to the engine. A host must ignore them.

| Word | Quad |
| ---: | --- |
| 0, 1 | The middle, x and y, signed, in 256ths of a stage pixel |
| 2 | Width in the lower half and height in the upper, in 8ths of a stage pixel |
| 3 | Left and top in the atlas, lower and upper half, in texels |
| 4 | Width and height in the atlas, lower and upper half |
| 5 | The color, `0xRRGGBBAA`, not premultiplied |
| 6 | Effect in the lower half and extra in the upper, 0 to 1000 each |
| 7 | Bits 0 to 7 the kind, 8 to 15 flags, 16 to 31 the turn |

Kinds are 0 solid, 1 sprite, 2 backdrop, 3 glow, 4 ring and 5 ellipse. Flags are 1 add, 2 fine and 4 mirror, so `0x100`, `0x200` and `0x400` in the word. Every other value is reserved and refuses the picture.

## What every pixel looks like

Every renderer follows these rules. [quads.vert](../engine/shaders/quads.vert) and [quads.frag](../engine/shaders/quads.frag) are the version for WebGL 2 and OpenGL.

**Place.** The stage fills a picture of `w` by `h` pixels of the screen, so one stage pixel is `w / width` by `h / height` of them. Everything below is in pixels of the screen. A quad is a rectangle around its middle, turned clockwise about it after that scaling. It draws the pixels whose middle lies in it. Take the left and top edges in and leave the right and bottom ones out. For kinds 4 and 5, and kind 0 when it is fine, the rectangle is larger by half a pixel on each side, which leaves room for a soft edge.

Below, `(x, y)` is the middle of the pixel seen from the middle of the quad, along the quad's own sides. `(hw, hh)` is half its size, without the extra half pixel. `color` is premultiplied, so its red, green and blue are already multiplied by its alpha.

**Kind 0, solid.** `color`. When it is fine, multiply by the part of the pixel that is covered, taken along each side alone: `clamp(min(x + 0.5, hw) - max(x - 0.5, -hw), 0, 1)` and the same for `y`.

**Kind 1, sprite.** The place in the atlas runs linearly over the quad from the source's left and top edge to its right and bottom edge, or from right to left with mirror. Read the atlas there with linear filtering, premultiplied, and never closer than half a texel to the edges of the source.

- *Fine* reads the smaller copies of the atlas. Level `L` is `log2` of the larger of source width / width and source height / height, held between 0 and 3, and a value between two levels mixes both. Each copy has half the width and height of the one before, and each of its texels is the mean of four.
- *Not fine* reads level 0. First move the place towards the middle of its texel, so that the border between two texels is one pixel wide. For each side, with `n = max(width / source width, 1)` and `s = floor(place + 0.5)`, the place becomes `s + clamp((place - s) * n, -0.5, 0.5)`.

Multiply by `color`. Then move red, green and blue towards alpha by `effect / 1000`, which flashes white. With `extra` above 0 the sprite gets an outline in (1, 0.9, 0.48). Its strength is the largest alpha of 8 places around this one, at (±2, 0), (0, ±2) and (±1, ±1) texels, read from level 0 with those outside the source empty. Multiply that by `extra / 1000`, by the alpha of `color` and by 1 minus the alpha so far, and add it.

**Kind 2, backdrop.** The background picture stretched over the quad with linear filtering, times `color`.

**Kind 3, glow.** `color` times `max(1 - (x / hw)² - (y / hh)², 0)³`.

**Kinds 4 and 5, ring and ellipse.** With `u = (x / hw, y / hh)` and `r = |u|`, the depth inside is `d = (1 - r) r / |(x / hw², y / hh²)|`, or the smaller half size when `r` is under 0.001. The cover is `clamp(d + 0.5, 0, 1)`. A ring multiplies that by `clamp(effect / 1000 * min(hw, hh) - d + 0.5, 0, 1)`.

**Blend.** With add, alpha becomes 0. Then the pixel becomes `result + pixel * (1 - alpha)` for red, green and blue. The picture starts black.

**Dark.** When word 35 is not 0, the first word 34 quads are drawn, then the dark is laid over them, then the rest. The light is a picture of `ceil(w / 4)` by `ceil(h / 4)` pixels with 10 bits for each color. It starts with half of what each channel `c` of the dark stands for, which is `c / 128` up to 128 and `1 + (c - 128) / 127` above. Each light is then drawn onto it as a quad on a picture of that size, and half of its red, green and blue is added. Laying it over multiplies every pixel by twice the light, read with linear filtering.

## How close is the same

Graphics cards differ in rounding and in the last bits of filtering, so no two pictures are equal in every bit. The world and the list are. [The comparison](../tests/pixels/quads.mjs) allows a renderer the following against the CPU reference, measured on every pixel and channel.

- At most 1 in 1,000 pixels is off by more than 8 of 255.
- The mean difference is at most 0.25 of 255.

The first limit is for edges, where a card may place a corner 1/256 of a pixel away and so count a pixel that the reference leaves out. The tests plant faults and expect each to break a limit, such as one missing bird among a hundred thousand.
