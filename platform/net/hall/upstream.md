# What `http.h3` needs for WebTransport

`webtransport.patch` turns the locked `http.h3` into one that can serve WebTransport. `room_hall.blood` in `tools/export/projects/src/` applies it to a copy when a room, a lab or a check puts its sources together. The package in the cache stays as it was. Nothing of it has been sent upstream. Once a release of the package can do what this page lists, the patch can go.

## What the patch adds

- **The offer.** `Settings.webtransport` sends the settings of draft 02 (`0x2b603742`) and draft 07 (`0xc671706a`). Both work with the QUIC that the package already uses. `Server.peer_settings_sent` keeps every setting of the peer, also unknown ones, because they say which draft a browser speaks.
- **Streams.** The type `0x54` for one direction and the signal `0x41` for both, each with the number of its session. The shipped package drops the first and takes the second for a damaged request, so a browser waits for an answer that never comes.
- **Endings.** Codes of an application are mapped to those of HTTP/3 and back, for a reset and for a stop. When the session ends, its streams end with `0x170d7b68`. A stream of a session that is not open is refused with `0x3994bd84`.
- **Closing.** `CapsuleReader` cuts capsules out of the CONNECT stream, `encode_webtransport_close` and `decode_webtransport_close` handle code and reason, and `Server.webtransport_end` answers a peer that closed.
- **What got lost on the way.** `quic.Server` keeps 65,536 events and drops the oldest without a word. `Server.last_drained` says how many the last turn took out, so that whoever serves can tell a flood and end it.
- **Ten tests**, which split every message at every byte.

## What upstream would still need

- **The client.** Only `Server` can open and write such streams. `State` handles both roles, `Client` and `Connection` have no functions for it.
- **Newer drafts.** From draft 13 on a session has flow control of its own (`0x2b61`, `0x2b64`, `0x2b65` and their capsules), other settings (`0x14e9cd29`, from draft 15 `0x2c7cf000`) and the token `webtransport-h3` from draft 15. They also rely on `RESET_STREAM_AT`, so that the number of the session arrives even if its stream is broken off at once. That has to come from QUIC.
- **Early streams.** A stream that overtakes the CONNECT request is refused here. The drafts allow a server to keep a few of them until the request arrives.
- **An event for the end of a session.** Here the application reads the capsules itself.
- **Room to write.** `quic` says when a stream can take more, `http.h3` does not pass it on.

## A flaw in `quic`

`Server.server_ingest_packet` in `endpoint.blood` calls `remove_slot` as soon as a packet ends the connection. Everything that arrived just before and that nobody has read yet goes with it. Firefox ends its connection 0.4 ms after the capsule with its goodbye, so code and reason are often gone before the application can ask for them. The package should keep what it has already confirmed until the application has read it, or hand it over with the event about the end.

## A flaw in Chromium

Chromium 151 can lose the whole tab when a stream of the server ends right before its session. The renderer reads at address 0 in `ReadableByteStreamController::error`, called from `IncomingStream::ProcessClose`, because the news about the stream arrives without an end and outside of any script. `./rend blood run net_browser.main -- ends` shows it on a line that loses 5% of its packets:

| How the session ends | Pages that died | Sessions |
| --- | --- | --- |
| a last word and at once the end, every stream still open, as rooms do it | 0 of 16 | 5,000 |
| the page hangs up first | 0 of 11 | 3,498 |
| the server ends the whole connection without a goodbye | 0 of 9 | 2,006 |
| the server finishes its streams and then ends the session | 6 of 6 | 54 |
| the server ends it while a two-way stream of the page is open | 8 of 8 | 179 |

Waiting with breaking off the streams until the browser has answered is no way out. Then 5 of 5 busy pages died in 561 sessions. So `Server.webtransport_end` breaks them off in the same moment, and nobody should change that without playing `ends` again. This has not been reported to Chromium.

## What browsers speak

All of them use the same bytes on a stream, whatever the draft. They differ in the settings and in the header of the request.

| Browser | What it sends | What it takes |
| --- | --- | --- |
| Chromium 151 | setting `0x2b603742`, header `sec-webtransport-http3-draft02: 1` | draft 02 |
| Firefox 162 | the same | draft 02 |
| WebKit 26.5 of Playwright | settings `0xc671706a` and `0x14e9cd29`, flow control of draft 13 (`0x2b61` 8 MiB, `0x2b64` and `0x2b65` 100), no header | draft 07. It also offers draft 14, which nothing here can answer |

Taking one setting out of the server at a time proves it. Without `0x2b603742` Chromium and Firefox refuse the session and WebKit opens it. Without `0xc671706a` it is the other way round. A server therefore needs both to reach all three.

WebKit also ends the connection when it hears of a new limit for a stream that it has already finished. `bq_stream_read` in `quic` sends such news for every stream whose end it has not seen, so a server for WebKit needs a window per stream that is larger than any short stream. `transport()` in `src/hall.blood` has it.

What else is worth knowing about them is in [the lab's page](../../../benchmarks/net/browser/README.md).
