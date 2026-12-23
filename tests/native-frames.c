// Native half of benchmarks/preview/frames.mjs, which compiles and runs it with platform/desktop/game.c.
// Usage: native-frames GAME WARMUPS SAMPLES < scenario
// The scenario is three phase lengths, then five words per call: ticks, operation, x, y, pointer.
// Prints JSON: every frame hash, allocations per phase, and nanoseconds per phase of each sample.
#define _DEFAULT_SOURCE
#include "stage.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

enum { PHASES = 3, CALL = 5, MAX_CALLS = 65536, STATE = 8 };

static uint32_t lengths[PHASES], calls[MAX_CALLS][CALL], hashes[MAX_CALLS];
static uint32_t in[STATE + REND_STATE], out[REND_WORDS];
static char err[REND_ERROR];

static _Noreturn void fail(const char *reason) {
    fprintf(stderr, "native-frames: %s\n", reason);
    exit(1);
}

static uint64_t now(void) {
    struct timespec at;
    // CLOCK_MONOTONIC has only microsecond resolution on macOS.
    if (clock_gettime(CLOCK_MONOTONIC_RAW, &at)) fail("no clock");
    return (uint64_t)at.tv_sec * 1000000000u + (uint64_t)at.tv_nsec;
}

// Feeds each checkpoint into the next call, as the desktop host does.
static inline void step(Game *game, const uint32_t *call) {
    memcpy(in + 1, call, CALL * sizeof *in);
    if (!game_frame(game, in, out, err)) fail(err);
    memcpy(in + STATE, out, REND_STATE * sizeof *in);
}

static void new_game(void) {
    memset(in, 0, sizeof in);
    in[0] = 2;
    in[6] = UINT32_MAX;
}

#ifdef __APPLE__
// The hook behind malloc stack logging. Bit 1 of the type marks an allocation.
extern void (*malloc_logger)(uint32_t, uintptr_t, uintptr_t, uintptr_t, uintptr_t, uint32_t);
static uint32_t allocations;
static void count(uint32_t type, uintptr_t a, uintptr_t b, uintptr_t c, uintptr_t result, uint32_t skip) {
    (void)a, (void)b, (void)c, (void)result, (void)skip;
    if (type & 2) allocations++;
}
#endif

static void record(Game *game) {
    uint32_t at = 0;
    new_game();
    printf("{\"allocations\":[");
    for (int phase = 0; phase < PHASES; phase++) {
        const char *comma = phase ? "," : "";
#ifdef __APPLE__
        allocations = 0;
        malloc_logger = count;
#endif
        for (uint32_t end = at + lengths[phase]; at < end; at++) {
            step(game, calls[at]);
            hashes[at] = frame_hash(out);
        }
#ifdef __APPLE__
        malloc_logger = NULL;
        printf("%s%u", comma, allocations);
#else
        printf("%snull", comma);
#endif
    }
    printf("],\"hashes\":[");
    for (uint32_t i = 0; i < at; i++) printf("%s%u", i ? "," : "", hashes[i]);
}

static void play(Game *game, uint64_t ns[PHASES]) {
    uint32_t at = 0;
    new_game();
    for (int phase = 0; phase < PHASES; phase++) {
        uint32_t end = at + lengths[phase];
        uint64_t start = now();
        for (; at < end; at++) step(game, calls[at]);
        ns[phase] = now() - start;
        if (frame_hash(out) != hashes[at - 1]) fail("a timed pass drew a different frame");
    }
}

int main(int argc, char **argv) {
    if (argc != 4) return fprintf(stderr, "usage: native-frames GAME WARMUPS SAMPLES < scenario\n"), 2;
    if (fread(lengths, sizeof lengths, 1, stdin) != 1) fail("no scenario");
    size_t total = 0;
    for (int i = 0; i < PHASES; i++) {
        if (!lengths[i] || lengths[i] > MAX_CALLS - total) fail("bad phase length");
        total += lengths[i];
    }
    if (fread(calls, sizeof *calls, total, stdin) != total || getchar() != EOF) fail("bad scenario size");

    Game *game = game_load(argv[1], err);
    if (!game) fail(err);
    record(game);
    printf("],\"samples\":[");
    uint64_t ns[PHASES];
    for (int i = atoi(argv[2]); i > 0; i--) play(game, ns);
    for (int i = 0, samples = atoi(argv[3]); i < samples; i++) {
        play(game, ns);
        printf("%s[%llu,%llu,%llu]", i ? "," : "", (unsigned long long)ns[0], (unsigned long long)ns[1],
               (unsigned long long)ns[2]);
    }
    printf("]}\n");
    game_destroy(game);
    return 0;
}
