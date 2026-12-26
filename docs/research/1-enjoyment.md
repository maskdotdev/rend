# Game enjoyment: what is measured, what holds up

Papers were opened unless marked *(abstract)* or *(secondary)*. The proposed measurements are inferences from this evidence. None has been validated as a fun score.

## 1. Difficulty: there is no magic success rate

**A 50% success rate is not a general optimum. Strong.**

- Easier won in a maths game. Across [10K and 70K sessions](http://web.archive.org/web/20250901071514/http://pact.cs.cmu.edu/pubs/Lomas,%20Forlizzi%20%26%20Koedinger%202013.pdf), "in almost all cases, subjects were more engaged and played longer when the game was easier". In the first experiment, targets with 63% success drew 34% more attempts than targets with 29%. Its easiest conditions stayed below 70%, so it could not locate a peak.
- An AI opponent set to lose, draw or win made no reliable difference to enjoyment (39.3, 38.2, 37.5) in a [preregistered study, n=311](https://pmc.ncbi.nlm.nih.gov/articles/PMC9890114/). Its follow-up ([n=309](https://spiral.imperial.ac.uk/server/api/core/bitstreams/e21a18de-baad-40a1-8c5a-e78733140a45/content)) found hard worse than balanced (34.1 against 37.7, p=.012), but easy (36.7) no different from balanced.

**Intermediate difficulty does win when players rate many levels. Moderate to strong, but correlational.** [Brändle, Wu and Schulz](https://pmc.ncbi.nlm.nih.gov/articles/PMC12488971/) found an inverted U in a puzzle game (376,341 votes), a racer (614,770) and a platformer (795,313).

- Difficulty was measured differently in each game. In the racer, level creators assigned it.
- The platformer broke the simple curve: at the easy end, players preferred simpler levels.
- Ratings there peaked where difficulty matched what the player expected.

**Closeness matters more than average success. Moderate.**

- In internet chess, "close games were more enjoyable than blowouts" and stronger opponents were more enjoyable than weaker ones ([abstract](https://doi.org/10.1177/0146167211427147)).
- In a sword game with a hidden human controlling the score, enjoyment was highest when players were *slightly ahead*. Later, 69% chose to replay the game they had won narrowly over the one they had won easily ([secondary](https://www.bps.org.uk/research-digest/why-risk-losing-more-fun-easy-win), first study n=72).
- An experiment on "close games" (n=6,511) found suspense beneficial, and another (n=5,065) found moderate novelty best ([abstract](https://repository.tudelft.nl/record/uuid:c8957097-737e-4587-9ec8-c42984c48957)).

**The "85% rule" is misapplied. Folklore as a fun rule.** The [paper](https://doi.org/10.1038/s41467-019-12552-4) *(abstract)* derives 85% accuracy as the fastest *training* rate for gradient-descent learners on two-choice tasks. It does not measure enjoyment.

**What to do:** report success by bot skill and attempt number, not one target. Look for outcomes that stay open late and are then narrowly won. Puzzle games need attempts per level, racers need gaps and position changes, and sandbox games may have no meaningful success rate.

## 2. Needs: competence and autonomy predict liking, but they are feelings

**Moderate.** In [Ryan, Rigby and Przybylski](https://selfdeterminationtheory.org/SDT/documents/2006_RyanRigbyPrzybylski_MandE.pdf):

- Across several games per person, both autonomy and competence predicted enjoyment (β=.76 each) and wanting to play again (.96 and .65).
- In the first study (n=89), only competence predicted *actually* continuing (β=.36). Autonomy did not (−.08).
- Relatedness mattered too, but among online multiplayer players.

**Limits.** Predictors and outcomes came from the same people at the same moment, which inflates agreement. The preregistered follow-up above found mastery related to enjoyment but not to playing again. State data cannot observe felt autonomy.

## 3. Curiosity, learning, suspense and surprise

**Curiosity was the best predictor found. Moderate.** In a [preregistered action RPG study, n=1,699](https://people.csail.mit.edu/dkao/pdf/3613904.3642656.pdf), curiosity had the strongest link to enjoyment (.75) and the only significant link to voluntary playtime.

- Feedback tied to *success* raised curiosity, competence and the sense of having an effect.
- Merely amplified feedback *reduced* all three.

**People track learning progress. Moderate for choice, weaker for fun.** With 382 people choosing among four learning tasks, models with a learning-progress term [fitted choices best](https://pmc.ncbi.nlm.nih.gov/articles/PMC8514490/). But people given no learning goal leaned slightly towards the *easiest* task.

**Suspense and surprise have usable definitions.** [Ely, Frankel and Kamenica](https://www.wiwi.uni-bonn.de/kraehmer/Lehre/TopicsWS14-15/Ely%20Frankel%20Kamenica%2014.pdf) say a period has more suspense "if the variance of the next period's beliefs is greater", and more surprise if the current belief is further from the last one. That paper is theory. The tests:

- **Feeling suspense: moderate.** The model was [tested against moment-by-moment ratings](https://www.pure.ed.ac.uk/ws/files/220200636/Suspense_journalppr_apa6.pdf) in a card game, with broad support.
- **Playing more because of suspense: weak there.** In the same paper, 80.2% against 73.7%, and 21.7% against 16.9%, chose another game. The authors call the effect "very small and not statistically significant".
- **Large field data: moderate.** In [2.8 million League of Legends matches](https://www.anderson.ucla.edu/sites/default/files/document/2024-06/PG2024%20BeliefsthatEntertain.pdf), average suspense went with *more* continued play and average surprise with *less*. A high average chance of winning went with less play. Winners played most when their starting chance was 57%. Losers showed no such peak. The outcome is another match within an hour, not enjoyment.

**Sport does not settle it.** A meta-analysis of 97 papers on uncertain outcomes and attendance "slightly favor[s] the loss aversion version", with "no consensus" ([abstract](https://doi.org/10.1177/15270025221091544)).

**What to do:** plot win probability over time and report suspense and surprise separately. Never reward total movement: random reversals would maximise it.

## 4. Popular design theories

| Theory | What was tested | Grade |
|---|---|---|
| Koster: fun is learning patterns | I found no direct test of the book. Learning-progress work above is a neighbouring idea, and a [theory paper](https://pmc.ncbi.nlm.nih.gov/articles/PMC9363017/) argues they align. | Weak to moderate, indirect |
| MDA | [The paper](https://users.cs.northwestern.edu/~hunicke/MDA.pdf) offers vocabulary. Its list of eight aesthetics "includes but is not limited to" those named. It reports no player study. | Useful language, untested as a model |
| Lazzaro's four keys | [Field observation](https://archive.org/stream/GDC2004Lazzaro/GDC2004-Lazzaro_djvu.txt) of 34 adults playing favourites. A later [scale partly based on it](https://pmc.ncbi.nlm.nih.gov/articles/PMC10527710/) ended with *one* dimension. | Weak |
| Malone: challenge, fantasy, curiosity | [Experiments removing features](http://www.hcs64.com/files/Malone-Heuristiques.pdf) one at a time. Fantasy helped boys (34.5 against 28.3 minutes) and hurt girls (19.8 against 29.8). | Moderate method, old and small samples |

Malone's lasting lesson is the method: remove one feature and compare. Theme can also reverse by audience, which no simulation will reveal.

## 5. Failure and near misses

**Some failure may help. Weak.** In [Juul's test](https://jesperjuul.net/text/fearoffailing/) of one prototype (85 players, 73 male), those who failed some and then finished rated it highest. The overall difference had p=.06. Players also preferred feeling responsible for failure. The groups were not randomly assigned.

**Near misses drive urge, not reliably enjoyment.**

- In Candy Crush ([60 recruited](https://pmc.ncbi.nlm.nih.gov/articles/PMC5445157/)), near misses were "the most frustrating of all outcomes" and produced the strongest urge to continue. **Moderate for urge.**
- Preregistered slot studies found more motivation, faster play and larger bets after near misses ([abstract](https://doi.org/10.1037/adb0000999)). An earlier [pigeon and human study](https://pmc.ncbi.nlm.nih.gov/articles/PMC7214505/) found no reinforcing effect.
- A racing-style video game study reportedly found no extra urge *(search summary only, full text not opened)*.

This is the clearest split between compulsion and enjoyment. **Never optimise near-miss frequency.**

## 6. Which questionnaire?

- **GEQ: avoid.** A validation with 633 people "found no evidence for the originally postulated 7-factor structure" ([abstract](https://doi.org/10.1145/3242671.3242683)).
- **PXI: best for diagnosis across many people.** It was validated with 529 participants ([abstract](https://doi.org/10.1016/j.ijhcs.2019.102370)), but is long for 20 games.
- **miniPXI: use selected items only.** Single-item reliability ranged from .51 to .83, with validity confirmed for nine of eleven constructs ([abstract](https://doi.org/10.1145/3549507)). Over [three weeks, n=100](https://www.arxiv.org/pdf/2407.19516), overall enjoyment was fairly stable (.704) and so was recommending the game (.791). The weakest construct was .365. In one puzzle game, challenge (.014) and mastery (.043) were essentially unrepeatable.
- **PENS and IMI:** too long to repeat 60 times.

These reliabilities describe differences *between people*. They do not show that one person can reliably separate 20 games, so you must measure that yourself.

**"Would you play again?" is useful but is not the same as enjoyment.** In Ryan's first study, enjoyment and stated wish to replay correlated .85, but enjoyment and actual continuation only .46. In the action RPG study, enjoyment did not predict playtime. Ask both.

**Are comparisons better than ratings?** Partly. Reviews by [Yannakakis and colleagues](https://yannakakis.net/wp-content/uploads/2018/11/ordinal-nature-emotions.pdf) report that rankings are more consistent and less affected by order. A [study of image quality](https://www.cl.cam.ac.uk/research/rainbow/projects/unified_quality_scale/perezortiz2019unified_quality_scale.pdf) found that the better method depends on the task and recommends a pilot. Neither accounts for our main cost, which is playing the game.

I simulated one rater ordering 20 games at equal play counts (two seeds, agreeing within about .02). Values are the average rank correlation with the rater's true order, at medium noise:

| Plays | Rating each play | Ranking blocks of four | Separate pairs |
|---|---|---|---|
| 40 | .84, or .79 if standards drift | .75, or .77 | .60 |
| 60 | .89, or .84 | .82 | .69 |
| 80 | .91, or .86 | .86 | .74 |

The simulation assumes equal noise per play for every method, so it does not show that ratings are psychologically better. It does show that isolated pairs waste plays.

## 7. Recommended blind session

**Play blocks of four. Rate each game after playing, then rank the four.** This gets both kinds of data from the same plays.

1. **Volume:** 60 plays, meaning 15 blocks with every game seen three times. At two minutes each that is two hours of play, plus answers. Split it over three days, with all 20 games each day. Use 80 plays if the pilot is noisy.
2. **After each play:** "How much did you enjoy that?" (1 to 7) and "How much do you want to play it again now?" (1 to 7).
3. **After each block:** rank all four by "Which would you choose to play again?", without ties.
4. **A real choice:** end each day with five free minutes on any game from that day.
5. **Order:** randomise it in advance. Balance each game's position in the block, avoid repeating opponents, and keep close variants apart. Do not choose pairs adaptively: [simulations](https://www.cambridgeassessment.org.uk/Images/296241-the-reliability-of-adaptive-comparative-judgment.pdf) show that apparent reliability above .8 "can even be obtained from random data".
6. **Blinding:** neutral names, the same launch screen, volume and time limit. The rater must not know the metrics, predictions or which variant was altered.
7. **Endings:** finish at a natural end soon after the time limit, and record win or loss. Moving the easy stretch to the peak and end made one of two casual games [more fun by 19 votes to 5](https://www.benlafreniere.ca/assets/papers/p5608-gutwin.pdf) with otherwise identical content.
8. **Controls:** include the known dull dodger and the known good roguelite. If the rater does not separate them, stop and investigate.

**Rater reliability.** Correlate the three days' orders with each other. By the standard formula, an average of .6 implies about .82 for the three combined, and .4 implies about .67. I suggest treating .6 as usable and below .4 as inconclusive. These cut-offs are my judgement. A consistent change across days may be novelty wearing off, which matters for replay, so report it rather than averaging it away.

**How many comparisons are enough?** A study of 101 datasets says [ten per item is generally sufficient](https://pmc.ncbi.nlm.nih.gov/articles/PMC12246014/), an earlier one says [10 to 14 for .70 and 26 to 37 for .90](https://doi.org/10.1080/0969594x.2019.1602027) *(abstract)*, and a stricter simulation [recommends 41](https://www.frontiersin.org/journals/education/articles/10.3389/feduc.2021.788202/full). These mostly concern several judges marking schoolwork. Our 15 blocks give nine per game, plus three ratings. They are not independent, so rely on the day-to-day check.

**The real limit is 20 games, not the number of comparisons.** In my simulation, assuming a good final order (.85), a metric whose true correlation is .7 is detected about 75% of the time if it is the only one tested. With ten metrics and a matching correction, that falls to 41%. At a true .5 it is 42% and 13%. Therefore:

- Name at most three primary metrics and their expected direction before anyone plays. Treat the rest as exploratory.
- Several variants of one game are not independent. Test within each family, and hold whole families out when predicting.
- A null result will not show that a metric is useless. A positive result describes this rater only, until others repeat it.

## 8. Ten most useful measurements

The grade is for the underlying idea, not for the measurement as a fun predictor. Warning signs are starting hypotheses to calibrate.

| # | Measurement | What to compute | Warning sign | Grade | Does not apply to / how to game it |
|---|---|---|---|---|---|
| 1 | Outcome still open | Win probability by tick, from many continuations with human-like bots. Share of the run spent between 20% and 80%. | Usually decided in the first third | Moderate | Sandbox, story. Gamed by rubber-banding or a coin flip at the end. |
| 2 | Suspense | Expected squared change in win probability at the next decision. Subtract sampling noise. | Flat near zero, or constant | Moderate for feeling, weak for replay | Relaxing games. Gamed by random high-stakes events. |
| 3 | Surprise and its source | Actual change in win probability, split into player choice, opponent and chance | Mostly chance, or large swings throughout | Moderate, *negative* on average in one game | Games of pure chance. Gamed by relabelling chance as choice. |
| 4 | Learning curve | Improvement across attempts, for bots that learn at limited rates | Flat from the start, or finished after a few tries | Moderate | Short toys. Gamed by a slow stat upgrade: hold player power fixed. |
| 5 | Success by skill and attempt | Pass rate per section, per skill level | Any section stuck near 0% for its target skill, or 100% for all skills throughout | Strong that no single target exists | Sandbox. Gamed by tuning to the bot. |
| 6 | Difficulty against expectation | Each section's difficulty minus the forecast from earlier sections | Unsignalled spikes | Moderate | Deliberate surprise. Gamed by a perfectly smooth, dull ramp. |
| 7 | Earned feedback | Strength of visual and sound events on success, failure and no effect | Same response whatever happens, or effects hiding the action | Moderate | Ambient toys. Gamed by louder success effects. |
| 8 | Responsibility for failure | On each loss, replay the last few seconds with other human-feasible inputs. Share avoidable, and how early. | Mostly unavoidable, or decided long before it is visible | Weak | Chance-led games. Gamed by obvious, trivial escapes. |
| 9 | Close wins against close losses | Final margin, separately for wins and losses, by skill | All blowouts. **Many close losses with few close wins is an exploitation alarm.** | Moderate | Non-competitive games. Gamed by faking the margin. |
| 10 | Novelty that needs a new response | New situations per minute in which the previously best policy performs worse | New art or enemies, but the old policy still works | Weak to moderate | Mastery games on a fixed track. Gamed by arbitrary rule changes. |

**Suggested primary three:** 1, 4 and 10. They cover tension, progress and variety. Measurements 1, 2, 3 and 9 all come from win probability, so they overlap. Check first that they separate the dull dodger from the roguelite.

**Two cautions on computing them.** A strong bot's win probability is not a person's belief: players cannot see hidden state and misjudge odds. And with N continuations, sampling alone adds about p(1−p)/N to a squared change for *each* estimate, so uncorrected suspense and surprise will reward noise.

## 9. Looked for and not found

- Any state-based measurement shown to predict enjoyment across different genres.
- A generally preferred success rate, or a validated threshold for suspense or closeness.
- A direct experimental test of Koster's book, MDA's eight aesthetics or Lazzaro's keys as separate factors.
- A study of one person's repeatability over about 20 short games, or ranking against rating at equal *playing* time.
- A single enjoyment item validated against logged replay days later.
- Full texts for the sword-game, "Is Difficulty Overrated?", GEQ and racing near-miss papers. Effect sizes there remain unchecked.
