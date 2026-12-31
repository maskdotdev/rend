# Rooms for 2 to 16 players

A room is the part of an online game that runs on a server. You write its rules once, in Blood, as a `rooms.Room`. One command starts it with players that have no window, on a line as bad as you want, and says whether everybody saw what they were allowed to see. Every match leaves a recording that `./rend replay`, `inspect` and `fork` understand.

```sh
./rend room tests/games/orchard --delay 150 --loss 5
```

So far there are players without a window only. Players in a browser and on the Mac, accounts and a public server are later steps. [Orchard](../tests/games/orchard/room) and [Arena](../tests/games/arena/room) are tests of this package and no games to play.

A game without a room does not contain any of this. Rend never looks into the folder `room` when it builds one.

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

## Try it

| Command | What it does |
| --- | --- |
| `./rend room GAME` | The whole match in one program, faster than a clock, with a network made of numbers. The same seed is the same match again |
| `./rend room GAME --sockets` | A server and players as processes of their own on this computer, over a WebSocket |
| `./rend room GAME --lab` | The same in a container that reaches no network, over QUIC. Linux itself delays and loses the packets there. Needs Docker |
| `./rend room GAME --lab --mac N` | The same, but N of the players run on this Mac and call over the QUIC of its own system |
| `./rend room GAME --test` | The tests in the folder `room` |

`--delay`, `--uneven`, `--loss` and `--cuts` make the line worse, and `--kill SECOND` ends the server without a word and starts it again. In the lab `--no-udp N` puts so many players into a network without UDP, `--deaf N` lets them send and hear nothing, `--nap SECOND` puts a player's computer to sleep for 15 seconds, and `--moves SECONDS` changes the address of every player on the Mac. `./rend room --help` has them all. The command fails if a limit was missed, and `--json` has every number.

After a match the command plays the recording again, asks `view` what each seat was allowed to see in every tick and compares that with what every player held then. It also opens every byte that was sent and looks for records that this seat must not have.

**What "in time" means.** The delay is there and back. The age of a position is the time since the tick that it is from was played, counted for everybody in every picture. What the room had left out of a picture is older than the picture and counts as that old. All numbers are the worst 1% of all players together. "Everybody keeps moving" means that every body moved and nobody waited longer than a second for a newer picture.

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

The same with all 16 players on the Mac itself, over the QUIC of its own system: 159 ms, 107 ms and 0.000 bodies, 12.9 KiB/s to a player and 9.7 from one, 545,858 pictures compared, none different and nothing forbidden.

- **The recording has almost no room to spare.** Most of it is the stick, and the bot's thumb trembles. A game with more to aim costs more.
- **A room with 20 ticks a second misses the age** at 150 ms and 5% loss. Arena has 166 ms there, because every lost packet costs 50 ms more.
- **A WebSocket misses it too.** TCP holds everything back behind a loss: 493 ms, and the own body was off by 2.5 bodies. It is the way out where UDP does not get through, and it is no equal.
- **Without any delay a player sends up to 10.2 KiB/s**, because QUIC then confirms almost every packet by itself. From 20 ms on it is 7.2 or less. A Mac sends about 9 at every delay and up to 9.7 at 5% loss, which is close to the limit of 10.
- **Without UDP a player is on the WebSocket after 3.8 seconds.** If the first packet of that one gets lost, it takes a second longer. At 5% loss two or three of 48 needed longer than the five seconds that are allowed, 6.3 at most.
- **If UDP stops in the middle of a match, the picture stands still for 6 seconds**, because the player first waits two seconds and calls twice over QUIC. Whoever goes over sooner leaves QUIC after every short gap.
- **A computer that slept for 15 seconds** has the room back in the picture 0.3 to 0.8 seconds after it woke. One that gets another address keeps its line and misses the age for a moment: 244 ms, with a new address every 8 seconds.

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

A recording is only as trustworthy as whoever gave it to you. It is read within its bounds, but a made-up one can hold a state that no match could reach.

## Who gets in

The room never sees a password. Whoever knows the players, such as a login service, asks the room for a ticket and hands it to the player.

| | |
| --- | --- |
| A ticket | 128 random bits from the system, for one entry within 30 seconds |
| A token | what the player gets for it. It lasts ten minutes and is replaced while they play. The old one then opens nothing |
| A seat | waits 20 seconds for a player whose line is down. A line counts as down after ten seconds without a word |
| A second connection | takes over. From that moment the older one has no say, and it does not fight back |
| One address | 16 lines at once and 32 knocks, two more in every second. A school shares one address |
| A flood | more than `asked` wishes in a second over a while end the line. So does anything that no player sends |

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

- **WebSockets are not encrypted here.** Blood's own cryptography is not audited, so it encrypts nothing that a player uses. Something with OpenSSL has to stand in front of the WebSocket port and end the encryption there. It hides the players' addresses, so the limits for an address need the one that it passes on. QUIC is encrypted by OpenSSL and ngtcp2 already.
- **A player on a Mac encrypts a WebSocket whenever the system has to trust the server**, so it reaches nothing until something with OpenSSL stands there. Only the lab, which names the certificate that it expects, does without.
- **The lab hands out tickets to whoever has the key of the match.** That stands in for a login service. A public server must not have such a door.
- **The stand-in for the store survives the death of its process** and not a power cut.
- **`quic` has no address check before a handshake**, so a forged address costs the server some work.

## How it is kept

`packages/rooms` has the contract, the server's side, the player's side and the recordings, without a socket or a clock, so a test plays a bad hour in a moment. `platform/net` has the sockets and knows no room. `tools/room` puts them together for the command. A build without ngtcp2 leaves QUIC out, as a server on a Mac does. Players on a Mac have `platform/net/apple`, which calls over Apple's Network framework, QUIC and WebSocket alike. An app carries no library for it, and the system keeps the encryption up to date. The part for the network adds 60 KB to a program, 30 KB of them after packing.

```sh
./rend blood test packages/rooms packages/net
./tools/checks/run rooms            # takes out each safeguard and has a test notice
./tools/checks/run rooms --live     # the same with a server that dies
./tools/checks/run rooms --lab      # the same with a full disk and a flood of QUIC, in Docker
./tools/checks/run rooms --mac      # the same with the calls of a Mac, whose server is in Docker
BLOOD_TEST_TIMEOUT_MS=600000 ./rend blood test tests/commands -k "room:" --engine native
```
