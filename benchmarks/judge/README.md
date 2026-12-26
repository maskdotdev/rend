# Do bot measurements say anything about how good a game is?

**If you are going to rate the games, stop here.** Open `.rend/ranking/index.html`, not `variants.mjs`, `DO-NOT-OPEN-key.json` or the output of `measure.mjs`.

One person plays 23 variants of five existing games without knowing what was changed, and rates each from 1 to 7. The verdict then checks whether the measurements predict those ratings for variants, and for whole games, that were left out of the fit. It is built so that the measurements can fail. See [the quality gate](../../docs/frontier.md#the-quality-gate).

```sh
node benchmarks/judge/kit.mjs                    # build the page, the games and the key in .rend/ranking
node benchmarks/judge/measure.mjs                # let the bots play, about three minutes on twelve cores
node benchmarks/judge/verdict.mjs RATINGS.json   # compare the downloaded ratings with the measurements
node --test benchmarks/judge/test.mjs            # check the verdict on invented ratings, about 40 seconds
```

The first two build Blood for WebAssembly. The kit also needs Bun, and Riftfall's art needs `npm ci --prefix tools/art`.

**The kit** opens from disk and needs no server. Use Chrome for the rating, since Foxfire and Driftline need WebGL 2 and were fully checked only there. `--seed N` deals another order. Rebuilding with the same seed and sources gives the same kit. The names say only the group and the place in it. The build unpacks every finished file and stops if it finds a patch, an intent or a source path.

**The measurements** come from bots that may use only a game's keys, tick, restore, outcome and one progress number. [`bots.mjs`](bots.mjs) fixes the bots, the seeds and all eleven definitions. A hash of them goes into the results, and the verdict refuses results made under others. Each variant plays 12 seeds per bot. A stopped sweep continues where it was.

**The verdict** fits one ridge regression on all eleven measurements. To pass, it must beat the average rating, run length alone and, for held-out variants, the average of the same game. It must do so by a margin that survives resampling whole games, and beat 95% of the times the ratings are shuffled within each game. Otherwise it says "the metrics do not predict the ratings", or "too close to call" when they lead by less than the data can confirm.

## Limits

- One rater and 23 points from five games. Only a strong relation can pass. A failure means these measurements did not work here, not that none could.
- The bots read the world, not the picture. Variants that only remove feedback measure the same as the original. If the ratings differ there, no metric here can explain it.
- The planning bots try their plans on the real rules, so they foresee random events. The human-like one adds 250 ms of delay, late fingers and wrong keys, but still sees everything.
- The progress number for each game was chosen by hand, and scores are only roughly comparable between games. A run stops at two minutes, which cuts off most Riftfall wins.
- Every Foxfire variant, the original included, has one shared fix. Pressing jump and dash together on the ground could count a third jump, which the game's checkpoint refuses.
- Do not change a definition after seeing ratings. That would need new ratings.

Each variant is a few exact replacements in [`variants.mjs`](variants.mjs), applied to a private copy under `.rend/judge`. One that no longer matches stops the build. `embers/` is a deliberately dull game that serves as the control.
