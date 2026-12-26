# What makers did, in numbers, and what testing taught them

I opened every source linked here. "Hindsight" is a maker explaining later; "shipped" is a value in code or a technical write-up. Quotes marked † come from auto-captions, punctuation added.

## Main claims

1. **The makers with the most data still did not let it decide what was fun.** Slay the Spire, Clash Royale, Valve and Nintendo all kept human judgment last. *Moderate: four independent accounts.*
2. **The best dullness signal I found is a slow, safe strategy that wins.** Slay the Spire removed play that was "optimal but it's really really boring"†. A bot can look for that. *Weak evidence (one team), but directly testable.*
3. **Feel values are shipped numbers, not proven causes.** Loved games vary too much for them to score quality. *Moderate for the values, weak for their effect on enjoyment.*
4. **More juice is not better.** Two large experiments found harm from excess or amplification. *Moderate.*
5. **Loved games disagree on difficulty.** Slay the Spire players win about 9% of runs, while Crash was tuned so "everyone succeeded". No target win rate is defensible across genres. *Strong for the disagreement.*

## Moment to moment

**Halo's "30 seconds of fun" is usually quoted backwards.** Jaime Griesemer says people use it "to mean exactly the opposite of what I meant". The missing half was about changing environments, weapons and enemy mixes: "No 30 second stretch of Halo is ever repeated." The full idea was "a 3-second loop inside of a 30-second loop inside of a 3-minute loop that is always different" ([interview](https://www.engadget.com/2011-07-14-half-minute-halo-an-interview-with-jaime-griesemer.html)). *Hindsight, weak.*
- **Measurement:** cut runs into 3, 30 and 180 second windows, describe each by enemies, terrain, actions and events, and compute distance to the nearest earlier window. Warning: 30 second windows stop differing early.
- **Not for:** Tetris or time trials, where repetition is the point.
- **Gamed by:** reskins and random props. Count a difference only if it changes which input is best.

