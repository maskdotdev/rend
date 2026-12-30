// The CPU renderer of the quad list, written in Blood. Build it with
// blood build quads.draw --release --opt 3 --emit staticlib -o .rend/libquads.a
#ifndef REND_QUADS_H
#define REND_QUADS_H
#include <stddef.h>
#include <stdint.h>

// Pixels are RGBA8 in memory, premultiplied. Every count is in pixels or words. Nothing is allocated or kept, and
// the regions must not overlap. A null pointer is allowed only with a count of 0.

// Makes the copies of an atlas at a half, a quarter and an eighth of its size. `atlas` starts with its rows of
// `width` and has room for the copies behind them, so `texels` is width * height * 85 / 64. Both sides must be
// multiples of 8 up to 8192. Returns 1, or 0 with nothing written.
uint32_t rq_prepare(uint32_t *atlas, size_t texels, uint32_t width);

// Draws one list on a picture of `width` by `height`, up to 4096 each. docs/drawing.md describes the list.
// The stage fills the picture. A caller with a screen of another shape puts the black around it.
//
// atlas:  as rq_prepare left it, or empty when the list has no sprites
//         For several pages pass atlas_width 0. Put the page count and a pair of words (width, texels including
//         copies) per page before the prepared pages in atlas. Include the table in texels. Pictures that repeat
//         follow the pages, each with its copies down to one texel. Their side is in the upper half of the page count.
// back:   rows of `back_width`, or empty when the list has no backdrop
// dst:    pixels / width whole rows from `first_row`. Threads can share a picture by its rows
// light:  this call's own room for the light on those rows. ((width + 3) / 4) * (rows / 4 + 3) is always enough,
//         and a list without darkness needs none
//
// Returns 1, or 0 with dst and light untouched for a malformed list or a size that does not fit.
uint32_t rq_draw(const uint32_t *list, size_t words, const uint32_t *atlas, size_t texels, uint32_t atlas_width,
                 const uint32_t *back, size_t back_pixels, uint32_t back_width, uint32_t width, uint32_t height,
                 uint32_t first_row, uint32_t *light, size_t lights, uint32_t *dst, size_t pixels);

// As rq_draw for a whole picture. The first width flags select columns, the next height flags select rows.
// Writes only the intersections of nonzero flags. Other destination pixels keep their previous values.
// The light buffer still spans the whole picture. The limits and failure behavior are the same.
uint32_t rq_sample(const uint32_t *list, size_t words, const uint32_t *atlas, size_t texels, uint32_t atlas_width,
                   const uint32_t *back, size_t back_pixels, uint32_t back_width, uint32_t width, uint32_t height,
                   const uint32_t *mask, size_t flags, uint32_t *light, size_t lights, uint32_t *dst, size_t pixels);
#endif
