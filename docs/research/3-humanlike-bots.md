# Simulated players whose results transfer to people

## Verdict

A bot with human limits can probably **rank** variants of one action game and catch unreadable or impossible moments. No source I found shows one predicting absolute human failure rates in an unfamiliar action game. Use it to block and rank. Do not report "68% of people will clear this" until it is fitted to recordings of people.

"My calculation" marks numbers I derived. "Judgement" marks values without a source.

## 1. Does difficulty transfer?

| Study | Bot | Agreement with people |
|---|---|---|
| [Flappy Bird variants, 20 people](http://www.nealen.net/papers/exploring-game-space-FDG2015.pdf) | Timing noise, 288 ms delay, 7.7 presses/s | Predicted the easier of two variants **79.3%** of the time by score, 77.9% by opinion |
| [Timing model, Flappy Bird](https://acris.aalto.fi/ws/portalfiles/portal/18128958/p1857_lee.pdf) | Equation fitted to people in the same game | Error rate within **3.1 points** on held-out levels |
| [Platformer jumps, 58 people, 2,361 jumps](https://arxiv.org/pdf/1804.09153) | Take-off noise from reaction time and skill | Best mean error **21.7 points** |
| [Candy Crush, 200 test levels](https://gwern.net/doc/reinforcement-learning/imitation-learning/2018-gudmundsson.pdf) | Imitation of players, then regression | **4.0%** error; tree search 5.4% |
| [Angry Birds Dream Blast, 168 levels](https://arxiv.org/pdf/2008.12937) | Reinforcement learning, then regression | About **11 points**; [rank correlation of raw pass rate 0.80](https://arxiv.org/pdf/2107.12061) |

- **Motor noise alone failed in the platformer.** Always guessing the average success rate for that paper's 16 published jumps gives 22.0 points of error (my calculation). Its best noise model, at 21.7, is no better. *Moderate: one study, but directly relevant.*
- **Stronger play is not better prediction.** A near-optimal Wordle solver had a "very weak", non-significant correlation with people, while [weaker language-model agents correlated moderately to strongly](https://arxiv.org/pdf/2410.02829). In a mobile puzzle game, the [least proficient trained agent correlated best](https://arxiv.org/pdf/2306.14626) with completion rate. In Slay the Spire, however, better agents did correlate better. *Moderate, not action games.*
- **Calibration does much of the work.** The Candy Crush and Angry Birds figures come after fitting to human data. Hard levels remain the weak spot in [Angry Birds](https://arxiv.org/pdf/2008.12937) and in [newer Candy Crush work](https://arxiv.org/html/2607.11501), where people win more often than models predict. *Moderate.*
- **Slowing a bot does not make it human.** DeepMind's capture-the-flag agents [still beat people with a 267 ms delay](https://gwern.net/doc/reinforcement-learning/exploration/2019-jaderberg.pdf). Delays [up to 375 ms did not change their win rate](https://arxiv.org/pdf/1807.01281). *Moderate.*

## 2. Human limits usable in code

### Reaction

- **Simple reaction: 213 ms after hardware correction** (231 raw), trial-to-trial SD 40 ms, only 0.55 ms slower per year of age ([1,469 people](https://www.frontiersin.org/articles/10.3389/fnhum.2015.00131/full)). *Strong.*
- **Telling similar things apart: 550 ms**, trial SD 162 ms, 2.8 ms slower per year. The youngest group averaged 472 ms, the oldest 590 ([1,466 people](https://www.frontiersin.org/journals/human-neuroscience/articles/10.3389/fnhum.2015.00193/full)). Identification, not the finger, accounts for over 80% of the ageing effect. *Strong.*
- **In games:** 250–300 ms in [Atari play](https://arxiv.org/pdf/1903.06754); 559 ms for people to tag a [newly appeared opponent](https://gwern.net/doc/reinforcement-learning/exploration/2019-jaderberg.pdf).
- **Hick's law needs care.** Going from four to six arbitrary responses cost 137 ms at first and [78 ms after practice](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC5990552/). Do not use one fixed cost per option: practised, natural mappings should cost less. *Moderate.*
- **Expert action players respond 11% faster** at equal accuracy across [89 conditions](https://greenlab.psych.wisc.edu/wp-content/uploads/sites/280/2017/07/Increasing-speed-of-processing-with-action-video-gamesDye-Green-Bavelier-2009.pdf). This compares groups, so it does not prove training caused it. *Moderate.*

### Anticipated presses

Reaction time does not apply when a player can see the moment coming. Precision does.

- Measured SD was **36 ms for slow targets and 61 ms for fast ones** ([Isaksen](http://www.nealen.net/papers/exploring-game-space-FDG2015.pdf)). *Moderate.*
- The best equation combines rhythm and vision ([click planning model](https://arxiv.org/pdf/1806.02973)):
  `st = c·P`, `sv = c·(1/(exp(ν·t)−1)+δ)`, `sd = st·sv/√(st²+sv²)`, where `P` is seconds between presses and `t` is seconds the approach was visible.
- Precision separated skill: **c = 0.058 for gamers and 0.11 for others** (16 people). Aim point and visual uptake did not differ significantly. With ν = 25.3, δ = 0.337, P = 0.88 and 0.2 s of viewing, that is about 19 and 35 ms (my calculation). *Moderate.*
- People aim early, at about 13–24% into the window rather than its centre (same paper).
- Hit rates for a centred aim (my calculation):

| Window | SD 20 ms | SD 36 ms | SD 61 ms |
|---|---:|---:|---:|
| 50 ms (3 frames) | 79% | 51% | 32% |
| 100 ms (6 frames) | 99% | 84% | 59% |
| 200 ms (12 frames) | 100% | 99% | 90% |

### Pressing and aiming

- **Rate:** 7.7 presses/s is an average ten-second maximum, and accuracy suffers there ([Isaksen](http://www.nealen.net/papers/exploring-game-space-FDG2015.pdf)). In 1,519 adults, the fastest sustained gap was about 130 ms and [4.1% of rapid taps failed](https://static1.squarespace.com/static/6079c32d643a60039dcbb071/t/65a0436007ab044d3ce751fe/1705001834466/Hubel-aging-gender-tapping-2013.pdf). *Strong for the limit.*
- **Fitts's law, mouse:** `130 ms + 157 ms × difficulty in bits` in [one study](https://arxiv.org/pdf/1806.02973). A thumbstick managed [1.48 bits/s against 3.78 for a mouse](https://www.yorku.ca/mack/FuturePlay2010-1.pdf), so each input device needs its own constants. *Strong for the law, moderate for constants.*
- **Steering law:** time through a corridor grows with length divided by width, but the original form [ignores errors](https://www.yorku.ca/mack/p1569-kulikov.pdf). At forced speed, measure wall contacts instead.

### Seeing

- **There is no fixed "four objects" limit.** People tracked up to eight slow objects but only a few fast ones, and [spacing matters](https://tracking.whatanimalssee.com/biggestMyth.html). *Strong.*
- **Crowding:** objects blur together when closer than roughly **0.23 × distance from gaze**, plus a small central offset. This explained 82% of variance across [50 people](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC10408772/), against the 0.4 it attributes to Bouma. It used static letters. *Strong for letters, weak for sprites.*
- **Useful field of view:** locating a brief target among distractors 10–30° out, gamers scored **73.6% and others 30.0%** ([16 people](https://pmc.ncbi.nlm.nih.gov/articles/PMC2896828/)). Exposure was around 10 ms, so the percentages do not transfer to objects that stay visible. *Weak for magnitude.*
- **Contrast:** 10% contrast added roughly 100 ms over 90% contrast in [one depth-pattern experiment](https://journals.plos.org/plosone/article?id=10.1371%2Fjournal.pone.0188895). *Weak for games.*
- **Flashing is a safety limit, not a difficulty measure.** Flag more than three flashes per second. A flash is a pair of opposing luminance changes of at least 10%, with [the darker state below 0.80](https://www.w3.org/WAI/WCAG21/Understanding/three-flashes-or-below-threshold.html).

### Input latency

- **Aiming suffers first.** In a [27-person student study](http://web.cs.wpi.edu/~claypool/iqp/nvlatency-games-26/final-report.pdf), a pointing task fell below 50% acceptability at 75 ms of added delay. Rocket League and Dave the Diver stayed above it at 225 ms.
- In Counter-Strike, 100 ms less local latency improved accuracy by [about 6 points](https://web.cs.wpi.edu/~claypool/papers/csgo-net-local-21/paper.pdf).
- **Platform players tolerate constant delay but not variation.** A constant 300 ms was noticed by [4 of 9 players](https://repository.upenn.edu/server/api/core/bitstreams/a439e51b-65d2-4c7f-a7c4-cd752502f092/content), though path accuracy fell. Varying delay caused more deaths, and everyone noticed the largest variation.
- Frame spikes of 75 ms did not significantly hurt jumps; [150 ms did](https://web.cs.wpi.edu/~claypool/papers/spikes-fdg-26/paper.pdf). *Moderate, small samples.*

## 3. Learning over first attempts

I analysed the [open data from an online reflex game](https://github.com/tomstafford/axongame) ([paper](https://eprints.whiterose.ac.uk/id/eprint/83582/1/stafford_and_dewar_postprint.pdf), 854,064 machine identities):

- Of those recorded from play one, 27% never played twice and 5% reached play ten.
- Among 42,107 who played at least ten times, mean score rose **1.6× by play two and 2.9× by play ten**. The power-law exponent was 0.42, or 0.33 without the first play.
- The paper finds that eventual high scorers were already ahead on their first plays.

*Strong for this game, weak elsewhere.* Continuing players are self-selected, and score is not motor precision. The first jump is probably mostly learning rules, so model **knowledge** separately from **hands**.

## 4. Models built for games

- **Personas** ([Holmgård and others](https://arxiv.org/pdf/1802.06881)) vary goals, not perception. The authors say these experiments "do not include human players". Use them for coverage of play styles, not difficulty. *Weak for transfer.*
- **Maia** shows that skill matching matters. Chess models trained by rating match human moves [46–52% of the time](https://arxiv.org/pdf/2006.01855), best near their own rating. Each used 12 million games, which Rend does not have. *Strong for chess.*
- **Matching moves is not matching difficulty**, as [newer Candy Crush work](https://arxiv.org/html/2607.11501) found.
- **Limited vision:** [CR-Eyes](https://arxiv.org/html/2603.26527) plays Atari through a moving window. Scores were similar to non-experts in two of three games, but its eye movements were not human. *Weak.*
- **Reaction, motor delay and recovery:** [a 2026 workshop paper](https://arxiv.org/pdf/2610.31726) uses 140–190 ms total delay and 120–150 ms recovery. Its human study was still to come. *Weak.*
- **Skill inference:** fit timing precision per person from presses at visible, predictable events. The click model fitted individuals with [R² of 0.94–0.99](https://arxiv.org/pdf/1806.02973). Do not infer it from score, which mixes in knowledge and strategy.

## 5. Can frames measure readability?

Partly. Use frame measures to find suspects, then confirm with the limited bot.

- **Clutter scores predict opinions better than performance.** Feature Congestion correlated [0.92 with perceived screen clutter](https://dl.gi.de/server/api/core/bitstreams/e1cd9626-7621-41ff-8472-ad7e78c2b081/content). In security searches it explained no substantive share of response time, and in a [196-person basic search task](https://www.osti.gov/servlets/purl/1603851) object count mattered while four clutter metrics did not. *Moderate, mixed.*
- **Generic saliency** is a poor choice for play because gaze follows the task. Atari-HEAD's authors separate [game gaze from traditional saliency](https://arxiv.org/pdf/1903.06754). I found no evidence that saliency predicts deaths.
- **Contrast:** Microsoft's [game accessibility guidance](https://learn.microsoft.com/en-us/xbox/accessibility/xbox-accessibility-guidelines/102) uses 3:1 and 4.5:1. These are conventions, not reaction thresholds.
- **Effects:** in a small matching-game study, extra effects lowered scores [without reaching significance (p = .12)](https://jesperjuul.net/text/juiciness.pdf). I found no controlled study of particles hiding hazards.
- **Telegraphs:** published durations such as "400–800 ms" are *folklore*. Derive the minimum: identification time + movement time + two timing SDs + device latency.

Rend has an advantage: it can render a frame with and without a hazard. The difference is that hazard's exact visible contribution.

## 6. Specification: "hands and eyes" bot, 60 Hz

**Rule zero: limit the information, not just the action.** Delaying a perfect bot's output still lets search exploit hidden state. Each decision must:

1. Build a **belief** only from what was visible one delay ago.
2. Move remembered objects forward at their estimated velocity.
3. Search copies of that belief with **fresh random seeds**, never the real future.
4. Commit to an action, then apply motor error.

| Parameter | Default | Range | Basis |
|---|---:|---:|---|
| Reaction to an expected cue, including the press | 250 ms | 200–350 | Atari 250–300; simple 213 |
| Trial SD of reaction | 40 ms, right-skewed | 25–80 | Woods; skew is judgement |
| Added time to identify look-alikes | 150 ms | 0–320 | Woods measured 319 mean; default is judgement |
| Added time per doubling of plausible responses | 50 ms | 0–200 | PMC5990552 for range; default is judgement |
| Tracking lag for visible motion, then extrapolate | 250 ms | 200–300 | Atari-HEAD |
| Velocity estimate error | 10% | 5–25% | Judgement |
| Timing precision `c` | 0.085 | 0.03–0.15 | Click model: 0.058 and 0.11 |
| Visual uptake `ν`, floor `δ` | 25, 0.34 | 14–25, 0.34–0.46 | Click model |
| Aim point in the window | 0.24 | 0.12–0.5 | Click model |
| New decisions | every 130 ms | 100–200 | 2026 workshop paper |
| Minimum gap, same button | 150 ms | 130–200 | Hubel; Isaksen |
| Missed rapid press | 4% | 0–8% | Hubel, near maximum rate |
| Wrong response | 5% | 1–15% | 5.0% with [four responses](https://www.ncbi.nlm.nih.gov/pmc/articles/PMC5990552/) |
| Mouse aim | 130 + 157 ms/bit | ±30% | Click model |
| Objects tracked | 4 | 1 fast – 8 slow | Holcombe; not a hard cap |
| Crowding factor | 0.23 | 0.15–0.35 | Kurzawski; range is judgement |
| Gaze move | 200 ms | 150–300 | Judgement |
| Pixels per visual degree | 40 | 25–60 | 24-inch 1080p at 60 cm, my calculation |
| Low-contrast delay (below 3:1) | +50 ms | 0–100 | Direction sourced; amount is judgement |
| Added device latency | 30 ms | 15–100 | [26 ms](https://web.cs.wpi.edu/~claypool/papers/spikes-fdg-26/paper.pdf) measured on one setup |
| Knowledge error on attempt `n` | `n^-0.33` | exponent 0.2–0.45 | My fit; transfer is judgement |
| Hand improvement in first 10 attempts | 0% | 0–10% | Judgement; conservative |

**Seeing.** Gaze goes to the most urgent believed threat. An object is noticed only if it is on screen, not covered, distinguishable from its background and not crowded. Unnoticed objects remain absent or stale in the belief.

**Knowing.** On first meeting an attack, the bot does not know its timing, reach or correct answer. Each exposure reduces that error. Carry knowledge between attempts, but never the random seed.

**Choosing reaction or anticipation.** Use reaction time if the cue could not be predicted. Use the timing equation if the approach was visible for longer than the reaction delay. Rhythm may be used only after three regular repeats (judgement).

| Preset | Reaction | Identify | `c` | Wrong response | Tracked | Knowledge at start |
|---|---:|---:|---:|---:|---:|---|
| Newcomer | 300 ms | 320 ms | 0.11 | 10% | 2 | None |
| Regular | 250 ms | 150 ms | 0.085 | 5% | 4 | Genre conventions |
| Expert | 222 ms | 50 ms | 0.058 | 2% | 6 | All attacks learned |

Expert reaction is 11% faster. The `c` values for Newcomer and Expert are measured group means; most other preset differences are judgement. For older players, add 0.55 ms per year to reaction and 2.3 ms per year to identification.

**Before trusting it**

1. Vary every judgement value across its range. If the ranking of variants flips, report "unknown".
2. Record consenting players. Compare **where** they die, not only how often.
3. Hold out whole levels. Compare against always guessing the average, as the platformer study shows is necessary.
4. Proposed bar: at least 80% correct pairwise ordering, and absolute error below half that of the average guess.

## 7. Ten most useful measurements

| # | Name | Compute | Warning sign | Evidence | How it can be gamed |
|---|---|---|---|---|---|
| 1 | Unreadable deaths | Deaths of the limited bot that vanish when only its eyes are made perfect | Over 20% of deaths (judgement) | Moderate parts, untested whole | Remove hazards; game becomes empty |
| 2 | Reaction budget | Time from first noticeable frame to last escaping input, minus required human time | Negative for Regular | Strong inputs | Make every warning very long |
| 3 | Timing window hit rate | Window width against the timing equation | Required press below 50% for Regular | Moderate | Widen all windows |
| 4 | Skill gap | Clear rate for the three presets | Expert equals Newcomer, or only a perfect bot clears | Moderate | Inflate health or damage |
| 5 | Which limit kills | Restore one human limit at a time and replay the same moments | One limit explains nearly all deaths | Untested | Balance causes without adding interest |
| 6 | Hazard visibility | Frame with and without each hazard: contrast, covered area, duration | Lethal hazard below 3:1 or mostly covered while escapable | Weak threshold | Outline everything |
| 7 | Crowded threats | Urgent threats closer than crowding distance, or more than the bot can track | Sustained overload at deaths | Strong lab, weak games | Spread threats until trivial |
| 8 | First-attempt learning | Clear rate or survival over attempts 1–10 by preset | Flat despite repeated exposure | Strong in one game | Hide rules at first to fake growth |
| 9 | Press demand | Required presses per second and shortest gaps | Sustained above 6/s or gaps under 130 ms | Strong | Automate the input |
| 10 | Latency sensitivity | Clear rate at +0, 50, 100 ms and with variation | Large fall by +50 ms | Moderate | Add automatic aim or timing |

**Where these do not apply.** Measures 2, 3, 9 and 10 mean little in turn-based or puzzle games. Rhythm games need rhythm timing, not reaction budgets. Racers need steering error. Bullet-hell games deliberately overload tracking, so measure 7 should compare against the genre. Horror may hide hazards on purpose, and memorisation games may fail measure 2 on attempt one by design.

**None of these measures fun.** A readable, fair, learnable game can still be dull.

## 8. Looked for and not found

- A bot with perception delay, limited vision and motor noise together, checked against human deaths in an action game.
- A controlled test of particles, flashes or screen shake hiding hazards.
- Evidence that any automatic readability score predicts deaths.
- A primary source for ideal telegraph durations.
- Per-attempt death data for a commercial action game.
- Tracking or crowding limits measured on game sprites.
- Sources I could not open: Alvarez and Franconeri 2007, Rosenholtz 2007, the 2018 moving-target paper, and Proctor and Schneider's review of Hick's law.