**Doom (2016) limits how many threats act at once.** Attackers need a token, and harder settings have more tokens. Without the limit, players face "volleys of attacks that have no rhythm or predictability"†. The glory kill also changed: invincibility "wasn't enough" because of damage just afterwards, so new enemy attacks now pause ([GDC talk](https://www.youtube.com/watch?v=2KQNpQD8Ayo)). *Weak to moderate.*
- **Measurement:** count simultaneous attacks. From one restored state, compare using and skipping a move the game encourages. Warning: using it survives less.
- **Gamed by:** making that move free, which makes it dominant.

**Dead Cells tuned around fight length.** Its designer describes each combat as about two seconds, one second for a risky heavy weapon and three or four for safe ones† ([talk](https://www.youtube.com/watch?v=OfSpBoA6TWw)). Risk buys time. *Weak.*

**Downwell put several jobs on one button.** Shooting attacks and also steers the fall. A stamina wait "broke the tempo", so landing refills instantly. The combo system returned after its maker noticed they were chaining enemies for fun, unrewarded ([talk report](https://www.thumbsticks.com/gdc-2016-ojiro-fumoto-on-polishing-downwells-gun-boots/)). *Weak.*
- **Measurement:** in human recordings, look for repeated unrewarded behaviour. Bots cannot supply this.

**Canabalt is the most useful runner reference.** [Tuning Canabalt](https://www.gamedeveloper.com/design/tuning-canabalt) gives shipped values:

| Item | Value |
|---|---|
| Speed | 100 to 800 px/s, with falling acceleration |
| View at top speed | 480 px, so at least 0.6 s of warning |
| Stumble | Speed cut by 30% |
| Largest gap | About two thirds of horizontal speed, so one stumble is usually survivable |
| Special rooftop | Every 3 to 8 buildings, roughly 10 s of "rest" between crises |
| Forgiveness | 8 px past each roof edge; 2 px tall obstacle hitboxes |

The author says it "was not engineered in a deliberately analytical way"; values were tried until they felt right.

## Feel in frames

| Game | Shipped value | Source |
|---|---|---|
| Celeste | Late jump 0.1 s (6 frames at 60 fps); corner correction 4 px; dash freeze 0.05 s; explosion launch freeze 0.1 s | [Player.cs](https://github.com/NoelFB/Celeste/blob/master/Source/Player/Player.cs) |
| Dead Cells | "two or three frames"† of late jump; teleport when about 5 px short | [talk](https://www.youtube.com/watch?v=OfSpBoA6TWw) |
| Vlambeer | Pause of "20 milliseconds or something"† on a hit | [talk](https://www.youtube.com/watch?v=AJdEqssNZ-U) |
| Smash Bros., 15% hit | 8 frames in Melee, 15 in Ultimate | [SmashWiki](https://www.ssbwiki.com/Hitlag) |
| Street Fighter 6, Ryu standing punches | Active from frame 4 light, 6 medium, 10 heavy | [Capcom](https://www.streetfighter.com/6/character/ryu/frame) |

**They disagree.** Hit pauses here run from about 20 to 250 ms. The consistent pattern is scaling with impact, not a correct length.

**Forgiveness depends on what the challenge is.** Dead Cells asked "Is the player meant to die doing this?" and removed failure where the answer was no. This let the team make combat harder ([write-up](https://www.gamedeveloper.com/design/the-secrets-of-dead-cells-smart-constraints-unlocking-the-vault-3)).

**Evidence on late jumps and buffering is thin.** A [student thesis](https://www.diva-portal.org/smash/get/diva2:1751137/FULLTEXT01.pdf) had 12 people play with and without both (83 ms and 150 ms). All 12 preferred the controls of the assisted level. Enjoyment on a -3 to 3 scale rose from 1.55 to 2.00 in one comparison, but only 1.83 to 1.89 in the other. No significance test. *Weak.*
- **Measurement:** row 4 below, for actions that are not the challenge.
- **Not for:** rhythm games.
- **Gamed by:** huge windows. Also check that random timing fails.

**Juice.**
- [Kao 2020](https://web.archive.org/web/2022/https://www.sciencedirect.com/science/article/pii/S1875952118300879) (n=3,018) compared four versions of one action RPG. Both none and extreme reduced play time, experience, motivation and performance against medium and high.
- [Kao et al. 2024](https://people.csail.mit.edu/dkao/pdf/3613904.3642656.pdf) (n=1,699, pre-registered) found amplification *lowered* felt competence (-0.43) and had no direct effect on enjoyment. Feedback tied to success raised competence (+0.45). Enjoyment did not predict voluntary play time, while curiosity did.
- [Juul and Begy](https://www.jesperjuul.net/text/juiciness.pdf) found a non-significant rating gain (3.26 to 3.74 of 5, p=.20).

*Moderate: some feedback beats none, excess hurts, and feedback should mark success.*
- **Measurement:** row 9 below.

## Difficulty, pacing and retry

**Left 4 Dead changes pacing, not strength.** Valve's [slides](https://steamcdn-a.akamaihd.net/apps/valve/2009/ai_systems_of_l4d_mike_booth.pdf) estimate each survivor's intensity from damage, incapacitation and nearby kills. Threats build to a peak, hold for 3 to 5 seconds, fade, then relax for 30 to 45 seconds or until the team moves on. "Amplitude (difficulty) is not changed, frequency (pacing) is." Valve published no comparison. *Shipped values strong, effect on enjoyment weak.*

**Other rhythms are shorter.** Pac-Man alternates 7 s of retreat with 20 s of chase, shrinking to 5 s from level 5 ([Pac-Man Dossier](https://pacman.holenet.info/)). Canabalt rests about 10 s. Alternation is shared; the period is genre specific.
- **Measurement:** at each tick, roll a human-limited bot forward and record its chance of dying within a few seconds. Report peak count, peak length and rest length.
- **Not for:** games like Super Hexagon, intense throughout and very short.
- **Gamed by:** a timer that switches enemies off. Rest should contain a choice.

**Adaptive difficulty: popular, mixed evidence.**
- Crash gave struggling players a shield, slowed the boulder and added checkpoints ([Jason Rubin](https://all-things-andy-gavin.com/2011/02/07/making-crash-bandicoot-part-6/)). *Hindsight.*
- Hades' optional God Mode starts at 20% damage resistance and adds 2% per death. Greg Kasavin doubts it transfers: "It's not a one size fits all solution" ([report](https://caniplaythat.com/2021/08/11/hades-god-mode-explained-by-supergiant-games/)).
- Halo's designer rejects it: "it doesn't make itself easier if you suck".
- An [EA match-three A/B test](https://web.archive.org/web/2020id_/http://papers.www2017.com.au.s3-website-ap-southeast-2.amazonaws.com/companion/p465.pdf) raised rounds by 4.4 to 7.9% and minutes by 4.4 to 9.0%. That is engagement, not enjoyment, and the lever was chosen to go unnoticed.
- A [31-person shooter study](https://www.mdpi.com/2813-2084/3/2/12) found "no significant differences in player preferences".

*Moderate for small engagement gains in one genre; unsupported as a general route to enjoyment.*

**Difficulty and quitting are related, but not simply.** Across 168 Angry Birds Dream Blast levels, pass rate barely tracked overall churn (Spearman -0.144). It tracked churn among people who left *without finishing* the level (-0.586) ([Roohi 2020](https://arxiv.org/pdf/2008.12937)). A follow-up found an agent's *best* runs predict human pass rates better than its average ([Roohi 2021](https://arxiv.org/pdf/2107.12061)). *Moderate, one puzzle game.*

**Simulated difficulty works for tiny action games.** A Flappy Bird bot with human limits agreed with 20 players' difficulty rankings 77.9% of the time. Measured limits were 288 ms reaction and 36 to 61 ms timing error ([Isaksen 2015](http://www.nealen.net/papers/exploring-game-space-FDG2015.pdf)). *Moderate for difficulty. Silent on fun.* Use these values as the default Rend bot.

**Telegraphs.** A practitioner [rule](https://gdkeys.com/keys-to-combat-design-1-anatomy-of-an-attack/) is about 250 ms of reaction plus the time the defensive move needs. *Weak.*
- **Measurement:** row 5 below.
- **Not for:** patterns meant to be memorised, or fast attacks that punish a risky position.

**Retry and run length.**

| Game | Value |
|---|---|
| Super Meat Boy | Respawn "almost instantaneous", tiny levels, goal in sight ([McMillen](https://www.gamedeveloper.com/game-platforms/-i-super-meat-boy-i-s-mcmillen-explains-why-so-hard-)) |
| Super Hexagon | Fast restart; music resumes at a random point so death "doesn't feel like a loss" ([Cavanagh](https://www.engadget.com/2012-09-21-terry-cavanagh-goes-inside-super-hexagon.html)) |
| Dead Cells | About 10 s from death to play, no stats screen† |
| OutRun | About 2:40 per play, set by a target of 200 plays per day ([Suzuki](https://www.phantomriverstone.com/2022/03/interview-with-yu-suzuki-arcade1up.html)) |
| Spelunky 2 | A full run in "an hour tops" ([Yu](https://mossranking.com/news/202)) |
| Slay the Spire | Winning runs average 58 to 69 minutes by character ([18M runs](https://foxrow.com/slay-the-spire-statistical-analysis)) |

OutRun's length was a revenue decision. Cavanagh also warns that "some games have very good reasons for not restarting instantly" ([interview](https://www.gamedeveloper.com/design/road-to-the-igf-em-super-hexagon-em-)). Trackmania lists "easy respawn" in its [first pillar](https://news.ubisoft.com/en-us/article/2TT6868Gzx9cZpbqOVXCJn/trackmania-nations-remake-revealed). *Moderate as consistent practice, no experiment found.*

**Close finishes.** In a head-to-head experiment, 69% chose to replay the game they won *narrowly* over the easy win ([report on Abuhamdeh et al.](https://www.sciencedaily.com/releases/2014/09/140903105443.htm); I could not open the paper). *Moderate for contests, untested for solo games.*

## Meaningful choice

**Slay the Spire is the best documented case.** Its two main signals were how often a card is picked when offered (too low and it is "basically not a card in our game") and how often it appears in winning decks ([interview](https://www.gamedeveloper.com/design/how-i-slay-the-spire-i-s-devs-use-data-to-balance-their-roguelike-deck-builder)). The [GDC talk](https://www.youtube.com/watch?v=7rqfbvnO_H0) adds:
- **Win rates mislead.** Madness looked far too strong because players usually got it late in the final act, when they were already winning.
- **A few obsessive testers** dominated the averages.
- **Equal strength was not the goal.** Each card should be reasonable "a certain percentage of the time".
- **Slow, safe, optimal play was cut hardest**, such as farming healing.

Rend can avoid the Madness error: restore the same state, force each option, and compare outcomes.

**Loved does not mean winnable.** In community analysis of studio data, 9% of 18 million runs were wins, and [first runs won 9.6%](https://foxrow.com/slay-the-spire-first-run-winrate). *Strong for the rate.*

**Clash Royale agrees.** Its designer looked mostly at use and win rates, but said balance "really boils down to intuition" and play ([interview](https://www.gamedeveloper.com/design/-i-clash-royale-i-s-card-balancing-guru-leans-less-on-metrics-more-on-design-intuition)). A later colleague likes many cards at 7 to 9% usage ([Q&A](https://web.archive.org/web/2026/https://royaleapi.com/blog/card-balance-with-supercell)).

**Removing an action is a known method with a known limit.** [Restricted play](https://homes.cs.washington.edu/~zoran/jaffe2012ecg.pdf) notes that every chess piece should matter, while shooters let players pick a favourite weapon, so "no one weapon should be essential". This may explain our roguelite result: low loss from removing one attack can mean healthy substitutes. Remove *groups*, and check whether play changes, not only whether the bot wins.

**Vampire Survivors.** Luca Galante settled on three to four level-up options: two felt too few, more felt overwhelming. The chest was inspired by a slot game's jingle ([interview](https://www.androidpolice.com/vampire-survivors-developer-interview/)). *Weak.* Treat chest spectacle as a compulsion risk.

## Playtesting practice

- **Valve:** "Game designs are hypotheses. Playtests are experiments." The goal is fun, "not game balancing". "Nothing beats direct gameplay observation"; averages hide extremes ([Ambinder 2009](https://media.gdcvault.com/gdc09/slides/GDC09_Ambinder_ValvesApproach.pdf)).
- **Microsoft:** 25 to 35 people played the first hour and answered a questionnaire. In 2001 the group tested about 6,500 people on about 70 games ([Fulton](https://www.gamedeveloper.com/design/beyond-psychological-theory-getting-data-that-improves-games)).
- **Fixing between testers:** on the Age of Empires II tutorial, 30 of 31 problems were fixed over six revisions, and 6 of 36 fixes needed another ([RITE paper](https://www.jpattonassociates.com/wp-content/uploads/2015/04/rite_method.pdf)).
- **Bungie:** over 3,000 hours from about 600 players of Halo 3, with deaths mapped to the square foot ([Wired, via ABC](https://abcnews.com/Technology/story?id=3506473)). This located problems; it did not score fun.
- **Nintendo:** Shigeru Miyamoto watches staff play in silence, looking for "where did a player really get hooked and where did she get bored?" ([Iwata](https://mcvuk.com/business-news/publishing/nintendo-president-details-miyamotos-approach-to-development/)).
- **Supercell:** of ten games, seven died in prototype, two in soft launch and one shipped ([Dower](https://www.gamedeveloper.com/business/quality-is-worth-killing-for-supercell-s-ruthless-approach-to-production)). Long-term retention decided. It killed Smash Land and Rush Wars while calling them "very polished fun games" ([Paananen](https://supercell.com/en/news/10-learnings-10-years/7436/)). That suits multi-year businesses, not our games.

## Implications for Rend

- **Report shapes, never a fun score.**
- **Test the boring winner first.** It might catch the dull dodging game where skill ladders failed. This is my hypothesis.
- **Let authors declare the challenge.**
- **Ask the blind rater to mark *when* they got bored**, then compare that moment with the traces.

## Ten most useful measurements

| # | Name | Compute | Warning sign | Grade | How it is gamed |
|---|---|---|---|---|---|
| 1 | Boring winner | Search for policies maximising win rate while minimising input variety, risk and events | A slow or repetitive policy wins as often as the best active one | Weak, high value | Punish idling with a timer and leave play dull |
| 2 | Forced-choice value | From one restored state, force each option and compare outcomes | One option best in nearly all states, or all options equal | Moderate | Add situational but uninteresting counters |
| 3 | Human-limited difficulty curve | Survival by time or score with 288 ms delay and 36 to 61 ms error | Impossible, trivial, or a sudden cliff | Moderate | Tune to the bot; difficulty is not fun |
| 4 | Avoidable by a few frames | Shift inputs before each death by up to 6 frames | Many 1 to 3 frame deaths outside the declared challenge | Weak to moderate | Oversized windows |
| 5 | Cue to last escape | Time from visible cue to last saving input | Under about 290 ms plus motor error on first meeting | Moderate for the limit, weak as a rule | Slow every attack |
| 6 | Danger rhythm | Short-horizon death chance by tick; peaks and rests | Flat trace | Weak to moderate | Scripted on/off waves |
| 7 | Situation novelty | Distance between 30 s windows, counted only if the best input changes | Novelty stops early | Weak | Random noise |
| 8 | Death to control | Ticks and inputs from death to play, plus progress lost | Far longer than the attempt it follows | Moderate as practice | Instant restart into dull play |
| 9 | Success-linked feedback | Difference in feedback between success and failure; threat pixels hidden | No difference, or threats hidden at decision time | Moderate | Celebrate trivial success |
| 10 | Close finish | Spread of outcome margin and late win probability | Most runs decided long before they end | Moderate for contests | Rubber-banding |

## Looked for and not found

- Any maker's metric that predicted enjoyment well enough to replace people.
- A controlled test of retry time, hit pause or screen shake; an adequately sized test of late jumps.
- Measured telegraph lengths for Hollow Knight, Cuphead or Dead Cells.
- Official Resident Evil 4 rank values; Super Meat Boy's exact respawn time; Supercell's retention thresholds.
- Playtest data behind Hades, Burnout or Spelunky.
- Evidence that World 1-1 was tuned by watching players.
- Dong Nguyen's own account of tuning Flappy Bird.
- Tetris evidence beyond [fan-documented rules](https://tetris.wiki/Tetris_Guideline): 0.5 s before a piece locks and shuffled bags of seven.
- Camera and sound: I did not search these separately, so treat them as uncovered.
