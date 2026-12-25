/* Headless batch runner: plays a range of seeds with the built-in agent and prints
   one result row per seed, then a timing line.
   Usage: trials seed count jobs policy ticks [--summary]
   --summary replaces the rows with one line of totals in constant memory.
   Exit status: 0 success, 1 runtime failure, 2 invalid arguments. */
#define _POSIX_C_SOURCE 200809L

#include <errno.h>
#include <inttypes.h>
#include <pthread.h>
#include <stdalign.h>
#include <stdatomic.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#include "riftfall.h"

/* World layout, mirrored from the riftfall state module. */
enum {
    WORDS = 16384,
    MODE = 0, TIME = 3, ROOM = 5, HP = 18, KILLS = 32, SHARDS = 33, HIGH = 43,
    PICKED = 73, /* chosen boons, one nibble each (id + 1), most recent lowest */
    PARRIES = 77
};

enum { LOSS = 4, WIN = 5 };
enum { MAX_COUNT = 100000, MAX_JOBS = 64, ECLIPSE = 5, DUELIST = 6, MAX_POLICY = DUELIST, MAX_TICKS = 36000 };

typedef struct {
    uint32_t mode, room, frames, time, hp, kills, shards, high, picked, parries, hash;
} Row;

typedef struct {
    uint32_t count, wins, losses, first_win, first_loss;
    uint32_t high, longest;
    uint64_t frames, kills, parries;
} Summary;

typedef struct {
    uint32_t seed, count, policy, ticks;
    Row *rows; /* NULL in summary mode */
    _Atomic uint32_t next;
    atomic_bool failed;
} Batch;

typedef struct {
    alignas(16) uint32_t world[WORDS];
    Summary sum;
    Batch *batch;
    pthread_t thread;
    char error[256]; /* empty on success */
} Worker;

static Worker workers[MAX_JOBS];

static bool parse(const char *text, uint32_t min, uint32_t max, uint32_t *out) {
    uint64_t value = 0;
    if (*text == '\0') return false;
    for (; *text != '\0'; text++) {
        if (*text < '0' || *text > '9') return false;
        value = value * 10 + (uint64_t)(*text - '0');
        if (value > max) return false;
    }
    *out = (uint32_t)value;
    return value >= min;
}

static uint64_t nanoseconds(clockid_t clock) {
    struct timespec now;
    if (clock_gettime(clock, &now) != 0) {
        fprintf(stderr, "trials: clock_gettime: %s\n", strerror(errno));
        exit(1);
    }
    return (uint64_t)now.tv_sec * UINT64_C(1000000000) + (uint64_t)now.tv_nsec;
}

static uint32_t hash_world(const uint32_t *s) {
    uint32_t h = UINT32_C(2166136261);
    for (size_t i = 0; i < WORDS; i++) h = (h ^ s[i]) * UINT32_C(16777619);
    return h;
}

/* Trap records are per thread, so this must run on the worker that was refused. */
static bool refuse(Worker *w, const char *call, uint32_t seed, uint32_t combat_tick) {
    const char *msg = game_last_trap_msg();
    snprintf(w->error, sizeof w->error,
             "%s refused (seed %" PRIu32 ", combat tick %" PRIu32 ", trap %" PRId32 "): %s",
             call, seed, combat_tick, game_last_trap_code(), msg != NULL ? msg : "no message");
    atomic_store(&w->batch->failed, true);
    return false;
}

/* The same reduction combines one result or a worker's entire range. No seed
   is reserved as a sentinel, and the lowest winning seed can finish last. */
static void merge(Summary *sum, const Summary part) {
    if (part.wins && (!sum->wins || part.first_win < sum->first_win)) sum->first_win = part.first_win;
    if (part.losses && (!sum->losses || part.first_loss < sum->first_loss)) sum->first_loss = part.first_loss;
    if (part.high > sum->high) sum->high = part.high;
    if (part.longest > sum->longest) sum->longest = part.longest;
    sum->count += part.count;
    sum->wins += part.wins;
    sum->losses += part.losses;
    sum->frames += part.frames;
    sum->kills += part.kills;
    sum->parries += part.parries;
}

static bool play(Worker *w, uint32_t i) {
    const Batch *b = w->batch;
    uint32_t *s = w->world;
    const uint32_t seed = b->seed + i;
    const uint32_t profile = b->policy == ECLIPSE ? 1u << 22 : 0;
    const uint32_t result = rf_trial(seed, profile, b->policy, b->ticks, s, WORDS);
    if (!result || result > b->ticks + 1) return refuse(w, "rf_trial", seed, s[TIME]);
    const uint32_t frames = result - 1;
    merge(&w->sum, (Summary){
        .count = 1, .wins = s[MODE] == WIN, .losses = s[MODE] == LOSS,
        .first_win = seed, .first_loss = seed, .high = s[HIGH], .longest = frames,
        .frames = frames, .kills = s[KILLS], .parries = s[PARRIES],
    });
    if (b->rows != NULL) b->rows[i] = (Row){
        .mode = s[MODE], .room = s[ROOM], .frames = frames, .time = s[TIME],
        .hp = s[HP], .kills = s[KILLS], .shards = s[SHARDS], .high = s[HIGH],
        .picked = s[PICKED], .parries = s[PARRIES], .hash = hash_world(s),
    };
    return true;
}

