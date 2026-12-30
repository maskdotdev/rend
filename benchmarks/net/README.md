# Does UDP earn its place?

One room and two players without a window play the same recorded play over a WebSocket, over one QUIC connection and over both side by side. Linux delays and loses packets below TCP and QUIC, in both directions. Everything runs in a container that reaches no network. You need Docker.

```sh
./rend blood run net_bench.main            # every way on every line, 16 minutes
./rend blood run net_bench.main -- quick      # two lines, about a minute
./rend blood run net_bench.main -- recover    # what goes wrong, and how it ends
./rend blood run net_bench.main -- faults     # the same with one safeguard taken out each time
./rend blood run net_bench.main -- proof      # which packets Linux dropped
./rend blood run net_bench.main -- replay     # the tapes of the deciding line again, without a server
```

The table, a line of numbers for each run and the tapes at 150 ms and 2% are then in `.rend/net/out`.

## The answer

At 150 ms and 2% loss, 15 seeds on an Apple silicon Mac in Docker, December 2026:

| Limit, set before the first run | WebSocket | QUIC | QUIC, shots repeated | Side by side |
| --- | --- | --- | --- | --- |
| Worst 1% of the ages, at most half of the WebSocket's | 316 and 321 ms | 102 and 101 ms | 102 and 101 ms | 102 and 101 ms |
| Shot to confirmed hit, the middle, no slower | 203 and 205 ms | 192 and 191 ms | 192 and 191 ms | 192 and 191 ms |
| The same, the worst 1% | 406 and 424 ms | 365 and 364 ms | 199 and 200 ms | **721 and 583 ms** |
| Shots without an answer, none | 0 | 0 | 0 | 0 |
| Shots that the room did not confirm, none | 1,260 of 3,600 | **49 of 3,600** | 0 of 3,600 | **109 of 3,600** |

The first number is from the full measurement with five seeds, the second from ten more. What is bold missed its limit.

- **Movement in datagrams passes.** Its worst 1% are a third as old as over the WebSocket.
- **A shot only on a stream does not.** A lost one is sent again after about a round trip. With 150 ms there and back it then arrives later than the 150 ms that the room looks back. Every datagram with steering can carry the last few shots as well. That holds every limit and costs 0.1 to 0.2 KiB/s. This way was in the lab before any run with losses.
- **Bursts still cost shots.** No copy helps while the whole line is silent for longer than the room looks back.
- **Side by side is not worth a second connection.** Movement is as fresh as over QUIC alone, but shots over a WebSocket that carries nothing else wait for a timer when they get lost. The slowest of them take longer than over one busy WebSocket.
- **QUIC needs more.** Without loss it takes 26 to 44% more down and 52 to 88% more up, for its confirmations, headers and encryption. At 50 ms a player sends 9 KiB/s, more than the 8 that we planned for.

## Every line

Five seeds of a minute for each row. In brackets are the lowest and the highest that any seed had. Every shot got an answer on every line, and every run ended in the right state.

