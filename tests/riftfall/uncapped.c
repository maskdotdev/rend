/* Native offscreen benchmark and differential check: replays a tape uncapped, drawing two
   frames per input through the Mac BGRA path, without display, audio or file access in the loop.
   Usage: uncapped game.rpk run.rfr
   Prints input,room,fingerprint0,fingerprint1,wallNs,decodeNs per input, then
   total,elapsedWallNs,elapsedCpuNs,finalWorldHash. Nothing is printed on a failed replay.
   Exit status: 0 success, 1 runtime failure, 2 invalid arguments. */
#define _POSIX_C_SOURCE 200809L

#include <errno.h>
#include <inttypes.h>
#include <stdalign.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <zlib.h>

#include "pixel_tape.h"
#include "game.h"

enum { WORDS = TAPE_WORLD_WORDS, FRAME = TAPE_WIDTH * TAPE_HEIGHT, PHASES = 2, SAMPLES = 32 };

typedef struct {
    uint32_t room, prints[PHASES];
    uint64_t wall_ns, decode_ns;
} Row;

static alignas(16) uint32_t world[WORDS], previous[WORDS], output[16], empty;
static alignas(16) uint32_t backdrop[FRAME], pixels[PHASES][FRAME];

static _Noreturn void fail(const char *what, const char *why) {
    fprintf(stderr, "uncapped: %s: %s\n", what, why);
    exit(1);
}

static _Noreturn void refuse(const char *call, uint32_t input) {
    const char *msg = game_last_trap_msg();
    fprintf(stderr, "uncapped: %s refused (input %" PRIu32 ", trap %" PRId32 "): %s\n",
            call, input, game_last_trap_code(), msg != NULL ? msg : "no message");
    exit(1);
}

static uint64_t nanoseconds(clockid_t clock) {
    struct timespec now;
    if (clock_gettime(clock, &now) != 0) fail("clock_gettime", strerror(errno));
    return (uint64_t)now.tv_sec * UINT64_C(1000000000) + (uint64_t)now.tv_nsec;
}

static uint8_t *read_file(const char *path, size_t *size) {
    FILE *file = fopen(path, "rb");
    if (file == NULL) fail(path, strerror(errno));
    long end = fseek(file, 0, SEEK_END) == 0 ? ftell(file) : -1;
    if (end <= 0 || end > 8 * 1024 * 1024 || fseek(file, 0, SEEK_SET) != 0) fail(path, "invalid size or unreadable");
    *size = (size_t)end;
    uint8_t *data = malloc(*size);
    if (data == NULL) fail(path, "out of memory");
    if (fread(data, 1, *size, file) != *size) fail(path, "short read");
    fclose(file);
    return data;
}

/* Archive layout: raw byte length (little endian u32), then one zlib stream. */
static uint32_t *load_art(const char *path, size_t *words) {
    size_t size = 0;
    uint32_t raw = 0;
    uint8_t *file = read_file(path, &size);
    if (size <= sizeof raw) fail(path, "truncated art archive");
    memcpy(&raw, file, sizeof raw);
    if (raw == 0 || raw > 6u * 1024 * 1024 || raw % sizeof(uint32_t) != 0) fail(path, "invalid art length");
    uint32_t *art = malloc(raw);
    if (art == NULL) fail(path, "out of memory");
    uLongf length = raw;
    uLong packed = (uLong)(size - sizeof raw);
    int status = uncompress2((Bytef *)art, &length, file + sizeof raw, &packed);
    if (status != Z_OK || length != raw || packed != size - sizeof raw)
        fail(path, "corrupt art archive");
    free(file);
    *words = raw / sizeof *art;
    return art;
}

static void load_tape(const char *path, PixelTape *tape) {
    size_t size = 0;
    uint8_t *file = read_file(path, &size);
    if (!tape_open(tape, file, size)) fail(path, "invalid replay tape");
    free(file);
}

static uint32_t fingerprint(const uint32_t *frame, uint32_t input, uint32_t phase) {
    uint32_t sample[SAMPLES];
    for (uint32_t k = 0; k < SAMPLES; k++)
        sample[k] = frame[(k * 16649 + input * 131 + phase * 73) % FRAME];
    return tape_hash(sample, SAMPLES);
}

