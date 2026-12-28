# Rend Studio

Rend Studio is a native Blood editor for a single 320 × 180 platformer. The starter, Sunridge, is playable as soon as the window opens. Every object you place becomes a line of Blood in a regular [Rend game](../docs/games.md).

## Open the editor

Use the [Rend toolchain](../README.md#start-here) and Node.js 22.16 or newer. On Linux the first build also needs unzip and the desktop development headers. These packages cover the extra dependencies on Ubuntu with Mesa.

```sh
sudo apt-get install unzip libwayland-dev libxkbcommon-dev libxcb1-dev libxcb-randr0-dev \
  libfreetype-dev libharfbuzz-dev libfontconfig1-dev mesa-vulkan-drivers
./rend studio
```

The first build fetches the [locked Blood UI packages](deps/package.lock) and, on Linux, a checksum-verified wgpu-native archive. A [small Linux patch](linux.patch) gives the private copy of Blood UI 0.0.19 key releases, pointer modifiers and nearest-neighbor sampling for pixel art. Later launches reuse the executable until its sources change. The Linux window uses Wayland or X11 and Vulkan. On WSL, use WSLg. Linux x86-64 is the tested desktop.

If you keep LLVM in the checkout, the Rend launcher uses `.rend/llvm/bin/clang` and its sibling `wasm-ld` when present. Explicit `BLOOD_CC` and `BLOOD_WASM_LD` choices take precedence.

`./rend studio build` prints the path to the standalone executable. You can run it outside the checkout with the system display and font libraries. It includes the game, editor and MCP server. Node, Blood and a browser are only needed for development or running separate Rend commands.

## Make a change

1. Select **Platform 3** on the canvas or in **Scene**. Drag its left handle four pixels to the left. Its X coordinate becomes 136 and its width becomes 48.
2. Press **Enter** to try the jump. Move with **A / D** or the arrow keys and jump with **Space**, **W** or **↑**. Collect every crystal, then touch the flag. **P** pauses or resumes and **R** restarts. **Esc** discards the run and returns to your scene.
3. Open **Export code**. Check the line for object 5, choose an unused game name and click **Export game**.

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

### Save and reopen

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

The exported package includes `package.blood`, `export.json`, the edited `src/level.blood`, [movement and a bot](game/src/world.blood) and [the painting](game/src/scene.blood). Play and export use the same simulation and drawing functions. The climber tries the crystals in scene order. It can miss a route that a person could play.

An export is a snapshot. You can hand-edit it and keep using Rend without Studio. Studio opens its JSON projects and does not import changes from Blood. Each export needs a fresh folder to protect hand edits. Use a lowercase letter followed by lowercase letters or digits, up to 32 characters, avoiding reserved names. The standalone binary defaults to `examples/` in its working directory. Set `--output /path/to/games` to choose the parent directory. For a game [outside the checkout](../docs/games.md#keep-a-game-in-its-own-folder), use its full path in place of the name, for example `./rend run /path/to/games/sunridge --target web`.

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

After [initialization](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle), the client can discover [six tools](tools.json) with [tools/list](https://modelcontextprotocol.io/specification/2025-11-25/server/tools). An agent can work entirely in game coordinates.

| Tool | Result |
| --- | --- |
| `inspect_scene` | Committed objects with stable IDs, `document.revision`, selection, history availability, `busy` and play state. Selection 0 means nothing is selected. |
| `render_scene` | The current game picture as a PNG without editor overlays or pending drags. |
| `edit_scene` | Apply 1–64 ordered `add`, `set` or `delete` operations together and save. A refused edit leaves the whole batch unapplied. |
| `control_scene` | Select, undo, redo, play, pause, restart, step or stop. Agent play and restart pause for exact steps. A person can resume in the window. |
| `preview_code` | Read the exact `src/level.blood` text for a name before exporting. |
| `export_game` | Write the game once under the configured output directory and return the new path. |

Successful `inspect_scene`, `edit_scene` and `control_scene` calls return the same observation as [structured content](https://modelcontextprotocol.io/specification/2025-06-18/server/tools#structured-content) and JSON text. Clients negotiating 2024-11-05 or 2025-03-26 receive just the text. Check `isError` before using a result.

Read `document.revision` first and pass the latest value as `revision` on edits, controls and both code tools. Document changes advance it, including undo and redo. Playing and selecting keep the same revision. On a stale revision, inspect again and reconsider the change. When `busy` is true a person has a drag, placement, field or export open. Wait for it to finish before writing. No tool accepts an arbitrary path, source text or shell command.

For example, on a fresh scene, send these arguments to `edit_scene` to widen the third platform and move the first crystal.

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
node tests/studio.mjs
node tests/studio.mjs --window
python3 tests/studio-x11.py
```

The [integration test](../tests/studio.mjs) uses a disposable project. It launches the executable over MCP, changes the scene, reopens it, builds the export through Rend and compares every pixel at ticks 0 and 24. The `--window` variant also opens a native window and needs a display.

The [Linux input test](../tests/studio-x11.py) starts private X servers at two sizes. It checks the compact window's inspector and canvas, a Shift-drag on screen and over MCP, held keys, releases and undoing an agent edit with the keyboard. On Ubuntu install `xvfb`, `xauth`, `libxtst6` and `x11-utils` for `xwininfo`.
