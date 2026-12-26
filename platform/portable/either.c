// A player that holds its game twice: as the module in its game folder and as machine code compiled from that module's
// source. While the folder has the very module the player was built with, the machine code plays. Any other module, such as
// an update, is interpreted. The build gives native.c and interpreter.c the names below.
#include "session.h"
#include "cartridge.h"
#include "../desktop/files.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

typedef struct Half Half;
#define HALF(name) \
    Half *name##_load(const char *path, char *err); \
    void name##_destroy(Half *half); \
    bool name##_slice(Half *half, const char *name_, uint32_t words, Slice *slice, char *error); \
    uint32_t *name##_view(Half *half, Slice slice); \
    bool name##_call(Half *half, Method method, uint32_t *cells, size_t count, char *error);
HALF(compiled)
HALF(module)
#undef HALF

struct Game { Half *half; bool compiled; };

// The size and FNV-1a hash tell one build from another. They are no protection. A signature is checked before this.
static bool same_module(const char *path) {
    File *file = open_file(path, "rb");
    if (!file) return false;
    bool same = file_size(file) == SESSION_MODULE_BYTES;
    uint8_t *bytes = same ? malloc(SESSION_MODULE_BYTES) : NULL;
    same = bytes && read_file(file, bytes, SESSION_MODULE_BYTES);
    uint64_t hash = 14695981039346656037u;
    for (size_t i = 0; same && i < SESSION_MODULE_BYTES; i++) hash = (hash ^ bytes[i]) * 1099511628211u;
    free(bytes);
    close_file(file);
    return same && hash == SESSION_MODULE_HASH;
}

Game *game_load(const char *path, char *err) {
    Game *game = calloc(1, sizeof *game);
    if (!game) {
        snprintf(err, REND_ERROR, "out of memory starting the game");
        return NULL;
    }
    game->compiled = same_module(path);
    game->half = game->compiled ? compiled_load(path, err) : module_load(path, err); // A missing file gets its error there.
    if (game->half) return game;
    free(game);
    return NULL;
}

bool game_compiled(const Game *game) { return game->compiled; }

void game_destroy(Game *game) {
    if (!game) return;
    if (game->compiled) compiled_destroy(game->half);
    else module_destroy(game->half);
    free(game);
}

bool vm_slice(Game *game, const char *name, uint32_t words, Slice *slice, char *error) {
    return (game->compiled ? compiled_slice : module_slice)(game->half, name, words, slice, error);
}

uint32_t *vm_view(Game *game, Slice slice) { return (game->compiled ? compiled_view : module_view)(game->half, slice); }

bool vm_call(Game *game, Method method, uint32_t *cells, size_t count, char *error) {
    return (game->compiled ? compiled_call : module_call)(game->half, method, cells, count, error);
}
