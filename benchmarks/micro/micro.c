// Native Sunskip without a window server client. Blood owns game, input rules, player and pixels.
// --replay writes 303 BGRA frames. --play sends pictures to a terminal. --sweep and --pairs explore jumps.
#include "../../platform/native/bridge.h"
#include "../../platform/raster/raster.h"
#include "../../platform/desktop/stage.h"
#include "terminal.h"
#include "../../platform/native/linked_game.h"
#include <errno.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

extern int32_t blood_last_trap_code(void);
extern int32_t raster_last_trap_code(void);
extern const uint32_t palette[] __asm("section$start$__TEXT$__rend_atlas");
extern const uint8_t atlas_end[] __asm("section$end$__TEXT$__rend_atlas");

enum { HEADER = 40, STRIDE = 12, SPRITES = 64, WIDTH = 320, HEIGHT = 180 };
_Static_assert(WIDTH == TERM_WIDTH && HEIGHT == TERM_HEIGHT && HEIGHT % TERM_BAND == 0, "band size");

static bool interactive, failed;
static unsigned presented;
static uint64_t clock_ns;
static uint32_t frame[HEADER + STRIDE * SPRITES], saved[REND_STATE];
static uint32_t band[WIDTH * TERM_BAND];

// Use the same input timing as tests/light-frames.c. All times are measured from the title.
static const struct { uint64_t ms; uint32_t key; } trace[] = {
    {1, RP_RESTART}, {1, RP_SPACE_DOWN}, {1, RP_SPACE_UP},
    {2085, RP_UP_DOWN}, {2085, RP_UP_UP}, {5002, RP_QUIT},
};

uint64_t rp_now(void) { return interactive ? clock_gettime_nsec_np(CLOCK_UPTIME_RAW) : clock_ns; }
uint32_t rp_refresh(void) { return 60000; }

uint32_t rp_event(uint64_t wait_ns) {
    static size_t i;
    if (failed) return RP_QUIT;
    if (interactive) return term_event(wait_ns);
    if (i == REND_COUNT(trace)) { failed = true; return RP_QUIT; }
    uint64_t at = trace[i].ms * 1000000;
    if (at > clock_ns + wait_ns) { clock_ns += wait_ns; return RP_NONE; }
    if (at > clock_ns) clock_ns = at;
    return trace[i++].key;
}

uint32_t rp_evaluate(uint32_t publish, const uint32_t *input, size_t count, uint32_t *header, size_t capacity) {
    // The wire ABI reserves space for 1024 packets. Only the first 64 can be used by an arcade game.
    static uint32_t candidate[REND_WORDS];
    char err[REND_ERROR];
    if (count != REND_INPUT || capacity != HEADER) return 0;
    if (!linked_frame(input, candidate, err)) {
        fprintf(stderr, "Frame rejected: %s\n", err);
        return 0;
    }
    if (candidate[32] > SPRITES) return 0;
    memcpy(header, candidate, HEADER * sizeof *header);
    if (publish) memcpy(frame, candidate, (HEADER + STRIDE * candidate[32]) * sizeof *frame);
    return 1;
}

static bool write_band(void) {
    const uint8_t *at = (const uint8_t *)band;
    size_t left = sizeof band;
    while (left) {
        ssize_t n = write(STDOUT_FILENO, at, left);
        if (n < 0 && errno == EINTR) continue;
        if (n <= 0) return false;
        at += n;
        left -= (size_t)n;
    }
    return true;
}

uint32_t rp_show(void) {
    const uint8_t *texels = (const uint8_t *)(palette + RP_RASTER_COLORS);
    for (unsigned row = 0; row < HEIGHT; row += TERM_BAND) {
        if (!rp_raster_rows(frame, REND_COUNT(frame), palette, RP_RASTER_COLORS, texels, RP_RASTER_TEXELS,
                            row, band, REND_COUNT(band)) || raster_last_trap_code()) {
            failed = true;
            return RP_NOT_SHOWN;
        }
        bool ok = interactive ? term_band(band, row) : write_band();
        if (!ok) {
            // A signal can cut off even the title. Let the next event close the player and settle its save.
            if (!interactive || !term_stopping()) failed = true;
            return RP_NOT_SHOWN;
        }
    }
    presented++;
    return RP_SHOWN;
}

// Start every benchmark from a fresh save. Verify the player's settled checkpoint on exit.
uint32_t rp_read(uint32_t *state, size_t count) { (void)state; (void)count; return RP_NO_SAVE; }
uint32_t rp_write(const uint32_t *state, size_t count) {
    if (count != REND_STATE) return 0;
    memcpy(saved, state, sizeof saved);
    return 1;
}
void rp_reject(void) { failed = true; }
void rp_report(uint32_t code) { (void)code; failed = true; }

