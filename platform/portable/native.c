// The session of interpreter.c for a game that was compiled to machine code. A player calls the same functions in the
// same order and keeps every buffer as an offset, so it cannot tell which of the two it was linked with.
#include "session.h"
#include "game.h"
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

_Static_assert(__BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__, "worlds and recordings are little endian");

enum { ALIGN = 64 }; // More than any type of a world needs.

struct Game {
    uint8_t *block, *room; // What malloc returned, and the first aligned byte in it.
    size_t used;
};

static bool fail(char *err, const char *format, ...) {
    va_list args;
    va_start(args, format);
    vsnprintf(err, REND_ERROR, format, args);
    va_end(args);
    return false;
}

/** The game is part of this program, so nothing is read from `path`. */
Game *game_load(const char *path, char *err) {
    (void)path;
    Game *game = calloc(1, sizeof *game);
    if (!game) fail(err, "out of memory starting the game");
    return game;
}

void game_destroy(Game *game) {
    if (!game) return;
    free(game->block);
    free(game);
}

// Every buffer stays in one block. It moves when it grows, as the memory of a module may, and offsets stay valid.
bool vm_slice(Game *game, const char *name, uint32_t words, Slice *slice, char *error) {
    const size_t bytes = ((words ? (size_t)words * 4 : 4) + ALIGN - 1) / ALIGN * ALIGN;
    if (words > UINT32_MAX / 4 || game->used + bytes > UINT32_MAX) return fail(error, "too many words in %s", name);
    uint8_t *block = malloc(game->used + bytes + ALIGN);
    if (!block) return fail(error, "game could not allocate its %s buffer", name);
    uint8_t *room = block + (ALIGN - (uintptr_t)block % ALIGN) % ALIGN;
    if (game->used) memcpy(room, game->room, game->used);
    memset(room + game->used, 0, bytes);
    free(game->block);
    *slice = (Slice){(uint32_t)game->used, words};
    game->block = block;
    game->room = room;
    game->used += bytes;
    return true;
}

uint32_t *vm_view(Game *game, Slice slice) { return (uint32_t *)(void *)(game->room + slice.at); }