static void *work(void *arg) {
    Worker *w = arg;
    Batch *b = w->batch;
    int32_t entered = game_thread_enter();
    if (entered < 0 || game_last_trap_code() != 0) {
        refuse(w, "game_thread_enter", b->seed, 0);
        if (entered >= 0) game_thread_leave();
        return NULL;
    }
    while (!atomic_load_explicit(&b->failed, memory_order_relaxed)) {
        uint32_t i = atomic_fetch_add_explicit(&b->next, 1, memory_order_relaxed);
        if (i >= b->count || !play(w, i)) break;
    }
    game_thread_leave();
    return NULL;
}

/* Runs the whole batch; prints one diagnostic and returns false on any failure. */
static bool run(Batch *b, uint32_t jobs) {
    uint32_t started = 0;
    int status = 0;
    while (started < jobs) {
        Worker *w = &workers[started];
        w->batch = b;
        status = pthread_create(&w->thread, NULL, work, w);
        if (status != 0) {
            atomic_store(&b->failed, true);
            break;
        }
        started++;
    }
    for (uint32_t i = 0; i < started; i++) {
        int joined = pthread_join(workers[i].thread, NULL);
        if (status == 0) status = joined;
    }
    if (status != 0) {
        fprintf(stderr, "trials: worker thread: %s\n", strerror(status));
        return false;
    }
    for (uint32_t i = 0; i < jobs; i++) {
        if (workers[i].error[0] != '\0') {
            fprintf(stderr, "trials: %s\n", workers[i].error);
            return false;
        }
    }
    return true;
}

int main(int argc, char **argv) {
    static Batch batch;
    uint32_t jobs = 0;
    const bool summary = argc == 7 && strcmp(argv[6], "--summary") == 0;
    if ((argc != 6 && !summary) || !parse(argv[1], 0, UINT32_MAX, &batch.seed) ||
        !parse(argv[2], 1, MAX_COUNT, &batch.count) ||
        !parse(argv[3], 1, MAX_JOBS, &jobs) || jobs > batch.count ||
        !parse(argv[4], 0, MAX_POLICY, &batch.policy) ||
        !parse(argv[5], 1, MAX_TICKS, &batch.ticks) ||
        batch.count - 1 > UINT32_MAX - batch.seed) {
        fprintf(stderr, "usage: trials seed count(1..100000) jobs(1..64, <=count) "
                        "policy(0..6) ticks(1..36000) [--summary]; seeds must fit in u32\n");
        return 2;
    }
    if (!summary && (batch.rows = calloc(batch.count, sizeof *batch.rows)) == NULL) {
        fprintf(stderr, "trials: out of memory\n");
        return 1;
    }

    uint64_t wall = nanoseconds(CLOCK_MONOTONIC);
    uint64_t cpu = nanoseconds(CLOCK_PROCESS_CPUTIME_ID);
    bool ok = run(&batch, jobs);
    if (!ok) {
        free(batch.rows);
        return 1;
    }
    Summary sum = {0};
    for (uint32_t i = 0; i < jobs; i++) merge(&sum, workers[i].sum);
    /* Single-run reports verify this hash against Wasm when saving a tape. */
    const uint32_t hash = summary && batch.count == 1 ? hash_world(workers[0].world) : 0;
    cpu = nanoseconds(CLOCK_PROCESS_CPUTIME_ID) - cpu;
    wall = nanoseconds(CLOCK_MONOTONIC) - wall;
    if (summary) {
        printf("summary %" PRIu32 " %" PRIu32 " %" PRIu32 " %" PRIu32 " %" PRIu32
               " %" PRIu64 " %" PRIu32 " %" PRIu64 " %" PRIu32 " %" PRIu32 "\n",
               sum.count, sum.wins, sum.losses, sum.first_win, sum.first_loss, sum.kills,
               sum.high, sum.parries, sum.longest, hash);
    }
    for (uint32_t i = 0; !summary && i < batch.count; i++) {
        const Row *r = &batch.rows[i];
        printf("%" PRIu32 " %" PRIu32 " %" PRIu32 " %" PRIu32 " %" PRIu32 " %" PRIu32
               " %" PRIu32 " %" PRIu32 " %" PRIu32 " %" PRIu32 " %" PRIu32 " %" PRIu32 "\n",
               batch.seed + i, r->mode, r->room, r->frames, r->time, r->hp,
               r->kills, r->shards, r->high, r->picked, r->parries, r->hash);
    }
    printf("time %" PRIu32 " %" PRIu64 " %" PRIu64 " %" PRIu64 "\n", jobs, sum.frames, wall, cpu);
    free(batch.rows);
    if (fflush(stdout) != 0 || ferror(stdout)) {
        fprintf(stderr, "trials: cannot write results\n");
        return 1;
    }
    return 0;
}
