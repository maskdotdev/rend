# Fractara · Riftfall

Press **C** on the title screen or pick **Dungeons** to explore ten of Fractara's dungeons. The map covers 64 chambers in five pairs of routes. Each dungeon is a short run with its own guardian. A boon you choose after each chamber lasts to the end of that run.

**Enter** on the title screen starts the original five-room Quick Run. The middle three rooms change order and the Phase Lord waits at the end. A victory or defeat banks shards. Glassfang opens at 60 lifetime shards and Hearthguard at 160. The Breach puts 1,000 insects on screen at once. A victory opens Eclipse.

The game runs offline. Your knight, equipment and progress live on that device. Nothing in this game reads or changes a Fractara account.

## Start with a fight

```sh
./rend run riftfall --demo --target both
```

Watch the duelist time a counterstrike. **Enter** hands the fight to you. **Esc** during the demo opens the main menu. The demo uses a disposable save even after takeover. To keep your progress, play an ordinary session with `./rend run riftfall --target macos` or `./rend run riftfall --target web`.

| Action | Controls |
| --- | --- |
| Open the dungeon map | C, the top face button on a standard controller, or tap Dungeons |
| Choose a dungeon | Up or down to browse, left or right to see its partner, Enter to start. Tap a row for a preview, then tap Enter dungeon. |
| Move | WASD or arrow keys. On touchscreens drag on the left. |
| Strike | Hold Z or the primary mouse button. Aim with the pointer. Chain three strikes for a finisher. |
| Dodge | X or Space with a direction. A quick press during a swing keeps the direction you tapped. Steering as the dodge starts takes priority. |
| Lantern Nova | C or the secondary mouse button when focus is full. |
| Confirm or choose a boon | Enter or 1, 2, 3. The menu and ability diamonds respond to taps. |
| Pause, mute, fullscreen | Esc, M, F |
| Save a replay | V opens the Mac save panel or downloads an `.rfr` file in the browser. |

Watch the ground under your boots. Broken flecks of light catch the stone just inside the reach of each attack. They brighten during the last eight ticks. Walk past the flecks onto the darker floor to get clear, or dodge through the blow to earn 35 focus and a sweeping counterstrike.

Three cuts mark a swipe. A falling spark marks a moth strike. For a charge, the sparks show where the enemy is going. Only the cracked landing spot hurts. Before a shockwave, stones lift off the floor.

In **Eclipse**, your shadow trails you by 90 combat ticks. An earlier attack can leave a violet swirl. Lure enemies inside. Gold arrows mark targets. When the arrows close in and turn white, dodge **from inside** during the last eight active ticks. Four teal trails curl inward when you turn the strike. Each enemy still inside takes 24 damage once when it lands. Early dodges still get you out of danger.

## The dungeon map

Start with any of the first five. Each seal opens a specific partner, so you can follow one pair or explore the five entrances first. **Next dungeon** starts the newly opened route with fresh health and no boons. **R** retries the current dungeon. **Esc** at a result returns to the map. Leaving a paused run through the map forfeits the unbanked shards.

| Entrance | Guardian | Rooms | Opens | Guardian | Rooms |
| --- | --- | ---: | --- | --- | ---: |
| Ancestral Pit | Krogar | 5 | Hunter's Blind | Chimera King | 6 |
| Under-City Works | The Rat King | 5 | Drowned Altar | Leviathan's Avatar | 7 |
| Iron Monastery | Grandmaster Shin | 6 | Dragon Lair | Ancient Dragon | 7 |
| Fracture Point | Phase Lord | 6 | Anchor Crucible | Aethyron | 8 |
| Mother Tree | Mother Tree Guardian | 6 | Bloom Conservatory | Alraune, Bloom Queen | 8 |

The map takes its roster, room names and pairings from Fractara's dungeon definitions and background sets. It adapts them to a single-player arena. It leaves the separate generator trial and Tethered Moon encounter outside these routes.

* A **blue well** heals up to 12 health, refills Nova and banishes a wave after 42 ticks inside. Step out briefly to dodge and your progress drains slowly. You can fight through both waves instead.
* A **gold mark** identifies the captain. That enemy can cast its guardian's signature move once. Killing the captain cancels the spell and scatters the pack. Two marks give you five seconds after the first kill to stop the survivor calling for reinforcements.
* In a **last stand**, survive the timer or kill every enemy. Banished guards never pay shards or trigger healing.
* Against the three champions and ten guardians, dodge at impact and hit back to break their guard. Your lantern refills and you deal 50% more damage for a second. A floor mark that has already appeared can still burst.
* To fight your shadow in a cleared dungeon, highlight it and press **C** or tap **Eclipse**. A replay or Eclipse win cannot earn the same seal twice.

