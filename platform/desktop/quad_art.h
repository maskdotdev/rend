// The GL and Metal players read the same game.rpk. Its atlas starts at a byte boundary, after the shaders.
#pragma once
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

enum { VERTEX, FRAGMENT, ATLAS, BACK, PARTS, FOOTER = 11, MAX_PAGES = 16 };
typedef struct { const void *bytes; uint32_t size; } Part;
typedef struct { Part parts[PARTS], pages[MAX_PAGES]; unsigned count; } QuadArt;

static inline bool quad_art(const uint32_t *art, uint32_t words, QuadArt *out) {
    if (words < FOOTER) return false;
    const uint32_t *info = art + words - FOOTER;
    if (info[0] != 0x31415052 || info[2] != 3) return false;
    const uint64_t end = (uint64_t)(words - FOOTER) * 4;
    uint64_t at = info[1];
    for (unsigned i = 0; i < PARTS; i++) {
        const uint32_t size = info[3 + i];
        if (!size || at + size > end) return false;
        out->parts[i] = (Part){(const uint8_t *)art + at, size};
        at += size;
    }
    const Part atlas = out->parts[ATLAS];
    const uint8_t *bytes = atlas.bytes;
    if (bytes[0] == 137) { // One PNG.
        out->count = 1;
        out->pages[0] = atlas;
        return true;
    }
    // The page count and the size of each PNG in bytes, then the PNGs.
    uint32_t count;
    if (atlas.size < 4) return false;
    memcpy(&count, bytes, 4);
    if (count < 2 || count > MAX_PAGES || atlas.size < 4 + count * 4) return false;
    out->count = count;
    at = 4 + count * 4;
    for (unsigned i = 0; i < count; i++) {
        uint32_t size;
        memcpy(&size, bytes + 4 + i * 4, 4);
        if (!size || at + size > atlas.size) return false;
        out->pages[i] = (Part){bytes + at, size};
        at += size;
    }
    return at == atlas.size;
}

// Check the pages on the way to the card. Metal already holds the list in a shared buffer.
static inline bool valid_pages(const uint32_t *quad, uint64_t count, unsigned pages, uint32_t *copy) {
    uint32_t used = 0;
    for (uint64_t i = 0; i < count; i++, quad += 8) {
        if (copy) memcpy(copy + i * 8, quad, 8 * sizeof *quad);
        if (pages == 1) used |= quad[6];
        else {
            const unsigned page = quad[6] >> 20 & 15, kind = quad[7] & 255;
            if (page >= pages || (page && kind != 1 && kind != 6)) return false;
        }
    }
    return !(used & 0xf00000);
}
