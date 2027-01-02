# Draw with quads

[Quickstart](../README.md) · [Typed worlds](worlds.md) · [All games and commands](games.md) · [The plan](frontier.md)

A game draws by filling a list. Every entry is a quad of 32 bytes, back to front, and the host hands the whole list to the graphics card in one call. There is no scene to keep in step with the rules, so any moment of any recording can be drawn on its own. The list says where things are to 1/256 of a pixel, and the host draws it at the full resolution of the screen.

Choose it in `export.json`. Both [typed worlds](worlds.md) and [worlds of words](games.md) can fill the host's list.

```json
"renderer": "quads",
"presentation": { "quads": 20000 }
```

`quads` is the most that one picture may hold, lights included. Without it there is room for 1,024. One more than fits refuses the picture, so nothing goes missing silently. `atlas` names a PNG whose sides are multiples of 8 and at most 4096, by default `assets/atlas.png`. `background` names a PNG or WebP, by default `assets/lake.png`. For a game that changes rooms it may instead list 1 to 64 files. Select one for the whole picture with `c.background(page)` before the first quad or light. The first page is zero. `begin` returns to zero. The pages can have different sizes. Only the current one needs a GPU texture. A missing page refuses the picture.

A game with multiple painters can replace `presentation` with `presentations`, keyed by renderer. Keep the default in `renderer`. All variants share the same state, controls, saves, rules and recording format. Only the drawing settings and, for a world of words, the cached `backdrop` flag can vary.

```json
"renderer": "quads",
"presentations": {
  "pixels": { "backdrop": true },
  "quads": {
    "quads": 12288, "sharp": true,
    "atlas": "assets/cast.png",
    "background": ["assets/title.webp", "assets/hall.webp"]
  }
}
```

Use `./rend run riftfall` for quads or `./rend --renderer pixels run riftfall` for Pixels. Put the same option before `dev`, `replay`, `pace` or `export`. In JavaScript, use `readGame("riftfall", { renderer: "quads" })`. A game that prepares its own art can use `packArt(out, { renderer })` to include only what the selected painter uses.

For more room, list up to 14 PNGs. The first is page 0. Each page can have its own size. Each PNG may take up to 12 MiB, and all the artwork together, including shaders and the background, must fit in 16 MiB before packing.

```json
"presentation": { "atlas": ["assets/tiles.png", "assets/people.png", "assets/letters.png"] }
```

```blood
c.sprite(floor, TILE, 0xffffffff)
c.page(1)
c.put(HERO, rend.Put { x, y })
c.page(2)
c.centered(FACE, "Night falls", 480, 200, 64, 0xffffffff)
c.page(0)
```

An area without a width or height draws nothing, such as a health bar at zero. One with a side below zero refuses the picture, and so does an effect above 1000 or a source outside its page.

Every picture starts on page 0. `page` chooses the page for all sprites and letters that follow, including particles and turned poses. Changing the camera leaves it alone. A page outside the list refuses the picture. Older packet players can draw only from page 0.

Mix pages freely in one draw call. Each page takes four bytes per pixel on the graphics card, plus about a third for its smaller copies. A small page costs only its own size.

| Pages | Each 512 × 512 | First 4096 × 4096, rest 512 × 512 |
| ---: | ---: | ---: |
| 1 | 1.33 MiB | 85 MiB |
| 4 | 5.31 MiB | 89 MiB |
| 14 | 18.59 MiB | 102 MiB |

## Load pictures during play

For a typed game on the web or in a native SDL export, reserve places after the permanent atlas pages.
Put `pictures` beside `presentation` in `export.json`.

```json
"presentation": { "atlas": ["art/tiles.png", "art/people.png"] },
"pictures": { "places": 2, "files": ["art/wood.png", "art/bay.webp", "art/hill.png"] }
```

Here places 0 and 1 are pages 2 and 3. Count the default atlas as one page even
when the game has no atlas file. Use at most 14 pages in all. Each file stays
outside the 16 MiB block. Use a still PNG or WebP up to 12 MiB, with each side
a multiple of 8 up to 4096. WebP can be lossy or lossless. Both can have alpha.

