// The CPU sprite renderer, written in Blood. Build it with
// blood build raster.draw --release --opt 3 --emit staticlib -o .rend/libraster.a
#ifndef REND_RASTER_H
#define REND_RASTER_H
#include <stddef.h>
#include <stdint.h>

enum {
    RP_RASTER_WIDTH = 320, RP_RASTER_HEIGHT = 180, RP_RASTER_PIXELS = 320 * 180,
    RP_RASTER_COLORS = 256, RP_RASTER_TEXELS = 512 * 256
};

// Draws one 960 by 540 sprite frame at a third of its size. Every count is in elements.
//
// frame:   a header of 40 words, then 12 per packet. Spare words after them are ignored.
// palette: exactly RP_RASTER_COLORS straight alpha colors, 0xAARRGGBB (BGRA in memory).
// texels:  exactly RP_RASTER_TEXELS palette indices, in rows of 512.
// dst:     at least RP_RASTER_PIXELS, in rows of 320 with no padding. Every pixel ends up opaque.
//
// Returns 1, or 0 without touching dst if a count or a packet is invalid. A packet has to cover
// whole output pixels: position and size are multiples of 3, and a sprite shows each texel as one
// or more whole pixels. Never allocates or keeps a pointer. dst must not overlap the inputs, and
// a null pointer is allowed only with a count of 0.
uint32_t rp_raster(const uint32_t *frame, size_t words, const uint32_t *palette, size_t colors,
                   const uint8_t *texels, size_t texel_count, uint32_t *dst, size_t capacity);

// Draws only the pixel_count / RP_RASTER_WIDTH rows from first_row, into the start of dst. They
// are the rows rp_raster would draw, so a small buffer can produce a whole frame, one band at a
// time. Each call checks and reads the whole frame again, so keep it unchanged between bands.
//
// pixel_count must be a nonzero multiple of RP_RASTER_WIDTH, and the band must end by row
// RP_RASTER_HEIGHT. Everything else, including the result, is as for rp_raster.
uint32_t rp_raster_rows(const uint32_t *frame, size_t frame_words, const uint32_t *palette, size_t colors,
                        const uint8_t *texels, size_t texel_count, uint32_t first_row,
                        uint32_t *dst, size_t pixel_count);
#endif
