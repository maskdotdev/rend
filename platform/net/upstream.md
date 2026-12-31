# What `quic` needs for a single-poller room server

`quic.patch` turns the locked `quic` package into one that a server can wait on alongside its other sockets in one poller, without polling every millisecond or spinning before each tick. `room_hall.blood` in `tools/export/projects/src/` applies it to a copy when a room, a lab or a check stages its sources. The package in the cache stays untouched. Once an upstream release of `quic` exposes these entry points, the patch can go.

## What the patch adds

- **Shared polling.** `Server.fd()` exposes the borrowed UDP socket descriptor, `Server.peer_count()` and `Server.has_events()` let callers skip idle work, and `Server.next_expiry_ns()` returns the earliest QUIC timer across active peers.
- **Poll-free step.** `Server.step(readable, now)` drains incoming packets only when `readable` is true, handles expired QUIC timers at `now` and flushes only peers marked dirty, without opening or waiting on `Server`'s own poller.
- **Zero-cost idle flush.** `Server.flush_all()` returns immediately when there are no active peers.
