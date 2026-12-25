#ifndef REND_RIFT_TAPE_H
#define REND_RIFT_TAPE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

_Static_assert(__BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__, "Riftfall tapes are little endian");

enum {
    TAPE_V1 = 0x31524652, TAPE_V2 = 0x32524652, /* "RFR1", "RFR2" */
    TAPE_HEADER_WORDS = 6,
    TAPE_WORLD_WORDS = 16384,
    TAPE_MAX_TICKS = 216000,
    TAPE_MAX_PROFILE = 0xffffff,
    TAPE_MAX_KEYS = 0x3ffff,
    TAPE_WIDTH = 960,
    TAPE_HEIGHT = 540,
    TAPE_FIRST_RUNS = 64,
    TAPE_RUN_SHIFT = 20,
    TAPE_POS_MASK = (1 << TAPE_RUN_SHIFT) - 1,
    TAPE_RUN_MAX = 4096
};

/* Zero-initialize before first use. Nothing is allocated until the first append or open. */
typedef struct RiftTape {
    uint32_t seed, profile, length, final_hash, version;
    bool failed;
    uint32_t *words;             /* file image: header, then two words per run */
    uint32_t runs, capacity;     /* counted in runs */
    uint32_t play_run, play_tick; /* playback cursor */
} RiftTape;

static inline void tape_clear(RiftTape *t) {
    free(t->words);
    memset(t, 0, sizeof *t);
}

static inline void tape_start(RiftTape *t, uint32_t seed, uint32_t profile) {
    tape_clear(t);
    t->version = 2;
    t->seed = seed;
    t->profile = profile;
    t->failed = profile > TAPE_MAX_PROFILE;
}

/* FNV-style regression check over words. It detects accidents, not tampering. */
static inline uint32_t tape_hash(const uint32_t *words, size_t n) {
    uint32_t h = 2166136261u;
    for (size_t i = 0; i < n; i++) h = (h ^ words[i]) * 16777619u;
    return h;
}

static inline bool tape_input_valid(uint32_t keys, uint32_t x, uint32_t y) {
    return keys <= TAPE_MAX_KEYS && x < TAPE_WIDTH && y < TAPE_HEIGHT;
}

static inline bool tape_grow(RiftTape *t) {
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
static inline bool tape_append(RiftTape *t, uint32_t keys, uint32_t x, uint32_t y) {
    if (t->failed) return false;
    if (!tape_input_valid(keys, x, y) || t->length >= TAPE_MAX_TICKS) {
        t->failed = true;
        return false;
    }
    uint32_t pos = x | y << 10;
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
static inline const uint32_t *tape_bytes(RiftTape *t, const uint32_t *world, size_t *numBytes) {
    *numBytes = 0;
    if (t->failed || !t->runs || !world || t->profile > TAPE_MAX_PROFILE) return NULL;
    size_t count = TAPE_HEADER_WORDS + 2 * (size_t)t->runs;
    t->final_hash = tape_hash(world, TAPE_WORLD_WORDS);
    t->words[0] = t->version == 1 ? TAPE_V1 : TAPE_V2;
    t->words[1] = t->seed;
    t->words[2] = t->profile;
    t->words[3] = t->length;
    t->words[4] = t->final_hash;
    t->words[5] = 0;
    t->words[5] = tape_hash(t->words, count);
    *numBytes = count * sizeof *t->words;
    return t->words;
}

static inline bool tape_validate(uint32_t *words, size_t count) {
    uint32_t checksum = words[5];
    words[5] = 0;
    bool intact = tape_hash(words, count) == checksum;
    words[5] = checksum;
    if (!intact || (words[0] != TAPE_V1 && words[0] != TAPE_V2) || words[2] > TAPE_MAX_PROFILE) return false;

    uint32_t ticks = 0; /* cannot overflow: at most 216000 runs of 4096 */
    for (size_t i = TAPE_HEADER_WORDS; i < count; i += 2) {
        uint32_t packed = words[i + 1];
        if (!tape_input_valid(words[i], packed & 1023, packed >> 10 & 1023)) return false;
        ticks += (packed >> TAPE_RUN_SHIFT) + 1;
    }
    return ticks == words[3] && ticks <= TAPE_MAX_TICKS;
}

/* Loads a private copy, rewound to the first tick. On failure t is left unchanged. */
static inline bool tape_open(RiftTape *t, const void *data, size_t size) {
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
    t->version = words[0] == TAPE_V1 ? 1 : 2;
    t->seed = words[1];
    t->profile = words[2];
    t->length = words[3];
    t->final_hash = words[4];
    t->words = words;
    t->runs = t->capacity = (uint32_t)runs;
    return true;
}

/* Plays one tick. Returns false at the end, leaving the outputs untouched. */
static inline bool tape_next(RiftTape *t, uint32_t *keys, uint32_t *x, uint32_t *y) {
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
    *x = run[1] & 1023;
    *y = run[1] >> 10 & 1023;
    return true;
}

#endif /* REND_RIFT_TAPE_H */
