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
#ifdef TAPE_MESSAGE_WORDS
    uint32_t *messages;
    uint32_t used, room, cursor;
#endif
} PixelTape;

static inline void tape_clear(PixelTape *t) {
#ifdef TAPE_MESSAGE_WORDS
    free(t->messages);
#endif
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

#ifdef TAPE_MESSAGE_WORDS
#define TAPE_HAS_MESSAGES (1u << 31)
#define TAPE_BATCH ((2 + TAPE_MESSAGE_WORDS) * TAPE_QUEUE + TAPE_ENGINE_WORDS)

static inline bool tape_batch(const uint32_t *data, uint32_t n) {
    static const uint32_t engine[16] = { TAPE_ENGINE };
    uint32_t count = 0, seen = 0;
    for (uint32_t at = 0; at < n;) {
        if (n - at < 2) return false;
        uint32_t kind = data[at], size = data[at + 1];
        if (size > n - at - 2) return false;
#ifdef TAPE_BAG
        if (kind != TAPE_BAG || !size) return false;
#endif
        if (kind >= 16) {
            if (++count > TAPE_QUEUE || size > TAPE_MESSAGE_WORDS) return false;
        } else {
            if (!engine[kind] || size > engine[kind] || (seen & (1u << kind))) return false;
            seen |= 1u << kind;
        }
        at += size + 2;
    }
    return true;
}

/* A picture can precede the first input. Look up its opening message without moving the cursor. */
static inline uint32_t tape_first(const PixelTape *t, uint32_t kind, uint32_t *to) {
    if (!t->used || t->messages[0]) return 0;
    for (uint32_t at = 2; at < 2 + t->messages[1];) {
        uint32_t n = 2 + t->messages[at + 1];
        if (t->messages[at] == kind) {
            memcpy(to, t->messages + at, n * sizeof *to);
            return n;
        }
        at += n;
    }
    return 0;
}

/* Record the tick and its entire batch together. */
static inline bool tape_record(PixelTape *t, uint32_t keys, uint32_t x, uint32_t y, const uint32_t *data, uint32_t n) {
    if (t->failed) return false;
    if (!n) return tape_append(t, keys, x, y);
#ifdef TAPE_BAG
    if (t->length) { t->failed = true; return false; }
#endif
    if (!data || n > TAPE_BATCH || t->used + n + 2 > TAPE_MESSAGE_LIMIT || !tape_batch(data, n)) {
        t->failed = true;
        return false;
    }
    uint32_t end = t->used + n + 2;
    if (end > t->room) {
        uint32_t room = t->room ? t->room * 2 : 128;
        if (room < end) room = end;
        if (room > TAPE_MESSAGE_LIMIT) room = TAPE_MESSAGE_LIMIT;
        uint32_t *messages = realloc(t->messages, room * sizeof *messages);
        if (!messages) {
            t->failed = true;
            return false;
        }
        t->messages = messages;
        t->room = room;
    }
    if (!tape_append(t, keys, x, y)) return false;
    t->messages[t->used++] = t->length - 1;
    t->messages[t->used++] = n;
    memcpy(t->messages + t->used, data, n * sizeof *data);
    t->used += n;
    return true;
}

/* Once per tick in order, starting at zero. The whole tail was checked on open. */
static inline uint32_t tape_messages(PixelTape *t, uint32_t tick, uint32_t *data) {
    if (t->cursor == t->used || t->messages[t->cursor] != tick) return 0;
    uint32_t n = t->messages[t->cursor + 1];
    memcpy(data, t->messages + t->cursor + 2, n * sizeof *data);
    t->cursor += 2 + n;
    return n;
}

static inline bool tape_tail(const uint32_t *data, uint32_t used, uint32_t ticks) {
    uint32_t first = 0;
    for (uint32_t at = 0; at < used;) {
        if (used - at < 2 || data[at] < first || data[at] >= ticks) return false;
#ifdef TAPE_BAG
        if (data[at]) return false;
#endif
        first = data[at] + 1;
        uint32_t n = data[at + 1];
        if (!n || n > used - at - 2 || !tape_batch(data + at + 2, n)) return false;
        at += n + 2;
    }
    return true;
}
#endif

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
#ifdef TAPE_MESSAGE_WORDS
    if (t->used) {
        size_t room = TAPE_HEADER_WORDS + 2 * (size_t)t->capacity + t->used + 1;
        uint32_t *words = realloc(t->words, room * sizeof *words);
        if (!words) return NULL;
        t->words = words;
        words[TAPE_LENGTH] |= TAPE_HAS_MESSAGES;
        memcpy(words + count, t->messages, t->used * sizeof *words);
        count += t->used;
        words[count++] = t->used;
    }
#endif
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

static inline bool tape_validate(uint32_t *words, size_t count, size_t runs, uint32_t length) {
    uint32_t checksum = words[TAPE_CHECKSUM];
    words[TAPE_CHECKSUM] = 0;
    bool intact = tape_hash(words, count) == checksum;
    words[TAPE_CHECKSUM] = checksum;
    if (!intact || !tape_version(words[TAPE_MAGIC]) || (words[TAPE_PROFILE] & ~TAPE_MAX_PROFILE)) return false;

    uint32_t ticks = 0;
    for (size_t i = TAPE_HEADER_WORDS; i < TAPE_HEADER_WORDS + 2 * runs; i += 2) {
        uint32_t packed = words[i + 1];
        if (!tape_input_valid(words[i], tape_x(packed), tape_y(packed))) return false;
        ticks += (packed >> TAPE_RUN_SHIFT) + 1;
    }
    return ticks == length && ticks <= TAPE_MAX_TICKS;
}

/* Loads a private copy, rewound to the first tick. On failure t is left unchanged. */
static inline bool tape_open(PixelTape *t, const void *data, size_t size) {
    const size_t header = TAPE_HEADER_WORDS * sizeof(uint32_t);
    const size_t run = 2 * sizeof(uint32_t);
    size_t limit = header + TAPE_MAX_TICKS * run;
#ifdef TAPE_MESSAGE_WORDS
    limit += (TAPE_MESSAGE_LIMIT + 1) * sizeof(uint32_t);
#endif
    if (!data || size < header + run || size > limit || size % sizeof(uint32_t)) return false;
    uint32_t *words = malloc(size);
    if (!words) return false;
    memcpy(words, data, size);
    size_t count = size / sizeof *words, end = count;
    uint32_t length = words[TAPE_LENGTH];
#ifdef TAPE_MESSAGE_WORDS
    uint32_t used = 0;
    if (length & TAPE_HAS_MESSAGES) {
        length ^= TAPE_HAS_MESSAGES;
        used = words[count - 1];
        if (!used || used > TAPE_MESSAGE_LIMIT || used + TAPE_HEADER_WORDS + 3 > count) goto invalid;
        end -= used + 1;
        if (!tape_tail(words + end, used, length)) goto invalid;
    }
#endif
    size_t runs = (end - TAPE_HEADER_WORDS) / 2;
    if ((end - TAPE_HEADER_WORDS) % 2 || runs > TAPE_MAX_TICKS || !tape_validate(words, count, runs, length)) goto invalid;
#ifdef TAPE_MESSAGE_WORDS
    uint32_t *messages = NULL;
    if (used) {
        messages = malloc(used * sizeof *messages);
        if (!messages) goto invalid;
        memcpy(messages, words + end, used * sizeof *messages);
    }
#endif
    tape_clear(t);
#ifdef TAPE_MESSAGE_WORDS
    t->messages = messages;
    t->used = t->room = used;
#endif
    t->version = tape_version(words[TAPE_MAGIC]);
    t->seed = words[TAPE_SEED];
    t->profile = words[TAPE_PROFILE];
    t->length = length;
    t->final_hash = words[TAPE_FINAL_HASH];
    t->words = words;
    t->runs = t->capacity = (uint32_t)runs;
    return true;
invalid:
    free(words);
    return false;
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
