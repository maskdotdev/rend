#include "stage.h"
#include <dlfcn.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

enum { INPUT = 40, STATE_IN = 8, COUNT = 32, PACKETS = 40, STRIDE = 12, DRAWS = 1024 };
enum { ATLAS_WIDTH = 1024, ATLAS_HEIGHT = 512 };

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

static bool reject(const Game *game, uint32_t status, const uint32_t *input, char *err) {
    const char *message;
    switch (status) {
    case 0:
        message = game->trap_message();
        return fail(err, "game trapped (code %d): %s", (int)game->trap_code(),
                    message && *message ? message : "no trap message");
    case 2: return fail(err, "game rejected the buffers or ABI version %u", input[0]);
    case 3: return fail(err, "saved state (schema %u) is incompatible with this game; restart explicitly to use it", input[STATE_IN]);
    case 4: return fail(err, "game rejected an invalid checkpoint");
    case 5: return fail(err, "stale input: expected tick %u, game is at tick %u", input[6], input[STATE_IN + 1]);
    case 6: return fail(err, "game rejected an invalid request (operation %u, ticks %u)", input[2], input[1]);
    default: return fail(err, "game returned unknown status %u", status);
    }
}

// The words before the packets that docs/preview-protocol.md bounds. Everything else there is opaque.
static const struct {
    uint32_t word, low, high;
    const char *name;
} bounds[] = {
    {COUNT, 1, DRAWS, "draw count"},
    {0, 1, 1, "state schema"},
    {6, 0, 1, "help open"},
    {8, 0, 4, "progress"},
    {9, 1, 2, "next target"},
    {10, 0, 1, "suspended"},
    {34, 0, 2, "command"},
    {35, 0, 1, "pause request"},
    {36, 0, 0, "reserved"},
    {37, 0, 0, "reserved"},
    {38, 0, 0, "reserved"},
    {39, 0, 0, "reserved"},
};

// Packet: kind, x, y, width, height, source x, y, width, height, color, effect, extra.
static const char *packet_fault(const uint32_t *p) {
    enum { RECT, SPRITE, LAKE, GLOW, RING, ELLIPSE };
    if (p[0] > ELLIPSE) return "unknown kind";
    if (p[1] > 8191 || p[2] > 8191) return "position out of range";
    if (p[3] - 1 > 4095 || p[4] - 1 > 4095) return "size out of range"; // 0 wraps
    if (p[10] > 1000 || p[11] > 1000) return "effect or extra above 1000";
    if (p[0] == SPRITE) {
        if (!p[7] || !p[8] || p[5] > ATLAS_WIDTH || p[7] > ATLAS_WIDTH - p[5] ||
            p[6] > ATLAS_HEIGHT || p[8] > ATLAS_HEIGHT - p[6]) return "source outside the atlas";
        return NULL;
    }
    if (p[5] | p[6] | p[7] | p[8]) return "source set on a kind without one";
    if (p[11] || (p[10] && p[0] != RING)) return "unused parameter is not zero";
    return NULL;
}

static bool validate(const uint32_t *input, const uint32_t *frame, char *err) {
    for (size_t i = 0; i < sizeof bounds / sizeof *bounds; i++) {
        uint32_t value = frame[bounds[i].word];
        if (value < bounds[i].low || value > bounds[i].high)
            return fail(err, "invalid frame: %s (word %u) is %u, expected %u to %u", bounds[i].name,
                        bounds[i].word, value, bounds[i].low, bounds[i].high);
    }
    // A render with no input and no ticks must return an existing state unchanged.
    if (!input[1] && !input[2] && !input[5] && input[STATE_IN])
        for (uint32_t i = 0; i < REND_STATE; i++)
            if (frame[i] != input[STATE_IN + i])
                return fail(err, "invalid frame: rendering changed state word %u from %u to %u", i,
                            input[STATE_IN + i], frame[i]);
    const uint32_t *p = frame + PACKETS;
    for (uint32_t i = 0; i < frame[COUNT]; i++, p += STRIDE) {
        const char *fault = packet_fault(p);
        if (fault)
            return fail(err, "invalid draw packet %u: %s (kind %u, position %u,%u, size %ux%u, "
                        "source %u,%u %ux%u, effect %u, extra %u)", i, fault, p[0], p[1], p[2],
                        p[3], p[4], p[5], p[6], p[7], p[8], p[10], p[11]);
    }
    return true;
}

bool game_frame(Game *game, const uint32_t *input, uint32_t *output, char *err) {
    uint32_t status = game->frame(input, INPUT, game->output, REND_WORDS);
    if (status != 1) return reject(game, status, input, err);
    if (!validate(input, game->output, err)) return false;
    memcpy(output, game->output, (PACKETS + STRIDE * (size_t)game->output[COUNT]) * sizeof *output);
    return true;
}

uint32_t frame_hash(const uint32_t *frame) {
    uint32_t hash = 2166136261u;
    size_t end = PACKETS + STRIDE * (size_t)frame[COUNT];
    for (size_t i = 0; i < end; i++) hash = (hash ^ frame[i]) * 16777619u;
    return hash;
}
