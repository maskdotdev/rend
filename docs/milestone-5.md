# Signed updates with a save in progress

[Quickstart](../README.md) · [Delivery design](delivery.md) · [Verification](verification.md) · [Roadmap](roadmap.md)

> **Historical walkthrough.** This milestone describes the original two-server lab and its tests, which are no longer in the repository. The commands below run only in a checkout of [`78d04ad1`](https://github.com/maskdotdev/rend/tree/78d04ad1/tools/ota) or earlier. For the current Blood commands, follow [Try an update in Foxfire](pixels.md#try-an-update-in-foxfire).

Install **Wispwake** once, change the lake and then change the scoring rule in Blood. Break the next update on purpose. Recover the first game's rules without losing the points you earned in the second.

## Open the installed games

Use the [preview workstation setup](preview.md#set-up-a-workstation) with Node.js 22.16 or newer, Git and CMake. The first build needs the pinned Blood compiler, Clang with wasm32 support, `wasm-ld`, SDL 3.4 development files, `pkg-config` and the pinned WAMR 2.4.6 source. Rend can fetch Blood and WAMR on first use. The native path here was tested on Apple silicon. The browser needs WebGL 2, WebAssembly, Web Crypto with Ed25519, Web Locks, IndexedDB and a service worker for offline play.

~~~sh
./rend ota start
~~~

Keep both games open. The two windows have independent saves. Let each game finish a step before offering the next one. Look at the release in the native window title and the browser footer. Run `./rend ota status` for the last native receipt. A successful publish means the signed offer is available. Each client checks it independently, normally every two seconds. **Check now** also runs one check in the browser.

| In a fresh project | What to do next in both games | Release playing | Score |
| --- | --- | ---: | ---: |
| `./rend ota start` | Press **A** for the blue spirit | 1 | 100 |
| `./rend ota publish --example aurora` | Look for snow and the aurora. Press **D** | 2 | 200 |
| `./rend ota publish --example bonus` | Press **D**. The same hit pays 250 | 3 | 450 |
| `./rend ota publish --example broken` | The candidate refuses the save. Wait for automatic recovery | 3 | 450 |
| `./rend ota publish --example lights` | The offer needs an absent capability. Both clients refuse it before fetching any files | 3 | 450 |
| `./rend ota rollback 1` | The original lake returns. Press **A** for 100 more | 6 | 550 |

You can tap the spirits instead of using the keys. `R` resets play. The release numbers count publications, including rejected ones. A client that misses a publication can go directly to the latest compatible offer. A rollback is itself a new signed publication.

~~~sh
./rend ota status --json
./rend ota report
./rend ota stop
~~~

`stop` ends both loopback servers and the native window. It leaves the project and browser save in place. Close the old browser tab before reopening the demo. Only one writer can own a native save or a browser save at a time. A browser with the shell cached can still play offline. Clearing site data removes its copy of the game and its save.

## Publish your own edit

The examples build from a temporary view of the checkout. They leave source files alone. For your own game change, edit `points_per_hit` in [rules.blood](https://github.com/maskdotdev/rend/blob/78d04ad1/examples/wispwake/src/rules.blood), save it and run `./rend ota publish`. Try 375 and check the increase on the next correct hit. You can also change the [lake](https://github.com/maskdotdev/rend/blob/78d04ad1/examples/wispwake/assets/lake.png), [sprite atlas](https://github.com/maskdotdev/rend/blob/78d04ad1/examples/wispwake/assets/atlas.png) or [material](https://github.com/maskdotdev/rend/blob/78d04ad1/examples/wispwake/assets/material.json). The presets use the original score and restore functions as edit points. If you change either, publish your source directly.

Rend compiles the game to scalar WebAssembly. Both shells use the same module. The [native host](https://github.com/maskdotdev/rend/blob/78d04ad1/tools/build-ota-host) interprets it in an SDL window. The web game runs in the browser. The native executable, browser scripts, interpreter, shaders and platform permissions stay in the shell. A modified built-in shader needs a new shell. For immediate edits to those shaders, use [development hot reload](preview.md).

`./rend ota init` builds both shells without opening them. `start --no-open` prints the browser address and opens only the native window. To try a clean installation without disturbing an earlier one, add `--dir .rend/ota-second` to every command. Use a new path or a project that Rend already created. Choose `--port` and `--feed-port` on first setup if you need fixed loopback ports. Future starts reuse that project's addresses, key and installed shell files.

## What changes on the machine

The default project lives under `.rend/ota`. Keep the whole project private.

| Location | Owner and lifetime |
| --- | --- |
| `publisher/private.pem` and `publisher/history/` | Disposable local signing key and immutable signed publications. Neither is served. |
| `publisher/public/` | Read-only HTTP feed with `head.json` and files named by SHA-256. A publish writes the files before switching the head. |
| `installed/native/` and `installed/web/` | Each has its own pinned public key, base digest, profile and playable first game. The web site and feed use separate origins. |
| `data/` | Native save, trial record, fallback files and a private window cache. The next locked launch reclaims a killed window's files. |
| Browser profile | IndexedDB holds progress and installed objects. The service worker verifies and caches the shell separately. It never serves update requests. |
| `cache/` | Build intermediates. The installed clients need no compiler, checkout or build cache. |

The publisher uses [Node's signing API](https://nodejs.org/api/crypto.html#cryptosignalgorithm-data-key-callback). Both clients verify [Ed25519 signatures with Web Crypto](https://www.w3.org/TR/webcrypto-2/#ed25519). The [manifest](https://github.com/maskdotdev/rend/blob/78d04ad1/platform/updates/manifest.mjs) binds the game, channel, expiry, sequence, shell range, capabilities, ABI, protocol, save schema and the size and digest of each file. The ordinary offer lifetime is seven days. The initial offer lasts 30 days. Expiry blocks a new installation from the feed. It does not disable an already confirmed game or the bundled base.

The packager removes the optional [WebAssembly name section](https://webassembly.github.io/spec/core/appendix/custom.html#name-section), which contained a temporary linker filename. Two independent builds of the unchanged game now match byte for byte in the cold-build test. The development cache keeps the names for debugging.

## When something goes wrong

1. The client checks the offer and records the highest compatible sequence it has accepted. It rejects an older sequence or a different signed offer reusing that sequence. Files already available by digest can be reused. Missing files transfer whole. Progress can still be saved while the network is slow.
2. With the full package staged, the client holds play, cancels an outstanding press and records a trial against the current save. A candidate has to restore all 32 words and the pause state, then produce two matching logical frames without issuing an action. A mismatch brings back the last working game. This is a startup check. A bug that appears only later can still require withdrawal.
3. Recovery before the trial can resume the update. An interrupted or failed trial is blocked on that device. A confirmed release survives restart. An ordinary offline boot can use the confirmed game without rewriting the save. If a confirmed package is damaged, the loader tries a compatible earlier copy with the latest progress, then its own matching save, then the bundled base with current progress. A damaged state record stops startup and leaves the player’s history untouched.
4. To withdraw a release, run `./rend ota rollback N` with an earlier signed sequence. This signs those files and constraints under a higher number. Once confirmed, a withdrawal removes the old game from fallback selection. If the withdrawal itself was interrupted in trial, issue another signed rollback. Replacing the feed with stale metadata cannot force the switch.

The [file store](https://github.com/maskdotdev/rend/blob/78d04ad1/platform/updates/files.mjs) uses an exclusive writer, file synchronization and atomic rename. The [browser store](https://github.com/maskdotdev/rend/blob/78d04ad1/platform/updates/indexed.mjs) uses a Web Lock, a writer revision and [strict IndexedDB transactions](https://www.w3.org/TR/IndexedDB-3/#transaction-durability). A storage error can prevent saving new progress. Restore free space and let the client retry. The model exercises a synthetic schema change. The shipped test shells accept Wispwake schema 1 and reject an incompatible save. This demo does not migrate arbitrary saves or rewind server inventory.

## Repeat the checks

~~~sh
./tools/check-ota
npm install --prefix .rend/qa playwright
.rend/qa/node_modules/.bin/playwright install chromium webkit
./tools/check-ota --live --samples 24 --evidence .rend/qa/runs
./tools/check-ota --live --browser webkit --evidence .rend/qa/runs
./tools/check-ota --kill --evidence .rend/qa/runs
~~~

The first command runs the Blood game and its [bounded update model](https://github.com/maskdotdev/rend/blob/78d04ad1/examples/wispwake/src/ota_model_tests.blood), a desktop host with deliberately broken games, two cold builds, package checks, store tests and process interruptions. The model explores 846 states and 8,588 transitions. It must find a short counterexample for each of ten deliberately broken installers. `./tools/check --full` runs the generated tapes on 256 seeds.

The display tests create disposable installs and open real windows. Leave those windows untouched while the check runs. Each successful live run writes `index.html` with seven pairs of screenshots and `report.json` with the release identifiers, scores, logical frame hashes and file sizes. The harness compares each client's requests against the expected object list and checks that the installed files stayed identical. The fault tests read both saves while the server holds an image transfer open. They also check a forged signature, a damaged image, an interrupted response, retry and offline reopening. Chromium additionally uses a per-origin storage limit. Native storage failures are injected.

The kill run writes its own JSON. It sends `SIGKILL` to the native game supervisor and crashes a Chromium renderer at each of six transitions. An extra case per client suspends the first object response, plays a move, flushes the save and kills the client. All 14 cases check the saved checkpoint, active revision and score after another hit. The browser process survives. These tests do not simulate a power cut.

## Measured on 23 December 2026

Both seven-step runs passed on an Apple M5 Pro with macOS 26.7.2, Node 26.15.1, SDL 3.4.20, Blood 0.0.19 and WAMR 2.4.6. One paired the native client with Chromium 151.0.7922.34, the other with WebKit 26.5. The incompatible profile refused the game in both runs. The final local suite ran 49 Blood tests, 250 native checks with the stand-in game and 376 Node tests. The interpreter suite ran another 183 native update checks with real Wasm.

The raw native shell files totaled 415,952 bytes and the web shell files 145,432 bytes. Each also held 2,237,441 bytes of signed base content. Those counts exclude system dependencies such as Node, SDL and the browser. The tests hashed every name and file before and after the updates.

| Offer | Signed metadata | New game files per client | Result |
| --- | ---: | ---: | --- |
| Aurora | 934 B | 2,771,916 B | Lake and material only |
| Bonus | 934 B | 39,426 B | Blood module only |
| Broken | 934 B | 38,148 B | Trial refused the save and rolled back |
| Lights | 946 B | 0 B | Rejected before transfer of game files |
| Withdrawal | 937 B | 0 B | Reused original files |

Sizes exclude HTTP headers. A separate run used real edits to the lake and the score rule, with no example flag. Both clients picked them up through polling. At 200 points the edited rule added 375. After withdrawal the next hit paid 100 and both games reached 675.

Each timed run warmed two offers, then alternated scoring rules 24 times. No timed swap fetched any game file. The full check includes fetching the signed offer, verification, storage, activation and resuming play. Activation measures from completed staging to confirmation. These are elapsed times inside each client on a busy workstation. Publishing, polling delay and screen capture are separate.

| Client and run | Check median | Check p95 | Slowest check | Activation median |
| --- | ---: | ---: | ---: | ---: |
| Native 1 | 88.83 ms | 129.38 ms | 192.29 ms | 47.04 ms |
| Native 2 | 105.88 ms | 205.23 ms | 336.49 ms | 53.61 ms |
| Chromium 1 | 15.50 ms | 53.20 ms | 62.10 ms | 4.70 ms |
| Chromium 2 | 18.10 ms | 48.30 ms | 48.90 ms | 5.40 ms |

For comparison, the first uncached art check in run 2 took 469.37 ms on native and 108 ms in Chromium. Native activation can span several display frames. This sample does not establish a frame-time guarantee or a device budget.

## Where an offer can go

`./rend ota report --json` describes the current signed offer against its preceding signed sequence. It checks the actual native and web profiles plus an incompatible profile without Wasm support. The live check starts a third disposable copy with the `old` profile. It must refuse the game before fetching updates or writing a save. The normal demo installs only the two compatible shells. The report explains the route for macOS, Linux, Windows, web, iOS, Android, Xbox, PS4 and Switch. A release that needs more capabilities must wait for a compatible shell.

Only the internal loopback channel is enabled. Public logic changes default to a reviewed platform update. Public asset changes require channel review or a platform package. These are Rend's defaults. A release needs its own [platform review](delivery.md#store-constraints-to-design-around), production signing and recovery plan, key management, transport and rollout checks. This milestone does not ship to players or install a standalone signed macOS application bundle.
