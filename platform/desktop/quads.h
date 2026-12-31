// Draws the list of rend.Canvas, which docs/drawing.md describes, for the packed session player. Every call needs the
// same current OpenGL context.
#pragma once
#include "stage.h"

typedef struct Quads Quads;
// Takes the artwork that tools/pixels/packet-art.mjs packs and borrows it only until this returns. Pictures go to the
// framebuffer that is bound now.
Quads *quads_open(const uint32_t *art, uint32_t words, const char *folder, char *error);
// Draws one list over a framebuffer of this many pixels. Borrow fresh views for this call only.
// The VM may have moved the artwork since the last call. A room change reads one compressed page.
bool quads_draw(Quads *quads, const uint32_t *art, uint32_t art_words, const uint32_t *list, uint32_t words, int width, int height, char *error);
void quads_close(Quads *quads);
#ifdef REND_PIECES
// Painted pieces, see docs/drawing.md, and from `beside` on what lies beside their colors. `pack` has the numbers of the encoder
// for the blocks that the card knows, first those of the colors, or 0 for pixels.
void quads_pack(uint32_t pack[2]);
// Makes room for `cells` pieces of `side` by `side`. False without any change if the card has none.
bool quads_cells(Quads *q, unsigned side, unsigned cells, const uint32_t pack[2], bool beside);
// Writes whole rows of one piece from its left side. For blocks both counts are multiples of 4.
void quads_piece(Quads *q, bool beside, unsigned cell, unsigned y, unsigned width, unsigned rows, const void *data);
#endif
#ifdef REND_LIBRARY
// Pictures that a game shows by name, see docs/drawing.md. The number of the encoder for the best blocks that the card keeps
// anywhere in a layer, or 0. It tries them, so ask before `quads_library`.
uint32_t quads_library_pack(void);
// Makes room for equal layers with three smaller copies. False without any change if the card has none.
bool quads_library(Quads *q, unsigned wide, unsigned high, unsigned layers, uint32_t pack);
// Writes a rectangle of one layer, in texels of that copy. Those of blocks begin and end with whole ones.
void quads_library_part(Quads *q, unsigned level, unsigned x, unsigned y, unsigned layer, unsigned width, unsigned rows, const void *data);
#endif
void quads_forget(Quads *quads); // For a lost context only. Makes no GL calls.

#ifdef REND_OPENING
enum { CLEAR_WORDS = 8 * 5 };
bool quads_first(const Quads *q);
// Validates and executes a whole plan from the Blood session. No shader
// commands before the caller has swapped the window.
bool quads_clear(const uint32_t *plan, unsigned count, StageRect view, int width, int height);
bool quads_submit(Quads *q, const uint32_t *art, uint32_t words, bool simple, char *error);
bool quads_waiting(Quads *q);
#endif

#ifdef REND_STREAM
#ifdef REND_BAKED
// Applies only to the next draw. Without a hint all effects are available.
void quads_hint(Quads *quads, bool simple);
#endif
#ifdef REND_BLOCKS
unsigned quads_blocks(void);
#endif
bool quads_places(Quads *q, unsigned first, unsigned count, char *error);
// The old texture stays until level `until` of the new one is complete.
void quads_rebase(Quads *q, unsigned page, unsigned base, unsigned until);
bool quads_replacing(const Quads *q, unsigned page);
void quads_undo(Quads *q, unsigned page);
// Textures that no page shows. The renderer owns them, the caller counts.
enum { PARKED = 5 };
void quads_park(Quads *q, unsigned page, unsigned spare);
void quads_unpark(Quads *q, unsigned page, unsigned spare, unsigned base);
void quads_discard(Quads *q, unsigned spare);
void quads_drop(Quads *q, unsigned page);
bool quads_strip(Quads *q, unsigned page, unsigned channels, unsigned width, unsigned height,
                 unsigned compression, unsigned level, unsigned y, unsigned rows, const void *pixels, bool visible, int lod, char *error);
#endif
