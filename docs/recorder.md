# Bug recorder

A game with the bug recorder keeps the last minutes of its run in memory of a fixed size. When the rules stop, that memory becomes a report. `./rend replay` plays the report and stops at the same input for the same reason.

So far the headless recorder makes reports. The players on the web, the Mac and phones do not yet. A game without the setting is built without any of this.

## Make a report and play it

Ask for the recorder in `export.json`. It needs a [typed world](worlds.md).

```json
"recorder": { "minutes": 3, "memoryKiB": 1024 }
```

Both are optional and these are the defaults. `minutes` goes from 1 to 60 and `memoryKiB` from 16 to 65536. The memory holds at least three copies of the world. If it is too small, the first run says how much it needs.

```sh
./rend playtest GAME --policy NAME --seed 3 --report stop.report
./rend replay GAME stop.report
```

`--report` writes the file whether the run ends or stops. A run that stops still fails with exit code 1, and its message names the report. The file appears under its name only when all of it was written.

Replay finds the build that made the report by itself and prints JSON:

| Field | What it says |
| --- | --- |
| `rules`, `reportedBy` | The build that played, and the one that made the report if that is another |
| `reason`, `message` | Why the report was made: `asked`, `rules`, `refused`, `picture`, `renderer`, `killed` or `other`. A message has up to 64 bytes |
| `from` | The run and the input at which the report begins |
| `inputs`, `compared` | How many inputs were played, and how many copies of the world on the way were the same |
| `reproduced` | Whether the run came to the same end. After a stop that means the same input and the same message. Otherwise it means the same world |
| `stopped` or `end` | Where and why it stopped, or the outcome, metrics and hash at the end |
| `parted` | Where other rules came to another world first, by the name of the field |
| `damage` | What is missing or broken in the file, as sentences. Empty for a sound one |

A report that is whole and does not come out as it says is refused. That is a fault in Rend or in the game's determinism, so it must not look like a result.

After a fix, `--rules current` plays the same inputs under the rules of today. This works as long as `World` has the same fields. `--rules NAME` does it with another earlier build. `inspect`, `fork` and pictures read recordings only. Use `--save` in the same playtest when you need one.

## What it promises

- **Memory.** All of it is reserved before the run opens. Nothing is allocated for a tick, a copy or a report.
- **Time.** It goes back `minutes`, however long the run was. Someone who does very much in every tick fills the memory sooner, and then the report begins later. `from` says where.
- **Exactness.** Every tick is noted before it is played, so the one that stops the rules is in the report. Everything from outside is in it: keys, pointer, fingers, wheel, typed text, facts from a server and arrived pictures.
- **Storage lies.** Writes get lost, land in the wrong place, end in the middle or change a bit. Each of these is found and named, and everything that is still sound is played.
- **Nothing more is claimed.** If the very last write is lost without a trace, nobody can tell. The report is then one input shorter.

A stop of the rules ends the run. A world that broke a rule in the middle of a tick is never played on.

## What it does not do yet

- A report contains what players typed. There is no way to leave private words out yet, so do not collect reports from players.
- Only open reports that you trust. The checksums find damage and not intent. A made-up report can hold a world that no game could reach. It is read within its bounds, but the rules may stop or run for very long on it.
- If the rules never return from a tick, replay does not return either.
- If the headless recorder is killed, its memory is gone and there is no report.

## How it is kept

`engine/recorder/` knows no game, renderer or server. It works on words of 32 bits that the host owns, little-endian in a file.

```text
ring     cover  slot  slot  slot  …  cover
report   cover  segment  segment  …  cover
```

A slot holds one segment, and the newest overwrites the oldest. A segment is a beginning of its own:

| Part | Words | What it holds |
| --- | --- | --- |
| Front | 16 | Its number, slot, session, run and tick, a checksum of the segment before it, one of its copy and one of itself |
| Heads | 2 × 8 | How far the log goes and its checksum. Each tick overwrites the older of the two |
| Copy | the world | `World`, the end of the history with a server's requests and the picture places, and the output words. A segment that begins with a new run has none |
| Log | the rest | One line for each tick with a change, and the opening of a run. Each line ends in a check word over all lines before it |

Everything is found by its content. A front, head or line that belongs to another segment or to an earlier session does not fit its checksums and is left out. When both heads are damaged, the next segment still knows how this one ended. When a copy is damaged, play goes on from the one before.

The cover stands at both ends, because what breaks one word often breaks its neighbours. One of the two is sound at every moment, also while the ring is closed. It has 96 words:

| Words | What they hold |
| --- | --- |
| 0 to 3 | `RREC`, the format, which copy this is, and open, closed or packed |
| 4 to 9 | Slots, words of a slot, words of the world, of the history and of the output, and the most words of messages in a tick |
| 10 to 13 | The session in two words, the reason and its detail |
| 14, 15 | Segments in a report, and how many were damaged when it was made |
| 16 to 39 | Who made it. Rend writes a 1, the build's name in three words and the game's name in eight |
| 40 to 55 | The message |
| 56 to 89 | The length of each segment, the number of the newest and one bit for each that is there |
| 94, 95 | The checksum |

The detail is the input for a stop of the rules and the hash of the world for everything else.

The checksum of `n` words starts with `fold(seed, n)`, folds the words in pairs with the lower one first, then an odd last word alone, and ends with `fold(sum, seed)`. All of it is arithmetic in 64 bits:

```text
fold(sum, word):  next = (sum ^ word) * 0x9e3779b97f4a7c15;  next ^ (next >> 32)
cover seed        0x5265636f72644331
```

It finds accidents and is no protection against somebody who changes a report on purpose.

## How it is checked

The simulator in `tests/recorder/` plays runs from a seed and breaks something at every step: a write that ends in the middle, a flipped bit, a lost or misplaced write, a cut file, a killed process, late and repeated messages. It keeps its own account of what happened and compares it with what the reader finds. One seed repeats a failure exactly.

```sh
./rend blood test engine/recorder tests/recorder --engine native
./rend blood run recorder_sim.main --release -- 1 4000 300
./tools/checks/run recorder
BLOOD_TEST_TIMEOUT_MS=600000 ./rend blood test tests/commands -k "report:" --engine native
```

The second line takes the first seed, how many and the steps of each. The third takes one safeguard after the other out of a private copy and requires that the simulator notices. The last plays a small game through the public commands, with 48 damaged reports and a full disk. `tools/export/projects/src/bug_report.blood` reads covers with code of its own, written from this page.

`./rend blood run recorder_sim.main --release -- cost` measures the cost on this computer. One reading on a busy Mac with Apple silicon gave these. They show the scale and are no limits:

| World | One copy, native | One copy, Wasm in V8 |
| --- | --- | --- |
| 8 KB | 2 µs | 2 µs |
| 340 KB | 74 µs | 77 to 87 µs |
| 1.2 MB | 262 µs | 279 to 296 µs |

A tick took 5 to 7 ns. A copy is made a few times a minute.
