# Vigil

Up to sixteen people keep one light alive until the morning. Foes come out of the dark in eight waves. A strike is a leap forward, through whatever stands there, and nothing hurts you while it lasts. The fallen leave embers. Carry them to the light and it grows, or keep five of them and your strike breaks a shield. Stand beside a friend who fell, and they get up. A night takes four to five minutes.

```sh
./rend dev vigil --players 1 --bots 7
```

| Keys | |
| --- | --- |
| Arrows or WASD | Walk |
| Space, J or Z | Strike the way you walk |
| Click | Strike towards the pointer |
| 1 to 4 | Call "Here!", "Help!", "The light!" or "Thanks!" |

It is the first real game in a [room](rooms.md). Its rules and bots are in [`examples/vigil/room`](../examples/vigil/room), its window in [`examples/vigil/src`](../examples/vigil/src). It borrows its pictures from [Riftfall](milestone-10.md). Sounds play in the page and not yet in the Mac app.

## Change it and see what happens

**Play it.** Save a file while the preview runs, and it builds the game again and opens a new room. In a second terminal `./rend live vigil again` starts the match over in the same windows. Add `--delay 100 --uneven 15 --loss 1` for a line like one over the internet, or `--players 2` and more for several windows.

**Play hundreds of nights without a window.** The bots have three skills. `new` stands for somebody who plays for the first time.

```sh
./rend room examples/vigil --test
./rend room examples/vigil --matches 100 --players 1,2,4,8,16 --skill new,fair,good --delay 100
```

**Step into any moment.** Keep one night, look at it from a seat and take that seat over.

```sh
./rend room examples/vigil --matches 1 --players 8 --skill new --seed 5 --save .rend/night.rpc
./rend room examples/vigil --watch .rend/night.rpc --seat 2 --sheet .rend/night.png
./rend dev vigil --from .rend/night.rpc --at 13800 --seat 2 --players 1 --bots 7
```

There are 60 ticks in a second, so 13,800 is in the last wave. `./rend live vigil again` then begins at that same moment, as often as you like.

**Try the network.** `./rend room examples/vigil --players 16 --delay 150 --loss 5` plays one match with every packet and checks that nobody saw more than they were allowed to. Add `--lab` for a line that really loses packets.

Bots cannot say whether it is fun. They find what is unfair, impossible or broken, and the rest needs people.
