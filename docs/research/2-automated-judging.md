# Predicting from simulation whether people will like a game

## Answer

Simulation predicts **difficulty** well, **broken or flat games** fairly well, and **enjoyment** weakly outside small, uniform families of games. I found no study in which measures from bots predicted enjoyment across different action games. The current plan fits the evidence.

Every linked source was opened unless marked *secondary*.

## 1. Browne's Ludi: real, small, and usually overstated

**Setup.** 57 people made 628 paired choices of the "more interesting" of two games, over 79 board games. Each game got 57 measures: 16 from rules, 30 on play quality, 11 on viability ([article](https://web.archive.org/web/2022/https://eprints.qut.edu.au/31909/1/c31909.pdf), [thesis](https://web.archive.org/web/2022/https://eprints.qut.edu.au/17025/1/Cameron_Browne_Thesis.pdf), read through archived copies).

**Correlation with preference scores, leave-one-out** (thesis table 11.1):

| Measures | r |
|---|---|
| All 57 | 0.42 |
| Rules only (16) | 0.09 |
| Play quality (30) | 0.43 |
| Viability (11) | 0.59 |
| Best 17, chosen by search | 0.82 |
| Same approach (best 16), 19 new evolved games | 0.65 with rank (95% CI 0.27 to 0.85) |

**The 0.82 is inflated.** The 17 were found by search plus "manual improvements" on the same 79 games. I ran a similar greedy selection on pure noise (79 games, 57 random measures, 180 repeats). It gave a mean leave-one-out r of 0.50, and up to 0.71. The honest figure is 0.65 on 19 new games, judged by 27 people mostly from the original group.

**The 17, with weights:** clarity variance −0.38, killer moves +0.36, lead change −0.28, drama +0.22, late uncertainty +0.20, correction +0.16, decisiveness threshold +0.13, momentum +0.12, permanence +0.10, duration −0.09, puzzle quality +0.08, completion +0.08, convergence −0.02, and four rule flags (block, group and stack goals, piece capture) within ±0.11. Removing late uncertainty hurt most (error 13% to 49%), then lead change (36%) and permanence (28%).

**Lead changes counted against a game**, contrary to common belief.

**Formulas.** `E(n)` is a player's evaluation after move n, `lead` is mover minus opponent, `t` runs 0 to 1, and results are averaged over games.
- Late uncertainty: `mean over t of min(1, t − mean lead(t))`
- Drama: over moves where the eventual winner trails, `mean of sqrt(E_loser − E_winner)`
- Killer move: largest single-move gain in lead per game
- Permanence: `mean of (gain from the reply − loss caused by the previous move) / 2`
- Lead change: share of moves on which the leader changes
- Completion: games won by someone / games played
- Duration: `mean of |moves − preferred| / preferred`

**Grade: moderate** that viability plus late uncertainty carries signal in abstract board games. **Weak** for individual weights. I found no independent replication.

**Later Ludii work.** [GAVEL](https://arxiv.org/pdf/2407.09388) dropped the psychological measures as infeasible. Its measures (balance, decisiveness, completion, share of turns with a real choice, board coverage) are called "general and minimal criteria", and experts pick the interesting games. I found no Ludii study that regresses player ratings on play measures.

## 2. The best modern result: fun in small grid games

[Collins and others (preprint of a 2026 Nature paper)](https://arxiv.org/pdf/2510.11503) had 246 people rate how fun 121 tic-tac-toe-like games *would be*, before playing. Three measures from a shallow novice-like bot explained R² = 0.57. The limit set by disagreement between people was 0.60.

- **Balance:** earth mover's distance between observed outcomes and "half wins, half losses, no draws"
- **Reward for thinking:** share of games the novice bot wins against a random bot
- **Length:** expected moves, with a squared term (too short and too long are both worse)

Findings that matter here:
- The **novice bot predicted better than the expert bot** on held-out games. Strong search is the wrong simulated player here.
- **After one real play, agreement changed.** Ratings from 41 games were noisier (ceiling 0.49) and correlated less with the earlier ratings. Balance and reward for thinking mattered less, and length more.
- Alone, each measure was weak in an [earlier version](https://arxiv.org/pdf/2407.14095): R² 0.27 for outcome entropy, 0.31 for challenge, 0.01 for linear length.

**Grade: moderate** within this family. It was tested on held-out games, but by one group, on one genre, mostly as anticipated fun.

## 3. Skill ladders and restricted play

**Relative algorithm performance.** [Nielsen and others](http://julian.togelius.com/Nielsen2015General.pdf) ran seven bots on 18 designed, 146 mutated and 65 random games. Strong and weak bots separated more on designed games. **Nobody rated the games**: "designed" stood in for "good". Usefully, a do-nothing bot "very rarely wins or even scores" in designed games.

[Evolving games for this measure](https://www.kmjn.org/publications/GeneratingVGDL_CIG15.pdf) was "only partially successful", with some "barely playable".

**The one test on people was mixed.** [Mortar](https://arxiv.org/pdf/2601.00105) scored games by Kendall's τ between expected and actual bot ranking. Ten people compared three pairs. Total preference followed τ in two pairs and reversed in the third (τ 0.6 scored 10, τ 0.3 scored 16).

**Restricted play.** [Jaffe and others](https://homes.cs.washington.edu/~zoran/jaffe2012ecg.pdf) measure `win rate(full bot) − win rate(bot forbidden X)`. It was shown on one card game, not tested against enjoyment. The authors say properties "deeply rooted in human psychology" are out of reach.

**Grade: weak** as evidence of fun, **moderate** as a detector of broken rules. This matches Rend's dull dodger.

## 4. Difficulty: the real success

| Study | Data | Result | Comparison |
|---|---|---|---|
| [King, 2018](https://gwern.net/doc/reinforcement-learning/imitation-learning/2018-gudmundsson.pdf) | 800 training, 200 held-out Candy Crush levels | Success rate error 4.0 points | Tree-search bot 5.4. No constant baseline given |
| [Roohi, 2020](https://arxiv.org/pdf/2008.12937) | 95,266 players, 168 Angry Birds levels | Churn error 0.61 points, pass rate 11.5 | Regression on bot data: 0.87 and 11.2 |
| [Roohi, 2021](https://arxiv.org/pdf/2107.12061) | Same data | Pass rate squared error 0.0142 | 2020 method: 0.0195 |
| [Kristensen, 2024](https://arxiv.org/pdf/2401.17436) | About 500 Lily's Garden levels | Beats a constant only with bot data | Level and player features alone did not |
| [Isaksen, 2015](http://www.nealen.net/papers/exploring-game-space-FDG2015.pdf) | 20 people, 7 Flappy Bird pairs | Picks the harder variant 77.9% of the time | Chance 50% |

**How to do it:**
- King: `logit(player rate) = b0 + b1·f(bot rate) + level features + level random effect`. The bot imitates human moves.
- Roohi: use the bot's *best* runs for some features (top 5% for goals cleared, top 15% for moves left), and all runs for pass rate. Then simulate 2,000 players with skill, persistence and boredom. A player passes if skill exceeds difficulty, learns a little per failure, and quits when attempts exceed persistence.
- Isaksen: give the bot timing noise (standard deviation 36 to 61 ms), a 288 ms reaction delay and a cap near 7.7 presses per second. Difficulty is the hazard `h(x) = deaths at score x / runs reaching x`. A flat hazard means [constant difficulty](http://www.nealen.net/papers/08030128.pdf).

**Grade: strong** for match-3 style levels (several companies and datasets). **Moderate** for one-button action games.

**Difficulty is not enjoyment.** In Roohi's data, pass rate and overall churn correlated at only −0.14. It cites Lomas's experiments, where the *easiest* educational games engaged most unless players chose their opponent (*secondary*). An inverted U is not a safe default.

Churn models show where people leave, not whether their time was well spent.

## 5. Mario: a simple count rivals clever metrics

**Common level metrics fail.** [Mariño and others](https://levilelis.github.io/papers/2015/marinoRL15.pdf) found correlations between enjoyment and linearity, leniency, density and compression distance "close to zero". One generator was significantly more enjoyable than another that scored the same.

**A count does well.** [Summerville and others](https://webdocs.cs.ualberta.ca/~santanad/papers/2017/summervilleMSOL17.pdf) tested 89 metrics on 1,437 short levels with 2,715 ratings. **Number of enemies** was best for difficulty (ρ = 0.72) and enjoyment (ρ = 0.42). The level generator may explain this.

**People disagree about enjoyment.** In that data two volunteers agreed at 0.45 on enjoyment and 0.80 on difficulty. One person re-rating 38 levels matched themselves at 0.64. Across 582 doubly rated levels, [Guzdial and others](https://cdn.aaai.org/ojs/12894/12894-52-16411-1-2-20201228.pdf) found only 0.26 for enjoyment. Their neural network explained 22% of enjoyment and 64% of difficulty.

**Preference models need human play.** [Pedersen and others](http://julian.togelius.com/Pedersen2010Modeling.pdf) used 240 pairs from 120 people. Single-layer models reached 69% for fun, 78% for challenge and 89% for frustration, against 50% chance. The fun predictors (kicking shells, running, killing enemies) came from *that person's* play. With [327 players](http://julian.togelius.com/Shaker2010Towards.pdf), fun accuracy fell from 74% to 70%.

**Grade: moderate** that frustration and challenge are predictable from play. **Weak** for fun.

## 6. Suspense, surprise and close scores

`p_t` is win probability, which Rend can estimate by playing forward.

- **Suspense:** `E|p_(t+1) − p_t|`, the expected size of the next change
- **Surprise:** `|p_t − p_(t−1)|`
- **Shock:** `|p_t − p_0|`

In a [card game with 263 people](https://web.archive.org/web/2022/https://escholarship.org/content/qt84z6w4n8/qt84z6w4n8.pdf), the squared form of suspense predicted differences in *reported suspense* at r = 0.80. The absolute form fitted best overall, ahead of plain uncertainty about the outcome. In [football broadcasts](https://web.archive.org/web/2022/https://livrepository.liverpool.ac.uk/3063874/6/paper.pdf) (47,520 minute observations), all three predicted audience size. But one standard deviation more of suspense and surprise added only 1.2% immediately.

**Grade: moderate** for felt suspense and for holding spectators. **No evidence found** for enjoyment of *playing* an action game.

**Closeness in dice games** is `1 / sqrt(mean(score difference²))` ([Isaksen](https://julian.togelius.com/Isaksen2016Characterising.pdf)). I saw no test against preference.

## 7. Language and vision models as judges

- **Rules only, small grid games:** [R² with human anticipated fun](https://arxiv.org/pdf/2510.10930) ranged from 0.25 to 0.58. Newer was not reliably better (o3 0.58, GPT-5 0.55). This is before play.
- **Board game reviews:** [MeepleLM](https://arxiv.org/pdf/2601.07251), trained on player reviews, reached a rank correlation of only τ = 0.28. GPT-5.1 reached 0.26.
- **Generated 3D browser games:** [AAAWorld](https://arxiv.org/pdf/2611.38800) has 11,794 ratings from people who played 979 builds. On unseen games, a frozen model and a trained reviewer both ranked at ρ = 0.38. Training mostly fixed the scale (error 25 to 7 points). On pairs people clearly separated, they agreed 76% to 77% of the time, against 50% chance.
- A smaller reviewer that played the games itself reached 0.32 and 70%.
- **Rules are better checked by code:** executable checks beat a video judge, 93% to 78% ([survey](https://arxiv.org/pdf/2609.16679), *secondary*).

**Grade: moderate** that models can catch clear quality gaps. **Weak** for ranking good games. Use them for triage only.

## 8. When optimizing the measure made things worse

1. **AAAWorld, the clearest case.** Four rounds of improvement against automatic checks *raised* the automatic score by 3.5 and 4.5 points and *lowered* human quality by 3.7 and 3.0. Among builds already scoring 80 or more, the automatic score had almost no relation to human ratings (ρ = 0.025). Human feedback beat automatic feedback by 8 to 9 points. **Moderate to strong.**
2. **Risk variants.** [Evolution toward target drama, lead change, branching and length](https://arxiv.org/pdf/2310.20008) shrank maps to 3.39 territories on average, "nearly trivial games" with good scores. **Moderate**, with no player test.
3. **Skill-gap tuning.** In [Space Battle](https://arxiv.org/pdf/1705.01080), both testers disliked two of the three top-scoring games. One winning design had an opponent that did nothing. **Weak**: two people.
4. **Mario fun model.** Levels optimized for predicted fun scored 81% to 94% by the model, yet only 60% of about ten people preferred the adapted level to a random one ([Shaker](http://julian.togelius.com/Shaker2010Towards.pdf)). **Weak.**

**Pattern:** a measure that separates broken from working stops separating good from great once everything passes.

## 9. What this means for the 20-variant test

- **Power is low.** With 20 variants, one pre-chosen measure needs |r| ≥ 0.44 for p < 0.05. Testing ten needs about 0.60. Searching many measures will manufacture a result, as in section 1.
- **Fix three to five measures in advance.** Keep the rest exploratory.
- **Re-rate some variants blind.** If the rater matches themselves at 0.64, even a perfect measure tops out near r = 0.8.
- **Use pairs, not scores.** Ask "which would you play again?"
- **Beat dumb baselines:** number of enemies or objects, run length, and pass rate.
- **Hold out a whole game,** not just variants.
- **One rater shows one person's taste.**

## Ten most useful measurements

| # | Name | Compute | Warning sign | Grade | How it can be gamed |
|---|---|---|---|---|---|
| 1 | Viability gate | Completion, stalls, length spread, do-nothing and random bot win rate | Idle or random play wins; runs never end | Moderate | Add a timer and an unavoidable killer. Passing says nothing about quality |
| 2 | Human-like pass rate | Success of bots with 288 ms delay and 36 to 61 ms timing noise, calibrated to people later | Far from the author's stated target | Strong (match-3), moderate (action) | Tune health until it fits |
| 3 | Hazard curve | Deaths at time x / runs reaching x, by skill level | Unintended spike, or flat when a ramp was intended | Moderate for difficulty | Smooth the numbers while the actions stay the same |
| 4 | Late uncertainty | Mean of `t − lead(t)`, with lead scaled from win probability; report the last third | Outcome settled early in most runs | Moderate (board games) | Rubber-banding or a coin flip at the end |
| 5 | Suspense trace | Expected absolute change in win probability, from forward plays (section 6) | Near zero for long stretches | Moderate for suspense, none for fun | Random instant deaths. Also require that skill moves p |
| 6 | Reward for thinking | Novice bot's success minus random bot's | Near zero | Moderate (grid games) | Any dodging game passes, as Rend saw |
| 7 | Length against intent | Median and spread of run length, tested with a squared term | Very short or dragging | Moderate (grid games) | Padding or a hard cutoff |
| 8 | Restriction cost | Success lost when an action is banned, for novice and strong bots | An action costs nothing to lose, or one is everything | Moderate for balance, none for fun | Locks that need each tool once |
| 9 | Interaction count baseline | Enemies, objects and events per minute | None by itself; other measures must beat it | Weak to moderate (Mario) | Spam enemies |
| 10 | Model pairwise triage | Blind A/B on replays, both orders, several samples | Clear loss to a reference | Moderate for big gaps | Polish and effects. Never optimize against it |

**Where they do not apply.** Measures 4 and 5 need a goal. In endless games use expected final score; skip them for sandboxes. Lead change needs opponents. Balance across sides (section 2) does not apply to solo games. Hazard and pass rate need failure, so they miss games about expression or exploration.

**Never a quality target:** lead changes, drama, linearity, leniency, or a weighted total.

## Looked for and not found

- Any study predicting enjoyment across *different* action games from bot play
- An independent replication of Browne's measures or weights
- Human ratings behind relative algorithm performance profiles, beyond Mortar's ten people
- Restricted play, suspense or surprise tested against a player's enjoyment of an action game
- Any simulation measure tested against *voluntary replay* days later
- Constant-guess baselines in the King and Roohi papers
- Industry numbers beyond King, Rovio and Tactile Games
- Full text of the two Lomas experiments (downloads failed)

**My own check:** the noise simulation in section 1 imitates Browne's selection, not his exact procedure. It illustrates the bias and does not correct for it.