// A slice is two cells, an offset and a length. rend_take starts with a double, which fills two as well.
bool vm_call(Game *game, Method method, uint32_t *c, size_t count, char *error) {
    static const uint8_t cells[VM_METHODS] = {
        [VM_OPEN] = 12, [VM_ADVANCE] = 12, [VM_PREPARE] = 4, [VM_DRAW] = 15, [VM_ROUTE] = 4, [VM_START] = 2,
        [VM_TAKE] = 5, [VM_PROFILE] = 2, [VM_BLEND] = 5, [VM_KEYS] = 5, [VM_CANCEL] = 4, [VM_REST] = 2,
#ifdef REND_FACTS
        [VM_FACTS] = 4,
#endif
#ifdef REND_AXES
        [VM_AXES_PAD] = 8, [VM_AXES_TAKE] = 2, [VM_AXES_HEARD] = 4,
#endif
#ifdef REND_KEYBOARD
        [VM_KEYBOARD] = 5,
#endif
#ifdef REND_OPENING
        [VM_OPENING] = 6,
#endif
#ifdef REND_PIECES
        [VM_DESK_OPEN] = 5, [VM_DESK_SETTLE] = 7, [VM_DESK_BUDGET] = 5, [VM_DESK_NEXT] = 6, [VM_DESK_PAINTED] = 5,
        [VM_DESK_ENDED] = 6, [VM_DESK_LOST] = 4, [VM_DESK_EMPTY] = 2, [VM_DESK_UNFINISHED] = 2, [VM_DESK_USED] = 2,
#ifdef REND_PIECES_COVERS
        [VM_DESK_COVER] = 6,
#endif
#ifdef REND_PIECES_TILES
        [VM_DESK_ARRIVED] = 6, [VM_DESK_MISSES] = 4,
#endif
#endif
#ifdef REND_LIBRARY
        [VM_LIBRARY_OPEN] = 7, [VM_LIBRARY_SIDE] = 3, [VM_LIBRARY_SETTLE] = 9, [VM_LIBRARY_BUDGET] = 5, [VM_LIBRARY_NEXT] = 4,
        [VM_LIBRARY_ARRIVED] = 4, [VM_LIBRARY_DECODE] = 2, [VM_LIBRARY_FAILED] = 4, [VM_LIBRARY_LOST] = 3, [VM_LIBRARY_MISSING] = 2,
        [VM_LIBRARY_UNSHARP] = 2, [VM_LIBRARY_USED] = 2,
#endif
    };
    if ((unsigned)method >= VM_METHODS || count != cells[method]) return fail(error, "invalid session call");
#define S(i) vm_view(game, (Slice){c[i], 0}), c[(i) + 1]
    uint32_t result = 0;
    switch (method) {
    case VM_OPEN: result = rend_open(c[0], c[1], c[2], c[3], S(4), S(6), S(8), S(10)); break;
    case VM_ADVANCE: result = rend_advance(c[0], c[1], c[2], c[3], S(4), S(6), S(8), S(10)); break;
    case VM_PREPARE: result = rend_prepare(S(0), S(2)); break;
    case VM_DRAW: result = rend_draw(S(0), S(2), S(4), S(6), S(8), c[10], S(11), S(13)); break;
#ifdef REND_OPENING
    case VM_OPENING: result = rend_opening(S(0), S(2), c[4], c[5]); break;
#endif
    case VM_ROUTE: result = rend_route(c[0], c[1], c[2], c[3]); break;
    case VM_START: rend_start(S(0)); break;
    case VM_TAKE: {
        double elapsed;
        memcpy(&elapsed, c, sizeof elapsed);
        result = rend_take(elapsed, c[2], S(3));
        break;
    }
    case VM_PROFILE: result = rend_profile(S(0)); break;
    case VM_BLEND: result = rend_blend(c[0], c[1], c[2], S(3)); break;
    case VM_KEYS: result = rend_keys(c[0], c[1], c[2], S(3)); break;
    case VM_CANCEL: rend_cancel(c[0], c[1], S(2)); break;
    case VM_REST: rend_rest(S(0)); break;
#ifdef REND_FACTS
    case VM_FACTS: result = rend_facts(S(0), S(2)); break;
#endif
#ifdef REND_AXES
    case VM_AXES_PAD: rend_axes_pad((int32_t)c[0], (int32_t)c[1], (int32_t)c[2], (int32_t)c[3], (int32_t)c[4], (int32_t)c[5], S(6)); break;
    case VM_AXES_TAKE: result = rend_axes_take(S(0)); break;
    case VM_AXES_HEARD: rend_axes_heard(S(0), S(2)); break;
#endif
#ifdef REND_KEYBOARD
    case VM_KEYBOARD: result = rend_keyboard(c[0], S(1), S(3)); break;
#endif
#ifdef REND_PIECES
#ifdef REND_PIECES_TILES
#define D(i) (pieces_TiledDesk *)vm_view(game, (Slice){c[i], 0}), c[(i) + 1]
#else
#define D(i) (pieces_Desk *)vm_view(game, (Slice){c[i], 0}), c[(i) + 1]
#endif
    case VM_DESK_SIZE: result = rend_desk_size(); break;
    case VM_DESK_OPEN: result = rend_desk_open(D(0), c[2], c[3], c[4]); break;
    case VM_DESK_SETTLE: result = rend_desk_settle(S(0), D(2), S(4), c[6]); break;
    case VM_DESK_BUDGET: rend_desk_budget(D(0), c[2], c[3], c[4]); break;
    case VM_DESK_NEXT: result = rend_desk_next(S(0), D(2), c[4], c[5]); break;
    case VM_DESK_PAINTED: result = rend_desk_painted(D(0), c[2], c[3], c[4]); break;
    case VM_DESK_ENDED: rend_desk_ended(D(0), c[2], c[3], c[4], c[5]); break;
    case VM_DESK_LOST: rend_desk_lost(D(0), c[2], c[3]); break;
    case VM_DESK_EMPTY: result = rend_desk_empty(D(0)); break;
    case VM_DESK_UNFINISHED: result = rend_desk_unfinished(D(0)); break;
    case VM_DESK_USED: result = rend_desk_used(D(0)); break;
#ifdef REND_PIECES_COVERS
    case VM_DESK_COVER: result = rend_desk_cover(D(0), S(2), c[4], c[5]); break;
#endif
#ifdef REND_PIECES_TILES
    case VM_DESK_LIST: result = rend_desk_list(); break;
    case VM_DESK_ARRIVED: rend_desk_arrived(D(0), c[2], c[3], c[4], c[5]); break;
    case VM_DESK_MISSES: rend_desk_misses(D(0), c[2], c[3]); break;
#endif
#undef D
#endif
#ifdef REND_LIBRARY
#define L(i) (pieces_Library *)vm_view(game, (Slice){c[i], 0}), c[(i) + 1]
    case VM_LIBRARY_SIZE: result = rend_library_size(); break;
    case VM_LIBRARY_OPEN: result = rend_library_open(L(0), S(2), c[4], c[5], c[6]); break;
    case VM_LIBRARY_SIDE: result = rend_library_side(L(0), c[2]); break;
    case VM_LIBRARY_SETTLE: result = rend_library_settle(S(0), L(2), S(4), c[6], c[7], c[8]); break;
    case VM_LIBRARY_BUDGET: rend_library_budget(L(0), c[2], c[3], c[4]); break;
    case VM_LIBRARY_NEXT: result = rend_library_next(L(0), c[2], c[3]); break;
    case VM_LIBRARY_ARRIVED: result = rend_library_arrived(L(0), c[2], c[3]); break;
    case VM_LIBRARY_DECODE: result = rend_library_decode(L(0)); break;
    case VM_LIBRARY_FAILED: rend_library_failed(L(0), c[2], c[3]); break;
    case VM_LIBRARY_LOST: rend_library_lost(L(0), c[2]); break;
    case VM_LIBRARY_MISSING: result = rend_library_missing(L(0)); break;
    case VM_LIBRARY_UNSHARP: result = rend_library_unsharp(L(0)); break;
    case VM_LIBRARY_USED: result = rend_library_used(L(0)); break;
#undef L
#endif
    default: break;
    }
#undef S
    c[0] = result;
    // Blood gives a refused call back as 0 and keeps the reason for this thread.
    if (!result && game_last_trap_code()) return fail(error, "game trapped: %s", game_last_trap_msg());
    return true;
}
