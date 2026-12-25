# Fractara · Riftfall

Fight through five chambers of the Fracture Point, pick a boon at each of four crossings, and bring down the Phase Lord. The middle three rooms change order. Any run that ends in victory or defeat banks shards. Glassfang opens at 60 lifetime shards and Hearthguard at 160. The Breach puts 1,000 insects on screen at once. A victory opens Eclipse.

The game runs offline. Your knight, equipment and progress live on that device. Nothing in this game reads or changes a Fractara account.

## Start with a fight

```sh
./rend run riftfall --demo --target both
```

Watch the duelist time a counterstrike. **Enter** hands the fight to you. **Esc** during the demo opens the main menu. The demo uses a disposable save even after takeover. To keep your progress, play an ordinary session with `./rend run riftfall --target macos` or `./rend run riftfall --target web`.

| Action | Controls |
| --- | --- |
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

The launcher installs the pinned Blood compiler. Headless play needs Node.js and a native C compiler. Verification and recordings also use the Wasm build, which requires Clang and `wasm-ld`. The artwork build uses npm and the [locked canvas and font packages](../tools/art/package.json). Web packaging uses Bun. The native player needs Apple silicon, macOS 15 or newer, and Xcode command line tools. Riftfall's [asset list](../examples/riftfall/assets/pack.json) names its backdrops, sprite sheets, fonts and sounds. The game also supplies a [Mac icon](../examples/riftfall/assets/icon.icns).

The [twelve sound effects](../examples/riftfall/assets/audio) are edited game clips. To replace one, keep its name and export a plain, uncompressed 16-bit mono WAV at 22,050 Hz, at most two seconds long, with a 44-byte header. [The packer](../tools/art/pack.mjs) checks every header and measures the error before compressing a clip. The pickup and denial sounds come from Kenney's [Interface Sounds](https://kenney.nl/assets/interface-sounds) and the first victory cue from [Music Jingles](https://kenney.nl/assets/music-jingles), both CC0. The other nine are custom effects from Fractara.

```sh
./rend export riftfall --targets macos,web
./rend export check riftfall --runs 2
./rend riftfall demo --save .rend/duelist.html
./rend riftfall replay tests/riftfall/cases/all-three.rfr --rematch --save .rend/turn.html
```

The exporter prints the paths to a Mac ZIP and an offline HTML page. The check plays the packaged builds on the same seeds and compares their worlds and pixels. The last two commands save standalone pages at new destinations. Use `--target web` for just the HTML file. It contains the host, Wasm, artwork, fonts and sound, with no network requests. The Mac bundle is ad hoc signed for local testing. Store signing and notarization are separate.

An unseeded launch uses the local profile. Browser storage permissions and the file URL affect whether the save is available on reopening. Explicit seeds, replays, rematches and demos leave that profile untouched. A saved game recording contains a seed, starting profile, run-length encoded inputs, final world hash and checksum. The limit is 216,000 inputs, one hour at 60 Hz. Historical RFR1 recordings retain the old rules. RFR2 records the new dodge and Echo rules. Invalid recordings fail verification before playback.

## Let an agent play

```sh
./rend playtest riftfall --seed 1 --policy scout --save .rend/scout.rfr
./rend replay riftfall .rend/scout.rfr
./rend riftfall fork .rend/scout.rfr --draft 1 --card 2 --policy kite --save .rend/kite.rfr
./rend riftfall explore .rend/scout.rfr --draft 1 --save .rend/best.rfr
./rend riftfall rescue tests/riftfall/cases/46-loss.rfr
./rend playtest riftfall --policy duelist --trials 1000 --jobs 8
./rend playtest riftfall --policy scout --trials 100000 --jobs 15
```

* **Playtest** runs ordinary inputs at full speed. Choose `idle`, `scout`, `rush`, `kite`, `breach`, `eclipse` or `duelist`. The Eclipse policy receives a disposable unlocked profile. Each worker reuses a single world. The [Blood task pool](../tools/pixels/worker/src/run.blood) runs complete campaigns. Workers keep running totals, then combine them after the last seed. The first win and first loss always use the lowest qualifying seed. The CLI prints one JSON report and verifies single saved cases in Wasm. QA can still request every row and hash in seed order. No JSON, window, sound, artwork or journal is needed inside the simulation loop.
* **Fork** can change an input in any pixel game with `./rend fork GAME FILE --at N --keys KEYS --policy NAME`. The card shortcut above verifies the original, keeps the exact prefix up to a draft, and lets the requested policy continue from the selected card. **Explore** tries up to 81 combinations, saves work by sharing common prefixes, then reproduces the best path from the start before saving.
* **Rescue** verifies a loss and tries eight dodge directions and a strike at each of the last eight input boundaries, where available. Each attempt follows up by holding strike. The result includes the actual dash direction and tick, even if the first press was buffered. A survivor at the time limit is still playing. Only a victory counts as a win.