## Turn your own loss around

**Last Light** keeps up to three seconds of your actual inputs in the current room. The defeat screen names the killing blow when known.

| Key | What happens |
| --- | --- |
| 1 | **Replay my fall** shows how it happened. Move, strike, dodge or use the Lantern to take control. |
| 2 | **Rewind and play** waits at the earliest available moment. |
| 3 | **Last dodge** waits six inputs before the end, or at the beginning of a shorter history. |
| R in practice | Try the same fork again. The three numbered choices also work during practice. |
| Esc in practice | Return to the real defeat. Losing focus cancels practice too. |

Even a practice victory leaves the original result, recording, bank, unlocks and saved profile alone. V still saves the original run. Back at the real result screen, start another run normally.

Two small [recordings](../tests/riftfall/cases/README.md) make this easy to try.

```sh
./rend replay riftfall tests/riftfall/cases/all-three.rfr --rematch --target both
./rend replay riftfall tests/riftfall/cases/46-loss.rfr --rematch --target web
```

* **Two health left**. On the first loss press **3**, then tap **Left + X** together. The sword is still swinging. The queued westward dodge turns the fatal Echo into two kills.
* **The Phase Lord**. On the second loss press **3**, tap **W + D + X** together, then hold **Z**. Six ticks before impact all eight directions earn a perfect dodge. Only northeast wins with this follow-up. The knight finishes with 13 health.

## Build and share

The launcher installs the pinned Blood compiler. Headless play needs a native C compiler. A web page needs Clang and `wasm-ld`. The native player needs Apple silicon, macOS 15 or newer, and Xcode command line tools. Headless play and ordinary artwork builds need no Node.js or Canvas package.

### Refresh the artwork

Riftfall's [asset list](../examples/riftfall/assets/pack.json) selects a [Blood recipe](../examples/riftfall/recipe/src/main.blood). Builds run it automatically when the inputs change. To refresh the art separately and inspect what a renderer will use, run either command from the repository root.

```sh
./rend art riftfall --renderer quads
./rend art riftfall --renderer pixels
```

Each command prints a private folder under `.rend/art/riftfall/`. Both contain `riftfall.rpk` and an `inputs.json` listing the files read. Quads also produces `cast.png` and uses the WebP backgrounds listed in [the project](../examples/riftfall/export.json). Pixels packs the cast and chamber plates into its bank. Omitting `--renderer` chooses Quads. The next build with the same renderer and inputs can reuse the result. Leave these files in the printed folder.

The [classic recipe](../examples/riftfall/assets/classic.json) lists the original paintings, sprites, fonts and sounds. The [fitter](../tools/export/projects/src/packet_fit.blood) trims silhouettes, centers each pose and mirrors right-facing creatures. The [painter](../examples/riftfall/art/painter/src) draws costumes, carpets, lights and embers, lays out the cast and builds the renderer's tables. The recipe uses bundled font strikes and compiles separately from the player. The game also supplies a [Mac icon](../examples/riftfall/assets/icon.icns).

For the Fractara roster, set `FRACTARA_ROOT` to a local Fractara checkout with the runtime art, client and marketing images. The builder also looks under `~/code/games/fractara`. With no checkout it uses Riftfall's own enemy art for the same roles. Set `FRACTARA_ROOT=""` to test that fallback explicitly. Both share the same rules and recordings. Private creature sources stay outside this repository and generated atlases go into `.rend/`.

The six new arena paintings and the landmark sheet were generated for Riftfall. The original five halls also supply the four shared dungeon settings. Ordinary builds use the prepared assets. Rebuilding the source murals from the private paintings and the five decoded original frames is a separate step. The [plate tool](../tools/riftfall/plates.mjs) and independent Canvas comparisons use Node.js and the [locked artwork packages](../tools/art/package.json). Supply the decoded title as `plate-0.png` alongside the halls to rebuild all twelve WebP backgrounds. In the Pixels build, one table at the end of the atlas indexes eleven independent 480 × 270 Rend plates. On a scene change the renderer decodes one into the start of its existing wall buffer, expands it backwards and draws the chamber's static lighting, inlay and props once.

