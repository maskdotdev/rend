# Coming back: why people replay or stop, and where design becomes manipulation

Researched 25 December 2026. Grades follow the brief. "Abstract only" means I did not open the full paper. **Inference** marks my own reasoning.

## Main claims

1. **Returning is not evidence of enjoyment.** Use it as a clue, never as the target. (strong)
2. **A quit after a loss is ambiguous.** Some people stop after losing, others after winning. (moderate)
3. **Extra goals can drive people away.** Coins shortened play in two randomized tests. (moderate)
4. **"Moderate difficulty is most engaging" is not a general law.** Easier often held people longer. (moderate)
5. **Close finishes can be good. Manufactured near-misses are not the same thing.** Rend can tell them apart. (inference)
6. **One rater measures one person's taste.** Label it that way. (moderate)

## 1. What the large datasets show

**Most people leave almost every game.** (strong as description)

- GameAnalytics covered 16,000+ mobile games and 3,582 PC games in 2025. The median mobile game kept about 22% of players on day 1, just under 4% on day 7 and 0.7-0.8% on day 30. Median sessions were 3.1-3.5 minutes on mobile and about 18 on PC ([report](https://www.gameanalytics.com/reports/2026-mobile-pc-gaming-benchmarks)).
- It excludes "genre-level cuts", so it supports no genre target.
- A 2014 Steam study covering 5 billion hours found "the vast majority of games are played for less than 10 hours" ([Sifa et al.](https://andersdrachen.com/wp-content/uploads/2014/07/theplaytimeprinciplelargescalecrossgamesinterestmodeling_ieeecig2014.pdf)).
- In the typical public Steam library, 28.5% of games were never played ([GaugeDB](https://gaugedb.com/insights/unplayed-steam-games), self-published).

**Few people finish, and finishing barely tracks ratings.** (moderate)

- Across 100 selected story games, the median completion rate was 33.3%. Survival horror reached 42% and RPGs 20%. Completion correlated only 0.13 with review score ([RageQuit.gg](https://ragequit.gg/news/steam-players-finish-rates-study/), self-published). Genre groups are small.
- Completion means little for endless arcade games.

## 2. Failure, difficulty and quitting

**Hard levels lose the people who cannot pass them.** (moderate, one puzzle game)

- In 168 Angry Birds Dream Blast levels with 95,266 players, pass rate and overall churn correlated weakly (−0.144). Among people who left *without completing the level*, the correlation was −0.586 ([Roohi et al.](https://arxiv.org/pdf/2008.12937)).
- **Lesson:** separate "left while stuck" from "left after succeeding".

**Recent results matter, but not simply.** (moderate)

- In one EA competitive game, seven-day churn was 5.1% after three losses, 4.9% after win-win-loss, 3.7% after three wins and 2.6-2.7% for the safest patterns, such as draw-loss-win ([Chen et al.](https://arxiv.org/pdf/1702.06820)). About 95% played on even after three losses.
- An online chess study found two types of people: "those who are more likely to stop playing after a loss and those who are more likely to stop playing after a win" ([Management Science](https://doi.org/10.1287/mnsc.2021.03628), abstract only). Matching built around this could substantially change play length, which makes it a manipulation tool too.
- Online gamblers were "more likely to stop after a loss than after a win" ([10 million+ bets](https://pmc.ncbi.nlm.nih.gov/articles/PMC9387854/)), perhaps because money ran out.

**Instant retry.** I found no large study validating retry delay as a sign of enjoyment. A fast retry may mean insight, irritation, habit or a short restart screen. (folklore as a fun metric)

**The best difficulty depends on who chooses it.** (moderate)

- In experiments with about 10,000 and 70,000 players of an educational game, people "played longer when the game was easier" in almost all cases. The most engaging versions taught slowest ([Lomas et al. 2013](https://www.stat.cmu.edu/~brian/463-663/project-part-one/Optimizing%20Challenge.pdf)).
- A follow-up found moderate difficulty best when self-selected and easy best when assigned. Moderate novelty was best, and close games helped ([2017](https://doi.org/10.1145/3025453.3025638), abstract only).
- Against this, 60 Candy Crush players felt less urge to continue after easy games than after ones at their level ([study](https://real.mtak.hu/138655/1/article-p606.pdf)).

## 3. Loops, progression and rewards

| Device | Evidence | Enjoyment or returning? |
|---|---|---|
| Optional coins | Removing them raised median play time about 50% in one game and 20% in another. Return rose from 17.2% to 20.2% in the first, with no significant change in the second ([CHI 2011](https://grail.cs.washington.edu/projects/game-abtesting/chi2011/chi2011.pdf)). | Behavior only |
| Secondary goals | They extended play for committed players but made many others leave. In one game the early quitters were four times as numerous. Goals that reinforced the main one avoided the harm ([27,000+ players](https://grail.cs.washington.edu/projects/game-abtesting/fdg2011/fdg2011.pdf)). | Behavior only |
| Points, levels, leaderboards | More output, but no significant change in intrinsic motivation or competence ([Mekler et al.](https://glassmanlab.seas.harvard.edu/annotated_works/mekler17.pdf)). The task was image tagging, not a game. | Output without enjoyment |
| Streaks | Showing an intact streak raised continuation regardless of actual past behavior, because keeping it becomes "a meaningful goal in and of itself" ([seven studies](https://doi.org/10.1093/jcr/ucac029), abstract only). | Returning |
| Permanent upgrades | Heavy upgrades motivate sooner but "can conceal the player's mastery" ([thesis](https://his.diva-portal.org/smash/get/diva2:2072480/FULLTEXT01.pdf)). (weak) | Unresolved |
| Visual and sound feedback | With 3,018 players, both none and extreme reduced play time and experience compared with medium and high ([Kao](https://doi.org/10.1016/j.entcom.2020.100359), abstract only). | Both |

Streaks are not always harmful: highlighting them raised maths achievement in a trial with [60,000 pupils](https://doi.org/10.18235/0012912) (abstract only).

## 4. Does play time track enjoyment or wellbeing?

**Barely, on average.** (strong for the small average effect, weaker for any individual)

- Logged play from 38,935 people and seven publishers showed "little to no evidence for a causal connection between game play and well-being". Motivations did matter ([Vuorre et al.](https://doi.org/10.1098/rsos.220411), abstract; [Oxford summary](https://www.oii.ox.ac.uk/major-new-study-finds-little-evidence-for-causal-connection-between-well-being-and-video-game-playing/)).
- For 703 Nintendo players, perceived value predicted wellbeing and hours did not, though the authors "cannot rule out" a link ([Ballou et al.](https://pmc.ncbi.nlm.nih.gov/articles/PMC11896691/)).
- **Most relevant to us:** two datasets covered 555 people's daily logs and 102,000 sessions from 9,000 PowerWash Simulator players. Need satisfaction (autonomy, competence, relatedness) matched how people felt but had "weak or null associations" with later play, session length and time to return ([2026 preprint](https://osf.io/preprints/psyarxiv/wqr6u_v4), abstract only).
- Across games, total play time correlated 0.06 with Metacritic scores and 0.22 with player rankings ([Sifa et al.](https://cdn.aaai.org/ojs/12804/12804-52-16321-1-2-20201228.pdf)).
- Ratings are shaped too: past Steam's inferred three-hour review prompt, the positive share jumped 6.6 points ([21.6 million reviews](https://arxiv.org/html/2611.02623)).

## 5. Different people, and testing with one rater

- Quantic Foundry's model has [12 motivations in six pairs](https://quanticfoundry.com/wp-content/uploads/2015/12/Gamer-Motivation-Model-Overview.pdf). Its 2015 sample was large (143,757) but 82% male and mostly recruited through social sharing. Retest reliability, from 84 people, ranged from .56 to .84. (moderate)
- Yee's survey of 3,000 online role-players found the main components nearly independent (r < 0.10). Liking achievement did not suppress liking social play "as Bartle suggested" ([paper](https://eclass.uniwa.gr/modules/document/file.php/EEE195/2023-2024/Online%20gaming%20addiction/yee%202006.pdf)). (moderate)

**What this means for the 20-variant test (inference):**

- With 20 ratings, a rank correlation must reach about 0.45 to pass the usual 5% test.
- Trying ten independent measurements gives about a 40% chance of at least one false hit. Choose two or three beforehand.
- Show five variants twice, blind. If the rater disagrees with themselves, no measurement can predict them well.
- Ask separate questions: "Did you enjoy it?", "Would you play again now?" and "Was the ending fair?"
- Say "predicts this rater", not "predicts fun". Next, add people who want different things.

## 6. Manipulation: evidence, rules and flags

**Loot boxes.** The link with gambling problems is replicated but modest: r = 0.26 over 15 studies ([meta-analysis](https://ideas.repec.org/a/taf/intgms/v21y2021i3p460-479.html), abstract only). (strong as correlation) Causation is unsettled. In a small Canadian follow-up only seven people started gambling, and the standard test was not significant (p = 0.118). Support came from a Bayesian reanalysis ([paper](https://pmc.ncbi.nlm.nih.gov/articles/PMC12044733/)).

**Near-misses** are weaker than popular accounts say.

- In Candy Crush, near-misses were more frustrating than clear losses and raised the urge to continue. That urge did *not* differ significantly between wins and near-misses ([57 students](https://pmc.ncbi.nlm.nih.gov/articles/PMC5445157/)). (weak)
- In slot-machine experiments on persistence, both main tests "failed to support the near-miss effect hypothesis" ([Pisklak et al.](https://pmc.ncbi.nlm.nih.gov/articles/PMC7214505/)). However, 40% of human participants were excluded.

**Other dark patterns.** A study of [1,496 mobile games](https://arxiv.org/pdf/2412.05039) found them even in games seen as benign, using user-submitted reports. Flag energy timers on principle, not as proven injury.

**Rules on 25 December 2026** (orientation, not legal advice)

- **EU, proposed:** the Digital Fairness Act text of 11 November would require loot box odds and an off switch, disable paid random rewards for children, and ban selling them pay-to-win or pay-to-progress. It may still change ([Pinsent Masons](https://www.pinsentmasons.com/out-law/analysis/digital-fairness-act-proposal-puts-video-game-monetisation-models-in-focus)).
- **EU, now:** authorities already apply consumer law to virtual currencies through [seven principles](https://commission.europa.eu/document/download/8af13e88-6540-436c-b137-9853e7fe866a_en). They opened action against nine games companies on 30 September.
- **Europe, ratings:** PEGI's 2026 framework sets minimums of 16 for paid random items, 12 for time-limited offers, 7 for rewarding return visits and 12 when absence is punished ([Reed Smith](https://www.reedsmith.com/articles/pegi-launches-interactive-risk-categories-overhauls-age-ratings-for-loot-boxes-in-game-spending-and-communication-features/)).
- **UK:** no loot box law as of July 2023, the latest update I opened. [Industry guidance](https://www.gov.uk/guidance/loot-boxes-in-video-games-update-on-improvements-to-industry-led-protections) restricts under-18s without parental consent.
- **US:** the FTC's proposed order against Genshin Impact's developer set a $20 million penalty, barred loot box sales to under-16s without parental consent and required odds disclosure ([FTC](https://www.ftc.gov/news-events/news/press-releases/2025/01/genshin-impact-game-developer-will-be-banned-selling-lootboxes-teens-under-16-without-parental)).
- **Stores:** [Apple](https://developer.apple.com/app-store/review/guidelines/) and [Google Play](https://support.google.com/googleplay/android-developer/answer/9858738?hl=en) require odds before purchase.

**The gate should flag, never reward:**

1. Paid random rewards, or prices hidden behind a currency
2. Real-world timers that block play, especially if payment removes them
3. Loss of progress or items for staying away
4. Login streaks and expiring daily rewards
5. Odds or difficulty that secretly change with spending, losses or signs of quitting
6. "So close!" messages when the run was not close
7. Difficulty that only grinding or payment can pass
8. No clean stopping point, or guilt when quitting

## 7. What consented recordings could add

**Beyond surveys:** the exact state before each quit, what the player tried, whether the loss was avoidable, and what changed on the next run. Only asking reveals whether they enjoyed it and why they left.

| Label | Trust | Main confounds |
|---|---|---|
| Left while stuck on the same obstacle | Medium | Interruption, session already long |
| Abandoned mid-run, no danger | Medium | Phone call, crash, closed tab |
| Never returned | Low | Satisfied, busy, new device |
| Quit just after a loss | Low alone | Loss-stoppers, natural break |
| Retry delay | Low alone | Restart speed, habit, irritation |
| Idle time | Very low | Thinking, reading, absence |

In an educational Minecraft study, idle time did not significantly correlate with boredom, and correlated weakly with *frustration* in one subgroup (r = 0.287, [paper](https://library.apsce.net/index.php/ICCE/article/download/4524/4399/5487)). (weak)

Compare people with their own baseline. On a random sample of exits, ask a skippable question: "Done for now / stuck / bored / interrupted / annoyed". Consenting players will not represent everyone.

**Privacy basics.** GDPR requires data "limited to what is necessary" and kept no longer than needed ([Article 5](https://gdpr-info.eu/art-5-gdpr/)). Withdrawing consent must be "as easy" as giving it ([Article 7](https://gdpr-info.eu/art-7-gdpr/)). Where consent is the basis for an online service offered to a child, a parent must authorize it under 16, or as low as 13 in some countries ([Article 8](https://gdpr-info.eu/art-8-gdpr/)). I recommend:

- Recording off by default, never required to play, adults only at first.
- Store inputs, seed and version, but no names, chat, audio, IP addresses or exact clock times.
- Random ID, fixed deletion date, view and delete buttons. Pseudonymous recordings may still be personal data.

## 8. Proposal: healthy and unhealthy reasons to replay

This is a hypothesis to test. Play data can show *what sustains* replay, not diagnose a person.

| | Healthy | Unhealthy |
|---|---|---|
| **Learning** | Retry changes the decision that lost, and results improve | Same failure repeats with no change |
| **Curiosity** | New routes, builds or tactics | Same actions repeated to collect a reward |
| **Fair closeness** | Win probability really was near even, and a different input would have won | Shown as close, but no available input could have won |
| **Mastery** | Success rises with permanent upgrades removed | Success comes only from stored power |
| **Free return** | Play continues with rewards, streaks and timers off | Return clusters at timers and collapses without them |
| **Stopping** | Ends at natural breaks, after wins or losses | Repeated "one more" runs with worsening play |

**Three tests, in order of value**

1. **Bare replay test.** Randomly give consenting players a version without unlocks, streaks, timers and reward popups. Compare second runs *and* enjoyment. If replay falls but enjoyment does not, the extras were buying returns.
2. **Changed-decision test.** After a loss, find the last moment when another input would have raised win probability by at least 10 points. Check whether the next run handles a similar situation differently.
3. **Honest-odds test.** Restore identical states and alter only spending, loss history, streak or days away. Outcome odds should not change unless the game openly says so.

Classify a replay as healthy only when at least two healthy signs appear and no gate flag does. Label the rest **unknown**. Repeating a favorite route can be perfectly happy, so repetition alone never counts as unhealthy.

## Ten most useful measurements

Thresholds here are mine to calibrate, not published.

| # | Name | Compute | Warning sign | Grade | How it can be gamed |
|---|---|---|---|---|---|
| 1 | Hidden-odds check | Outcome odds from identical states, changing only spending, losses, streak or absence | Any undisclosed difference | Inference; exact in Rend | Hide the rule on a server |
| 2 | Bare replay gap | Second-run rate and enjoyment, with and without extras | Replay drops, enjoyment does not | Moderate | Make the bare version look broken |
| 3 | Stuck exits | Share leaving each obstacle unpassed, apart from exits after passing | One obstacle stands far above its neighbors | Moderate (puzzle) | Make everything trivial |
| 4 | Changed decision after loss | Difference at the matching decision on the next run | Same failure three times, no change | Inference | Random variation that looks like learning |
| 5 | Fair close finish | Win probability in the last 10% of a run, and whether another input could win | Displayed closeness disagrees with real odds | Moderate for close games | Rubber-banding, caught by #1 |
| 6 | Mastery without upgrades | Skill gain over runs with permanent power fixed | Gains vanish | Weak | Add memorization |
| 7 | Side-goal pull | Time spent and runs lost pursuing optional goals, by skill | Novices lose more without advancing the main goal | Moderate | Put coins on the main path (may be a real fix) |
| 8 | Variety between runs | Distance between runs in situations and decisions, not looks | Nearly identical, or nearly random | Moderate (educational) | Cosmetic shuffling |
| 9 | Personal quit pattern | Quit chance after win, loss and close loss, against that person's baseline | Shift between versions for the same people | Moderate | Remove the exit, or tune matches to hold people |
| 10 | Appointment dependence | Share of returns within an hour of a timer or reset | Clear spike that disappears when it is disabled | Weak | Randomize or hide timers |

**Where they do not apply:** #3 and #4 suit games with repeated obstacles, not sandboxes. #5 needs a win or loss. #8 is wrong for fixed-track racers and score attack. #2, #9 and #10 need real people. Bots can help with #1, #5, #6 and #8.

## Looked for and could not find

- A validated way to detect boredom from input logs alone
- A large study linking instant retry to enjoyment or comparing it with quits after a loss
- A controlled experiment on permanent upgrades
- Current retention by genre with a transparent method
- Strong measured-harm evidence for energy timers
- Any play-data test that reliably separates healthy from compulsive play

**Could not open, so not used as evidence:** the full chess stopping paper, the peer-reviewed achievement study (*Entertainment Computing*, 2019), 2024 near-miss replications reportedly finding a stronger self-reported urge, PEGI's own page and UK privacy guidance.
