# Rooms for 2 to 16 players

A room is the part of an online game that runs on a server. You write its rules once, in Blood, as a `rooms.Room`. One command starts it with players that have no window, on a line as bad as you want, and says whether everybody saw what they were allowed to see. Its recording works with `./rend replay`, `inspect` and `fork`. To [try a change of rules](#try-a-change-of-rules) you can play many matches with the bots alone.

```sh
./rend room tests/games/orchard --delay 150 --loss 5
```

Players join from a browser, from the Mac app of the same game or without a window. Phones, accounts and a public server are later steps. [Orchard](../tests/games/orchard) and [Arena](../tests/games/arena/room), whose window is in [`tests/games/ring`](../tests/games/ring), are tests of this package and no games to play. [Vigil](vigil.md) is one, for up to sixteen people against waves of foes.

A game without the word `room` in its `export.json` does not contain any of this. Rend does not look into the folder `room` when it builds one.

## Write a room

A room is a package in the folder `room` of a game. It has three parts.

**The rules** are one flat struct and what happens to it in a tick:

```blood
@derive(Copy) @repr(C)
pub struct Pond { pub tick: u32 = 0, pub ducks: [Duck; 8] = [Duck {}; 8] }

impl rooms.Room for Pond {
    fn open(seed: u64) -> Self { Pond {} }

    fn step(mut z: Self, seats: [rooms.Seat], mail: [rooms.Letter], mut store: rooms.Store) {
        z.tick += 1
        for i in 0..seats.len() { if seats[i].taken { z.ducks[i].x += seats[i].hold.x.to_i32() } }
        for l in mail {
            // Somebody asks for something. They may ask for anything, so the rules decide.
            if l.read<Quack>() is .Some(_) { z.ducks[l.from].quacks += 1 }
        }
    }

    fn view(z: Self, seat: u64, mut out: rooms.View) {
        // Everything that this seat may know, anew in every tick. Nothing else ever leaves the server.
        for i in 0..8u64 { if near(z, seat, i) { out.show(Swimmer { seat: i.to_u32(), x: z.ducks[i].x.to_u32() }) } }
    }
}
```

- `step` gets every seat with what its player holds, and the mail: first what the store answered, then what the players asked for. It must not look at a clock, a network or a file. Whole numbers only.
- `view` is asked for every seat after every tick. You never think about what a player already has. Rend compares and sends what is new.
- `store.ask(Buy { … })` wants something that outlasts the match. The answer comes as a letter some ticks later. Until a game has a database, a `rooms.Shop` stands in for it.
- `hears` says who can read what somebody writes. The text never comes near the state or a recording.
- `over` ends the match.

**The records** stand in `room/room.json`. From this Rend writes a struct for each and checks every number against its limits, in both directions:

```json
{
  "title": "Pond", "version": 1, "room": "Pond", "bot": "Paddler", "shop": "Till",
  "seats": 8, "ticks": 60, "back": 150, "asked": 20, "keys": ["dive"],
  "shows": { "Swimmer": { "as": "newest", "key": 1, "fields": { "seat": [0, 7], "x": [0, 9000] } } },
  "asks": { "Quack": { "loud": [0, 1] } },
  "orders": { "Bake": { "who": [0, 4294967294], "slices": [1, 5] } },
  "answers": { "Bread": { "slices": [0, 99] } }
}
```

| `as` | For | How it travels |
| --- | --- | --- |
| `newest` | where things are | in every tick. A lost one is never sent again, because the next one replaces it |
| `kept` | what stays true until it changes | only the changes. Each arrives |
| `once` | what happens in one tick | each arrives, exactly once and in order |

`"decoration": true` marks what a busy room leaves out first. `key` is how many of the first fields tell two records of a kind apart. `back` is how many milliseconds a shot may look back, `asked` how much a player may ask for in a second and `body` how wide a player is, for the command's judgement. Two sides whose `version` or records differ do not talk to each other.

**The bot** plays without a window: it looks at what a player sees and says what they hold and ask for. Its `stand` says where the player's own body will be, once the room has played what they hold now. Use the same function as the rules, so that both agree to the last bit.

Everything that a seat may see where things are has to fit into one packet of 1,100 bytes. If it does not, records shown with `out.far` take turns and are up to a second old.

## Join it from a window

A game with a window plays in a room like this. Its `export.json` says where the room is:

```json
"room": "room"
```

The folder is called `room` and is relative to the game, so two games can share one with `"room": "../pond/room"`. The game's `package.blood` names three packages: `rend`, `rooms` and the room itself with `Dep { name: "pond", source: .Path { path: "room" } }`. Two words in `room.json` say what a window has to know: which record is the player's own body, and which of its numbers move.

```json
"me": "Swimmer",
"shows": { "Swimmer": { "as": "newest", "key": 1, "smooth": ["x"], "fields": { "seat": [0, 7], "x": [0, 9000] } } }
```

The room's package says once how a body moves, and its `step` uses the same function:

```blood
impl rooms.Moves for Swimmer {
    fn steer(s: Self, hold: rooms.Hold) -> Self { Swimmer { x: s.x + …, ..s } }
}
```

From this Rend writes `pond.Window`. Its own words, such as `state`, `seat`, `join`, `own` and `step`, cannot be names of records. It is a part of the game's world, so everything in it is recorded and can be inspected:

```blood
@derive(Copy) @repr(C)
pub struct World { pub room: pond.Window = pond.Window.new() }

impl rend.play.Game for World {
    fn receive(mut w: Self, kind: u32, words: [u32]) { w.room.receive(kind, words) }
    fn send(w: Self, mut words: [u32]) -> u32 { w.room.send(mut words) }

    fn step(mut w: Self, input: rend.play.Input) {
        if w.room.state != rooms.PLAYING && input.keys & GO != 0 { w.room.join() }
        w.room.step(rooms.Hold { x: … })
        if input.keys & HORN != 0 { let _ = w.room.ask(pond.Quack { loud: 1 }) }
    }

    fn draw(w: Self, before: Self, blend: u32, mut c: rend.Canvas) {
        for seat in 0..8u64 {
            let now = w.room.swimmer(seat) ?? continue
            let was = before.room.swimmer(seat) ?? now
            … rend.between(was.x, now.x, blend) …
        }
    }
}
```

`step` is all there is to it. Call it once in every step with what the player holds. The own body moves at once. If the room had it elsewhere, the difference goes away over the next pictures. Everybody else is where they were a moment ago, always between two places that really were, so nobody jumps when a packet is lost.

| Call | What it gives |
| --- | --- |
| `room.state` | what a title screen shows, see below |
| `room.seat`, `room.tick` | the own seat, and the tick that the player steers now |
| `room.swimmer(slot)` | one record as this step draws it, or `.None`. There is a function for each record of `shows`, with its name in lowercase. A record that stays and has no key, such as a purse, needs no slot: `room.purse()` |
| `room.phase()` | how much of that tick is over, in 65536ths. Something that moves by a formula is between `tick - 1` and `tick` |
| `room.own()` | the own body exactly as the rules will have it in `room.tick`, without smoothing |
| `room.then_swimmer(slot)` | where the room will see it when it judges what is asked for in this step |
| `room.ask(…)` | asks for something, after `step`. It arrives once, or the room is gone. False if nobody can be asked now, or if this step asked for too much already |
| `room.join()`, `room.leave()` | takes a seat, and gives it back at once |

The slot is the number of the key, such as the seat. If a key has more than 64 values, the record needs `"most": 4`, which is how many a player sees at once, 64 at most. Then the slot is one of those four for as long as the record is there. If another record takes a slot over, the slot is empty for one step, so that nothing is drawn on its way from one to the other. What happens once stands in slots from 0 on and only in the step in which it arrived, eight at most unless `most` says otherwise.

| `room.state` | What it means | What helps |
| --- | --- | --- |
| `rooms.OUT` | not in a room | `join()` |
| `rooms.CONNECTING` | on the way in | |
| `rooms.PLAYING` | in the room | |
| `rooms.AWAY` | the line is down. The seat stays, and Rend goes on calling. The last picture stays too | |
| `rooms.FULL` | no seat is free, or the room is too busy | `join()` later |
| `rooms.OVER` | the match has ended | `join()` for another |
| `rooms.GONE` | the server has not answered for 15 seconds. Rend goes on calling, less often | |
| `rooms.TAKEN` | the same player went on in another window | `join()` takes the seat back |
| `rooms.OLD` | this page and the room are different versions | loading the page again |

**How fresh is movement?** The window draws the other players one tick behind the fastest pictures it has received. When pictures regularly arrive later, it waits for that longer interval instead. At 60 ticks a second, a measured 40 ms of jitter therefore costs 40 ms of buffering in total.

The window interpolates between consecutive pictures. If a tick went missing or either picture carries a position from an older tick, a straight line could cut across a corner. The window draws and aims at the nearer of the two pictures instead. That can repeat a frame. Without a later picture it holds the last position the room actually sent, so a long stall can still leave that position visibly stale. Recordings keep the choice made at the time.

For your own movement, each packet carries up to eight ticks of input. After a long pause, the window keeps earlier input the room may still be processing. It sends the full history and uses the fastest measured trip to estimate which ticks can still receive the new input. Across a gap it follows the room’s rule of continuing the previous input for up to 200 ms and then letting go. If an idle window released the controls sooner, prediction stops the hold at that first release, even if no game step ran at the time. The window records the expiry in its message to the world. Older recordings keep their original behavior of clearing the input history at a gap.

The [Pond window test](../packages/rooms/src/window_tests.blood) checks all 3,600 positions drawn for three other players over 20 seconds, with a 75 ms delay each way, up to 50 ms extra delay per trip and 5% packet loss. It checks the drawn coordinates against the room’s path and requires p99 age at most 150 ms. A real browser adds scheduling and rendering delays. Run `./rend blood run net_browser.main -- room` for the separate 16-seat Orchard check.

**A shot is judged by what the player saw.** `ask` tells the room which picture that was, and the room looks back to it, as far as `back` allows. For somebody 150 ms away that is 230 to 300 ms: the way there and back, two ticks to spare, and the moment until the next picture. In Orchard, which has `"back": 300`, the room refused none of the 4,510 hits that the pictures showed at 2% loss. With 150 it refused 280 of 4,501. Only players who are that far away use so much of it. The price is that somebody can be hit that long after they went out of sight. Decide a hit for the picture with `own()`, `then_…` and the same function as the rules, and it is what the room will say.

**What `view` hides needs two more lines in the rules**, or a player sees hits that never come true. A shot passes over whoever was hidden from the shooter in that picture, because the shooter's own picture could not know that somebody was in the way. And whoever shot hears of the hit, even if the other one is hidden by then. Orchard's `hidden` does both for the high grass. Without it 38 of 4,470 hits were never confirmed.

**What it adds to a page** is about 28 KB with Brotli: 27 for the player's side in the module and 1.5 for the script that opens the line. The plan allowed 10 and that is missed. A game without a room does not change by a byte. The 27 are:

| KB | Part |
| ---: | --- |
| 8.8 | coming in and back, giving up UDP, steering ahead of the room, reading what it says |
| 5.6 | packing, unpacking and checking pictures and changes, and merging a picture of which some was left out |
| 3.6 | choosing the moment to draw, telling the world everything anew, staying a minute while nobody looks |
| 2.7 | the door, and the calls between the page and the module |
| 2.5 | the line: messages on streams, in datagrams and over a WebSocket |
| 1.3 | numbered lanes, repeating what may have got lost, the clock |
| 1.3 | keeping all of this between two calls, which Blood does |
| 1.2 | the records of the game, with their limits |

Nothing in there belongs only to a server, a bot or a test. The game's own half, which moves everybody between two pictures, is another 5.4 KB in its world.

**What it adds to a Mac app** is 273 KB in Orchard, 484 instead of 211, or 145 KB in a packed download. The plan allowed 64 KiB, so this is missed by far. No library is in there. QUIC, the WebSocket and the encryption belong to the system. The 273 are:

| KB | Part |
| ---: | --- |
| 121 | Blood's own: 54 for memory, 40 for checks and a profiler that every program with memory carries, 27 for reading text |
| 62 | the player's side: the door, the session, steering ahead of the room, packing and checking pictures |
| 26 | the lines of the source that a program names when it stops |
| 21 | the calls over QUIC and the WebSocket, and their place in the window |
| 17 | names, tables and text |
| 15 | messages from outside, and the recording in pieces |
| 8 | the game's own half, which moves everybody between two pictures |

About 70 of the 121 are there in every game whose rules ask Blood for memory. Orchard without its room does not. Beside a game with messages, pieces and memory the room adds 156 KB. A game without a room does not change by a byte.

**A window that nobody sees**, such as a page in the background or a hidden app, draws nothing, but its player stays in the room for a minute and stands still. After that the line is closed, and the seat is free 20 seconds later. Whoever comes back goes on where they were, or joins anew.

**The recording is the player's own.** `./rend replay`, `inspect` and `fork` play it without a server, because everything that the room said came through `receive`. It comes [in pieces](pixel-tape.md#recordings-in-pieces) of a minute, and the page and the Mac app keep those of the last hour. `"tape": { "pieces": 30 }` changes how long one is. What players write to each other does not reach a window yet, because it would end up in there.

### Join it from the Mac app

The Mac app of the same game joins the same rooms. There is nothing to add to the game. `./rend export GAME --target macos` reads the same `"room"`, and the same `World` plays in both. The app has to be told which door to knock at:

```sh
open "Orchard Test.app" --args --room https://play.example/room
```

Without an address it plays like any other game, and nobody answers its `join()`. The door answers it like a page, with one word more: `quic play.example:4433` is the way over QUIC of the Mac's own system, which it tries first.

- **What travels is always encrypted.** The ticket and what opens the seat again are secrets, so the app asks for them only over `https`, and calls a WebSocket only over `wss`. Both are allowed without encryption on this computer alone, at `127.0.0.1`, `[::1]` and `localhost`.
- **The question about the local network** comes from macOS when a game looks for a computer in the same network. Only an app with a room has the sentence for it. It asks for nothing else.
- **A hidden app** is not put to sleep by macOS during the minute in which its player stays in the room. After that it lets go of the line and may sleep.

### Play with friends on this computer

```sh
./rend dev GAME --players 4 --delay 150 --loss 2
```

This starts the room and opens four windows in a browser of its own, side by side. The page of player 3 is at `/3/`, and whoever loads it again has the same seat. `--no-open` only prints the addresses. When the command ends, everything that it started ends too.

**Play with bots.** One window and seven bots make eight players. Windows and bots together must fit in the room. The bots wait until the first person joins, then each asks for a ticket and connects over the same kind of WebSocket as the window, with the same delay, unevenness and loss. They play the bot named in `room.json`. They run in the room's process, so even fifteen of them need no extra programs.

```sh
./rend dev tests/games/orchard --players 1 --bots 7
```

**Take a seat in a recording.** First play a match without windows. Then take over seat 3 just after tick 600.

```sh
./rend room tests/games/orchard --players 8 --seconds 30 --save .rend/orchard.rpc
./rend dev tests/games/orchard --from .rend/orchard.rpc --at 600 --seat 3 --players 1 --bots 7
```

Seats count from 0. The first window gets the seat you choose, or the first one that was taken. The other windows and then the bots get the remaining taken seats in order. There must be enough of them at that tick. Everyone keeps the same `who`, `life` and belongings. What they held down is released. A seat nobody comes for is free after 20 seconds of play.

The preview keeps a private copy of the recording. `rooms.Host.resumed` plays up to the chosen tick, checks the state and orders as it goes and rebuilds the shop from the orders in this recording. Answers still on their way reach the room in the first new tick. A new recording begins there. If an edit can no longer play the recorded part, the preview says where it stopped.

**Try again.** In a second terminal run `./rend live tests/games/orchard again`. Everyone can join again in the same windows. In Orchard, press Space. A match from a recording starts at the same moment after this command, an edit or the end of a match.

- **The Mac app beside them.** With `--target both` the last player gets the Mac app of the game and the others their pages, so both play in one room. With `--target macos --players 1` the app plays alone. It takes the WebSocket here as the pages do.
- **A bad line.** `--delay` is there and back in milliseconds, `--uneven` how much longer a message may take, and `--loss` how many packets in a hundred get lost, the same for all windows. Pages on this computer use a WebSocket, which sends a lost packet again and lets everything behind it wait. That is what `--loss` imitates here. `./rend room GAME --lab` really loses packets, also without a WebSocket.
- **An edit** of the rules or of the window builds both again, opens a new room and loads the pages again. The app closes, and the next one opens in the same place without taking the keyboard from you. A program that does not build changes nothing.
- **When a match ends**, the next room waits for its first player.
- **Recordings** of the rooms stay in `.rend/pixels/rooms/ROOM/played/`, the last eight of them. The command says which one to replay.

A page asks for its place with `POST room`, relative to its own address. That is the door of the room, and it answers with one word and its meaning in each line:

```
ticket 5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e5e
socket wss://play.example/room
session https://play.example:4433/room
hash 07…07
```

`ticket` opens one seat, once, within half a minute. `socket` is the WebSocket and always there. `session` is WebTransport, which a page tries first. Each `hash` is the SHA-256 of a certificate that no authority has signed. Whoever runs a server of their own decides there who gets a ticket.

### Play with friends over the internet

One command packs the room, its page and everything around them. Unpacked on a rented computer, it is a private address that your friends open in a browser.

```sh
./rend room vigil --pack .rend/vigil.tar --cpu arm64
```

**What to rent.** One virtual server with Ubuntu 26.04, 2 cores, 2 GB of memory or more and a public IPv4 address, near the people who play. Every 1,000 km add about 10 to 15 ms there and back. It should do nothing else, because the setup takes over its firewall and its web server. `--cpu` has to be its processor, `x86-64` or `arm64`. Docker makes the package and can only do so for a processor whose programs it can run.

**Before the setup.** Put your SSH key on the server when you order it. Give it a name with an A record, such as `play.example.com`, and no AAAA record, since the room does not listen on IPv6. At Cloudflare choose "DNS only", because the game goes past a proxy. If the provider has a firewall of its own, let in TCP 80 and 443, UDP 443 and the port of SSH, which is normally TCP 22. Set an alert for the costs, and find out how to open the provider's own console, which still works when SSH does not.

**Set it up.** The command prints this line with your file. Put in the address of the server and your name for it. Running it accepts the terms of Let's Encrypt, which signs the certificate.

```sh
ssh root@ADDRESS 'rm -rf rend-room && mkdir rend-room && tar x -C rend-room && rend-room/setup play.example.com' < .rend/vigil.tar
```

Do the same for a new version. Invitations, people and recordings stay, and the match that is being played ends. If the new version does not answer within half a minute, or something else goes wrong on the way, the one from before comes back by itself and the command says so. If the first setup fails, nothing is open yet, and the same line goes on from there once the reason is gone.

The setup changes these things on the server. SSH takes keys only from then on, if you came in with a key. Otherwise it says that passwords still work. If you ever lock yourself out, delete `/etc/ssh/sshd_config.d/10-rend-room.conf` in the provider's console and run `systemctl restart ssh`. The firewall lets in SSH, the page and the game. Rules that were there before stay, and the setup lists them. The certificate renews itself, and `certbot renew --dry-run` on the server tries that without changing anything. With a certificate of your own (`setup NAME --certificate DIR`) renewing it is up to you.

**Invite people.** These run on the server as root.

```sh
rend-invite Ada Ben          # a link for each of them
rend-invite --shared 10      # one link for a group chat, which ten people can take
rend-invite --list           # who has a link and who plays
rend-invite --remove 3       # sends number 3 away, with everybody who came by that link
journalctl -u rend-room -f   # how it goes
```

| | |
| --- | --- |
| A link | works for 14 days. One for a person opens up to three browsers, because a link in a message often opens in a browser of its own first |
| Looking at it | does not use it up. The programs that preview links in a chat open them too. Only the button does |
| A person | stays known to their browser for 30 days after the last visit |
| Sent away | no new page and no new ticket. Whoever plays at that moment stays until the match ends |
| A match | ends 30 seconds after the last player left, and the next room is open about a second later |
| A recording | stays on the server for 7 days, in `/var/lib/rend-room/played`. All of them together get at most 2 GiB, and then the oldest go. `./rend replay` and `./rend inspect` read them, with the version of the game that made them |
| Updates of Ubuntu | come by themselves. If one needs it, the server starts again at 05:30 of its own clock |

**What stands where.** nginx ends the encryption for the page and for WebSockets. Behind it, a small Blood program in [`tools/room/gate`](../tools/room/gate) checks invitations, serves the page, asks the room for tickets and keeps one room running. WebTransport goes past nginx, straight to the room at UDP 443, with a new certificate for every match. Both programs run as a user of their own, who may open port 443 and keeps everything in one folder. The server stores links and cookies only as their SHA-256, and no password, key or connection to anything else of yours has to be on it.

**What it is not.** It is one room for people you know. There are no accounts. The server sees the addresses of its players as every server does. It writes down no visit, but the logs of Ubuntu name the address of whoever the firewall turned away, of SSH logins and of serious errors. A provider can stop a server that somebody floods, and nothing here prevents that. The phone and desktop apps do not join it yet.

## Try it

| Command | What it does |
| --- | --- |
| `./rend room GAME` | The whole match in one program, faster than a clock, with a network made of numbers. The same seed is the same match again |
| `./rend room GAME --matches 1000` | The rules and bots alone on all cores, with a summary of what happened |
| `./rend room GAME --sockets` | A server and players as processes of their own on this computer, over a WebSocket |
| `./rend room GAME --lab` | The same in a container that reaches no network, over QUIC. Linux itself delays and loses the packets there. Needs Docker |
| `./rend room GAME --lab --mac N` | The same, but N of the players run on this Mac and call over the QUIC of its own system |
| `./rend room GAME --test` | The tests in the folder `room` |

`--delay`, `--uneven`, `--loss` and `--cuts` make the line worse, and `--kill SECOND` ends the server without a word and starts it again. In the lab `--no-udp N` puts so many players into a network without UDP, `--deaf N` lets them send and hear nothing, `--nap SECOND` puts a player's computer to sleep for 15 seconds, and `--moves SECONDS` changes the address of every player on the Mac. `./rend room --help` has them all. The command fails if a limit was missed, and `--json` has every number.

After a match the command plays the recording again, asks `view` what each seat was allowed to see in every tick and compares that with what every player held then. It also opens every byte that was sent and looks for records that this seat must not have.

**How much was played?** The top-level `seconds` in JSON is still the request. Read `duration` to see what happened.

| Field | What it counts |
| --- | --- |
| `requestedSeconds`, `tickRate` | The request and the game's ticks per second |
| `activeTicks`, `activeSeconds` | Turns observed by the server, across all its lives. A killed server can lose its last notes |
| `recordedTicks`, `recordedSeconds` | Turns that replay verified. The hourly projection divides all bytes saved, including any broken tail, by this time |
| `wireNs`, `maxUpBytes`, `maxDownBytes` | Elapsed nanoseconds on the simulated line or from the live match start to server closure, including reconnects. Each bandwidth figure uses the busiest player's byte count in that direction over this interval |
| `stopReason`, `early` | `timeLimit`, `gameOver` or `interrupted`. If the rules end the game early or the line stops short, the command returns 1 and still writes the report and any requested recording |
| `fullyRecorded` | Replay covered at least the requested number of ticks. A restart or full-disk test can pass its recovery checks while this is false. See `lives` for the pieces left by each server |

For example, Orchard ends at 108,000 ticks at 60 ticks/s. Asking for 3,600 seconds still gives only 1,800 seconds of play. Its MB per hour is a projection. To claim an hour of recorded play, require `holds`, `duration.fullyRecorded` and at least 3,600 verified seconds.

**What "in time" means.** The delay is there and back. The age of a position is the time since the tick that it is from was played, counted for everybody in every picture. What the room had left out of a picture is older than the picture and counts as that old. All numbers are the worst 1% of all players together. "Everybody keeps moving" means that every body moved and nobody waited longer than a second for a newer picture.

## Try a change of rules

```sh
./rend room tests/games/orchard --matches 100 --players 1,4,16 --seconds 60 --seed 77
./rend room tests/games/orchard --matches 1 --players 4 --seconds 60 --seed 77 --save one.rpc
./rend inspect tests/games/orchard one.rpc --when 'people[0].basket changed'
```

The first command plays seeds 77 through 176 with one player, the same seeds with four and again with sixteen. Each match ends when the rules say so or after 60 seconds, whichever comes first. Without `--seconds` the limit is half an hour. Without `--players` every seat plays. Use `--jobs 1` for one worker. Each worker starts with fresh bots, room and shop for every seed.

Give the numbers you care about names in `room/room.json`. Each entry of `tells` is one field as `inspect` knows it, read after the last tick. Both settings are optional.

```json
{
  "glances": 6,
  "tells": { "basket": "people[0].basket", "hat": "people[0].hat", "refused": "refused" }
}
```

With `glances` of six a bot decides every sixth tick, ten times a second at 60 ticks per second. Between decisions it keeps holding what it held. Seat zero decides for turns divisible by six, seat one a tick later, and so on. This applies to bots with a network too. The default is every tick.

**How well they play.** Rules that only sure hands can win are hard for people. Let the bot play like several of them, and name these skills from the weakest to the best.

```json
{ "skills": ["new", "fair", "good"] }
```

```blood
impl rooms.Bot for Keeper {
    fn sit(seed: u64) -> Self { ... }
    fn trained(seed: u64, skill: u32) -> Self { Keeper { skill, ..Keeper.sit(seed) } }
```

`--skill new,good` plays the same seeds once with each, beside every player count, and `skill` counts from zero in the order of the list. Without `--skill` the bots come from `sit`, where the seed may decide. What makes a bot weak is up to you. A slow eye, an unsteady hand and an idea that stays for too long say more about people than a slower walk.

**What the bots see.** Each seat gets only its own `view`. The bots start seated and the line is steady. A decision steers the first tick after a round trip plus two ticks to spare. At 60 ticks per second, `--delay 150` puts the picture twelve ticks behind the turn. The bot knows what it held in between, and wishes look back at most as far as `back` allows. The shop answers after 40 ms. There is no time spent joining or measuring the way, no chat, packet loss, bandwidth limit or judgement of pictures. Use the ordinary single match to test the network.

**How to read it.** Each column gives duration in seconds and each number's mean, least, 10th percentile, median, 90th percentile and most. Percentiles interpolate between neighbours. If all values are zero or one, the share is the percentage of ones. The first seed at each extreme lets you play that match again. Use the same player count, skill, delay and time limit with `--matches 1 --seed N --save FILE`. Only that command records a batch match.

`--json` gives one summary per player count and skill in `groups` and one entry per match in `rows`, in player-count order, then skill, then seed. Each row has `players`, `skill` if you chose some, `seed`, `ticks`, `seconds`, `over` (whether the rules ended it) and `tells`. Rates count the time spent playing on all workers together, excluding the build and the report. `timesRealTime` divides the seconds played by the seconds taken.

## What it costs

16 players in Orchard for ten minutes at 150 ms and 5% loss, in the lab on an Apple silicon Mac, December 2026:

| | Measured | Limit |
| --- | --- | --- |
| Longest that anybody waited for a newer picture | 333 ms | 1 s |
| Age of the positions, worst 1% | 108 ms | 150 ms |
| Own position off, worst 1% | 0.003 bodies | 0.5 |
| Time for a tick, slowest 1% | 0.6 ms | 5 ms |
| To the player who gets the most | 13.9 KiB/s | 32 |
| From the player who sends the most | 6.5 KiB/s | 10 |
| Recording of an hour, with aiming | 1.92 MB | 2 |
| Pictures compared with `view`, and different | 545,734 and 0 | 0 different |
| Records found in the bytes, and forbidden | 8,443,661 and 0 | 0 forbidden |

Linux lost 5.02% of 1.5 million packets. Whoever came near was in a picture after 81 ms, in the worst 1% after 107 ms. In 0.4% of all pictures the decoration was left out, because a line was slow at that moment.

Three windows in one such room at the same time, with programs in the other 13 seats and a lossy line for each:

| | Limit | Chromium | Firefox | Mac app |
| --- | --- | --- | --- | --- |
| Longest wait for a newer picture | 1 s | 175 ms | 158 ms | 154 ms |
| Age of the positions as drawn, worst 1% | 150 ms | 127 ms | 115 ms | 120 ms |
| Own position off, worst 1% | 0.5 bodies | 0.00 | 0.00 | 0.00 |
| Largest correction of the own body in one picture | 1 body | 0.40 | 0.00 | 0.21 |
| Pictures compared with `view`, and different | 0 different | 36,185 and 0 | 35,284 and 0 | 72,249 and 0 |
| The network's share of a picture, slowest 1% | 2 ms | 0.12 ms | 0.18 ms | 0.05 ms |
| Back in the picture after half a minute hidden | 1 s | 0.09 s | 0.08 s | 0.09 s |

[The lab](../benchmarks/net/browser/README.md#a-whole-game-in-a-full-room) has the rest, also what was missed.

A match like the first one with all 16 players on the Mac itself, as programs over the QUIC of its own system: 159 ms, 107 ms and 0.000 bodies, 12.9 KiB/s to a player and 9.7 from one, 545,858 pictures compared, none different and nothing forbidden.

- **The recording has almost no room to spare.** Most of it is the stick, and the bot's thumb trembles. A game with more to aim costs more.
- **A room with 20 ticks a second misses the age** at 150 ms and 5% loss. Arena has 166 ms there, because every lost packet costs 50 ms more.
- **A WebSocket misses it too.** TCP holds everything back behind a loss: 493 ms, and the own body was off by 2.5 bodies. It is the way out where UDP does not get through, and it is no equal.
- **Without any delay a player sends up to 10.2 KiB/s**, because QUIC then confirms almost every packet by itself. From 20 ms on it is 7.2 or less. A Mac sends about 9 at every delay and up to 9.7 at 5% loss, which is close to the limit of 10.
- **Without UDP a player is on the WebSocket after 3.4 seconds.** Everybody first calls over UDP for 2.2 seconds and once more for 0.8. If the first packet of the WebSocket gets lost, it takes a second longer. At 5% loss one of 192 needed longer than the five seconds that are allowed, 5.8. In memory it is 1 of 40, and 1 of 15 if the WebSocket is encrypted, because that takes two more ways there and back.
- **One of 100 to 200 players whose UDP works ends on a WebSocket** at 5% loss, because both calls lost something. They stay there for the whole match. Giving UDP up sooner sends more players there, and later lets more of the others wait for longer than five seconds. [The counts](../packages/rooms/src/joins_tests.blood) are of thousands of players in memory.
- **If UDP goes silent during play**, the page and the native bot can start a WebSocket while the original line still owns the seat. The [recovery check](#when-udp-stops-during-play) measures the time between complete pictures.
- **A computer that slept for 15 seconds** has the room back in the picture 0.3 to 0.8 seconds after it woke. One that gets another address keeps its line and misses the age for a moment: 244 ms, with a new address every 8 seconds.

### When UDP stops during play

After 800 ms without movement from the room, an established player tries one spare WebSocket. The original line keeps playing. A new movement on that line cancels the spare. Only after 1,600 ms of silence can an open spare take over. Only then does it send the token and receipt numbers for the same seat. If it fails, the usual two-second timeout and reconnect rules still apply. The first call into a room is unchanged.

This is in the [simulator](../packages/rooms/src/fallback.blood), the [WebTransport page](../packages/rooms/page/src/page.blood) and the [native bot](../tools/room/live/src/player.blood). The separate Mac app with a window still reconnects in sequence. A player that does switch stays on the WebSocket for the session. A longer interruption can still send a player there even when UDP will come back.

In [100 seeded Pond matches](../packages/rooms/src/fallback_tests.blood), the gap from the last complete UDP picture to the first complete WebSocket picture fell from 6,083 to **1,959 ms at p95**. The goal is 2,000 ms. Two took longer, the worst 2,142 ms. With 75 ms each way and 5% loss, each player kept the seat and a purchase settled once, whether sent just before the cut or still waiting to go out. In 700 controls nobody switched after no cut or after 500, 1,000 or 1,500 ms without UDP or without any traffic. This simulator repeats a lost handshake packet faster than a real computer may.

```sh
./rend blood test packages/rooms -k 'fallback:'
./rend room tests/games/orchard --lab --players 2 --seconds 12 --no-udp 1 --since 4 --delay 150 --loss 5 --json
```

The second command needs Docker. `way.fallbackPictureGapsMs` gives the first such gap for each bot in player order. A `null` means there was no pair of complete pictures in the same session. Expect one number and one `null` here. Count a missing return for a player that lost UDP as a failure. The room’s `holds` result does not check this gap. `overWebSocketAfterMs` measures the longest time until a player started using the WebSocket, from the scheduled cut or the first dial. A spare can open earlier and wait for UDP to recover. Use the two complete pictures to measure what a player waited. One lab match cannot establish a live p95.

## Keep a room fast

The rules are rarely what takes the time. A tick of Orchard's rules with 16 players takes 0.13 µs on an M5 Pro. The rest of that tick, in which 16 views are sent, read and answered by bots, takes 33 µs, and judging it afterwards 19. So look at `view` first.

- **Show the kinds in the order of `room.json` and the keys upwards.** Then the records stay where `view` put them. Otherwise Rend sorts them, for every seat in every tick.
- **Let seats see the same where the game allows it.** The room keeps up to four different views of a tick, and every other seat with the same view reuses its records and packed bytes. With 150 records, 16 moving players and one view for all 16 seats, a tick takes 82 µs to play and 30 to judge. Before Rend did this and what the other points here describe, it took 373 and 334.
- **Keep the limits in `room.json` tight** and use `kept` for what changes rarely. Everything that is `newest` is packed anew in every tick, `kept` only when it changed.
- **A bot can look without making a list.** `seen.each<Tree>` visits every record of a kind and `seen.find<Tree>` stops at the first that fits. `seen.all<Tree>` makes a new list each time.

`./rend blood run rooms_bench.main --release` measures each part of a tick with Orchard and with such a crowd. Add `-- orchard` or `-- horde` for one of them. These are medians of four runs, taken in turn with the older version on a busy Mac.

## Recordings

```sh
./rend room GAME --seconds 130 --save match.rpc
./rend replay GAME match.rpc
./rend inspect GAME match.rpc --when 'people[0].hat changed'
./rend fork GAME match.rpc --at 4000 --seat 1 --stick 127,0 --ticks 60 --save other.rpc
```

- **It holds what `step` was given and nothing else**: what every seat held, what they asked for, what the store was asked and what it answered. Chat is not in it.
- **It comes in pieces of a minute.** Each begins with the whole state and can be played without the ones before it. A piece is written when it is complete, so a server that dies loses the one under way.
- **A replay asks first and compares.** What the rules want from the store has to be what they wanted then, with the same content and in the same order, before they get the recorded answer. If a purchase went to somebody else, the replay stops there, although the number of purchases is the same.
- **The state is compared every second**, and at the joint between two pieces to the last bit.
- **A fork** plays on with other input for one player. Everybody else goes on as they did. From the first purchase that differs, the game's own `Shop` answers, and it knows only this match. What was asked before still gets the recorded answer.
- **A full disk ends the recording and never the match.**

The simulator checks each finished piece before dropping its packets. It keeps three seconds of expected pictures after a piece, along with unresolved predictions and arrivals. When an older picture or prediction comes in, the judge replays its checkpoint and the preceding one to recover the exact view. The report counts identical position errors and arrival delays together without rounding them, just as it counts the whole milliseconds of its simulated clock. The recording, decoded pieces, tick times, orders and distinct measured values still take space. This bounds the history of pictures, not the total memory of an arbitrarily long recording.

A recording is only as trustworthy as whoever gave it to you. It is read within its bounds, but a made-up one can hold a state that no match could reach.

### Watch from one seat

```sh
./rend room GAME --watch match.rpc --seat 1 --save night.tape
./rend inspect GAME night.tape --at 120
./rend room GAME --watch match.rpc --sheet match.png
./rend room GAME --watch match.rpc --sheet finish.mp4 --at 600-780
```

Name the game with the window. For Arena that is `tests/games/ring`. The first policy joins, then the window sees what the rules showed that seat, even while it was empty. Nothing comes late. The last picture stays for a second.

Seats start at 0. Without `--save` the recording goes beside the match, as `match.rpc.seat-0.orc` for Orchard. With [pictures](pixels.md#see-a-whole-run-at-once) it stays only if you ask to save it. Use `--frame` or `--sheet` as with replay. Count inputs of the window at 60 a second, including the steps it took to join (`joined` in the report).

## Who gets in

The room never sees a password. Whoever knows the players, such as a login service, asks the room for a ticket and hands it to the player. On [a server for friends](#play-with-friends-over-the-internet) that is the program with the invitations.

| | |
| --- | --- |
| A ticket | 128 random bits from the system, for one entry within 30 seconds |
| A token | what the player gets for it. It lasts ten minutes and is replaced while they play. The old one then opens nothing |
| A seat | waits 20 seconds for a player whose line is down. A line counts as down after ten seconds without a word |
| A second connection | takes over. From that moment the older one has no say, and it does not fight back |
| One address | 16 lines at once and 32 knocks, two more in every second. A school shares one address |
| A flood | more than `asked` wishes in a second over a while end the line. So does anything that no player sends |

### Three doors into one room

| Who comes | How | Where |
| --- | --- | --- |
| A program or an app | QUIC, as `rend-room` | the first UDP port |
| A browser | WebTransport over HTTP/3, drafts 02 and 07 | a UDP port of its own |
| Everybody where UDP does not get through | a WebSocket | a TCP port |

They play in the same room and see the same. The two UDP ports are needed because Blood's HTTP/3 takes nobody who speaks anything else. The server writes the browsers' port into `session` in the folder of the match and the SHA-256 of its certificate into `hash`. An invitation has both.

A browser gets in only at the path of the room, with one session in each connection, 16 streams at most and no message over 4 KiB. Whoever sends more, asks again and again or opens a connection without a session is cut off, and everybody else plays on. A page says goodbye in a message of its own and lets the room hang up. Without that, a browser that ends its connection right after its last word can take that word along.

Whoever steals a ticket before its owner uses it gets in instead of them. So hand it out over an encrypted way only.

**A room that is late sheds, in this order:** the decoration, then movement in the distance three times out of four, then it takes nobody else. An answer is never left out. A single player on a slow line gets less without anybody else noticing. After three seconds without trouble one step comes back.

**QUIC drops the oldest event when 65,536 are waiting.** Nobody would know whose word it was. If that many ever come at once, all QUIC lines end, the players call again and their sessions repeat what is missing. In every match so far there were at most eighteen.

## When the server dies

This is a decision, and somebody who wants another one should know what it is.

- **The match ends.** What was only in memory is gone: places, apples in the hand, the score. The recording keeps every complete piece.
- **What the store confirmed stays.** An order is written down before anybody hears an answer.
- **The players come back into a new room** with a new ticket. They are told that the old one does not know them any more.
- **Nothing is asked twice.** What a player had asked for and heard nothing about is not sent again into the new room, because it may have been done already. The player's side counts these, and the game looks up what is true now.

A room could go on from its last complete piece instead. Then up to a minute would be played again without the players, and what they bought in that minute would be paid for and gone. Losing the match is easier to explain.

## Before this meets the internet

- **WebSockets are not encrypted here.** Blood's own cryptography is not audited, so it encrypts nothing that a player uses. Something with OpenSSL has to stand in front of the WebSocket port and end the encryption there. It hides the players' addresses, so the limits for an address need the one that it passes on. `Lines.behind` names the header for it, and a caller without one or with two gets nothing. Nobody else may reach that port. `./rend room GAME --pack` sets this up with nginx. QUIC is encrypted by OpenSSL and ngtcp2 already.
- **A player on a Mac encrypts a WebSocket whenever the system has to trust the server**, so it reaches nothing until something with OpenSSL stands there. Only the lab, which names the certificate that it expects, does without.
- **The lab hands out tickets to whoever has the key of the match.** That stands in for a login service. A public server must not have such a door, and the one from `--pack` keeps it on its own computer, behind a key that only its program can read.
- **The stand-in for the store survives the death of its process** and not a power cut.
- **`quic` has no address check before a handshake**, so a forged address costs the server some work. Enough of them take the places for WebTransport, and then browsers come in over a WebSocket.

## How it is kept

`packages/rooms` has the contract, the server's side, the player's side and the recordings, without a socket or a clock, so a test plays a bad hour in a moment. `platform/net` has the sockets and knows no room, and `platform/net/hall` the sessions of browsers, with a [patch for `http.h3`](../platform/net/hall/upstream.md). A [patch for `quic`](../platform/net/upstream.md) lets a server wait on everything at once and sends to all players in one call. Only a staged copy gets either. `tools/room` puts them together for the command. A build without ngtcp2 leaves QUIC out, as a server on a Mac does. Players on a Mac have `platform/net/apple`, which calls over Apple's Network framework, QUIC and WebSocket alike. An app carries no library for it, and the system keeps the encryption up to date. The part for the network adds 60 KB to a program, 30 KB of them after packing.

```sh
./rend blood test packages/rooms packages/net
./tools/checks/run rooms            # takes out each safeguard and has a test notice
./tools/checks/run rooms --live     # the same with a server that dies
./tools/checks/run rooms --lab      # the same with a full disk, a flood of QUIC and the browsers' door, in Docker
./tools/checks/run rooms --preview  # the same with the room beside ./rend dev GAME --players N
./tools/checks/run rooms --mac      # the same with the calls of a Mac, whose server is in Docker
./tools/checks/run rooms --app      # the same with the Mac app of a room, which plays without a person
./tools/checks/run gate             # the same with the program in front of a public room
./tools/checks/run gate --server    # the same with the setup of its server, on computers that are containers, in Docker
BLOOD_TEST_TIMEOUT_MS=600000 ./rend blood test tests/commands -k "room:" --engine native
```