In the pixels build the ten guardians use Rend’s tile codec and [compact sprite rows](../examples/riftfall/src/portraits.blood). The player keeps two color samples per word and expands the visible guardian for the same clipping, attack lighting and hit effects as other foes. The compact format preserves all four bits of each color and alpha channel. The replay journal still holds three seconds of inputs.

The [twelve sound effects](../examples/riftfall/assets/audio) are edited game clips. To replace one, keep its name and export a plain, uncompressed 16-bit mono WAV at 22,050 Hz, at most two seconds long, with a 44-byte header. [The packer](../tools/export/projects/src/packet_recipe.blood) checks every header and measures the error before compressing a clip. The pickup and denial sounds come from Kenney's [Interface Sounds](https://kenney.nl/assets/interface-sounds) and the first victory cue from [Music Jingles](https://kenney.nl/assets/music-jingles), both CC0. The other nine are custom effects from Fractara.

### Export a player

```sh
./rend export riftfall --targets macos,web
./rend export check riftfall --runs 2
./rend riftfall demo --save .rend/duelist.html
./rend riftfall replay tests/riftfall/cases/all-three.rfr --rematch --save .rend/turn.html
```

The exporter prints the paths to a Mac ZIP and an offline HTML page. The check plays the packaged builds on the same seeds and compares their worlds and pixels. The last two commands save standalone pages at new destinations. Use `--target web` for just the HTML file. It contains the host, Wasm, artwork, fonts and sound, with no network requests. The Mac bundle is ad hoc signed for local testing. Store signing and notarization are separate.

An unseeded launch uses the local profile. Browser storage permissions and the file URL affect whether the save is available on reopening. Explicit seeds, replays, rematches and demos leave that profile untouched. A saved game recording contains a seed, starting profile, run-length encoded inputs, final world hash and checksum. The limit is 216,000 inputs, one hour at 60 Hz. Historical RFR1 recordings retain the old rules. RFR2 retains the dodge and Echo changes. RFR3 adds the dungeon map. Five base-three digits in the upper byte of the same save word track each pair as unopened, first seal earned or both seals earned. The lower 24 bits still hold bank, kit, victory and mute. Last Light restores this profile after each practice tick. Invalid recordings fail verification before playback.

## Let an agent play

```sh
./rend playtest riftfall --seed 1 --policy scout --save .rend/scout.rfr
./rend replay riftfall .rend/scout.rfr
./rend riftfall fork .rend/scout.rfr --draft 1 --card 2 --policy kite --save .rend/kite.rfr
./rend riftfall explore .rend/scout.rfr --draft 1 --save .rend/best.rfr
./rend riftfall rescue tests/riftfall/cases/46-loss.rfr
./rend playtest riftfall --policy bloom --seed 41 --save .rend/bloom.rfr
./rend replay riftfall .rend/bloom.rfr --sheet .rend/bloom.png
./rend riftfall explore .rend/bloom.rfr --draft 7
./rend playtest riftfall --policy duelist --trials 1000 --jobs 8
./rend playtest riftfall --policy scout --trials 100000 --jobs 15
```

* **Playtest** runs ordinary inputs at full speed. Choose `idle`, `scout`, `rush`, `kite`, `breach`, `eclipse` or `duelist`. The Eclipse policy receives a disposable unlocked profile. Ten more policies drive the map with ordinary button presses. Use `pit`, `works`, `monastery`, `fracture`, `mother-tree`, `hunt`, `altar`, `lair`, `crucible` or `bloom`. The last five start with the corresponding entrance seal. Each worker reuses a single world. The [Blood task pool](../tools/pixels/worker/src/run.blood) runs complete campaigns. Workers keep running totals, then combine them after the last seed. The first win and first loss always use the lowest qualifying seed. The CLI prints one JSON report and replays a saved case before it publishes the file. QA can still request every row and hash in seed order. No JSON, window, sound, artwork or journal is needed inside the simulation loop.
* **Fork** can change an input in any pixel game with `./rend fork GAME FILE --at N --keys KEYS --policy NAME`. The card shortcut above verifies the original, keeps the exact prefix up to a draft, and lets the requested policy continue from the selected card. **Explore** tries up to 81 combinations in a Quick Run or 2,187 across seven choices in an eight-chamber dungeon, saves work by sharing common prefixes, then reproduces the best path from the start before saving. All of it plays in one native process, so a full search of a recorded Quick Run takes about 50 ms.
* **Rescue** verifies a loss and tries eight dodge directions and a strike at each of the last eight input boundaries, where available. Each attempt follows up by holding strike. The result includes the actual dash direction and tick, even if the first press was buffered. A survivor at the time limit is still playing. Only a victory counts as a win.