Ask for a file by [number in the world](worlds.md#ask-for-a-picture). A place starts
empty and becomes empty again the tick its request changes. Until the world
hears that the file has arrived, choosing that page refuses the picture. Keep
drawing the old room from one place while asking for the next room in another.

[Optional GPU compression](worlds.md#compress-streamed-textures) is lossy. Blood
builds the levels from premultiplied pixels before compressing each level.
Inspect alpha edges, fine text and sharp color changes on each target before
enabling it. The headless reference uses the original colors. Quad games
can opt into build-time compression for permanent atlas pages with
`presentation.blocks`. Backdrops and single-channel font masks keep their
existing formats.

## Show pictures by name

*Under construction. A page, the Mac player, the portable player and the pictures of `./rend replay` and `./rend check` show a library. `./rend dev` exchanges the rules while the game runs, after which its pictures come again. It asks for a restart when a picture changed. A [signed update](pixels.md#test-a-signed-update-locally) may bring other pictures. The portable player has a library where it has [painted pieces](#paint-parts-of-the-picture). The packages for Windows and Android were built and opened so far, but not played.*

Creatures, items and portraits often come in hundreds, and a picture needs only a few of them. Put each into a file of its own, in one folder of the game, and name the folder in `export.json`.

```json
"library": { "folder": "art/library", "memoryMiB": 64 }
```

Every PNG or WebP in it and in the folders below it becomes a constant in `rend.art`, written by the build with its size. `creatures/wolf.png` is `CREATURES_WOLF`.

```blood
c.art(rend.art.CREATURES_WOLF, rend.Put { x: w.x, y: w.y })
c.art(rend.art.CREATURES_WOLF_WALK[step], rend.Put { x: w.x, y: w.y, mirror: w.left })
c.art_over(rend.art.UI_FRAME, rend.area(8, 8, 120, 40))
```

- `art` places a picture like `put` does with a piece of the atlas, and `art_over` stretches it over an area like `sprite`. Both take turns, tints, flashes, outlines and mirrors.
- Files that end in `_0`, `_1` and so on, or `_00`, `_01`, are frames. The build also writes them as an array under the name without the number, here `creatures/wolf_walk_0.png` and those after it. A gap between them stops the build.
- A name starts with a letter and has letters, digits, `_`, `-` and spaces. A folder takes up to 4,096 still pictures, each with sides up to 2,048. They need no special size, and a player opens those whose sides are multiples of 8 with a little less work and memory. Other kinds of files in it do nothing.
- A misspelled name stops the build at its line, and two files that would get the same constant stop it with both names.
- Atlas pages stay for letters, for what a material reads and for the pictures that are always in view. A game with a library has room for 10 of them, with those of `pictures`.
- It needs the quads renderer.

A picture is a number to the game, 32 bits made from its name. A world can keep one, like `portrait: rend.Picture`, as long as the file keeps its name. **No game learns which pictures are there.** A recording, a replay and a rollback therefore never wait for one.

`./rend replay`, `./rend check` and tests always see every picture whole and sharp.

A player opens a picture when the game first shows it, and keeps it until another one needs the room.

- **While a picture is on its way** its place shows its average color, or nothing if it has holes. That takes a few frames from an offline page or an app and as long as the download from a site. Pictures that are always in view belong in the atlas.
- **`soon_art`** names pictures that will show soon, so that they are there in time. They come once everything in view is there, the first of them first, and take only room that is free or that nothing has shown lately. A game names up to 64. Like `draw` it reads the world and cannot change it.

  ```blood
  fn soon_art(w: World, mut coming: rend.Coming) { coming.add(rend.art.ROOMS_HALL, 400) } // likely to show in 400 ms
  ```
- **`memoryMiB`** limits what lies on the graphics card, from 11 to 512 with 64 as the usual value. It has to hold two layers of 1,024 x 1,024 texels, which take 11 MiB. A picture with a longer side doubles that side of all layers, and the build says when that needs more. A small library takes less than the limit. There are 32 layers at most. With memory for more of them their sides also double if that keeps more of the pictures, so a higher limit never leaves less room. All layers lie beside and below each other in one texture, so a card that has none with sides of 8,192 texels also gets fewer of them.
- **`"blocks": true`** keeps the pictures on the card in blocks of 4 by 4 pixels, a quarter of the bytes, if the card knows any: BC7, else ASTC, BC3 or ETC2. More of them then fit into `memoryMiB`. The player makes the blocks itself, so files and downloads stay as they are. Colors differ a little from the file, most where many that do not lie on a line meet within a block, as in small pixel art. In the test game that is less than a third of a level of 255 on average with BC7 and ASTC, up to 1.4 with BC3 and 3.5 with ETC2. Each side of a picture then takes a multiple of 32 texels on the card, so a library of tiny pictures gains nothing. A kind that the card names but refuses gives way to the next, in the end to pixels. Without the setting, and on a card without blocks, every pixel is as in the file. `./rend replay` always shows it that way.
- **When more is in view than fits**, pictures first leave out copies that are larger than they show. After that the largest become less sharp.
- **A file that fails** leaves only its own place empty, and the player asks for it again after a while.
- **If the native decoder traps**, the player skips that picture until it reopens the library. It keeps decoding the others and retries a picture
  if the only problem was a temporary shortage of memory. The player reuses the decoder's 1.3 MiB of storage. Blood can leave the memory for the
  interrupted record allocated. Once the total loss exceeds 4 MiB, the player stops opening pictures, frees the decoder and its scratch space,
  and writes a warning to the log. Pictures already on screen stay there. Restart the player to reset the count. Reloading the game in
  `./rend dev` keeps the same player process.
- An offline page carries all files, and an app has them in one, `library.bin`, from which it reads one picture at a time. A served page fetches those that it shows, and each keeps its address until its content changes.

## Paint parts of the picture

*Under construction. A page, the Mac player, the portable player and the pictures of `./rend replay` show pieces, also those from
[tiles](#pieces-from-the-tiles-of-a-server). `./rend dev` exchanges the rules while the game runs, after which its pieces are painted
again. It asks for a restart when the painter or its files changed. A [signed update](pixels.md#test-a-signed-update-locally) may bring another
painter. The portable player has pieces on macOS, Linux, iOS, Android and
Windows with an x64 processor, where the computer that exports can compile for the target. An Android package with tiles was played in an emulator with Android 9 so far.
The packages for Windows were built and opened, but not played.*

A map, a long scroll or a page of a book has more pixels than anybody wants to download or keep. A typed game can have such
parts painted while it runs, by a program of its own that works beside it. The game only says which piece it wants where.

```blood
let ground = rend.Piece { place: 4 * row + column, version: w.season, width: 512, height: 512 }
c.piece(ground, rend.area(x, y, 256, 256))
```

The same numbers always mean the same pixels, so a change of what a piece shows needs another `version`. A picture can name
128 different ones. Until something of a piece is there it draws nothing, and an older version stays until the new one is
finished. No world learns which of them is there, and no recording holds them.

A place that needs more than 32 bits can go on in the highest bits of `version`. Then say how many with `placeBits`, or the player
takes two places for two versions of one and shows the wrong one for a while. With `"placeBits": 17` an older version stands in only if its
17 highest bits are the same. With 32 nothing ever stands in, and each new version begins with its draft.

Two more functions of the game answer the player. Neither can change the world.

```blood
fn piece(w: World, p: rend.Piece, mut o: rend.Order) {
    o.data([w.seed, p.place])      // up to 16,384 numbers
    o.file(2)                      // up to 16 of the project's files, as bytes
    o.draft([], 2)                 // first at a quarter of the width and height
    o.final([])                    // then whole. The list names tiles from a server
}
fn soon(w: World, mut ahead: rend.Ahead) { ahead.add(next_page(w), 400) } // likely to show in 400 ms
```

The painter is a package of its own in the game's folder. Its struct is always called `Painter`.

```blood
pub struct Painter { woods: Map<u32, Vec<u32>> }

impl rend.Painter for Painter {
    fn begin() -> Painter { Painter { woods: Map.new<u32, Vec<u32>>() } }
    fn paint(mut p: Painter, job: rend.Job, given: rend.Given, mut out: [u32], mut beside: [u8]) -> rend.Painted {
        // Rows job.from up to job.to, premultiplied RGBA with red in the lowest byte.
        .Color
    }
}
```

The struct stays between jobs, so decoded files and working space belong there. Several painters run side by side, each with its
own struct, and any of them can begin anew at any time. What it keeps may save time but never change a
pixel. The same goes for how many rows a job has. A painter returns `Both` when it also filled `beside`, a second value for
each pixel that only a material sees.

Sometimes only a file says which others a piece needs. Then the painter asks for them itself, with one more function.

```blood
    fn more(mut p: Painter, job: rend.Job, given: rend.Given, mut more: rend.More) {
        if p.index.len() == 0 && given.files.len() == 0 { more.file(1); return }
        if p.index.len() == 0 { p.read(given.files[0]) }
        let wood = p.index[given.data[0].to_u64()]
        if !p.woods.contains(wood) { more.file(wood) }
    }
```

It is called before each stage and again with what it asked for, until it asks for nothing new or for the fourth time.
`given.files` has the files of the order first and then these, up to 16 in all. A file that the painter still has decoded need
not come again.

```json
"pieces": { "painter": "painter", "side": 512, "painters": 2, "memoryMiB": 64, "files": ["art/wood.bin"], "beside": true }
```

`painter` is the folder of that package. No piece may be wider or higher than `side`, a multiple of 8 from 64 to 2048 and 512 by
itself. A larger one ends the picture with an error. `memoryMiB` is what the pieces may take on the graphics card, 64 by itself, and has to hold two of them. `painters` says
how many work at once, 1 to 4 and usually 2. A native player takes fewer if the pieces that wait for the card could fill more than
half of `memoryMiB`. `filesMiB` is the room of each for files as they came, usually 16, and
all that one job asks for has to fit. `stateMiB` limits what else the painter keeps, usually to 16. One that grew beyond it
begins anew for its next job, and its memory is free until then. What counts is looked at after each job, so a single one can take more meanwhile. `files` can list 1,024. A game with pieces has room for 12 atlas pages and picture places, or for 11 with `beside`.

A native player keeps to both numbers in its own way.

- **`filesMiB`**: all files lie in one, `pieces.bin`, and a painter reads them where they are. On macOS, iOS and Linux that file is
  mapped, so its length is no memory that the player holds. The system reads the pages that a painter touches and can drop them again. On Windows
  and Android the whole file is loaded once for all painters, whatever `filesMiB` says. A job that asks for more fails as in a page.
- **`stateMiB`**: Blood counts what a painter asked for and not what it gave back, so a native painter begins anew after the job with which
  it *asked* for more than this. It can never keep more than it asked for. As in a page, what `begin` itself keeps comes on top, because a new
  painter would have it too. So do the rounding of the system's allocator and the player's copy of a job's tiles.
- **Working space counts too**, also when it goes after each job, which a page does not mind. A painter that keeps 1 MiB and asks for another
  1 MiB with each job begins anew after every third one with a `stateMiB` of 4, and works out again what it had. In a test with small pieces that took
  7.5 times as long, and it can be far more if what it keeps is slower to work out. Keep such space in the struct and use it again. Else give a `stateMiB` that is many times what one job asks for.
- **A painter that traps**, such as by an index that is too large, cannot be cleaned up beside the player. Blood does not free what the call
  had, and a page throws its whole memory away instead. So this stage of this piece, with its place, version and size, is never painted again
  until the game starts anew, by no painter. What was shown of it stays, and all other pieces go on with a new painter. The log has the trap with
  its file and line. Once the painters that trapped had asked for more than four times `stateMiB` together, or more than 60 pieces did it,
  nothing is painted any more, and the log says that as well. Each painter that is busy at that moment can still lose what it has. Return
  `.Failed` for data that may be wrong. That gives everything back, and the piece is tried again after a while.

`"blocks": true` keeps the pieces on the card in blocks of 4 by 4 pixels, if the card knows any. More pieces then fit into `memoryMiB`,
and each is there sooner. A painter does nothing for it. The colors differ a little from what it painted: in our test game by less than
one step of 255 on average in finished pieces and by two or three in drafts of an eighth. Each half of an opaque block has colors on a
line of their own, so a road with a dark rim keeps the water beside it. A block suffers most when it has more colors than that, or
several with different alphas. Without the setting every pixel stays as it was painted.

| On the card | With | Else with | Else |
| --- | --- | --- | --- |
| The colors, 4 bytes a pixel | BC7, 1 byte | ASTC, 1 byte | as they are |
| What lies `beside`, 1 byte a pixel | BC4, half a byte | EAC, half a byte | as it is |

A page asks for EAC before BC4, because some phones name BC4 and then lose the card over it. If a driver refuses blocks that it
named, a page never asks for them again and takes the next kind.

A piece of blocks goes to the card whole, bytes go in bands. Chrome on an Adreno 830 loses every block of a cell that does not
begin at its top row, and reports no error. So on a slow device one piece may take more than its share of a frame. One of 512 by 512
is 256 KiB, one of 2,048 by 2,048 is 4 MiB. With blocks keep pieces at 512 or measure them on a phone.

A shader reads a value of 255 beside the colors as at least 254.4. One of 254 can become 255
where its block also has much smaller ones, so leave a wider gap if a shader tells the two apart.

### Pieces from the tiles of a server

A piece can be made of data that lies on a server, cut into tiles. The game names tiles by numbers, and the settings say where they are.

```json
"pieces": { "painter": "painter", "tiles": [{ "address": "https://example.com/{z}/{x}/{y}.mvt", "mostKiB": 512 }], "tilesMiB": 32 }
```

```blood
fn piece(w: World, p: rend.Piece, mut o: rend.Order) {
    let (x, y) = (p.place % 64, p.place / 64)
    o.draft([rend.TileKey { source: 1, z: 4, x: x / 4, y: y / 4 }], 3)
    o.final([rend.TileKey { source: 1, z: 6, x, y }])
}
```

`source` counts the rows of `tiles` from 1. An address without a host begins at the page. All stages of a piece can name 64 tiles
together. A painter gets a job once every tile of that stage is there, and finds them in `given.tiles`, in the order in which the game
named them. Each one has its `key` and its `bytes`.

Players other than a page have no place where an address could begin, so for them each one starts with `https://`. Only this
computer itself, as `http://127.0.0.1` or `http://localhost`, may do without. They fetch with what their system has for it, which is
libcurl on Linux. An Android package asks for the permission to use the network only if its game has tiles.

| What the server says | What happens |
| --- | --- |
| 200 | The painter gets the bytes. Packed ones are unpacked first, also when the server did not say that they are. |
| 204 or 404 | Nothing is there, which is an answer too. The painter gets the tile with no bytes and paints what belongs there. |
| Anything else, or no answer in 30 seconds | The tile is asked for again after 250 ms, then after twice as long each time up to 8 seconds. What was shown stays. |
| More than `mostKiB` once unpacked, 1024 by itself | The tile is refused and asked for again after ten minutes. The console or the log says so. |

Up to 16 are on their way at once. Tiles for a draft in view come first, then the rest in view and then what `soon` named. One that
nobody needs any more is given up at once when another waits for its place, and otherwise after a second, so a camera that turns
back finds it still on its way. Each time that this was too soon, the same tile gets twice as long, so a slow server gets there too. `tilesMiB` is the room for unpacked tiles, 32 by itself, and those that
were not needed for longest leave first. It counts a tile on its way as large as the ones before it were, so for a moment there can be
more. A single piece whose tiles need more gets them all the same. A browser also keeps tiles between two visits as the server
allows, and other players fetch them anew after each start. A server on another host has to allow requests from a page. Tiles
never reach the world or a recording.

Some tiles only make a piece better, such as those beside it when a line should go on across the edge. Name them after `final`.

```blood
    o.final([own])
    o.optional([left, right, above, below]) // up to 32, which count among the 64
```

No draft and no piece waits for them, and nobody fetches them for this piece. The painter gets those that are there at that moment, after the
tiles of `final`, and finds out by their `key` which ones they are. All rows of a job get the same. When more have come because other
pieces needed them, the finished piece is painted once more with all that it had and the new ones. It shows as it was until the new one is
whole. That happens only after everything else was painted, waits while more of them are on their way for something in view, and at
most once for each optional tile. It never fetches one again, so a piece whose own tiles have left stays as it is. Since the same
numbers can then mean two pictures, these should differ in no more than what a player may miss.

Often a painter sees in its own tile that one beside it makes no difference, for example when no line reaches that edge. A `misses` beside
`paint` says so. It is called for each optional tile that was not there, right after the finished piece. A piece that misses none of them
is never painted again for one, and nothing waits for the others.

```blood
    fn misses(mut p: Painter, job: rend.Job, given: rend.Given, key: rend.TileKey) -> bool { p.reaches(given.tiles[0], key) }
```

`rend.Order.new(piece)` makes an order in a test. `order.tiles(stage)` reads the tiles of a stage, from 0 to 2 for the drafts and 3 for
the finished piece. `order.options()` reads the optional ones.

[Mosaic](../tests/games/mosaic) is a small game with such pieces.

### What only stands in

A game draws something under its pieces for the time until they are there, such as an overview or a starting picture. Later the pieces
hide all of it, and the graphics card still paints every pixel of it in every picture. With `"covers": true` in `pieces` a game can say what
that is, and the player leaves it out while nobody could see it.

```blood
let under = c.drawn()
c.material(DUST, rend.area(0, 0, 640, 360), w.seed)
c.piece(overview, all)
c.stand_in(under)      // everything drawn since `under` only stands in
let slabs = c.drawn()
for one in near { c.piece(one.piece, one.area) }
c.opaque(slabs)        // the pieces drawn since `slabs` hide what is under them
```

`opaque` is a promise that nobody checks: once such a piece is finished, every texel of a `piece` has an alpha of 255, and the shader of a
`piece_material` returns an alpha of 1 everywhere in its area. A broken promise shows black instead of what stood in. Drafts need not be opaque.

A quad that stands in is left out only if marked pieces hide each pixel of the screen that it could touch. Several may do so together. The player
counts in whole pixels of this screen and keeps a margin for the rounding of a shader, so a border that might leave a gap counts as one.
In all of these cases it draws the quad as before:

- One of the pieces is missing, a draft or an older version, was put off the card or went with a lost one.
- A piece is turned, cut by a clip box, tinted with an alpha below 255 or not marked.
- A quad that stands in was drawn after the piece. Draw all of them first, also those for several places.
- The quad that stands in is turned or has soft edges, and the pieces do not hide the whole stage.
- Borders of neighbors lie too close to the middle of a pixel. With places between the pixels that happens now and then.
- The pieces take more than 128 quads or lie so scattered that looking through them would take long.

A piece that stands in counts as shown all the same. It keeps its place on the card and is there at once when a hole opens. No world
learns what was left out, and the picture is the same to the last bit. The rest of the picture stays in its order, so `dusk` and lights work as before. `./rend replay`,
`./rend check` and `--paint` always have everything, so `--paint` counts more than a page paints. A host leaves things out by calling
`rend_desk_cover` after `rend_desk_settle`, with the size of its framebuffer. Pages, the Mac player and the portable player do. One that does
not draws everything, and so does a player with a module that has no such call.

[Atrium](../tests/games/atrium) has a floor that fills the stage and samples that each have a place of their own. At rest a page or a native player
paints the stage once instead of three times. The look at the list goes through the marked pieces at most 512 times, needs no memory between
pictures and adds
2 KB to the packed page. A game without the setting stays the same to the last byte.

### Pieces in the pictures of a recording

`./rend replay --frame` and `--sheet` always show every piece whole, however long a player waited for it. They run the same painter,
one job for each piece. These pictures never ask a server for anything. A piece made of tiles is painted as if the
server had said that nothing is there, and the command says so. `./rend check` looks for flashes in the same pictures.

A player shows a piece once it is ready, so two players can show different pictures at the same input. `./rend pace` therefore
does not compare its last picture for such a game, and `--evidence` refuses it.

## Draw from the world

For a world of words, define `draw` with the arguments of `paint` and replace its final argument by `mut frames: [rend.Canvas]`. Draw into `frames[0]` and return 1 for a complete picture. The session begins and finishes this one borrowed list. It selects the visible practice world, history and backdrop just as for pixels. A refusal or overflow keeps the picture due.

If the game's own resources need different handling for quads, define `prepare_quads` with the same arguments as `prepare` for the selected backdrop setting. Both get just the game's part of the archive. The player owns the textures and shaders. See [Riftfall's painter](../examples/riftfall/src/quads.blood).

A typed world's callback takes the Canvas directly.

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
| `put` | A piece of the atlas around a point, with `scale`, `turn`, `wide` to squash or stretch it, `color`, `flash`, `mirror` and `add`. `sharp` keeps the edges of pixel art. |
| `sprite` | A piece of the atlas over an area, with optional `flash`, `outline` and horizontal `mirror` |
| `solid`, `ellipse`, `ring`, `glow` | A shape over an area |
| `bar`, `line`, `disc` | A shape around a point or between two, with soft edges |
| `round` | A [box with round corners](#round-corners) or its frame, with soft edges |
| `backdrop` | The background picture over an area |
| `text`, `words`, `paragraph` | [Text](#text) |
| `dusk`, `light` | [Darkness and lights](#light-and-dark) |
| `material` | An area that the game's [own shader](#a-shader-of-your-own) fills |
| `look`, `stage` | Where the following calls count from |

A camera has a place, a `zoom` and a `turn`. What it cannot see takes no room in the list. Colors are `0xRRGGBBAA`. Angles are in 65536ths of a circle, clockwise. `rend.sin`, `rend.cos`, `rend.bearing` and `rend.distance` take and give whole numbers, the same on every device, so rules may use them too.

For a pixel art atlas, `"sharp": true` in the quads presentation sets `sharp` on every `put`. The GPU then needs only the original atlas. Leave it off for smoothly filtered sprites or a custom fragment shader, which can sample smaller copies.

**Set `"outlines": false` in the quads presentation if no sprite ever has an `outline`.** An outline reads the atlas eight more times. A graphics card keeps room for them in every sprite and letter, also where `outline` is 0. In a game with 14 pages, a tenth of the drawing time went there. Every headless picture then refuses an outline, so a test finds one that you forgot. `./rend pace` says when a run shows none.

Nothing outside a source is ever read, so neighbors in the atlas cannot bleed in. A picture that turns or moves needs a soft edge of its own. Leave one empty texel around it, inside the source. If it is ever drawn with fine filtering smaller than its painting, its source should also start and end at a multiple of 8.

Use `sprite` and `solid` for tiles and floors. Areas that share an edge in the world share it on the screen, whatever the camera does. `put`, `bar` and `line` have soft edges, and two of those side by side let a little of the ground through.

## Round corners

Set `"round": true` beside `quads` in `presentation`. Leave it out to keep both the drawing loop and the shaders free of it.

```blood
c.round(rend.area(20, 20, 280, 120), 12, 0x131b31ff)            // a panel
c.round(rend.area(20, 20, 280, 120), 12, 0xd0ab62ff, 2)         // its frame, 2 thick from the edge inwards
c.round(rend.area(40, 80, 96, 40), 20, 0x3a9d5dff)              // a button like a pill
```

The radius is in units of the camera like the area, and half of the smaller side is the most that counts. Each box is one quad, with any color and alpha, so a translucent one has no seams. A frame is one more, and costs a graphics card as many pixels as the whole box, so do not put one around the whole screen. Use `solid` where nothing is round. A large opaque `solid` also lets the list leave out what it hides, which a round box never does, because its soft edge lets some of that through. Put one inside a large round panel if much is going on behind it. Older packet players refuse these boxes.

A package asks for it with `"needs": ["round"]` in its `rend.json`, and its games have nothing to set.

## Clip to a box

Set `"clips": true` beside `quads` in `presentation`. Leave it out to keep both the drawing loop and the shaders free of clip tests.

```blood
// A window onto 10,000 rows. scroll is the number of pixels already past the top.
c.clip(rend.area(20, 40, 280, 240))
let first = scroll / 20
let end = std.num.min((scroll + 240 + 19) / 20, 10000)
for i in first..end {
    let _ = c.number(FACE, i.to_u32(), 28, 40 + i * 20 - scroll, 18, 0xffffffff)
}
c.unclip()
```

A clip cuts everything drawn after it to the box, including particles, letters, outlines and a game's own material. Only the part inside every open box shows. `unclip` closes the last box. Each picture starts without any open. An extra `unclip` refuses the picture.

Give the box in stage pixels or in the units of the current camera. Use a positive width and height. Open it with no camera turn. To see a turned world through a window, open the window first, then turn the camera. The box stays where it was on the stage.

The list checks each quad against the box in stage pixels, allowing half a pixel for a soft edge. It leaves out a quad outside the box and gives one inside no clip number. Ask only for rows near the window so the game spends no time laying out the rest.

A picture can have 255 different boxes and as many open at once. With [numbers of its own](#numbers-for-one-picture) it can have 253 different ones. Equal intersections share a number. One too many refuses the picture. Older packet players refuse clips.

`light` and `dusk` still light the whole scene. Their small picture is smoothed over the stage, so it cannot give a hard edge. For a light that stops at the window use `glow` with `add` after dusk.

### Scroll it with a finger

[`rend.Scroll`](../engine/src/scroll.blood) is a list that follows a finger, goes on after a flick and stops at both ends. Keep one in the world for each window. All its lengths are 64ths of a stage pixel, apart from how far a finger went.

```blood
fn fingers(mut w: Self, list: [rend.play.Finger]) {
    for f in list {
        match f.phase {
            .Landed => { w.stopped = if w.scroll.hold() { 1 } else { 0 }; w.last = f.y },
            .Down => { w.scroll.drag(f.y - w.last, most(w)); w.last = f.y },
            _ => w.scroll.let_go()
        }
    }
}
fn step(mut w: Self, input: rend.play.Input) { w.scroll.tick(most(w)) }
fn draw(w: Self, before: Self, blend: u32, mut c: rend.Canvas) {
    let top = w.scroll.between(before.scroll, blend)
    ...
}
```

`most` is the height of the list without that of its window. **Draw only the rows inside the window**, and let a press count only while the finger stayed within a few pixels of where it landed. `hold` says whether the finger stopped a list that was moving, and such a touch should press nothing. `reveal` brings one row into the window, for a keyboard or a controller.

## Text

Letters are sharp at every size and turn, and come from the atlas like any sprite. Put a font into free space there once:

```sh
npm --prefix tools/art ci --omit=dev
./rend font latin examples/game/assets/atlas.png '{"x":0,"y":512,"w":512,"h":512,"namespace":"game"}' > examples/game/src/face.blood
```

The install supplies two Fontsource families. The native Blood command reads the WOFF2 directory, decompresses Brotli, reconstructs the quadratic outlines, measures the supported kerning pairs, rasterizes the glyphs and computes their signed distances. The tools target the pinned subsets. For a font supplied directly in a game recipe, use a [TrueType file](pixels.md).

The atlas grows when the area reaches past it, and everything else in it stays. The Blood file holds the constant `FACE`, which `namespace` makes complete. Without it the command prints the constant alone, to paste. `family` and `weight` choose a font from `tools/art/package.json`, by default Fira Sans at 600. It covers ASCII and À to ÿ. List others in `more`, such as `"“”’…—€"`. `em` is the size of the letters in the atlas. The default of 48 texels suits text of 12 to 200 pixels. All 159 letters use 512 by 503 texels. A new 512 by 512 font-only PNG takes about 88 kB. With `em` set to 40, the letters use 512 by 394 texels and the PNG takes about 73 kB. The corners get rounder in large letters.

For a dedicated Latin atlas, `"sharp": true` in the quads presentation avoids allocating smaller copies. The distance shader always reads level zero. A 512 by 512 RGBA texture then takes 1 MiB. The switch also affects every sprite, so leave it off on a mixed atlas that needs smooth downscaling.

To stamp outlined capitals for `Canvas.text` into an existing image, run `./rend font letters atlas.png '{"x":0,"y":0,"w":20,"h":27,"columns":18}'`. It prints a `rend.Letters` value. Both atlas commands replace only the selected rectangle and publish the finished PNG atomically.

```blood
c.centered(FACE, "Night falls", 480, 200, 64, 0xffffffff)
let x = c.number(FACE, w.score, 20, 20, 32, 0xffffffff)
let _ = c.text(FACE, " points", x, 20, 32, 0xffd98aff)

let title = rend.Words { x: 940, y: 20, size: 48, side: .Right, color: 0xffd98aff }
let _ = c.words(FACE, "Outline", rend.Words { weight: 900, color: 0x401020ff, ..title })
let _ = c.words(FACE, "Outline", title)

let high = c.paragraph(FACE, "What someone says, in as many lines as it needs.", 300, rend.Words { x: 20, y: 400, size: 20 })
```

`y` is the top of the line, and its small letters stand on `y + size * 78 / 100` or so. `words` draws one line from its left end, around its middle or up to its right end, with `turn`, `weight`, `soft` and `apart`, the space after each letter in thousandths of the size. It returns the width. `paragraph` breaks text at spaces and newlines, takes the same settings and returns its height. `FACE.width` and `FACE.height` measure without drawing. A character that the font lacks shows as an empty box. Nothing here allocates. Text takes one quad for each letter that shows, and an outline or a shadow as many again.

Text that the world keeps in a buffer of fixed size needs no `str`. Give the slice to `words`, `paragraph`, `height` and `fit`, and measure it with `measure`. A byte that is not UTF-8 shows and measures as one box. `std.text.from_utf8_slice` copies the text and allocates once it is longer than a few bytes.

```blood
let line = w.line[..w.used.to_u64()]
let wide = FACE.measure(line, 24)
let _ = c.words(FACE, line, rend.Words { x: 240 - wide / 2, y: 60, size: 24 })
```

A [screen reader](worlds.md#let-someone-read-the-screen) takes the same slice. [Ticker](../tests/games/ticker/src/ticker.blood) does all of it.

`"$value"` writes a number, also as part of a line, and needs no memory of its own up to 23 bytes.

The font needs `"renderer": "quads"`. Older renderers refuse the picture. They have the painted capitals of [letters.blood](../engine/src/letters.blood), which `text`, `centered` and `number` draw as well.

### Japanese, Korean and Chinese

For a web game, keep the Latin font in the atlas and [load pictures](#load-pictures-during-play) of square letters as you need them. The fonts take 290 MB on disk, so they come apart from the other art tools. From the game's folder run

```sh
npm --prefix ../../tools/art/noto ci
../../rend font squares art '{"language":"jp","namespace":"game","letters":"新しい冒険を始める"}' > src/jp.blood
```

Use your package name for `namespace`. The second command writes numbered WebP files, prints their paths on standard error and writes the constant `JP` into the Blood file. Put the paths in `export.json` in that order.

```json
"presentation": { "squares": true },
"pictures": { "places": 2, "fonts": true, "files": ["art/jp-1.webp"] }
```

Set `pictures.fonts` only when every streamed file is a square-letter page. Blood extracts the alpha mask at build time. Both served and offline games deliver compressed row differences, so the worker can recover the mask without a browser bitmap or a color canvas. WebGL stores it in one R8 level. The letter shader reads that level at every size. A full page at the default settings is 992 × 992 and uses 984,064 bytes of texture storage. Static atlases keep their colors. Leave the flag out when a streamed page can also supply a sprite or a material. These settings leave the picture numbers and the recording protocol unchanged.

- Choose `jp`, `kr`, `sc` or `tc` for Noto Sans Japanese, Korean, simplified Chinese or traditional Chinese. The default `weight` is 500. `name` changes the constant's name.
- List just the square characters in `letters`, including punctuation. The tool names any it cannot paint. For chat, replace `letters` with `"set":"all"` for all the square letters in that font, or `"set":"hangul"` for the 11,172 Korean syllables. Use precomposed letters.
- `first` gives the number of the first picture, by default 1. For a second language, start after the last file already in the list. Keep the same numbers when updating a game. Changing which picture holds a letter can end old recordings.
- `em` is the size in texels, by default 40. Six more texels on each side leave room for the distance to the edge. The tool fits whole cells within `side`, by default 1024. It trims unused rows and rounds each side up to a multiple of eight.

Keep `pages: rend.Pictures = rend.Pictures {}` in `World` and add [the two picture callbacks](worlds.md#choose-which-files-to-keep). Count every visible line in `step`, including the bytes you kept from [typed](worlds.md#let-someone-type).

```blood
let need = rend.Needs {}
need.text(JP, "新しい冒険を始める")
need.text(JP, w.line[..w.used.to_u64()])
w.pages.choose(need, w.tick)
```

In `draw`, choose the atlas page for the Latin letters. Drawing a square leaves that choice alone.

```blood
let face = rend.Font { squares: JP, ..FACE }
c.centered(face, "A1  新しい冒険を始める", 256, 40, 20, 0xffffffff)
let _ = c.words(face, w.line[..w.used.to_u64()], rend.Words { x: 20, y: 80, size: 20 })
```

For several languages, use the same choice in both calls. The same character can look different in Japan and China.

```blood
let face = rend.Font { squares: match w.language { 2 => KR, 4 => SC, 8 => TC, _ => JP }, ..FACE }
```

Each square takes one full step on the same baseline as the Latin letters. A square still on its way leaves a gap. A character missing from both fonts shows a box. `width`, `height` and `fit` give the same answers before and after a download. `words`, `paragraph`, `height` and `fit` also accept a slice of UTF-8 bytes, and `measure` is `width` for one.

`paragraph` and `fit` can break between ideographs and kana. They keep an opening bracket with what follows, and closing marks and small kana with what precedes, even if that group is wider than the line. Korean and Latin break at spaces. A word longer than the line is cut. This draws horizontal text without shaping or ruby.

**Cost.** The table in the module takes six bytes per character, 18,000 for 3,000 letters and 42,000 for 7,000. The tool packs Fontsource's common groups first. A full default page holds 361 letters. Two resident 992 × 992 pages with `pictures.fonts` take 1.88 MiB of texture data together. The general color path takes 4.99 MiB per page including smaller copies. The worker also needs temporary space during [decoding and upload](engineering-plan.md#font-memory-budgets). These are the compressed mask bytes for the first two full pages of each common group at the default size, before base64 encoding in an offline game.

| Language | First 361 letters | Next 361 |
| --- | ---: | ---: |
| Japanese | 160,575 | 185,064 |
| Korean | 123,192 | 130,669 |
| Simplified Chinese | 162,690 | 186,947 |
| Traditional Chinese | 172,357 | 197,986 |

A line with rare letters may ask for many more files. Watch `w.pages.short`. A served game fetches only the files it asks for. An offline export carries them all. See [the four menus and chat](../tests/games/library/src/library.blood) and [the test that makes their pictures](../tools/checks/src/squares.blood).

## Light and dark

`dusk` darkens everything drawn before it. A channel of `0x80` leaves a color alone, 0 is black and `0xff` doubles it. `light` brightens that dark around a point, wherever in the list it stands, and light and dark together never do more than double a color. What is drawn after `dusk` keeps its own colors, so words and buttons belong there. A second `dusk` takes the place of the first.

## Let a device choose how much to draw

A picture that is rich on a new laptop can be too much for an old phone, and movement that delights one player makes another one sick. Both are choices of the device and the person, so the host keeps them. **The world never sees them.** A recording has the same inputs, events and hash at every setting, and anyone can watch it at theirs.

```json
"presentation": { "quads": 2048, "detail": true }
```

```blood
if c.detail() != .Low { mist(mut c) }        // decoration
let sway = if c.calm() { 0 } else { time }   // movement that carries no news
```

`c.detail()` is `.High`, `.Balanced` or `.Low`. `c.calm()` is true for someone who wants less motion. Only a game with `detail` in its `export.json` has them. Any other is built from the same text as if they did not exist, to the last byte, and does not compile once it asks. `c.choose(.Low, true)` sets both for a test.

**Take away decoration first.** Mist, far layers, reflections, glows and idle movement can go. Everything a player acts on looks the same at every setting and stays where it is: the hero, hazards and their outlines, pickups, the light that says how things stand, words, numbers and buttons. Calm stops shaking, swaying and drifting. It never stops a thing whose movement is the game.

| Host | Detail | Calm |
| --- | --- | --- |
| Web page | A slider in the settings, kept in the browser. Until someone moves it, the page [chooses](#less-detail-by-itself) | A box in the settings. It starts as the system's reduced motion says |
| Mac player | `.High` | As the system's reduced motion says |
| `./rend replay --frame` and `--sheet` | `--detail high`, `balanced` or `low` | `--calm` |
| Other players | `.High` | false |

A host passes the choice to `rend_draw` in the upper half of `alpha`. Bits 0 to 15 are the way between two ticks, 0 to 256 as before. Bits 16 and 17 are 0 for high, 1 for balanced and 2 for low. Bit 18 is calm. Any other bit or the value 3 refuses the picture, and so does every bit above 15 in a game without `detail`. The rest of the call and the list stay as they are. No renderer needs to know.

### Less detail by itself

A page starts with high detail on a computer and balanced on a device whose main pointer is a finger. When too many pictures come late it goes one step down, and later perhaps another. It never goes up again during a visit, and the next visit starts anew. The slider shows where it stands. Whoever moves the slider has decided: from then on, and on every later visit, the page changes nothing.

`rend.ease` in `engine/src/detail.blood` decides, from the time between pictures alone. A picture is late after more than 23 ms, so 48, 60 or 120 pictures a second are all quick enough. A stretch of 120 pictures is bad with 30 late ones, and two bad stretches in a row cost one step. A game that stays at 20 pictures a second has less detail after three seconds. The first 45 pictures after a pause or a change do not count, and neither does the time in which the picture stays the same. A browser that saves power may give no more than 30 even pictures a second. Such a visit loses one step and keeps the other.

A late picture has other causes too, such as a slow tick or another program. Less detail then helps less or not at all. `./rend pace` stays at the detail it began with, so that one measurement describes one picture. On a phone that is balanced.

## Water that mirrors

The package `water` draws the pond below a shore: what stands on the bank upside down, broken light under a lamp and a moving surface. Name it in `package.blood`. Its shader and the detail of the last section come [with it](#a-package-with-a-shader). A game that does not name it gets none of it.

```blood
Package { name: "moth", caps: [], deps: [Dep { name: "rend" }, Dep { name: "water" }] }
```

```blood
let pond = water.Water { level: 230 * 256, unit: 256, time } // time from rend.moment
c.solid(rend.area(0, 230 * 256, 640 * 256, 130 * 256), 0x0a2a38ff)
pond.mirror(mut c, TREES, trees)   // the same rend.Put that drew them above
pond.lamp(mut c, x, 60, 0xffc56ac0)
pond.surface(mut c, rend.area(0, 230 * 256, 640 * 256, 130 * 256), 0x9fe0dcff)
```

| | High | Balanced | Low |
| --- | --- | --- | --- |
| `mirror` | One material. It bends every row and thins where waves break | The sprite in up to 12 strips that sway | In up to 4 strips at rest |
| `lamp` | 9 flat glows that sway | 6 | 3 at rest |
| `surface` | One material with bright crests | A glint every 60 pixels that drifts | One every 180 at rest |

**These rules hold for every tier.** `level` is the y of the shore in units of the camera, and `unit` how many of those make a pixel, as in `look`. A point that is `d` above the shore appears `d` below it. What would appear above the shore is cut off, to a whole texel, and so is what lies deeper than `reach`. The mirror image has `tint` multiplied into it, and its alpha falls in a straight line from that of `tint` at the shore to 0 at `reach` pixels below. A material has few bits, so colors keep 16 steps in each channel and 32 in alpha, `reach` goes in steps of 16 up to 240 and `waves` in steps of 64 up to 448. A row `d` pixels below moves sideways by `waves / 256` times a sum of two sines of `d` and `time`, which is 0 at the shore and at most 1 + `d` / 14 pixels. So neighboring pieces bend together and no seam opens. With `c.calm()` the time of the water stands still. Balanced and low use only sprites and glows, so the [reference](#what-every-pixel-looks-like) defines every pixel of them. Their strips are at least 8 and 24 pixels high, and each has the alpha that belongs to its middle.

A piece with a `turn` keeps it in the mirror. It is drawn as one sprite at every tier and is not cut at the shore, so draw the bank or the hull after it. A piece with `add` is never a material. `flash` does not count in the mirror. Give `surface` all of the water and not only what the camera sees, because the crests keep their place in the area. A camera with a `turn` tilts the whole pond and is not supported.

Water needs no copy of the screen. It mirrors what you hand it, so leave out what nobody would miss. In the browser each run of materials is one more draw call. Mirror everything first, then draw the lamps and then the surface. The retired Duskmere example mirrored each tree next to the tree at first and needed 53 draw calls for a picture. One pass for all reflections made it 9.

## A shader of your own

Water, a waving flag or a road to the horizon need their own formula for every pixel. Name a file in `presentation`, such as `"fragment": ["water.frag"]`, and define one function in it.

```glsl
vec4 material(int which, vec2 uv, uint data, vec2 effects) {
    float wave = 0.5 + 0.5 * sin(uv.x * 40.0 + uTime * 2.0);
    return vec4(vec3(0.1, 0.3, 0.5) * wave, 1.0);
}
```

`c.material(0, area, data)` draws an area with it. `which` tells several materials of one game apart, `uv` runs from 0 to 1 over the area, and `data` and `effects` are what the call passed. Return a color multiplied by its alpha. `uTime` is the clock of the scene in seconds, so a paused or replayed tick looks the same. `uBack` is the background picture. The language is GLSL ES 3.00, and `./rend` translates it for Metal.

Give your materials the numbers from 0 up. Packages take theirs from 127 down.

**Take noise from whole numbers.** The usual `fract(sin(dot(p, k)) * 43758.5)` keeps only the last digits of a sine, and every graphics card rounds those in its own way. So grain, stars or cracks look different from one device to the next. Whole numbers are the same everywhere.

```glsl
/** A number from 0 up to 1 for a cell, such as uvec2(uv * 64.0). */
float noise(uvec2 cell) {
    uint n = (cell.x * 1597334677u) ^ (cell.y * 3812015801u);
    n = (n ^ (n >> 15u)) * 2246822519u;
    return float((n ^ (n >> 13u)) >> 8u) / 16777216.0;
}
```

A cell counts from 0, so add an offset before `uvec2` if a place can be negative. When `./rend` packs a shader of yours with the usual form in it, it prints the file and the line. It knows only that spelling and builds the game all the same.

To change how a picture looks, such as a map under a lantern, give the material a piece of the current page as its last argument.

```blood
c.page(place)
c.material(1, area, lantern, 0, 0, .Some(rend.Rect { x: 0, y: 0, w: 1024, h: 1024 }))
```

```glsl
vec4 seen = atlas(vAt.zw, vSize.z); // the piece as a sprite would show it, at its own size
```

In a browser the materials have a program of their own, so sprites and letters do not pay for a long one. Each change between the two in the list costs a draw call. Draw materials that do not overlap one after the other.

If your game already groups its materials into layers, put `#define REND_ORDERED 1` on its own line in the shader. A fixed WebGL export can then upload the Blood list directly, without sorting it or allocating a second list. Each switch between a custom material and a built-in shape or sprite starts another draw call. Leave the line out when many materials alternate with text or sprites. The default player can batch those that do not overlap. Live previews and shaders with `REND_SPLIT` keep the full sorter.

A phone's graphics card reserves room for the longest way through a program, for every pixel that the program draws. So when one short material covers the whole screen and others are long, part them. Give the short ones the higher numbers and name the first of them. The browser then builds two programs, and everything else keeps one with all of it.

```glsl
#define REND_SPLIT 100
#ifndef REND_ABOVE
// what only the materials below 100 need
#endif
#ifndef REND_BELOW
// what only those from 100 on need
#endif
```

`material` needs the same around its own branches. **Area decides where a material belongs, not what it is about.** A game with 50 materials had the red edge of the screen at low health and the cracks over it among its plates. Moving those two short ones to the map's program took a quarter off the drawing time of a software card without changing the picture. [`./rend pace`](games.md#measure-how-smoothly-it-runs) names the materials that cover the most. Natively every quad runs through one program, so keep a costly material short when the picture also has a crowd.

## Pictures that repeat

Water, sand and cloth need noise that goes on in every direction. Name up to 8 pictures for it in `export.json`, and a material of the game or of a package reads them with `repeated`.

```json
"presentation": { "fragment": ["sand.frag"], "repeats": ["art/grain.png", "art/ripple.png"] }
```

```glsl
vec4 grain = repeated(0, uv * 4.0, 0.0); // the first picture, four times across the area
```

`vec4 repeated(int which, vec2 at, float level)` counts the pictures from 0. `at` goes from 0 to 1 once across a picture and may be any number. The four channels are plain numbers from 0 to 1, whatever alpha says, so each can hold something else. Between four texels it mixes smoothly.

`level` chooses a smaller copy, as `textureLod` does: 0 is the picture itself, 1 is half as large, and so on down to one texel. Pass the logarithm of how many texels fall on one pixel of the screen, or 0 where the picture is never shrunk. With a level that is too low distant noise flickers and a phone reads more memory.

Each file is a PNG with 8 bits for red, green, blue and alpha, square, with sides of 64, 128, 256, 512 or 1024 pixels, and all have the same size. They travel in the package and stay in memory with their smaller copies: two pictures of 512 take 2.7 MiB of the graphics card. A page keeps only their files beside that. It first asks the browser whether an `ImageBitmap` keeps two known pixels. That of WebKit on Linux loses colors under a small alpha, so there the page opens them as image elements, and a site with a `Content-Security-Policy` has to allow `img-src blob:` for them. A game with them has at most 11 pages of the atlas, counting `pictures.places`, because a phone's shader may read only 16 textures.

## Numbers for one picture

A lamp that follows the player, weather that comes and goes, a wash over the whole land: a material often needs a few numbers that change with every picture and belong to no single quad. Set `values` in `export.json`, beside the shader that reads them.

```json
"presentation": { "fragment": ["paper.frag"], "values": true }
```

The game gives up to eight whole numbers while it draws. Each has 32 bits, and what they mean is up to you.

```blood
c.value(0, x | y << 16)      // the middle of the circle, in stage pixels
c.value(1, radius)
```

`Canvas.value` works anywhere between the start and the end of a picture. The last call for a number counts for the whole picture, also for quads drawn before it. A number that nobody gave is 0, and none stays for the next picture. A number above 7 refuses the picture. Without `values` the function is not there and the build stops.

A shader of the game, a material of a package and [the look of a package](#finish-the-shader-of-a-package) all read the same eight.

```glsl
vec2 middle = halves(value(0));              // two numbers of 16 bits, the low one first
float far = length(spot() - middle);
float lit = 1.0 - smoothstep(0.8, 1.0, far / float(value(1)));

vec2 halves(uint n) { return vec2(n & 65535u, n >> 16u); }
vec2 signedHalves(uint n) { return vec2(ivec2(uvec2(n << 16u, n)) >> 16); }
```

`uint value(int which)` is the number. `vec2 spot()` is the middle of the pixel in stage pixels from the top left corner of the stage, with y down. It says the same in WebGL, Metal, OpenGL and the CPU picture, whatever the size of the window, the camera or the turn of the quad. Do not use `gl_FragCoord` for this, which counts other pixels and starts at another corner. A camera moves the world and not the stage, so give the place after the camera, or the camera as one of the numbers.

A material changes only what it draws itself. To take the color out of land and water, let the materials of both read the same numbers. The result of a material has its alpha already multiplied into red, green and blue.

The numbers belong to the picture. They are in no world, recording or message, so derive them from the world when you draw. A picture whose numbers all stay the same can [rest](#let-a-still-picture-rest), and a changed one draws it again. They travel in front of the [clip boxes](#the-list), so they add no buffer, texture or draw call. With `clips` a picture has 253 boxes left. A game without `values` does not change.

[Loupe](../tests/games/loupe) is a small example: a magnifier over an old sheet, with a soft edge, a ring, a wash and drifting dust.

## A package with a shader

A package can bring materials that any game may use. A game names it in `package.blood` and calls its functions, and the build does the rest: it adds the shader, hands out the numbers and switches on what the package needs. Put a `rend.json` beside the `package.blood` of the package.

```json
{ "shader": "rug.frag", "materials": 2, "needs": ["detail"], "settings": { "fringe": false, "threads": 4 } }
```

| Key | Meaning |
| --- | --- |
| `shader` | A `.frag` file in the folder of the package |
| `materials` | How many it draws, 1 to 32 |
| `needs` | What it switches on in `presentation`: `detail` or `round` |
| `settings` | What a game may choose, with the usual values: true, false, a whole number up to 65535, or `""` for a [file of the game](#finish-the-shader-of-a-package) |

The shader defines one function with the name of the package, so that cannot be a word that GLSL keeps for itself, such as `filter` or `patch`. `which` counts its own materials from 0.

```glsl
vec4 rug(int which, vec2 uv, uint data, vec2 effects) {
    float thread = fract(uv.x * float(RUG_THREADS));
    return vec4(vec3(which == 0 ? thread : 1.0 - thread), 1.0);
}
```

All shaders of a game are one text in the end. So every name at the top of the file begins with `rug` and a capital letter, or with `RUG_`. The build refuses another one with its line.

`src/rug.blood` holds a line for the first number and one for each setting, with exactly the usual value. The build writes the real ones there.

```blood
const MATERIAL: u32 = 0
const FRINGE: bool = false
const THREADS: u32 = 4

pub fn draw(mut c: rend.Canvas, to: rend.Area) { c.material(MATERIAL + 1, to, 7) }
```

A game changes a setting in its `export.json`. The shader sees `RUG_THREADS` as a number and `RUG_FRINGE` as 1. A setting that is false is not defined, so `#ifdef RUG_FRINGE` leaves its code out.

```json
"presentation": { "packages": { "rug": { "fringe": true, "threads": 9 } } }
```

Numbers go from 127 down in the order of the names, so two packages never meet, and the game's own `material` needs no change. In a browser packages get a program of their own beside the game's, so a long shader of one does not slow the pixels of the other. A game that already divides its shader with `REND_SPLIT` keeps its division, and the packages are in the upper part.

### Finish the shader of a package

A setting whose usual value is `""` lets a game bring a part of the shader itself, such as the colors. The game names one of its own `.frag` files, and the build puts it right behind the shader of the package, in the same program. Its names follow the same rule. The shader sees that `RUG_LOOK` is defined, declares the function that it expects and leaves its own out.

```glsl
#ifdef RUG_LOOK
vec4 rugLook(vec2 at); // in a file of the game
#else
vec4 rugLook(vec2 at) { return vec4(at, 0.0, 1.0); }
#endif
```

```json
"presentation": { "packages": { "rug": { "look": "carpet.frag" } } }
```

The Blood file of the package needs no line for such a setting.

## Let a still picture rest

For a flat background, start with a plain opaque solid exactly the size of the stage. When the stage fills the surface, Metal, OpenGL ES, OpenGL and WebGL can use its color to clear the surface and skip shading that rectangle. A clip, rotation, soft edge or letterbox bars keep the ordinary draw. The area estimate in `./rend pace` counts the original list, including that rectangle.

Draw opaque scenery in front of any particles it hides. After the game finishes drawing, the Blood session walks the list backwards. It remembers up to eight opaque panels at a time and removes straight glows and hard solids that fit entirely behind one. Only a later draw can hide an earlier one. The remaining draws keep their order, including which ones receive light.

A panel is a straight, unclipped `solid` covering at least 1/64 of the stage after at least 16 earlier draws. An alpha of 254 is already too low. Two panels with the same top and bottom can join if they overlap even after allowing 1/16 of a stage pixel inside each edge. The same goes for matching left and right sides. For offset panels that still overlap after both insets, the rows they share span both widths. Likewise the columns they share span both heights. Blood keeps the largest of these bands to test for complete coverage. It never trims a visible edge against a band. A shared edge alone leaves both panels separate. Gaps and missing corners stay visible. Only a single panel covering the full stage can also hide soft and turned shapes.

With five or more panels, the session checks two opposite corners of a shape in a 32 × 32 grid. Any panel that hides the whole shape or covers a whole edge must contain at least one of those corners. If both cells are empty, the session skips the search. A marked cell only triggers an exact check. The grid, eight panels and one shared band use 272 bytes of temporary storage together.

This happens before upload and after the list has to fit. Budget room for every draw. `Canvas.drawn()` while drawing counts the accepted calls, and `./rend pace` measures the resulting list.

Large glows have fully transparent corners. Metal, OpenGL and WebGL can leave those corners outside the triangles they draw. For lists of at least 128 quads, the renderer samples eight evenly spaced entries. If at least four are straight, unclipped glows at least 40 screen pixels across both ways, it uses an eight-vertex strip in the same draw call. Each eligible glow at least 32 screen pixels across can become an octagon enclosing the entire falloff. This cuts about 13.5% of a large glow's area before pixel snapping.

When a panel covers a whole edge and at least a quarter of a glow, the strip can instead shrink along that edge. The light still fades from its original center. The session can trim one edge per glow. If the panels are separate, it can stop at the first safe cut. If they overlap, it keeps looking for a panel that hides the entire glow. The area estimate in `./rend pace` counts the full rectangle of each surviving glow, including trimmed corners and edges.

On Apple GPUs, a dense glow list of at least 1,024 draws can also skip pixels behind an opaque wall. Metal looks for a run of hard solids among the last 32 draws, with at least one as large as 1/64 of the stage. It draws the run first, marking exactly those pixels in a temporary stencil on the GPU tile. Earlier draws blend in order outside that mask. Later effects draw over the result in their original order. The pass never reads the mask back or stores it beyond the picture. Lighting, a missing stencil or an unsupported device keeps the ordinary draw order.

On Android, try the same mask with `REND_ANDROID_STENCIL=ON ./rend export particles --target android`. Leave the setting out or set it to `OFF` for the ordinary build. Both use the same Blood lists, shaders and recordings. Compare the two on the phones you support before enabling it for a game. A driver can reserve a depth and stencil buffer for the whole window, even when the scene has no walls.

The Android exporter omits the option for players with room for fewer than 1,024 quads. If a phone cannot create the requested surface or context, the player retries without the request. It checks the available stencil bits once when the renderer opens and discards the mask after each use. On Linux, `node tests/pixels/quads-native.mjs --stencil` compares the ES 3 draw order with and without a mask across four buffer layouts. The Metal test uses the same lists.

Android can lose the first swap on a new EGL surface. This matters when a game is paused and might wait indefinitely for the next input. On creation, resize or return from the background, the Android player posts one more picture on the next callback. After that a still game can stay idle. Run `node tests/games/screen.mjs --portable` to check the swap count, the unchanged replay and the fallback when no stencil surface is available.

A list like the one before it draws nothing in a browser. The canvas keeps its picture and the graphics card sleeps, which keeps a phone cool while a player reads or waits. The clock of the scene does not count, unless a material reads `uTime`. Lists of more than 4,096 quads are always drawn. The Mac player draws every picture.

**One number that nobody sees can keep the card awake.** A bar whose rim pulses only when health is low should pass 0 at any other time, not a pulse that its material then ignores. `./rend pace` says at how many moments nothing moved between two ticks.

## A fast display on Android

**Chrome on Android gives a page at most 60 pictures a second on a display of 120 Hz, except while a finger moves.** Chrome does not hold back a worker, so there Rend lets [a worker listen to the display](../platform/web/display.mjs) and draws into a canvas that was handed over. Every game with quads gets this, and a game has nothing to do for it.

- A device that misses more than 8 of 240 pictures goes back to an even 60 for 20 seconds and then tries again, each time after twice as long. A picture that stays the same for 60 refreshes needs no more than 60 either, until something moves.
- A site has to allow workers from `data:` if it sends a `Content-Security-Policy`, with `worker-src data:`. Otherwise the game runs at 60.
- An adapter or a page around the game must not draw into the canvas `#game` or change its size. In this browser it only shows what the game drew.

**The phone itself may still slow its screen down.** A Galaxy Fold shows 120 pictures a second for three seconds after each touch and then 60, whatever the page draws. So the first seconds after a tap are twice as smooth with this, and a long look without a finger is not.

Other browsers keep their own pace. `./rend pace` says when a display changed its rhythm in the middle and whether a worker kept the time.

## Sparks, smoke and trails

Particles need no room in the world. It keeps where a burst is, when it began and what it is made of, and [`rend.Recipe`](../engine/src/burst.blood) says how that looks. `draw` works out every particle from its number and its age. Effects therefore run backwards, fork and fill the pictures between two ticks without any code of their own.

This is a small explosion that a camera follows and feels.

```blood
// A table goes from the lowest layer up, so smoke comes before fire. Each recipe has one bit.
const SMOKE: u32 = 1
const FIRE: u32 = 2
const SPARKS: u32 = 4
const FLASH: u32 = 8
const PUFF: rend.Rect = rend.Rect { x: 0, y: 0, w: 64, h: 64 }

// 256 units make a pixel.
const LOOKS: [rend.Recipe; 4] = [
    rend.Recipe { grain: .Piece { from: PUFF }, count: 18, every: 80, life: [45, 95], speed: [100, 1500], drag: 75, gravity: -6, scatter: 6000,
        size: [6000, 15000], grow: 440, colors: [0x2a201c00, 0x6a5c54d8, 0x7c747080, 0x80808000], spin: 500 },
    rend.Recipe { grain: .Piece { from: PUFF }, count: 30, life: [9, 34], speed: [100, 3600], drag: 190, scatter: 2500,
        size: [4000, 16000], grow: 330, colors: [0xffe8b0f0, 0xff9a30c8, 0xc8401470, 0x40140800], add: true, spin: 900 },
    rend.Recipe { count: 46, life: [8, 34], speed: [900, 6400], drag: 120, gravity: 30,
        size: [800, 1500], grow: 170, colors: [0xffffffff, 0xffe080ff, 0xff8030c0, 0xa0280000], add: true, streak: 900 },
    rend.Recipe { count: 1, life: [8, 8], size: [90000, 90000], grow: 170, colors: [0xffffffff, 0xffd890b0, 0xff803048, 0xff500000], add: true }
]
const WAKE: [rend.Recipe; 1] = [
    rend.Recipe { every: 60, life: [6, 16], speed: [100, 700], turn: 32768, cone: 6000, drag: 80,
        size: [2600, 4200], grow: 60, colors: [0xffffe0ff, 0xffc050e0, 0xff602080, 0xa0200000], add: true }
]
const VIEW: rend.Follow = rend.Follow {
    width: 960, height: 540, level: rend.Area { x: 0, y: 0, w: 1600 * 256, h: 800 * 256 }, slack_x: 40 * 256, slack_y: 30 * 256, ahead: 20, shake: 14 * 256
}

@derive(Copy) @repr(C)
pub struct World {
    tick: u32 = 0, seed: u32 = 0, x: i32 = 0, y: i32 = 0, vx: i32 = 0, vy: i32 = 0, still: u32 = 0,
    bursts: rend.Bursts = rend.Bursts {}, trail: rend.Trail = rend.Trail {}, eye: rend.Eye = rend.Eye {}
}

fn World.start(mut w: World, seed: u32) {
    w = World { seed, x: 400 * 256, y: 400 * 256, vx: 900 }
    w.eye = rend.Eye.over(VIEW, w.x, w.y, seed)
}

fn World.advance(mut w: World, hit: bool) {
    w.tick += 1
    w.x += w.vx
    w.y += w.vy
    w.trail.mark(w.tick, w.x, w.y)
    if hit {
        w.bursts.begin(rend.Burst { looks: SMOKE | FIRE | SPARKS | FLASH, x: w.x, y: w.y, born: w.tick, seed: w.seed })
        w.eye.jolt(800)
    }
    w.eye.follow(VIEW, w.x, w.y, w.vx, w.vy)
}

fn World.show(w: World, before: World, blend: u32, mut c: rend.Canvas) {
    // `still` is a setting of the player, for whom a shaking picture is unpleasant.
    let view = rend.Follow { shake: if w.still != 0 { 0 } else { VIEW.shake }, ..VIEW }
    c.look(w.eye.camera(before.eye, blend, view))
    let time = rend.moment(before.tick, w.tick, blend)
    w.trail.draw(WAKE, w.seed, time, mut c)
    c.disc(rend.between(before.x, w.x, blend), rend.between(before.y, w.y, blend), 9 * 256, 0xe8f0ffff)
    w.bursts.draw(LOOKS, time, mut c)
}
```

`Bursts` keeps the last eight. With `every` a recipe lets its particles out one after the other, and with a `count` of 0 it never stops, like the smoke of a chimney. Keep such a stream as a `rend.Burst` in a field of its own, draw it with its own `draw` and end it by setting `until` to a tick.

If more than eight can be in the air together, keep them in an array of your own. It draws one burst after the other, where `Bursts` puts the smoke of all of them under the fire of all of them.

```blood
sparks: [rend.Burst; 24] = [rend.Burst {}; 24], next: u32 = 0, // in the world

w.sparks[(w.next % 24).to_u64()] = rend.Burst { looks: SPARKS, x: w.x, y: w.y, born: w.tick, seed: w.seed }
w.next += 1

for one in w.sparks { one.draw(LOOKS, time, mut c) } // in the drawing
```

**The seed of the run is enough.** Each burst already mixes in its place, its tick and its turn, so two of them differ. Only bursts with all three in common need seeds of their own.

A `Trail` remembers 64 places for what something leaves on its way. Its particles live at most 62 ticks, and in ticks without a `mark` it leaves a gap.

The renderer skips a whole burst once every particle it started together has expired. A recipe with all four alpha values zero also skips the particle loop. Even the faintest nonzero alpha still goes through the usual blending rules.

An explosion looks good when its parts differ. Let a large flash last a few ticks. Give fire and sparks a wide range of sizes and speeds, and much drag, so that they start fast and stop. Let colors go from white over orange to a dark red that is transparent. A few slow embers that outlive the rest hold it together.

`Follow` holds the camera inside `level`, whatever the target, the zoom and the shake do. After a jump to another place, begin again with `Eye.over`. A shake makes some people sick, so let them turn it off. That changes the picture only, never the rules.

## Swings, bounces and drawn movements

Most movements follow from when they began. Keep that tick in the world, and the package [`motion`](../engine/motion/src/motion.blood) says how things stand at any moment. A replay, a fork and the pictures between two ticks need nothing more. What has a state of its own, such as a spring, can stay [out of the world and its recordings](#animation-that-no-recording-has). A game names the package in its `package.blood`, as `deps: [Dep { name: "rend" }, Dep { name: "motion" }]`. One that does not is built without it.

```blood
const HIT: u32 = 11 // the rule lands the blow in this tick, and the table reads it too
const SWING: [motion.Key; 4] = [
    motion.Key { at: 0, to: 0 }, motion.Key { at: 7, to: -6000, ease: .Out },
    motion.Key { at: HIT, to: 16000, ease: .In }, motion.Key { at: 30, to: 0, ease: .Both }
]
const WALK: [motion.Cel; 2] = [
    motion.Cel { from: rend.Rect { x: 0, y: 0, w: 48, h: 48 }, ticks: 6 }, motion.Cel { from: rend.Rect { x: 48, y: 0, w: 48, h: 48 }, ticks: 9 }
]
const TAIL: motion.Pull = motion.coil(24, 150) // swing and brake

@derive(Copy) @repr(C)
pub struct World {
    // `now` stands still in a hit-stop and `tick` does not.
    tick: u32 = 0, now: u32 = 1000, still: u32 = 0, struck: u32 = 0, x: i32 = 0, y: i32 = 0, tail: motion.Spring = motion.Spring {}
}

fn World.advance(mut w: World, strike: bool) {
    w.tick += 1
    w.tail.follow(TAIL, w.x)
    if w.still != 0 {
        w.still -= 1
        return
    }
    w.now += 1
    if strike { w.struck = w.now }
    if w.now - w.struck == HIT { w.still = 8 }
}

fn World.show(w: World, before: World, blend: u32, mut c: rend.Canvas) {
    let age = motion.age(before.now, w.now, blend, w.struck)
    let turn = motion.turned(motion.track(SWING, age))
    // The feet are 24 pixels below the middle and stay where they are.
    let put = motion.stretch(rend.Put { x: w.x, y: w.y, turn }, motion.wobble(age, 14, 9) / 6, 24 * 256)
    c.put(motion.cycle(WALK, rend.moment(before.tick, w.tick, blend)), put)
    c.disc(w.tail.show(before.tail, blend), w.y, 4 * 256, 0xffd27aff)
}
```

| Call | What it gives |
| --- | --- |
| `age(before, now, blend, began)` | The time since the tick `began`, in 256ths of a tick. It is below 0 in the pictures that a fast display shows just before that tick |
| `track(keys, age)` | A value on its way through a table. `ease` says [how it comes to a key](#how-a-value-comes-to-a-key). For a wind-up, add a key before the start |
| `ease(age, ticks, how)` | One such way without a table, from 0 to 65536 in `ticks` |
| `mix(from, to, part)` | The value at a part of the way, in 65536ths. With `ease`, a fade, a growing ring or a number that counts up |
| `cel(cels, age)`, `cycle(cels, age)`, `shuttle(cels, age)` | The picture of a drawn movement, each with its own number of ticks. `cel` stays on the last one, `cycle` begins again and `shuttle` runs back to the first |
| `frame(cels, age)`, `length(cels)` | Which picture `cel` shows, for a table of where its hand or its foot is, and how many ticks all of them take |
| `wobble(age, period, half)` | A swing between -65536 and 65536 that starts at 0. One swing there and back takes `period` ticks, and every `half` ticks it becomes half as wide |
| `stretch(put, by, foot)` | Taller and thinner by a part in 65536ths, or flatter and wider below 0. The area stays the same, and so does the foot, `foot` units below the middle. Give a number below 0 for something that hangs |
| `flex(speed, full, most)` | A part for `stretch` that grows with a speed, up to `most` at `full` |
| `turned(angle)` | An angle that may be below 0, as a turn |

### How a value comes to a key

| `ease` | The way there |
| --- | --- |
| `.Line` | Always at the same speed |
| `.In`, `.Out`, `.Both` | Starts slowly, ends slowly, or both |
| `.InHard`, `.OutHard`, `.BothHard` | The same with more force. `.OutHard` suits whatever bursts out and comes to rest |
| `.Step` | Jumps when the time has come |
| `.Back` | First draws back a tenth of the way, like a jump or a throw |
| `.Over` | Goes a tenth past the key and returns, like a button that pops up |
| `.Bounce` | Falls on the key and jumps up three times, each time lower |
| `.Swing` | Shoots past it and swings until it rests |

### When something begins

**Put what stands still in a hit-stop on a clock that stands still.** An `age` on that clock gives the same picture for every `blend`. An age on a clock that goes on makes a stopped figure tremble on a fast display, even if the rules hold it. Sparks and smoke belong on the clock that goes on. Give `describe` that one too, or fast displays show only 60 pictures a second until the stop is over.

A table begins when `began` is the current tick, so start `now` late enough that nothing seems to have begun at tick 0. When a movement begins during another, its value jumps to the first key. Take the tick of a hit from the same constant as the table, as `HIT` above. Then the picture cannot show the blow before or after the rule counts it. Draw a flash or a splash only from an age of 0 on, or a fast display shows it while the blow is still on its way.

### Springs

A `Spring` is for something that follows a target nobody knows in advance, like a tail, a rope or a needle. It is a field of three words that steps once per tick. `follow` goes to a place, `aim` to a turn by the shorter way, `kick` pushes it and `show` gives the place between two ticks. `coil(swing, brake)` says how it moves: `swing` is how many ticks it takes to the other side and back, from 4 to 500, and `brake` how many thousandths of its speed friction takes in a tick. Write it as a constant, as `TAIL` above. Then the compiler works out the roots and sines in it, and a tick is a few multiplications. It always arrives and then rests. Begin it with `at` where its target is, or it comes flying from 0.

| `swing` | `brake` | Goes past its target by | Rests after moving 100 pixels |
| ---: | ---: | ---: | ---: |
| 24 | 60 | 69% | 321 ticks |
| 24 | 150 | 38% | 127 ticks |
| 24 | 300 | 12% | 58 ticks |
| 24 | 500 | 2% | 32 ticks |
| 60 | 150 | 9% | 128 ticks |

**A coil is the damped spring of physics.** Each tick goes along the solution of its equation, so it does not depend on small steps, and no swing, brake or push makes it run away. Against the same solution in floating point its places differ by less than a thousandth of the way. The target stands still within a tick, and a picture between two ticks is on the straight line between them.

`pull(swing, brake)` is the older one. It swings and dies away the same, but starts half a tick early, and a push does not reach as far as it should, with 24 and 300 by 15%. It stays as it is, because worlds that keep a spring with it have recordings. Use `coil` for everything new.

### Animation that no recording has

A `Spring` in the world is a part of every recording, and adding one [ends the older ones](worlds.md#keep-the-world-honest), like any other field. Ask for `poses` and it belongs to the picture instead. The number is how many words of 32 bits one pose has, up to 4,096. It needs a typed world and any renderer except `pixels`.

```json
"poses": 14
```

Three functions of the contract then work with a pose. None of them can change the world.

```blood
const BODY: motion.Chain = motion.Chain { at: 0, how: motion.coil(13, 210) } // one spring, which is 3 words
const TAIL: motion.Chain = motion.Chain { at: BODY.end(), parts: 3, how: motion.coil(9, 240) } // each part hangs on the one before
const LOOK: motion.Clips = motion.Clips { at: TAIL.end() } // 2 words, which makes 14

fn World.stands(w: World) -> bool { w.y >= FLOOR }

// Once, at the start of a run. All words are 0, so only what rests elsewhere needs a line.
fn settle(w: Self, mut pose: [u32]) { TAIL.settle(mut pose, w.x) }

// After each tick, with the worlds after and before it.
fn animate(w: Self, before: Self, mut pose: [u32]) {
    if w.stands() && !before.stands() { BODY.kick(mut pose, -6000) } // it lands and squashes
    BODY.follow(mut pose, if w.stands() { 0 } else { motion.flex(w.y - before.y, 5 * 256, 17000) }) // and stretches as it flies
    TAIL.follow(mut pose, w.x)
    if w.stands() { LOOK.play(mut pose, WALKS, (w.x - before.x).abs().to_u32()) } else { LOOK.play(mut pose, FLIES) }
}

// In place of `draw`. `past` is the pose that belongs to `before`.
fn draw_posed(w: Self, before: Self, blend: u32, pose: [u32], past: [u32], mut c: rend.Canvas) {
    c.stage(256) // places are in 256ths of a pixel
    let (which, age) = LOOK.show(pose, past, blend)
    let from = if which == WALKS { motion.cycle(WALK, age) } else { motion.cel(FLY, age) }
    let put = rend.Put { x: rend.between(before.x, w.x, blend), y: rend.between(before.y, w.y, blend) }
    c.put(from, motion.stretch(put, BODY.show(pose, past, blend), 24 * 256))
    for i in 0..3u64 { c.disc(TAIL.show(pose, past, blend, i), put.y, 4 * 256, 0xffd27aff) }
}
```

| Part of a pose | What it does |
| --- | --- |
| `Chain { at, parts, how, weight }` | Up to 32 springs in a row, three words each from `at`. The first hangs on a target and each other one on the part before it, so a movement runs through them and the end comes to rest last. That is the follow-through of a tail, a scarf or a rope. With one part it is a body that squashes, a needle or a camera. `settle`, `follow`, `aim` and `show` do what they do for a `Spring`, and `kick` can push any part |
| `Clips { at }` | Which drawn movement a figure is in and for how long, in two words. `play` goes on with a movement or begins another, and `begin` starts the same one again. Its `pace` is 256 for the ticks of the table. A walk that gets it from the distance keeps its feet on the ground |
| `end()` | The first word behind it, where the next part begins |

**A chain pulls both ways.** Each part also pulls back at the one before it, as masses on springs do, and a tick goes along the solution for all of them at once. `weight` is how heavy a part is, in thousandths of the one before it, from 0 to 1,000. With 1,000 all weigh the same, which is a rope. Less is a tail that gets thinner, and with 0 nothing pulls back. `swing` and `brake` are those of one part alone. A row of equal parts swings slower: two of them take 1.6 times as long, three 2.2 times, four 2.9 times, and each further one adds about 0.64. Much friction makes it slower still. With little friction and a small `weight` the end flies far past the target, like the tip of a whip. A chain of turns has parts that twist each other. It knows no gravity.

**What belongs in the world stays there.** If a rule, a bot or a hit ever asks for it, it is no animation. Where the figure stands and the tick in which it jumped are rules. How far its scarf hangs behind is a pose.

- **The rules cannot tell.** The hash of a run, its recording and its bots are the same with any pose and without one. A game can add `poses` later, and recordings from before still verify.
- **Every replay shows the same animation,** since a pose follows from nothing but the ticks before it. So do `--sheet`, `--frame` and a video.
- **A pose begins with `settle`** at the start of a run, when someone takes over a recording and when `./rend dev` brings in new code. Draw so that this looks fine in any moment of a run.
- **It costs time only where somebody looks.** A playtest, a verification and a tick that waits for the first press leave it alone. A game without the setting is built without all of it.

Each tick moves a pose once, so in a hit-stop it goes on. Leave out the calls for what has to stand still. **Nothing ticks after the end of a run,** so let it end a moment after the last blow, or its animation never comes. `animate` runs in every tick of play, and a call there that breaks a rule of Blood ends the game like one in `step`. `./rend check` plays with poses and finds it.

[`tests/games/hopper`](../tests/games/hopper/src/hopper.blood) is a small game with a frog that squashes, a scarf that trails and a view that follows, and its world knows of none of it. [Crane](../examples/crane/src/moves.blood) got its animation after its rules and its first recordings were done, and they still verify.

### Devices and close-ups

Everything here uses whole numbers, so all devices draw the same list. `./rend replay GAME FILE --sheet FILE.png` can [show a movement close up](pixels.md#look-closely-at-a-movement), also between two ticks. [`tests/games/bell`](../tests/games/bell/src/bell.blood) uses all of it in one small game.

## The list

A list is a header of 40 words, then the quads and lights of 8 words each, then the clip boxes of 4 words each, then the rows of [painted pieces](#paint-parts-of-the-picture) of 4 words each, all little-endian. Whatever the memory holds behind them is left over from earlier pictures.

| Word | Header |
| ---: | --- |
| 0 | Schema, 5 |
| 1 | The clock of the scene, one more for each tick that moves something |
| 17 | Low 16 bits select the background, zero for a single picture. Ignore the high bits |
| 18 to 31 | For a game with `pictures`, word 18 + page gives the file number in that place, or 0 while empty. Ignore for permanent pages. The engine keeps the [choice of detail](#let-a-device-choose-how-much-to-draw) in word 18, as page 0 is always permanent |
| 32 | How many quads there are, from the start |
| 33 | How many lights there are. They follow the quads |
| 34 | How many quads lie in the dark |
| 35 | The color of the dark as `0xRRGGBBff`, or 0 without any |
| 36, 37 | Width and height of the stage |
| 38 | How many clip boxes follow the lights, 0 to 255. For a game with `values` the first two are its numbers |
| 39 | For a game with `pieces`, how many rows follow the boxes, 0 to 128. Ignore it for any other game |

For adaptive streamed pictures without clipping or custom materials, Blood can certify a list of solids and sprites without outlines while it packs the quads. A typed host may supply one word of presenter scratch in the otherwise unused wall buffer. A value of 1 permits the simple shader. A missing hint or any other value selects the full shader. The draw list, world and recording are identical either way.

In the 44-byte RPA1 footer for quads only, the word at byte 28 equals 1 for an all-sharp atlas. Zero keeps the usual three smaller copies. The list already contains the chosen filtering for each sprite.

[Pictures that repeat](#pictures-that-repeat) stand at the start of the background part: `RPR1`, then their number and the byte length of each as little-endian 32-bit words, followed by the PNG files in order with no gaps. Right behind them follows the background part of a game without any. A player must not multiply their colors by alpha, also not on the way to the graphics card.

A list of backgrounds occupies the background part of the same RPA1 artwork. It starts with `RBG1`, then the number of pictures and the byte length of each as little-endian 32-bit words, followed by the pictures in order with no gaps. One background file still travels as its original bytes. The page applies to `backdrop` and materials sampling `uBack`. Older packets cannot select a nonzero page.

The other words belong to the engine. A host must ignore them. A list without any quads is valid and shows black.

| Word | Bits | Quad |
| ---: | ---: | --- |
| 0, 1 | 0 to 23 | The middle, x and y, signed, in 256ths of a stage pixel |
| | 24 to 31 | The upper 8 bits of the width (word 0) and the height (word 1) |
| 2 | 0 to 15, 16 to 31 | The lower 16 bits of the width and the height, in 128ths of a stage pixel |
| 3 | 0 to 15, 16 to 31 | Left and top in the atlas, in texels. For a glow only, an optional hint about hidden edges. For a round box the radius of its corners and the thickness of its frame, in 16ths of a stage pixel |
| 4 | 0 to 15, 16 to 31 | Width and height in the atlas |
| 5 | | The color, `0xRRGGBBAA`, not premultiplied |
| 6 | 0 to 9, 10 to 19 | Effect and extra, 0 to 1000 each |
| | 20 to 23 | Page of the atlas, 0 to 13, for sprites, glyphs and materials with a source. 14 for a painted piece, 15 for a picture of the library. 0 for everything else |
| | 24 to 31 | Clip number from 1 to word 38, or 0 for none. Always 0 for a light |
| 7 | 0 to 7 | The kind |
| | 8, 9, 10 | The flags add, fine and mirror |
| | 12, 13 | For a game with `covers`: the quad [only stands in](#what-only-stands-in), and the piece hides what is under it. A renderer ignores both. 11, 14 and 15 are 0 |
| | 16 to 31 | The turn, in 65536ths of a circle |

Kinds are 0 solid, 1 sprite, 2 backdrop, 3 glow, 4 ring, 5 ellipse, 6 glyph and 7 round box, and 128 to 255 are the game's materials. Fine means something only for kinds 0 and 1 and for a material with a source, and mirror only for kind 1. The engine writes nothing else, so a host need not look. A tool that takes lists from elsewhere should refuse other kinds and bits.

For a straight, unclipped glow, the low and high halves of word 3 are signed fractions of the full width and height in units of 1/32768. Zero leaves an axis alone. A positive fraction hides that much from the left or top, a negative one from the right or bottom. Only one axis can be nonzero. The session rounds toward zero after leaving 1/16 of a stage pixel inside the occluding solid. This is a drawing shortcut. A renderer can always ignore the hint and draw the entire glow, as the reference does.

A box holds its left, top, right and bottom edges in 256ths of a stage pixel, unsigned and held inside the stage. The first box is number 1.

**Numbers of a picture.** A game with [`values`](#numbers-for-one-picture) always has at least two boxes, and the first two hold its eight numbers in order. No quad names them, so its windows start at number 3. A renderer hands them to the materials as they are.

**Painted pieces.** The rows begin at the next whole quad behind the boxes, at word `40 + 8 * (word 32 + word 33 + (word 38 + 1) / 2)` with whole division. A row holds the painter, the place, the version, and the width with the height in its upper 16 bits. A sprite or material on page 14 has the number of its row, counted from 0, in word 3 and the size of that piece in word 4, so its source is always the whole piece. A list names what it wants and never where that lies on the card or whether it is there.

**Pictures of the library.** A sprite on page 15 has the number of its picture in word 3 and the whole size of that picture in word 4. The number is the FNV-1a hash of the file's path in the folder, with `/` between its parts and without the ending, in 32 bits. A list does not say where a picture lies on the card, how sharp it is there or whether it is there at all.

WebGL 2, OpenGL ES 3 and OpenGL 3.3 read the boxes in the vertex shader from one uniform block. All 255 take 4,080 bytes of the 16 KiB that even the smallest block must hold. Ordinary vertex uniforms could run out on a phone. Another texture would compete with the atlas pages. Metal reads the same words directly from the list. A change of box costs no draw call.

A game's `rend_draw` takes the memory for the list as one element, although it has `40 + 8 * quads` words and, with `clips`, 255 more slots of 8 words for the boxes and the stack. With `values` and without `clips` there are 2 more slots. It must start at a multiple of 16 bytes.

## What every pixel looks like

Every renderer follows these rules. [quads.vert](../engine/shaders/quads.vert) and [quads.frag](../engine/shaders/quads.frag) are the version for WebGL 2 and OpenGL.

**Stage.** Read the width and height from words 36 and 37 of *this list*. They are lengths in stage pixels. For a [stage that follows the screen](worlds.md#follow-the-screen) they can change between pictures, even in a replay. The session gives the game this size through `resize`. The display chooses the resolution to draw at. A safe area only guides the game. Never crop the list to it or apply the insets again.

**Place.** The stage is shown as large as it fits, `w` by `h` whole pixels of the screen, rounded down, with black around it. What is left over goes to both sides, and an odd pixel to the right or below. One stage pixel is then `w / width` by `h / height` pixels. Everything below is in pixels of the screen. A quad is a rectangle around its middle. A turn moves its corners clockwise about the middle after that scaling. A zero width or height covers no pixels at any angle.

**Edges.** Kinds 4, 5 and 7, and kind 0 when it is fine, are soft. Their rectangle is larger by half a pixel on each side, which leaves room for the edge, and the formulas below say what a pixel gets. All others are hard, and draw a pixel completely or not at all.

- A hard quad whose turn is 0 or a quarter, a half or three quarters of a circle has straight edges. It starts at column `ceil(left - 0.5 - 1/512)` and ends before column `ceil(right - 0.5 - 1/512)`. The same goes for its rows. So it has the pixels whose middle lies between its edges, and the last term settles an edge that lies right on a middle, where rounding would otherwise decide.
- Any other turned quad draws the pixels whose middle lies in it. A graphics card may place its corners up to 1/16 of a pixel away.

On a WebGL 2 device reporting four bits of subpixel precision, a thin rotated sprite can sample a different texel after that rounding. The vertex shader puts the corners on the device grid and computes texture positions there. For soft edges and hard turns it leaves two grid steps for rounding, then uses the original shape to decide coverage at each pixel center. Straight hard edges and the higher precision paths keep their usual coverage.

**Clip.** Scale the four edges of the box just like the stage, without turning them. Keep only columns and rows from the first edge up to but excluding the second, using the straight hard rule above on each edge. This cuts even a soft edge. Everything inside has exactly the color and texture it would have without the clip.

Below, `(x, y)` is the middle of the pixel seen from the middle of the quad, along the quad's own sides. `(hw, hh)` is half its size, without the extra half pixel. `color` is premultiplied, so its red, green and blue are already multiplied by its alpha. Colors are used as they are stored, without any conversion to linear light.

**Kind 0, solid.** `color`. When it is fine, multiply by the part of the pixel that is covered, taken along each side alone: `clamp(min(x + 0.5, hw) - max(x - 0.5, -hw), 0, 1)` and the same for `y`.

**Pages.** A source counts from the top left of its own page. Each page has its own smaller copies. No read, including the outline of a sprite or the edge of a glyph, can reach another page. Pages may alternate at every quad. The order stays the same. The engine and the CPU reference refuse a list that names a missing page.

**Painted pieces.** A quad on page 14 reads the piece of its row, at level 0 whatever its size, held half a texel inside the whole piece. Everything else follows its kind. A quad draws nothing while no version of its piece is there. A player may show an earlier version or a smaller draft for a while, and may round the colors into blocks. The reference has every piece as it was painted.

**Pictures of the library.** A quad on page 15 reads its own picture as if that were a page. Its sides first grow to multiples of 8 by repeating the last column and row, and its three smaller copies are made from that. The source is the picture without what was added. A player may draw it from a smaller copy than the rules below name while it loads or when memory is short, and nothing while it has no copy. The reference has every picture whole.

**Kind 1, sprite.** The place in the atlas runs linearly over the quad from the source's left and top edge to its right and bottom edge, or from right to left with mirror.

- *Fine* reads the smaller copies of the atlas. Level `L` is `log2` of the larger of source width / width and source height / height, held between 0 and 3, and a value between two levels mixes both. Each copy has half the width and height of the one before, and each of its texels is the mean of four premultiplied ones. A host may let its graphics card make them. Premultiplying the 8 bits of a PNG rounds to the nearest value.
- *Not fine* reads level 0. First move the place towards the middle of its texel, so that the border between two texels is one pixel wide. For each side, with `n = max(width / source width, 1)` and `s = floor(place + 0.5)`, the place becomes `s + clamp((place - s) * n, -0.5, 0.5)`.

Then hold the place inside the source, `0.5 * 2^ceil(L)` texels from each edge, or in its middle where the source is smaller than that. An `L` up to 1/1024 above a whole number counts as that number here. Read the premultiplied atlas there with linear filtering and multiply by `color`. Then move red, green and blue towards alpha by `effect / 1000`, which flashes white. With `extra` above 0 the sprite gets an outline in (1, 0.9, 0.48), which ends where the quad ends. Its strength is the largest alpha of 8 places around the one before it was held, at (±2, 0), (0, ±2) and (±1, ±1) texels. Each is read from level 0, held half a texel inside the source, and is empty where it lies outside. Multiply that by `extra / 1000`, by the alpha of `color` and by 1 minus the alpha so far, and add it to all four, with an alpha of 1 for the outline.

**Kind 2, backdrop.** The background picture stretched over the quad, read with linear filtering and held at its edges, times `color`. The other words of a backdrop mean nothing yet.

**Kind 3, glow.** `color` times `max(1 - (x / hw)² - (y / hh)², 0)³`.

**Kinds 4 and 5, ring and ellipse.** With `u = (x / hw, y / hh)` and `r = |u|`, the depth inside is `d = (1 - r) r / |(x / hw², y / hh²)|`, or the smaller half size when `r` is under 0.001. The cover is the part of a pixel around that depth that lies in the band, `clamp(min(d + 0.5, b) - max(d - 0.5, 0), 0, 1)`. The band `b` of a ring is `effect / 1000` of the smaller half size, and that of an ellipse has no end. Multiply by `min(2 hw, 1) * min(2 hh, 1)`, because what is smaller than a pixel fills only that much of it.

**Kind 6, glyph.** The place in the atlas is that of a sprite without mirror, held half a texel inside the source. `a` is the alpha of level 0 there, read with linear filtering. It holds the distance to the edge of the letter, 0.5 on it, more inside, with 8 texels from 0 to 1. Red, green and blue of the atlas mean nothing. With `n` the smaller of width / source width and height / source height, the edge is `s = min(max(1 / (8 n), extra / 1000), 1)` wide, which is one pixel without `extra`. It lies at `e = 1 - effect / 1000`, held between `s / 2` and `1 - s / 2`, so 500 is the letter as designed. The result is `color * clamp((a - e) / s + 0.5, 0, 1)`. A glyph is hard, so it has no extra half pixel around it, and the outermost texels of its source have alpha 0.

**Kind 7, round box.** The radius `c` and the thickness `b` are the two halves of word 3 in stage pixels, times the smaller of `w / width` and `h / height`. `c` is at most the smaller half size. With `q = (|x| - hw + c, |y| - hh + c)` the depth inside is `d = c - |(max(q.x, 0), max(q.y, 0))| - min(max(q.x, q.y), 0)`. The cover is that of a ring with this depth and band, where a `b` of 0 is a band without an end, and what is smaller than a pixel fills only that much of it. Only a game with [`round`](#round-corners) has this kind.

**Kinds 128 to 255, materials.** Whatever the game's shader returns for `uv = (x / (2 hw) + 0.5, y / (2 hh) + 0.5)`, taken as premultiplied. There `spot()` is the middle of the pixel in stage pixels from the top left, with y down, and `value(n)` word `n` of the first two boxes. By itself the CPU reference refuses them, since it knows no game. For `./rend replay --frame` and `--sheet` the game's shader is [compiled into it](../tools/kiln/build/src/shade_quads.blood).

**Blend.** With add, alpha becomes 0. Then the pixel becomes `result + pixel * (1 - alpha)` for red, green and blue, held at 1 and rounded to 8 bits after every quad. The picture starts black.

**Dark.** When word 35 is not 0, the first word 34 quads are drawn, then the dark is laid over them, then the rest. The light is a picture of `ceil(w / 4)` by `ceil(h / 4)` pixels with 10 bits for each color, and it covers the whole stage. It starts with half of what each channel `c` of the dark stands for, which is `c / 128` up to 128 and `1 + (c - 128) / 127` above. Each light is then drawn onto it as a quad on a picture of that size, and half of its red, green and blue is added, held at 1 and rounded to 10 bits each time. A light too faint for one step therefore adds nothing. Laying it over multiplies every pixel by twice the light, read with linear filtering and held at its edges.

## Sampling the CPU picture

The flash meter reads a grid of pixels. The CPU reference can draw just the pixels it needs with `rq_sample` in [quads.h](../platform/quads/quads.h). A word for each column followed by one for each row selects their intersections. A selected pixel must be byte for byte the same as in a complete picture, including texture, lighting, edge and compositing rules. The sampler leaves all other destination pixels untouched. The small light buffer still holds the whole light so selected pixels keep all their neighbors. The normal player and every screenshot use full pictures.

## How close is the same

Graphics cards differ in rounding and in the last bits of filtering, so no two pictures are equal in every bit. The world and the list are. [The comparison](../tests/pixels/quads.mjs) allows a renderer the following against the CPU reference, measured on every pixel and channel.

- At most 1 in 1,000 pixels is off by more than 8 of 255.
- The mean difference is at most 1 of 255.
- In no square of 8 x 8 pixels is the mean difference over 3.

The first limit is for the edges of turned quads. The second is for blending. Every renderer may round each blend its own way, and in a crowd of a dozen layers that adds up. An NVIDIA card and Mesa's software renderer were 0.45 to 0.7 apart on average, 0.06% of the pixels by more than 8 and the worst square by 2.4 (measured on crowds of quads and on the flock). The last limit finds a single thing that is missing or in the wrong place, which would drown in the others. The tests plant faults and expect each to break a limit, down to one bird among a hundred thousand that faces the wrong way.

[The Mac player](../platform/native/macos/pixel_quads.m) draws with Metal. The build translates the same shaders, and a game's own material with them, through [metal.blood](../tools/kiln/shade/src/metal.blood). What it cannot translate is refused with its file and line. The build also [compiles the result](engineering-plan.md#compiled-shaders-in-the-mac-player), so a Mac that plays a game does not have to. `node tests/pixels/metal.mjs` compares its pictures with those of the CPU reference and of WebKit, which draws on the same graphics card without a window. It also holds back display surfaces and GPU completions independently.

During animation the player asks for one empty display surface while the GPU draws the current picture. It still reads input and advances the world on the normal clock. Before building the next list, it needs both a surface of the right size and a buffer the GPU has finished reading.

If either resource is busy, the refresh returns immediately. One notification at a time follows whichever resource is still busy. Once both are available the main thread can retry the newest picture, using its original blend, if more than a quarter of the refresh remains.

A late submission can put two pictures almost back to back. The player aims to leave just over half a refresh between them. It can schedule the next draw up to a third of a refresh into its slot (2.78 ms at 120 Hz). It requests the surface in parallel and leaves the main thread free. A normally spaced picture starts immediately. The timer and resource callbacks both discard a picture superseded by a new refresh, hide, stop or reload. Neither reads input or advances the world.

On opening or resuming there is no surface in advance. That first picture can wait for up to four fifths of a refresh, capped at 13.33 ms. If a request times out, later refreshes only poll it. The last picture stays up until the player can draw the current state. A paused step or capture has its own timeout.

Two list buffers suffice throughout. The layer starts with two surfaces and can grow to three after repeated late requests. After at least 120 ready callbacks the player can return to two. During the first two seconds after that reduction, two consecutive late surface requests are enough to restore the third surface. This avoids a long stretch at half speed if the compositor still needs three. Hiding the layer or retiring the idle queue ends this early recovery period. Repeated failed reductions extend the next trial to as many as 1,920 ready callbacks. A single long wait counts once. If the GPU returns its list in time to draw but the surface arrives too late, that counts as one display miss when the next refresh takes the surface. A list still busy at the cutoff and a surface used within its own refresh never count toward a third surface. [Measure the two waits separately](games.md#measure-how-smoothly-it-runs).
