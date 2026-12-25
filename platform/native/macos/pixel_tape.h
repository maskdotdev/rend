/* Input recordings for games that draw pixels. The generated pixel_tape_format.h gives each
   game its format and limits. See tools/pixels/tape.mjs. */
#ifndef REND_PIXEL_TAPE_H
#define REND_PIXEL_TAPE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include "pixel_tape_format.h"

_Static_assert(__BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__, "tapes are little endian");

enum { TAPE_FIRST_RUNS = 64 };
#define TAPE_POS_MASK ((1u << TAPE_RUN_SHIFT) - 1)
#define TAPE_RUN_MAX (1u << (32 - TAPE_RUN_SHIFT))
_Static_assert((uint64_t)TAPE_MAX_TICKS * TAPE_RUN_MAX <= UINT32_MAX, "a full tape of longest runs must fit");

static const uint32_t tape_magics[TAPE_VERSIONS] = { TAPE_MAGICS };

/* Zero-initialize before first use. Nothing is allocated until the first append or open. */
typedef struct PixelTape {
    uint32_t seed, profile, length, final_hash, version;
    bool failed;
    uint32_t *words;             /* file image: header, then two words per run */
    uint32_t runs, capacity;     /* counted in runs */
    uint32_t play_run, play_tick; /* playback cursor */
} PixelTape;

static inline void tape_clear(PixelTape *t) {
    free(t->words);
    memset(t, 0, sizeof *t);
}

static inline void tape_start(PixelTape *t, uint32_t seed, uint32_t profile) {
    tape_clear(t);
    t->version = TAPE_VERSIONS;
    t->seed = seed;
    t->profile = profile;
    t->failed = (profile & ~TAPE_MAX_PROFILE) != 0;
}

/* FNV-style regression check over words. It detects accidents, not tampering. */
static inline uint32_t tape_hash(const uint32_t *words, size_t n) {
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < n; i++) h = (h ^ words[i]) * 16777619u;
    return h;
}

static inline uint32_t tape_x(uint32_t packed) {
    return packed & ((1u << TAPE_Y_SHIFT) - 1);
}

static inline uint32_t tape_y(uint32_t packed) {
    return (packed & TAPE_POS_MASK) >> TAPE_Y_SHIFT;
}

static inline bool tape_input_valid(uint32_t keys, uint32_t x, uint32_t y) {
    return !(keys & ~TAPE_MAX_KEYS) && x < TAPE_WIDTH && y < TAPE_HEIGHT;
}

static inline bool tape_grow(PixelTape *t) {
    uint32_t capacity = t->capacity ? t->capacity * 2 : TAPE_FIRST_RUNS;
    if (capacity > TAPE_MAX_TICKS) capacity = TAPE_MAX_TICKS;
    size_t count = TAPE_HEADER_WORDS + 2 * (size_t)capacity;
    uint32_t *words = realloc(t->words, count * sizeof *words);
    if (!words) return false;
    t->words = words;
    t->capacity = capacity;
    return true;
}

/* Records one tick. Any failure is sticky until the tape is cleared or restarted. */
static inline bool tape_append(PixelTape *t, uint32_t keys, uint32_t x, uint32_t y) {
    if (t->failed) return false;
    if (!tape_input_valid(keys, x, y) || t->length >= TAPE_MAX_TICKS) {
        t->failed = true;
        return false;
    }
    uint32_t pos = x | y << TAPE_Y_SHIFT;
    if (t->runs) {
        uint32_t *last = t->words + TAPE_HEADER_WORDS + 2 * (size_t)(t->runs - 1);
        bool same = last[0] == keys && (last[1] & TAPE_POS_MASK) == pos;
        if (same && (last[1] >> TAPE_RUN_SHIFT) < TAPE_RUN_MAX - 1) {
            last[1] += 1u << TAPE_RUN_SHIFT;
            t->length++;
            return true;
        }
    }
    if (t->runs == t->capacity && !tape_grow(t)) {
        t->failed = true;
        return false;
    }
    uint32_t *run = t->words + TAPE_HEADER_WORDS + 2 * (size_t)t->runs;
    run[0] = keys;
    run[1] = pos;
    t->runs++;
    t->length++;
    return true;
}

