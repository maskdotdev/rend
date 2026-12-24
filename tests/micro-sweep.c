// Independent runs of the packaged Wasm and fixed game. No common prefix is reused here.
// Write all checkpoints in order for a byte comparison. Only the game itself knows the rules.
#include "stage.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

enum { END = 300, CASES = END + 1 };
static uint32_t outcomes[CASES][REND_STATE];
static uint32_t request[REND_INPUT], frame[REND_WORDS];
#ifdef REND_LINKED
#include "../platform/native/linked_game.h"
static bool step;
#else
static Game *game;
#endif
static char error[REND_ERROR];

static void send_input(uint32_t ticks, uint32_t op, uint32_t pointer) {
    request[1] = ticks;
    request[2] = op;
    request[5] = pointer;
#ifdef REND_LINKED
    if (step) {
        if (rend_step(request, REND_INPUT, frame, REND_INPUT) != 1 || game_last_trap_code()) exit(1);
    } else if (!linked_frame(request, frame, error)) {
#else
    if (!game_frame(game, request, frame, error)) {
#endif
        fprintf(stderr, "%s\n", error);
        exit(1);
    }
    memcpy(request + 8, frame, sizeof outcomes[0]);
}

static void tap(uint32_t pointer) {
    send_input(0, 1, pointer);
    send_input(0, 2, pointer);
}

static void advance(uint32_t ticks, uint32_t batch) {
    while (ticks) {
        uint32_t delta = ticks < batch ? ticks : batch;
        send_input(delta, 0, 0);
        ticks -= delta;
    }
}

// Start over for every trial, with no knowledge of which jumps succeed.
static void trial(uint32_t first, uint32_t last, uint32_t batch, uint32_t *save) {
    memset(request, 0, sizeof request);
    request[0] = 2;
    request[3] = 480;
    request[4] = 270;
    request[6] = UINT32_MAX;
    tap(3);
    advance(first, batch);
    tap(4);
    if (first != last) {
        advance(last - first, batch);
        tap(4);
    }
    advance(END - last, batch);
    memcpy(save, frame, sizeof outcomes[0]);
}

int main(int argc, char **argv) {
    const bool pairs = argc == 3 && !strcmp(argv[2], "--pairs");
    if ((!pairs && argc != 2) || isatty(STDOUT_FILENO)) return 2;
    uint32_t batch = 1;
#ifdef REND_LINKED
    if (!strcmp(argv[1], "batch")) batch = 8;
    step = batch == 8 || !strcmp(argv[1], "step");
    if (!step && strcmp(argv[1], "frame")) return 2;
#else
    game = game_load(argv[1], error);
    if (!game) { fprintf(stderr, "%s\n", error); return 1; }
#endif
    uint64_t start = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
    if (pairs) {
        for (uint32_t first = 0; first < END; ++first) {
            for (uint32_t last = first + 1; last <= END; ++last)
                trial(first, last, batch, outcomes[last - first - 1]);
            if (fwrite(outcomes, sizeof outcomes[0], END - first, stdout) != END - first) return 1;
        }
    } else {
        for (uint32_t jump = 0; jump < CASES; ++jump) trial(jump, jump, batch, outcomes[jump]);
        fprintf(stderr, "%llu\n", clock_gettime_nsec_np(CLOCK_UPTIME_RAW) - start);
        if (fwrite(outcomes, sizeof outcomes, 1, stdout) != 1) return 1;
    }
#ifndef REND_LINKED
    game_destroy(game);
#endif
    return fflush(stdout) ? 1 : 0;
}
