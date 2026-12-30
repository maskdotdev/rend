# Quiver platform evidence

> This report includes retired examples and their original commands. See [the current game catalog](games.md) and [verification guide](verification.md) for commands to run today.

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

## Smaller downloads

29 December 2026. The table above stays as the record of `a507627`. This section compares `0c08b769` with the merge of `t3/rend-size` into it, built on the same M5 Pro with macOS 26.7.2, Blood 0.0.19, NDK 29.0.14206865, SDL 3.4.20 and WAMR 2.4.6. Exports use version 1, one build at a time and `MinSizeRel`. Riftfall uses the bundled artwork, chosen with `FRACTARA_ROOT=`.

### Android

| APK | Bytes before | Bytes after | Unpacked before | Unpacked after | 100 runs, before and after |
| --- | ---: | ---: | ---: | ---: | --- |
| Blank typed scene with quads | 1,811,392 | 660,346 | 1,857,867 | 714,887 | `ee0c7a4aeced326c` |
| Lantern | 1,893,312 | 742,266 | 1,965,508 | 822,784 | `a97a9fe642715f25` |
| Quiver | 2,012,030 | **734,008** | 2,060,771 | 796,351 | `7ab95d758f5dfe25` |
| Riftfall | 6,382,528 | 4,752,250 | 6,593,975 | 4,969,791 | `157e33ae4ab6a5fc` |

The whole APK must arrive before a game starts, so the download is also the first playable content. Android maps the libraries from the APK and unpacks no second copy of them. Quiver's SDL was larger than the 1,488,464 bytes in Lantern because only games drawn pixel by pixel use SDL's renderer.

| Part of Quiver's APK | Before | After |
| --- | ---: | ---: |
| SDL | 1,659,440 | in the player |
| Player | 143,288 | 538,448 |
| Game machine code | 102,528 | 102,528 |
| Java | 45,212 | 45,222 |
| Alignment | 29,921 | 15,861 |
| Game rules | 14,807 | 14,807 |
| Signatures | 7,489 | 7,921 |
| Notices | 4,667 | 4,667 |
| Metadata | 1,901 | 1,901 |
| ZIP directory | 1,558 | 1,434 |
| Icon | 1,219 | 1,219 |

SDL is now linked into `libmain.so`, which shows Java only `JNI_OnLoad` and `SDL_main`. The linker drops the rest. Each step below is the size of the stripped libraries together.

| Step | Bytes |
| --- | ---: |
| Two shared libraries, as before | 1,802,728 |
| One library, unused code dropped | 1,342,072 |
| No HIDAPI drivers, which SDL leaves off on phones. Controllers arrive through Android | 950,032 |
| No software renderer and only the blitters that decoded pictures use | 608,456 |
| Link-time optimization | **538,448** |

What was measured and left out:

- Compressing `libmain.so` in the APK would make it about 249,000 bytes to download. Android then unpacks a second copy, so the installed game grows.
- No unwind tables saves another 3% before the renderer goes, and crash reports lose their stack.
- R8 instead of D8 saves about 8,300 bytes and can rename what SDL looks up by name.
- No v1 signature saves 191 bytes.

**Painted rooms.** The player reads only PNG, so packaging unpacks each WebP background. Riftfall's twelve rooms are 312,482 bytes of WebP. They were 3,594,657 bytes as PNG and are 3,070,870 now, filtered row by row and without the unused alpha. The colors are the same. Decoding all twelve with SDL's decoder takes 22% more instructions and 9% more cycles on the M5 Pro, about 0.1 ms more for each room. Reading WebP in the player would save another 2.7 MB. It needs about 24 ms for a room of 960×540 on this Mac, and the player opens every room when it starts, so the rooms would first have to be decoded one at a time and off the display thread.

**The 16,384 bytes between `a507627` and `3df8ba1`** are one page of alignment. Quiver's machine code grew by 5,312 bytes with 1,088 bytes left before the next 16 KiB boundary, so `libSDL3.so` moved from `0x50000` to `0x54000`. `libSDL3.so` itself did not change. The growth of `libmain.so` by 920 bytes and of the rules by 1,295 fit into the padding, and the signature is rounded to 4,096.

