# Can a browser do it?

The [native lab](../README.md) showed that movement in datagrams stays fresh when packets get lost. Here a real page plays the same recorded game: the same `Player`, compiled to WebAssembly, against the same `Room`. It holds one signed-in session over WebTransport, with steering and movement in datagrams and with shots, purchases, chat and arrivals on streams. For comparison it plays over a WebSocket. Linux delays and loses packets below both.

```sh
./rend blood run net_browser.main                       # both ways in Chromium and Firefox, about 12 minutes
./rend blood run net_browser.main -- quick                 # one play of each at 2% loss
./rend blood run net_browser.main -- measure browser=3     # WebKit on this Mac, about 6 minutes
./rend blood run net_browser.main -- recover browser=1     # what goes wrong, and how it ends
./rend blood run net_browser.main -- trials browser=1      # everything the transport has to do, and faults in it
./rend blood run net_browser.main -- ends                  # how a server may end a session without killing the page
./rend blood run net_browser.main -- hidden                # another page in front for half a minute
./rend blood run net_browser.main -- certificates          # which certificates a page may accept
./rend blood run net_browser.main -- proof                 # which packets were UDP, and which of them Linux dropped
./rend blood run net_browser.main -- room browser=2 seconds=600 delay=150 loss=50   # a real game in a room of 16
./rend blood run net_browser.main -- room browser=124 seconds=600                   # Chromium, Firefox and the Mac app in one room
./rend blood run net_browser.main -- judge browser=2 delay=150 loss=50              # judges the last such evening again
./rend blood run net_browser.main -- shots                 # hits that the room does not confirm, thousands of them, in memory
./rend blood run net_browser.main -- patch                 # the tests of the patched http.h3, and a fault they notice
./rend blood run net_browser.main -- check                 # types and tests without a container
./rend blood run net_bench.main -- replay .rend/net-browser/out/chromium   # the tapes again, without a server
```

You need Docker and about 1.5 GB. Chromium and Firefox come with a fixed SHA-256 and stay in `.rend/net-browser`. The table, a line of numbers for each play and the tapes are in `.rend/net-browser/out`. `browser=1` is Chromium, `2` Firefox and `3` the WebKit that Playwright installs. `room` also takes `4`, the Mac app of the same game, and several digits for windows that play in one room. WebKit plays only by itself.

## The answer

Yes, in all three. Each browser held shots, purchases, chat, arrivals and datagrams in one session, in both directions, at 2% and at 5% loss, and ended it in order on both sides. None of the 60 plays below went wrong.

| | Chromium 151 | Firefox 162 | WebKit 26.5 on macOS |
| --- | --- | --- | --- |
| Draft it speaks here | 02 | 02 | 07 |
| Limits held at 2% loss, of five | 5 | 4 | 5 |
| Blocked ways, changed address, lost answer, new server, no UDP | end as they should | end as they should | end as they should |
| Moves to the WebSocket by itself without UDP | after 4 s | after 4 s | after 4 s |
| Tapes of page and room play again without a server | yes | yes | yes |

Five plays of 60 seconds for each line, two players, 150 ms there and back. The limits are the ones that [the native lab](../README.md) fixed before anything was measured, and they count at 2% loss. "Not a hit" counts the hits on the screen that the room did not confirm.