## How Riftfall connects to Rend

[Riftfall’s project](../examples/riftfall/export.json) chooses the pixel renderer and declares resources, input bindings, observations and policies. Its [game code](../examples/riftfall/src) supplies Blood functions. Rend generates the platform bindings and uses the same players, recorder and playtest worker as [Quiver](../examples/quiver). See the [game interface](pixels.md) to make a new project.

For example, [the spectator](../examples/riftfall/src/spectator.blood) chooses the Duelist and waits 95 ticks at a draft. Neither player has to understand a draft. The [session](../engine/src/pixels.blood) calls the spectator, sends its inputs to the game and keeps the demo out of the player’s save. Changing the delay only changes Blood code.

The [shared commands](../tools/pixels/cli.mjs) work with either game. The `./rend riftfall` shortcuts add terms specific to this game, including drafts, cards and dodge searches. Their [search decisions](../examples/riftfall/src/search.blood) and observations live in the game. Both games also support [live edits](pixels.md#edit-a-running-game) and [local signed updates](pixels.md#test-a-signed-update-locally).

## Inside one frame

The [Blood game](../examples/riftfall/src) owns combat, enemies, menu logic, drawing, the agent and practice. The [Mac host](../platform/native/macos/pixels.m) uses AppKit, a display link and IOSurfaces. The [browser](../platform/web/pixels.mjs) uses Wasm and a 2D canvas. Both advance at 60 fixed ticks per second. Drawing can interpolate between two positions at a higher display rate. The renderer draws a 960 × 540 scene with depth-sorted actors, animated shadows, ground warnings, sparks, trails and lighting. It uses Blood software rasterization.

* The game state is **65,536 bytes**. A normal room indexes up to 32 enemy slots with 43 words of row and column masks. Larger groups use bounded lists. Both select the same neighbors, including the eight highest slots in an overfull bin.
* The [practice journal](../examples/riftfall/src/recall.blood) adds **209,696 bytes** to an interactive game. It stores a snapshot every 90 combat inputs. After defeat the same three pages hold the rewind point, the last dodge point and the disposable world. A retry copies a single page. Pauses consume no combat history. Manual takeover at a resume boundary still clears canceled actions.
* Each 960 × 540 pixel surface costs **2,073,600 bytes**. A new room replaces the old backdrop. Startup borrows the backdrop to expand the sprite atlas, then keeps only the visible spans. Glyphs use four bits of coverage per pixel. The Mac draws BGRA directly and the browser draws RGBA. There is no whole-frame color conversion in either live player.
* The [ground lighting](../examples/riftfall/src/embers.blood) shades four pixels at a time. The warning uses the attack's own centre, radius and floor projection. Grain breaks up the reflected light just inside the boundary. A faint shadow reduces spill outside it. The reflection fades early in the blast. [Rendering tests](../examples/riftfall/src/embers_tests.blood) check the contrast on both sides of six different hit radii, preserve gaps in the light and exercise clipped marks at the edge of the screen.

## Verify a change

```sh
BLOOD_NO_VERDICT_CACHE=1 ./rend blood test engine --format=compact
BLOOD_NO_VERDICT_CACHE=1 ./rend blood test riftfall --format=compact
./tools/check-riftfall
./tools/check-riftfall --uncapped --trials 1000
./tools/check-riftfall --live --performance --trials 1000 --evidence .rend/qa/runs
./tools/check-riftfall --verify RUN_DIR
```

Use the folder printed by the live command for `RUN_DIR`. Keep the Mac windows visible on a 120 Hz display for the pacing test. For browser checks alone use `--live --full --target web`. Live tests use isolated preferences and browser contexts.

The [Blood tests](../examples/riftfall/src/contract_tests.blood) include model checking for menu routes and property tests for generated histories. The [host checks](../tests/riftfall/check.mjs) compare native workers, Wasm, recordings and forks. They check a real loss, takeover, map transitions, victory, input cancellation, profile restoration, content sizes and the original tape after a practice win. The Mac test player captures exact BGRA buffers, which the Wasm renderer must reproduce at the captured interpolation phase. A separate clock run disables screenshots. The offscreen check samples 32 locations on each subframe. Receipt verification checks file hashes and rebuilds the worlds from their inputs. It cannot repeat the original timing conditions.
