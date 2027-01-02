# Paint a map

The optional package [`map`](../packages/map) turns [vector tiles](https://github.com/mapbox/vector-tile-spec), the format in which maps of the world travel, into pictures of the ground. It runs anywhere Blood runs, needs no canvas and no graphics card, and gives the same bytes on every device. A game that does not name it is built without it.

The package can [inspect a tile](#inspect-a-tile), plan a view and paint its pieces. The caller brings the bytes and says how each kind of thing looks. The package knows no server and no style.

```blood
let ground = map.tile()
ground.read(bytes, "earth water roads buildings")?

let painter = map.painter(1024)
let rules = [
    map.Rule { layer: "earth", color: 0x273522ff },
    map.Rule { layer: "water", color: 0x24495eff },
    map.Rule { layer: "buildings", color: 0x11111180 },
    map.Rule { layer: "roads", only: "kind=major_road|highway", color: 0x504f47ff, width: 20 * 256 }
]
painter.paint(ground, bytes, map.Piece { deeper: 1, x: 1, y: 0 }, 0x24495eff, rules, [], mut pixels)
```

`pixels` holds 1024 × 1024 opaque RGBA pixels. Keep the tile and the painter and use them again. After the first picture nothing is allocated.

**One painter is enough for several sizes**, such as a piece and its drafts. `resize` gives it the side of the next picture:

```blood
painter.resize(256)
painter.paint(ground, bytes, piece, sea, rules, [], mut draft) // 256 x 256
```

The pixels are the same as those of a new painter, whatever it painted before. It keeps the most memory that any size has needed and gives nothing back until it is dropped. Once it has painted each size with the same tiles and rules, going back and forth allocates nothing. The same side again costs nothing. `resize` takes 1 to 4096, like `map.painter`, and traps on anything else, so check a side that comes from outside. Lengths in rules are in pixels and do not follow the size, so give a draft its own.

- **`read`** takes the bytes of one tile, already unpacked, and the names of the layers that the rules need. Names and shops are most of a city's tile, so leaving them out saves the most. Damaged bytes fail with `map.Damaged` and the place.
- **`Piece`** chooses a part of the tile. `deeper: 2` cuts it into 4 × 4 and shows it four times as large, sharp at any size, because it is painted from the shapes. Neighboring pieces fit together to the last bit, whatever size the others have. `side << deeper` may be up to 65,536 pixels for a whole tile.
- **`Rule`** paints one kind of thing. Later rules go over earlier ones.

| Field | What it says |
| --- | --- |
| `layer` | The layer of the tile |
| `only` | What a thing has to say of itself, such as `"kind=park\|wood level>=2"`. A space means and, `\|` means or. Numbers also take `<=` and `>=`. `!=` also takes a thing that says nothing about it. True is 1 |
| `color` | `0xRRGGBBAA` |
| `width` | Makes it a line of so many 256ths of a pixel, up to 4096 pixels. Without one, areas are filled |
| `dash`, `gap` | Along the line, in 256ths of a pixel. If both together are less than a pixel, the line is paler instead |
| `round` | Whether a line ends round, by default yes |
| `rim` | Draws the line along the rim of areas and only on their inside, so half of its width shows. No rim lies where a tile cuts an area off, or where two areas with a rim touch, such as a river and the sea |
| `depth` | Writes into the alpha of areas how far each pixel is from their rim, see [below](#let-water-move) |
| `field` | The number of a field, from 1, that says where the rule holds and how much, see [below](#let-grounds-run-into-each-other) |
| `picture`, `share` | The number of a picture over the color, from 1, and how much of it shows, up to 256 |

A picture is premultiplied RGBA that repeats without a seam. It is fixed to the world and not to the tile, so give `tile_x` and `tile_y` in the piece and it goes on from one tile to the next. `repeat` says how many pixels wide one repeat is painted, smoothly larger or smaller. Clouds of light and shade hold no detail, so a small picture that is drawn eight times as large looks the same and needs a 64th of the memory. Do not shrink one to less than half, or its details flicker. One that comes in the size it is painted in is the fastest. A side may have up to 16,384 pixels.

```blood
let pictures = [
    map.Picture { pixels: shade, width: 512, repeat: 2048 },
    map.Picture { pixels: leaves, width: 1024 }
]
```

**A soft shore is a few rims on top of each other**, wide and pale first, narrow and bright last. Put rims of the same `layer` and `only` one after the other. The painter then works out once how far each pixel is from the shore, so eight lines cost as much as one, also along a coast full of docks. A rim reaches up to 512 pixels inwards.

```blood
map.Rule { layer: "water", color: 0x54a4ba0c, width: 28 * 256, rim: true },
map.Rule { layer: "water", color: 0x54a4ba0c, width: 14 * 256, rim: true },
map.Rule { layer: "water", color: 0xdef3fa6b, width: 1 * 256, rim: true }
```

**All shapes of one rule go down together.** Two houses that share a wall show no line between them, crossing roads of one rule do not darken each other, and 2,600 houses cost one pass. For a border around a road, paint it once in the darker color and a little wider, and then once more.

### Inspect a tile

After `ground.read(bytes)`, walk the selected layers in file order. Each lookup takes constant time and allocates nothing. Here we count vertices and bytes of tag text, once per occurrence.

```blood
let vertices = 0u64
let text_bytes = 0u64
for i in 0..ground.layers() {
    let layer = ground.layer(bytes, i) ?? continue
    for j in 0..layer.features() {
        let f = layer.feature(j) ?? continue
        for k in 0..f.parts() { vertices += f.part(k).len() }
        for k in 0..f.tags() {
            let tag = f.tag(k) ?? continue
            text_bytes += tag.key.len()
            if tag.value is .Text(text) { text_bytes += text.len() }
        }
    }
}
```

**Keep the tile and its unpacked bytes unchanged** until done with all views and slices. Pass `layer` the same bytes as `read`. Names, keys and text borrow ranges of those bytes without UTF-8 validation. An out-of-bounds range gives `.None`. A different tile that fits cannot be detected. Every `read` replaces the previous contents and reuses the storage. On `map.Damaged` there are zero layers and features, even if the reader had finished some layers.

- **Count from zero** within each parent, using `u64`. `ground.features()` counts the whole tile. An invalid part gives an empty slice. Other invalid indices give `.None`.
- A **`map.LayerView`** has a byte slice `name` (empty if omitted) and a `u32` `extent` in units per side, 4096 by default. The `x` and `y` of a `map.Point` are signed `i32`, right and down from the top left, and can lie outside the tile.
- A **`map.FeatureView`** has inclusive bounds `left`, `top`, `right`, `bottom`. Its `shape` determines what each `part(k)` slice holds — one point (`map.POINTS`), one line (`map.LINES`) or one ring (`map.AREAS`). Rings keep their order and winding, including holes. Closing a ring adds no point.
- **Tags stay in order**, including duplicates. Each `map.Tag` has a byte slice `key` and a `value` of type `map.TagValue`, either `.Text([u8])` or `.Number(f64)`. The last recognized field of a value wins. Booleans give 0 for zero and 1 otherwise. Unsigned integers stay nonnegative. Large integers can lose precision.
- **A missing pair still counts** in `tags()`. An index outside the layer's dictionary or a value with no recognized field gives `.None` for that pair. Empty text and zero are present. For each demand in `only`, the painter takes the last matching key in the layer's dictionary, then the first pair with that key index. A missing value there counts as absent, even if a later pair has a value.

The reader checks each layer's extent (1 to 65,536) and skips features in unselected layers. For selected features it joins packed and unpacked tag and geometry fields in order, even across a split coordinate pair. Each feature needs exactly one supported shape and an even number of tag indices. Indices and geometry words must fit in 32 bits. Invalid commands, unsupported wire types for these fields and unfinished parts fail with `map.Damaged`. Features with no geometry words are skipped.

Points accept only `MoveTo`. A line or ring starts with one point from `MoveTo`. Then `LineTo` must add at least one point for a line or two for a ring. Each ring needs one `ClosePath`. The reader checks the commands, leaving coincident vertices, zero area, intersections and the interpretation of holes to the caller.

### Let grounds run into each other

A desert has other colors than a jungle, and between two of them there is no line. A **field** says how much of a ground lies at each place of a piece, up to 255. It has `cells` places on each side and one more all around, so the way between two places is the same in the piece beside.

```blood
let jungle = map.Field { shares: how_much, cells: 32 } // 34 x 34 of them
painter.paint_fields(ground, bytes, piece, sea, rules, pictures, [jungle], mut pixels)
```

Paint the ground that has the most land without a field, and then all of the next one with `field: 1`, its earth, woods, parks and pictures. Rules with the same field after each other are painted as one layer, which is laid over the rest once. In each band the painter finds the rows and columns the field can reach. It paints only those rows and leaves out shapes too far to either side. A small patch can thus cost much less than another whole piece. Roads that are to look alike everywhere come last and need no field.

Work out the shares from places in the world and not from the piece, or the borders do not meet. A soft border of a few kilometers looks like a blur up close. Add slow noise to the shares and let the largest win, and it breaks up into groves and clearings.

### Let water move

A picture stands still. For water that moves, leave the waves and the shore out of the rules and write the distance to the shore instead. It goes into the alpha, which is 255 everywhere else, so it needs no memory of its own.

```blood
map.Rule { layer: "water", color: 0x24495eff },
map.Rule { layer: "water", depth: 80 * 256 },
map.Rule { layer: "roads", color: 0x504f47ff, width: 20 * 256 }
```

The alpha of water is 254 right at the shore and 0 from 80 pixels on. It falls with the root of the distance, so it is finest where foam and shallows need it, and a shader gets the pixels back with `x * x * 80.0`, where `x` is `1.0 - alpha * 255.0 / 254.0`. It reads the alpha with the color, leaves at once for all that is 255 and draws the rest: a line of foam at `fract(distance / 15.0 + time * 0.2)` runs towards every coast there is. What is painted later, such as a road on a bridge, takes the alpha back to 255. Pictures leave it as it is.

- Use one `depth` rule for all waters that touch, not one for each kind, or a thin line can show between them.
- The distance jumps beside a bridge. Between two such pixels a smooth texture gives values that mean nothing. If the smooth and the nearest one differ by much, take the nearest.
- Keep the picture straight. A browser that is told to premultiply it turns deep water black.
- Moving water draws the screen again and again. Do that at 30 pictures a second, stop when none is in view, and stand still for people who ask for less motion.

#### Use the water of the package `coast`

[`coast`](../packages/coast) is a second optional package that draws such water in every renderer: swell, foam that rolls in, light on the ground of the shallows and glints further out. Name it in `package.blood` and the build adds its [shader](drawing.md#a-package-with-a-shader). It needs no `map`, only a color and the distance beside it.

```blood
let sea = coast.Coast { time: rend.moment(before.tick, w.tick, blend) }
sea.draw(mut c, source, area, x, y, span) // both halves lie side by side in the atlas
```

`x` and `y` are the upper left corner of the piece in pixels of the world, multiples of its width `span`. The width is a power of two from 8 to 2048. Reduce no coordinate yourself. The pattern begins again after 2,048 pixels and the clock after 68 seconds, both without a seam.

`source` is a rectangle of the atlas with the color in its left half and the distance as a gray in its right half. The gray is what `depth` writes: 255 on land and `254 * (1 - sqrt(distance / reach))` on water. For a picture that comes from somewhere else, `sea.over(c, x, y, span)` gives the number of the material and its three values, or `.None` when the piece should be drawn as it is. `coast.depth(side, span)` is the `depth` of a rule for a piece with so many pixels on a side.

On [painted pieces](drawing.md#paint-parts-of-the-picture) set `pieces.beside`, let the painter move the alpha that `depth` wrote into `beside` and draw the piece with what `over` gives:

```blood
match sea.over(c, x, y, 512) {
    .Some(p) => c.piece_material(p.which, ground, area, p.data, p.effect, p.extra),
    .None => c.piece(ground, area),
}
```

The painter is built apart from the game and does not know its `reach`. So the game calls `coast.depth` in `piece` and hands the number over with `o.data`. A draft counts as many times fewer pixels as it is smaller. [`tests/games/lagoon`](../tests/games/lagoon) does all of this with one vector tile.

| Detail | What it draws |
| --- | --- |
| High | Everything, with four sines for a pixel |
| Balanced | One swell, foam and the line along the land, with one sine |
| Low | The picture of the piece alone |

For people who ask for calm the water keeps its look and stands still, so a view at rest draws nothing. Otherwise a view at rest changes 30 times a second. While the camera moves it follows the display. A game that draws no piece with water in view should pass a time that stands still.

Night needs no look of its own. Draw ground and water first and then [`dusk` and `light`](drawing.md#light-and-dark), which fall on both alike. More lights do not make the water dearer, since they are drawn once into a small picture of their own. Only for what light cannot do, such as land and water that lose their color outside a circle, write a look that reads [numbers for the picture](drawing.md#numbers-for-one-picture), and let the material of the ground read the same ones.

`presentation.packages.coast` has two settings. `reach` is how many pixels of the world the shallows are wide, usually 128, and at most 512 pixels of a piece. `look` names a `.frag` file of the game that draws water and land in its own way:

```glsl
vec4 coastLook(bool fine, float deep, vec2 at, float scale, float turn, vec2 own) {
    if (deep < 0.0) return coastGround(); // land
    float line = fract(deep / 16.0 + 11.0 * turn);
    line *= 1.0 - smoothstep(0.85, 1.0, line); // no hard edge
    return vec4(mix(coastGround().rgb, vec3(1.0), 0.3 * line * line), 1.0);
}
```

| Value | Meaning |
| --- | --- |
| `fine` | High and not Balanced. Keep the other branch to half the work |
| `deep` | Pixels of the world to the shore, up to `coastReach()`, and -1.0 on land |
| `at` | The place in the world, from 0 to 4096. A pattern in it has to repeat after 2,048 |
| `scale` | Pixels of the world for one of the screen. Fade out what would be finer than two of the screen |
| `turn` | From 0 to 1 in 68 seconds. Multiply it only by whole numbers, or the water jumps once a minute |
| `own` | `effect` and `extra` of `coast.Coast` as 0.0 to 1.0, such as rain and daylight |

`coastGround()` reads the color. Open water that hides the ground need not call it. Let an effect begin from nothing at the shore, or single pixels flicker there. Give a line two soft sides for the same reason. At a hard edge the last bit of each graphics card decides. [Pictures that repeat](drawing.md#pictures-that-repeat) can be read with `repeated`. The shader handles the jump beside a bridge by itself. It mixes the four texels around a pixel of the shallows, because some drivers round a smooth texture to 8 bits and a line of foam would move. Open water and land take one read.

[`tests/games/cove`](../tests/games/cove) is a small game with both looks, on ground from its atlas.

### Let shores reach across tiles

A tile knows only a narrow border of its neighbors. Close up, a rim or a depth can reach farther than that: at 1,024 pixels and one level below the tile, 64 of 4,096 units are 32 pixels. Beyond them the tile takes the water for open, and the depth jumps where the next tile begins. Hand over the tiles beside it, and it is the same from both sides:

```blood
let near: Vec<map.Neighbor> = []
ground.neighbors(bytes, piece, level_of_tile, 1024, rules, mut near) // at most eight, often none
// Find the bytes of those, each at near.x and near.y of the same level.
let damaged = painter.paint_beside(ground, bytes, piece, sea, rules, pictures, fields,
    [map.Beside { bytes: of_the_east, east: 1, south: 0 }], mut pixels)
```

- **`neighbors`** lists only tiles whose shores could be felt where this piece has water. Land and the middle of a tile ask for nothing. It goes around the world from east to west, also at level 0, where a tile is its own neighbor.
- **`Beside`** takes the unpacked bytes of a tile of the same level, and `east` and `south` as `neighbors` gave them. They are needed only during the call. The painter reads the layers of the rims from them, one tile after the other, and keeps the memory of the largest for the next picture. `paint` and `paint_fields` never touch it.
- **What is missing changes nothing on its side.** Give any number in any order. Each tile speaks for its own square, and where one is not there the borders of the others do, as in `paint`. A damaged one counts as missing, and the call returns how many were. Empty bytes are a tile without water, so do not pass them for one that has not arrived.

**Do not wait for them.** Most lie in view and come anyway. Paint with those that are there, and paint a piece again when one more of its list arrives. Load tiles for this alone last, or not at all. A draft needs none. Keep the packed bytes and unpack them for the call.

Pieces fit when all tiles on their lists are given and a whole tile is painted at least as wide as the reach, up to 512 pixels. Only the eight tiles around one are used. Tiles need a border of at least 32 of 4,096 units. With less, two waters that touch at the end of a tile can show a shore there, and water that ends right on it always does.

### Load what a view needs

`View` says which pieces a screen needs, and `source` which tile each is painted from. Both only work it out. Whoever loads asks again in every frame and drops what is no longer on the list.

```blood
let view = map.View { x, y, step, width: 1080, height: 2400, east: 900, south: 0 } // the middle, units to a pixel, pixels a second
view.pieces(view.level(), mut wanted)
for piece in wanted { /* piece.soon is 0 in view, or the milliseconds until it is seen */ }
let own = map.source(level, piece.x, piece.y, 15, 0, 512)   // the best tile there is
let draft = map.source(level, piece.x, piece.y, 15, 3, 512) // three levels coarser, for the meantime
```

Pieces in view come first, from the middle outwards, then those ahead of a moving view. A nearby piece behind it waits until the ones on the way have had a turn. The times outside the view are estimates. At rest, the margin on each side is 260 pixels.

A screen can be up to 65,536 pixels on each side, with up to one world per pixel. A step below one is taken as one. The centre can be up to 2²¹ worlds east or west of the origin and a world past either end north or south. An empty or invalid view, a level above 22 or a request for more than 1,024 pieces including the margin gives an empty list. Reuse the list from one call to the next.

**While a game draws** it has nowhere to keep that list, and a new one each time allocates. Give `plan` a slice on the stack instead. It writes the same pieces in the same order, says how many there are and never allocates.

```blood
let room = [map.Wanted { x: 0, y: 0, column: 0, soon: 0 }; 64]
let wanted = room[..view.plan(view.level(), mut room)]
```

A valid view always wants at least one piece, so 0 means that the view is invalid or that the slice is too short. Either way `room` stays as it was. `map.MOST_PIECES` are always enough and take 24 KiB. Work out how many your largest screen wants and test it, as [Survey](../tests/games/survey/src/survey_tests.blood) does.

When zooming out, do not ask for a whole grid at the old, finer level. For each picture still held, `view.copies(old_level, x, y)` gives the first visible column and the number of copies, or `.None`. The next copy is `1 << old_level` columns further east. Draw by column, fetch by the wrapped `x`, and keep just one picture of each piece.

Load in this order:

1. A few coarser tiles, furthest first. Give `source` the side of the picture in pixels and skip a draft when it returns `.None`. A 512-pixel piece can use a tile up to seven levels above the piece, a 1,024-pixel one up to six. Count from the piece even when the finest available tile is already a few levels up.
2. The own tiles of the pieces, and paint each draft again when its tile is there.
3. Cancel what left the list, or a fast scroll fills the line with what nobody sees any more.

Painting takes a few milliseconds and a tile a few hundred. With 250 ms of delay a browser showed no gaps while dragging at 1,200 pixels a second in two sample views. At 3,000 pixels a second a turn could briefly expose unpainted ground. Check the worst frame as well as the average when setting the margin and the number of painters.

### Keep many pieces

A piece of 512 × 512 pixels takes 1 MiB, and a screen needs dozens of them. `painted_blocks` in [Rend's block encoder](../tools/kiln/codec/src/blocks.blood) packs one in place to a quarter, as BC7 for desktops or as ASTC for phones and Apple's chips. `alpha_apart` moves the depth of water into a small texture of its own first, as BC4 or EAC. Together they take a byte and a half for a pixel with water and one without.

Pack both apart. In one block, color and depth would share a single line between two values, and piers and bridges get specks of water. The older BC3 and ETC2 keep too few colors for a dark ground and turn it blotchy.

Packing a piece takes about 0.7 ms natively and 1.2 ms in V8, a little less than painting it. On real tiles the colors are off by 1.1 (BC7) and 1.5 (ASTC) of 255 on average. That was measured before a block could be cut in two halves with colors of their own, as it now is where a road with a dark rim crosses water. Such a block takes about 0.75 µs more on an M5 Pro.

The package does not draw names. Letters stay sharp only if the game draws them itself, at the size of the moment.

## Measure it

[`benchmarks/map`](../benchmarks/map) paints one piece of a tile again and again. Take any unpacked vector tile and a file with the rules such as [look.json](../benchmarks/map/look.json).

```sh
./rend blood build map_bench.main --release -o .rend/map-bench
.rend/map-bench TILE benchmarks/map/look.json 1024 1 0 0 9651 12311 25 - out.rgba
```

The numbers are the side of the picture, `deeper`, `x`, `y`, `tile_x`, `tile_y` and how often to paint. The dash stands for a file with [pictures](../benchmarks/map/src/bench.blood). It prints the median times for reading and painting in microseconds, the fastest and the slowest picture and a hash of the pixels. Use the fastest on a busy computer. A change that is only about speed keeps the hash. `./tools/build-wasm map_bench.paint FILE.wasm` builds the same as a module, which has to give the same hash.

To measure fields without any files, paint a [made-up town](../benchmarks/map/src/fields.blood) of 1,076 shapes. Give the side, the number of palettes from 1 to 4, how often to paint and either `patches` or `dense`. The first palette paints without a field. Each further one paints the same gardens, houses and roads in a patch of its own or, with `dense`, all over the piece. A dashed line goes over them all.

```sh
.rend/map-bench fields 512 1 25 patches
.rend/map-bench fields 512 2 25 patches
.rend/map-bench fields 512 4 25 patches .rend/patches.rgba
.rend/map-bench fields 512 4 25 dense
```

`bytes` counts heap bytes allocated to make the painter and paint once, excluding the tile and output. `allocs` counts allocations during the timed paints that follow. The optional last file gets the RGBA bytes. The same module exports `map_fields(side, palettes, dense, out, pixels)`, where `dense` is 0 for patches or 1 for the whole piece, and `pixels` is the square of the side.

`.rend/map-bench coast 1024 1 0 0 100 200 25 beside` paints a made up coast, with the tiles beside it or without the last word on its own. As a module it is `map_coast`. With a reach of 256 pixels, in the upper left corner of tiles with 64 islands each (fastest of 60 runs, 9 in V8, on an i7-13700K, December 30, 2026):

| 1,024 pixels, levels below the tile | Tiles beside it | Native, alone | Native, with them | WebAssembly in V8, alone | With them |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 3 of 7 KB | 10.2 ms | 11.7 ms | 15.6 ms | 17.6 ms |
| 2 | 3 of 7 KB | 4.6 ms | 4.8 ms | 8.4 ms | 8.7 ms |
| 3 | 3 of 7 KB | 2.8 ms | 2.8 ms | 5.4 ms | 5.7 ms |
| 3, in the middle | none | 2.6 ms | 2.6 ms | 5.1 ms | 5.0 ms |

The times in V8 include making the coast and reading the tile.

`map_bench.views` times the lists of a `View` instead, needs no tile and also counts what they allocate.

`./rend blood test benchmarks/map -k "inspection:"` walks 4,096 tagged points and a coast and checks for heap allocations and buffer copies after reading.

On an i7-13700K under Linux, at 2048 × 2048 pixels for a whole tile (measured on December 29, 2026):

| Tile, zoom 15 | Things read | Native | WebAssembly in V8, with reading the tile and the rules |
| --- | ---: | ---: | ---: |
| Midtown Manhattan | 3,003 | 11.3 ms | 15.3 ms |
| Tokyo | 864 | 11.5 ms | 14.6 ms |
| Central Park | 752 | 4.3 ms | 5.4 ms |
| Open country | 15 | 0.9 ms | 1.0 ms |

With two pictures over all the land, two over the water and a shore of eight rims the same tiles take longer. These are the fastest of 25 runs, since the computer had other work to do:

| Tile, zoom 15 | Plain, native | Everything, native | Everything, WebAssembly in V8, with reading |
| --- | ---: | ---: | ---: |
| Midtown Manhattan | 11.0 ms | 15.4 ms | 21.7 ms |
| Tokyo, many canals | 11.3 ms | 19.8 ms | 27.5 ms |
| Central Park | 4.1 ms | 12.2 ms | 18.7 ms |
| Open sea | 0.6 ms | 4.6 ms | 8.3 ms |

A picture is painted in bands of at most 256 rows, every rule for one band and then the next. What is worked on stays in the cache that way, and a painter keeps about 1 MiB whatever the size of the picture.

These timings describe a desktop. They do not predict a phone’s frame rate.

## Try it in a game

[`tests/games/survey`](../tests/games/survey) is a small game with no map service. Drag or use the arrows to bring each station into the ring, zoom in with E or the plus button and hold it there for half a second. The stations alternate across the seam. The game draws the grid with quads. Its tests also paint a synthetic vector tile.

```sh
./rend test tests/games/survey
./rend playtest tests/games/survey --seed 1 --save .rend/trip.survey
./rend replay tests/games/survey .rend/trip.survey
```
