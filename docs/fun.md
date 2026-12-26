# Games worth playing again

[Frontier plan](frontier.md) · [Pixel games](pixels.md) · [Research notes](research/)

**Simulation can show that a game is broken, unfair or flat. It cannot show that a game is fun.** Use this page to design a game, then use Rend to find what is wrong with it. A person decides whether it is worth playing.

It draws on five literature reviews from December 2026. Grades mean **strong** (large or repeated studies), **moderate** (one good study, or several makers with numbers) and **weak** (opinion or a small study).

## Never tune a game to the checks

In a study of 979 generated games with 11,794 human ratings, agents improved their games for four rounds against automatic checks. The automatic score rose by 3.5 to 4.5 points. **Human ratings fell by 3.0 to 3.7.** Among games that already passed most checks, the score had almost no relation to what people thought ([AAAWorld](https://arxiv.org/pdf/2611.38800), moderate).

[`./rend tune`](pixels.md#make-it-as-hard-as-you-want) keeps to this rule. It only searches for a difficulty that you wrote down, never for a quality measure, and it shows what the change does to everything else. You choose among its answers by playing them.

So a report from Rend names problems. It has no total. Fix the problem you understand, play the game, and leave a number alone when you cannot say why it matters to a player.

## Design from the inside out

**1. Make three seconds feel good.** One action, a clear result, and a reason to do it again.

**2. Make thirty seconds different each time.** Halo's "30 seconds of fun" is usually quoted backwards. Its designer meant that the core repeats while the place, enemies and tools change, so that ["no 30 second stretch of Halo is ever repeated"](https://www.engadget.com/2011-07-14-half-minute-halo-an-interview-with-jaime-griesemer.html) (weak). A change counts when it calls for a different response. New art over the same answer is not new.

**3. Keep the outcome open.** People enjoyed [close games more than blowouts](https://doi.org/10.1177/0146167211427147) in online chess. In 2.8 million League of Legends matches, suspense went with more continued play and [surprise with less](https://www.anderson.ucla.edu/sites/default/files/document/2024-06/PG2024%20BeliefsthatEntertain.pdf) (moderate). Build tension the player can see coming. Random reversals are not tension.

**4. Let the player get better.** In a preregistered study of 1,699 players, [curiosity predicted enjoyment best](https://people.csail.mit.edu/dkao/pdf/3613904.3642656.pdf) and was the only motive that predicted voluntary play (moderate). Give people something to figure out, then let them use it.

**5. Give every choice a moment.** Slay the Spire's makers did not aim for equal cards. Each should be right some of the time. They cut slow, safe play hardest, because it was ["optimal but it's really really boring"](https://www.youtube.com/watch?v=7rqfbvnO_H0) (quoted from automatic captions. Weak, but easy to test).

**6. Mark success, and stop there.** Feedback tied to success raised curiosity and competence in that same study. Simply making feedback bigger lowered competence. In [another with 3,018 players](https://doi.org/10.1016/j.entcom.2020.100359), both no effects and extreme effects did worse than medium ones (moderate).

**7. Alternate pressure and rest.** Left 4 Dead holds a peak for 3 to 5 seconds, then relaxes for [30 to 45](https://steamcdn-a.akamaihd.net/apps/valve/2009/ai_systems_of_l4d_mike_booth.pdf). Canabalt rests for about ten seconds between crises. The rhythm is shared and the length is yours.

## There is no correct difficulty

No single win rate is right. Easier versions held people longer in [two large experiments](http://web.archive.org/web/20250901071514/http://pact.cs.cmu.edu/pubs/Lomas,%20Forlizzi%20%26%20Koedinger%202013.pdf) with an educational game, while Slay the Spire players win [about 9% of runs](https://foxrow.com/slay-the-spire-statistical-analysis) (strong that no universal target exists). The popular "85% rule" describes training learning algorithms. It says nothing about fun.

Say who the game is for and what the challenge is. Remove failure that is not part of it. Once you know, [`./rend tune`](pixels.md#make-it-as-hard-as-you-want) finds values that give a bot that difficulty. A bot's win rate is not a person's, so play the result.

## Starting values

These come from games people love, and those games disagree. Start here, then trust your hands.

| Part | Start with | Source |
| --- | --- | --- |
| Jump just after leaving a ledge | 0.1 s | [Celeste](https://github.com/NoelFB/Celeste/blob/master/Source/Player/Player.cs) |
| Nudge around a corner | 4 px on a 320 px wide screen | Celeste |
| Freeze on a hit | 0.05 s, and more for bigger hits | Celeste. Others run from 0.02 to 0.25 s |
| Player hitbox against scenery | Forgiving by a few pixels | [Canabalt](https://www.gamedeveloper.com/design/tuning-canabalt) |
| Warning at top speed in a runner | At least 0.6 s | Canabalt |
| Warning before an attack | 0.29 s to react, plus the time the escape takes | [288 ms measured](http://www.nealen.net/papers/exploring-game-space-FDG2015.pdf) with 20 players |
| Telling two similar attacks apart | 0.55 s | [1,466 people](https://www.frontiersin.org/journals/human-neuroscience/articles/10.3389/fnhum.2015.00193/full) |
| Pressing in time with something visible | People vary by 36 to 61 ms | The same Flappy Bird study |
| Death to playing again | As short as you can, unless the pause means something | Super Meat Boy, Super Hexagon. No experiment found |
| Flashing | At most three flashes a second | [WCAG](https://www.w3.org/WAI/WCAG21/Understanding/three-flashes-or-below-threshold.html), a safety limit |

## What Rend should check

The first table exists, and so does the way for people to play. The second is planned, and the [plan](frontier.md) tracks it. `./rend tune` exists too, but it checks nothing. It serves a target the author chose.

### Broken. Rend blocks the release.

[`./rend check GAME`](pixels.md#check-that-it-is-not-broken) runs these. Passing means "not broken", not "good".

| Check | How |
| --- | --- |
| The game cannot end, or nobody wins or loses | Play many seeds with the game's own policies and simple ones |
| Doing nothing, holding one input or pressing at random wins | Very simple bots, allowed to win 5% of runs |
| Native and Wasm versions differ, or a second run does | Compare world hashes |
| **The odds secretly change** | Play the same seeds under other profiles, the only way a typed world learns about the past. `export.json` must describe what changes a result |
| Flashing beyond the safety limit | Measure rendered frames of every renderer, [without a browser](games.md#see-it-without-a-window) |
| The game stops working | Long random play, as many key combinations as fit and the pointer in every corner |

### Flat or unfair. Rend reports it with a replay.

| Check | How | Evidence |
| --- | --- | --- |
| **Boring winner** | Search for the calmest, most repetitive play that still wins | Weak, worth testing |
| **Deaths nobody could read** | Replay each death with perfect eyesight. The ones that vanish were hard to see | Untested |
| Too little warning | Time from the first visible cue to the last input that escapes | Strong on human limits |
| A choice that is always right | Restore one moment and force each option | Moderate |
| Beaten by a few frames | Shift the last inputs by up to six frames. Skip this where precision is the challenge | Weak |
| Pressure without rest | Chance of dying in the next few seconds, over the whole run | Weak |
| Feedback that never marks success | Compare events on success, failure and nothing | Moderate |

### Dull. People decide.

[`./rend share`](games.md#let-people-play) puts a game on a phone and keeps every run. **What people do comes first:** whether they start another run, how soon, and where they leave. They can mark a moment as fun, dull, unfair or confusing, and nobody has to fill in a form. `./rend runs` then names the moments worth watching.

Read it as notes about these players. A quick restart after a loss can mean delight or annoyance, so watch the run, or ask. Change one thing you understand, then let them play again.

## Bots that see and act like people

A perfect bot approves games nobody could play. In a study of 121 small board games, features from a [novice-like bot predicted ratings of fun](https://arxiv.org/pdf/2510.11503) better than features from an expert one (moderate). A delay is not enough. DeepMind's agents [still beat people](https://gwern.net/doc/reinforcement-learning/exploration/2019-jaderberg.pdf) with one.

The bot Rend needs plans only from what was visible a quarter of a second ago. It looks ahead with its own guesses, never the real future. It misses things that are hidden, crowded or faint, presses with human timing error, and learns each attack by meeting it. [The specification](research/3-humanlike-bots.md#6-specification-hands-and-eyes-bot-60-hz) lists every value and its source.

Use it to compare two versions of a game. Do not quote its win rate as a prediction for people until recordings of real players support it.

## The test of these ideas

**This test is paused.** The person who was going to rate prefers to play, and [real play](#dull-people-decide) now carries the judgement about fun. The definitions stay fixed in case someone rates later. Until then, none of the three predictions may order a report.

One person rates the [blind variants](frontier.md#start-here) on three days. Before the first rating we fixed three predictions. Each should go **up** with the wish to play again.

1. **Tension.** The share of a run in which the regular player's chance lies between 20% and 80%. That is its chance to win, or to beat its own typical score where it wins less than one run in five. Sampling noise is taken out.
2. **New lessons.** How much worse a simple player trained on the first third of runs does in the last third, compared with one trained there. It remembers pictures and what worked, and knows nothing about the game. A game that never asks for anything new scores about zero.
3. **Mastery.** How often the expert outscores the newcomer, from -1 to 1.

Each must beat three plain numbers: run length, win rate and events per minute. It has to do so inside games and for a game left out, and with three predictions each needs three times the usual evidence. In Mario levels, [counting enemies](https://webdocs.cs.ualberta.ca/~santanad/papers/2017/summervilleMSOL17.pdf) matched enjoyment about as well as two people agreed with each other. Everything else we compute is exploratory, because ten tries at 20 games would find a false winner about 40% of the time.

First we check the person. If the ratings of different days correlate by less than 0.4, they are too noisy to judge anything. If a prediction does pass, that describes one person. [The experiment](../benchmarks/judge/README.md) has the exact definitions. **Do not read more of that folder if you are going to rate the games.**

An early trial of tension did not separate a dull game from two better ones, and was mostly sampling noise. The corrected one may fail too. That is a useful answer.

## Reasons to come back that we refuse

How often people return is not how much they enjoy a game. Across 102,000 sessions of one game, how satisfied players felt had [weak or no links to later play](https://osf.io/preprints/psyarxiv/wqr6u_v4) (moderate, from the abstract). Near misses in Candy Crush were its [most frustrating outcome](https://pmc.ncbi.nlm.nih.gov/articles/PMC5445157/) and gave the strongest urge to continue.

Rend should flag these and never reward them:

- Paid random rewards, or prices hidden behind a currency
- Timers that block play, and streaks or daily rewards that punish absence
- "So close!" when the run was not close
- Difficulty that only grinding or payment can pass
- No clean place to stop

**A fair test:** remove the unlocks, streaks and timers. If people still want another run, the game earned it.