## Compare the renderers

Riftfall defaults to [Rend Quads](drawing.md). It uses Metal on Apple silicon and WebGL 2 in a browser. Choose Pixels for a small memory footprint or a browser without WebGL 2. Both presenters accept the same save and input recordings. If WebGL 2 is unavailable, the hosted player offers **Play with Pixels**. The offline builds stay separate.

```sh
./rend run riftfall --target macos
./rend run riftfall --target web
./rend --renderer pixels run riftfall --target macos
./rend playtest riftfall --policy bloom --seed 41 --save .rend/bloom.rfr
./rend --renderer pixels replay riftfall .rend/bloom.rfr --target macos
./rend --renderer quads replay riftfall .rend/bloom.rfr --target macos
./rend export riftfall --targets macos,web --out .rend/exports/quads
./rend --renderer pixels export riftfall --targets macos,web --out .rend/exports/pixels
```

On an unlocked Mac, run `node tests/riftfall/compare.mjs .rend/first .rend/bloom.rfr`. If you need to change desktops during a measurement, prepend `REND_QA_ALL_SPACES=1` to let the temporary test window appear on each desktop. The driver refuses a recording if that window gets hidden. A disposable player runs the entire recording in each renderer and verifies that its new recording is identical. Use a fresh folder and `--reverse` for the other order. Use `--1x` for a second comparison at 960 × 540 in both players. Normally Metal draws at the window's backing resolution. On a 120 Hz display, add `--performance` to require both players to submit at least 115 combat frames per second with 95% of callbacks within one refresh interval.

The timing report covers combat after two seconds of warm-up. The host's callback includes drawing and submission. GPU time runs asynchronously and can overlap with CPU work. The native comparison timestamps each successful submission with the monotonic clock. Predicted display targets can repeat when a boon menu closes. Those targets are saved separately. A submission does not establish a physical scan of the display. Memory is the process footprint, with the lifetime peak including startup. `node tests/riftfall/renderers.mjs` checks both games through the map, all 64 rooms, Eclipse and old recordings. Pass `99` for 100 seeds of additional combat checks.

## How Riftfall connects to Rend

[Riftfall’s project](../examples/riftfall/export.json) declares both renderers along with resources, input bindings, observations and policies. Its [game code](../examples/riftfall/src) supplies Blood functions. Rend generates the platform bindings and uses the same players, recorder and playtest worker as [Foxfire](../examples/foxfire). See the [game interface](pixels.md) to make a new project.

For example, [the spectator](../examples/riftfall/src/spectator.blood) chooses the Duelist and waits 95 ticks at a draft. Neither player has to understand a draft. The [session](../engine/src/pixels.blood) calls the spectator, sends its inputs to the game and keeps the demo out of the player’s save. Changing the delay only changes Blood code.

