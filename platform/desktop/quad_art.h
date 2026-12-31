// The GL and Metal players read the same game.rpk. Its atlas starts at a byte boundary, after the shaders.
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

enum { VERTEX, FRAGMENT, ATLAS, BACK, PARTS, FOOTER = 11, MAX_PAGES = 14, MAX_BACKGROUNDS = 64 };
#ifdef REND_LIBRARY
enum { MOST_PAGES = 10 }; // Its pictures take the place behind those.
#elif defined(REND_REPEATS)
enum { MOST_PAGES = 11 }; // Repeating pictures and what a phone keeps for itself take the other places.
#else
enum { MOST_PAGES = MAX_PAGES };
#endif
typedef struct { const void *bytes; uint32_t size; } Part;
typedef struct { Part parts[PARTS], pages[MAX_PAGES], backgrounds[MAX_BACKGROUNDS]; unsigned count, rooms; bool sharp, strips;
#ifdef REND_REPEATS
    Part repeats[8]; // Pictures that repeat, before the backgrounds in their part.
    unsigned repeating;
#endif
} QuadArt;

// A directory starts on a byte boundary. Read and check it before lending out any images.
static inline bool quad_pages(Part source, uint32_t offset, unsigned least, unsigned most, Part *pages, unsigned *length) {
    const uint8_t *bytes = source.bytes;
    if (source.size < offset + 4) return false;
    uint32_t count;
    memcpy(&count, bytes + offset, 4);
    if (count < least || count > most || source.size < offset + 4 + count * 4) return false;
    uint64_t at = offset + 4 + count * 4;
    for (unsigned i = 0; i < count; i++) {
        uint32_t size;
        memcpy(&size, bytes + offset + 4 + i * 4, 4);
        if (!size || at + size > source.size) return false;
        pages[i] = (Part){bytes + at, size};
        at += size;
    }
    *length = count;
    return at == source.size;
}

static inline bool quad_art(const uint32_t *art, uint32_t words, QuadArt *out) {
    if (words < FOOTER) return false;
    const uint32_t *info = art + words - FOOTER;
    if (info[0] != 0x31415052 || info[2] != 3 || info[7] > 1) return false;
    out->sharp = info[7] != 0;
    const uint64_t end = (uint64_t)(words - FOOTER) * 4;
    uint64_t at = info[1];
    for (unsigned i = 0; i < PARTS; i++) {
        const uint32_t size = info[3 + i];
        if (!size || at + size > end) return false;
        out->parts[i] = (Part){(const uint8_t *)art + at, size};
        at += size;
    }
    // Older artwork only understands vertex IDs 0..3.
    static const char strips[] = "const int GLOW_STRIP = 4;";
    out->strips = out->parts[VERTEX].size >= sizeof strips - 1 && !memcmp(out->parts[VERTEX].bytes, strips, sizeof strips - 1);
    Part back = out->parts[BACK];
#ifdef REND_REPEATS
    const uint8_t *front = back.bytes;
    uint32_t taken = 8;
    out->repeating = 0;
    if (back.size < taken || memcmp(front, "RPR1", 4)) return false;
    memcpy(&out->repeating, front + 4, 4);
    if (!out->repeating || out->repeating > 8 || back.size < (taken += 4 * out->repeating)) return false;
    for (unsigned i = 0; i < out->repeating; i++) {
        uint32_t size;
        memcpy(&size, front + 8 + 4 * i, 4);
        if (!size || size >= back.size - taken) return false;
        out->repeats[i] = (Part){front + taken, size};
        taken += size;
    }
    back = (Part){front + taken, back.size - taken};
#endif
    if (back.size >= 4 && !memcmp(back.bytes, "RBG1", 4)) {
        if (!quad_pages(back, 4, 1, MAX_BACKGROUNDS, out->backgrounds, &out->rooms)) return false;
    } else {
        out->rooms = 1;
        out->backgrounds[0] = back;
    }
    const Part atlas = out->parts[ATLAS];
    const uint8_t *bytes = atlas.bytes;
    if (bytes[0] == 137) { // One PNG.
        out->count = 1;
        out->pages[0] = atlas;
        return true;
    }
    return quad_pages(atlas, 0, 2, MOST_PAGES, out->pages, &out->count);
}

// Sample a bounded amount of the list, even for 100,000 sprites. Four of eight
// probes must be straight, unclipped glows at least 40 screen pixels across both
// axes to earn the extra vertices. The vertex shader checks every instance again.
static inline bool quad_glows(const uint32_t *first, uint32_t count, uint32_t width, uint32_t height, uint32_t w, uint32_t h) {
    if (count < 128) return false;
    unsigned found = 0;
    for (unsigned i = 1; i < 16; i += 2) {
        const uint32_t *q = first + ((uint64_t)i * count / 16) * 8;
        if ((q[7] & ~0x100u) != 3 || q[6]) continue;
        const uint64_t x = (q[2] & 65535) | (q[0] >> 24) << 16, y = (q[2] >> 16) | (q[1] >> 24) << 16;
        if (x * w >= (uint64_t)width * 128 * 40 && y * h >= (uint64_t)height * 128 * 40 && ++found == 4) return true;
    }
    return false;
}

// Like WebGL, only fold an unmodified opaque solid exactly the size of the stage.
// Its center equals its half-size. Each coordinate also holds the high size bits.
static inline uint32_t quad_stage_fill(const uint32_t *q, uint32_t width, uint32_t height) {
    if (q[7] || q[6] || (q[5] & 255) != 255 || width >= 65536 || height >= 65536) return 0;
    const uint32_t x = width * 128, y = height * 128;
    return q[0] == (x | (x >> 16) << 24) && q[1] == (y | (y >> 16) << 24) &&
           q[2] == ((x & 65535) | y << 16) ? q[5] : 0;
}

enum { QUAD_MASK_AT = 1024 };

// The extra draw rarely pays on short lists. A smaller screen can still have a dense
// crowd even when the extra glow vertices would cost too much.
static inline bool quad_crowd(const uint32_t *first, uint32_t count, uint32_t width, uint32_t height, uint32_t w, bool glows) {
    return glows || (w < width && quad_glows(first, count, width, height, width, height));
}

// Bound the search even for a list of nothing but solids. Require at least one
// panel as large as 1/64 of the stage so a thin rule over a crowd costs nothing.
// Return the half-open range [begin, stop) and keep any later effects in front.
// Never move a solid through an intervening translucent draw.
static inline bool quad_panels(const uint32_t *first, uint32_t count, uint32_t width, uint32_t height, uint32_t *begin, uint32_t *stop) {
    const uint64_t stage = (uint64_t)width * height;
    uint32_t end = count;
    bool large = false;
    uint32_t i = count;
    while (i && count - i < 32) {
        const uint32_t *q = first + (i - 1) * 8;
        if (q[7] || q[6] || (q[5] & 255) != 255) {
            if (large) break;
            end = --i;
            continue;
        }
        i--;
        const uint64_t x = (q[2] & 65535) | (q[0] >> 24) << 16, y = (q[2] >> 16) | (q[1] >> 24) << 16;
        large |= (x * y >> 8) >= stage; // Both sides in 128ths.
    }
    if (!large) return false;
    *begin = i;
    *stop = end;
    return true;
}
