# Recover a trade after a lost reply

This game fixture runs offline. From the repository root, run both checks.

```sh
./rend blood test tests/fixtures/trade
./rend blood run trade.main
```

[The recorded orders](orders.json) give item 42 to player 1 and then transfer it to player 2. Each row carries a room ID and the fields of a `rooms.Order`. Kinds 1 and 2 mean reward and trade. Their words are the item, previous owner and new owner. Owner 0 means an unclaimed drop. The answer has kind 3 and contains the item and the owner at commit time.

The pair of room ID and order number identifies the receipt. A retry must match the original request and returns the original answer even after the item moves again. Reusing the ID with different terms fails. Each accepted order publishes both inventories and its receipt together by replacing one file. On reopen, the store replays recorded orders and refuses a book that disagrees with its history.

The second check kills a real child process at each point below for both orders. It reopens the store before retrying, then retries twice and checks both inventories and the receipts after each attempt.

| Writer killed | Expected on reopen |
| --- | --- |
| Half the draft written | Previous state |
| Draft synced, before rename | Previous state |
| Just after rename | New state |
| Directory synced, before reply | New state |

Each trial uses a new temporary directory and a single writer. This tests process death on a local filesystem. Power loss, concurrent writers, reconnecting clients, production storage and the 10,000-order target remain separate work.
