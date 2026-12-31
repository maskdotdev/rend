# Recordings for games that draw pixels

Every pixel game records and replays input with the same two players. The game supplies its limits and file identity in `examples/GAME/export.json`. It needs no codec of its own.

```json
{
  "words": 16384,
  "width": 960,
  "height": 540,
  "keys": 262143,
  "tape": { "magic": ["RFR1", "RFR2"], "profile": 16777215 }
}
```

| Setting | Meaning |
| --- | --- |
| `words` | Size of the world in 32-bit words. The final hash covers all of them. |
| `width`, `height` | Pointer range in pixels, up to 4096 each. |
| `keys` | Mask of every input bit the game accepts. A game using only bit 3 sets this to 8. |
| `tape.magic` | One four-character file identity for each version of the rules, oldest first. New recordings use the last. Append a version when old inputs would play differently and never reorder them. |
| `tape.profile` | Mask of the starting save bits. Use 0 for a game without saves. |
| `tape.pieces` | Seconds in one piece, from 10 to 600, for a typed game with `messages` whose recordings come [in pieces](#recordings-in-pieces). A game in a room has pieces of 60 seconds without asking. |

## Who owns what

- [tools/pixels/tape.mjs](../tools/pixels/tape.mjs) owns the header order, bit packing and one-hour limit, and validates the settings.
- [platform/web/pixel-tape.mjs](../platform/web/pixel-tape.mjs) and [platform/native/macos/pixel_tape.h](../platform/native/macos/pixel_tape.h) record, check and play. Neither contains a title, size or magic.
- The game owns `export.json`, the meaning of each input and which rules run for each version.

## Recordings in pieces

An ordinary recording goes from the first input to the last. It holds an hour of keys and 8 MiB of messages. Somebody in a full room hears about 10 KiB a second and fills it in ten minutes or so. With `tape.pieces` the page and the Mac app cut their recording every so often, keep the pieces of the last hour and save them one after the other in one file. So a file may begin in the middle of a run.

```sh
./rend replay GAME FILE              # all pieces as one recording, compared wherever one begins
./rend replay GAME FILE --piece 3    # one of them, 3-5 for several or 3- for all from there on
./rend inspect GAME FILE --piece 3 --at 40
./rend fork GAME FILE --piece 3- --at 40 --keys left --recorded --save other.tape
```

**Inputs count from the beginning of the first piece that is played.** The report says in `pieces` which ones these were and how many inputs of the run came `before`. A fork is saved in pieces again and keeps their numbers. When one piece is damaged, the command names it and says how to play the others.

Every player starts at the beginning of a run. `--target`, `--evidence`, `--practice` in a player, `./rend pace` and `./rend devices` take a recording in pieces if it has its first one and at most 8 MiB of messages, and say so otherwise. The report, `--frame`, `--sheet`, `fork` and `inspect` need no beginning. The SDL player and `./rend playtest --save` write ordinary recordings, and so do the page of a [playtest](games.md#let-people-play) and every player that followed a recording and goes on from its end.

[engine/pieces](../engine/pieces/src/pieces.blood) writes a piece inside the module of the game, in memory that the host owns. [tape_pieces.blood](../tools/export/projects/src/tape_pieces.blood) reads it and shares no code with the writer. A piece is a row of little-endian words of 32 bits:

| Words | What they are |
| --- | --- |
| 0, 1 | `pcs1` and the length of the piece in words |
| 2, 3, 4 | The rules in `tape.magic`, the seed and the profile, as in an ordinary recording |
| 5, 6, 7 | Its number from 1, the inputs of the run before it and the inputs in it |
| 8, 9, 10 | Words of the world, of the end of the history and of the output that follow |
| 11, 12 | The hash of the world after its last input, and the checksum of the piece with this word at 0 |
| from 13 | The world, the end of the history and the output with which its first input begins |
| then | Entries of keys, point and length as in an ordinary recording, a count, and so many words of messages for the first input of the entry |

The next piece begins with the world whose hash this one names. A piece ends when its time is over, or earlier when the longest possible tick might not fit into its memory any more. That memory has room for 11 KiB of messages a second.

This is not the [bug recorder](recorder.md). That one keeps the last minutes through a crash and lost writes, and only the headless recorder has it. Pieces keep a whole run in order until the player saves it.

After a change run `./rend blood test engine/pieces`, `./rend blood test tests/commands -k "pieces:" --engine native` and `./tools/checks/run pieces`, which takes every safeguard out and has a test notice.

## Connect a builder

Pass the parsed `export.json`. The two functions in `tape.mjs` ignore settings outside those above and throw on invalid ones. A page gets settings that the project tool has checked.

| Target | Call | Then |
| --- | --- | --- |
| Tools | `tapeCodec(project)` | Returns `{ Tape, openTape, worldHash }`. |
| Web | `html_tape` in [html_tape.blood](../tools/export/projects/src/html_tape.blood), or `await tapeScript(project)` from `build.mjs` | The page build puts the text before the host in the same module, ahead of the minifier. It declares `Tape`, `openTape` and `worldHash`, so the host must not. |
| C | `tapeHeader(project)` | Write it as `pixel_tape_format.h` in the build directory. Pass that directory and `platform/native/macos` with `-I`, then include `pixel_tape.h`. |

Add the returned text to the cache key. It changes with the settings and the format, and the web text also contains the player's source. A C build must hash `pixel_tape.h` separately. Compile each game separately, since the header fixes one format per translation unit.

`version` counts from 1 in the order of `tape.magic`. When a player restarts from a recording, give the new tape the same version. JavaScript takes it as the third argument to `new Tape`. In C, set `version` after `tape_start`.

A valid file can still diverge. After the last input, compare `worldHash(world)` with `finalHash`, or `tape_hash` with `final_hash`, and stop visibly if they differ.

## Check a change

```sh
node tests/pixel-tape.mjs
./tools/check-riftfall
```

The first command builds the C player with sanitizers for three projects and compares it with JavaScript on valid, damaged and divergent files. Riftfall's files are also read by the codec that originally wrote them. Keep that copy in `tests/riftfall/reference-tape.mjs` unchanged.

The original packing gives each pointer axis ten bits and each run twelve bits. Larger surfaces borrow bits from the run length. A 1536 × 864 surface uses eleven bits for x, ten for y and eleven for a run of up to 2048 inputs. Preserve the packing when replaying old recordings.