| Line | Way | Age, ms | Worst 1% | Off by, units | Worst 1% | Hit, ms | Worst 1% | Not a hit of 1,200 | KiB/s down | up |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 50 ms, 0% | WebSocket | 35 | 39 (34–39) | 4.2 | 6.0 | 91 (90–98) | 98 | 0 | 10.9 | 4.8 |
| 50 ms, 0% | QUIC | 35 | 39 (34–39) | 4.2 | 6.0 | 92 (90–98) | 98 | 0 | 15.7 | 9.0 |
| 50 ms, 0% | QUIC, shots repeated | 35 | 39 (34–39) | 4.2 | 6.0 | 92 (90–98) | 98 | 0 | 15.8 | 9.2 |
| 50 ms, 0% | side by side | 35 | 39 (34–39) | 4.2 | 6.0 | 91 (88–98) | 98 | 0 | 15.8 | 9.4 |
| 50 ms, 2% | WebSocket | 35 | 104 (100–106) | 6.0 | 18.0 | 92 (90–98) | 161 | 1 | 11.5 | 5.3 |
| 50 ms, 2% | QUIC | 35 | 52 (44–53) | 4.2 | 6.0 | 92 (90–98) | 153 | 0 | 15.6 | 9.0 |
| 50 ms, 2% | QUIC, shots repeated | 35 | 52 (44–54) | 4.2 | 6.0 | 92 (90–98) | 98 | 0 | 15.7 | 9.2 |
| 50 ms, 2% | side by side | 35 | 52 (50–56) | 4.2 | 6.0 | 92 (90–98) | 354 | 23 | 15.7 | 9.2 |
| 50 ms, 2% in bursts | WebSocket | 35 | 3606 (1102–6056) | 6.0 | 228.0 | 92 (90–98) | 435 | 119 | 10.2 | 4.5 |
| 50 ms, 2% in bursts | QUIC | 35 | 65 (54–72) | 4.2 | 9.0 | 92 (90–98) | 179 | 1 | 15.6 | 9.0 |
| 50 ms, 2% in bursts | QUIC, shots repeated | 35 | 65 (54–66) | 4.2 | 9.0 | 92 (90–98) | 188 | 1 | 15.7 | 9.1 |
| 50 ms, 2% in bursts | side by side | 35 | 61 (60–68) | 4.2 | 9.0 | 92 (90–98) | 344 | 17 | 15.7 | 9.2 |
| 50 ms, 2% in bursts by the clock | WebSocket | 35 | 228 (165–270) | 4.2 | 33.0 | 92 (90–98) | 221 | 33 | 10.9 | 4.8 |
| 50 ms, 2% in bursts by the clock | QUIC | 35 | 86 (65–118) | 4.2 | 12.0 | 92 (90–98) | 194 | 7 | 15.6 | 9.0 |
| 50 ms, 2% in bursts by the clock | QUIC, shots repeated | 35 | 86 (66–118) | 4.2 | 12.0 | 92 (90–98) | 194 | 7 | 15.7 | 9.1 |
| 50 ms, 2% in bursts by the clock | side by side | 35 | 86 (65–118) | 4.2 | 12.0 | 92 (90–98) | 327 | 28 | 15.7 | 9.2 |
| 50 ms, 5% | WebSocket | 39 | 167 (160–178) | 6.0 | 27.0 | 100 (94–101) | 223 | 20 | 11.5 | 5.6 |
| 50 ms, 5% | QUIC | 35 | 54 (50–56) | 4.2 | 9.0 | 92 (90–98) | 166 | 0 | 15.6 | 9.0 |
| 50 ms, 5% | QUIC, shots repeated | 35 | 54 (50–56) | 4.2 | 9.0 | 92 (90–98) | 98 | 0 | 15.7 | 9.1 |
| 50 ms, 5% | side by side | 35 | 54 (50–56) | 4.2 | 9.0 | 92 (90–98) | 428 | 70 | 15.6 | 9.1 |
| 50 ms, 5% in bursts | WebSocket | 37 | 5123 (3387–6723) | 6.0 | 325.1 | 92 (90–98) | 2172 | 339 | 8.7 | 3.9 |
| 50 ms, 5% in bursts | QUIC | 35 | 87 (82–103) | 4.2 | 12.7 | 92 (90–98) | 208 | 3 | 15.5 | 8.9 |
| 50 ms, 5% in bursts | QUIC, shots repeated | 35 | 88 (82–103) | 4.2 | 13.8 | 92 (90–98) | 210 | 0 | 15.6 | 9.1 |
| 50 ms, 5% in bursts | side by side | 35 | 86 (82–94) | 4.2 | 12.0 | 92 (90–98) | 366 | 51 | 15.6 | 9.1 |
| 50 ms, 5% in bursts by the clock | WebSocket | 36 | 417 (336–554) | 6.0 | 60.0 | 92 (90–98) | 433 | 89 | 10.7 | 4.8 |
| 50 ms, 5% in bursts by the clock | QUIC | 35 | 166 (133–252) | 4.2 | 24.0 | 92 (90–98) | 324 | 15 | 15.4 | 8.8 |
| 50 ms, 5% in bursts by the clock | QUIC, shots repeated | 35 | 167 (133–251) | 4.2 | 24.0 | 92 (90–98) | 293 | 12 | 15.5 | 9.0 |
| 50 ms, 5% in bursts by the clock | side by side | 35 | 154 (133–238) | 4.2 | 23.3 | 92 (90–98) | 424 | 60 | 15.5 | 9.0 |
| 150 ms, 0% | WebSocket | 84 | 89 (84–92) | 12.0 | 15.0 | 192 (190–198) | 199 | 0 | 10.9 | 4.8 |
| 150 ms, 0% | QUIC | 84 | 89 (84–92) | 12.0 | 15.0 | 192 (189–197) | 199 | 0 | 13.8 | 7.3 |
| 150 ms, 0% | QUIC, shots repeated | 84 | 89 (84–92) | 12.0 | 15.0 | 192 (190–198) | 198 | 0 | 13.8 | 7.4 |
| 150 ms, 0% | side by side | 84 | 89 (84–93) | 12.0 | 15.0 | 192 (190–198) | 198 | 0 | 13.7 | 7.4 |
| 150 ms, 2% | WebSocket | 103 | 316 (288–361) | 15.0 | 51.0 | 203 (201–206) | 406 | 401 | 9.6 | 4.6 |
| 150 ms, 2% | QUIC | 85 | 102 (95–104) | 12.0 | 15.0 | 192 (190–197) | 365 | 16 | 13.8 | 7.4 |
| 150 ms, 2% | QUIC, shots repeated | 85 | 102 (94–104) | 12.0 | 15.0 | 192 (190–198) | 199 | 0 | 13.9 | 7.5 |
| 150 ms, 2% | side by side | 85 | 102 (94–104) | 12.0 | 15.0 | 192 (190–198) | 721 | 36 | 13.8 | 7.5 |
| 150 ms, 2% in bursts | WebSocket | 86 | 2156 (287–3389) | 15.0 | 127.0 | 192 (190–198) | 422 | 158 | 10.7 | 4.9 |
| 150 ms, 2% in bursts | QUIC | 85 | 121 (117–128) | 12.0 | 18.0 | 192 (190–198) | 388 | 23 | 13.7 | 7.3 |
| 150 ms, 2% in bursts | QUIC, shots repeated | 85 | 123 (117–136) | 12.0 | 18.0 | 192 (189–198) | 236 | 19 | 13.8 | 7.4 |
| 150 ms, 2% in bursts | side by side | 85 | 123 (117–132) | 12.0 | 18.0 | 192 (190–198) | 558 | 48 | 13.7 | 7.4 |
| 150 ms, 2% in bursts by the clock | WebSocket | 85 | 366 (283–494) | 12.0 | 51.0 | 192 (190–198) | 398 | 125 | 11.0 | 4.9 |
| 150 ms, 2% in bursts by the clock | QUIC | 85 | 161 (136–202) | 12.0 | 24.0 | 192 (189–198) | 388 | 40 | 13.6 | 7.3 |
| 150 ms, 2% in bursts by the clock | QUIC, shots repeated | 85 | 160 (136–186) | 12.0 | 24.0 | 192 (190–198) | 375 | 30 | 13.7 | 7.4 |
| 150 ms, 2% in bursts by the clock | side by side | 85 | 156 (133–185) | 12.0 | 24.0 | 192 (190–198) | 566 | 56 | 13.6 | 7.4 |
| 150 ms, 5% | WebSocket | 153 | 486 (433–604) | 21.0 | 72.1 | 265 (260–272) | 565 | 772 | 6.0 | 3.0 |
| 150 ms, 5% | QUIC | 85 | 104 (100–106) | 12.0 | 18.0 | 192 (190–198) | 372 | 42 | 13.9 | 7.4 |
| 150 ms, 5% | QUIC, shots repeated | 85 | 104 (100–106) | 12.0 | 18.0 | 192 (189–196) | 199 | 0 | 14.0 | 7.6 |
| 150 ms, 5% | side by side | 85 | 104 (100–106) | 12.0 | 18.0 | 192 (190–198) | 807 | 116 | 13.8 | 7.6 |
| 150 ms, 5% in bursts | WebSocket | 91 | 4594 (2406–8433) | 15.0 | 268.3 | 198 (193–200) | 903 | 422 | 9.3 | 4.3 |
| 150 ms, 5% in bursts | QUIC | 85 | 157 (148–186) | 12.0 | 24.0 | 192 (190–198) | 422 | 59 | 13.7 | 7.3 |
| 150 ms, 5% in bursts | QUIC, shots repeated | 85 | 161 (150–193) | 12.0 | 24.0 | 192 (190–198) | 398 | 39 | 13.7 | 7.4 |
| 150 ms, 5% in bursts | side by side | 85 | 153 (140–186) | 12.0 | 24.0 | 192 (190–198) | 839 | 100 | 13.6 | 7.4 |
| 150 ms, 5% in bursts by the clock | WebSocket | 87 | 584 (533–635) | 15.0 | 84.0 | 197 (190–200) | 642 | 362 | 10.2 | 4.6 |
| 150 ms, 5% in bursts by the clock | QUIC | 85 | 266 (216–368) | 12.0 | 38.7 | 192 (190–198) | 547 | 86 | 13.5 | 7.2 |
| 150 ms, 5% in bursts by the clock | QUIC, shots repeated | 85 | 269 (216–561) | 12.0 | 39.0 | 192 (190–198) | 494 | 67 | 13.6 | 7.4 |
| 150 ms, 5% in bursts by the clock | side by side | 85 | 270 (220–371) | 12.0 | 39.0 | 192 (190–198) | 715 | 125 | 13.5 | 7.4 |