static int sweep(bool states) {
    enum { CASES = 301 };
    uint32_t rows[CASES * REND_STATE];
    uint64_t start = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
    if (rp_sweep(rows, REND_COUNT(rows)) != 1 || game_last_trap_code()) {
        fputs("Sunskip could not explore the jumps.\n", stderr);
        return 1;
    }
    uint64_t elapsed = clock_gettime_nsec_np(CLOCK_UPTIME_RAW) - start;
    printf("{\"cases\":%d,\"elapsedNs\":%llu,\"winningTicks\":[", CASES, elapsed);
    const char *separator = "";
    for (unsigned i = 0; i < CASES; i++) {
        if (!rows[i * REND_STATE + 2]) continue;
        printf("%s%u", separator, i);
        separator = ",";
    }
    if (states) {
        printf("],\"checkpoints\":[");
        for (unsigned i = 0; i < CASES; i++) {
            printf("%s[", i ? "," : "");
            for (unsigned j = 0; j < REND_STATE; j++) printf("%s%u", j ? "," : "", rows[i * REND_STATE + j]);
            putchar(']');
        }
    }
    puts("]}");
    return ferror(stdout) || fflush(stdout);
}

// Keep only one row of the triangular search in memory. Both taps use absolute game ticks.
static int pairs(bool raw) {
    enum { END = 300 };
    uint32_t row[END * REND_STATE];
    uint64_t elapsed = 0;
    const char *separator = "";
    if (!raw) printf("{\"cases\":%u,\"winningPairs\":[", END * (END + 1u) / 2);
    for (unsigned first = 0; first < END; first++) {
        size_t words = (END - first) * REND_STATE;
        uint64_t start = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
        if (rp_pair_row(first, row, words) != 1 || game_last_trap_code()) {
            fprintf(stderr, "Sunskip stopped at first jump %u.\n", first);
            return 1;
        }
        elapsed += clock_gettime_nsec_np(CLOCK_UPTIME_RAW) - start;
        if (raw) {
            if (fwrite(row, sizeof *row, words, stdout) != words) return 1;
        } else {
            for (unsigned i = 0; i < END - first; i++) {
                if (row[i * REND_STATE + 2] < 2) continue;
                printf("%s[%u,%u]", separator, first, first + i + 1);
                separator = ",";
            }
        }
    }
    if (raw) fprintf(stderr, "simulationNs=%llu\n", elapsed);
    else printf("],\"simulationNs\":%llu}\n", elapsed);
    return ferror(stdout) || fflush(stdout);
}

int main(int argc, char **argv) {
    if (argc >= 2 && !strcmp(argv[1], "--pairs")) {
        if (argc == 2) return pairs(false);
        if (argc == 3 && !strcmp(argv[2], "--raw") && !isatty(STDOUT_FILENO)) return pairs(true);
    }
    if (argc >= 2 && !strcmp(argv[1], "--sweep")) {
        if (argc == 2) return sweep(false);
        if (argc == 3 && !strcmp(argv[2], "--states")) return sweep(true);
    }
    interactive = argc == 2 && !strcmp(argv[1], "--play");
    if (!interactive && (argc != 2 || strcmp(argv[1], "--replay") || isatty(STDOUT_FILENO))) {
        fputs("Use --play in Ghostty or Kitty, --sweep [--states] or --pairs for jump timings,\n"
              "or redirect --replay or --pairs --raw to a file.\n", stderr);
        return 2;
    }
    if ((uintptr_t)atlas_end - (uintptr_t)palette != 4 * RP_RASTER_COLORS + RP_RASTER_TEXELS) return 1;
    if (interactive && !term_begin()) return 1;
    int result = rp_run();
    if (interactive) term_end();
    bool interrupted = interactive && term_stopping();
    if (result || blood_last_trap_code() || failed || (!presented && !interrupted) ||
        saved[0] != 3 || saved[4] || saved[5] || saved[10]) {
        fputs("Sunskip could not finish the run.\n", stderr);
        return 1;
    }
    if (!interactive && (presented != 303 || saved[1] != 300 || saved[2] != 1 || saved[3] != 1 || saved[6] != 2)) {
        fputs("Sunskip replay diverged.\n", stderr);
        return 1;
    }
    fprintf(stderr, "Sunskip  frames=%u tick=%u score=%u best=%u phase=%u\n",
            presented, saved[1], saved[2], saved[3], saved[6]);
    return 0;
}
