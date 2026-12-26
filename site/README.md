# Rend on localhost

Use the [pixel game toolchain](../docs/pixels.md) with Node 22.16+, Bun, Clang, wasm-ld and the pinned Blood compiler. [Grand Siege](../docs/grand-siege.md) uses the local Fractara assets. Set `FRACTARA_ROOT` to your checkout if the packer cannot find them. For a separate checkout, point `BLOOD_WASM_LD` at the same absolute linker path if `wasm-ld` is local to this tree. See [workstation setup](../docs/preview.md#set-up-a-workstation). Use Apple silicon for the Mac export. The signed update trial uses Playwright Chromium.

From the Rend root, install the dependencies and start the loopback server.

```sh
npm ci --prefix tools/art
npm ci --prefix site
(cd site && npx playwright install chromium webkit)
npm start --prefix site
```

Open [the site](http://127.0.0.1:4317/), [our goals](http://127.0.0.1:4317/#mission) or [Studio](http://127.0.0.1:4317/#build). Set `PORT` to use a different port. Stop the server with Ctrl+C. Restart after changing source games, the server, the editor bundle, the shaders or the artwork. Existing CSS, HTML and browser modules update on reload.

The site follows the system theme until you choose light or dark. Reduced motion starts the opening game paused. The platform guide distinguishes working desktop and web builds, mobile simulator and emulator checks, and the goal of reaching Steam and consoles.

## Try the five sections

1. **Engine**. Choose **Inspect scene** or click the sword. Move **Live layer** to compare the painting with the WebGL frame. The optional timing test lets you try five parries. Use the sliders to pause, advance one tick, rewind one second, change the light or inspect the Blood and GLSL. **Play Riftfall** launches the full game with local saves. Use Enter to select, WASD to move, Z to attack, X to dodge, C to cast and V to download a replay. On a touchscreen, tap the menu and drag on the left. **Try a dodge** on the replay strip opens the seed 46 boss fight. Try all eight dodges, then download the winning replay. In **Our goals**, try the two choices from Foxfire’s tick 328 and open either recording in the full player.
2. **Studio**. Start with [Foxfire](http://127.0.0.1:4317/?edit=foxfire#build) or [Driftline](http://127.0.0.1:4317/?edit=driftline#build). Apply changes to the rules or drawing code, test the bot with five settings and save an offline HTML game. Choose **Quiver** for the full workshop. Hold to draw and release to shoot. Change either Blood file or choose **Larger rings**. Build with Command+Enter or Control+Enter. A compile or adoption failure keeps the working preview. Test the game, fix the bot, compare results and export a playable copy as described below.
3. **Playtesting**. Compare two Riftfall bots on the same seeds. A native Blood worker runs the campaigns. The browser verifies the selected recordings and shows both fights. Use the separate Targets example to find a faulty input rule, shrink the failing case and check the corrected rule.
4. **Siege**. Command 100,000 fighters with the Grand Siege web player. Zoom to a formation, pan, track a fighter, cast a spell, switch to the bot or rewind. The roster samples the current fighters’ health every 15 simulation ticks. Fallen troops return as reinforcements. Use **Large controls** for touch. Gate health, time left, enemy kills and spell cooldowns come directly from the game. **In-game controls** restores the original interface. Keep the offline game and its Fractara artwork local.
5. **Lab**. Measure simulation and offscreen drawing separately. The sample chart replays the measured inputs. **Exclude first sample** rescales the plot to samples 2–120. Summary values and downloads always include all 120 samples. Memory here is the Wasm reservation. The Sunskip comparison uses the [recorded Mac experiment](../docs/micro.md). Lab also checks downloads of the original Quiver project and lets you try a signed update and rollback.

## Play and edit the two stage games

[Foxfire](http://127.0.0.1:4317/play.html?game=foxfire) is a run through four stages of forest. Tap Space, ↑ or the screen to hop, hold for a leap, press again in midair, and keep holding on the way down to glide. D, → or the left third of the screen spends a tail to dash through thorns. Tails multiply every point. Bounces and burns build a chain, and a press just before landing keeps it alive. The chain adds its length to every wisp, and every third link grows a tail. [Driftline](http://127.0.0.1:4317/play.html?game=driftline) is a race against the clock along five stages of coast road. Steer with ← → or A and D, hold Space to drift through bends and ↑ to boost. On a phone the same four buttons sit under both thumbs. Passing close, drifting and slipstreaming build a chain that pays out when you stop adding to it. A crash loses it. Each checkpoint adds time and mends one knock. **New trail** or **New route** deals a new run, and the page keeps your best score on each one. Select **Watch bot** and play a move to take over. P pauses and R rewinds up to two seconds. In **Inside the engine**, tune the live game, advance a tick or copy a replay link. Replay links carry the moves. The player checks them against a fresh run before playback. [Links from the first days of the site](public/old-links.mjs), which start with `run=2`, still open for as long as the rules of their game stay the same.

Both games keep their run in [a typed World](../docs/worlds.md) and play in the same session as every other Rend game, through [the headless player](../tools/pixels/machine.mjs) that Quiver and Riftfall use here too. The page reads the fields of `World` by name, so nothing on it counts words. Each game receives held buttons as left, right, action and alternate, from the table of keys, pads and touch areas in [the player](public/arcade.mjs). The same table words the results. Each game's `export.json` names its art and its table of sounds, which [sound.mjs](../platform/web/sound.mjs) plays from recordings or synthesizes. It provides its own rules, bot, drawing code, material and assets. The gallery and player use the same Rend WebGL 2 presenter. Performance Lab measures CPU generation of the draw commands for these two games. It verifies the selected frame against the measured run and excludes GPU rendering and monitor refresh.

Studio compiles free-form edits only on loopback. The public editor matches both full source files against the four published combinations for each game. **Save code** includes the two Blood files for the selected game. Copy them to `examples/foxfire/src` or `examples/driftline/src` in a fresh kit before launching. Files saved before December 27, 2026 are written against an older package. Studio still builds them, with what they need from [compat](compat/), as long as both come from the same download. `./rend` and the tests need the files of today. **Offline game** packages the running build, shaders, textures, sound effects and player as one HTML file. Open it in a WebGL 2 browser.

## Follow a failure through to a release

- In Studio, select **Quiver**, then choose **Test 10,000 rounds**. Up to four browser workers run Snap on seeds 1–10,000. The first loss opens automatically. Scrub to inspect another seed. Before playback the worker checks the recording against the final world hash.
- Choose **Fix the bot’s aim**. A one-line change in `quiver.blood` predicts where the ring will be when the arrow arrives. The hit test stays the same. Compare the same tick before and after the edit. Check recovered losses, lost wins and another 1,000 seeds. Save the JSON report to keep the inputs, source hashes, compiler version, timings and results.
- **Save code** includes both files, even unbuilt changes. When a matching verified round is selected, the ZIP also includes its recording and replay instructions in `PLAYTEST.md`. Follow the instructions in a fresh Rend checkout to work with the same project and recordings as a coding agent.
- Studio exports the current successful build as a standalone web page and, on Apple silicon, a Mac application. Both receipts identify the source used. The browser verifies the downloaded bytes. Editing invalidates the receipts and hides the old test report. Lab’s stock Quiver downloads are separate and cached for the server’s lifetime.
- Choose **Run update & rollback** in Lab. A disposable publisher signs the stock game, offers the current Studio web build and withdraws it. Each installation checks the files and a real Chromium launch receipt. A second offline run at seed 2, tick 30 compares rendered frames. For a visible difference, try **Larger rings**. A rule change can produce identical pixels at that tick. The installation and temporary key are removed afterward.

## How the opening game works

[Clash](../examples/clash/src/clash.blood) owns the game state, input, scoring and checkpoints. [Scene drawing](../examples/clash/src/scene.blood) emits Rend draw packets over a painted background. The server builds `clash.frame` at startup. [The browser host](public/stage.mjs) passes input and time to Blood and retains the recent checkpoints. The [web adapter](../platform/web/game.mjs), [WebGL 2 presenter](../platform/web/renderer.mjs) and [stage shaders](../engine/shaders/) validate and draw the frames. The artwork remains visible if WebGL 2 is unavailable.

Keep the server on loopback. It accepts the developer’s two Blood files under fixed names and a fixed manifest. Editable previews run as Wasm. Packaging checks the Mac signature without running the edited native app. Temporary builds and local evidence live under `.rend/site/`.

The Quiver workshop in [public Studio](https://rend.unyth.com/?edit=quiver#build) loads one of 24 precompiled versions and runs tests in the browser. Choose **Save code** to keep a custom edit, then replace `examples/quiver` with the saved `quiver` folder before starting local Studio. Only the local server compiles arbitrary changes and signs test releases. The public Lab lets visitors verify the files and frames from a recorded installation. The publishing tools live in `site/cloud/` in the development checkout.

## Reproduce the checks

With the server running, open a second terminal at the Rend root.

```sh
BLOOD_NO_VERDICT_CACHE=1 ./rend blood test examples/clash examples/foxfire examples/driftline examples/quiver --format=compact
npm test --prefix site
```

The suites write to fresh folders under `.rend/site/`. `site/compat.test.mjs` needs no server. It builds both games from the files that visitors could save earlier and requires the same run and picture.

| Folder prefix | Checks |
| --- | --- |
| `arcade-proof-` | Foxfire and Driftline draw lists, bot wins, losses, touch and keyboard, rewind, new and old replay links and invalid recordings |
| `creator-proof-` | Compiled source changes, both editor presets, error recovery, bot settings, source archives and offline HTML play |
| `riftfall-check-` | Full game launch, movement, actions, pause, save and downloaded replay |
| `clash-proof-` | Wasm frame and headless parity, input, exact replay, lighting, theme and WebGL recovery |
| `check-` | Navigation, goals, CLI recordings, the battle roster and controls, bot comparisons and benchmarks |
| `studio-` | Real edits, recovery after invalid code, playtesting, project handoff, offline play, stock downloads and installation |
| `packages-` | Browser downloads of edited Quiver, independent 100-seed package checks, signed update and restored files and frames |

The browser checks use local Chromium and WebKit at desktop and phone widths. Package comparison runs headlessly. Physical mobile behavior, native window presentation and display refresh require separate checks.

## Compare Driftline drivers

`./rend playtest driftline --policy NAME --trials 100` puts a driver on 100 routes. `idle` holds nothing, `dodger` only steers, `pilot` is the shipped bot and `daring` takes the risks. `hands` is the bot with a person's hands. It plans four times a second and presses up to 50 ms early or late. The others never miss, so only its numbers say anything about difficulty. `node benchmarks/foxfire/run.mjs` compares nine players of Foxfire, some of which plan ahead.