| Loss | Browser | Way | Age of positions, ms | Worst 1% | Shot to hit, ms | Worst 1% | Not a hit, of 1,200 | KiB/s down | up |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2% | Chromium | WebSocket | 103 | 304 | 203 | 392 | 402 | 9.7 | 4.9 |
| 2% | Chromium | **WebTransport** | 84 | **101** | 197 | **203** | **0** | 12.9 | 6.1 |
| 2% | Firefox | WebSocket | 105 | 307 | 201 | 417 | 423 | 9.6 | 4.8 |
| 2% | Firefox | **WebTransport** | 86 | **101** | 193 | **202** | **1** | 13.0 | 7.5 |
| 2% | WebKit | WebSocket | 102 | 308 | 203 | 419 | 417 | 9.8 | 4.8 |
| 2% | WebKit | **WebTransport** | 83 | **100** | 194 | **207** | **0** | 12.8 | 7.0 |
| 2% | no browser | WebSocket | 103 | 316 | 203 | 406 | 401 | 9.6 | 4.6 |
| 2% | no browser | QUIC | 85 | 102 | 192 | 199 | 0 | 13.9 | 7.5 |
| 5% | Chromium | WebSocket | 152 | 517 | 267 | 551 | 788 | 6.0 | 3.8 |
| 5% | Chromium | **WebTransport** | 86 | **107** | 194 | **204** | **0** | 12.9 | 6.5 |
| 5% | Firefox | WebSocket | 154 | 480 | 257 | 574 | 793 | 6.0 | 3.8 |
| 5% | Firefox | **WebTransport** | 87 | **108** | 195 | **201** | **0** | 13.1 | 7.6 |
| 5% | WebKit | WebSocket | 157 | 510 | 270 | 668 | 781 | 6.0 | 3.9 |
| 5% | WebKit | **WebTransport** | 85 | **107** | 194 | **208** | **2** | 12.9 | 7.6 |
| 5% | no browser | WebSocket | 153 | 486 | 265 | 565 | 772 | 6.0 | 3.0 |
| 5% | no browser | QUIC | 85 | 104 | 192 | 199 | 0 | 14.0 | 7.6 |

**The limit that Firefox missed.** One of 1,200 hits at 2% loss was not confirmed, and the limit is none. Two pictures in a row got lost, and the page shot in the 50 ms before the next one came. It aimed at a picture 15 ticks old, 288 units beside the place where the room looked, and 256 are allowed. WebKit lost two shots at 5% loss. In every browser 3 to 7 of 1,200 shots are that close to the edge, so this is chance and not a habit of Firefox. The room looks back 9 ticks. A game that wants no such shot at all has to look back further or to show movement a little later. The limit stays as it is.

## What each browser cannot do

**Chromium 151**

