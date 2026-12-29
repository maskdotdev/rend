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
