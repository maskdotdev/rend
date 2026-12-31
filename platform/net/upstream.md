# What `quic` needs for a single-poller room server

`quic.patch` turns the locked `quic` package into one that a server can wait on alongside its other sockets in one poller, without polling every millisecond or spinning before each tick. `room_hall.blood` in `tools/export/projects/src/` applies it to a copy when a room, a lab or a check stages its sources. The package in the cache stays untouched. Once an upstream release of `quic` exposes these entry points, the patch can go.

## What the patch adds

- **Shared polling.** `Server.fd()` exposes the borrowed UDP socket descriptor, `Server.peer_count()` and `Server.has_events()` let callers skip idle work, and `Server.next_expiry_ns()` returns the earliest QUIC timer across active peers.
- **Poll-free step.** `Server.step(readable, now)` drains incoming packets only when `readable` is true, handles expired QUIC timers at `now` and flushes only peers marked dirty, without opening or waiting on `Server`'s own poller.
- **Zero-cost idle flush.** `Server.flush_all()` returns immediately when there are no active peers.
- **No 64 KiB datagram churn.** `Connection.recv_datagram` starts at 2 KiB and grows only if `BQ_ERR_BUF_TOO_SMALL`, and `Connection.recv_datagram_into` / `Server.recv_datagram_into` read straight into a caller-owned scratch slice without reallocating or zero-filling 64 KiB per datagram.
- **Cross-peer TX batching & cached timers.** `blood_quic_udp_send_multi` sends packets destined for multiple peers in one `sendmmsg` (or `sendmsg_x`) syscall, `Server.flush_all_at` accumulates all dirty peers into one batch, `ServerPeer` caches `next_expiry_ns()` to avoid scanning all peers over FFI on every wakeup, and `Server` allocates its TX/RX batch buffers and fallback poller lazily so an idle server uses neither memory nor an extra epoll fd.
- **One bad address ends nobody else's match.** An address comes out of a packet that anybody can forge, and no system sends to port 0. The original ends the whole server when such a send fails, and one forged first packet is enough. `blood_quic_udp_send_multi` counts that packet as lost, as on any network, and sends the rest. Only a broken socket is an error. `multi_tests.blood` has the test for it, which `./tools/checks/run rooms --lab` runs with and without the safeguard.

## Known in the original

The package's own test "live Server flushes MAX_STREAMS after draining FIN-only remote uni streams" fails in the container of the lab, with this patch and without it. All its other tests pass with the patch.
