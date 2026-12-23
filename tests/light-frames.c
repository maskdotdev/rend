// Plays one fixed game through the release player and draws every shown frame with the Blood renderer.
// Writes 303 raw 320 by 180 BGRA pictures to stdout, in simulated time and without a window:
//
//   light-frames game.wasm atlas.r8 | shasum -a 256
//
// Also times each draw once in real time, for one line on stderr. The game never sees that clock.
// Build raster.draw with --rt-prefix raster, so its runtime can sit beside the player's.
#include "../platform/native/bridge.h"
#include "../platform/raster/raster.h"
#include "stage.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define MS 1000000ull
#define SHOWS 303
#define CHECK(x) do { if (!(x)) { fprintf(stderr, "FAILED line %d: %s\n", __LINE__, #x); exit(1); } } while (0)

extern int32_t blood_last_trap_code(void);
extern int32_t raster_last_trap_code(void);

// The title is on screen before the first event. After the restart, tick 125 is due at 2083.3 ms and 300 at 5000.
static const struct { uint64_t at; uint32_t event; } script[] = {
    {1 * MS, RP_RESTART}, {1 * MS, RP_SPACE_DOWN}, {1 * MS, RP_SPACE_UP},
    {2085 * MS, RP_UP_DOWN}, {2085 * MS, RP_UP_UP}, {5002 * MS, RP_QUIT},
};
static Game *game;
static uint64_t now;
static size_t cue;
static uint32_t shows, frames[2][REND_WORDS], *shown = frames[0], *next = frames[1];
static uint32_t pixels[RP_RASTER_PIXELS];
static uint64_t took[SHOWS]; // Nanoseconds in rp_raster, by frame.
static struct { uint32_t palette[RP_RASTER_COLORS]; uint8_t texels[RP_RASTER_TEXELS]; } atlas; // As in the file.

uint64_t rp_now(void) { return now; }
uint32_t rp_refresh(void) { return 60000; }
uint32_t rp_event(uint64_t wait_ns) {
    CHECK(cue < REND_COUNT(script));
    if (script[cue].at > now + wait_ns) { now += wait_ns; return RP_NONE; }
    if (script[cue].at > now) now = script[cue].at;
    return script[cue++].event;
}
uint32_t rp_evaluate(uint32_t publish, const uint32_t *request, size_t count, uint32_t *header, size_t capacity) {
    char err[REND_ERROR];
    CHECK(count == REND_INPUT && capacity == REND_INPUT);
    if (!game_frame(game, request, next, err)) { fprintf(stderr, "%s\n", err); exit(1); }
    memcpy(header, next, capacity * sizeof *header);
    if (publish) { uint32_t *old = shown; shown = next; next = old; }
    return 1;
}
uint32_t rp_show(void) {
    // The title, the start, ticks 1 to 125, the jump at 125, then 126 to 300.
    CHECK(shown[1] == (shows < 2 ? 0 : shows < 127 ? shows - 1 : shows - 2));
    CHECK(shows < SHOWS);
    uint64_t start = clock_gettime_nsec_np(CLOCK_UPTIME_RAW);
    uint32_t drawn = rp_raster(shown, REND_WORDS, atlas.palette, RP_RASTER_COLORS, atlas.texels, RP_RASTER_TEXELS,
                               pixels, RP_RASTER_PIXELS);
    took[shows] = clock_gettime_nsec_np(CLOCK_UPTIME_RAW) - start;
    CHECK(drawn == 1 && raster_last_trap_code() == 0);
    CHECK(fwrite(pixels, sizeof pixels, 1, stdout) == 1);
    shows++;
    return 1;
}
uint32_t rp_read(uint32_t *state, size_t count) { (void)state, (void)count; return RP_NO_SAVE; }
uint32_t rp_write(const uint32_t *state, size_t count) { (void)state; return count == REND_STATE; }
void rp_reject(void) { CHECK(!"no save to reject"); }
void rp_report(uint32_t code) { fprintf(stderr, "the player reported %u\n", code); exit(1); }

static int ascending(const void *left, const void *right) {
    uint64_t a = *(const uint64_t *)left, b = *(const uint64_t *)right;
    return (a > b) - (a < b);
}
// Nearest rank: of n sorted draws after the first, take number ceil(percent * n / 100), counting from 1.
static double rank_us(size_t percent) { return took[(percent * (SHOWS - 1) + 99) / 100] / 1e3; }

int main(int argc, char **argv) {
    char err[REND_ERROR];
    CHECK(argc == 3);
    FILE *file = fopen(argv[2], "rb");
    CHECK(file && fread(&atlas, sizeof atlas, 1, file) == 1 && fgetc(file) == EOF);
    fclose(file);
    game = game_load(argv[1], err);
    if (!game) { fprintf(stderr, "%s\n", err); return 1; }
    CHECK(rp_run() == 0 && blood_last_trap_code() == 0);
    CHECK(shows == SHOWS && shown[1] == 300 && shown[2] == 1 && shown[6] == 2); // One crab cleared, then a crash.
    game_destroy(game);
    CHECK(fflush(stdout) == 0);
    qsort(took + 1, SHOWS - 1, sizeof *took, ascending);
    fprintf(stderr, "Blood raster only, no display: first %.1f us, next %d median %.1f us, p95 %.1f us, p99 %.1f us\n",
            took[0] / 1e3, SHOWS - 1, rank_us(50), rank_us(95), rank_us(99));
}