/* Finalizes the header. The result is owned by t and valid until t is next modified. */
static inline const uint32_t *tape_bytes(PixelTape *t, const uint32_t *world, size_t *numBytes) {
    *numBytes = 0;
    if (t->failed || !t->runs || !world || (t->profile & ~TAPE_MAX_PROFILE)) return NULL;
    if (t->version < 1 || t->version > TAPE_VERSIONS) return NULL;
    size_t count = TAPE_HEADER_WORDS + 2 * (size_t)t->runs;
    t->final_hash = tape_hash(world, TAPE_WORLD_WORDS);
    t->words[TAPE_MAGIC] = tape_magics[t->version - 1];
    t->words[TAPE_SEED] = t->seed;
    t->words[TAPE_PROFILE] = t->profile;
    t->words[TAPE_LENGTH] = t->length;
    t->words[TAPE_FINAL_HASH] = t->final_hash;
    t->words[TAPE_CHECKSUM] = 0;
    t->words[TAPE_CHECKSUM] = tape_hash(t->words, count);
    *numBytes = count * sizeof *t->words;
    return t->words;
}

/* The rules a tape was recorded with, counted from 1, or 0 for an unknown format. */
static inline uint32_t tape_version(uint32_t magic) {
    for (uint32_t i = 0; i < TAPE_VERSIONS; i++)
        if (tape_magics[i] == magic) return i + 1;
    return 0;
}

static inline bool tape_validate(uint32_t *words, size_t count) {
    uint32_t checksum = words[TAPE_CHECKSUM];
    words[TAPE_CHECKSUM] = 0;
    bool intact = tape_hash(words, count) == checksum;
    words[TAPE_CHECKSUM] = checksum;
    if (!intact || !tape_version(words[TAPE_MAGIC]) || (words[TAPE_PROFILE] & ~TAPE_MAX_PROFILE)) return false;

    uint32_t ticks = 0;
    for (size_t i = TAPE_HEADER_WORDS; i < count; i += 2) {
        uint32_t packed = words[i + 1];
        if (!tape_input_valid(words[i], tape_x(packed), tape_y(packed))) return false;
        ticks += (packed >> TAPE_RUN_SHIFT) + 1;
    }
    return ticks == words[TAPE_LENGTH] && ticks <= TAPE_MAX_TICKS;
}

/* Loads a private copy, rewound to the first tick. On failure t is left unchanged. */
static inline bool tape_open(PixelTape *t, const void *data, size_t size) {
    const size_t header = TAPE_HEADER_WORDS * sizeof(uint32_t);
    const size_t run = 2 * sizeof(uint32_t);
    if (!data || size < header + run || (size - header) % run) return false;
    size_t runs = (size - header) / run;
    if (runs > TAPE_MAX_TICKS) return false;

    uint32_t *words = malloc(size);
    if (!words) return false;
    memcpy(words, data, size);
    if (!tape_validate(words, size / sizeof *words)) {
        free(words);
        return false;
    }
    tape_clear(t);
    t->version = tape_version(words[TAPE_MAGIC]);
    t->seed = words[TAPE_SEED];
    t->profile = words[TAPE_PROFILE];
    t->length = words[TAPE_LENGTH];
    t->final_hash = words[TAPE_FINAL_HASH];
    t->words = words;
    t->runs = t->capacity = (uint32_t)runs;
    return true;
}

/* Plays one tick. Returns false at the end, leaving the outputs untouched. */
static inline bool tape_next(PixelTape *t, uint32_t *keys, uint32_t *x, uint32_t *y) {
    if (t->failed || !t->runs) return false;
    const uint32_t *run = t->words + TAPE_HEADER_WORDS + 2 * (size_t)t->play_run;
    if (t->play_tick > run[1] >> TAPE_RUN_SHIFT) {
        if (t->play_run + 1 >= t->runs) return false;
        t->play_run++;
        t->play_tick = 0;
        run += 2;
    }
    t->play_tick++;
    *keys = run[0];
    *x = tape_x(run[1]);
    *y = tape_y(run[1]);
    return true;
}

#endif /* REND_PIXEL_TAPE_H */
