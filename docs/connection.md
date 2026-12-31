# What a server does for the connection

[Typed worlds](worlds.md#keep-the-connection) · [All games and commands](games.md) · [The page's module](../platform/web/connection.mjs) · [An example server](../examples/server)

A game with [`"connection": true`](worlds.md#keep-the-connection) comes back by itself, repeats what must happen and knows the server's time. Any server can take part, in any language. These are all the rules.

One WebSocket goes from each page to the server. Each message is text, a JSON list that begins with a word.

| The page says | The server says |
| --- | --- |
| `["hello", {page, take, session, heard, …who}]` | `["welcome", {session, memory, time}]` |
| `["ask", page, n, upto, what]` | `["answer", page, n, answer]` |
| `["latest", at, what]` | `["say", what]` |
| `["ping", k, heard]` | `["pong", k, time]` |
| `["away", yes]` | |
| | `["over", why]`, then it hangs up |

1. **Greet.** `hello` comes first and brings whatever the adapter passes as `who`, such as a token. Find out who the player is and answer with `welcome`. `time` is your clock in milliseconds. If they may not play, say `["over", "refused"]`. Do not refuse with an HTTP error, because a page cannot read one and tries again.
2. **A player has one page.** Remember which page a player took last. `page` is its random name. If another page says `hello` with `take: true`, give it the player, say `["over", "elsewhere"]` to the page before and hang up on it. If it says `take: false`, it only comes back by itself, so say the same to this one. Once a player's page has been gone for ten minutes, any page may have them. A new line from the same page replaces its old one.
3. **Do each request once.** `page` and `n` together name a request, and it can come again on another line. Save the answer in one step with what the request changed. If it comes again, change nothing and send the saved answer. Do the requests of a page one after another. The page has every answer up to `upto`, so you can delete those. If a request comes that is not above `upto`, send `["answer", page, n]` without an answer. Keep the rest for a day.
4. **Say what you remember.** `memory` is the name of the place where the answers are, for example made once with the database table. Answers that only live in the process get a new name at each start. **If you cannot recognise a repeated request, leave `memory` out.** The page then repeats nothing, and the game hears that nobody knows. If you keep the answers for less than a day, say for how many milliseconds with `keeps`. The page sends nothing again that is older than half of it.
5. **Leave out what is late.** `at` is the moment by your clock when the player meant it. If that was more than a second ago, ignore the message. Let nobody steer on for longer than a second after their last `latest`.
6. **Answer every `ping` at once** with a `pong` that repeats its `k`, also while you work on something else. The page hangs up and comes back if it hears nothing at all for 8 seconds after a `ping`. Anything you say shows that the line is alive, so a `pong` may stand behind a lot of news on a slow line, but only for 30 seconds. After that the page hangs up whatever else you say, because without a `pong` it cannot tell whether you still hear it, and it leaves out most of what is `latest`. Before the first `pong` of a line it is more patient with each attempt that failed: up to 30 seconds of silence, and up to two minutes for the `pong`, so that a long greeting gets through.
7. **Hang up after 30 seconds of silence.** A page that somebody sees says something every 5 seconds. One in a pocket may not be able to tell you anything more. The last thing it says is `["away", true]`, and `["away", false]` comes when somebody looks again. Until then you can say less, or hang up sooner.
8. **Say things in order.** After a break the page sends the `session` that you gave it and how many `say` it `heard` in it. If you still have everything after that, answer with the same `session` and send the rest. If not, or if you don't want to keep anything, make up a new `session` and say everything anew. If the line is slow, leave out what the next message replaces.

Ignore words that you do not know.

## With a database

Rule 3 takes one table and one transaction. With PostgreSQL:

```sql
CREATE TABLE answers (player text, page text, n bigint, answer jsonb, at timestamptz DEFAULT now(), PRIMARY KEY (player, page, n));

BEGIN;
INSERT INTO answers (player, page, n) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING; -- waits while another line does the same
-- No row inserted: it was done. Read its answer, change nothing.
-- One row inserted: change what the request changes, here and nowhere else.
UPDATE answers SET answer = $4 WHERE player = $1 AND page = $2 AND n = $3;
COMMIT; -- only now send the answer
```

This server need not delete by `upto`. It deletes rows that are more than a day old. A refusal such as "too expensive" is an answer like any other, so save it as well.

## An example

[rules.mjs](../examples/server/rules.mjs) has the rules above in a hundred lines of Node, without a library. [socket.mjs](../examples/server/socket.mjs) is the WebSocket and [server.mjs](../examples/server/server.mjs) hands out the page. Copy them and change what you like.

```sh
./rend export GAME --target online
node examples/server/server.mjs GAME-SERVER.mjs .rend/exports/GAME/v1/online/site --keep state.json
```

What is played is a module of its own. The tests have two small ones: [a card market](../tests/games/market/server.mjs), where each sale must happen once, and [an arena](../tests/games/arena/server.mjs), where only the newest input counts.

```js
export function play({ state, say }) {
  state.coins ??= {}
  return {
    who: ({ token }) => names.get(token),       // the player, or nothing for somebody who may not play
    all: player => ({ coins: state.coins[player] ?? 0 }), // everything, for a page that begins anew
    ask(player, [what]) {                       // must happen, and happens at once
      state.coins[player] = (state.coins[player] ?? 0) + 1
      say(player, { coins: state.coins[player] })
      return true                               // the answer
    },
    latest(player, what) {},                    // counts only now
    left(player) {},                            // their line is gone
  }
}
```

The example writes its whole state into one file before it answers. That is right for a small game and slow for a large one. It runs in one process. With several, all of them need the same answer to who has a player and what was done.

## A server that speaks something else

Pass `speak` to `open`. It turns the frames above into yours and back, and the connection keeps the rest. It is called for every new line, so it can remember where a greeting stands.

```js
open({ url: "wss://old.example", speak(send, hear) {
  return {
    tell([kind, ...rest]) {                     // everything for the server
      if (kind === "hello") send(JSON.stringify({ login: rest[0].token }))
      if (kind === "ask") send(JSON.stringify({ id: `${rest[0]}-${rest[1]}`, do: rest[3] }))
      if (kind === "latest") send(JSON.stringify({ do: rest[1] }))
      if (kind === "ping") send(JSON.stringify({ beat: rest[0] }))
    },
    got(data) {                                 // everything from it
      const { hello, id, result, beat, news, time } = JSON.parse(data)
      if (hello) hear(["welcome", { time }])
      if (id) { const [page, n] = id.split("-"); hear(["answer", page, Number(n), result]) }
      if (beat) hear(["pong", beat, time])
      if (news) hear(["say", news])
    },
  }
} })
```

If this server speaks something longer or binary, [write the reading and writing in Blood](worlds.md#read-a-foreign-protocol-in-blood) and call it here.

A greeting may take several steps. Say `welcome` once all of them are done. News that comes before waits for it. Give it a `memory` only if the server recognises a repeated `id`. Some servers do so only if the whole message is the same, so keep with the `id` whatever else you number, and send the same again. Each `ping` needs its `["pong", k]`, so translate it into something that this server always answers. If your server tells its time with other messages and not with a pong, pass on `["time", milliseconds]` when you read one. If it says only in the end of the line why it hangs up, add `gone(code, reason)` beside `got` and hear `["over", "elsewhere"]` or `["over", "refused"]` there. Without it the page comes back by itself. `url` can also be a function that returns a socket, for one with headers or a protocol.