- It gives no code when the server stops a stream.
- It draws no pictures and calls no `requestAnimationFrame` in a hidden page. The connection goes on.
- The whole tab can die when a stream of the server ends right before its session. A room never ends one, and it takes no two-way streams, with which the same happens. `ends` counts it, and [the notes on the library](../../../platform/net/hall/upstream.md#a-flaw-in-chromium) have the numbers. The trial's session that the server ends has a one-way stream in Chromium and a two-way stream in the others.

**Firefox 162**

- `cancel` on a stream never tells the server that the page wants no more of it.
- Datagrams that it gets while its streams still have something to send are dropped, although `write()` says that all is well. A page never hears of it. Steering repeats itself in the next datagram, so a play does not suffer.
- When the page closes a session, Firefox ends the QUIC connection 0.4 ms after its goodbye. If that packet gets lost, the server never hears code and reason. A page therefore says goodbye in a message of its own and lets the server end the session.
- While a name lookup hangs, its WebSockets can wait for 15 seconds.

**WebKit 26.5**

- It says nothing about a session that the server refused or a certificate that it did not take, and reports both only after 34 seconds. A page must not wait for that. The player here gives up after 4 seconds.
- It does not say with which code the server broke a stream off.
- At the start it also knocks over TCP, with one TLS hello of 1.5 KB, and hangs up as soon as QUIC has answered.
- It ends the whole connection with a STREAM_STATE_ERROR when a server raises the limit of a stream that it has just finished, although the standard allows for such a message on its way. ngtcp2 raises a limit once half of it was read. With 64 KB for each stream every play without loss broke off. A server therefore gives one stream as much as the whole connection, and limits that.
- When a page closes a WebSocket, WebKit closes its half of the TCP connection at once. A server that takes this for a broken line must still answer, or the page hears code 1006.

A browser that has no WebTransport, or a network that lets no UDP through, ends the same way: after 4 seconds of tries the page moves to the WebSocket and stays there for the rest of the session.

## Certificates

A page can reach a server without a signed certificate if it knows the SHA-256 of that certificate. That is meant for tests and for servers that live for a few days.

| Certificate | Chromium | Firefox | WebKit |
| --- | --- | --- | --- |
| no hash given | refused | refused | refused |
| hash, 13 or 14 days, ECDSA | opened | opened | opened |
| hash, 15 days, ECDSA | refused | refused | refused |
| hash, 13 days, RSA | refused | refused | **opened**, although the standard forbids it |

A real server needs a certificate for its name from a public authority, such as Let's Encrypt, on the UDP port. Then the page needs no hash.

## A page in the background

Another page stood in front for 30 seconds, over both ways.

- The connection lived on in Chromium and Firefox. What the server sent kept arriving, at most 50 ms apart over WebTransport and 222 ms over the WebSocket.
- Chromium drew no picture in that time. Firefox drew one after 1, 2, 4, 8 and 16 seconds.
- A game that only sends in `requestAnimationFrame` therefore stands still for the others. The room stops the body and keeps the session.
- After the return the page caught up in the first picture. Nothing was wrong at the end.
- WebKit runs without a window here, so this is not tested there.

## A whole game in a full room

`room` plays Orchard from `tests/games/`, as `./rend export` would ship it, against the server of `./rend room`. The page has one of the 16 seats and plays itself. Programs in the same network have the other 15, over QUIC. Linux delays and loses the packets of all of them. The page notes for every picture what it drew and which tick it steered, the room notes what `view` showed to each seat, and afterwards the two are compared: every position in every picture, and every hit.

Measured on 2026-12-31 with Chromium 151, Firefox 162 and WebKit 26.5, each window by itself. Ten minutes at 150 ms there and back and 5% loss:

| | Limit | Chromium | Firefox | WebKit |
| --- | --- | --- | --- | --- |
| Longest time with nothing newer | 1000 ms | 157 ms | 156 ms | 145 ms |
| Age of the positions as drawn, worst 1% | 150 ms | 124 ms | 118 ms | 115 ms |
| Own position off, worst 1% | 0.5 bodies | 0.00 | 0.00 | 0.00 |
| Correction of the own body in one picture, worst 1% | 0.125 bodies | 0.00 | 0.00 | 0.00 |
| Largest correction of the own body | 1 body | 0.00 | 0.00 | 0.05 |
| Pictures that differ from what the rules showed | 0 | 0 of 36,150 | 0 of 35,467 | 0 of 36,159 |
| To the page | 32 KiB/s | 12.6 | 13.1 | 12.5 |
| From the page | 10 KiB/s | 7.4 | 8.7 | 8.4 |
| The network's share of a picture, slowest 1% | 2 ms | 0.06 ms | 0.14 ms | 0.12 ms |
| Hits drawn at once that the room never confirmed | | 0 of 48 | 0 of 53 | 0 of 56 |

A minute each for the rest:

| | Limit | Chromium | Firefox | WebKit |
| --- | --- | --- | --- | --- |
| Hidden for half a minute, back in the picture after | 1000 ms | 90 ms | 96 ms | 93 ms, only kept from drawing |
| Without UDP, in the room over the WebSocket after | 5000 ms | 4832 ms | 4813 ms | 4833 ms |
| There, own position off, worst 1% | 0.5 bodies | **2.66** | **2.74** | **2.75** |
| There, correction of the own body in one picture, worst 1% | 0.125 bodies | **0.19** | **0.20** | **0.18** |
| There, hits drawn at once that the room never confirmed | | 0 of 2 | 1 of 3 | 1 of 2 |

At 2% loss for a minute every limit of the first table holds too, and none of 19 hits was left unconfirmed. `shots` counts thousands of them in memory: 0 of 4,510.

**What was missed:**

- **The own body behind a WebSocket at 5% loss.** TCP holds the steering back behind every lost packet, so it reaches the room too late. Without loss the same way has 0.00 for both. Everybody else misses the age there as well: half of the positions are 210 ms old already, and up to 0.66 seconds pass without a newer picture. [Rooms](../../../docs/rooms.md#what-it-costs) says the same of programs.
- **The five seconds until the WebSocket, now and then.** When the evening was played again with another seed, WebKit was in the room after 5,266 ms, because the WebSocket's own first packets can get lost too. The three runs in the table and one more in Chromium took 4.8 seconds.
- **One position in Chromium**, of 225,777, by a check that the lab makes on top of the limits. Nobody may be drawn more than a sixteenth of a body beside the way that they took. For ten ticks nothing had come about somebody far away, who turned a corner in that time. They were drawn on the straight line, 20.5 units beside their way instead of at most 20. Behind a WebSocket that happens about 250 times a minute, and the judge counts it there by itself.

WebKit runs without a window on the Mac and always believes that somebody looks. The lab keeps its page from drawing for half a minute and lets its timers run once a second. That tests our part of the page, and not what WebKit does with a page behind another one.

The limits were fixed before anything was measured. `room` prints what was missed and never moves one.

**What the first long evenings found**, and nothing shorter had:

- Hits on somebody whom the high grass had hidden from the thrower, or who hid right afterwards. The rules of a game that hides somebody need [two more lines](../../../docs/rooms.md#join-it-from-a-window).
- Everybody was drawn 100 ms later than necessary for minutes after a bad moment.
- A room looks back 150 ms by default. That is less than the way there and back plus the time that a picture needs, so for players 150 ms away it refused 6 of 100 hits. Orchard looks back 300.

**A computer that suddenly has much to do** shows somebody the wrong place for their own body. The player measures the way every few seconds and steers two ticks ahead of it. Until the next measurement a page or a line that got slower steers too late, and the room uses what was held before. That lasts for 4 to 8 seconds each time. A page that is always slow is not affected: in memory the own body was never wrong at 15 pictures a second. So measure on a quiet computer, and look at the pictures a second before believing a missed limit.

## The transport

`platform/web/transport.mjs` opens a WebTransport session or a WebSocket and carries bytes to and from the module. It has 149 lines and adds 1.4 KB with Brotli, or 1.5 KB with gzip, to a page of this lab. The page of a game with a room also uses `joinRoom` from it and gets 1.5 or 1.7 KB. It decides nothing. When to try again, when to give UDP up, what to leave out and what a message means is all in `page/src` and `packages/net`, in Blood.

`trials` gives it everything at once, nine lines side by side: streams in both directions, echoes, a reset, a stop, 300 datagrams, a refused session, a wrong certificate, nobody there, and both ends closing first. Then it plays again with each of nine faults in the transport. Every one is noticed in Chromium and Firefox, and eight in WebKit. The ninth takes away a code that WebKit never gives.

| Fault | |
| --- | --- |
| keeps the end of a stream to itself | hands a piece on twice |
| swallows an error | never says that a line is over |
| never says what the browser has sent | forgets to finish a stream |
| loses the code of a broken stream | closes without a code and a reason |
| hands a datagram on twice | |

## What is not known

- **Safari.** WebKit here is Playwright's build on macOS. Nobody has opened the page in Safari itself, on a Mac or a phone.
- The internet, Wi-Fi, phones and networks that treat UDP worse than TCP. All of this is one computer.
- Browsers on Intel. The builds are for 64-bit ARM.
- Lines that are full instead of lossy, and more than one page in the same room. The other fifteen here are programs.

## What makes it fair

- The game, its tapes, the score and the limits are those of the native half and stayed as they were.
- `proof` counts UDP packets before and after the lossy queue. What is missing is exactly what Linux dropped.
- The page's clock is compared with the lab's before and after every play. They may differ by 3 ms at most.
- A page cannot see what the kernel still holds back. Over the WebSocket it leaves old movement out only while `bufferedAmount` is not zero.
- The WebSocket is not encrypted, as in the native half. WebTransport is.
- WebKit has WebTransport only on macOS, so its pages run outside the container. Docker hands their UDP packets on one by one, but it ends their TCP connections and begins others. Losses therefore meet Linux's TCP, as with the other browsers, and the numbers of WebKit over the WebSocket also contain that step. A changed address of the player is one that only the server sees.
- `http.h3` needs a patch to speak WebTransport. [Upstream notes](../../../platform/net/hall/upstream.md) say what it does, what is missing and which draft every browser speaks.

## Where things are

`page/` is the module of the page. `lab/` has the server, the troubles and the tables, and shares its wire with the native lab. `ends.blood` there ends thousands of sessions in four ways. `evening.blood` plays a game in a full room and `evening_judge.blood` judges it. `src/seat.blood` sits at the Mac app and does for it what the lab's script does in a page. `shots/` lets sixteen windows of Orchard throw at each other in memory. `src/` stages all of it as a workspace of its own and starts it. The server of its sessions is `platform/net/hall`, the one that every [room](../../../docs/rooms.md) uses, so the trials here test what ships.
