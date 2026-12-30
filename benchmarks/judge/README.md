# Do bot measurements say anything about how good a game is?

**If you are going to rate the games, stop here.** Open `.rend/ranking/index.html`, not `variants.mjs`, `DO-NOT-OPEN-key.json` or the output of `measure.mjs`.

One person plays 23 variants of five existing games on three days, without knowing what was changed, and rates each one every day. Then we test whether three predictions, fixed before the first rating, say anything about those ratings. They can fail. See [the quality gate](../../docs/frontier.md#the-quality-gate) and [the test of these ideas](../../docs/fun.md#the-test-of-these-ideas).

The experiment is paused. Its games, kit, bot definitions and checks are preserved together at commit `742541f`. Some of those games have since been retired. Changing the lineup would require a new study and new ratings.

## Reproduce the original study

Run the commands below from the repository root. The historical kit needs Bun. The kit, the measurements and the last test build Blood for WebAssembly.

```sh
git worktree add --detach ../judge 742541f
cd ../judge
npm ci --prefix tools/art
node benchmarks/judge/kit.mjs                    # build the page, the games and the key in .rend/ranking
node benchmarks/judge/measure.mjs --quiet        # let the bots play, about 26 minutes on seven cores
node benchmarks/judge/verdict.mjs RATINGS.json   # compare the downloaded ratings with the measurements
node --test benchmarks/judge/test.mjs            # check the verdict and the kit on invented raters
node --test benchmarks/judge/test-bots.mjs       # check the bots and predictions on tiny invented games
node --test benchmarks/judge/test-games.mjs      # check on the real games that the bots see no further than a player
```

All file names below refer to that checkout. Keep the files from a given run together when evaluating saved ratings.

## The rating

The kit opens from disk and needs no server. Use Chrome, since Foxfire and Driftline need WebGL 2 and were checked only there. A day takes about 40 minutes and can be stopped and resumed in the same browser.

- Every variant is played once a day. Each day deals its own order of games and of variants in a game, and no variant or game keeps its place.
- After each play: "How much did you enjoy that?" and "How much do you want to play it again now?", from 1 to 7. When it got dull and a note are optional.
- After each game's variants, they are put in order from most to least wanted.
- The day ends with up to five minutes of free play. What was picked and for how long is recorded.
- Two days on one date bring a warning and are allowed. An unfinished third day still gives a usable file.

`--seed N` deals other orders. The same seed and sources give the same kit. The build unpacks every finished file and stops if it finds a patch, an intent, a source path or, on the page, a hint that games return. A name such as 2C gives only a place, and means another game the next day. Someone who reads the page's source can see that three names share one file.

## The bots

A newcomer, a regular and an expert follow [the specification](../../docs/research/3-humanlike-bots.md#6-specification-hands-and-eyes-bot-60-hz) as far as a game's few public functions allow. The table `HUMAN` in `bots.mjs` holds every value with its source, or says "judgement".

- **Hands.** Keys follow the picture 0.33, 0.28 and 0.25 seconds late, screen and keyboard included. Decisions come every 133 ms. A press that the last plan already contained is anticipated and gets the timing error of the click model. A new one is a reaction, with a wider error that leans late. Presses of one key are 150 ms apart at least, some fast ones fail, and some hit the wrong key until the bot notices.
- **Knowledge.** The newcomer compares 8 plans over one second, the regular 16 over 1.5 and the expert 24 over two. Each misjudges plans, the newcomer most.
- **Sight.** No plan may use what a player could not know. `variants.mjs` declares this per game. Quiver and Riftfall draw their unseen future again before each decision. The seed fixes the whole course of the others, so plans stop at the edge of the picture. `test-games.mjs` changes the course beyond that edge and requires the same keys until the change is on screen.

Not modelled, because nothing tells a bot what is drawn where: telling similar things apart, tracking several things, crowding, contrast, gaze, misjudged speed, aiming early in a window, and learning an attack by meeting it.

## The three predictions

`predictions.mjs` defines them. For each one, higher means more wish to play again.

1. **Tension.** The share of the run in which the regular's chance lies between 20% and 80%. At 10 moments in each of 12 runs, it plays on 24 times. Success is a win, or a score above its own median where it wins less than 20% of its runs. Counting moments would mostly measure sampling noise, so this finds the spread of true chances that best explains all the counts (nonparametric maximum likelihood) and reports the part between the lines. In Embers, Foxfire and Driftline the future it plays is the real course, which the bot cannot see but which is not drawn again.
2. **New lessons.** What a simple player trained on the first third of runs loses in the last third against one trained there. This player remembers moments as a coarse 16 by 9 picture and what moved in it. In a new moment it recalls the 15 most similar ones from other runs and presses what did best there. The scale runs from 0 for a random key to 1 for always the best one. For the two stage games the picture is their list of draws, without the backdrop.
3. **Mastery.** Over every pair of an expert run and a newcomer run, the share that the expert wins minus the share it loses. It compares order only, because scores of different games have different units. It cannot rise once the expert always wins.

Each must beat three baselines from the regular's runs: run length, win rate and events a minute. Foxfire and Driftline report events. For the other games, a tick on which one of the game's running totals rises stands in, such as hits, shots or kills. Totals that rise on most ticks are clocks and do not count.

Everything else is exploratory. A hash of the bots, the definitions and each game's declarations goes into the results, and the verdict refuses results made under others.

## The verdict

1. **The rater.** The wish to play again is compared between days. If the days correlate by less than 0.4 on average, the ratings are too noisy to judge and it stops there. The limit is a judgement. Agreement per game is shown too, but rests on four or five variants.
2. **Each prediction alone.** Inside games, it must fit better than every baseline and still add to it, by more than ratings shuffled within each game do. Because there are three predictions, luck may do as well in only 1.7% of the shuffles. For a game left out, a line fitted to the other games must miss by less than the average rating and every baseline. Only a prediction that passes both holds.
3. **Exploratory.** Correlations of all metrics, one regression over all of them, the rankings and the free choices. These can suggest a next experiment and confirm nothing.

On invented raters, one who strongly follows a prediction confirmed it in all of 40 trials. A taste that a prediction only half explains was confirmed in 67 of 100. Random raters were stopped as too noisy, and steady raters with unrelated tastes or a preference for a baseline confirmed nothing in 580 trials.

## Limits

- **A pass describes one person.** A failure means these measurements did not work here, not that none could.
- The bots read the world, not the picture. Only the simple player of new lessons looks at a coarse picture. If ratings differ between variants that change nothing but the picture, the other metrics cannot explain it.
- The simple player of the second prediction is weak. In three of the five original games it hardly learned the right answers, or did worse than a random key, so its value there is mostly noise. Pairs whose rules are the same and whose pictures differ came out up to 0.16 apart. The results list how well it did as `learned`. We saw this after fixing the definition and left it alone, so a failure of this prediction says little about the idea.
- The progress number for each game was chosen by hand. A run stops at two minutes, which cuts off many Riftfall runs.
- The newcomer, regular and expert were never compared with real players. Do not quote their win rates.
- Do not change a definition after seeing ratings. That would need new ratings.

Each variant is a few exact replacements in `variants.mjs`, applied to a private copy under `.rend/judge`. One that no longer matches stops the build. `embers/` is a deliberately dull game that serves as the control.