One batch of 24 runs, all with seed 4, was disturbed by other work on the Mac. Its ticks came up to 24 ms late. Seed 4 alone, without a disturbance, gave the same picture.

There are two kinds of bursts. Linux counts the first kind in packets. A WebSocket that waits after a loss sends few of them, so its burst goes on for seconds, and these rows are too hard on it. A burst by the clock lasts 67 ms on average for every way.

## What is not known

- Internet, Wi-Fi and phones. All of this is one computer.
- Any other congestion control than Cubic, and lines that are full instead of lossy.
- More than two players in a room.
- Safari. The [browser lab](browser/README.md) plays the same game in Chromium, Firefox and WebKit.
- What a player sees after smoothing. The positions here are as they came.

## What is measured

The game is the smallest one that asks for everything: two players walk among fourteen creatures, shoot twice a second, buy something every five seconds and talk. The room settles 60 ticks a second.

| Number | Meaning |
| --- | --- |
| Age | how long ago the room settled the positions that a player sees, in each of 60 pictures a second, frozen ones included |
| Off by | how far each of the others is from where the room has it at that moment, without any smoothing. A body is 32 units wide |
| Hit | from the shot to its confirmation at the player |
| Not a hit | shots that got an answer, but came too late or fell behind what they were aimed at. On a line without loss every shot hits |
| Never | shots without an answer, also those that were never fired |
| KiB/s | everything that the player's network card carried, with IP headers, confirmations and repetitions |

A line of 150 ms takes 75 ms in each direction, and 2% means 2% of the packets in each direction. Bursts lose the same share, but four packets in a row on average, or 67 ms by the clock.

## What makes it fair

- Both use Cubic against congestion. The WebSocket sends at once (`TCP_NODELAY`) and leaves old movement out while the kernel still holds something back. QUIC follows the same rule for its datagrams.
- The kernel hands packets over one by one (no TSO, GSO or GRO, MTU 1500), so one loss takes one packet along. `proof` counts them before and after the wire and compares with the queue.
- The queues hold 100,000 packets. A run stops with an error if more than that ever came.
- Every player has a path of its own. The ways of one line play at the same time and in another order for each seed. The column `tardy_us` of `runs.txt` says how late the room and the players themselves were.
- The WebSocket is not encrypted here, QUIC is. TLS would add 22 bytes for each message to the WebSocket.

## Where things are

`packages/net` has the session that both ways share. `src/` has the game, its tapes, the score and the limits. `lab/` has the sockets, the wire and the runs. It is a workspace of its own, so that nothing else in this repository depends on `quic`.
