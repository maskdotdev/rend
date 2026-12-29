// Compare different synchronization intervals for the same Blood player.
// This OpenMP experiment is never linked into an export or the agent CLI.
#define _POSIX_C_SOURCE 200809L
#include "siege.h"
#include <inttypes.h>
#include <omp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

static uint64_t clock_ns(clockid_t id) {
    struct timespec t;
    if (clock_gettime(id, &t)) abort();
    return (uint64_t)t.tv_sec * 1000000000 + t.tv_nsec;
}

static unsigned number(const char *arg, unsigned limit) {
    char *end = NULL;
    unsigned long n = strtoul(arg, &end, 10);
    if (!n || n > limit || !end || *end) exit(2);
    return (unsigned)n;
}

static void check(uint32_t status) {
    if (status != 1) {
        fprintf(stderr, "siege benchmark: %s\n", game_last_trap_code() ? game_last_trap_msg() : "refused command");
        abort();
    }
}

// Digest of all fighters and the gameplay header, as in tools/siege/worker/src/world.blood.
static uint64_t hash(uint64_t h, const uint32_t *s, size_t n) {
    for (size_t i = 0; i < n; ++i) {
        h = (h ^ s[i]) * 0x100000001b3;
        h ^= h >> 32;
    }
    return h;
}

int main(int argc, char **argv) {
    if (argc != 6 && !(argc == 7 && !strcmp(argv[6], "--independent"))) return 2;
    int independent = argc == 7;
    unsigned fighters = number(argv[1], 100000), worlds = number(argv[2], 1024);
    unsigned workers = number(argv[3], worlds), ticks = number(argv[4], 3600), batch = number(argv[5], ticks);
    if ((fighters != 10000 && fighters != 100000) || ticks % batch) return 2;
    size_t words = fighters == 100000 ? 301056 : 32768;
    uint32_t *states = calloc(worlds, words * sizeof(*states));
    uint64_t *digests = calloc(worlds, sizeof(*digests));
    if (!states || !digests) return 1;

    omp_set_dynamic(0);
    uint64_t start = clock_ns(CLOCK_MONOTONIC), cpu = clock_ns(CLOCK_PROCESS_CPUTIME_ID);
    #pragma omp parallel num_threads(workers)
    {
        (void)game_thread_enter();
        if ((unsigned)omp_get_num_threads() != workers) abort();
        #pragma omp for schedule(static)
        for (unsigned i = 0; i < worlds; i++) {
            uint32_t *s = states + i * words;
            check(siege_reset(i + 1, s, words));
            check(siege_input(8, 0, 0, s, words));
        }
        // The same static loop maps each world to the same thread every
        // time. With no barrier, a worker can safely start its next tick.
        // Compare the same number and order of calls on both schedules.
        for (unsigned tick = 0; tick < ticks; tick += batch) {
            #pragma omp for schedule(static) nowait
            for (unsigned i = 0; i < worlds; i++) {
                uint32_t *s = states + i * words;
                if (!s[3]) check(siege_play(batch, 0, 0, 0, s, words));
            }
            if (!independent) {
                #pragma omp barrier
            }
        }
        #pragma omp barrier
        #pragma omp for schedule(static)
        for (unsigned i = 0; i < worlds; i++) {
            const uint32_t *s = states + i * words;
            digests[i] = hash(hash(0xcbf29ce484222325, s + 128, fighters * 3), s, 20);
        }
        game_thread_leave();
    }
    cpu = clock_ns(CLOCK_PROCESS_CPUTIME_ID) - cpu;
    uint64_t wall = clock_ns(CLOCK_MONOTONIC) - start, advanced = 0;
    for (unsigned i = 0; i < worlds; i++) {
        const uint32_t *s = states + i * words;
        advanced += s[2];
        printf("%u %u %u %u %u %016" PRIx64 "\n", s[2], s[3], s[4], s[5], s[6], digests[i]);
    }
    printf("%u %" PRIu64 " %" PRIu64 " %" PRIu64 "\n", workers, advanced, wall, cpu);
    free(digests);
    free(states);
}
