// Links the release player with the real Sunskip module through bridge.h, in simulated time.
// With REND_LIGHT it prints one line of JSON instead, for the memory budget.
#include "../platform/native/bridge.h"
#include "stage.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#ifdef REND_LIGHT
#ifndef REND_LINKED
#include "light.h"
#endif
#include <libproc.h>
#include <unistd.h>
#endif

#ifdef REND_LINKED
#include "../platform/native/linked_game.h"
#else
static Game *game;
#endif
extern int32_t blood_last_trap_code(void);

#define S 1000000000ull
#define CHECK(x) do { if (!(x)) { fprintf(stderr, "FAILED line %d: %s\n", __LINE__, #x); exit(1); } } while (0)

typedef struct { uint64_t at; uint32_t event; } Cue;
static const Cue *script;
static size_t cues, cue;
static uint64_t now, frames, shows, waits, writes, rejects, ticks;
static uint32_t output[REND_INPUT], file[REND_STATE], file_status, reports[8], report_count;
static uint32_t screen = RP_SHOWN, seen; // What the screen does outside of busy_from to busy_to, and the tick it shows.
static uint64_t busy_from, busy_to;
static unsigned refreshes;
static bool moving;

uint64_t rp_now(void) { return now; }
uint32_t rp_refresh(void) {
    refreshes++;
    return moving && now >= 51 * S && now < 53 * S ? 119880 : 60000;
}
uint32_t rp_event(uint64_t wait_ns) {
    waits++;
    CHECK(cue < cues && waits <= 100000); // Reject a spin instead of hanging the suite.
    if (script[cue].at > now + wait_ns) { now += wait_ns; return RP_NONE; }
    if (script[cue].at > now) now = script[cue].at;
    return script[cue++].event;
}
uint32_t rp_evaluate(uint32_t publish, const uint32_t *request, size_t count, uint32_t *header, size_t capacity) {
    static uint32_t candidate[REND_WORDS];
    CHECK(count == REND_INPUT && capacity == REND_INPUT && publish <= 1);
    CHECK(request[0] == 2 && request[6] == UINT32_MAX && request[7] == 0);
    if (request[2] == 1 || request[2] == 2) CHECK(request[3] == 480 && request[4] == 270);
    frames++;
    char err[REND_ERROR];
#ifdef REND_LINKED
    if (!linked_frame(request, candidate, err)) return 0;
#else
    if (!game_frame(game, request, candidate, err)) return 0;
#endif
    ticks += request[1];
    memcpy(header, candidate, sizeof output);
    if (publish) memcpy(output, candidate, sizeof output);
    return 1;
}
uint32_t rp_show(void) {
    CHECK(output[32] > 0);
    shows++;
    if (moving && now >= 51 * S && now < 53 * S) {
        // A 119.88 Hz display. Swap returns between 0 and 0.4 ms after refresh.
        uint64_t period = 1000 * S / 119880;
        now += period - now % period + shows % 5 * 100000;
    }
    if (now >= busy_from && now < busy_to) return RP_BUSY;
    if (screen == RP_SHOWN) seen = output[1];
    return screen;
}
uint32_t rp_read(uint32_t *state, size_t count) { CHECK(count == REND_STATE); memcpy(state, file, sizeof file); return file_status; }
uint32_t rp_write(const uint32_t *state, size_t count) {
    CHECK(count == REND_STATE);
    memcpy(file, state, sizeof file);
    file_status = RP_FOUND;
    writes++;
    return 1;
}
void rp_reject(void) { rejects++; file_status = RP_NO_SAVE; }
void rp_report(uint32_t code) { if (report_count < 8) reports[report_count++] = code; }

static int32_t play(const Cue *cues_in, size_t count) {
    script = cues_in, cues = count, cue = 0;
    now = 50 * S;
    frames = shows = waits = writes = rejects = ticks = report_count = refreshes = 0;
    int32_t status = rp_run();
    CHECK(blood_last_trap_code() == 0);
    return status;
}
#define PLAY(...) play((const Cue[]){__VA_ARGS__}, sizeof((const Cue[]){__VA_ARGS__}) / sizeof(Cue))

