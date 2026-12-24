// Run the actual host under sanitizers without needing to instrument the compiler runtime.
#include "worlds.h"
#include "world.h"
#include <assert.h>
#include <errno.h>
#include <sched.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdbool.h>
#include <string.h>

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
    assert(!state[0] || state[0] == *command); // zero admits any fork
    if (*command % 13 == 0) sched_yield();
    out[1] = state[1] += ticks;
    out[2] = *command;
    trapped = *command % 7 == 0;
    return trapped ? 0 : *command % 3;
}

static void check(const uint32_t out[3], unsigned command, unsigned elapsed) {
    uint32_t code = command % 7 ? command % 3 : UINT32_MAX;
    assert(out[0] == code);
    if (code == UINT32_MAX) {
        assert(!out[1] && !out[2]);
    } else {
        assert(out[1] == elapsed && out[2] == command);
    }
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
    assert(pool && !rend_pending(pool) && rend_jobs(pool) <= N && rend_jobs(pool) <= jobs);
    rend_wait(pool);
    assert(!rend_launch(pool, 0, 1, NULL) && !rend_launch(pool, N + 1, 1, NULL));
    for (unsigned tick = 1; tick < 2001; ++tick) {
        unsigned n = 1 + (tick * 17) % N;
        assert(rend_launch(pool, n, tick, NULL));
        assert(!rend_launch(pool, n, 42, NULL));
        assert(rend_pending(pool) == n);
        for (unsigned i = 0; i < n; ++i) sum[i] += tick;
        rend_wait(pool);
        for (unsigned i = 0; i < N; ++i) {
            assert(state[i][1] == sum[i]);
            if (sum[i]) check(out[i], i + 1, sum[i]);
        }
    }
    uint32_t checkpoint[2] = {1, 168};
    assert(rend_launch(pool, 1, 8, checkpoint));
    rend_wait(pool);
    assert(checkpoint[1] == 168 && out[0][1] == 176);
    sum[0] = 176;
    assert(rend_launch(pool, N, 71, NULL));
    rend_close(pool);
    for (unsigned i = 0; i < N; ++i) check(out[i], i + 1, sum[i] + 71);
    assert(!threads);
}

static void forks(unsigned jobs) {
    enum { M = 757 };
    static uint32_t command[M], out[M][3];
    const uint32_t checkpoint[2] = {0, 168};
    for (unsigned i = 0; i < M; ++i) command[i] = i + 1;
    RendRows a = {command, 1}, c = {out[0], 3};
    assert(!rend_forks(M, jobs, a, 0, c) && errno == EINVAL);
    RendWorlds *pool = rend_forks(M, jobs, a, 2, c);
    assert(pool && !rend_poll(pool, 0));
    assert(!rend_launch(pool, M, 1, NULL));
    for (unsigned round = 0; round < 200; ++round) {
        unsigned n = round % 2 ? M : round + 1;
        memset(out, 0, sizeof out);
        assert(rend_launch(pool, n, round, checkpoint));
        if (round % 3) while (rend_poll(pool, round % 2 ? 12 : 0)) {}
        assert(rend_pending(pool) == n);
        rend_wait(pool);
        assert(!rend_pending(pool) && !rend_poll(pool, 0));
        for (unsigned i = 0; i < M; ++i) {
            if (i >= n) { assert(!out[i][2]); continue; }
            // Any leftover from an earlier row would change this sum.
            check(out[i], i + 1, 168 + round);
        }
    }
    // Close keeps finished rows and drops those nobody has claimed.
    memset(out, 0xa5, sizeof out);
    bool alone = rend_jobs(pool) == 1;
    assert(rend_launch(pool, M, 9, checkpoint));
    for (unsigned i = 0; i < 3; ++i) rend_poll(pool, 0);
    rend_close(pool);
    unsigned ran = 0;
    for (unsigned i = 0; i < M; ++i) {
        if (out[i][0] == 0xa5a5a5a5) continue;
        check(out[i], i + 1, 177);
        ++ran;
    }
    assert(alone ? ran == 3 : ran >= 3);
    assert(checkpoint[0] == 0 && checkpoint[1] == 168 && !threads);
}

int main(void) {
    exercise(1);
    exercise(2);
    exercise(N + 1);
    forks(1);
    forks(2);
    forks(64);
    puts("6,000 partial batches, 600 fork batches, refusal, trap isolation and pending closes passed.");
}
