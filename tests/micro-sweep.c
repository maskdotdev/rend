// Independent runs start from the title. The optional --forks controls use the same strategy
// on both sides of the ABI. Only the game itself knows the rules.
#include "stage.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

enum { END = 300, CASES = END + 1 };
static uint32_t outcomes[CASES][REND_STATE];
static uint32_t request[REND_INPUT], frame[REND_WORDS];
static char error[REND_ERROR];
#ifdef REND_LINKED
#include "../platform/native/linked_game.h"
static bool step;
#else
// The shipping interpreter deliberately exposes only game_frame. Bind the optional step export
// here so this test uses the very same module, pool and loader without changing the player.
#include "../platform/portable/interpreter.c"
static Game *game;
static wasm_function_inst_t step;
static uint32_t *input, *output;

static bool open_step(void) {
    if (!check_function(game->module, "rend_step", 4, 1, false, error)) return false;
    step = wasm_runtime_lookup_function(game->instance, "rend_step");
    // check_memory requires identical minimum and maximum page counts on this light build.
    input = wasm_runtime_addr_app_to_native(game->instance, game->input_at);
    output = wasm_runtime_addr_app_to_native(game->instance, game->output_at);
    return step && input && output;
}

static void wasm_step(void) {
    uint32_t args[4] = {game->input_at, REND_INPUT, game->output_at, REND_INPUT};
    memcpy(input, request, sizeof request);
    output[0] = 0;
    if (!wasm_runtime_call_wasm(game->env, step, 4, args) || args[0] != 1 || !output[0]) {
        fprintf(stderr, "rend_step failed at tick %u\n", request[9]);
        exit(1);
    }
    memcpy(frame, output, sizeof outcomes[0]);
}
#endif

static void send_input(uint32_t ticks, uint32_t op, uint32_t pointer) {
    request[1] = ticks;
    request[2] = op;
    request[5] = pointer;
#ifdef REND_LINKED
    if (step) {
        if (rend_step(request, REND_INPUT, frame, REND_INPUT) != 1 || game_last_trap_code()) exit(1);
    } else if (!linked_frame(request, frame, error)) {
#else
    if (step) {
        wasm_step();
    } else if (!game_frame(game, request, frame, error)) {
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

static void begin(uint32_t first, uint32_t batch) {
    memset(request, 0, sizeof request);
    request[0] = 2;
    request[3] = 480;
    request[4] = 270;
    request[6] = UINT32_MAX;
    tap(3);
    advance(first, batch);
    tap(4);
}

static void trial(uint32_t first, uint32_t last, uint32_t batch, uint32_t *save) {
    begin(first, batch);
    if (first != last) {
        advance(last - first, batch);
        tap(4);
    }
    advance(END - last, batch);
    memcpy(save, frame, sizeof outcomes[0]);
}

static void fork_row(uint32_t first) {
    begin(first, 8);
    for (uint32_t last = first + 1; last <= END; ++last) {
        uint32_t prefix[REND_INPUT];
        advance(1, 8);
        memcpy(prefix, request, sizeof prefix);
        tap(4);
        advance(END - last, 8);
        memcpy(outcomes[last - first - 1], frame, sizeof outcomes[0]);
        memcpy(request, prefix, sizeof prefix);
    }
}

int main(int argc, char **argv) {
    const bool forks = argc == 3 && !strcmp(argv[2], "--forks");
    const bool pairs = forks || (argc == 3 && !strcmp(argv[2], "--pairs"));
    if ((!pairs && argc != 2) || isatty(STDOUT_FILENO)) return 2;
    uint32_t batch = 1;
#ifdef REND_LINKED
    if (!strcmp(argv[1], "batch")) batch = 8;
    step = batch == 8 || !strcmp(argv[1], "step");
    if ((!step && strcmp(argv[1], "frame")) || (forks && !step)) return 2;
#else
    game = game_load(argv[1], error);
    if (!game) { fprintf(stderr, "%s\n", error); return 1; }
    if (forks && !open_step()) { fprintf(stderr, "%s\n", error); game_destroy(game); return 1; }
#endif
    if (pairs) {
        uint64_t elapsed = 0;
        for (uint32_t first = 0; first < END; ++first) {
            uint64_t start = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
            if (forks) fork_row(first);
            else {
                for (uint32_t last = first + 1; last <= END; ++last)
                    trial(first, last, batch, outcomes[last - first - 1]);
            }
            elapsed += clock_gettime_nsec_np(CLOCK_UPTIME_RAW) - start;
            if (fwrite(outcomes, sizeof outcomes[0], END - first, stdout) != END - first) return 1;
        }
        fprintf(stderr, "simulationNs=%llu\n", elapsed);
    } else {
        uint64_t start = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
        for (uint32_t jump = 0; jump < CASES; ++jump) trial(jump, jump, batch, outcomes[jump]);
        fprintf(stderr, "%llu\n", clock_gettime_nsec_np(CLOCK_UPTIME_RAW) - start);
        if (fwrite(outcomes, sizeof outcomes, 1, stdout) != 1) return 1;
    }
#ifndef REND_LINKED
    game_destroy(game);
#endif
    return fflush(stdout) ? 1 : 0;
}
