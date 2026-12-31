// Runs the painter of a game on threads of its own, for players without a browser. It knows no card and no window. The desk in
// platform/pieces/src/session.blood says what is painted, and the host carries that here. All calls are on one thread.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

enum { PAINTERS = 4, PAINTER_TILES = 64 };

typedef struct { const uint8_t *bytes; uint32_t size; } PainterTile;

// A piece at one stage. `order` and the list of tiles are copied, and what is in the tiles stays until the painter ended. The rows go to `color` and `soft`, which stay with the painter until it says that it
// ended. They hold the whole stage, and the bytes of a row follow from `pack`, the encoder's numbers for blocks or 0 for pixels.
typedef struct {
    uint32_t ticket, stage, width, height, band, pack[2];
    const uint32_t *order;
    uint32_t words;
    uint8_t *color, *soft; // `soft` may be NULL if the game has nothing beside its colors
    const PainterTile *tiles;
    uint32_t tiled; // how many
} PainterJob;

// What happened since the last question. A painter that ended takes the next job. `asked` says that `misses` has which optional
// tiles could still change the finished piece.
typedef struct { uint32_t ticket, rows; bool soft, ended; const char *failed; bool asked; uint32_t misses; } PainterNews;

// `files` is what pieces_packed in tools/export/projects/src/pieces_build.blood wrote, and stays until the painters are closed. A painter that ended calls
// `wake`, unless another did since `painters_listen`.
bool painters_open(unsigned count, const void *files, size_t size, void (*wake)(void));
bool painters_paint(unsigned painter, const PainterJob *job);
void painters_stop(uint32_t ticket);
// Begins a round of questions.
void painters_listen(void);
bool painters_heard(unsigned painter, PainterNews *news);
// Waits for the rows that are being painted.
void painters_close(void);
