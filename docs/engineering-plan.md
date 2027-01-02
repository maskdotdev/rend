# Rend engineering plan

**Build small, fast games that look good on older hardware, run across platforms and can be updated safely over the air.** Keep development code-driven. A developer or agent should be able to author, simulate, inspect, export and update a whole game from its own folder. Game teams own fun and balance. Rend owns the speed, accuracy and reach of that workflow.

**Make Rend [self-sufficient in Blood](#blood-self-sufficiency).** Write as much of the engine, players and development tools in Blood as we can while preserving performance, efficiency and correctness. Make it possible to finish a game without writing JavaScript.

Start with the [current targets, experiments and parallel assignments](frontier-targets.md). That plan sets the next build order. This document gives the design constraints, earlier measurements and [integration checks](#verification-before-integration). The [roadmap](roadmap.md) and [original frontier study](frontier.md) preserve earlier work. Targets are proposals unless linked to an enforced check.

## The demonstration that matters

Start with an empty folder. In one guide, make a polished little game with animation, sound, a custom material and a clear goal. Run 1,000 attempts without drawing. Open a loss, find when health changed, branch a single input and take over on another device. Install a small build on an older phone and play through a busy scene. Change one room over the air. Interrupt the download, resume, verify the update, preserve progress and recover from a deliberately bad follow-up. Play offline again.

Repeat the engine tests with a larger game. A small game exposes fixed costs. A large game exposes limits. Neither game should require a special case in a player.

## Priorities and order

| Work | Start | Exit evidence |
| --- | --- | --- |
| 0 · Headless proof and budgets | First | Fixed recordings and seeds expose divergence, slowdowns and byte growth. Select real older devices and record baseline numbers. |
| 1 · One game interface | After baseline | A small game and Riftfall use typed state, inspection, practice and forks. Remove redundant paths as their last callers move. |
| 2 · Playable guide | Alongside the first conversion | A team member and an agent independently build the same polished standalone game from the guide. |
| 3 · Saves and OTA | Design immediately, prove the content update before widening the rollout | One release updates a remote client, a broken release recovers, and both original and updated runs replay. |
| 4 · Platform delivery | Start hardware access and packaging immediately | Real play and recovery on six targets by default. Record exceptions explicitly. Consoles proceed in parallel. |
| 5 · Graphics and assets | With the starter and first hardware runs | A demanding scene looks intentional at each quality level and fits the weakest supported device. |
| 6 · Research | Continuous | Every experiment has a performance question, a demonstration and a decision to adopt, revise or archive. |

**Pre-release policy.** Prefer a clean design. Retire obsolete formats, adapters, flags and examples when they have no continuing purpose. No pre-release migration layer or deprecation period is owed. Preserve deterministic recording, replay, branching, practice isolation and simulation throughput. Keep the old revision as a test reference during a conversion. Once a release is distributed, explicitly define its supported save upgrades, rollback window and replay retention before the next update.

## 0 · Make headless proof and budgets the foundation

Pin the source revision, compiler, build flags, artifact identity, target, seed, starting profile and inputs before changing the code. Reuse the existing tests and recordings. Keep private captures and machine-specific reports under `.rend/qa/`. Check in small public fixtures, expected outcomes and reproduction commands. A reference result must come from the earlier build or an independent expectation.

| Fixture | What it protects |
| --- | --- |
| [External Moth](../tools/checks/src/elsewhere.blood) and [unregistered Beacon](../tools/checks/src/switch.blood) | No registration, no writes to an external project, renderer changes preserve inputs, saves and recordings |
| [Foxfire](worlds.md) | Typed fields, source edits, website play, a [winning fork at input 264](pixels.md#change-one-jump) and round trips through the shared session |
| [Riftfall](../tests/riftfall/cases/README.md) | A recorded loss and dungeon run, failure and recovery, practice isolation, Quads and Pixels. Use old cases to characterize behavior during conversion. |
| [Grand Siege](grand-siege.md) | Large worlds, memory bandwidth and sustained visible performance. Use local artwork for display checks. |
| [Messages](../tools/checks/src/messages.blood) and [Fractara](milestone-4.md) | Ordered external facts and offline replay. Use only the local fixture for server checks. |

Run all catalog contracts. For representative short runs compare state at every tick, including forks. For large runs compare checkpoints and replay the first differing interval tick by tick. Require exact simulation agreement between native, Wasm and replay. Judge pictures separately using the [drawing contract](drawing.md#how-close-is-the-same). A rendering difference never excuses a simulation mismatch.

**First failure to plant.** Change one input after a known shared prefix. Check the reported input, first affected field and outcome against an independently written expectation. Also plant a stale field map, a truncated recording and a stale device report. The evidence system itself must fail these tests.

### Headless checks are a primary product

The fast path needs no window, browser, GPU or network. Run seeded simulation, automated players, replay, fork, first-divergence reporting, save migration and update state transitions using local fixtures. Keep network, browser and hardware integration tests in separate jobs. Run a fast subset after a change and the complete affected suites before integrating. Save a minimized failing input, seed, expected and observed state, build identity and one replay command. Fail visibly on corrupt recordings or non-deterministic results. Report missing assets and unexecuted checks separately.

### Set budgets before optimizing

Select the oldest physical iPhone and a low-memory Android phone the team intends to support, plus an older integrated-GPU desktop and a modern reference device. Record exact model, OS, GPU, RAM, power mode, resolution and refresh. Establish the supported floor from measurements. Use throttling and emulators for diagnosis only. Publish a minimum device list before making a broad performance claim.

| Question | Proposed acceptance test for the starter and a representative action game |
| --- | --- |
| Do older devices stay responsive? | Target 60 Hz with a 16.67 ms frame interval. Over 20 minutes of active play, aim for fewer than 1% missed intervals and no unexplained stall over 100 ms. Compare the first and last two minutes. Measure input-to-visible-response at p50 and p95 separately. |
| What if the GPU cannot keep up? | Measure which costs dominate, then reduce decorative effects, texture detail or internal resolution. Offer a declared stable 30 Hz presentation only as a separate tested tier. Keep input, the 60 Hz simulation, scoring, collision and replays identical. Preserve text and essential cues. |
| Does it waste resources? | Track peak and steady CPU and GPU memory, allocations per tick, battery and thermal state, and time to release unused assets. Test repeated room changes, memory pressure, background and resume. Require bounded caches, no sustained growth, no avoidable work on a static scene and no new per-tick allocations in the reference loop. |
| Can a player start quickly? | Measure cold launch to first input, resume, shader compilation and first-use stalls. Propose under two seconds to input on a local installed starter. Report real network first play separately with bandwidth and latency. |
| Does the headless engine stay fast? | Run the same 1,000 seeds on the same worker count before and after. Compare outcomes, ticks per second, p99 tick and fork time, memory and the full edit-to-result time. Investigate repeatable regressions above 5%. Keep native, Wasm and interpreted runs separate. |

### Count every byte

Start with the [project download limit](../tools/kiln/build/src/core.blood) of 1,000,000 bytes by default. Keep the complete offline web starter below that limit. Report raw, compressed and installed totals separately. Do not apply one web number to a signed native package. Derive a per-target cap from the first clean export of an empty game, the starter and a content-heavy game. Record the exact limits before accepting the next size change. Keep the existing smaller or game-specific limits in force.

- Report engine, rules, art, fonts, audio, shaders and packaging separately. Include the first playable level, later downloads, peak unpacking space, steady disk use, retained rollback copy and cache cap. Never hide mandatory files behind a small loader.
- Compile out unused systems, including the updater in an offline-only game. Deduplicate assets by content, strip development data, subset fonts and pack by first use and change frequency. Break large bundles where a tiny edit forces a large transfer. Compare compression savings against decode time, memory and picture quality on the slowest device.
- Fail the release check on declared budget overruns. Show the largest contributors and changes from baseline. A metadata-only check transfers no unchanged payload. A one-room patch must leave unrelated assets untouched. Track cumulative download and disk cost over ten releases, including cleanup after rollback.

## 1 · Clean up the architecture by removing exceptions

At revision `eb62ba6`, 10 of 12 catalog games use numbered words. Driftline and Foxfire use typed worlds. Both already share [generated session entry points](../tools/pixels/session.blood.in). The [inspector](../tools/kiln/play/src/inspection.blood) refuses word games. Typed worlds now support [recorded-loss rematches](worlds.md#take-over-a-loss-in-a-player) in the web and Mac players. Riftfall’s game-specific battle history still needs its own comparison during conversion.

| Decision | Owner | Remove or prevent |
| --- | --- | --- |
| Resolve defaults, input bindings, limits and capabilities once per build | [Project validation](../tools/kiln/build/src/core.blood) and [presenter selection](../tools/kiln/build/src/presentation.blood) | A second interpretation in Studio, the exporter, docs or a player |
| Advance time, apply input and order outside messages | [Typed](../engine/src/play.blood) and [word](../engine/src/pixels.blood) implementations behind the current session | Host-specific game rules, parallel simulation loops and game-name checks |
| Name state for tools | [Layouts](../tools/kiln/build/src/typed.blood), [fields](../tools/kiln/build/src/fields.blood) and game declarations | Raw game offsets in tools or clients. The game owns the names. |
| Choose pictures, sounds and device interaction | Presenters and host adapters | Renderer choices changing rules, saves, workers or tape identity |
| Define game semantics | The game package | A shared player knowing what a dungeon, spell or charge means |

### Blood self-sufficiency

Prefer Blood for new portable behavior. Give each rule one owner and use the same implementation from native code and WebAssembly. Keep an adapter where a platform requires its own API, a library already does the job well, or measurements favor a specialized implementation. Record the reason and the test that would justify revisiting it. Checks are written in Blood too. New ones go into [`tools/checks/`](../tools/checks/src/main.blood), which drives a browser over the DevTools protocol without Playwright. A check that compares with another implementation keeps its independence when it moves: port the reference as its own program and compare the two before the JavaScript goes. A port keeps what the old tests found: plant the same faults and expect the same answers before you delete them. JavaScript stays only where a page has to call the browser, and in comparisons with a JavaScript engine itself. Add no new `.mjs` files.

Measure progress by the work a developer can finish with Blood and the dependencies that disappear. A smaller file count alone says little about either. Track these milestones separately.

| Milestone | First proof | Exit condition |
| --- | --- | --- |
| Share deterministic tools | Native campaigns, WebAssembly probes and device courses now use [one Blood input generator](../tools/pixels/worker/src/press.blood). | Pinned inputs, recordings and results match. A change to the generator invalidates only builds that use it. No test code enters a release. |
| Author a complete game | The [starter](first-game.md) uses Blood for all game code and JSON for settings and sound cues. Browser audio and input calls stay in the host. | From a clean external folder, change the rules, art, sound and controls, then play, record, inspect and export without writing JavaScript. |
| Discover and configure projects in Blood | [The resolver](../tools/kiln/build/src/) powers `./rend games`, including external folders. The build hosts consume its validated settings, player decisions and package graph. | Build and run the catalog without JavaScript. Keep command output, error locations, inputs, ordered build files and shipped bytes covered by tests. Measure cold startup, repeated reads and a whole catalog. |
| Playtest entirely in Blood | [The playtest command](../tools/kiln/play/src/playtest.blood) runs scripts, bots, parallel campaigns and rule comparisons, including watched edits. [The recorder](../tools/pixels/worker/single.blood.in) writes the existing tape format. | Require a cold run without JavaScript, identical recordings, independent replay and matching results across job counts. Keep wall time and memory separate from worker time. |
| Run the core development loop without Node or Bun | [Replay, forks and practice](../tools/kiln/play/src/recording.blood) and [inspection](../tools/kiln/play/src/inspection.blood) run in Blood. So does the staging of [a game's own tests](../tools/kiln/build/src/testing.blood). Keep independent WebAssembly checks and measure large worlds as well as small games. | In a clean environment with the pinned Blood and native toolchains, hide Node and Bun from PATH. Build a native game, run a seeded campaign, replay a loss, inspect a field and save a winning branch. The public commands, exit status and machine-readable results must agree. |
| Check and tune in Blood | [Game checks](../tools/kiln/play/src/check_logic.blood) and [tuning](../tools/kiln/play/src/tune_answers.blood) share native campaign results, replay evidence and a flash detector. [The WebAssembly pass](../tools/kiln/play/src/sample.blood) replaced the Node host and Chromium. It plays the module in Blood and draws only the pixels that the detector reads. | From a clean checkout without JavaScript, draw and check Lantern, tune the Counter fixture, replay the answer and verify the untouched original. Test planted faults, shaders and the Wasm build separately. |
| Pack and render in Blood | [Every build](../tools/kiln/build/src/art_build.blood) and [the raw frame renderer](pixels.md#pack-and-draw-with-blood) use Blood for RPA1, PNG, version-six atlas layout, adaptive PCM, rANS sprites and murals, and standard sprite and stage projections. Blood builds the [prepared artwork](../tools/kiln/build/src/art_recipe.blood) for [Riftfall](milestone-10.md), Fractara, Emberfall, Legions and Grand Siege. Foxfire uses `./rend art` to refresh its atlas. Blood rasterizes TrueType recipe fonts, decodes lossless and lossy WebP with alpha, fits sprite rows, builds indexed PNGs and encodes mural blocks. Web pages keep the smaller lossless atlas after comparing decoded colors. Compare with `./tools/check-faults render` and `./tools/check-pictures foxfire riftfall`. | Keep the comparisons with Chromium, which share no drawing code with Blood. Measure process launch, warm batches, memory and delivered bytes. Cover authored recipes, WebP, multiple pages and custom vertex programs separately. |
| Build Studio in Blood | [`./rend studio`](../tools/kiln/studio/src/studio.blood) stages, builds and tests [Studio](../studio/README.md), fetches its [locked packages](../tools/kiln/studio/src/studio_kit.blood) and packs the [Mac app](../tools/kiln/studio/src/studio_app.blood). A cold build makes the same executable, byte for byte, as the Node build it replaced. | `./tools/check-studio` builds, tests and drives Studio from an empty folder with Node and Bun hidden, on a Mac and on Linux. Keep the independent [window and MCP checks](../tests/studio.mjs) in Node. |
| Try a bad connection in Blood | [`./rend line`](../tools/line/src/line.blood) delays, cuts and silences connections in one loop over sockets that never block. In the same tests it holds 13 to 18 MB where the Node command held 55 to 163. | `./rend blood test tools/line` sets the clock by hand. The [line](../tests/commands/src/line_tests.blood) tests in Blood and the [connection](../tests/connection/real.mjs) checks in Node talk to the real command from outside. |
| Bundle web pages in Blood | [`./rend bundle`](../tools/bundle/src/bundle.blood) puts the browser's modules into one short file, which Bun did before. It leaves out what nothing uses and refuses what it cannot read with the file, line and column. Pages became up to 2% smaller. | [The independent check](../tests/bundle/check.mjs) runs a program with every part of the language and 12,000 random ones as they are and bundled, and plants faults that it has to find. The page build uses it. |
| Play WebAssembly in Blood | [A small machine](../tools/kiln/wasm/src/run.blood) checks a module, turns it into code for registers and plays about a billion of these a second on one thread. [Whole games](../tools/kiln/build/src/module_play.blood) give the same worlds and pictures as in V8 and take 5 to 25 times as long on one thread, 2 to 5 times on eight. | [Every instruction, invented and damaged modules](../tests/wasm/check.mjs) are compared with V8, and 20 planted faults have to be found. [17 games](../tests/wasm/games.mjs) are played by both. `./rend export check` uses it for `web` and `online`. |
| Compile games for every player in Blood | [The player build](../tools/kiln/build/src/player_build.blood) stages a game, writes its [session](../tools/kiln/build/src/player_text.blood), compiles a WebAssembly module or a library and plays the result in dirty memory to [check its world](../tools/kiln/build/src/player_world.blood). The Node build it replaced made the same bytes for 18 games as a page, for the tools, for the site, for the portable player and in machine code, and for three devices. | `./tools/check-pixels` and `./tools/check-games` build through it. A build that exists already answers in about 35 ms. |
| Build web pages in Blood | [The page build](../tools/kiln/page/src/html_build.blood) checks the options of a page, puts the program for exactly this game together, bundles it, packs the game, its artwork, pictures and music, and writes one file or a folder for a site. [Finished pages of pictures](../tools/kiln/build/src/html_pages.blood) come from the same place. The Node build it replaced made the same bytes for 402 pages of 27 games when both used Blood's compressor, which is 3 to 5% smaller than zlib for game code. | Tests in Node, Chromium and WebKit play the finished pages and read their recordings with code of their own. |
| Export and check games in Blood | [The export](../tools/kiln/export/src/export_command.blood) writes the packages of a session for every target with their receipts, and [the check](../tools/kiln/export/src/export_check.blood) reads a finished page, folder, [Mac app](../tools/kiln/export/src/export_app.blood) or [portable package](../tools/kiln/export/src/export_inside.blood), plays the game inside and compares the pictures. CMake and the platform's own tools still compile and sign the portable player. A new game goes from `./rend new` to a checked download without Node. In the original measurements a page of Quiver took 0.5 seconds instead of 2.7. The Node exporter it replaced gave the same answers and receipts for 14 games, apart from the sizes that the other compressor changes. The Mac packages of six games are the same file for file. About 50 portable packages for Windows, Android, iOS and Macs hold the same files, apart from times, signatures and backdrops that became up to 5% smaller with the same pixels. Both opened 458 damaged ones alike. The [compact cartridges](../tools/kiln/export/src/cartridge.blood) of Sunskip and Wispwake held the same files as before in half the time or less, and a check takes 0.1 seconds at most instead of one. | `./tools/check-blood` exports and checks a new game without Node, with the portable player too where CMake is installed, and damages a page and a Mac app on purpose. [Packages of every kind](../tests/wasm/games.mjs) are also played by V8, and [an independent reader](../tools/export/measure.py) opens the [portable ones](../tools/checks/src/portable.blood). Preserve checks of the legacy cartridge format with disposable fixtures. |
| Let people play in Blood | [`./rend share`](../tools/kiln/deliver/src/share.blood) serves pages from [one loop over sockets](../tools/kiln/host/src/serve.blood) and builds them in processes of their own, so no game can end the server. [`./rend runs`](../tools/kiln/deliver/src/runs.blood) replays what came back in the WebAssembly machine. A page opens in about 70 ms, a waiting server uses 15 MB and no processor time. [One reader of recordings](../tools/kiln/base/src/tape.blood) serves the native recorder too. It replaced the Node server and took or refused the same 2,400 whole and damaged runs. | `./tools/check-blood` serves a new game, sends a run to it and replays that without Node. Independent checks [send what no page would](../tests/commands/src/runs_tests.blood) and [play in Chromium](../tests/pixels/share.mjs). |
| Edit a running game in Blood | [`./rend dev`](../tools/kiln/deliver/src/dev.blood) builds a game for a browser and the [Mac app](../tools/kiln/deliver/src/dev_mac.blood), watches its files and hands on every revision. [`./rend live`](../tools/kiln/deliver/src/live_control.blood) steps, branches and verifies what is open. Everything happens in one loop with builds beside it. An open preview that nobody edits holds 5 MB where the Node command held 85. An edit takes as long as before, since the compiler decides that. | `./tools/check-blood` opens a preview, answers a command as its page would and edits the game, all without Node. Independent checks [edit running games](../tests/pixels/preview.mjs) in Chromium and [hide the Mac window](../tools/checks/src/live.blood). Omitting the game selects [Foxfire](preview.md) in the same session. An explicit [server command](games.md#debug-multiplayer) starts the game's own Blood host. Run `./tools/check-fractara-worker` to check the local gateway adapter without Node or Bun and `./tools/check-fractara --live --duo` for independent client and storage checks. |
| Make pictures in Blood | [`./rend replay`](../tools/kiln/play/src/picture_shots.blood) with `--frame` or `--sheet` plays the recording, draws with [a painter](../tools/pixels/painter/src/painter.blood) that no game is part of, and writes labelled sheets, close-ups, comparisons of two builds and videos. Shaders of a game's own, for quads and for the corners of packets, are compiled to Blood too, so nothing here opens a browser. Pixels and reports stayed the same in 44 cases over eleven games. In those measurements a warm sheet took 0.1 s for Quiver and 0.7 s for Riftfall, where the Node command took 0.25 s and 2 s. | `./tools/check-blood` makes a sheet and a picture without Node. [Close-ups](../tests/pixels/closeups.mjs) and [whole stages](../tools/check-pictures) are compared with the pages of Chromium and WebKit, and [shaders](../tests/shade/chromium.mjs) with WebGL in Chromium. `--evidence` compares a player with pictures drawn in Blood. |
| Open players in Blood | [`./rend run`](../tools/kiln/deliver/src/launch.blood) builds the Mac app or the page and opens it. `./rend replay` opens a verified recording the same way, or practice of a loss. With [`--evidence`](../tools/kiln/deliver/src/replay_evidence.blood), Blood checks what the Mac window and [browsers](../tools/kiln/deliver/src/evidence_web.blood) recorded and compares their pictures with a [fresh replay](../tools/kiln/play/src/witness_picture.blood). | `./tools/check-blood` opens a game, a recording and practice without Node, and refuses a win and a damaged file. [The same commands in the hands of an agent](../tests/pixels/agent.mjs) must give the reports that the Node command gave. |
| Search Riftfall in Blood | [`./rend riftfall`](../tools/kiln/riftfall/src/riftfall.blood) forks drafts, explores the cards and tries dodges in [one native process](../tools/riftfall/search.blood.in), where the Node command stepped a WebAssembly module. All 22 recordings of 127 compared commands are the same byte for byte. Exploring the draft cards of a recorded win takes 49 ms instead of 339. | `./tools/check-blood` repeats the searches without Node and compares their counts and recordings. [The game's own checks](../tests/riftfall/contracts.mjs) replay every result in the WebAssembly player. |
| Measure display timing in Blood | [`./rend pace`](../tools/kiln/measure/src/pace.blood) runs the Mac or browser player, serves a page to another device or reads a portable package’s stopwatch file. | Check the raw rows again with [`./rend proof`](games.md#prove-it-on-real-devices). A headless run cannot establish display refresh. |
| Compare devices in Blood | [`./rend devices`](../tools/kiln/measure/src/devices.blood) plans [the course](../tools/kiln/measure/src/course.blood), [builds](../tools/kiln/measure/src/devices_build.blood) it for this computer, phones and Windows, and [serves the page](../tools/kiln/measure/src/devices_visit.blood) that browsers play. That page is Blood too, apart from the few lines that start a WebAssembly module. | `./rend blood test tests/commands -k "devices:"` plants faults in games and finds them from outside. `./tools/check-blood` runs a course without JavaScript. |
| Search and pack the siege in Blood | [`./rend siege`](../tools/kiln/siege/src/siege.blood) plays, searches and answers sessions in [one native program](../tools/siege/worker/src/main.blood) instead of a C helper and a WebAssembly module, and [builds the players, pages and archives](../tools/kiln/siege/src/siege_pages.blood). All 32 files that 182 compared commands saved are the same byte for byte. Batches run as fast as with the C helper, and a session answers in a quarter to nine tenths of the time. The showcase ZIP no longer needs Python and Zopfli and became 11 KB smaller with [Blood's own packer](../tools/squeeze/src/brotli.blood). The [Blood recipe](../examples/siege/recipe/src) draws all three rosters with local source art. [An independent reader](../tools/checks/siege/src) verifies the field inside the app. | `./tools/check-blood` plays, searches and replays without Node. [The suite](../tests/siege/check.mjs) compares every word of a world with the WebAssembly player, and its [page](../tests/siege/showcase.mjs) and [website](../tests/siege/site.mjs) checks play the results in Chromium and WebKit. |
| Simplify players and delivery | Move portable save, update and asset decisions behind Blood interfaces. Reuse established signing libraries, platform storage, GPU APIs and browser services. | The same failure fixtures cover each host. Interrupted upgrades, rollback and offline play preserve progress. List every remaining external requirement by target. |

**What works today**

- Run `./rend blood test tools/kiln/art/src/recipe_tests.blood tools/kiln/art/src/webp_tests.blood tools/kiln/export/src/pages_tests.blood tools/kiln/build/src/painting_tests.blood tools/kiln/art/src/palette_tests.blood tools/kiln/art/src/distance_tests.blood tools/checks/artwork` for recipe, pixel and package checks. Their expected digests come from the Canvas and WebP tools that Blood replaced, so no such tool is needed.
- Use a project `.ttf` for unhinted quadratic outlines or the bundled strikes for historical pixels. The [atlas tools](drawing.md#text) accept the pinned Fontsource WOFF2 subsets. [`./rend font`](../tools/art/fonts/src/) reads files, decompresses Brotli, selects subsets, expands transformed glyphs, measures pairs, places glyphs and writes the table and PNG or lossless WebP pages in Blood. The native command uses the pinned Blood Brotli package and needs no JavaScript runtime after font installation. Regeneration can change antialiasing. Keep source atlases untouched when measuring a change.
- The [five Latin font files](../tools/art/strikes/README.md) used by the recipes are included. Run `npm --prefix tools/art ci --omit=dev` to install the two pinned families, then `./rend blood test tools/art/fonts --skip-tag noto`. The optional Noto fonts have their own install in `tools/art/noto`. Run `./tools/checks/run squares --browser` to play the multilingual menus and replay the typed text.
- Blood draws Foxfire's bough and birds, chooses PNG row filters, prepares portable icons and converts PNG and WebP paintings into murals. Run `./tools/checks/run prepared` to test a cold recipe, edits, races, failed builds and cache reuse. Convert JPEG, interlaced, 16-bit or oversized PNG paintings to an ordinary PNG first. Compare replacements with real inputs in an isolated build before removing each dependency.

- Run `./tools/check-faults players` and `node tests/worker/check.mjs` to compare the WebAssembly and native test players with the same pre-migration reference. Run `node tests/pixels/sources.mjs` to check that playtesting builds no web module, a broken edit keeps the last good comparison, and the site and shipped games leave the test players out.
- Run `./tools/checks/run starter --browser` to create [Lantern](first-game.md) from scratch, break and repair it, check three export sizes, play an export offline and reopen it with its best score, compare their recordings byte for byte and replay the pond shader in Chromium. The author writes no JavaScript. Playtesting, opening a player and exports for `web`, `online` and Apple silicon need only the native toolchain. The page is JavaScript, as every page is.
- Run [`./tools/check-blood`](../tools/check-blood) to build the native tools without JavaScript sources, Node or Bun. It also builds a font atlas from one isolated WOFF2 file and prepares both Riftfall renderers from the included sources. It lists Lantern, compares its settings by name and folder, races two recorders on a cold build, checks their bytes and plays a script and a campaign. It verifies a recording, tries alternate inputs, compares branches and recovers earlier rules after an edit. It rejects damaged recordings and refuses to publish a branch if the final world diverges. The Counter fixture verifies both a loss and its winning fork. Swarm checks a large typed world against a fixed WebAssembly recording. The [bundler](../tools/bundle/src/bundle.blood) puts a program of several modules into one file and refuses a mistake with its place. With `wasm-ld` installed, a new game is exported for `web` and `online` and both downloads are checked. The game, its recording and practice of a loss open. The recording becomes a sheet and a picture. The game is shared, a run comes back and replays, and an open preview takes an edit and a command. Its page is signed as an update, and a browser installs, updates and withdraws it if one is here. A broken rule makes `run`, `replay`, `fork`, `dev` and `export` name the author's file and line as JSON. On Apple silicon the game also becomes a signed app and a checked release. With CMake and the sources of SDL and WAMR it is packed with the portable player and checked. Keep legacy package checks independent of the current catalog. The Targets fixture runs 10,000 seeded trials, records a known bug, compares the case byte for byte, reproduces the failure and checks the corrected rule 100 times.
- Run `./tools/check-faults` for planted faults and independent replay, and `./rend blood test tests/commands -k "tune:" --engine native` for difficulty goals and patches. Add `--native` to the Rend commands to isolate the native implementation.
- Run `./rend blood test tools/kiln tests/players --skip-tag browser,app --format=compact` for the resolver, playtesting, replay, inspection, check, tune and update commands. Run [`./tools/check-updates`](../tools/check-updates) for signed updates of real games in browsers and Mac windows. The launcher keeps the compiler cache under `.rend/projects/.workspace` between source edits. It replaces staged sources under a writer lock and rechecks their content before publishing an executable. Run `node tests/pixels/compare.mjs` to test watched edits against per-seed results and `./tools/checks/run describe` for the public command and export decisions. The [host bridge](../tools/export/resolver.mjs) retains the path to the executable for one process. Batch related requests to avoid repeated process launches. Always read fresh project data when a preview rebuilds.

#### No new JavaScript

Write no new JavaScript or TypeScript, also not in tests, pictures, tools or servers. The one exception is the connection to a browser, which runs only JavaScript and WebAssembly. Keep that connection in `platform/web/`, limit it to calls that WebAssembly cannot make and put every decision in Blood. An independent check can be a second implementation in Blood, or a real browser that Blood drives, as [the page tests](../tests/players/src/page_tests.blood) do.

[`./tools/check-javascript`](../tools/check-javascript) enforces this at the start of `./tools/check`. It compares the names of the files with [the list of what is left](../tools/javascript.txt) and refuses any other, including one that is not in Git yet. It does not see code added to a listed file. After removing a file run it with `--trim`, which shortens the list. Only the owner of the project decides that a line may be added.

#### Font memory budgets

Run `python3 tests/font_memory.py --full` with the two font installs above. The [check](../tests/font_memory.py) launches the release executable in a new process for each build. It measures peak resident memory with `wait4`, including file I/O, decoding, rendering, compression and writing the output. Compilation and any JS adapter are outside that process. Use `--latin-only` without Noto.

| Workload | Peak RSS limit | Output check |
| --- | ---: | --- |
| Fresh 512 × 512 Fira Sans 600 atlas at 48 em | 8 MiB | At most 103,255 PNG bytes, stable table and image |
| First 361 consecutive Hangul syllables at 40 em | 10 MiB | One 992 × 992 page, stable table and image |
| All 11,172 Hangul syllables in one invocation | 16 MiB | All 31 pages and the table match their pre-port digest |

The first two rows take the maximum RSS and median elapsed time of three fresh processes. The complete set runs once to catch memory retained across pages. Custom page sizes and existing painted atlases can require more memory.

Run `./tools/checks/run squares --browser` for the runtime budget. Chromium and WebKit each have to allocate a single 1 MiB RGBA level for the dedicated Latin atlas and at most 1 MiB per streamed R8 page. Check actual uploads, CPU reference pixels and replay. The test also rejects a browser bitmap or canvas on the font path and caps the compressed input, header, output and largest observed inflater chunk together at 2 MiB per fixture page. The worker checks the header, exact length and deflate checksum before handing off the mask.

#### Streamed color memory budgets

Run `./tools/checks/run loading` to compare the shipped Blood module with an independent byte calculation and test cancellation during a partial upload. Add `--browser` for retry, hot reload, context restoration and recorded arrivals. Use `--cost` separately to measure a 2048 × 2048 WebP opening alongside a small page. It checks 2.5 MiB of worker scratch for native frame copies, 5 MiB for the forced canvas fallback and 3 MiB for queued transfers on this fixture. Scratch includes canvas pixels, readback and Wasm linear memory. The test also compares a transparent picture with a short last strip against a full canvas read. Each color picture can have two strips outstanding, each containing at most 1 MiB of base color and 336 KiB of smaller levels. Two pictures can overlap.

Include the decoded bitmap separately when estimating memory. For a 2048 × 2048 RGBA image that adds 16 MiB. The worker used to need a second full-size surface to draw the bitmap and could queue 21.25 MiB of levels per picture. These buffer counts exclude codec internals, garbage awaiting collection, browser caches, driver allocations and the final GPU textures. Measure process RSS and device memory separately. Compare worker throughput and time to arrival separately as decoding can overlap the upload.

On this Mac, the fixture used 2.38 MiB of worker scratch on the direct path and 4.38 MiB on the forced fallback. Queued transfers peaked at 2.66 MiB. In five paired fresh Chromium launches, sampling renderer RSS every 10 ms from before input until both arrivals, the median increase to the observed peak fell from 34.3 to 30.0 MiB. Repeated canvas readbacks alone reached 45.5 MiB despite bounded live buffers. Browsers can keep their backing memory until collection. Use a direct frame copy when available and recheck both paths after browser changes.

The offline page grew from 567,983 to 572,927 bytes. Across seven alternating launches after warmup, the median from input to both arrivals fell from 400 to 367 ms in Chromium with 4× CPU throttling and SwiftShader, and from 451 to 422 ms in WebKit. These timings describe this machine and this fixture.

#### Native streaming budgets

[Blood packs](../tools/kiln/art/src/stream.blood) RPI2 pages and [decodes](../platform/stream/src/decode.blood) them on a worker. The native game library includes the decoder. Intel Mac and ARM64 Windows exports use a separate machine-code decoder beside the interpreted game. Explicit `--interpret` exports and hosts without a native decoder use a private Blood Wasm instance. The [SDL host](../platform/export/pictures.c) owns file reads, length and CRC checks, cancellation, queueing and upload. A picture enters a replay only through the existing recorded arrival. A slower worker waits at that input without changing the simulation.

Each VP8 record carries the compressed partitions and arithmetic decoder state for one macroblock row. Keep unfiltered prediction samples separate from the filtered row awaiting its lower neighbour. Alpha uses lossless horizontal deltas. If the probability header exceeds 4,096 bytes or any row exceeds 280,000 bytes, use the lossless filtered strip path for the page. That path also handles PNG, lossless WebP and single-channel font masks. Color pages ship only the base level.

Keep the native queue within 512 KiB, including any partially uploaded strip. By default it holds two strips of at most 256 KiB each. The decoder reserves 280,000 bytes for input, 187,652 for history and 348,160 for output. Count transient codec buffers, the interpreter, thread stack, driver staging and GPU residency separately. Cap uploads at 256 KiB per frame and check 1.5 ms between submissions. A single driver call can overrun that time. By default a 2048 × 2048 color page uploads 21.25 MiB across four levels. Games without `pictures` omit the decoder.

Run `node --test tests/pixels/native-pages.mjs` for packing and independent pixel comparisons. With SDL 3.4 through pkg-config, run `node tests/pixels/native-pages.mjs --sdl` for exact upload bytes, cancellation, damage and shutdown with a full queue. The small VP8 alpha fixture always runs. Install `cwebp` and `dwebp` for the wider matrix. Run `./tools/checks/run portable walk` on a Mac or Linux display for recorded arrivals, damaged data and interpreter fallback after an update. `./rend blood test tests/players/src/decoder_tests.blood --tag opengl` stops the interpreted decoder in a picture that nobody wants any more, and `tests/players/src/library_page_tests.blood` with `--tag browser -k "a decoder that stopped"` does so in a page. Both need a new instance afterwards, because modules refuse every call after a trap since Blood 0.0.27.

Seven alternating pairs of fresh Apple silicon processes compared RPI1 and RPI2. The SDL probe reads from disk, checks records and submits to a byte sink without GL or frame pacing. Times and process peak RSS are medians. Page bytes precede archive compression.

| Input | Page bytes, old → new | Time, ms | Peak RSS, MiB |
| --- | ---: | ---: | ---: |
| 2048 × 2048 lossy WebP | 7,260,130 → 402,869 | 187.1 → 132.9 | 11.80 → 10.89 |
| 2048 × 2048 transparent PNG | 3,507,188 → 2,348,516 | 115.6 → 63.4 | 12.14 → 11.38 |
| 992 × 992 font mask | 151,442 → 151,214 | 4.98 → 3.84 | 10.39 → 10.48 |

For the two large pictures, the macOS ARM64 ZIP fell from 11,421,348 bytes to 3,499,439. The baseline repacked the previous player with the same game and its RPI1 pages. The compressed shell grew by 88,156 bytes. Check small games separately. These measurements establish neither foreground GPU memory nor time to first display on a device.

When measuring a player that interprets game code, check how it decodes pictures too. On the same Apple silicon Mac under Rosetta, the 480-input replay with the current pages took 27.25 seconds with `--interpret` and 14.23 seconds with the standalone decoder. The game used the interpreter in both runs. In three further pairs against the previous RPI1 player the median fell from 11.16 to 9.83 seconds. All runs ended at hash `412284216`. Compare paired runs under similar load. Rosetta cannot establish performance on Intel hardware or Windows.

#### GPU texture budgets

[Opt in per game](worlds.md#compress-streamed-textures) for streamed color pages. The [Blood kernel](../tools/kiln/codec/src/blocks.blood) writes 16 bytes per 4 × 4 block in place. Native decoders reserve 18 KiB for partial blocks between bands. The browser worker aligns bands to 32 rows so it needs no carry. With runtime-only encoding, native GPU-compressed pages can queue up to eight smaller strips. The producer stops once at least 256 KiB is queued. The last strip can take the total to at most 512 KiB. The runtime browser encoder keeps at most two strips per picture. A 2048 × 2048 page falls from 22,282,240 to 5,570,560 bytes over four levels, or from 85 to at least 22 upload passes at 256 KiB per pass. These are texture payloads. A driver can add padding, retain copies or emulate a format. Measure process and device memory separately.

Five alternating pairs per input on an Apple silicon Mac used the same RPI2 files and a hidden desktop GL context. Median elapsed time includes file reads, checks, decoding, encoding, uploads and a final GL finish. The probe sleeps 0.1 ms between polls without display pacing. Submission time sums CPU time in the upload calls. The last column is the median of each run's slowest poll.

| 2048 × 2048 input | Elapsed ms, RGBA → BC3 | Submission ms | Slowest poll ms |
| --- | ---: | ---: | ---: |
| Transparent PNG | 47.92 → 59.17 | 4.32 → 1.01 | 0.146 → 0.066 |
| Lossy WebP | 90.54 → 101.00 | 4.78 → 1.28 | 0.167 → 0.081 |

The worker spends more time encoding, but fewer uploads can shorten the wait between requesting a page and using it. A second set of five pairs simulated one upload pass every 16.67 ms with the same GL context and byte cap. The PNG took 87 → 23 polls (1,530 → 404 ms) and the WebP took 97 → 23 polls (1,705 → 403 ms). With a limit of two compressed strips, the same files had taken 44 and 65 polls. The probe includes empty polls and the final wait. Set `REND_GPU_60HZ=1` on the desktop probe to reproduce the cadence. These are offscreen timings. Host load affects them, and a device's actual frame pacing and memory use need separate measurements.

An independent block reader found all 2,232,463 fully transparent pixels in the base PNG level still transparent black in both formats. The rest of the image is lossy. Premultiplied RGB peak signal-to-noise ratios against the uncompressed base level were 43.0 dB for BC3 and 38.4 dB for ETC2 on the PNG, and 38.0 and 34.9 dB on the WebP. Inspect each game's art.

The six Walk RPI2 files were byte-identical. The ARM64 Mac ZIP grew from 3,499,919 to 3,505,791 bytes and the offline web page from 4,406,179 to 4,412,255 bytes. Games without the option omit the block encoder.

Run `node --test tests/pixels/blocks.mjs` for independent block decoding and band boundaries. Run `node tests/pixels/gpu.mjs --gl` with SDL3 and desktop GL to query all four levels, compare BC3 readback with a whole-page Wasm encode on supported drivers and check texture deletion. Run `node tests/pixels/gpu.mjs --browser` with Chromium and WebKit for upload sizes, fallback and release. Also compare recorded arrivals and final world hashes. Pixel colors can vary between formats.

#### Build-time GPU encoding

[Choose a mode](worlds.md#compress-streamed-textures) for the game. [Blood](../tools/kiln/build/src/bake.blood) decodes source files, premultiplies pixels, filters the levels and encodes the same blocks as the runtime. RGT1 binds a permanent GPU page to the source atlas by CRC and includes a checksum over the complete GPU page. RPI2 codecs 17 and 19 store BC3 or ASTC in independently checked deflate records, up to 64 KiB of blocks each. Unsupported drivers can use the [Blood reader](../platform/stream/src/unbake.blood) to expand the specific blocks Rend emits. It is not a general ASTC file decoder. The original game packet, simulation and recording formats stay unchanged.

The native baked player queues at most 16 strips and 1 MiB of payload. Web workers use at most 16 credits per baked compressed page or two for software expansion. Permanent web atlases inflate one at a time. Web and SDL stop submitting during play after the 1.5 ms time allowance or the byte allowance. One driver call can overrun the time allowance. Keep the ordinary RGBA path at 256 KiB per pass during play.

Five alternating pairs on Apple silicon using the offscreen GL probe and a pair of 2048 × 2048 pages gave these medians. Each row measures a single page. The paced probe sleeps after each poll, including the last. It includes time spent waiting for frames. The other measurement polls without a frame interval.

| Source | Runtime BC3, unpaced | Baked BC3, unpaced | Runtime, 60 Hz polls | Baked, 60 Hz polls |
| --- | ---: | ---: | ---: | ---: |
| PNG with alpha | 52.9 ms | 13.3 ms | 404.7 ms | 123.0 ms |
| Lossy WebP | 87.0 ms | 20.9 ms | 405.2 ms | 123.6 ms |

Holding the baked path at 256 KiB still took 23 polls for both files. The 1 MiB allowance reduced that to seven. The sum of the upload calls per baked page was about 0.9 ms at the paced cadence. A 512 × 512 filtered permanent atlas fell from 1,392,640 to 348,160 bytes of texture payload. Driver memory, display latency, browser arrival time and physical phone performance need separate measurements.

On the same six-file Walk fixture, the Mac arm64 ZIP was 3,924,736 bytes with runtime blocks, 5,050,904 bytes with every eligible page baked and 3,077,595 bytes with `"smaller"` and a permanent GPU companion. The PNG's native record fell from 2,348,516 to 1,431,198 bytes. The WebP would have grown from 402,869 to 2,391,450 bytes, so the compact build retained its VP8 rows. The compact browser stress page was 2,630,002 bytes, above the 1 MB offline export limit. Keep that limit and use smaller content for the export check.

The [ASTC profile](https://github.com/ARM-software/astc-encoder/blob/main/Docs/FormatOverview.md) uses one partition and direct RGBA endpoints. An independent ASTC decoder read all four levels. Premultiplied base RGB measured 44.35 dB on the PNG and 39.64 dB on the WebP. Every fully transparent PNG pixel remained transparent black across all levels.

Run `./tools/check-blood`, `./rend blood test tools/kiln -k "pages:"`, `node --test tests/pixels/blocks.mjs`, `node tests/pixels/gpu.mjs --gl` and `node tests/pixels/gpu.mjs --browser --baked`. The last test also exercises context restoration in Chromium. Compare packages with `./rend export check` and replay archived inputs on each available player. A package check alone provides no device rendering result.

#### First usable texture

[Enable the preview and prediction route](worlds.md#show-a-coarse-picture-first) for a typed quad game. The local target is under 50 ms to a **usable** texture. Measure early input, normal play, full detail and per-frame work separately. A cold network fetch can exceed the target before decoding starts.

* Blood validates the route, prepares the preview, chooses the detail representation and filters, encodes and decodes the block records. The player handles I/O, cancellation, upload credits and GL. No game clock or simulation step reads the prediction. Only the normal requested-picture arrival enters the recording. Replaying the same input stream may wait for data and can show different levels of detail on different frames.
* An RMP1 prefix has a 24-byte header with dimensions, format, compressed record length and a CRC of the paired detail payload. A native file holds the prefix followed by the body. Offline pages embed the two pieces. Online pages address each by its own content digest. The verifier checks both parts. A failed prediction cannot claim a place. A damaged demanded record must surface an error.
* With prebuilt blocks, level 3 moves to the front and RPI2 codecs 33 and 35 carry levels 2, 1 and 0 once each. Clamp the minimum LOD only after the last strip of each level succeeds. Changing the base level would break sprite coordinates computed with `textureSize(page, 0)`. A source-encoded refinement preserves the visible preview until the three finer levels are complete.
* Native speculation keeps one compressed prefix, at most 280,056 bytes. The web worker reserves 332,144 bytes of scratch for progressive loading and can retain one undemanded decoded mip of up to 256 KiB in BC3 or 1 MiB in RGBA. No speculative texture allocation. A demanded page still reserves the entire GPU mip chain. The web loader can spend an unused upload pass as soon as a preview is available. The transfer budget applies across places. The browser inserts one fence before checking the first mip. It checks for completion without waiting once between frames and subsequently at frame cadence. A slow driver can still delay readiness or exceed the submission budget.
* The compact Mac arm64 ZIP for the same two 2048 × 2048 stress pages and four small files grew from 3,077,595 to 3,110,828 bytes (+1.08%). The PNG's prefix is 25,192 bytes but moves existing blocks, adding just 24 bytes. The compact WebP keeps the source data and adds a 32,153-byte preview. The smaller online fixture predicts one 588-byte file at startup. The first-second byte estimate includes predicted prefixes.

Five native runs per source with prediction compiled out on Apple silicon, offscreen desktop GL, local files and 60 Hz polling. The probe reads an actual rendered pixel at the original sprite coordinates. The timing includes the readback. The worst submission column reports the median of each run's longest call to `pictures_upload`.

| 2048 × 2048 source | First sampled mip | Full detail | Worst submission |
| --- | ---: | ---: | ---: |
| PNG, compact | 19.8 ms | 127.7 ms | 0.26 ms |
| WebP, compact | 19.3 ms | 177.9 ms | 0.19 ms |

Run `node tests/pixels/gpu.mjs --gl --browser --mips` for prediction hits, a sampled color, release, driver refusal and a stalled HTTP body. The browser checks an actual screenshot while the detail response is withheld. Run `node tests/pixels/mip-time.mjs` to measure a generated PNG, or append a local 2048 × 2048 PNG or WebP path and a title interval in milliseconds. The test writes only to a disposable Walk project. Run separately from other heavy jobs for device comparisons.


Local 2048 × 2048 WebP on Apple silicon. Medians of five runs per mode, alternating the order. The title interval starts when the test player is ready. All remaining times start at the key press. The first mip column ends after the driver check. The game column ends when Walk observes the recorded arrival for this specific texture. Full detail ends at the final driver check. The whole-page baseline measures game arrival without mip-first loading. These figures exclude network and physical scan-out. CPU throttling with SwiftShader is a software-renderer stress test. It cannot establish older phone performance.

| Title interval | Player | Whole page | Mip without prediction | Predicted mip | Game with prediction | Full detail with prediction |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 150 ms | WebKit | 206.0 ms | 15.0 ms | 13.0 ms | 48.0 ms | 198.0 ms |
| 150 ms | Chromium Metal | 123.2 ms | 15.2 ms | 12.3 ms | 23.9 ms | 118.9 ms |
| 150 ms | Chromium SwiftShader, 4× CPU slowdown | 159.0 ms | 82.8 ms | 64.2 ms | 65.2 ms | 153.4 ms |
| 1200 ms | WebKit | 190.0 ms | 17.0 ms | 7.0 ms | 41.0 ms | 197.0 ms |
| 1200 ms | Chromium Metal | 120.0 ms | 11.9 ms | 9.8 ms | 20.4 ms | 105.2 ms |
| 1200 ms | Chromium SwiftShader, 4× CPU slowdown | 116.9 ms | 9.6 ms | 15.6 ms | 23.1 ms | 115.8 ms |

The early SwiftShader run missed 50 ms. The first upload reached the driver quickly, but GPU startup overlapped the request. The nonblocking check kept the median duration of the final error query to 1.0 ms for the predicted case. Earlier synchronous runs blocked the main thread for over 100 ms. On WebKit the same early run crossed 50 ms at game arrival in individual trials. Do not promise 50 ms for each request. Recheck on physical hardware with real art, competing uploads, input and representative network latency.

#### Adaptive texture residency

[Enable the target](worlds.md#limit-streamed-texture-memory) with `pictures.residencyMiB`. The native decoder and browser presenter compile the same [Blood policy](../platform/stream/src/residency.blood). Each presenter owns 640 bytes of planning state, including 16 bounded transition counters, a clock and five offered spares. On the web this memory belongs to the presenter in the main Wasm instance, outside the world and its recorded history. A new demand can select the physical mip immediately, even while the picture worker is busy decoding another file. It replans when demand, display size, format support or pressure changes. After two matching observations, a learned successor can replace the authored hint. Only the last changed nonempty place in a batch trains the predictor. A miss can cost one preview. No predictor writes to a world or posts an arrival.

* Use the lesser of the configured limit and 16 bytes per viewport pixel with a 4 MiB floor on the viewport term. Quarter the result under pressure. SDL uses window pixels, low-memory events and foreground restoration. The browser uses device-scaled viewport dimensions, a debounced resize, a pressure event when supplied or an out-of-memory upload failure, and `pageshow` for recovery. This estimates demand. No driver free-memory counter is assumed.
* Charge one byte per texel for supported 4×4 blocks, four for RGBA. Include every retained level. Keep unaligned pages, small pages and the coarsest requested levels even if these alone exceed the target. Allow the old and new allocations to coexist until the replacement preview is usable. If the author's limit holds both, keep the old one until the replacement shows as much. The target excludes driver overhead, transient staging, framebuffers, permanent atlases and decoder memory.
* Give a new page its target at once. Let a page that stays wait 800 ms before it sharpens, and double the wait up to 6.4 s each time the detail was hardly seen. Forget this after 16 s. The first relief from pressure raises detail immediately, whatever was walked past before. Stop new pages at mip 3 while demand changes within 200 ms, and refine them after 200 ms of rest, also when such a preview comes back from the spares. Hold detail for the same wait when only the display shrank and the author's limit allows it. Word 129 tells the host when to ask again. A hidden page asks when it is seen.
* Offer up to five complete textures that no place shows. Blood keeps one, hands it to a place or releases it. Spares fit inside the target together with the shown pages, and pressure releases all of them. A predicted file that is already a spare causes no transfer.
* Rebase the sampler coordinates and explicit LOD onto a physically smaller texture. The first complete mip replaces the old binding. Never expose an incomplete strip or record a quality change. On native prebuilt pages stop reading after the selected level. On the web skip the body for preview-only demand. Otherwise the browser fetches one complete body, then stops decoding baked records at the target. Compact sources still need source decode and filtering. Blood encodes only the requested refinements.

| Finest retained mip on one 2048² page | GL width | Levels | Block payload | RGBA payload |
| --- | ---: | ---: | ---: | ---: |
| 0 | 2048 | 4 | 5,570,560 B | 22,282,240 B |
| 1 | 1024 | 3 | 1,376,256 B | 5,505,024 B |
| 2 | 512 | 2 | 327,680 B | 1,310,720 B |
| 3 | 256 | 1 | 65,536 B | 262,144 B |

`./tools/check-blood` runs [the promises of this policy](../platform/stream/tests/residency.blood) without Node or a browser. They cover glances into the next room, pressure and its relief, running past pages and 600 random steps within each of four budgets.

Run `node --test tests/pixels/residency.mjs` to compare all 160 words after each of 4,096 decisions in the web and portable builds. It also checks predictor behavior, mandatory oversubscription and exact BC3, ETC2 and ASTC refinement bytes. Use `node tests/pixels/gpu.mjs --adaptive --gl --browser` for physical GL storage, sample colors, replacement, forced RGBA, stalled HTTP detail and arrival counts. Repeat with `--compact` in place of `--adaptive` for compact sources.

Run `REND_OS=darwin ./rend blood test benchmarks/streaming -k "streaming: "`, or `linux`, for play that goes on in Chromium and WebKit. A [disposable game](../benchmarks/streaming/src/flow_games.blood) with five 2048² pages meets refused memory, refused blocks, late, reordered and failed replies, a lost context, pressure, hiding and resizing. Each step has a time limit and an exact limit in bytes, and afterwards the card must hold what the plan counts. Four laps run through the rooms and may leave one before its picture arrives. After each the card must hold only what the plan knows. Then a steady lap waits for every picture while the plan sees a fixed pace, and the same room must hold the same files at the same levels. One recording with facts and arrivals in the same tick plays under four budgets and upload schedules. [The meter](../benchmarks/streaming/src/flow_meter.blood) names why each page changed and lists shown levels, the overlap of a replacement, spares and queued transfers apart. Process memory stands next to them as an observation. Chromium paints the pages because only lossy WebP stays smaller than its baked blocks. None of this is in an exported game. `./rend blood run streaming.main -- OUT.json NAME=FOLDER...` alternates frozen builds over a fixed route and keeps [every sample](../benchmarks/streaming/src/flow_time.blood).

When a detail transfer fails on the web, the player keeps the preview visible. It can reuse the texture while the same page, physical mip base and storage format still apply. A retry may send levels the player already shows. Those buffers go straight back to the worker. The player uploads only the detail it still needs.

The 4 MiB walk loses a reply after page 3 has appeared. It returns to the same room after eviction and compares every pixel with the recovered picture. With the same test on `52182488` and `00390f0c`, the peak in Chromium and WebKit fell from 5,505,024 to 4,128,768 bytes. The latter is two visible textures and one spare. Only one new texture was allocated during the retry step. The test page grew by 203 bytes. These totals count texture storage and exclude driver overhead.

Three alternating Chromium Metal pairs per budget compare this policy with the one of 796ca88d. Both ended every phase with the same detail. Times add up both places. Medians, before → after:

| Budget, phase | Texture bytes moved, MB | Preview, ms | Reduced detail, ms |
| --- | ---: | ---: | ---: |
| 4 MiB, look into the next room | 5.5 → 0 | 342 → 0 | 375 → 0 |
| 4 MiB, walk on | 13.8 → 6.9 | 1408 → 482 | 1534 → 523 |
| 4 MiB, run past nine stops | 5.6 → 3.3 | 731 → 1152 | 483 → 766 |
| 4 MiB, pressure twice | 6.8 → 6.8 | 1117 → 544 | 2950 → 6169 |
| 6 MiB, look into the next room | 33.3 → 0 | 1524 → 0 | 4946 → 0 |
| 8 MiB, walk on | 34.7 → 34.7 | 1474 → 993 | 1601 → 1615 |
| 8 MiB, turn back | 41.7 → 29.2 | 1850 → 908 | 2002 → 2702 |
| 64 MiB, turn back | 66.8 → 33.4 | 1772 → 658 | 1922 → 709 |

Running shows previews for longer because the old policy showed nothing instead: 276 → 57 ms blank at 4 MiB. The wait after repeated pressure costs detail and saves transfers only when pressure keeps coming. Eight cycles at 4 MiB moved 27.3 → 6.8 MB and changed the shown level 64 → 12 times, with reduced detail for 11.7 → 24.1 s. Spares raise the peak at 4 MiB from 2.75 to 4.13 MB. The disposable Foxfire moved the same bytes. Other work ran on this Mac at the same time, so the byte counts are firmer than the times. No physical low-memory device was measured.

`node tests/pixels/residency-time.mjs` measures only BC3 compression of prefiltered bands, rotating the order over 15 measured passes. Measure first use and end-to-end latency separately.

For a startup comparison, run `node tests/pixels/mip-time.mjs FILE.webp 150 --adaptive`, then replace 150 with 1200. Use a 2048² source. The additional variant uses the same prediction route with a 4 MiB target. The benchmark checks the physical allocation. It reports `preview` when the driver accepts the coarse level, `ready` when the game sees that file, `arrival` when both files are available and `lod0` when the finest **allocated** level is usable. For this BC3 sample the physical top level was 1024².

Five local runs per variant on the M5 Pro during other build activity, with no network. Values are medians in milliseconds. The paired column compares the existing predicted four-level configuration with adaptive residency. Use these for diagnosing the stages. The machine load and small sample make them unsuitable as release thresholds.

| Title interval | Browser | GPU preview, four levels → adaptive | Adaptive game sees file | Both files | Target detail |
| ---: | --- | ---: | ---: | ---: | ---: |
| 150 ms | WebKit | 12.0 → 16.0 | 60.0 | 61.0 | 209.0 |
| 150 ms | Chromium Metal | 7.0 → 10.9 | 22.8 | 22.8 | 117.1 |
| 150 ms | Chromium SwiftShader, 4× CPU slowdown | 167.8 → 261.7 | 265.1 | 265.1 | 327.7 |
| 1200 ms | WebKit | 20.0 → 9.0 | 20.0 | 67.0 | 223.0 |
| 1200 ms | Chromium Metal | 18.5 → 6.6 | 17.8 | 17.8 | 114.9 |
| 1200 ms | Chromium SwiftShader, 4× CPU slowdown | 20.9 → 23.2 | 32.5 | 32.5 | 131.2 |

The early software-renderer run submitted its preview at 13.5 ms but waited much longer for the driver. Even with the longer interval the slowest adaptive software preview took 85.8 ms. Keep startup and low-end hardware in the test matrix. A smaller payload alone cannot guarantee a 50 ms first frame.

#### Adaptive uploads

For packaged games with `pictures.residencyMiB`, [Blood](../platform/stream/src/upload.blood) controls the upload allowance independently of texture allocation. A cheap GPU submission does not imply available memory. The scheduler keeps one 32-bit word each for compressed blocks and RGBA. It starts at 1 MiB and 256 KiB respectively, checks elapsed time between copies of at most 64 KiB and permits one copy to make progress. A single driver call can exceed 1.5 ms. Submission time measures host work and driver stalls, not GPU execution time.

A submission over 1.5 ms halves the allowance and caps it to an estimate of what fits in 1.2 ms. A missed frame also halves it. Estimate cadence from recent active passes and ignore gaps outside 4–100 ms. After four fast, sufficiently full passes, grow by a quarter or at least one unit. A short tail alone cannot earn a bigger allowance. WebGL prioritizes previews and rotates the starting place. Native players send the sample to the existing decoder thread, which keeps the interpreter off the graphics thread. No timer or scheduler state enters the game or tape.

Run `node --test tests/pixels/upload.mjs` to compare 2,000 decisions in the exported game and standalone decoder, exercise backoff and recovery, and check that the ordinary decoder omits this export. Run `node tests/pixels/gpu.mjs --gl --adaptive` to inject a slow submit, verify that only the affected grant shrinks and check colors and arrivals as the texture resizes. The cold probe draws its first pixel with the streamed texture. It reports video initialization, window creation, context setup and preparation separately from the request. The predicted probe draws once and waits 35 ms before requesting. These are offscreen GL measurements with a small probe shader.

The quad fragment shader now loops over the same eight outline taps so the driver can compile the page-selection logic once per loop body. Check actual exported pages with `node tests/pixels/mip-time.mjs FILE.webp 150 --startup`. This starts a fresh browser for each of five samples per backend. No network or synthetic draw is involved. `title` and `input` are measured from navigation. All other times start at the input event. `preview` includes the production WebGL fence check, and `sprite` records the first draw submission using that file. Neither establishes scan-out. A 4× CPU slowdown with software rendering is a stress test. Keep physical older-device results separate.

On an M5 Pro under concurrent build load, five fresh browsers per backend ran the same local 2048² WebP with the 4 MiB budget and 150 ms title interval. These medians in milliseconds use the cold-process probe above. A new page in a running process can reuse driver work, so keep those results separate.

| Backend | Navigation to title submission | Input to upload submission | Input to usable preview | Input to sprite submission | Input to target detail |
| --- | ---: | ---: | ---: | ---: | ---: |
| WebKit | 107.0 | 15.0 | 20.0 | 67.0 | 228.0 |
| Chromium Metal | 104.6 | 3.6 | 7.5 | 19.5 | 119.4 |
| Chromium SwiftShader, 4× CPU slowdown | 250.9 | 13.1 | 418.5 | 426.4 | 484.9 |

A separate paired run alternated frozen exports of `d084359` and `18f37dd` in ten fresh throttled Chromium processes. Median time from input to sprite submission fell from 563.1 to 424.7 ms, while navigation to title submission rose from 229.3 to 269.9 ms. Navigation through the sprite, including the title interval, fell from 975.9 to 871.5 ms. After mobile emulation stopped, repeating the ten fresh launches brought sprite submission from 611.4 to 382.3 ms and title submission from 233.7 to 217.9 ms. The title result varied in direction. The software renderer still missed 50 ms on every cold run. Its largest delay was the wait after submission.

In the separate `--adaptive` run using a shared browser process per backend, the median adaptive sprite submission was 21.1 ms in Chromium Metal, 50.0 ms in WebKit and 31.4 ms in throttled SwiftShader. These runs include other variants before the first adaptive sample.

In a single cold native adaptive probe, SDL video initialization took 115.7 ms, the window 52.6 ms, the GL context 17.6 ms and preparation 1.1 ms. After that, the first request took 17.8 ms to become usable and 26.6 ms through sampled readback. Total time from probe entry through readback was 213.5 ms. The paired predicted probe sampled in 18.8 ms from request. These do not establish cold game launch on a phone.

For six alternating macOS replays per build, median maximum RSS went from 114.77 to 114.45 MiB. Median peak footprint went from 197.81 to 196.94 MiB as reported by `/usr/bin/time -l`. The ranges overlap. All twelve runs verified 480 inputs with hash `412284216`. With the compact Walk fixture, package size changed by +1,000 bytes on macOS, +721 on Windows, +1,512 on iOS and zero on Android. The small adaptive web fixture grew by 598 bytes offline and its online index by 304 bytes. With residency disabled, those increases were 354 and 316 bytes. The nonadaptive decoder omits the Blood export, but the shared web host still carries the dispatch code.

#### Cold initialization and shader specialization

Open the WebGL context while unpacking the game. On both WebGL and native GL, defer the lighting composite until a frame actually needs it. Link the vertex and fragment shaders together before checking results. If linking fails, retain the individual compiler diagnostics.

Blood packs one shared shader source with conditional sections for adaptive streamed projects using standard quads without clips or custom shaders. During packing it checks the visible quads for solids and sprites without outlines. A single scratch word tells the presenter which program can handle the frame. The presenter begins with the compact program only when the first list qualifies. An unsupported feature or a failed compact link selects the full program for the rest of that artwork's lifetime. The first complex frame can therefore incur a link cost. Test that transition as well as the first draw.

No second scan, GPU readback or timer feeds into simulation. The hint stays out of the world, recorded inputs and published draw list. Rebinding a program must restore the mip of the texture currently on screen, even while a replacement uploads. Exercise this with `node tests/pixels/gpu.mjs --adaptive --gl --browser`. Run `--compact` in place of `--adaptive` to exercise the other compressed fixture.

Add `--completion` to the startup probe to fence the first title and sprite draws. The probe flushes once after each draw and checks the fence without blocking, on a nominal 4 ms timer. This mode changes the workload. Keep it separate from submission-only runs. `titleGpu` is measured from navigation and `spriteGpu` from input. They include browser scheduling delay and bound the time by which the GPU finished the draw. Physical presentation still needs device evidence. Report the two intervals separately and count misses against 50 ms, even when the upload itself is fast.

On the M5 Pro, alternate frozen exports from `fec7786` and `9737069` in fresh processes, reversing order each pair. Walk used a local 2048² WebP, 4 MiB budget, 150 ms title interval, 800 × 400 viewport and the completion probe above. Each row gives medians over six launches per build, in milliseconds, from samples rounded to the nearest millisecond. The machine was under heavy concurrent build load. Fresh processes can still share driver caches.

| Backend | Navigation to title GPU, before → after | Input to preview, before → after | Input to sprite GPU, before → after | Sprite under 50 ms, before → after |
| --- | ---: | ---: | ---: | ---: |
| Chromium Metal | 106 → 88 | 18.5 → 15.5 | 35.5 → 31.5 | 5/6 → 6/6 |
| WebKit | 141 → 146.5 | 16 → 11 | 35.5 → 71.5 | 4/6 → 0/6 |
| Chromium SwiftShader, 4× CPU slowdown | 501.5 → 367 | 647 → 465 | 737 → 511.5 | 0/6 → 0/6 |

Walk linked one compact program instead of the full and lighting programs. In a separate WebKit repeat, run all six orderings of the baseline, initialization alone (`2480f89`) and complete change. The respective title medians were 100.5, 100 and 108.5 ms. Sprite medians were 67, 66.5 and 65 ms. WebKit shows no reliable improvement. In an earlier separate run a throttled launch reached the 10 s timeout. The five-launch completion probe subsequently passed on all three backends. No backend met 50 ms from navigation to first title consistently. These tests establish neither physical older-device latency nor input-to-display latency.

Repeating the 36 alternating launches after emulation stopped gave these medians under lighter load. The title improved most on the software renderer. Its slowest sprite still worsened from 449 to 540 ms. The hardware-backed sprite results were essentially unchanged.

| Backend | Navigation to title GPU, before → after | Input to preview, before → after | Input to sprite GPU, before → after | Sprite under 50 ms, before → after |
| --- | ---: | ---: | ---: | ---: |
| Chromium Metal | 84 → 73 | 11 → 11.5 | 27.5 → 27.5 | 6/6 → 6/6 |
| WebKit | 79 → 76 | 13 → 16.5 | 63 → 63.5 | 0/6 → 0/6 |
| Chromium SwiftShader, 4× CPU slowdown | 411.5 → 335 | 367 → 307 | 407 → 342.5 | 0/6 → 0/6 |

The separate native GL cold probe took 111.3 ms for video initialization, 54.1 for the window, 16.3 for the context and 1.1 for preparation. Time through first readback was 208.2 ms, including 25.4 ms from the texture request. This timed probe uses its own small shader. The program-switch regression test uses the exported shaders.

Six alternating macOS replays per build verified hash `412284216` on 480 inputs. Median maximum RSS went from 103.03 to 103.28 MiB and median peak footprint from 191.27 to 174.34 MiB. The compact fixture grew by 1,608 bytes on macOS, 1,418 on Windows, 2,317 on iOS and zero on Android. The small adaptive web export grew by 422 bytes offline and the online index by 292 bytes.

#### First draw and page-side image decoding

Adaptive web players now pack the first Blood draw list once, before decoding the atlas. For a stock shader with variants, WebGL submits exactly the program selected by that list. It checks link status and resolves uniforms after setting up the textures. A failed compact program falls back to the full shader on the same frame. No hidden warm-up draw, timer-driven game tick or extra simulation input is needed. Other artwork still follows the ordinary loading path.

Some browsers cannot decode a local bitmap in a worker. In a WebKit trace the coarse mip was ready 6 ms after input, but the page began opening a 2048² detail image at 15 ms. The next frame arrived at 61 ms. For this fallback, `platform/stream/src/upload.blood` gives a pending preview up to two refreshes to reach the regular game loop and yields one final refresh before opening the bitmap. The three-refresh bound matters when a replay waits for a second file on the same worker. A changed request ticket cancels the pending decode. Worker decoding, ordinary images without previews and native playback keep their existing schedules.

Run `node tests/pixels/gpu.mjs --adaptive --gl --browser` for first-link refusal, single-draw recovery and the later program switch. Run `node tests/pixels/gpu.mjs --compact --gl --browser` to force page-side decoding and verify each browser recording in native Blood and Wasm. Live arrival ticks can differ. Each recorded sequence must replay exactly.

The startup probe with `--completion` reports `linkGap` from link submission to the player's first status query, `linkWait` inside that query and `afterPreview` from a confirmed preview to sprite submission. The driver can still perform work after the link query. A zero wait means the interval was below the timer's resolution.

Eight pairs per backend alternated fresh processes in both orders on the M5 Pro during concurrent builds. The frozen Walk exports were `e474798` and `ca1703c`, with the same local 2048² WebP, 4 MiB limit, 800 × 400 viewport and 150 ms title interval. Values are median milliseconds before → after. Title time starts at navigation. Sprite and detail time start at input. The count applies to the sprite only.

| Backend | Link status wait | Title GPU | Sprite GPU | Target detail | Sprites under 50 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| WebKit | 5 → 0 | 141.5 → 120.5 | 38 → 33.5 | 257 → 282.5 | 7/8 → 8/8 |
| Chromium Metal | 5.2 → 2.3 | 93.5 → 79.8 | 25.7 → 32.6 | 121 → 126.6 | 8/8 → 8/8 |
| SwiftShader, 4× CPU slowdown | 2.7 → 1 | 488.8 → 453.1 | 807.5 → 704.1 | 817.6 → 779.7 | 0/8 → 0/8 |

WebKit's slowest sprite went from 86 to 47 ms. Full detail arrived later, and the Chromium Metal sprite median regressed in this sample. No cold title met 50 ms. Software rendering under CPU throttling does not establish physical older-device behavior. The native GL path does not use the WebGL link overlap.

We repeated the same eight pairs after `tools/check --full` and the other browser tests finished. The machine still had other work running. CPU idle time ranged from 0% to 25% in two-second samples.

| Backend | Link status wait | Title GPU | Sprite GPU | Target detail | Sprites under 50 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| WebKit | 6 → 0 | 115 → 117.5 | 67 → 30.5 | 223.5 → 239.5 | 1/8 → 8/8 |
| Chromium Metal | 4.2 → 2 | 82.9 → 76.4 | 29.2 → 25.5 | 122.9 → 115.9 | 8/8 → 8/8 |
| SwiftShader, 4× CPU slowdown | 2.8 → 1.2 | 467.4 → 438.3 | 494.6 → 494.7 | 541.3 → 566.5 | 0/8 → 0/8 |

On WebKit the median interval from preview confirmation to sprite submission fell from 47.5 to 12 ms. Its slowest sprite went from 118 to 35 ms. Both sets showed a later full-detail image on WebKit. The Chromium Metal sprite median and WebKit title median moved in opposite directions between sets, so neither has a reliable speedup here. No cold title met 50 ms in either set. A shorter link check alone cannot account for the time to the first completed draw.

In a separate six-pair Chromium Metal run, the median of the highest renderer RSS samples per launch was 143.70 → 143.62 MiB, sampled approximately every 30 ms. This excludes the GPU process and can miss transient peaks. The game module used 1,114,112 bytes of linear memory in every run. The small adaptive web fixture grew 491 bytes offline and 460 bytes in the online index. The compact macOS zip grew 11 bytes.

#### Cold WebGL setup and the first draw

The measurements in this section describe the page of that time. It opened the browser context on the game canvas while decompressing the host, then waited for the whole document. [Play during the download](#play-during-the-download) replaced both steps. Preview pages keep their own startup path.

For an adaptive stock shader without clips, the Blood packer replaces a missing atlas or backdrop lookup with opaque black. Each replacement preserves shader line numbers. The packer leaves the sampler alone if another read remains. Authored and prepared pages, custom shaders and streamed slots keep their samplers. On the initial web load, Blood also compares the entire PNG against the packer's default bytes. Only the combination of a match and a marked shader lets WebGL skip decoding and allocation. The empty Walk fixture now needs just one transparent texture shared by the streaming slots. The native GL player gets the shader simplification but retains its own context and texture setup.

Use `node tests/pixels/gpu.mjs --adaptive --gl --browser` to check authored pages and both missing pictures, including an intentionally rejected compact shader. The browser test checks the active samplers, actual pixels over colored solids and the absence of duplicate contexts or draws. The Wasm classifier test in `node --test tests/pixels/upload.mjs` mutates every byte of each default. Any change must take the normal decode path.

Run `node tests/pixels/mip-time.mjs FILE.webp 150 --startup --completion` with a local 2048² image. Add `--slow-cpu` to run Chromium alone with a 4× CPU slowdown and its regular GPU backend. Check the reported renderer. The regular throttled run uses SwiftShader. Neither setting represents a particular phone.

`contextStart` is time from navigation to the first WebGL request. `contextCall` and `drawCall` measure synchronous browser calls. `contextGpu` starts at the first context request, while `titleGpu` includes navigation and parsing. Both end when the probe observes the first draw fence. `afterDraw` includes driver work and the delay before the next poll. It cannot isolate pipeline compilation or display scan-out. Each launch starts a new browser process. The OS and driver may retain shader caches between launches.

On an M5 Pro we alternated fresh launches of frozen Walk exports from `b55b72a` and `d5eac96`, reversing the order each round. Each used the same local WebP, 4 MiB budget, 800 × 400 viewport and 150 ms title interval. Each set ran eight pairs per backend. We added CPU-throttled Metal after the first set. The last set included a third experimental HTML decoder between builds that was excluded from both columns. The table pools the baseline and changed launches from the four comparisons. Median CPU idle time in the four sets was 0.5%, 0%, 18% and 1.5%. Small differences can move with load.

| Backend | Launches per build | Navigation to title GPU | Context request to title GPU | Input to sprite GPU | Sprites under 50 ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| WebKit | 32 | 92.5 → 89.5 | 37.5 → 47 | 28.5 → 31 | 31 → 30 |
| Chromium Metal | 32 | 83.9 → 79.6 | 45 → 44.3 | 31.5 → 29.8 | 32 → 32 |
| Chromium Metal, 4× CPU slowdown | 24 | 233.8 → 230.7 | 108.3 → 151.9 | 31.5 → 29.5 | 24 → 24 |
| SwiftShader, 4× CPU slowdown | 32 | 428.4 → 386.6 | 294 → 297.4 | 553.1 → 617.8 | 0 → 0 |

Times are medians in milliseconds before → after. No cold title finished within 50 ms. An earlier context request overlaps more work but can increase the measured interval from that request to the first completed draw. WebKit and SwiftShader had slower median sprites in all four sets. In the set with the most spare CPU, Metal's title regressed from 69.5 to 76.9 ms while WebKit's improved from 74 to 71 ms. The experimental decoder improved some startup times but produced inconsistent sprite results, so the player keeps its existing byte conversion.

Removing bitmap decoding also exposed more link wait. The first changed launches in the initial WebKit and Metal comparisons took 381 and 239.9 ms respectively, with 245 and 131 ms inside the link check. Both observations count. These runs cannot separate cold driver compilation from contention. Test a physical older device before making a support claim.

The small adaptive fixture gained 1,046 bytes offline, 636 bytes in the online index and 4 bytes in the macOS zip. Six other pairs on Chromium Metal used 1,114,112 bytes of Wasm memory each. Median peak renderer RSS was 143.72 → 143.40 MiB. Sampling began at player readiness and continued every 30 ms through image loading, excluding the GPU process and earlier startup allocations.

#### Asynchronous shaders and the opening frame

On an ordinary web export the quad renderer submits the base shader and every required material pass before decoding the first bitmaps. It flushes once and waits for the images before asking for status or uniforms. A failed image drops every pending program. If a material fails, the renderer releases both the completed and the unchecked programs from that batch. A live replacement keeps the last working materials until the entire new batch succeeds.

For [adaptive quad exports](worlds.md#show-the-opening-frame-during-shader-compilation), the web and portable players use [one Blood function](../platform/stream/src/clears.blood) to examine the actual first draw list. They supply the fitted viewport and 40 words of scratch space. At most eight opaque rectangles qualify. The plan preserves order, clips to the viewport and joins adjacent same-color tiles. Every visible edge must be integral. A single refusal discards the whole plan. The regular shaders handle other pictures, including sprites, lettering, lights and materials.

The adaptive web page starts one picture worker before opening WebGL. It can unpack and compile the [Blood decoder](../platform/web/strip) while the browser opens the graphics context and the player. It allocates decoding scratch on the first prediction or demand. The worker signals that its script has loaded even on a title that never asks for pictures, so the browser can release the script URL. If startup fails, the player stops the worker. The build keeps the renderer's private functions in the `image_stream` package so a game can define functions with the same names.

The web player flushes an accepted picture before submitting the shader. The native GL player swaps the window first. Neither advances the game to obtain a cheaper frame. With parallel compilation the player checks completion before asking for link status or uniforms. Without the extension, a browser that already painted the opening inserts a fence and polls it with zero timeout. This tells the player when the graphics queue has passed the opening. The driver may still block on the link or the first draw. The [Blood delay](../platform/stream/src/opening.blood) starts at zero and increases to 16 ms. If the browser refuses a fence, the player yields once for 16 ms. Native GL without a completion query joins the shader at the next draw that needs it.

The standalone Mac quad player starts Metal device, shader and pipeline creation on a worker after AppKit initializes. The main thread opens the game and validates the background bank. It joins the worker before touching the device or returning a load error. Later reloads reuse the pipelines. Run `node tests/pixels/metal.mjs` to check the rendered pictures, failed startup and retry, refused reloads, shader errors after long warnings and display pacing. `node --test tests/shade/metal.mjs` checks the shader translator. The signed Riftfall and Swarm executables each grew by 192 bytes in the local release build.

On an M5 Pro we rotated three builds through 24 fresh processes each per game. A private harness entered AppKit without showing a window, opened the real package and rendered the same seed-2 list at 960 × 540. Every BGRA byte matched. These are medians for the original synchronous path and `6193125`. Preparation starts at the call to load the artwork. The next column starts when `sharedApplication` returns, before the worker starts, so it includes the work that ran in parallel.

| Metal player | Artwork and renderer preparation | AppKit ready to first readback | Peak process RSS |
| --- | ---: | ---: | ---: |
| Riftfall | 99.2 → 67.4 ms | 174.4 → 158.7 ms | 70.36 → 70.36 MiB |
| Swarm | 34.5 → 12.0 ms | 88.4 → 69.4 ms | 50.48 → 50.54 MiB |

The interval after AppKit was shorter in 19 of 24 pairs for each game. Starting the worker later, at the artwork load, put Swarm at 91.9 ms. Including initialization from main, median time to readback was 377.2 → 350.4 ms for Riftfall and 249.2 → 244.0 ms for Swarm. Median CPU idle time was 7%. The slowest Riftfall launch increased from 927 to 1,071 ms. These measurements exclude physical presentation.

The last visible picture keeps its input route while a program is pending. The player draws the current state when it can replace that picture. A failed compact shader falls back to the full program, and a failed full program reports the driver diagnostics. A lost context discards its jobs. Older portable modules without the opening export still use the shader. No tape, save or message format changed.

Run `node --test tests/pixels/upload.mjs` to compare both compiled Blood paths with independent CPU pixels. `node tests/pixels/opening.mjs` checks Chromium and WebKit surfaces, resizing, context loss, rejected links, decoder startup order and cleanup after failed launches. `node tests/pixels/gpu.mjs --compact --gl --browser` holds programs pending across picture arrivals and checks the recorded run independently. Add `--startup` to the GL probe to time each opening in a fresh process. Use `node tests/pixels/mip-time.mjs FILE.webp 0 --startup --completion` with a local 2048 × 2048 image for input at player attachment. Replace `0` with `150` for a short title interval or add `--slow-cpu` for Chromium's 4× CPU slowdown.

Add `--production` for a regular export without `?test`. The probe checks that the drawing buffer is not preserved and reads the submitted quad list to identify the left sprite on page one. It also requires a draw with both page one and page two. In test mode it checks the same uploads against the recorded arrivals in Walk's world. The log gives the actual buffer sizes in `titleSize` and `spriteSize`. The test canvas stays at 128 × 64. The regular player follows the size of the displayed canvas.

The probe schedules the key press when the player attaches. `inputLate` counts time past its requested delivery, including a blocked main thread. `spriteGpu` runs from actual delivery to a signaled fence on the first sprite. `requestToSprite` includes late delivery, and `navigationToSprite` includes startup and the intentional title interval as well. A signaled fence proves GPU completion. Measuring when pixels reach a physical display requires a separate test.

To run the same measurement without Playwright, create a private, self-contained timing page.

```sh
node tests/pixels/mip-time.mjs --device-page 0
node tests/pixels/mip-time.mjs --device-page 150
```

Open the printed HTML in a foreground browser with WebGL 2. Use a local test server if the phone previews downloaded HTML without running it. Each command creates a separate page under `.rend/qa/`. The default picture is generated. Pass a local 2048 × 2048 WebP or PNG before the interval to test that file. The page contains the picture, so keep it private. No data leaves the page. Use the same file for each comparison.

The test sends a synthetic key at the requested interval, checks the actual production draw list, waits for GPU completion of the title, first sprite, first pair and refined pair, then displays the timings. Expand **Copyable measurements** to record the full result with the model, OS, browser, GPU, power mode and refresh rate. Keep fresh launches and reloads in separate groups. The inline measurement script adds some parsing work. No timing code ships in an ordinary export. A hidden page or failed startup gives no valid result.

On iOS 26.5 simulator Safari the page measured a 750 × 376 sprite buffer. A single 150 ms trial returned 65 ms to the title and 33 ms from request to sprite. With the generated PNG and immediate input, the first run in another simulator took 834 ms to the sprite. In a fresh repeat, upload passed at 116 ms after input. The first link took 55 completion queries over 1,019 ms, and the sprite fence signaled at 1,067 ms after input. Two more immediate runs of that page took 63 and 43 ms. These were separate launches in the same simulator.

A separate fresh simulator checked two minimal shader pairs without loading the game or drawing. Safari first reported completion at 2,405 and 104 ms after submission. Both linked successfully. The host had a median of 0% idle CPU during these diagnostics. The timings include driver startup and scheduling. A completion query reports when the result was observed, so the gap cannot be attributed entirely to compilation.

The Android 36 emulator ran the WebP page in WebView 133 with a software GPU at 1082 × 541. It took 936.5 ms for an immediate request and 963.1 ms for a delayed request. The latter included 565.9 ms of late input and the link check blocked for 513.8 ms. All of the phone measurements here are from virtual devices.

For the adaptive player, compare the frozen Walk export from `260fbcd` with `1c37fd3`. Ten pairs per row ran in fresh browser processes, alternating which export ran first. Both played the regular offline page with the same local 2048 × 2048 WebP, seed 2 and 4 MiB texture budget. Each title used a 128 × 64 buffer. Both sprites shared an 800 × 400 buffer after resize.

Times are medians in milliseconds. The request starts at attachment or 150 ms later. Preview ends when the 256 × 256 mip passes the upload check. Title and sprite end at GPU fences. The final column starts at actual key delivery and ends when the finest allocated mip (1024 × 1024) passes its upload check. Counts are out of ten.

| Requested input | Browser | Navigation to title | Request to preview | Request to sprite | Sprites under 50 ms | Navigation to sprite | Key to finest mip |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Immediate | WebKit | 101.0 → 83.0 | 34.5 → 29.0 | 43.5 → 41.5 | 7 → 8 | 136.5 → 116.5 | 273.0 → 322.5 |
| Immediate | Chromium Metal | 92.2 → 81.4 | 35.8 → 34.9 | 47.3 → 48.7 | 8 → 6 | 120.1 → 118.5 | 143.3 → 135.9 |
| Immediate | Chromium Metal, 4× CPU slowdown | 254.8 → 221.7 | 73.2 → 66.7 | 85.9 → 75.0 | 0 → 0 | 290.4 → 258.4 | 206.9 → 182.8 |
| Immediate | Chromium SwiftShader, 4× CPU slowdown | 376.1 → 247.6 | 755.8 → 726.2 | 823.5 → 787.1 | 0 → 0 | 1050.0 → 1019.7 | 874.6 → 811.4 |
| 150 ms | WebKit | 110.5 → 86.5 | 17.5 → 11.0 | 33.0 → 28.5 | 9 → 10 | 280.5 → 265.5 | 251.0 → 258.0 |
| 150 ms | Chromium Metal | 84.6 → 79.4 | 15.9 → 19.1 | 32.4 → 36.7 | 10 → 10 | 250.9 → 254.8 | 122.5 → 124.0 |
| 150 ms | Chromium Metal, 4× CPU slowdown | 210.4 → 187.4 | 21.1 → 19.6 | 33.9 → 33.9 | 10 → 10 | 353.9 → 340.4 | 122.4 → 121.6 |
| 150 ms | Chromium SwiftShader, 4× CPU slowdown | 329.7 → 233.5 | 443.9 → 442.7 | 497.0 → 534.7 | 0 → 0 | 850.9 → 869.9 | 543.0 → 246.1 |

All eight title medians improved. Only one of the 80 new titles finished inside 50 ms. With immediate input, the WebKit sprite appeared sooner at the median but the finest mip took another 49.5 ms. Chromium Metal lost two responses under 50 ms. Slowing the CPU 4× brought its median response from 85.9 to 75.0 ms while the slowest response rose from 120.4 to 277.3 ms. At the 150 ms interval, all 30 GPU-backed responses came in under 50 ms.

Other workloads were active on the M5 Pro. Median CPU idle was 1% during immediate runs and 4% during delayed runs. Compare within rows. A separate SwiftShader stress run missed the 10 s deadline with 6.8 s in the link query. All six launches of that experiment completed in isolation with the deadline unchanged. Neither software rasterization nor CPU slowdown establishes performance on an older handset.

A second set of ten fresh pairs per row used the same exports and instruments while the machine had more CPU time available. Median idle was 40.5% for immediate input and 54% for delayed input. The input response improved most on throttled Chromium with immediate input. The title still missed the 50 ms target on most launches.

| Requested input | Browser | Navigation to title, ms | Request to sprite, ms | Sprites under 50 ms |
| --- | --- | ---: | ---: | ---: |
| Immediate | WebKit | 60.5 → 54.0 | 41.0 → 42.5 | 10 → 10 |
| Immediate | Chromium Metal | 57.2 → 58.7 | 37.6 → 35.7 | 10 → 10 |
| Immediate | Chromium Metal, 4× CPU slowdown | 169.3 → 142.5 | 52.7 → 45.5 | 2 → 6 |
| 150 ms | WebKit | 55.0 → 50.0 | 29.5 → 32.5 | 10 → 10 |
| 150 ms | Chromium Metal | 59.3 → 55.2 | 34.8 → 35.2 | 10 → 10 |
| 150 ms | Chromium Metal, 4× CPU slowdown | 155.1 → 132.9 | 26.1 → 28.4 | 10 → 10 |

In eight separate Chromium Metal pairs the median of peak sampled renderer RSS fell from 143.36 to 136.81 MiB. Sampling started after attachment and ran roughly every 30 ms, so these figures exclude the GPU process and can miss short peaks. The adaptive offline page grew from 694,308 to 697,129 bytes (527,562 → 528,525 bytes with gzip). The ordinary small Walk page shrank from 45,093 to 44,881 bytes. The ordinary Foxfire and Quiver pages each grew by eight bytes.

We kept game module compilation in the player. In six additional triples, starting it immediately before or after opening WebGL cut the throttled Chromium Metal title from 224.8 to 207.0 or 207.7 ms. The immediate sprite response rose from 75.7 to 87.4 or 86.1 ms. The machine had a median of 0% CPU idle in that experiment.

On macOS SDL with desktop GL, six pairs with immediate demand reduced the median title draw through readback from 11.3 to 3.5 ms. The first resident sprite then took 8.0 ms, up from 0.5 ms. At 150 ms the corresponding medians were 9.4 → 3.8 ms and 1.3 → 4.7 ms. Each process opened a hidden 64 × 64 surface and read a pixel after each draw. Initializing SDL, the window and the context took about 300–340 ms at the median. This probe isolates rendering and excludes input processing, downloads and image decoding.

In a diagnostic Linux arm64 build, we ran Walk on Mesa with the current cartridge and an older one that lacks the clear path. Each ran once with the real completion query and once with the result withheld for 23 polls. The current module cleared a 960 × 480 viewport before shader submission. The older module waited for its shader before drawing. In all four runs SDL swapped the window before consuming any recorded input and verified 480 inputs at hash `412284216`. The macOS player, iPhone simulator and Android emulator also verified this recording. The Android test launcher supplied the replay arguments with the exported libraries and assets unchanged. Physical handset timing remains unverified.

On SwiftShader without a shader completion query, six further triples tested two alternatives to joining after the fence. Waiting for a new draw list cut median input lateness from 138.2 to 0.3 ms at the 150 ms interval, but the sprite still took 257.8 ms from the request, up from 254.4 ms. With immediate input it took 430.5 instead of 391.1 ms. Asking the browser for idle time gave 294.6 and 387.4 ms respectively. We retained the original fence schedule.

For the same Walk artwork, the portable Mac zip grew from 3,115,187 to 3,118,259 bytes. The game data, atlas and two streamed files matched byte for byte. At `1c37fd3` the Windows x64 zip was 3,205,886 bytes, the Android arm64 APK 4,613,504 bytes and the iPhone arm64 zip 3,056,197 bytes. The change from `331c2ef` to `1c37fd3` alone cost 42 bytes on Mac, 88 on Windows and none on Android. The iPhone zip shrank by 154 bytes. Each package check ran 100 trials (240,000 ticks) with play hash `a4f1e756065bd707`. Windows execution remains unverified.

For ordinary pages, ten alternating pairs per game and browser compared `b412032` and `f98a4b7`. Each opened a fresh browser at 960 × 540 with seed 2 and polled a GPU fence after the first frame. The table gives medians in milliseconds. Other builds were running and median CPU idle time was 7%.

| Ordinary web export | Time inside the first link check | Navigation to first completed picture |
| --- | ---: | ---: |
| Riftfall, WebKit | 6 → 0 | 204 → 188 |
| Riftfall, Chromium Metal | 5.7 → 1.4 | 119.9 → 116.1 |
| Riftfall, Chromium Metal with 4× CPU slowdown | 8.7 → 2.5 | 421.4 → 385.4 |
| Walk, WebKit | 6.5 → 0 | 98 → 82 |
| Walk, Chromium Metal | 5.5 → 1.3 | 76.7 → 79.3 |
| Walk, Chromium Metal with 4× CPU slowdown | 7 → 1.6 | 192.2 → 195.3 |

The shorter link wait did not guarantee a faster frame. We dropped a similar experiment on ordinary native GL. Across ten pairs its median from context creation through readback went from 77.9 to 78.9 ms on Riftfall and 28.4 to 30.8 ms on Walk. Every output pixel matched.

The [stage renderer](../platform/web/renderer.mjs) used by Wispwake starts each shader as its source arrives. When it has both, it submits the link and flushes while the images decode. A page that brought its files along loads only those. A failed revision keeps the previous picture and releases new objects. Context loss invalidates pending shader queries and handles. Run `node --test tests/sprite-renderer.mjs tests/ota-web-assets.mjs tests/preview-restore-web.mjs` to check this with a held atlas, a failed replacement and a lost or destroyed context.

A separate local harness compared `1c37fd3` with `6702610` using ten alternating pairs of fresh browser processes per row. Wispwake supplied 234 draw packets, its atlas, lake and both shaders. Each timer starts at renderer preparation with WebGL already open. The last column includes a 960 × 540 RGBA readback. All 60 frames had the same pixel digest. All 30 new links were submitted before both bitmaps finished decoding.

| Wispwake | Time to link submission | Time to first readback | Faster pairs |
| --- | ---: | ---: | ---: |
| WebKit | 58.0 → 11.5 ms | 97.5 → 87.5 ms | 7/10 |
| Chromium Metal | 30.2 → 6.9 ms | 50.6 → 45.0 ms | 6/10 |
| Chromium Metal, 4× CPU slowdown | 48.0 → 13.8 ms | 80.0 → 77.7 ms | 7/10 |

The historical 898-tick Driftline replay also exercises this renderer. The full site test passed on Chromium Metal and WebKit. Stock headless Chromium used SwiftShader and missed the 18 s deadline under load before passing a separate run with the deadline unchanged. In an isolated diagnostic, the previous renderer finished in 20.9 and 28.8 s and the new renderer in 17.7 and 16.0 s. All four reached tick 898. These runs show the effect of load on a timed playback check. They are too few to establish a change in steady-state speed.

#### Compiled shaders in the Mac player

The quad player for the Mac used to carry its shaders as text and compile them at the first launch. macOS keeps the result for each app, so later launches were fast. A new installation, a changed shader or an app in a new folder paid again. Now the build compiles the text with Apple's compiler and links the library into the signed executable, in the section `__TEXT,__rend_quads`. The library holds Apple's intermediate code, which is the same for every GPU. The driver still turns it into machine code for the GPU at hand, and macOS keeps that part.

[app_metal.blood](../tools/kiln/build/src/app_metal.blood) compiles places with exact arithmetic and colors with the relaxed rules, like the player does with text. The player compares the library with a checksum from the build before it hands it to Metal. That is necessary, because Metal ended the process over one changed byte. A library that is missing, damaged or refused is reported in the log and the player compiles the text instead. A shader that is broken stops the build with the compiler's message. The same text gives the same library in any folder. A Mac without Apple's shader compiler builds a player with text only and says how to install it.

There is no cache file of our own. Nothing has to be written, evicted or locked, a read-only volume works, and an update or a rollback brings the library that belongs to its executable. All materials share the three pipelines that the player makes at launch, so a material that appears late has nothing left to compile.

An injected probe timed the unmodified signed apps on an M5 Pro with macOS 26.7.2, 12 launches per case in alternating order. Cold is an app that macOS has never seen, moved is a known app in a new folder and warm is the next launch. The values are median and worst milliseconds from the start of the process. Swarm's only picture never reached the display in this probe, so its rows end when the pipelines are ready. Other work kept the load average between 28 and 38. The apps came from the JavaScript build that this one replaced, and its library had the same bytes. Use the table for the direction and not for absolute times.

| Launch | Text | Library | Faster pairs |
| --- | ---: | ---: | ---: |
| Riftfall, first picture shown, cold | 1,536 / 2,165 | 768 / 1,002 | 12/12 |
| Riftfall, first picture shown, moved | 947 / 1,114 | 567 / 736 | 12/12 |
| Riftfall, first picture shown, warm | 400 / 623 | 392 / 518 | no clear difference |
| Swarm, pipelines ready, cold | 1,299 / 1,830 | 437 / 679 | 12/12 |
| Swarm, pipelines ready, moved | 740 / 857 | 296 / 2,269 | 11/12 |
| Swarm, pipelines ready, warm | 116 / 324 | 127 / 342 | no clear difference |

Warm launches spend 1 to 2 ms on the library and the pipelines either way. With Blood 0.0.26 the download of Riftfall grew by 13.8 KB (1.4%) and that of Swarm by 13.6 KB (22%). What macOS keeps for each app shrank from 9.8 MiB to less than 0.1 MiB. Peak memory stayed at 139 MiB for Riftfall and 114 MiB for Swarm. The longest gap between two pictures of Riftfall was 33 to 42 ms in the median with both.

Three other ways lost.

- **A binary archive.** `MTLBinaryArchive` holds machine code for one GPU family. One pipeline took 44 KB for each family, 21 KB compressed, and an archive written on the player's Mac repeats what macOS already keeps.
- **Pipelines made in parallel.** Riftfall was faster in 6 of 12 cold and 3 of 12 moved launches, which is no gain.
- **Program binaries in OpenGL.** Apple's driver offers no format for them. It keeps programs itself, so the median first draw fell from 154 ms to 3.6 ms in the next process, in 15 pairs on a busy Mac.

WebGL has no call for program binaries, and a page can neither control nor inspect what a browser keeps. On this Mac the programs of the quad renderer took a median of 104 ms to link in Chromium and 144 ms in WebKit when nobody had compiled them before. A new process needed 2.6 and 4 ms, and one with an empty profile 3.5 and 4 ms, because macOS keeps them too. These are 10 rounds with a new shader each. One Chromium process of the ten compiled again and took 89 ms. Program binaries on Android, iOS, Linux and Windows are untested, and those players still compile their text.

Run `node tests/pixels/metal.mjs library` to compare every picture of the library with the text, byte by byte, and to damage the library on purpose.

#### Time to both opening pictures

Blood compiles the game's prefetch list into a table. The adaptive web player starts the first predicted preview while the game module loads. The first residency decision can reuse that ticket, replace it or cancel it. No prediction owns GPU storage or sends a message. The first live press in a waiting session starts Blood's clock at the next refresh, even when no tick was due. It runs one ordinary recorded step, with no catch-up for time on the title. When the display shows whole frames, the complete first batch can use Blood's existing quarter-tick allowance. A partial batch still goes through on the ordinary tick. Watching a recording and running the demo keep their usual clocks.

We compared `d45458b` and `2d269bc` on the same M5 Pro using Walk. We served the offline HTML with gzip over loopback, started a fresh browser process for every trial and rotated the order of the three players. Each used an 800 × 400 viewport, seed 2, immediate input and the regular drawing buffer. The third player uses PixiJS 8.15.0 and the same 256 × 256 BC3 preview. It stops after the first pair. These are medians of 12 launches per player in milliseconds, with 65% median CPU idle. A fresh process can still have a warm driver cache.

| Browser | Rend from input, before → after | Rend from navigation, before → after | Preview-only PixiJS from navigation | Worst new Rend input |
| --- | ---: | ---: | ---: | ---: |
| Chromium Metal | 39.2 → 17.9 | 84.0 → 62.8 | 56.6 | 23.6 |
| WebKit | 43.5 → 27.0 | 71.0 → 56.5 | 44.5 | 36.0 |
| Chromium Metal with 4× CPU slowdown | 45.9 → 18.1 | 144.4 → 113.9 | 142.9 | 30.2 |

All 36 new pairs finished within 50 ms of requested input. Only two finished within 50 ms of navigation. Compare each change within the same run. The historical 114.5 and 90.5 ms results came from another session. They compared the same preview resolution. Neither included a requirement to finish the finer draw.

Walk normally draws an 8 × 8 crop. Add `--full-texture` to the [timing probe](../tests/pixels/mip-time.mjs) to draw the entire 2048 × 2048 source into the left 400 × 400 area. With `--completion`, fence the first draw of the left sprite, both sprites and both after the finest allocated level passes its upload check. A single draw can satisfy multiple milestones. `requestToPair` and `requestToDetail` include late input delivery. `pairToDetail` measures the gap within each launch. A timer polls each fence every 4 ms, so a blocked browser can delay the observed completion. Physical scan-out requires separate evidence.

```sh
node tests/pixels/mip-time.mjs 0 --full-texture --startup --completion --production
node tests/pixels/mip-time.mjs 0 --full-texture --device-page
node tests/pixels/mip-time.mjs 150 --full-texture --device-page
```

The commands generate a PNG. For the following measurements, a local WebP preceded the interval on the command line. Use the same source across builds. At a 4 MiB residency target these browsers held a 256² preview and reached 1024². The second PixiJS prototype also refines after submitting the first pair. It resizes the WebP to 1024² with browser bitmap decoding and uses RGBA. Its final image alone takes 4 MiB. Rend uses a BC3 chain of 1,376,256 bytes for that picture. Filtering, decoder work, recording and memory management differ. Compare the visible milestones within this scene.

| Full picture, 12 launches each | Rend input to pair | Rend input to refined pair | Rend pair to refinement, after | Refining PixiJS input to pair / refined pair |
| --- | ---: | ---: | ---: | ---: |
| Chromium Metal | 38.2 → 18.7 | 115.7 → 100.7 | 82.2 | 11.8 / 70.4 |
| WebKit | 43.5 → 28.0 | 209.5 → 191.5 | 165.0 | 53.0 / 56.0 |
| Chromium Metal with 4× CPU slowdown | 44.3 → 17.8 | 128.1 → 108.5 | 91.0 | 38.1 / 189.6 |

In untimed readbacks the 800 × 400 RGBA buffers matched the original player exactly at each stage in each browser. Independently decode the opaque WebP with libwebp and average the source pixels by covered area at 400 × 400. Across the left picture the mean absolute RGB error fell from 5.107 to 2.841 on a 0–255 scale, and PSNR rose from 29.52 to 34.74 dB. The finer level has 16 times the texels. The error reduction describes this one picture.

The original adaptive HTML grew from 697,129 to 697,631 bytes, or 526,308 to 526,803 with gzip. Quiver changed by −5 raw bytes and Foxfire by −268. Over eight separate alternating pairs, the median sampled Chromium renderer peak in the first second was 138.7 → 132.9 MiB. Sample every 30 ms and verify the renderer process stays the same. This excludes the GPU process and can miss short peaks. The observed texture allocations stayed the same.

With 150 ms to settle, six paired launches per browser gave 37.5 → 27.2 ms from request to both sprites on Chromium Metal, 30 → 32 ms on WebKit and 31.4 → 26.1 ms on throttled Metal. With the machine busier at 7% median CPU idle, a further 24 WebKit pairs gave 32 → 33 ms at the median and 54 → 39 ms at worst. This remains a small delayed-input regression.

WebKit finished all six additional local-file pairs. A trace confirmed that the page decoded both files when the worker could not open the blobs. With SwiftShader and 4× CPU slowdown, six immediate local-file pairs improved from 545.4 to 163.5 ms at the median. All twelve trials missed 50 ms. A second five-run check of the updated build using the production probe also missed the target, at 135.5 ms median.

Run `node tests/pixels/opening.mjs` for controlled refreshes with two taps and a withheld decode. Run `node tests/pixels/gpu.mjs --adaptive --browser` for early request order, startup cancellation, stalled detail, pressure and eviction. The compact variant checks fresh browser tapes in native Blood and independent Wasm.

Next, compare fresh and repeated driver launches, including cache invalidation after shader changes. Measure SDL video startup and window creation independently from first draw. One separate compact macOS probe spent 78.6 ms starting video and 41.0 ms opening the window before the GL context, with first readback at 158.5 ms. For support claims, run the offline probes and the native player on physical older devices, record refresh rate, power mode and GPU format, and report cold and resumed results separately.

#### Play during the download

An adaptive offline page used to start after the browser had read all of it. [`html_opening`](../tools/kiln/page/src/html_page.blood) now arranges the document in the order of its use:

1. The atlases and the first predicted preview.
2. A call to `decoder.open()`. The player starts here or at `DOMContentLoaded`, whichever comes first.
3. Every other mip and picture from the smallest to the largest. A small preview never waits behind a large detail file.
4. The music.

[The start of the page](../platform/web/boot-early.html) unpacks the host while the rest arrives. The player decompresses the game module and begins compiling it before it asks for WebGL. In a new browser process that request can block the page until the graphics process is up. An online page still asks for WebGL at once so that its first preview does not wait for the code. A picture that the browser has not read yet stays on its way, and the world receives `loaded` when its element is complete. A track waits for the end of the document. The arrival is recorded like any other, so a replay ends in the same world.

Pages without `residencyMiB` keep their order and their start. They contain neither the wait for music nor the second order in the verifier. `./rend export check` accepts any order only for an adaptive page and still requires every picture exactly once with the exact bytes. It refuses a missing, repeated, changed or wrongly numbered picture.

The document has the same elements as before, so its size hardly changes. A Walk page with a 2048² WebP built with Blood 0.0.26 went from 1,804,722 to 1,804,549 bytes. Quiver kept its size, Foxfire lost 1 byte and Driftline gained 7.

A cut connection has limits. Chromium reports no event when a local or streamed document ends early, so a picture that never arrives leaves its place empty. A picture without a preview needs all of its bytes before it can appear. Neither stops the game.

[`benchmarks/opening/`](../benchmarks/opening/src/opening.blood) compares two builds and PixiJS clients. Every launch uses a new browser process, from a local file or through a line of a chosen speed.

```sh
export REND_OS=darwin # or linux
./rend blood run opening.main -- page . .rend/qa/new.html
./rend blood run opening.main -- compare old=.rend/qa/old.html new=.rend/qa/new.html --from file,http,8
./rend blood run opening.main -- quality old=.rend/qa/old.html new=.rend/qa/new.html
```

`page` also takes the folder of another checkout, whose own `./rend export` makes the page to compare with. `quality` works outside any timing. `pixi` writes the PixiJS clients. The tools are written in Blood and drive the installed browsers themselves. Both builds showed the same final picture in Chromium and WebKit, 39.75 dB against the source averaged by area.

There is no accepted timing table yet. The machine was busy in every run so far. In a single WebKit launch at 8 Mbit/s the title finished after 181 ms instead of 1,319 ms, which matches the bytes that it no longer waits for. The finest picture finished at about the same time after navigation. From a local file the median time to both pictures stayed near 90 ms with either build, so do not expect a gain there. We dropped three variants without a reliable gain: opening the context first on an offline page, opening it when the player begins but before it compiles the game, and a decoder worker from a data URL.

Run `node tests/pixels/opening.mjs` for a page that a server holds back after the opening, `node tests/pixels/music.mjs` for a late track and `./rend blood test tools/kiln tests/players` for the order and the verifier.

#### Artwork measurements

Local Apple silicon medians compare the Canvas tools from `8aa6500` with the Blood tools from `0062055`. Alternate the order each round, use warm compiler caches and start a fresh Node process for every run. Peak RSS is the Node host high-water mark. It excludes separate Blood workers. These timings measure offline asset preparation.

| Workload | Canvas | Blood | Host peak RSS before / after |
| --- | ---: | ---: | ---: |
| Two Latin fonts and four small CJK samples, 5 runs | 2,606 ms | 539 ms | 1,130 / 100 MiB |
| Foxfire atlas from a fresh copy, 9 runs | 216 ms | 139 ms | 137 / 90 MiB |

The font batch used Fira Sans 600 at 48 with `€ő`, Cinzel 900 at 42, and one page each for Japanese, Korean and both Chinese variants. Both Latin tables matched byte for byte. The largest alpha changes were 4 of 255 for Latin and 5 for CJK. The complete Hangul run produced 31 pages for 11,172 syllables. Foxfire's atlas went from 648,868 to 642,871 bytes. The unmodified painted regions must survive an in-memory rebuild exactly. When testing Foxfire, run `./rend playtest foxfire --policy pilot --seed 2 --save original.tape` before regenerating the atlas in a disposable checkout. Record again to a second file, compare the two files with `cmp` and run `./rend replay foxfire original.tape --sheet after.png`. Both recordings had 4,336 inputs and ended at hash 2297195195. The sheets differed at 1.75% of pixels, with a mean absolute RGB change of 0.089 on the 0–255 scale.

For murals, time `./rend plate INPUT OUTPUT.mrl --size WxH` on each revision and compare the output bytes. Seven alternating runs on Foxfire's `bough.png` at 320×180 went from 238 to 61 ms. Riftfall's `chambers/1.webp` at 480×270 went from 238 to 77 ms. Both murals matched byte for byte.

**Packet and shader measurements**

These numbers compare seven alternating batches after warmup with a painter in JavaScript that compiled shaders to WebAssembly. That painter is gone. Each batch drew twelve 960 × 540 frames from the same fixture. The Blood command started a process, looked up the compiled worker, decoded PNGs and returned RGBA over a pipe. The Wasm painter was already in memory with decoded textures. This does not isolate shader arithmetic or measure gameplay.

For repeated work, start `./rend render GAME --stream` once. Send one byte giving the count (1 through 64) followed by that many complete little-endian packet frames. Read width × height × 4 RGBA bytes per frame in order before sending the next batch. Close stdin to finish. Restart after an asset or shader edit. The worker shares decoded textures and draws independent frames in parallel, splitting small batches into even-row strips for 2 × 2 derivatives and limiting concurrent frame buffers to 24 MiB or one frame pair if larger.

| Local Apple silicon run | Blood CLI | Resident Blood | Resident Wasm | Web page before | Web page after |
| --- | ---: | ---: | ---: | ---: | ---: |
| Sunskip | 47.9 ms | 9.1 ms | 29.8 ms | 42,779 B | 42,737 B |
| Wispwake | 70.5 ms | 16.7 ms | 60.9 ms | 2,543,203 B | 2,523,196 B |

With twelve different timestamps, the resident Blood worker took 9.1 and 16.6 ms including transfer. Wasm took 29.7 and 60.1 ms respectively. With one changing frame per request, median latency was 0.87 and 1.88 ms for Blood versus 2.40 and 5.03 ms for Wasm. On a separate 12-frame run, peak resident memory was 36.1 and 51.4 MiB for the native tools. These are parallel throughput measurements. They do not establish single-core speed or power consumption.

The web comparison starts at `aa08297` and uses the same games with the Blood packer. The Wasm digest and decompressed artwork matched for both games. Local build load varied. These samples do not establish a release budget. Keep the resident painter for replay sheets until measurements justify a change. For native checks, measure only the required samples and skip packets that cover none of them.

**How a port earns its place**

1. Record a clean reference and pin the inputs. Include both a small game and a demanding one. Exercise success, refusal, boundary values, interrupted work and damaged data where relevant.
2. Change one owner at a time. Reuse the existing compiled module, pass buffers in batches and keep tooling out of the release. Include all new inputs in the build cache key. Keep an independent fixture from before the port so two clients cannot silently agree on a new mistake.
3. On the same machine, alternate old and new runs after warmup. Report wall time, CPU time, peak memory, allocations, startup and work per second for the affected path. Measure tail latency and energy on relevant devices for player changes. Compare actual compressed and installed bytes. Report noise and missing measurements explicitly.
4. Preserve exact outputs and existing budgets. Investigate any repeatable cost increase, even below the general 5% investigation threshold. Keep the faster or leaner implementation until a regression is resolved. For development-only changes require identical shipped code and content. Delete the superseded production path once the replacement passes.

### What belongs in JavaScript

Keep game rules, bot decisions, fixed steps and the state needed to replay a run in Blood. The [engine](../engine/src/) has one implementation of those shared rules for native and WebAssembly players. A new game should be playable and testable without writing a JavaScript simulation.

| Where the code runs | What belongs there | How to check the cost |
| --- | --- | --- |
| Developer machine | Blood runs previews, opens games and recordings, checks replay evidence, measures frame timing, builds Studio, exports and checks games and tries signed local updates. Blood also compiles the prepared artwork recipes and Fractara multiplayer host. Node.js still runs independent tests and the optional WebAssembly comparisons in `./rend check`. Benchmarks and the site have their own entry points. | Time a cold build, a warm edit and a headless campaign separately. Inspect the actual download for developer-only code. |
| Browser | The [web player](../platform/web/pixels.mjs) connects the compiled game to the canvas, input, storage, sound and other browser APIs. A game can supply presentation data such as [Lantern's sound cues](../templates/lantern/sound.json). | Compare the finished pages of two equivalent games with and without each optional feature. Check the minified script, markup, styles, embedded game bytes and compressed download. Replay the same inputs in both. |
| Native device | The [portable player](../platform/export/session.c) calls the session through native code or the interpreter. Platform adapters own system calls. | Check the extracted package and play it on the target. Account for libraries, art and the executable separately. |

When a tool and a player need the same decision, expose it through the session or resolved project. Keep independent reference checks for rendering and recordings. Before porting a tool to Blood, measure how much of the wait is JavaScript work, compilation, file access or launching another process. Use [the baseline](baseline.md) for worker time and package bytes. It excludes process startup.

### Consolidation sequence

1. Publish a single resolved project description from existing validation. Let the CLI, exporters, agents and later Studio read the same defaults, target requirements, budgets and diagnostics. Exercise missing and unsupported features before a build starts.
2. Make the typed, flat Blood world the authoring interface. Allow packed arrays inside it for dense simulations. Add opt-in practice to the shared typed session first. A disposable fixture must rewind, cancel, restart, preserve bot notes correctly and leave the live profile and tape untouched. Measure the cost with practice disabled.
3. Use a small fixture as the control, then move Riftfall behind the same interface. Use the existing field inspector. Skip a permanent translation layer for old offsets. Require the same loss, winning fork, field trace, rematch and throughput. Run the new inspector against a newly recorded loss and compare health changes to an independent expected trace.
4. Move the remaining maintained games in batches by shared needs. Test the siege family together. If a conversion loses speed, fix the abstraction, allocation or layout before widening it. Keep an optimized implementation behind the same interface when measurements justify it. Retire abandoned demos explicitly.
5. Delete the old world interface, duplicate generators, tutorials and format readers once nothing maintained uses them. Test renderer swaps independently. Choose Quads for the starter, retain the independent CPU reference, and keep a specialized renderer or the [siege bridge](../tools/siege/bridge) only for a demonstrated workload or capability. Require visible timing and memory evidence before retiring the two-core path.

**Replay across a layout change.** Compare the base and candidate on the same inputs using a temporary test projection of gameplay fields, events, outcomes and timing. Raw layouts may differ. Within each build require bit-identical state on every runtime. Save new fixtures only after the independent comparison passes. Reject incompatible recordings with a specific version error. Update the affected repository instructions, examples and tests in the same change that retires a format. Never mask a regression by accepting a new hash.

## 2 · Give people and agents the same first hour

Recommend a typed Blood `World` with Quads for new 2D projects. Start from the [tested Moth example](worlds.md#write-the-four-files). Let experienced authors choose other renderers explicitly. Give the game a complete 30-second loop. Guide a moth through moving lights, collect sparks, earn a best score and retry immediately. Add a title, readable feedback, sprite animation, a glow shader with a cheap fallback, audio cues, keyboard and touch. Use redistributable assets. The finished game should be worth sending to a friend.

| Proposed time on a prepared machine | Task | Proof |
| --- | --- | --- |
| 0–10 min | Check prerequisites, create a standalone game and play it | A visible playable build with a goal and a failure state |
| 10–25 min | Change a rule, trigger a build error, then fix it | Last working preview survives. The error names the author's file and line. |
| 25–40 min | Record a loss, inspect a field, branch an input, compare the same seeds | The parent and verified fork have the expected difference |
| 40–60 min | Export, open the download, save progress and reopen | The artifact runs outside the checkout and restores progress. A follow-up lesson ships a room update. |

Run `./rend tools starter` to prepare the web toolchain. [`./rend new ../my-game`](first-game.md) writes a playable Blood project to a fresh directory. Ordinary commands continue to leave external source trees untouched. Provide stable JSON alongside human errors, with affected file, feature, target and next action. Make a failing command exit unsuccessfully even when its JSON is valid.

**Documentation to ship with the changes**

- One front page with installation, first game and a map from a task to the right guide. Include a short Blood primer focused on the game loop, integer arithmetic, arrays, input edges and deterministic randomness.
- A runnable tutorial, then recipes for sprites, movement, hit testing, camera, UI, audio, importing assets, saving, testing and delivery. Explain replay compatibility before the first schema edit.
- A reference built from validated settings, command definitions and the platform table. Test examples in a fresh external folder, including failure examples. Keep dated experiments and old reproduction instructions separate.
- Test the guide with the team and an agent that has only the published material. Record setup time separately, count undocumented interventions and fix the first blocker. Then try a new developer without coaching. The one-hour target is a proposal until measured.

## 3 · Deliver safe over-the-air updates and durable saves

### Durable saves

The [session](../tools/pixels/session.blood.in) passes a single 32-bit profile to reset. [Riftfall](../examples/riftfall/src/run.blood) assigns 20 bits to shards, two to equipment, one each to victory and mute, and eight to dungeon progress. The [tape header](../tools/pixels/tape.mjs) also carries that word. Enlarging the storage file alone would break reproducibility.

| Artifact | Required lifetime | Evolution rule |
| --- | --- | --- |
| Player save | Across releases and interrupted writes | Game-owned versioned payload. Rend handles identity, size, integrity, commit and recovery. |
| Input recording | As long as the recorded rules are supported | Preserve the original inputs and starting conditions. Keep the original reader or compatible rules available. Never rewrite old tapes. |
| Practice snapshot | Within its exact build and layout | Reject mismatches and recreate from replay. Practice writes to disposable state only. |

**Proposed interface.** Replace the single word with one optional bounded payload. A game declares a schema version and maximum size. The game decodes, validates and migrates through pure Blood functions. The host handles files or browser storage. Use the shared session for initialization and explicit save points. No file access, waiting for storage, per-tick serialization or heap allocation in simulation. First prove a tiny typed inventory, then a schema change in the starter. Avoid a general database, cloud sync or account system in this step.

**Recordings.** Separate device preferences from the state that determines the run. For new large profiles, version the recording format and include only the bounded deterministic starting data needed by the rules, plus rules identity. Keep it self-contained. Include every value needed for identical state hashes. Do not copy unrelated player data into a shareable recording. If required data cannot safely travel, refuse sharing explicitly. Update C and web codecs together. Verify in a fresh process with no local save, including bots, forks, replay and rematch. Retain release rules and their identities outside the disposable developer build cache.

**Safe upgrade protocol**

1. Read the last complete generation. Validate game, slot, schema, length, integrity and game invariants. A future version stays untouched. Never replace an unreadable save with a new blank one.
2. Migrate a copy in isolation. Validate it and load it with the candidate build. Keep the source bytes and previous working build. Make retries safe after a crash.
3. Write a new generation, read it back and commit the active generation only after validation. Use durable file replacement on native hosts and a transaction in browser storage. Detect two writers using the same generation. Report blocked or full storage visibly.
4. Exercise the [update trial](../tools/kiln/deliver/src/installation.blood) on a disposable copy. Activate a compatible build and save as a pair. On failure return to the last working pair. Preserve newer progress separately if old code cannot read it. Explain any progress gap before a player chooses rollback.

**Release blockers.** Inject a crash before and after every write, switch and trial. Test corrupt, truncated, oversized, wrong-game, newer-version and duplicate saves, denied storage, low disk, competing windows, suspend during save, repeat migration and rollback after new progress. Each restart finds a complete valid generation or reports recovery is needed without destroying either copy. Exercise migrations between supported schemas and reject unsupported versions without data loss. Test that demo, headless play, replay and practice never write a live slot.

### Over-the-air delivery is a core engine feature

The [general game installer](../tools/kiln/deliver/src/installation.blood) currently stages complete builds locally on Mac and web. [Foxfire](pixels.md#try-an-update-in-foxfire) uses the same installer. An [earlier lab](milestone-5.md), no longer in the repository, tested a separate signed update flow. Ordinary [exports](pixels.md#test-a-signed-update-locally) omit the installer. Bring the lab’s recovery checks into the optional updater with target-specific storage and transport. A game author declares a channel and content packs. Rend handles packaging, validation, recovery and reporting. The starter must still work with updates disabled.

| Change | Default delivery decision |
| --- | --- |
| Assets, translations, maps, balance tables and parameters for reviewed features | Prefer signed data packs where permitted. Validate schema, limits, references and capabilities. Keep the installed game executable. |
| Gameplay code, scripts, new shader programs or new behavior | Classify separately from data. Use a channel-approved release path. Only allow remote code on explicitly eligible channels after testing the actual execution mode on minimum hardware. |
| Native engine, permissions, new system capability or incompatible host | Require an updated player through the distribution channel. Keep the last working release playable where possible. |
| Hosted web game | Publish immutable files and atomically switch a versioned index. Pin each active session to its complete revision. Test stale caches, offline launch and reopening after an update. |

For store mobile builds, default to data-only packs for eligible content and use store updates for code. Apple restricts downloaded code that changes app functionality. Google Play restricts self-updates and downloaded executable code, with a qualified interpreter exception. Recheck the specific channel before publishing. Never assume Wasm or a signature grants permission. [Apple §2.5.2](https://developer.apple.com/app-store/review/guidelines/#software-requirements) · [Google Play Device and Network Abuse](https://support.google.com/googleplay/android-developer/answer/16559646?hl=en)

**First end-to-end release exercise**

1. Install a playable base on one machine. Publish a changed room to a private test feed on another. Use a signed manifest with game, target, channel, sequence, expiry, minimum host, save schema, rules and content identities, required capabilities, object sizes and hashes. Keep signing keys off clients. Exercise key rotation and revocation with disposable keys.
2. Fetch over HTTPS without blocking play. Download only missing objects with bounded retries, resume, a disk preflight and a metered-network preference. Verify the manifest and payloads with established libraries. Reject mixed versions, corruption, stale offers, wrong targets and unsupported features. Keep the confirmed release usable if the feed disappears.
3. Activate between sessions or at a declared safe transition. Trial the candidate with a disposable migrated save, replay a fixed case, verify the expected result and render a valid frame. Require client acknowledgment before committing the release and save together. Kill the app at each transition and test offline restart. Retain a last-known-good pair.
4. Pin the release and simulation-affecting content to each recording, multiplayer session and worker job. Archive matching rules and required packs for supported runs. Verify runs from before and after the patch on another machine. Never reload rules halfway through a run. Reject incompatible peers with an actionable message.
5. Roll out to an internal group, then a small cohort, then expand only after reviewing healthy launches, crashes, recovery counts, patch bytes and frame times. Distinguish offered, downloaded, verified, tried, activated and rolled back. Stop a bad rollout and issue a higher-sequence withdrawal or replacement. Keep the anti-downgrade record intact. Test a client that missed several releases.
6. Repeat on the small game and a larger game with the same updater. Compare pre- and post-update performance, including native versus interpreter costs where applicable. Decline a slower code path that misses the game budget. Record failure reasons with opt-in diagnostics and exclude player data. Prove the rollback still works after cleanup.

## 4 · Define platform support by what players can do

Target all six platforms by default. A release owner may explicitly waive a missing live run for a particular candidate. Record the target, reason, owner, scope, risk, expiry and next test. Show it as **waived, unverified**. Expire the waiver on the next candidate or its due date, whichever comes first. A waiver cannot turn a failure into a pass or override replay divergence, unsafe updates, data loss or distribution requirements.

**Adding any new platform** should require an adapter for launch, graphics, clocks, input, audio, storage, lifecycle, update policy and packaging. Keep game logic in Blood. Require a minimal game and one substantial game to run without game-specific host code. Pin compiler and platform tool versions, document build and signing prerequisites, and test the shipped revision. Track distribution approval separately from gameplay evidence.

| Target | Required live run in addition to the shared exercise |
| --- | --- |
| macOS | Open the exported app on Apple silicon. Check Metal, high DPI, window changes, sleep, gamepad and controller reconnect. |
| Windows | Run the packaged executable on native Windows hardware. Check DPI changes, focus, audio device changes, controller and save location. |
| Linux | Run the packaged game on a native desktop with a physical GPU. Record distribution, driver, display session and controller. |
| Web | Launch downloaded and hosted builds. Cover Chromium and WebKit, browser storage, page visibility, graphics recovery and mobile touch. Limit published browser claims to tested combinations. |
| iPhone | Install a signed app on physical hardware. Test safe areas, touch cancellation, interruptions, suspend, termination, resume and sustained play. |
| Android | Install the native package on physical hardware. Test back navigation, multi-touch, lifecycle, process death, recovery and sustained play. |

**Common exercise.** Use one public standalone reference project from the guide and a larger acceptance game. On every target install a clean candidate, launch it, play a complete round with real input, check visual feedback and audible cues, lose and regain focus, save, quit, reopen, upgrade and recover. Verify target-appropriate controls and legibility. Record and transfer a run for replay on another target. Use actual hardware input for usability, then a fixed input course for exact state comparison. Capture human observations separately from automatic checks.

**Capabilities.** Generate one table from the same project and host declarations used at build time. Each item is required, optional with a named tested fallback, or unused by the game. A missing requirement blocks the export with a useful explanation. Fail a planted mismatch before packaging. Test both the normal and fallback paths. Prioritize input cancellation, sound, save recovery, accessible navigation, display scaling and suspension. Track web-specific fields, event sounds, downloadable pictures and screen reader support explicitly. The [world guide](worlds.md) already records several gaps. A browser-only convenience cannot silently disappear on a native build.

**Evidence record.** Keep revision, artifact digest, game, rules, OS, architecture, device, player, renderer, actual execution mode, display size and refresh, power state, seed or tape, results, captures and known exclusions. Distinguish built, module checked, launched, played and recovery verified. Report failed, skipped, blocked and stale separately. An extracted module in Node, a simulator, Wine or a browser on a phone cannot close a native hardware row. A new binary invalidates its earlier live result. Re-run the relevant checks on the exact candidate. Publish the tested device and version range.

**Console work in parallel.** Track access, toolchain, controller, lifecycle, user storage, renderer and certification work per console family. Keep restricted implementation and evidence private. A headless port is a feasibility result. Require the common exercise on approved target hardware before each support claim. Console availability does not hold up the six-platform release.

## 5 · Make excellent visuals affordable

Start with the [existing drawing interface](drawing.md) and [game materials](drawing.md#a-shader-of-your-own). Rend already supports custom GLSL ES materials, Metal translation, lights, particles and text. The missing proof is a complete scene that artists can tune and that still reads well on a weak GPU.

**Build one public reference scene.** The starter's forest should have a layered background, an animated moth, lights reflecting in water, a trail, hazards, legible text and a responsive HUD. Check quiet, busiest, darkest, pause and reward moments. Judge motion and readability on hardware as well as stills. The visual treatment is illustrative. The capability belongs to the engine.

| Area | What to exercise | Failure that blocks the claim |
| --- | --- | --- |
| Shader authoring | Validate source and bindings at build time. Map errors to file and line. Prewarm the small set of needed variants. Keep the last good preview on a failed edit. | A silent missing effect, incorrect blending or unexplained compile hitch during play |
| Rendering | Compare supported materials through headless rendering, WebGL, Metal and the applicable portable graphics path. Check alpha, sampling, clipping, color, resolution changes and context loss. | The documented image tolerance fails, an unsupported operation silently changes, or graphics recovery changes game state |
| Art and animation | Deterministic import, stable asset IDs, atlas packing, sprite timing, pivots, camera motion, fonts and texture residency | A clean rebuild changes asset identity without cause, an unrelated pack must download again, or a sprite jitters or bleeds |
| Quality settings | Keep silhouettes, hit cues, input areas, UI and timing intact. Replace water distortion with a cheaper shimmer, reduce glow and decorative particles, then scale background resolution. | A hazard disappears, a label blurs, input changes or replay results differ across tiers |
| Presentation and access | Test scaled text, localization, safe areas, controller focus, remapping, reduced motion, flash checks, audio interruption and muted play | An essential cue depends entirely on sound, color or a disabled effect, or an action becomes unreachable |

Retain a small set of before-and-after sheets and an actual motion capture per affected device class. Record draw calls, texture uploads, shader switches, overdraw, resident bytes and GPU time where available. Name the renderer that made each picture. A browser fallback cannot count as a headless shader pass. Use the [shader fixtures](../tests/shade/scenes.mjs), [Metal checks](../tests/shade/metal.mjs) and [quad comparisons](../tests/pixels/quads.mjs). A game with no custom materials should pay no custom shader cost.

### Other engine capabilities to prove through real games

- **Gameplay building blocks.** Use the guide to test fixed-step movement, collisions, camera coordinates, input buffering, deterministic randomness, animation events and scene transitions. Share reusable operations when a second project needs them. Keep rules in the game.
- **Sound and interaction.** Bound simultaneous voices and decoded audio memory. Check touch, keyboard, controller, pause, focus loss, device reconnect and audio synchronization under load. Keep audio and vibration out of simulation state.
- **Networked games.** Preserve one recorded path for outside facts. Test delayed or duplicate replies, reconnect, mixed versions, offline reproduction and local two-player sessions. Budget bandwidth and recovery time before promoting a general networking feature.
- **Support after shipping.** Provide an opt-in diagnostic bundle with build and content identities, relevant timings, the first failing tick and a redacted reproduction where safe. Test that personal input and credentials stay out. Rehearse a release withdrawal from the report. The [bug recorder](recorder.md) is the first part: it keeps the last minutes of a headless run and replays them under the build that made them. Leaving out private words and reports from shipped players are still to come.

## 6 · Keep ambition without making every experiment permanent

Use two parallel tracks. The team can try ambitious ideas immediately. The burden of proof rises only when other games would have to depend on one.

| Track | Proposed working limit | Decision at each weekly review |
| --- | --- | --- |
| Release engineering | One change to the shared session interface at a time. Device work and docs continue alongside it. | Show the developer task that got easier, what disappeared, which tests passed and which platforms remain blocked. |
| Research | One substantial experiment per available owner, with a small initial time budget. Keep its dependencies and artifacts outside release builds. | Demonstrate, extend with a named unanswered question, promote, or archive. Preserve the reproduction steps either way. |

**Promote a capability when** a real game needs it, a different game or independent fixture uses it through the same public interface, and a small uninvolved game pays no unexplained setup, download, memory or tick cost. Stress the largest affected game when touching a hot path. A platform-specific repair can qualify through the failing platform and an unaffected control. Game-specific features stay with the game. Make the removal path and owner explicit before merging.

**First research bet.** Keep the [one-second edit loop](frontier.md#start-here) alive. Measure from saving a rule through rebuilding and comparing 1,000 identical seeds on Mac and Linux. Publish warm and cold timings separately. A fast worker alone cannot satisfy this goal. A second worthwhile experiment is sharing one playable moment across devices with the exact rules preserved. Begin with a local transfer and no hosted infrastructure.

### Measurements that decide a change

- Compare base and candidate on the same hardware, power mode, resolution, flags, inputs and worker count. Alternate order, warm up, repeat and retain raw samples. Start with five paired runs. Increase repetitions when noise hides the effect. Never compare averages from different machines as a regression test.
- Measure simulation cost per tick, fork latency, memory copies and allocations, build time, download size, startup and peak memory. Use median and tail latency for repeated events. Report native, Wasm and interpreter costs separately. Use microbenchmarks to diagnose changes and complete game runs to judge them.
- For live games record late frames, longest stall, display size, refresh, CPU submission and GPU time separately. Include a proposed 20-minute sustained phone run and compare the opening and closing windows. A submission is not proof of a physical refresh.
- Keep the current [Riftfall](milestone-10.md#inside-one-frame), [Grand Siege](grand-siege.md) and [light player memory](../tools/kiln/export/src/cartridge_light.blood) limits. A repeatable new regression above 5% in tail tick or fork time triggers investigation, even within a hard limit. Calibrate this review threshold against measured noise before automating it. Do not relax existing limits to pass.
- Track the number of shared files a normal game-only edit requires, unresolved platform exceptions, replay failures on supported builds, guide interventions and time to reproduce a bug. Review trends with examples. Never reward fewer lines at the cost of lost behavior.

### Verification before integration

Use the [repository checks](../AGENTS.md#before-handing-off) for the affected area. Keep fast headless feedback and real-player evidence separate. These are future implementation gates.

| Change | Minimum evidence to collect |
| --- | --- |
| Native CLI or its dependencies | `./tools/check-blood` from a fresh source copy with only the native toolchain on its path |
| Shared session or inspection | A failing regression first, affected Blood tests, `./rend test`, `./tools/check`, `./tools/check-games --full`, `./tools/check-pixels` and the relevant `inspect:` tests in `tests/commands` |
| Replay, input or portable interface | Add `./tools/check --full`, `./tools/check-wasm --all-cursors`, C and web cross-read tests, supported recording cases and `./rend devices` on every available device |
| Saves and updates | Add the [session update tests](../tools/check-updates), live interruption tests, delivered downloads and real recovery on every claimed target |
| Visible behavior or player | Add `./tools/check-preview --live`, `./tools/check-games --full --live`, website and supported link tests, an inspected replay sheet, and the affected platform and game suites |
| Riftfall or siege | Add their dedicated checks, including visible performance verification for a performance claim. Keep independent controls and behavioral expectations. |

A skipped test stays visible. An unavailable machine may delay a support claim while unrelated work continues. Every change that can lose data or invalidate a recording needs an independent reviewer and a documented reversal.

## Where Studio belongs

Keep the [existing Studio](../site/README.md) running. Focus engineering on the files, commands and debugging tools a full editor will need. A team working entirely from code must be able to create, inspect, test and ship every supported game.

1. **Now** — Make project descriptions, diagnostics, asset dependencies and recording queries usable through the public tools. Keep generated artifacts separate. Prove a clean checkout can rebuild the game without Studio.
2. **After the core workflow works** — Record which tasks actually cost the team time. Pick one frequent visual task, such as aligning a hit region or editing a sprite pivot. Prototype it on two games. Show a reviewable change, undo it, resolve a concurrent source edit and reproduce the result headlessly. Stop if it creates a second source of truth.
3. **Long term** — Grow into a full visual editor for scenes, assets, animation, UI, input, audio, playtesting and export. Start with Blood for custom gameplay. Decide whether visual rules deserve their own authoring interface only after observing real work. A project must survive round trips between a developer, an agent and Studio without losing hand-written logic. No hidden editor database or second simulator.

## Implementation queue

**Current queue** · [Start these projects alongside networking](frontier-targets.md#what-can-start-now). The table below tracks the earlier foundation work. Carry its unfinished checks into the corresponding projects.

Work that can start together shares a row number. Each row should produce usable evidence even if later work stops.

The first implementation includes [baseline reports](baseline.md), [six-platform package evidence and hardware gaps](platform-baseline.md), [signed update tests](../tools/check-updates), [project diagnostics](games.md#read-what-a-game-resolves-to), [typed replay practice](worlds.md), [Lantern](first-game.md) and [bounded saves on Mac and web](save-trial.md). The remaining work includes paired update rollback, portable player storage and upgrade tests on physical hardware.

| Order | Scope and starting point | Done when |
| --- | --- | --- |
| 1A | Baseline in [catalog checks](../tools/checks/src/contract.blood), [worker](../tools/pixels/worker.mjs), [exports](../tools/kiln/export/src/export_command.blood) and [pacing](../tools/kiln/measure/src/pace.blood) | One report ties the exact revision to outcomes, hashes, time, memory, bytes and missing targets. Seeded faults in a tick, a budget and a result identity are caught. |
| 1B | Device inventory and first exported game | Name physical low-end devices, assign owners, attempt all six installs and report actual gaps. No guessed passes. |
| 1C | OTA failure tests in [update fixtures](../tools/kiln/deliver/src/installation_tests.blood) | In disposable storage, a simulated remote feed changes one pack, stops mid-transfer, recovers offline and rejects a bad candidate. No deployment required. |
| 2A | Resolved project and [typed practice](worlds.md#take-over-a-loss-in-a-player) | One set of declarations drives builds and diagnostics. [Chromium](../tests/pixels/packets.mjs) and [Mac](../tests/pixels/practice-mac.mjs) rewind a tiny typed game without touching its tape or save. |
| 2B | [Playable starter and pond shader](first-game.md#measured-offline-builds) | [External project test](../tools/checks/src/starter.blood) covers creation, edits, forks, a screenshot sheet, byte-identical recordings and measured standard, light and shader exports. The shader uses WebGL or Metal. [Flash tests](../tools/pixels/faults/src/check_tests.blood) draw shaders and quads in Blood, including deliberate flashing, a calm control and unavailable rendering. |
| 2C | [Bounded save and replay initialization](save-trial.md) | [Satchel](../tools/checks/src/bounded.blood) migrates before the first picture and bot decision, replays without a local save and forks at input zero. Mac, Chromium and WebKit exercise real storage. Mac reopens after writer deaths on either side of the rename. The [separate update-store tests](../tools/checks/src/saves.blood) kill writers and verify recovery. |
| 2D | [Blood self-sufficiency](#blood-self-sufficiency) | Share synthetic input generation first. Track game authoring, a standalone native workflow and host reduction as separate proofs alongside the following work. |
| 3A | Small fixture followed by Riftfall conversion | Compare gameplay, replay, practice, fork cost, download and throughput to 1A. Delete the replaced code. Repeat for the remaining maintained projects. |
| 3B | First signed remote content update | Two machines prove download, staged activation, rollback, partial transfer size and preservation of progress. Repeat on a second game. |
| 4 | Release rehearsal | Test the actual release artifacts, update route and published budgets. Resolve each platform row with evidence or a dated waiver. Document unsupported combinations. |

**Reproduce 1A.** [Record a baseline](baseline.md) from a clean checkout with no other builds running. Keep its private folder and compare a candidate with `--against`. Rerun the original checkout with `--verify` to check the source, recorded files and seed results. Run the following investigations separately from timing trials.

```sh
git rev-parse HEAD
node tools/baseline.mjs --jobs 8 --repeats 5
node --test tests/baseline.mjs
./rend games --json
./rend test
./rend playtest riftfall --policy duelist --seed 1 --trials 1000 --jobs 8
./rend playtest riftfall --policy rush --seed 1 --trials 1000 --jobs 8
./rend replay riftfall tests/riftfall/cases/46-loss.rfr
./rend check foxfire
```

Use the first review to show a deliberately caught regression, a small game's full byte breakdown and a remote update failure that leaves a playable installation. Keep the guide, defaults and verification instructions synchronized as old paths are retired.