int main(int argc, char **argv) {
#ifdef REND_LINKED
    (void)argv;
    CHECK(argc == 1);
#else
    char err[REND_ERROR];
    CHECK(argc == 2);
    game = game_load(argv[1], err);
    if (!game) { fprintf(stderr, "%s\n", err); return 1; }
#endif
    // Ten minutes on the title. Check idle saves and detect a busy wait.
    CHECK(PLAY({650 * S + 5000000, RP_QUIT}) == 0);
    CHECK(ticks == 36000 && shows == 36001 && waits == 36001 && writes == 120 && !report_count);

    // Play the same five seconds as the live comparison. After each quit, restore the actual
    // checkpoint and start again. Keep the interpreter warm, as an agent running a batch would.
    Cue jump[] = {
        {50 * S, RP_RESTART}, {50 * S, RP_SPACE_DOWN}, {50 * S, RP_SPACE_UP},
        {52 * S + 84000000, RP_UP_DOWN}, {52 * S + 84000000, RP_UP_UP}, {55 * S + 1000000, RP_QUIT},
    };
    struct timespec a, b;
    enum { ROUNDS = 120 };
    clock_gettime(CLOCK_MONOTONIC, &a);
    for (int i = 0; i < ROUNDS; i++) {
        CHECK(play(jump, REND_COUNT(jump)) == 0);
        CHECK(ticks == 300 && frames == 306); // Restore, five input edges and one frame per tick.
        CHECK(file[1] == 300 && file[2] == 1 && file[3] == 1 && file[6] == 2);
        CHECK(!report_count && !rejects && writes && !memcmp(output, file, sizeof file));
    }
    clock_gettime(CLOCK_MONOTONIC, &b);
    long long elapsed = (b.tv_sec - a.tv_sec) * 1000000000ll + b.tv_nsec - a.tv_nsec;
#ifndef REND_LIGHT
    printf("%d five-second games, %d ticks in %.1f ms (packaged Wasm, simulated clock, no graphics or disk)\n",
           ROUNDS, ROUNDS * 300, elapsed / 1e6);
#endif

    // Quit during a run, after the first point and before the second crab.
    jump[REND_COUNT(jump) - 1].at = 53 * S;
    CHECK(play(jump, REND_COUNT(jump)) == 0 && file[2] == 1 && file[3] == 1 && file[6] == 1);
    CHECK(output[1] == file[1] && output[5] == 0 && waits < 200);

    // The save continues. A held press plays, and hiding keeps the round.
    uint32_t before = file[1];
    CHECK(PLAY({51 * S, RP_SPACE_DOWN}, {51 * S, RP_MOUSE_UP}, {52 * S, RP_HIDE}, {900 * S, RP_SHOW}, {900 * S, RP_SPACE_UP},
               {901 * S, RP_QUIT}) == 0);
    CHECK(rejects == 0 && file[1] >= before + 178 && file[1] <= before + 180 && file[5] == 0 && file[10] == 0);
    CHECK(waits < 220 && ticks < 182);

    // Change screens while playing and jump between two refreshes. The real bridge must query
    // both new rates, keep time through jitter and leave the contact released.
    moving = true;
    CHECK(PLAY({50 * S, RP_RESTART}, {50 * S, RP_SPACE_DOWN}, {50 * S, RP_SPACE_UP},
               {51 * S, RP_DISPLAY}, {52 * S + 84000000, RP_UP_DOWN}, {52 * S + 93000000, RP_UP_UP},
               {53 * S, RP_DISPLAY}, {54 * S + 1000000, RP_QUIT}) == 0);
    CHECK(refreshes == 3 && ticks >= 239 && ticks <= 241 && shows >= 235 && shows < 250);
    CHECK(!report_count && !rejects && file[2] == 1 && file[5] == 0);
    moving = false;

    // Every event has its number.
    for (uint32_t e = RP_MOUSE_DOWN; e <= RP_UP_DOWN; e += 2) {
        file_status = RP_NO_SAVE;
        CHECK(PLAY({50 * S + 100, e}, {50 * S + 200, RP_DAMAGE}, {50 * S + 300, RP_DISPLAY}, {50 * S + 400, RP_QUIT}) == 0);
        CHECK(output[5] == (e == RP_MOUSE_DOWN ? 1 : e == RP_SPACE_DOWN ? 3 : 4));
        CHECK(PLAY({50 * S + 100, e}, {50 * S + 200, e + 1}, {50 * S + 300, RP_QUIT}) == 0 && output[5] == 0);
        CHECK(PLAY({50 * S + 100, e}, {50 * S + 200, RP_BLUR}, {50 * S + 300, RP_QUIT}) == 0 && output[5] == 0);
        CHECK(PLAY({50 * S + 100, e}, {50 * S + 200, RP_RESTART}, {50 * S + 300, RP_QUIT}) == 0 && output[6] == 0);
    }

    // A strange save is set aside, and the player hears of it.
    file_status = RP_FOUND, file[0] = 9;
    CHECK(PLAY({51 * S, RP_QUIT}) == 0 && rejects == 1 && report_count == 1 && reports[0] == RP_REJECTED);
    file_status = RP_BAD_SAVE;
    CHECK(PLAY({51 * S, RP_QUIT}) == 0 && rejects == 1);
    file_status = RP_UNAVAILABLE;
    CHECK(PLAY({51 * S, RP_QUIT}) == 0 && rejects == 0 && reports[0] == RP_SAVE_FAILED && reports[1] == RP_SAVE_OK);

    // A screen that is busy for half a minute holds up nothing but the picture, which then catches up.
    busy_from = 51 * S, busy_to = 81 * S, seen = 0;
    CHECK(PLAY({50 * S, RP_RESTART}, {70 * S, RP_SPACE_DOWN}, {70 * S, RP_SPACE_UP}, {81 * S, RP_QUIT}) == 0);
    CHECK(!report_count && !rejects && writes >= 6 && seen < 62 && output[1] > seen);
    CHECK(ticks == 1860 && shows == ticks + 3 && waits <= ticks + 10); // One try a tick.
    CHECK(PLAY({82 * S + 1000000, RP_QUIT}) == 0 && !report_count && seen == output[1]);

    // A black screen closes the player with its progress saved. The time it was busy before does not count.
    screen = RP_NOT_SHOWN;
    busy_from = busy_to = 0;
    CHECK(PLAY({99 * S, RP_QUIT}) == 1 && report_count == 1 && reports[0] == RP_SCREEN_FAILED && writes > 0);
    CHECK(now > 52 * S && now < 53 * S);
    busy_from = 50 * S, busy_to = 60 * S;
    CHECK(PLAY({99 * S, RP_QUIT}) == 1 && report_count == 1 && reports[0] == RP_SCREEN_FAILED);
    CHECK(now > 62 * S && now < 63 * S);
#ifndef REND_LINKED
    game_destroy(game);
#endif
#ifdef REND_LIGHT
    // Read the process peak before stdout allocates a buffer.
    struct rusage_info_v4 usage;
#ifdef REND_LINKED
    size_t pool = 0; // No interpreter.
#else
    size_t pool = LIGHT_POOL_BYTES;
#endif
    CHECK(proc_pid_rusage(getpid(), RUSAGE_INFO_V4, (rusage_info_t *)&usage) == 0);
    printf("{\"headlessBytes\":%llu,\"poolBytes\":%zu,\"rounds\":%d,\"ticks\":%d,\"elapsedNs\":%lld}\n",
           usage.ri_lifetime_max_phys_footprint, pool, ROUNDS, ROUNDS * 300, elapsed);
#else
    puts("Blood platform bridge passed");
#endif
}
