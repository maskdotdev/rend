// Plays a short game with the light player's own interpreter, limits and renderer, without a window.
// tools/export/apple runs it before packaging. It is never shipped.
//
//   LightSmoke game.wasm atlas.r8 HEADLESS_LIMIT_BYTES
#include "../../platform/portable/light.h"
#include "../../platform/raster/raster.h"
#include "stage.h"
#include <errno.h>
#include <libproc.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

// From docs/preview-protocol.md.
enum { ABI = 2, RENDER = 0, DOWN = 1, UP = 2, POINTER = 1, STATE_IN = REND_INPUT - REND_STATE };
enum { TICK = 1, COUNT = 32, PACKETS = 40, STRIDE = 12, BIAS = 4096 };
enum { PLAY_TICKS = 600 }; // Ten seconds, enough for most rounds to end.

extern int32_t raster_last_trap_code(void);
extern const char *raster_last_trap_msg(void);

static uint32_t input[REND_INPUT], frame[REND_WORDS], pixels[RP_RASTER_PIXELS];
static struct { uint32_t palette[RP_RASTER_COLORS]; uint8_t texels[RP_RASTER_TEXELS]; } atlas; // As in the file.

static _Noreturn void refuse(const char *format, ...) {
    va_list args;
    va_start(args, format);
    fputs("Light player check failed: ", stderr);
    vfprintf(stderr, format, args);
    fputc('\n', stderr);
    va_end(args);
    exit(1);
}

static bool rasterize(void) {
    bool drawn = rp_raster(frame, REND_WORDS, atlas.palette, RP_RASTER_COLORS, atlas.texels, RP_RASTER_TEXELS,
                           pixels, RP_RASTER_PIXELS);
    if (raster_last_trap_code()) {
        const char *why = raster_last_trap_msg();
        refuse("the renderer stopped at tick %u: %s", frame[TICK], why ? why : "Blood trap");
    }
    return drawn;
}

static void draw(void) {
    if (rasterize()) return;
    // The renderer does not say which packet it refused, so offer them one at a time.
    uint32_t count = frame[COUNT], *p = frame + PACKETS;
    frame[COUNT] = 1;
    for (uint32_t i = 0; i < count; i++) {
        memmove(p, frame + PACKETS + i * STRIDE, STRIDE * sizeof *p);
        if (!rasterize())
            refuse("the renderer cannot draw packet %u at tick %u (kind %u, position %d,%d, size %ux%u, source %ux%u). "
                   "Use positions and sizes that are multiples of %d, and scale sprites by whole output pixels.",
                   i, frame[TICK], p[0], (int)p[1] - BIAS, (int)p[2] - BIAS, p[3], p[4], p[7], p[8],
                   STAGE_W / RP_RASTER_WIDTH);
    }
    refuse("the renderer refused the frame at tick %u", frame[TICK]);
}

static void turn(Game *game, uint32_t ticks, uint32_t op, bool drawn) {
    char err[REND_ERROR];
    bool press = op != RENDER;
    const uint32_t request[STATE_IN] = {
        ABI, ticks, op, press ? STAGE_W / 2 : 0, press ? STAGE_H / 2 : 0, press ? POINTER : 0, UINT32_MAX,
    };
    memcpy(input, request, sizeof request);
    if (!game_frame(game, input, frame, err))
        refuse("the game stopped after tick %u, operation %u, with poolLimitBytes at %d bytes: %s",
               input[STATE_IN + TICK], op, LIGHT_POOL_BYTES, err);
    memcpy(input + STATE_IN, frame, REND_STATE * sizeof *input);
    if (drawn) draw();
}

// From a fresh title, through one tap.
static void play(Game *game, bool drawn) {
    memset(input, 0, sizeof input);
    turn(game, 0, RENDER, drawn);
    turn(game, 0, DOWN, drawn);
    turn(game, 1, RENDER, drawn);
    turn(game, 0, UP, drawn);
    for (int i = 1; i < PLAY_TICKS; i++) turn(game, 1, RENDER, drawn);
}

static void read_atlas(const char *path) {
    FILE *file = fopen(path, "rb");
    if (!file) refuse("%s: %s", path, strerror(errno));
    if (fread(&atlas, sizeof atlas, 1, file) != 1 || fgetc(file) != EOF)
        refuse("%s is not an atlas of %zu bytes", path, sizeof atlas);
    fclose(file);
}

int main(int argc, char **argv) {
    long long limit = argc == 4 ? strtoll(argv[3], NULL, 10) : 0;
    if (limit <= 0) return fputs("usage: LightSmoke game.wasm atlas.r8 HEADLESS_LIMIT_BYTES\n", stderr), 2;

    char err[REND_ERROR];
    Game *game = game_load(argv[1], err);
    if (!game)
        refuse("the game cannot start with poolLimitBytes at %d bytes: %s. If the interpreter ran out of memory, "
               "raise poolLimitBytes in memory.json or make game.wasm smaller.", LIGHT_POOL_BYTES, err);
    play(game, false);

    // Until here nothing has touched the atlas or the pixels, which are not part of a headless game.
    struct rusage_info_v4 usage;
    if (proc_pid_rusage(getpid(), RUSAGE_INFO_V4, (rusage_info_t *)&usage))
        refuse("cannot measure headless memory: %s", strerror(errno));
    unsigned long long peak = usage.ri_lifetime_max_phys_footprint;
    if (peak >= (unsigned long long)limit)
        refuse("the headless game peaked at %llu bytes and must stay below headlessLimitBytes, %lld bytes. "
               "Lower poolLimitBytes or raise headlessLimitBytes in memory.json, or make game.wasm smaller.", peak, limit);

    read_atlas(argv[2]);
    play(game, true);
    game_destroy(game);
    printf("Light player check passed: %d ticks, interpreter pool of %d bytes, headless peak of %llu bytes (limit %lld)\n",
           PLAY_TICKS, LIGHT_POOL_BYTES, peak, limit);
}
