# Input fixtures

Each file contains only the initial seed, the starting profile, run-length encoded key and pointer samples, the final world hash and a checksum. No world snapshot, player account or server response is stored here.

* `46-loss` and `46-win` share 4,987 inputs. At input 4,988 one knight dodges northeast six ticks before a Phase Lord charge. The other dies with the boss at 13 HP. Last Light can turn the loss into a practice victory with 13 HP.
* `pause-180` and `pause-6` put a blur and a canceled dodge exactly at the rewind and last-dodge boundaries. Take over with a strike and the knight should stay at x = 592.
* `left-before` and `left-after` contain the same inputs. The old dodge follows the sword east. The new one goes west.
* `echo-before` and `echo-after` contain the same Eclipse encounter. At 97 HP, turning the mark reduces the number of survivors from 13 to 11.

* `all-three` and `echo-fall` are RFR2 losses on seeds 3 and 21. Both can turn a lethal Echo back on the attackers six ticks before impact. Seed 3 also requires holding the queued westward dodge through a swing.

The two `before` recordings retain their original RFR1 header and result. Six recordings from the prototypes were verified under the new rules, then encoded as RFR2 with their existing inputs and final world hashes. Keep both versions. The automated comparison lives in [last-light.mjs](../last-light.mjs).
