# Paint a map

The optional package [`map`](../packages/map) turns [vector tiles](https://github.com/mapbox/vector-tile-spec), the format in which maps of the world travel, into pictures of the ground. It runs anywhere Blood runs, needs no canvas and no graphics card, and gives the same bytes on every device. A game that does not name it is built without it.

It only paints. The caller brings the bytes, decides which piece it needs and says how each kind of thing looks. The package knows no server and no style.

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
| `picture`, `share` | The number of a picture over the color, from 1, and how much of it shows, up to 256 |

A picture is premultiplied RGBA that repeats without a seam. It is fixed to the world and not to the tile, so give `tile_x` and `tile_y` in the piece and it goes on from one tile to the next.

**All shapes of one rule go down together.** Two houses that share a wall show no line between them, crossing roads of one rule do not darken each other, and 2,600 houses cost one pass. For a border around a road, paint it once in the darker color and a little wider, and then once more.

The package does not draw names. Letters stay sharp only if the game draws them itself, at the size of the moment.

## Measure it

[`benchmarks/map`](../benchmarks/map) paints one piece of a tile again and again. Take any unpacked vector tile and a file with the rules such as [look.json](../benchmarks/map/look.json).

```sh
./rend blood build map_bench.main --release -o .rend/map-bench
.rend/map-bench TILE benchmarks/map/look.json 1024 1 0 0 25 out.rgba
```

It prints the median times for reading and painting in microseconds, the slowest picture and a hash of the pixels. A change that is only about speed keeps the hash. `./tools/build-wasm map_bench.paint FILE.wasm` builds the same as a module, which has to give the same hash.

On an i7-13700K under Linux, at 2048 × 2048 pixels for a whole tile (measured on December 29, 2026):

| Tile, zoom 15 | Things read | Native | WebAssembly in V8, with reading the tile and the rules |
| --- | ---: | ---: | ---: |
| Midtown Manhattan | 3,003 | 11.3 ms | 15.3 ms |
| Tokyo | 864 | 11.5 ms | 14.6 ms |
| Central Park | 752 | 4.3 ms | 5.4 ms |
| Open country | 15 | 0.9 ms | 1.0 ms |

A picture is painted in bands of at most 256 rows, every rule for one band and then the next. What is worked on stays in the cache that way, and a painter keeps about 1 MiB whatever the size of the picture.

No phone has been measured yet.
