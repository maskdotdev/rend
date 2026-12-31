// Developer preview only. What pixel_pieces.m and pixel_named.m call of the game goes through a table, as in pixel_preview.h, so that a
// newly built game can take over. Include after game.h, with ENTRIES(X) naming the functions, and only then give them their new names.
#pragma once
#include <dlfcn.h>
#include <stdbool.h>

typedef struct {
#define X(name) __typeof__(&rend_##name) name;
    ENTRIES(X)
#undef X
    __typeof__(&game_last_trap_code) code; // Of the last call alone, 0 when that went well.
    __typeof__(&game_last_trap_msg) trap;
} Game;

static Game game = {
#define X(name) .name = rend_##name,
    ENTRIES(X)
#undef X
    .code = game_last_trap_code,
    .trap = game_last_trap_msg,
};
static Game tried; // The last one that passed its trial.

static bool game_find(void *library, Game *g) {
    bool found = true;
#define X(name) found = found && (g->name = (__typeof__(g->name))dlsym(library, "rend_" #name));
    ENTRIES(X)
#undef X
    found = found && (g->code = (__typeof__(g->code))dlsym(library, "game_last_trap_code"));
    return found && (g->trap = (__typeof__(g->trap))dlsym(library, "game_last_trap_msg"));
}
