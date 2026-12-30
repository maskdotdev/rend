# Play a game from a process

[Rend](../README.md) · [Release checks and timings](milestone-1.md) · [Verification design](verification.md)

For a real server, [drive both Fractara players](milestone-4.md) with `./rend live play T native:B web:A web:P --fresh --save --json`. Use `./rend live branch` to ask an isolated server what happens next. Use `./rend live replay` to repeat a recorded client run without a server.

Start a `play` process for each independent agent. Keep it open for as many requests as you need. There is no background clock. Waiting for a person or a model to think costs the game zero ticks. The current game is [Targets](../tools/cli/targets/src/world.blood). Its server replies are synthetic.

## Pick a route

| I want to… | Use |
| --- | --- |
| Decide what to do after each observation | `./rend play` with one request per line |
| Try many inputs without a round trip for each gesture | `batch` in `play`, or `./rend explore` for generated trials |
| Understand a failure I already have | `./rend replay FILE --explain` |
| Check a fix and require the intended result | `./rend retry FILE --repeat 100 --json` |
| Exercise installed game updates and rollback | [Play both shells](milestone-5.md#repeat-the-checks) with `./tools/check-ota --live --evidence .rend/qa/runs` |
| Implement an external agent | [The dependency-free Python client](../tests/play.py) and [the wire types in Blood](../tools/cli/src/agent_wire.blood) |

`./rend help --json` includes examples, flags, defaults, and the request list under the command named `play`. `./rend play --help` shows the same operations in pasteable form. The release executable from `./rend build` avoids another source check on each launch. Rebuild after source edits and restart workers to pick up the new binary.

## Find a bug without a script

```sh
./rend explore --seed 42 --trials 10000 --rule faulty --save found.rendcase --json
```

This command **should exit 1**. It tries seeded sessions with different view sizes, pixel densities, taps, interruptions, and connection states. Each trial starts fresh. The generator writes down the target it expects from the player's intent before playing any input. Every event runs through the same Blood game as manual input.

The first wrong command stops the search. Rend tries removing whole gestures and complications while preserving the expected and actual target. This is a local reduction. A shorter example could still exist. `stats.original` counts events through the original failure, `stats.reduced` counts events in the smaller case, and `first_failure` refers to that smaller case. Reproduce the unreduced input with the same build, rule, and `--seed` set to `stats.failing_seed`, plus `--trials 1`. Keep the case for a durable record across changes to the generator.

```sh
./rend explain found.rendcase
./rend retry found.rendcase --repeat 100 --json
```

If an event is refused, Rend exits 2. Check the top-level `failing_seed`, `cursor`, and `next` command. No legal recording can include that refused event.

Run the search with the working rule to check up to 1,000,000 different seeds per command. The next search starts at the first unused seed shown in `next`. Seeds are unsigned 32-bit numbers that wrap to zero. The generator checks outgoing targets, including when no command should be sent. Use assertions on the observed state for errors that leave commands unchanged. No file is written on a pass. Saves require a new path ending in `.rendcase`.

## Reproduce a reported tap

The checked-in case has six events. At event 2 the pointer holds B. At event 3 both controls return to idle and the client requests A.

```sh
f=tools/cli/targets/cases/wrong-target.rendcase
./rend inspect "$f" --at 2
./rend step "$f" --from 2
./rend seek "$f" 3
./rend replay "$f" --until 3 --explain
./rend retry "$f" --candidate working --repeat 100 --json
```

- **Replay** succeeds if the case reproduces under its recorded rule. A reproduced bug has `ok:true`, `code:"reproduced"`, and `assertion_passed:false`.
- **Retry** verifies the recording, then runs a candidate against the original expectations. An incorrect command exits 1 with `code:"assertion_failed"`. The working candidate changes `command.target` from 1 to 2. The reply to A is withheld. `server_result:"unverified"` means no server confirmed the new request.
- **Invalid input or an unusable recording** exits 2. Check `code`, `message`, `cursor`, and `next`. A missing event, unexpected reply, or changed historical rule can prevent reproduction. Preserve the original case and build.

The sample bundles two rules side by side. To try your own fix, keep `.Faulty` available for old cases and edit the working behavior of [`Rule.target`](../tools/cli/targets/src/world.blood). Repeat the last command. A fixed client can leave the new request unanswered, so assertions about subsequent requests may need a real server restore point.

## Keep a case in memory

```sh
./rend play <<'JSON'
{"op":"open","path":"tools/cli/targets/cases/wrong-target.rendcase"}
{"op":"seek","cursor":2}
{"op":"observe"}
{"op":"seek","cursor":6}
{"op":"replay"}
{"op":"retry","candidate":"working","repeat":100}
{"op":"quit"}
JSON
```

Rend starts quietly and replies to each input line with one JSON object. Read and parse a response before deciding the next input. Build messages go to standard error. Every response carries `version:1`. Reject unknown versions. An invalid request returns `ok:false`, preserves the current game, and allows a corrected next line.

There are three different things to check in an accepted response.

1. `code`, `reason`, `activated`, and `target` describe the last operation. For example, a release can activate B with `code:"offline"` and send no command.
2. `assertion_passed`, `first_failure`, and `failure_count` describe the applied history through `cursor`. `observe` returns up to eight failures. Pass `failure_offset` to skip the ones already read.
3. `replay` and `retry` put their own verdict in `run`. Check **`run.assertion_passed`**. A successful retry leaves the original faulty history and cursor intact. `run.next` is a request line for this process. The top-level `next` in one-shot command output is a shell suggestion.

### Drive the session

| Request | Behavior |
| --- | --- |
| `observe` | Read the view, presented regions, active pointer, held control, connection, pending target, and available actions. Each enabled action has physical coordinates. |
| `tap` | Pass `target` 1 for A or 2 for B. Rend finds a reachable point and performs a press and release. An optional `frame` rejects a stale decision. A blocked or disabled tap is refused. |
| `down`, `up` | Pass physical `x` and `y`. Optional `pointer` defaults to 1 and `frame` defaults to the last presented frame. Raw contacts can test stale, blocked, or competing input. |
| `present`, `drop` | Set `modal:true` to cover both targets. A dropped frame leaves the old map visible. A new modal cancels a held press. |
| `cancel`, `suspend`, `resume`, `tick` | Cancel a press, background the game, foreground it, or advance virtual time. Input uses the next tick by default. An explicit tick can stay equal or move forward. |
| `disconnect`, `reconnect`, `reply` | Simulate the connection. Only one request can be pending. A reply defaults to the issued request number and pending target. Send explicit `request` and `target` to test mismatches. |
| `batch` | Apply a list of raw events together. Invalid events reject the entire batch. A wrong command is an accepted history with a failed assertion. |
| `seek`, `reset` | Seek to any event count from 0 through `history`. New input after a rewind replaces the later events. Reset starts at frame 1 with the current rule and view. |
| `save`, `open` | Save through the cursor to a new `path`, or replace the session with a verified recording at its final event. Open adopts the recorded rule and view. |
| `replay`, `retry`, `quit` | Repeat the applied prefix 1 to 10,000 times under the recorded rule or a candidate. Retry defaults to `working`. Quit acknowledges and exits. Closing stdin also ends the session. |

`cursor` counts applied events. Zero is before the first presentation. A new session already has one presentation at tick 0. A tap takes two events. Regions use logical half-open rectangles, back to front. The origin is the upper left. At scale 2, logical (140, 270) maps to physical (280, 540). The panel is region 3. Control ID 0 means none.

### Assert a batch independently of the game

```sh
./rend play --scale 2 <<'JSON'
{"op":"batch","events":[{"kind":"down","tick":1,"frame":1,"pointer":1,"x":280,"y":540},{"kind":"drop","tick":2,"frame":2,"modal":true},{"kind":"up","tick":3,"frame":1,"pointer":1,"x":280,"y":540}],"expected":[0,0,2]}
{"op":"reply","tick":90,"request":1,"target":2}
{"op":"quit"}
JSON
```

The panel never reached the display. The release must send B using frame 1. Supply one expected target per event, with 0 for silence. Without `expected`, a raw batch defaults to checking each activation when the connection can send. An explicit list can also catch a missed activation. Raw batch entries use `kind` and `tick` and require all fields used by that kind. A semantic `tap` is a request and cannot be a raw event.

## Limits of this build

- Each input line is limited to 1 MiB, each history to 65,536 events, and each encoded case to 24 MiB. Save and reset before reaching the history limit. A saved case uses format 1 and game identity `targets-v1`.
- Recordings store concrete events, expectations, observed outcomes, state digests, and sparse checkpoints. The checksum detects accidental changes. Keep untrusted files and agents away from privileged paths. The local process has the caller's file permissions.
- Time is logical. The session can replay or replace local input offline. A live multiplayer branch requires a disposable server with restore support. This milestone has no network transport or player account access.
- This CLI exercises the sample's real control and command paths. Testing GPU output, physical inputs, and Fractara protocol behavior belongs to the following milestones.