The [shared commands](games.md) work with either game. The `./rend riftfall` shortcuts add terms specific to this game, including drafts, cards and dodge searches. The [command](../tools/export/projects/src/riftfall.blood) and its [searches](../tools/riftfall/search.blood.in) are Blood. The [search decisions](../examples/riftfall/src/search.blood) and observations live in the game. Both games also support [live edits](pixels.md#edit-a-running-game) and [local signed updates](pixels.md#test-a-signed-update-locally).

## Inside one frame

The [session](../examples/riftfall/src/session.blood) connects input, replay and save handling to the [Blood game](../examples/riftfall/src). The simulation advances at 60 fixed ticks per second. The [shared scene](../examples/riftfall/src/view.blood) chooses the positions, poses and draw order, interpolating on faster displays. Its [brush](../examples/riftfall/src/brush.blood) specializes at build time for a pixel buffer or a list of quads.

The pixel painter rasterizes the scene in Blood. The [Mac player](../platform/native/macos/pixels.m) uses IOSurfaces and the [browser](../platform/web/pixels.mjs) uses a 2D canvas. The [quads painter](../examples/riftfall/src/quads.blood) writes directly into a list of up to 12,288 instances. Metal keeps the backgrounds compressed and uploads one picture on a room change. The browser keeps decoded bitmaps for synchronous draws and restoration after losing the WebGL context. It reuses one background texture when pages have matching dimensions. Actors, effects and text share a single sharp atlas without mipmaps. It needs no CPU wall or full-frame texture upload. The two pictures can differ in edge smoothing, color quantization, lighting and fire patterns.

* The game state is **65,536 bytes**. A normal room indexes up to 32 enemy slots with 43 words of row and column masks. Larger groups use bounded lists. Both select the same neighbors, including the eight highest slots in an overfull bin.
* The [practice journal](../examples/riftfall/src/recall.blood) adds **209,696 bytes** to an interactive game. It stores a snapshot every 90 combat inputs. After defeat the same three pages hold the rewind point, the last dodge point and the disposable world. A retry copies a single page. Pauses consume no combat history. Manual takeover at a resume boundary still clears canceled actions.
* The two presenters have separate Mac budgets. Pixels must stay below 24 MiB of process footprint. The 120 Hz comparison tests Quads below 136 MiB through 1920 × 1080, including the driver and display surfaces. The Metal capture suite allows another 4 MiB for a logical render target and its CPU copy. Test larger displays separately. The Metal player fits its layer to the picture so black bars use no texture storage. It starts with two display buffers and adds a third only after repeated misses. After two seconds without a new picture, it releases the idle command queue. When you hide the window, it starts releasing spare surfaces after 300 ms, once outstanding requests and GPU work finish. Animated menus still draw.
* Each 960 × 540 pixel surface costs **2,073,600 bytes**. A new room replaces the old backdrop. Startup borrows the backdrop to expand the sprite atlas, then keeps only the visible spans. Glyphs use four bits of coverage per pixel. The Mac draws BGRA directly and the browser draws RGBA. There is no whole-frame color conversion in either live player.
* The pixel renderer's [ground lighting](../examples/riftfall/src/embers.blood) shades four pixels at a time. The warning uses the attack's own centre, radius and floor projection. Grain breaks up the reflected light just inside the boundary. A faint shadow reduces spill outside it. The reflection fades early in the blast. [Rendering tests](../examples/riftfall/src/embers_tests.blood) check the contrast on both sides of six different hit radii, preserve gaps in the light and exercise clipped marks at the edge of the screen.

## Verify a change

```sh
BLOOD_NO_VERDICT_CACHE=1 ./rend blood test engine --format=compact
BLOOD_NO_VERDICT_CACHE=1 ./rend blood test riftfall --format=compact
./tools/check-riftfall
./tools/check-riftfall --uncapped --trials 1000
./tools/check-riftfall --live --performance --trials 1000 --evidence .rend/qa/runs
./tools/check-riftfall --verify RUN_DIR
```

The live command checks both renderers. Repeat `--verify` with each printed folder for `RUN_DIR`. To isolate one player, add `--renderer quads` or `--renderer pixels` to the live command. Keep the Mac windows visible on a 120 Hz display for the pacing test. For browser checks alone use `--live --full --target web`. Live tests use isolated preferences and browser contexts.

The [Blood tests](../examples/riftfall/src/contract_tests.blood) include model checking for menu routes and property tests for generated histories. The [host checks](../tests/riftfall/check.mjs) compare native workers, Wasm, recordings and forks. They check a real loss, takeover, map transitions, victory, input cancellation, profile restoration, content sizes and the original tape after a practice win. The Mac Pixels test requires byte-identical BGRA buffers at the captured interpolation phase. The Metal test compares submitted commands byte for byte and checks a second, logical-size render against the [reference tolerances](drawing.md). A separate clock run disables screenshots. A [continuous journey](../tests/riftfall/dungeons.mjs) claims all ten seals from an empty profile, replays all the inputs, reloads the unsigned save and tries each shadow rematch. The offscreen Pixels check samples 32 locations on each subframe of a Quick Run and an eight-room Bloom Conservatory run, including the ten map previews. The full player checks compare the final dungeon recording in both browsers and the Mac player. Receipt verification checks file hashes and rebuilds the worlds from their inputs. It cannot repeat the original timing conditions.
