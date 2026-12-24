// Host for a Blood game that exports rend_world(ticks, command, mut state, mut observation).
// One owner per pool. Rows are disjoint. The caller owns all three matrices,
// keeps them alive until close, and leaves them alone between launch and wait.
#ifndef REND_WORLDS_H
#define REND_WORLDS_H
#include <stdint.h>

typedef struct RendWorlds RendWorlds;
typedef struct {
    uint32_t *words;
    uint32_t columns; // row stride in 32-bit words, no padding
} RendRows;

// Each matrix must contain capacity rows. Observation word 0 receives the
// game's status, or UINT32_MAX for a trapped call. Reset that row before reuse.
RendWorlds *rend_open(uint32_t capacity, uint32_t jobs, RendRows commands, RendRows states, RendRows observations);
uint32_t rend_jobs(const RendWorlds *pool);

// Launch a prefix of the pool. Returns 0 for a busy pool or an invalid count.
// If provided, start is one read-only state row, separate from the matrices.
// Each worker restores it before the action. It must stay alive until wait.
// The owner participates in wait. With one job the entire loop runs there.
int rend_launch(RendWorlds *pool, uint32_t count, uint32_t ticks, const void *start);
void rend_wait(RendWorlds *pool);
void rend_close(RendWorlds *pool);

#endif
