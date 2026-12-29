# Rend Studio

Rend Studio is a native Blood editor for a single 320 × 180 platformer. The starter, Sunridge, is playable as soon as the window opens. Every object you place becomes a line of Blood in a regular [Rend game](../docs/games.md).

## Open the editor

Use Blood and a native compiler from the [Rend toolchain](../README.md#start-here). Studio needs no Node.js or Bun. On Linux the first build also needs unzip and the desktop development headers. These packages cover the extra dependencies on Ubuntu with Mesa.

```sh
sudo apt-get install unzip libwayland-dev libxkbcommon-dev libxcb1-dev libxcb-randr0-dev \
  libfreetype-dev libharfbuzz-dev libfontconfig1-dev mesa-vulkan-drivers
./rend studio
```

The first build fetches the [locked Blood UI packages](deps/package.lock), Lua 5.4.9 and, on Linux, wgpu-native. The [build](../tools/export/projects/src/studio_kit.blood) checks each archive against a pinned digest. A [small Linux patch](linux.patch) gives the private copy of Blood UI 0.0.19 key releases, pointer modifiers and nearest-neighbor sampling for pixel art. On a Mac a [smaller patch](mac.patch) keeps enlarged pixels sharp. Later launches reuse the executable until its sources change. The Linux window uses Wayland or X11 and Vulkan. On WSL, use WSLg. Linux x86-64 and Apple silicon Macs are the tested desktops.

If you keep LLVM in the checkout, the Rend launcher uses `.rend/llvm/bin/clang` and its sibling `wasm-ld` when present. Explicit `BLOOD_CC` and `BLOOD_WASM_LD` choices take precedence.

`./rend studio build` prints the path to the standalone executable. You can run it outside the checkout with the system display and font libraries. It includes the game, editor and MCP server. Playing an exported game in a browser is a [separate Rend command](../docs/games.md) with its own requirements.

### Build a Mac app

On an Apple silicon Mac with Xcode's command line tools, this makes `Rend Studio.app` and `Rend-Studio-Mac.zip` in `.rend/studio/`.

```sh
./rend studio app
```

Use `--out DIR` for another folder and `--version N` for a newer release. Opened from Finder, the app exports games to `rend-games` in your home folder and shows a dialog if it cannot open your project. For an MCP client, use `Rend Studio.app/Contents/MacOS/rend-studio` as the command.

Without a Developer ID the app is only meant for your own Mac. To share it, save your Apple login once under a name of your choice, then build with that name. Apple checks the upload, which can take several minutes, and the ZIP then opens on other Macs without a warning.

```sh
xcrun notarytool store-credentials rend
REND_MAC_IDENTITY="Developer ID Application" REND_NOTARY_PROFILE=rend ./rend studio app
```

## Make a change

1. Select **Platform 3** on the canvas or in **Scene**. Drag its left handle four pixels to the left. Its X coordinate becomes 136 and its width becomes 48.
2. Press **Enter** to try the jump. Move with **A / D** or the arrow keys and jump with **Space**, **W** or **↑**. Collect every crystal, then touch the flag. **P** pauses or resumes and **R** restarts. **Esc** discards the run and returns to your scene.
3. Open **Export code**. Check the line for object 5, choose an unused game name and click **Export game**.

On a Mac use **⌘** where this guide says **Ctrl**.

| In the editor | Action |
| --- | --- |
| **V**, **P**, **C** | Select, place one platform or place one crystal. **Esc** cancels a placement or drag. |
| **G**, **S** | Toggle the grid and 4 px snapping independently. Hold **Shift** during a drag or placement to ignore snapping. |
| **Arrows**, **Shift + Arrows** | Nudge the selection by 1 or 4 pixels. |
| **Enter**, **Esc** in a property | Apply or cancel the typed number. Leaving the field also applies a valid value. |
| **Ctrl + D**, **Delete** | Duplicate or delete a platform or crystal. The player and flag can move but must stay in the scene. |
| **Ctrl + Z**, **Ctrl + Shift + Z** | Undo or redo up to 64 changes during the session. A drag or agent batch counts as one change. |
| **Ctrl + S**, **Ctrl + E** | Save the starter or show the save path, and open the source preview. |

The scene holds 16 objects, including the player and flag. Positions are the top left in whole game pixels, measured from the upper left of the picture. Platforms support the player from above. Width ranges from 12 px to the right edge of the scene. You can make an impossible jump, so play your edits.

### Make a sprite

Press **B** or click **Sprite**. You can paint over the courier's resting pose or choose **Import image**. Open an image directly with `./rend studio --image "$HOME/Pictures/bird.png"`.

1. Compare the original with the pixel art. **In game** shows the result on your level. Try 24 or 32 px on the longest edge and a limit of 8 or 12 colors. A smaller palette makes broad areas of color easier to edit.
2. When Studio finds a plain backdrop, **Remove background** clears matching pixels connected to the border. **Trim empty space** crops transparent margins. **1 px outline** adds a dark edge inside the size budget.
3. **Use sprite** applies the preview as one undoable edit. **Esc** cancels it. The source image stays untouched.
4. Pick a swatch, then use **B** for pencil, **E** for eraser, **F** to fill connected pixels, **I** to pick a color and **G** for the grid. Right-drag to erase. **Esc** during a stroke cancels it. Change a swatch by editing its hex value, or click **+** and type six hex digits to add one.
5. Press **Enter** to play and **Esc** to return. **Export PNG** or **Ctrl + S** in the sprite editor saves a transparent, original-size PNG under a new name. **Ctrl + E** previews the sprite's Blood code. **Restore courier** brings back the animated starter.

The player faces right and mirrors when moving left. Its feet stay centered on the 12 × 16 px hitbox. Large artwork can extend outside that box or past the screen edge. The project keeps the palette and rows, so the source is no longer needed. Older projects keep their courier or custom sprite.

The importer runs locally in Blood. It accepts PNG, JPEG, WebP, BMP, GIF, QOI and PPM up to 16 MiB and 16,777,216 pixels. Animated files use the first frame. Orient photos before opening them. Studio samples the strongest color edges, thresholds alpha, and fits a palette of up to 16 colors across a maximum of 64 × 64 cells. Small images default to their native grid. Transparent cutouts and subjects against flat colors work best. A busy photograph keeps its background.

### Animate a sprite

Click **Animate** to make two editable copies of the current pose. Paint a change on the second frame and press **Space** to loop. Or pick **Import image** and choose **Sprite sheet** above the original.

1. Set **Columns** and **Rows** to match the source. The initial guess assumes square cells. For an eight-frame strip that is 192 × 16 px, choose 8 columns and 1 row. Each frame will be 24 × 16 px.
2. Use **Gap** for space between cells and **Margin** for the outer border. Frames run left to right, then down. Studio ignores transparent cells at the end. Reduce **Frames** to skip other unused cells at the end.
3. Click a cell to stop on that frame. Check the pose and **In game** preview. Studio cuts at the original pixel boundaries before reducing the size. All frames use the same crop and palette. This preserves motion across the sheet and keeps the colors consistent.
4. Choose **Use animation** to save the whole loop in one edit. Paint on an individual frame or edit a swatch to recolor the entire loop. **Export sheet** saves the transparent PNG grid or just the selected frame. Timing lives in the project and the exported Blood code.

| Timeline | Action |
| --- | --- |
| **Space**, **←**, **→** | Play or pause, step back, step forward. Selecting a thumbnail pauses. |
| **Ctrl + D**, **Delete** | Duplicate the selected frame after itself, or remove it. Keep at least one frame. |
| **Shift + ←**, **Shift + →** | Move the selected frame earlier or later. |
| **−** and **+** beside **fps** | Choose 1 to 60 frames per second. The game loops continuously from tick 0 on its 60 Hz clock. |
| **−** and **+** beside **Hold** | Keep the selected pose for 1 to 60 frame intervals. At 10 fps, **Hold 3×** lasts 300 ms. |
| **Enter**, **Esc** | Try the animation in the game, then return to the timeline. |

An animation has 2 to 64 equally sized frames. Each needs a visible pixel. Undo and redo include frame order, timing and palette. Selecting frames and playing the loop leave the project untouched.

Use **Hold** to linger on a pose without copying its pixels. Its duration travels with it when you move or duplicate it. The small multiplier under a frame number marks a longer hold. Pause to see the selected frame’s duration in milliseconds beside its pixel dimensions. The PNG still contains each drawing once. Studio and the exported game play the same [Rend motion](../docs/drawing.md#swings-bounces-and-drawn-movements) loop. The generated `PLAYER_CELS` table in `src/sprite.blood` pairs each zero-based row of the vertical strip with its duration.

### Save and reopen

Studio still opens older projects. Saving a pose with a hold longer than 1× uses project format 4. Return every hold to 1× to save an ordinary format 3 animation.

The first edit saves the project. Each committed edit, undo and redo replaces that JSON file atomically. Play state, selection and history stay in memory. On Linux the default file is `$XDG_DATA_HOME/rend-studio/sunridge.json`, falling back to `~/.local/share/rend-studio/sunridge.json`. On macOS the path is `~/Library/Application Support/rend-studio/sunridge.json`.

Choose a different file to start again or reopen another project. A missing file starts with Sunridge.

```sh
./rend studio --project "$HOME/Games/ridge.json"
```

### Run the exported code

With the launcher, exporting as `sunridge` creates `examples/sunridge/`. Run these commands from your Rend checkout, substituting the name you chose. Use [Rend's web setup](../README.md#start-here) for the web player.

```sh
./rend run sunridge --target web
./rend playtest sunridge --policy climber --seed 7 --save climb.ridge
./rend replay sunridge climb.ridge --sheet climb.png
./rend check sunridge
```

To inspect the first jump, take a [close-up](../docs/pixels.md#look-closely-at-a-movement) of the starter or save a silent slow-motion video with FFmpeg. A sheet can also show the pictures between ticks. Each drawing stays sharp until its hold ends, even when the player moves between ticks.

```sh
./rend replay sunridge climb.ridge --sheet takeoff.png --at 0-21/3 --crop 5,68,90,80 --zoom 4
./rend replay sunridge climb.ridge --sheet step.png --at 8-10 --between 2 --crop 20,104,58,46 --zoom 4
./rend replay sunridge climb.ridge --sheet climb.mp4 --slow 2
```

The exported package includes `package.blood`, `export.json`, the edited `src/level.blood` and `src/sprite.blood`, [movement and a bot](game/src/world.blood) and [the painting](game/src/scene.blood). Play and export use the same simulation and drawing functions. In the sprite grid, a dot is transparent and letters A through P index the palette in order. The climber tries the crystals in scene order. It can miss a route that a person could play.

An export is a snapshot. You can hand-edit it and keep using Rend without Studio. Studio opens its JSON projects and does not import changes from Blood. Each export needs a fresh folder to protect hand edits. Use a lowercase letter followed by lowercase letters or digits, up to 32 characters, avoiding reserved names. The standalone binary defaults to `examples/` in its working directory, or to `rend-games` in your home folder when it starts in the root folder, as Finder does. Set `--output /path/to/games` to choose the parent directory. For a game [outside the checkout](../docs/games.md#keep-a-game-in-its-own-folder), use its full path in place of the name, for example `./rend run /path/to/games/sunridge --target web`.

### Find what an error came from

When a build of an exported game names a line, Studio can say which object or animation frame that line belongs to.

```sh
./rend export sunridge --version 1 --json
```

1. Open **Export code** and paste the error or its `next` text into **Find an error**. A short place such as `src/level.blood:10` also works.
2. The bar shows the object, such as `level.blood:10 · platform 5`, and the line as Studio writes it. **changed after export** means that somebody edited that line in the exported file.
3. Press **Enter** or **Show in scene** to select the object, or **Show frame** to open the drawing. You can also click an object's line in the listing.

Studio never writes into an exported game. Correct the line there, with Studio's text if you want it back, or change the scene and export under a new name. Either way the game builds from its source with `./rend`, and Studio can stay closed. For `world.blood` and `scene.blood` there is no object to show, so Studio names the line to correct.

## Work with an agent

Have your MCP client launch Studio. Close any existing Studio window on that project first. A file lock gives one process ownership, and the human and agent then share that process, document and undo history. The window shows **MCP** while connected.

```json
{
  "mcpServers": {
    "rend-studio": {
      "command": "/absolute/path/to/rend/rend",
      "args": ["studio", "--mcp", "--window", "--project", "/absolute/path/to/ridge.json"]
    }
  }
}
```

Omit `--window` for headless operation. Omit `--project` and its value to use the default project. To run the standalone binary, point `command` at it, remove the initial `studio` argument and supply `--output` as needed. The client owns the [stdio connection](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports). Closing stdin ends the session. Studio opens no listening port.

### Use code mode

By default, `--mcp` advertises [one tool](code-tools.json), `studio_code`. It runs Lua locally in Studio. The editor and exported game use Blood. The earlier `--code-mode` and `--codemode` flags still work. If your client calls `inspect_scene` or another individual tool by name, add [`--direct-tools`](#use-the-direct-tools) to its launch arguments and restart the connection.

```sh
./rend studio --mcp --window --project "$HOME/Games/ridge.json" \
  --images "$HOME/Pictures/sprites" --output "$HOME/Games"
```

Send each line as a separate `studio_code` call. The first gets the current revision. The second asks for just the animation commands. The third previews a four-by-two sheet, edits its timing and returns two numbers and a PNG. The fourth saves that exact preview. Use the `revision` and `draft` from your own reply.

```jsonl
{}
{"help":"animation"}
{"code":"sheet{file='run.png',columns=4,rows=2} fps(12) hold(2,3) show('sheet') local a=animation() return a.frames,a.fps"}
{"commit":true,"revision":0,"draft":1}
```

The call `hold(2,3)` gives the second frame three intervals at 12 fps, a quarter of a second. Use `return animation().holds` to read durations. An absent list means each pose takes one interval. Use `hold(2,1)` to reset that pose.

Each script starts with a private copy of the current project. A successful edit preview returns a short `draft` ID. Studio keeps one such preview in memory per connection. A new edit preview replaces it. Saving uses the reviewed pixels even if the original file changes. If someone edits the project, preview again at the new revision. Only edits get a draft ID. To apply a script that also controls play or selection, send the script with `commit:true` and `revision`.

To skip the review step, include the code in a commit. This example changes every frame in one undoable edit, then tries a jump privately and exports a new game. The playtest leaves the live window alone.

```jsonl
{"commit":true,"revision":1,"code":"for i=1,animation().frames do pixel(i,0,0,'A') end return animation().frames"}
{"code":"play() step(2,16) local p=step(6,1) return p.tick,p.x,p.y"}
{"commit":true,"revision":2,"code":"export('mesa')"}
```

`locate` answers the same question as [**Find an error**](#find-what-an-error-came-from). Give it the `next` text of a failed `./rend export GAME --json`, or an object's ID to learn its line.

```jsonl
{"code":"return locate('Correct /home/mina/Games/mesa/src/level.blood:10 and run the same command again')"}
{"code":"return locate(5)"}
```

The reply has `part`, `line`, `id` and `kind`, or `frame` and `y` for a line of a sprite. `text` is the line as Studio writes it. `matches` is false when the exported line is different now.

Use `help` with `scene`, `sprite`, `animation`, `play` or `export` for examples. Frames start at 1 and pixel coordinates start at 0. Use `return` to send back JSON values from the [script API](code.lua). Multiple return values become an array. Request one final PNG with `show('scene')`, `show('sheet')` or `show(2)`. A script can inspect the scene, a playtest or generated source and return just a count, a list of IDs or a short excerpt.

Writes require an idle editor. Studio validates the draft and reply before saving. A failed edit leaves the document and history alone. Use `undo()`, `redo()` and `export(name)` in separate calls. The [same image and export restrictions](#use-the-direct-tools) apply in both modes.

Every request gets a fresh Lua environment with basic math, string and table functions. Scripts have no direct file, network, shell, module loading or debug access. The script, each command and the encoded result each have an 8,192 byte limit. The limits per call are 2,048 Studio operations, one image import, four source reads, 36,000 game ticks, two million Lua instructions and a 4 MiB Lua heap with 64 MiB of cumulative allocation. Studio embeds [Lua](deps/LUA-LICENSE.txt) and prints its notice with `--lua-license`. Exported games have no Lua dependency.

### Use the direct tools

Use `./rend studio --mcp --direct-tools` for the [individual tools](tools.json). This mode exposes only those tools. Omit `--direct-tools` to use `studio_code`. After [initialization](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle), request [tools/list](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) to see their full schemas. An agent can work entirely in game coordinates.

| Tool | Result |
| --- | --- |
| `inspect_scene` | Committed objects with stable IDs, `document.revision`, selection, history availability, `busy` and play state. Selection 0 means nothing is selected. |
| `render_scene` | The current game picture as a PNG without editor overlays or pending drags. |
| `edit_scene` | Apply 1–64 ordered `add`, `set` or `delete` operations together and save. A refused edit leaves the whole batch unapplied. |
| `control_scene` | Select, undo, redo, play, pause, restart, step or stop. Agent play and restart pause for exact steps. A person can resume in the window. |
| `inspect_sprite` | Read a committed drawing, revision and transparent PNG. Pass `frame` to read one pose, starting at 1. The starter returns the idle frame and `custom: false`. |
| `convert_sprite` | Return a preview PNG, conversion settings and drawing without editing the project. |
| `set_sprite` | Apply a drawing or restore the animated player in one undoable edit. |
| `inspect_animation` | Get the frame size, count, fps, optional holds and layout. Add `"image":true` to include a PNG of the sheet. |
| `import_sheet` | Preview the conversion. Supply `apply:true` and `revision` to commit. |
| `edit_animation` | Apply up to 512 frame edits together. Use `duplicate`, `delete`, `move`, `pixel`, `replace`, `color`, `columns`, `fps` or `hold`. |
| `preview_code` | Read the exact `src/level.blood` text for a name or pass `"part":"sprite"` for `src/sprite.blood`. |
| `export_game` | Write the game once under the configured output directory and return the new path. |

Successful `inspect_scene`, `edit_scene`, `set_sprite` and `control_scene` calls return the same observation as [structured content](https://modelcontextprotocol.io/specification/2025-06-18/server/tools#structured-content) and JSON text. Sprite previews also return an image block. Clients negotiating 2024-11-05 or 2025-03-26 receive the content blocks without structured content. Check `isError` before using a result.

Read `document.revision` first and pass the latest value as `revision` on edits, controls and both code tools. Document changes advance it, including undo and redo. Playing and selecting keep the same revision. On a stale revision, inspect again and reconsider the change. When `busy` is true a person has a drag, stroke, placement, field, import or export open. Wait for it to finish before writing. The direct tools accept no arbitrary paths, source text or shell commands.

To let an agent convert local art, add `"--images", "/absolute/path/to/art"` to the launch arguments. Only share a folder whose images the agent may read. Pass a single visible filename like `{"file":"bird.png","size":32,"colors":12}` to `convert_sprite`. It accepts no subdirectories or symlinks. For small images you can send `data` as base64 instead, without sharing a folder. Each complete request fits on one line of up to 65,536 bytes.

Inspect the preview, edit the returned `sprite.rows` or `sprite.palette` as needed and pass `revision` and `sprite` to `set_sprite`. For example, `{"revision":0,"sprite":{"palette":["#FE7048","#FFDC85"],"rows":[".A.","ABA",".A."]}}` makes a tiny diamond. To restore the original use `{"revision":1,"reset":true}` at the next revision.

The animation tools return compact metadata. Add `"image":true` when you need the PNG. `inspect_scene` includes an animation summary and the current `preview.frame` during play. The saved project holds all the frame grids. Request individual grids with `inspect_sprite`.

For example, send the first line to `import_sheet` to preview. Use the second line to apply at revision 0. Send the third to `edit_animation` to change the timing and one pixel in frame 2. Use the revisions the server actually returns. Frame numbers start at 1 and pixel coordinates start at 0.

```jsonl
{"sheet":{"file":"run.png","columns":4,"rows":2},"image":true}
{"sheet":{"file":"run.png","columns":4,"rows":2},"apply":true,"revision":0}
{"revision":1,"edits":[{"op":"fps","fps":12},{"op":"hold","frame":2,"times":3},{"op":"pixel","frame":2,"x":5,"y":4,"ink":"A"}]}
```

On a fresh scene, send these arguments to `edit_scene` to widen the third platform and move the first crystal.

```json
{"revision":0,"edits":[{"op":"set","id":5,"x":136,"width":48},{"op":"set","id":8,"x":100}]}
```

The reply has revision 1. Send each line below as a separate `control_scene` call. This walks right, jumps, then releases jump while moving right.

```jsonl
{"revision":1,"action":"play"}
{"revision":1,"action":"step","keys":2,"ticks":16}
{"revision":1,"action":"step","keys":6,"ticks":1}
{"revision":1,"action":"step","keys":2,"ticks":7}
```

Each step holds the same buttons for 1–600 ticks at 60 Hz, ending early on a win or fall. Combine left 1, right 2 and jump 4, or use 0 to release all buttons. Inspect `preview.tick`, `x`, `y`, `keys`, `can_jump`, `remaining` crystal IDs and `outcome`. Ask for `render_scene` with `{}` to see the result. Stop with `{"revision":1,"action":"stop"}` before editing again. Use `{"revision":1,"name":"mesa"}` with `preview_code` and then `export_game`.

## Verify a change

```sh
BLOOD_NO_VERDICT_CACHE=1 ./rend studio test --format=compact
BLOOD_NO_VERDICT_CACHE=1 ./rend studio test --release --guard --format=compact
./tools/check-studio --open
node tests/studio.mjs
node tests/studio.mjs --window
python3 tests/studio-x11.py
```

The [integration test](../tests/studio.mjs) uses a disposable project. It launches the executable over MCP, changes the scene, converts an image, reopens the project, builds the courier, still and animated exports through Rend and compares every pixel at frame boundaries and the loop restart. It breaks an exported line, follows the failed export back to its object and builds the repaired source without Studio. It also checks private scripts, committing a preview after removing its source, error recovery, response sizes and resource limits. The `--window` variant opens a native window and needs a display.

[`./tools/check-studio`](../tools/check-studio) copies what Studio needs into an empty folder and hides Node and Bun. It builds Studio there, runs its tests and exports a game from the root folder. On a Mac it also packs the app, unzips it in another folder and checks its signature and contents. `--open` then starts that app as Finder does. Leave it out on Linux. The check does not contact Apple.

The [Linux input test](../tests/studio-x11.py) starts private X servers at two sizes. It checks the compact window's inspector and canvas, a Shift-drag on screen and over MCP, held keys, releases and undoing edits from either MCP mode with the keyboard. On Ubuntu install `xvfb`, `xauth`, `libxtst6` and `x11-utils` for `xwininfo`.