static void play(PixelTape *tape, const uint32_t *art, size_t art_words, Row *rows) {
    for (uint32_t i = 0; i < tape->length; i++) {
        Row *row = &rows[i];
        uint32_t keys = 0, x = 0, y = 0;
        uint64_t start = nanoseconds(CLOCK_MONOTONIC);
        if (!tape_next(tape, &keys, &x, &y)) fail("tape", "ended early");
        memcpy(previous, world, sizeof world);
        if (rend_advance(keys, x, y, 3, world, WORDS, &empty, 0, &empty, 0, output, 16) != 1)
            refuse("rend_advance", i);
        /* Measure backdrop expansion separately, before the first surface is ready. */
        uint64_t decode = nanoseconds(CLOCK_MONOTONIC);
        if (rend_draw(world, WORDS, &empty, 0, previous, WORDS, art, art_words, backdrop, FRAME,
                      256, &empty, 0, output, 16) != 1) refuse("load backdrop", i);
        if (output[0] & 8192) row->decode_ns = nanoseconds(CLOCK_MONOTONIC) - decode;
        /* LOADED is the cached backdrop plus one. Rooms in a dungeon can
           share their attack pattern (ARENA) while their staging changes. */
        if (output[10] == 0) refuse("missing backdrop", i);
        row->room = output[10] - 1;
        for (uint32_t phase = 0; phase < PHASES; phase++) {
            if (rend_draw(world, WORDS, &empty, 0, previous, WORDS, art, art_words, backdrop, FRAME,
                          128 * (phase + 1), pixels[phase], FRAME, output, 16) != 1) refuse("rend_draw", i);
        }
        row->wall_ns = nanoseconds(CLOCK_MONOTONIC) - start;

        /* Both frames are still intact, so sampling stays out of the per-input time. */
        for (uint32_t phase = 0; phase < PHASES; phase++)
            row->prints[phase] = fingerprint(pixels[phase], i, phase);
    }
}

int main(int argc, char **argv) {
    if (argc != 3) {
        fprintf(stderr, "usage: uncapped game.rpk run.rfr\n");
        return 2;
    }
    PixelTape tape = {0};
    size_t art_words = 0;
    uint32_t *art = load_art(argv[1], &art_words);
    load_tape(argv[2], &tape);
    Row *rows = calloc(tape.length, sizeof *rows);
    if (rows == NULL) fail("results", "out of memory");

    if (game_thread_enter() < 0 || game_last_trap_code() != 0) refuse("game_thread_enter", 0);
    if (rend_prepare(art, art_words, backdrop, FRAME) != 1) refuse("rend_prepare", 0);
    if (rend_open(tape.seed, tape.profile, tape.version, 0, world, WORDS, &empty, 0, &empty, 0, output, 16) != 1) refuse("rend_open", 0);

    uint64_t wall = nanoseconds(CLOCK_MONOTONIC);
    uint64_t cpu = nanoseconds(CLOCK_PROCESS_CPUTIME_ID);
    play(&tape, art, art_words, rows);
    cpu = nanoseconds(CLOCK_PROCESS_CPUTIME_ID) - cpu;
    wall = nanoseconds(CLOCK_MONOTONIC) - wall;
    game_thread_leave();

    uint32_t hash = tape_hash(world, WORDS);
    if (hash != tape.final_hash) {
        fprintf(stderr, "uncapped: final world hash %" PRIu32 ", tape expects %" PRIu32 "\n",
                hash, tape.final_hash);
        return 1;
    }
    for (uint32_t i = 0; i < tape.length; i++) {
        const Row *r = &rows[i];
        printf("%" PRIu32 ",%" PRIu32 ",%" PRIu32 ",%" PRIu32 ",%" PRIu64 ",%" PRIu64 "\n",
               i, r->room, r->prints[0], r->prints[1], r->wall_ns, r->decode_ns);
    }
    printf("total,%" PRIu64 ",%" PRIu64 ",%" PRIu32 "\n", wall, cpu, hash);
    free(rows);
    free(art);
    tape_clear(&tape);
    if (fflush(stdout) != 0 || ferror(stdout)) fail("stdout", "cannot write results");
    return 0;
}
