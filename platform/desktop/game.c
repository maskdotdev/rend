#include "stage.h"
#include <dlfcn.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

struct Game {
    Game *next;
    void *library;
    uint32_t (*frame)(const uint32_t *, size_t, uint32_t *, size_t);
    int32_t (*enter)(void);
    void (*leave)(void);
    int32_t (*trap_code)(void);
    const char *(*trap_message)(void);
    uint32_t output[REND_WORDS]; // The module writes here, so a rejected frame never reaches the caller.
};

// Every loaded game, main thread only. dlopen returns one handle, with one Blood runtime, for
// repeated loads of a file. A bundle that changes only a shader does that, so games may share one.
static Game *games;

static bool fail(char *err, const char *format, ...) {
    va_list args;
    va_start(args, format);
    vsnprintf(err, REND_ERROR, format, args);
    va_end(args);
    return false;
}

static bool shared(const Game *game) {
    for (const Game *g = games; g; g = g->next)
        if (g != game && g->library == game->library) return true;
    return false;
}

// Copies the address: ISO C has no cast from an object pointer to a function pointer.
static bool find(void *library, const char *name, void *function, char *err) {
    void *symbol = dlsym(library, name);
    if (!symbol) return fail(err, "game module does not export %s; build it as a Blood cdylib", name);
    memcpy(function, &symbol, sizeof symbol);
    return true;
}

// Runs on a worker too, so it must not touch the games list or the Blood runtime.
void *game_open(const char *path, char *err) {
    // A bare name would search the system library paths instead of the working directory.
    char local[REND_PATH + 2];
    int length = snprintf(local, sizeof local, "%s%s", strchr(path, '/') ? "" : "./", path);
    if (length < 0 || (size_t)length >= sizeof local) {
        fail(err, "game module path is too long");
        return NULL;
    }
    void *library = dlopen(local, RTLD_NOW | RTLD_LOCAL);
    if (!library) {
        const char *reason = dlerror(); // Kept per thread, so it must be read here.
        fail(err, "cannot load game module: %s", reason ? reason : local);
    }
    return library;
}

Game *game_activate(void *library, char *err) {
    Game *game = calloc(1, sizeof *game);
    if (!game) {
        fail(err, "out of memory loading the game module");
        dlclose(library);
        return NULL;
    }
    game->library = library;
    if (!find(game->library, "rend_frame", &game->frame, err) ||
        !find(game->library, "blood_thread_enter", &game->enter, err) ||
        !find(game->library, "blood_thread_leave", &game->leave, err) ||
        !find(game->library, "blood_last_trap_code", &game->trap_code, err) ||
        !find(game->library, "blood_last_trap_msg", &game->trap_message, err)) {
        dlclose(game->library);
        free(game);
        return NULL;
    }
    // enter only registers a cleanup hook for thread exit. game_destroy always leaves explicitly,
    // before unloading, so nothing here depends on its undocumented result.
    if (!shared(game)) (void)game->enter();
    game->next = games;
    games = game;
    return game;
}

Game *game_load(const char *path, char *err) {
    void *library = game_open(path, err);
    return library ? game_activate(library, err) : NULL;
}

void game_destroy(Game *game) {
    if (!game) return;
    Game **link = &games;
    while (*link != game) link = &(*link)->next;
    *link = game->next;
    if (!shared(game)) game->leave();
    dlclose(game->library);
    free(game);
}

bool game_frame(Game *game, const uint32_t *input, uint32_t *output, char *err) {
    uint32_t status = game->frame(input, REND_INPUT, game->output, REND_WORDS);
    if (!status) {
        const char *message = game->trap_message();
        return fail(err, "game trapped (code %d): %s", (int)game->trap_code(),
                    message && *message ? message : "no trap message");
    }
    return accept_frame(status, input, game->output, output, err);
}
