# Rend on localhost

Use the [pixel game toolchain](../docs/pixels.md) with Node 22.16+, Clang, wasm-ld and the pinned Blood compiler. [Grand Siege](../docs/grand-siege.md) uses the local Fractara assets. Set `FRACTARA_ROOT` to your checkout if the packer cannot find them. For a separate checkout, point `BLOOD_WASM_LD` at the same absolute linker path if `wasm-ld` is local to this tree. See [workstation setup](../docs/preview.md#set-up-a-workstation).

From the Rend root, install the dependencies and start the loopback server.

```sh
npm ci --prefix tools/art
npm ci --prefix site
(cd site && npx playwright install chromium webkit)
npm start --prefix site
```

Open [the site](http://127.0.0.1:4317/), [our goals](http://127.0.0.1:4317/#mission) or [Studio](http://127.0.0.1:4317/#build). Set `PORT` to use a different port. Stop the server with Ctrl+C. Restart after changing source games, the server, the editor bundle, the shaders or the artwork. Existing CSS, HTML and browser modules update on reload.

## Play the games

[Foxfire](http://127.0.0.1:4317/play.html?game=foxfire) is a run through four stages of forest. Tap Space, ↑ or the screen to hop, hold for a leap, press again in midair, and keep holding on the way down to glide. D, → or the left third of the screen spends a tail to dash through thorns. Tails multiply every point. Bounces and burns build a chain, and a press just before landing keeps it alive. The chain adds its length to every wisp, and every third link grows a tail. **New trail** deals a new run. The page keeps your best score on each trail. Select **Watch bot** and play a move to take over. P pauses and R rewinds up to two seconds. In **Inside the engine**, tune the live game, advance a tick or copy a replay link. Replay links carry the moves. The player checks them against a fresh run before playback. [Links from the first days of the site](public/old-links.mjs), which start with `run=2`, still open for as long as the rules of their game stay the same.

**Play Riftfall** launches the full game with local saves. Use Enter to select, WASD to move, Z to attack, X to dodge, C to cast and V to download a replay. On a touchscreen, tap the menu and drag on the left. **Try a dodge** on the replay strip opens the seed 46 boss fight. Try all eight dodges, then download the winning replay. In Playtesting, compare two bots over the same seeds. The local server runs the campaigns and the browser verifies the selected recordings.

Command 100,000 fighters with the Grand Siege web player. Zoom to a formation, pan, track a fighter, cast a spell, switch to the bot or rewind. The roster samples the current fighters’ health every 15 simulation ticks. Fallen troops return as reinforcements. Use **Large controls** for touch. Gate health, time left, enemy kills and spell cooldowns come directly from the game. **In-game controls** restores the original interface. Keep the offline game and its Fractara artwork local.

The [Fractara hunt](../docs/milestone-3.md#start-a-hunt) runs locally. The site links to setup instructions. The multiplayer preview uses the Go server from your Fractara checkout.

## Edit Foxfire

[Open Studio](http://127.0.0.1:4317/?edit=foxfire#build) and try **Lower gravity**. Compare five bot runs or play the result yourself. If a build fails, you can keep playing the last successful version. **Offline game** saves the player, sound and artwork as a single HTML file for a WebGL 2 browser.

The public editor supports four combinations of the two presets. For other edits, choose **Save code**, then copy both Blood files into the kit’s `examples/foxfire/src` folder before launching. Studio still builds earlier Foxfire files with [compat](compat/) when both files come from the same download. Keep the compiler on loopback. The server accepts two files under fixed names and runs the resulting WebAssembly in the browser.

## Reproduce the checks

With the server running, open another terminal at the Rend root.

```sh
npm test --prefix site
```

The checks cover old Foxfire projects and replay links, editor recovery, offline play, Riftfall replays, Siege controls, bot comparisons, Lab measurements and the Targets input fixture. They write evidence under `.rend/site/`. Chromium and WebKit run at desktop and phone widths. Physical devices and native windows require separate checks.
