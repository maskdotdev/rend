# Quiver platform evidence

27 December 2026 · [Engineering plan](engineering-plan.md#4--define-platform-support-by-what-players-can-do) · [Export and device commands](games.md)

## What was measured

Quiver version 1 at `a507627`, before the typed-world experiment. The six downloads were built from the same game sources with Blood 0.0.19. Linux used an arm64 Debian container. The other exports were built on an Apple silicon Mac. Each passed `./rend export check quiver --version 1 --runs 100`. Each reported 360,000 ticks and the same final hash, `7ab95d758f5dfe25`. Package checks can run a packaged module on the build host. A row here does not certify platform support.

| Download | File bytes | Compressed bytes | Installed bytes in receipt | Largest measured piece in the file |
| --- | ---: | ---: | ---: | --- |
| Web, offline HTML | 25,611 | 22,304 | 25,611 | 15,722 bytes of embedded game data |
| macOS arm64 | 53,186 | 53,186 | 161,804 | 51,199 bytes for the executable |
| Windows x64 | 925,885 | 925,885 | 2,215,527 | 858,505 bytes for the executable |
| Linux arm64 | 817,906 | 817,906 | 2,128,981 | 799,339 bytes for the executable |
| iOS arm64, unsigned | 471,577 | 471,577 | 1,216,837 | 444,651 bytes for the executable |
| Android arm64, test APK | 1,995,646 | 1,995,646 | 1,995,646 | 1,659,440 bytes for libSDL3.so |

The compressed column is gzip for HTML. The other files are already archives. The installed column is the exporter's accounting, before platform caches, saves or rollback data. The APK keeps its shared libraries uncompressed. SDL alone takes 83% of this APK. Measure which SDL subsystems the game uses and compare stripped builds before changing compression. Keep touch, controllers, sound, startup, interpreter fallback and the 100-run hash in the comparison.

## What actually ran

The player checks below include follow-up work at `5c2659f`. Quiver's rules were unchanged. The 10,000-tick device course checks the world, picture and session separately. Expected digests were `13cc9d97`, `2fff7a9d` and `40371f93`.

| Platform | Observed | Still needed |
| --- | --- | --- |
| macOS | Native and interpreted courses matched. The Mac window replayed the 510-input win. The portable app replayed a short run in machine code and after an update, and refused a damaged recording. | Physical controls, display changes and sustained performance on an older Mac |
| Web | Chromium and WebKit matched the course. Chromium replayed the 510 inputs. Both browsers recorded keyboard input from the offline Lantern page. The tapes replayed headlessly. | Touch and storage recovery on physical mobile browsers |
| Windows | Package verified and course compiled. No Windows runtime was available. | Native installation, input, GPU and lifecycle exercise |
| Linux | The extracted executable opened under Xvfb and verified the same 510 inputs in machine code, hash `1825040642`. | A physical GPU, real display session and controls |
| iPhone | The iPhone 16 simulator on iOS 26.5 matched the course. A separate simulator export launched and displayed the archery scene. | A signed physical iPhone install and play session |
| Android | The Android 36 arm64 emulator matched the course. The installed test APK opened, and a simulated touch drew the bow and fired an arrow. | A physical low-memory phone and full play session |

No waiver was applied. The release owner still needs to assign actual devices and testers for the low-end hardware trials. Keep this report as a development snapshot. Rebuild the reference game, starter and a content-heavy game before fixing release budgets.

## Reproduce a row

Run from a checkout of the measured revision, substituting the target and using an empty output directory per target. Linux requires a Linux build host. See [the platform guide](games.md#play-the-same-on-every-device) for device setup.

```sh
./rend export quiver --target web --version 1 --out .rend/qa/quiver-web --json
./rend export check quiver --version 1 --out .rend/qa/quiver-web --runs 100 --json
./rend devices quiver --on native,interpreter,chromium,webkit --json
./rend playtest quiver --seed 2 --policy lead --save .rend/qa/lead.qvr
./rend replay quiver .rend/qa/lead.qvr --target both --evidence .rend/qa/runs
```

Use a fresh folder for a new candidate. Record the actual archive hashes, tool versions, device model, OS and any checks skipped. Keep device identifiers, local paths and signing material private.
