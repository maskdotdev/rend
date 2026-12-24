// Run the actual host under sanitizers without needing to instrument the compiler runtime.
#include "worlds.h"
#include "world.h"
#include <assert.h>
#include <errno.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdio.h>

static _Thread_local int registered, trapped;
static atomic_int threads;

int32_t game_thread_enter(void) {
    assert(!registered);
    registered = 1;
    ++threads;
    return 0;
}

void game_thread_leave(void) {
    assert(registered);
    registered = 0;
    --threads;
}

int32_t game_last_trap_code(void) { return trapped; }

uint32_t rend_world(uint32_t ticks, const uint32_t *command, size_t n,
                    uint32_t *state, size_t m, uint32_t *out, size_t k) {
    assert(registered && n == 1 && m == 2 && k == 3);
    assert(state[0] == *command);
    if (*command % 13 == 0) sched_yield();
    out[1] = state[1] += ticks;
    out[2] = *command;
    trapped = *command % 7 == 0;
    return trapped ? 0 : *command % 3;
}

enum { N = 67 };
static void exercise(unsigned jobs) {
    uint32_t command[N], state[N][2] = {0}, out[N][3] = {0}, sum[N] = {0};
    for (unsigned i = 0; i < N; ++i) state[i][0] = command[i] = i + 1;
    RendRows a = {command, 1}, b = {state[0], 2}, c = {out[0], 3}, bad = {NULL, 1};
    assert(!rend_open(0, jobs, a, b, c) && errno == EINVAL);
    assert(!rend_open(N, 0, a, b, c) && errno == EINVAL);
    assert(!rend_open(N, jobs, a, bad, c) && errno == EINVAL);
    assert(!rend_open(N, jobs, a, b, (RendRows){out[0], 0}) && errno == EINVAL);
    RendWorlds *pool = rend_open(N, jobs, a, b, c);
    assert(pool && rend_jobs(pool) <= N && rend_jobs(pool) <= jobs);
    rend_wait(pool);
    assert(!rend_launch(pool, 0, 1, NULL) && !rend_launch(pool, N + 1, 1, NULL));
    for (unsigned tick = 1; tick < 2001; ++tick) {
        unsigned n = 1 + (tick * 17) % N;
        assert(rend_launch(pool, n, tick, NULL));
        assert(!rend_launch(pool, n, 42, NULL));
        for (unsigned i = 0; i < n; ++i) sum[i] += tick;
        rend_wait(pool);
        for (unsigned i = 0; i < N; ++i) {
            assert(state[i][1] == sum[i] && out[i][1] == sum[i]);
            if (!sum[i]) continue;
            assert(out[i][2] == i + 1);
            assert(out[i][0] == ((i + 1) % 7 ? (i + 1) % 3 : UINT32_MAX));
        }
    }
    uint32_t checkpoint[2] = {1, 168};
    assert(rend_launch(pool, 1, 8, checkpoint));
    rend_wait(pool);
    assert(checkpoint[1] == 168 && out[0][1] == 176);
    sum[0] = 176;
    assert(rend_launch(pool, N, 71, NULL));
    rend_close(pool);
    for (unsigned i = 0; i < N; ++i) assert(out[i][1] == sum[i] + 71);
    assert(!threads);
}

int main(void) {
    exercise(1);
    exercise(2);
    exercise(N + 1);
    puts("6,000 partial batches, refusal and trap isolation, three pending closes passed.");
}