### Web

A page is one file. Nothing is playable before it has arrived and nothing follows it, so the download is also the first playable content.

| Page | Bytes before | Bytes after | gzip before | gzip after | 100 runs |
| --- | ---: | ---: | ---: | ---: | --- |
| Blank typed scene with quads | 26,170 | 25,912 | 23,681 | 23,457 | `ee0c7a4aeced326c` |
| Lantern | 48,376 | 47,594 | 44,710 | 43,929 | `a97a9fe642715f25` |
| Quiver | 25,375 | 25,095 | 23,493 | 23,216 | `7ab95d758f5dfe25` |
| Riftfall | 867,036 | 864,249 | 819,194 | 816,678 | `157e33ae4ab6a5fc` |

The gain comes from [a compressor in Blood](../tools/export/projects/src/html_dense.blood) that looks longer for the same format. Every browser reads it as before. It weighs all copies of each length, finds where a new block pays and repeats that with the codes it got. Costs are whole numbers, so each computer writes the same bytes. The export unpacks each stream again and refuses one that differs. An export with Node and Bun hidden made the same Lantern page, byte for byte.

The game modules are identical, and so is every pixel and room of the artwork. Lantern and the blank scene now carry their atlas of one tile as a WebP of 36 bytes instead of a PNG of 69. Unpacking a module takes 11 to 12% more instructions, 0.4 million more once per visit for Riftfall. Its artwork takes 0.4% more.

Live previews keep level 9 of the standard library, because their author waits for them. Exporting Riftfall took 13 seconds of processor time instead of 10. The packed artwork is kept in `.rend/pages`, so only a change of it costs that again.

### With Blood 0.0.26

The tables above are from Blood 0.0.19. This one compares `7bc9ff97`, the first main with 0.0.26, with the merge of the same work into it. Both sides use the new compiler. The hashes of 100 runs did not change.

| Download | Bytes before | Bytes after |
| --- | ---: | ---: |
| Blank typed scene with quads, page | 25,729 | 25,471 |
| Lantern, page | 51,154 | 50,678 |
| Quiver, page | 25,480 | 25,242 |
| Riftfall, page | 871,864 | 868,784 |
| Blank typed scene with quads, APK | 1,844,160 | 684,922 |
| Lantern, APK | 1,942,464 | 783,226 |
| Quiver, APK | 2,028,414 | **750,392** |
| Riftfall, APK | 6,415,296 | 4,776,826 |
| Riftfall, Mac app with the interpreter | 5,072,190 | 4,546,938 |
| Riftfall, Mac app with machine code | 907,423 | 907,423 |

The new compiler makes most games larger, on main as here. Lantern's page grew by 2,778 bytes on main and by 3,084 here. The game modules are the same on both sides. `libmain.so`, the player in the APKs, has the same size with either compiler.

### What an update transfers

Signed releases of Riftfall from a disposable publisher, installed with a stand-in client that did not open a window. These are from `980a2dfb`, before the merge. The page has become about 1,900 bytes smaller since then.

| Change | Web | Mac app |
| --- | ---: | ---: |
| First install | 866,059 | 1,242,251 |
| Nothing | 0 | 0 |
| One room, 32,340 to 37,374 bytes | 871,939 | 1,218,739 |

Each check also reads 2,566 bytes of signed description. One room changes these files:

- **Web** sends the whole page, because a page is one file. An online export keeps pictures in files named after their content. In the fixture `tests/games/walk`, one changed picture gives one new file and a new `index.html` of 29,196 bytes. The other seven files keep their names and bytes.
- **Mac** sends the artwork, 625,437 bytes, and two files that have nothing to do with the room: the executable, 590,640, and `CodeResources`, 2,662. The app's signature covers the artwork, and the executable holds that signature.

An installation keeps the previous release for a rollback, and the one before it until the next update. That is 1,732,118 bytes beside the page and 2,484,502 beside the Mac app here. An APK or an exported ZIP keeps nothing for a rollback.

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
