// The Game half of stage.h for portable hosts. Interprets the module that platform/web/game.mjs runs.
// Build WAMR with the fast interpreter, bulk memory and reference types. No JIT, AOT, SIMD, libc or WASI.
// Blood uses SIMD on wasm32 by default, so build the game with BLOOD_CPU=-mno-simd128.
#include "stage.h"
#ifndef REND_PLAYER
#define REND_STDIO
#endif
#include "../desktop/files.h"
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "wasm_export.h"
#ifdef REND_SESSION
#include "session.h"
#endif
#ifdef REND_LIGHT
#include "light.h"
#endif

_Static_assert(__BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__, "game buffers are little endian");

#ifdef REND_LIGHT
enum { MAX_MODULE_BYTES = LIGHT_MODULE_LIMIT, STACK_BYTES = 64 * 1024 };
#else
enum { MAX_MODULE_BYTES = 8 * 1024 * 1024, STACK_BYTES = 256 * 1024 };
#endif
enum { INPUT_BYTES = REND_INPUT * 4, OUTPUT_BYTES = REND_WORDS * 4, COUNT = 32 };

struct Game {
    wasm_module_t module;
    wasm_module_inst_t instance; // Null after a trap, until the next frame starts a clean one.
    wasm_exec_env_t env;
#ifdef REND_SESSION
    wasm_function_inst_t methods[VM_METHODS];
#else
    wasm_function_inst_t frame;
    uint32_t input_at, output_at; // Guest addresses. Growing guest memory can move the host's.
#endif
    uint32_t size;
    uint8_t bytes[]; // WAMR edits these and refers to them until the module is unloaded.
};

static bool fail(char *err, const char *format, ...) {
    va_list args;
    va_start(args, format);
    vsnprintf(err, REND_ERROR, format, args);
    va_end(args);
    return false;
}

#ifdef REND_LIGHT
// Everything WAMR allocates for itself, including the stack. It maps guest memory separately.
// The array itself is the limit. WAMR's usage counters drift when a block grows in place.
static _Alignas(16384) uint8_t pool[LIGHT_POOL_BYTES];

static bool init_wamr(void) {
    RuntimeInitArgs args = {.mem_alloc_type = Alloc_With_Pool};
    args.mem_alloc_option.pool.heap_buf = pool;
    args.mem_alloc_option.pool.heap_size = sizeof pool;
    return wasm_runtime_full_init(&args);
}

// Reads the length of a section, which must fit in 32 bits and in the rest of the file.
static bool read_length(const Game *game, uint32_t *at, uint32_t *length) {
    *length = 0;
    for (uint32_t shift = 0; *at < game->size; shift += 7) {
        uint32_t byte = game->bytes[(*at)++];
        if (shift == 28 && byte > 15) return false; // Too large, or longer than five bytes.
        *length |= (byte & 127) << shift;
        if (byte < 128) return *length <= game->size - *at;
    }
    return false;
}

// Reads the declared limits from the file, before anything is allocated for them. The loaded module
// cannot tell: without a memory.grow, WAMR reports any memory as a single page that cannot grow.
static bool check_memory(const Game *game, char *err) {
    enum { MEMORY_SECTION = 5, HAS_MAXIMUM = 1, PAGES = LIGHT_GUEST_BYTES / 65536 };
    static const uint8_t expected[] = {1, HAS_MAXIMUM, PAGES, PAGES}; // One memory, its minimum and maximum.
    uint32_t at = 8; // Skips the magic number and version.
    while (at < game->size) {
        uint8_t id = game->bytes[at++];
        uint32_t length;
        if (!read_length(game, &at, &length)) break;
        if (id == MEMORY_SECTION) {
            if (length == sizeof expected && !memcmp(game->bytes + at, expected, sizeof expected)) return true;
            break;
        }
        at += length;
    }
    return fail(err, "game module must declare one memory with a minimum and maximum of %d pages", PAGES);
}
#else
static bool init_wamr(void) { return wasm_runtime_init(); }
static bool check_memory(const Game *game, char *err) { (void)game, (void)err; return true; }
#endif

// Only reads the file, so it can run on a worker. WAMR ties its trap handling to the thread that
// starts it, and stays on the main thread.
void *game_open(const char *path, char *err) {
    File *file = open_file(path, "rb");
    if (!file) {
        fail(err, "cannot load game module: %s: %s", path, file_error());
        return NULL;
    }
    int64_t size = file_size(file);
    Game *game = NULL;
    if (size <= 0 || size > MAX_MODULE_BYTES) {
        fail(err, "cannot load game module: %s is not a file of 1 to %d bytes", path, MAX_MODULE_BYTES);
    } else if (!(game = calloc(1, sizeof *game + (size_t)size))) {
        fail(err, "out of memory loading the game module");
    } else {
        game->size = (uint32_t)size;
        if (!read_file(file, game->bytes, game->size)) {
            fail(err, "cannot load game module: %s could not be read completely", path);
            free(game);
            game = NULL;
        }
    }
    close_file(file);
    return game;
}

// Never stops the runtime. WAMR leaves its signal handlers installed, and starting it again would
// chain them to themselves. Android can run main again on a new thread in the same process.
static bool start_runtime(void) {
    static bool started;
    if (!started) {
        if (!init_wamr()) return false;
        wasm_runtime_set_log_level(WASM_LOG_LEVEL_FATAL); // It logs to stdout. Errors go through err.
        started = true;
    }
    return wasm_runtime_thread_env_inited() || wasm_runtime_init_thread_env();
}

static bool find_export(wasm_module_t module, const char *name, wasm_import_export_kind_t kind, wasm_export_t *found) {
    int32_t count = wasm_runtime_get_export_count(module);
    for (int32_t i = 0; i < count; i++) {
        wasm_runtime_get_export_type(module, i, found);
        if (found->kind == kind && !strcmp(found->name, name)) return true;
    }
    return false;
}

#ifdef REND_SESSION
typedef struct { const char *name; uint32_t params, results; bool elapsed; } Signature;
static const Signature methods[VM_METHODS] = {
    [VM_OPEN] = {"rend_open", 12, 1, false}, [VM_ADVANCE] = {"rend_advance", 12, 1, false},
    [VM_PREPARE] = {"rend_prepare", 4, 1, false}, [VM_DRAW] = {"rend_draw", 15, 1, false},
    [VM_ROUTE] = {"rend_route", 4, 1, false}, [VM_START] = {"rend_start", 2, 0, false},
    [VM_TAKE] = {"rend_take", 4, 1, true}, [VM_BLEND] = {"rend_blend", 5, 1, false},
    [VM_PROFILE] = {"rend_profile", 2, 1, false},
    [VM_KEYS] = {"rend_keys", 5, 1, false}, [VM_CANCEL] = {"rend_cancel", 4, 0, false},
    [VM_REST] = {"rend_rest", 2, 0, false},
#ifdef REND_FACTS
    [VM_FACTS] = {"rend_facts", 4, 1, false},
#endif
#ifdef REND_AXES
    [VM_AXES_PAD] = {"rend_axes_pad", 8, 0, false}, [VM_AXES_TAKE] = {"rend_axes_take", 2, 1, false},
    [VM_AXES_HEARD] = {"rend_axes_heard", 4, 0, false},
#endif
#ifdef REND_KEYBOARD
    [VM_KEYBOARD] = {"rend_keyboard", 5, 1, false},
#endif
#ifdef REND_OPENING
    [VM_OPENING] = {"rend_opening", 6, 1, false},
#endif
#ifdef REND_PIECES
    [VM_DESK_SIZE] = {"rend_desk_size", 0, 1, false}, [VM_DESK_OPEN] = {"rend_desk_open", 5, 1, false},
    [VM_DESK_SETTLE] = {"rend_desk_settle", 7, 1, false}, [VM_DESK_BUDGET] = {"rend_desk_budget", 5, 0, false},
    [VM_DESK_NEXT] = {"rend_desk_next", 6, 1, false}, [VM_DESK_PAINTED] = {"rend_desk_painted", 5, 1, false},
    [VM_DESK_ENDED] = {"rend_desk_ended", 6, 0, false}, [VM_DESK_LOST] = {"rend_desk_lost", 4, 0, false},
    [VM_DESK_EMPTY] = {"rend_desk_empty", 2, 1, false}, [VM_DESK_UNFINISHED] = {"rend_desk_unfinished", 2, 1, false},
    [VM_DESK_USED] = {"rend_desk_used", 2, 1, false},
#ifdef REND_PIECES_COVERS
    [VM_DESK_COVER] = {"rend_desk_cover", 6, 1, false},
#endif
#ifdef REND_PIECES_TILES
    [VM_DESK_LIST] = {"rend_desk_list", 0, 1, false}, [VM_DESK_ARRIVED] = {"rend_desk_arrived", 6, 0, false},
    [VM_DESK_MISSES] = {"rend_desk_misses", 4, 0, false},
#endif
#endif
#ifdef REND_LIBRARY
    [VM_LIBRARY_SIZE] = {"rend_library_size", 0, 1, false}, [VM_LIBRARY_OPEN] = {"rend_library_open", 7, 1, false},
    [VM_LIBRARY_SIDE] = {"rend_library_side", 3, 1, false}, [VM_LIBRARY_SETTLE] = {"rend_library_settle", 9, 1, false},
    [VM_LIBRARY_BUDGET] = {"rend_library_budget", 5, 0, false}, [VM_LIBRARY_NEXT] = {"rend_library_next", 4, 1, false},
    [VM_LIBRARY_ARRIVED] = {"rend_library_arrived", 4, 1, false}, [VM_LIBRARY_DECODE] = {"rend_library_decode", 2, 1, false},
    [VM_LIBRARY_FAILED] = {"rend_library_failed", 4, 0, false}, [VM_LIBRARY_LOST] = {"rend_library_lost", 3, 0, false},
    [VM_LIBRARY_MISSING] = {"rend_library_missing", 2, 1, false}, [VM_LIBRARY_UNSHARP] = {"rend_library_unsharp", 2, 1, false},
    [VM_LIBRARY_USED] = {"rend_library_used", 2, 1, false},
#endif
};

// Older cartridges have neither of these, and a player shows the same without them.
static bool optional(size_t method) {
#ifdef REND_OPENING
    if (method == VM_OPENING) return true;
#endif
#ifdef REND_PIECES_COVERS
    if (method == VM_DESK_COVER) return true;
#endif
    (void)method;
    return false;
}
#endif

static bool check_function(wasm_module_t module, const char *name, uint32_t params,
                           uint32_t results, bool elapsed, char *err) {
    wasm_export_t export;
    if (!find_export(module, name, WASM_IMPORT_EXPORT_KIND_FUNC, &export))
        return fail(err, "game module does not export the function %s", name);
    wasm_func_type_t type = export.u.func_type;
    bool matches = wasm_func_type_get_param_count(type) == params && wasm_func_type_get_result_count(type) == results &&
                   (!results || wasm_func_type_get_result_valkind(type, 0) == WASM_I32);
    for (uint32_t i = 0; matches && i < params; i++)
        matches = wasm_func_type_get_param_valkind(type, i) == (elapsed && i == 0 ? WASM_F64 : WASM_I32);
    if (matches) return true;
    if (elapsed || !results) return fail(err, "game module's %s has the wrong signature", name);
    return fail(err, "game module's %s must take %u i32 values and return one", name, params);
}

static bool check_interface(wasm_module_t module, char *err) {
    if (wasm_runtime_get_import_count(module) > 0) {
        wasm_import_t import;
        wasm_runtime_get_import_type(module, 0, &import);
        return fail(err, "game module must import nothing, found %s.%s", import.module_name, import.name);
    }
    wasm_export_t memory;
    if (!find_export(module, "memory", WASM_IMPORT_EXPORT_KIND_MEMORY, &memory))
        return fail(err, "game module does not export its memory");
    if (wasm_memory_type_get_shared(memory.u.memory_type)) return fail(err, "game module's memory must not be shared");
#ifdef REND_SESSION
    for (size_t i = 0; i < VM_METHODS; ++i) {
        Signature s = methods[i];
        // A present export still has to pass the same signature check as every other method.
        wasm_export_t found;
        if (optional(i) && !find_export(module, s.name, WASM_IMPORT_EXPORT_KIND_FUNC, &found)) continue;
        if (!check_function(module, s.name, s.params, s.results, s.elapsed, err)) return false;
    }
#else
    if (!check_function(module, "rend_frame", 4, 1, false, err)) return false;
#endif
    return check_function(module, "blood_alloc", 2, 1, false, err);
}

static const char *trap_reason(const Game *game) {
    const char *reason = wasm_runtime_get_exception(game->instance);
    return reason ? reason : "no reason given";
}

static void stop(Game *game) {
    if (game->env) wasm_runtime_destroy_exec_env(game->env);
    if (game->instance) wasm_runtime_deinstantiate(game->instance);
    game->env = NULL;
    game->instance = NULL;
}

static bool allocate(Game *game, const char *name, uint32_t bytes, uint32_t *at, char *err) {
    uint32_t args[2] = {bytes, 16}; // The first also receives the result.
    wasm_function_inst_t alloc = wasm_runtime_lookup_function(game->instance, "blood_alloc");
    if (!wasm_runtime_call_wasm(game->env, alloc, 2, args))
        return fail(err, "game trapped allocating its %s buffer: %s", name, trap_reason(game));
    *at = args[0];
    if (!*at) return fail(err, "game could not allocate its %s buffer", name);
    if (*at % 4 || !wasm_runtime_validate_app_addr(game->instance, *at, bytes))
        return fail(err, "game placed its %s buffer at %u, unaligned or outside memory", name, *at);
    return true;
}

static bool prepare(Game *game, char *err) {
    char reason[256] = "";
    // This also runs __wasm_call_ctors, because WAMR has bulk memory. Calling it here would run it twice.
    game->instance = wasm_runtime_instantiate(game->module, STACK_BYTES, 0, reason, sizeof reason);
    if (!game->instance) return fail(err, "cannot start game module: %s", reason);
    game->env = wasm_runtime_create_exec_env(game->instance, STACK_BYTES);
    if (!game->env) return fail(err, "out of memory starting the game module");
#ifdef REND_SESSION
    for (size_t i = 0; i < VM_METHODS; ++i) {
        game->methods[i] = wasm_runtime_lookup_function(game->instance, methods[i].name);
        if (!optional(i) && !game->methods[i]) return fail(err, "cannot link %s", methods[i].name);
    }
#else
    game->frame = wasm_runtime_lookup_function(game->instance, "rend_frame");
    if (!allocate(game, "input", INPUT_BYTES, &game->input_at, err) ||
        !allocate(game, "output", OUTPUT_BYTES, &game->output_at, err)) return false;
    // Both ends fit in 32 bits: the buffers are inside guest memory.
    if (game->input_at < game->output_at + OUTPUT_BYTES && game->output_at < game->input_at + INPUT_BYTES)
        return fail(err, "game input and output buffers overlap");
#endif
    return true;
}

static bool start(Game *game, char *err) {
    if (prepare(game, err)) return true;
    stop(game);
    return false;
}

Game *game_activate(void *library, char *err) {
    Game *game = library;
    if (!start_runtime()) {
        fail(err, "cannot start the WebAssembly interpreter");
        free(game);
        return NULL;
    }
    if (!check_memory(game, err)) {
        free(game);
        return NULL;
    }
    char reason[256] = "";
    game->module = wasm_runtime_load(game->bytes, game->size, reason, sizeof reason);
    if (!game->module) fail(err, "cannot load game module: %s", reason);
    if (game->module && check_interface(game->module, err) && start(game, err)) return game;
    game_destroy(game);
    return NULL;
}

Game *game_load(const char *path, char *err) {
    void *library = game_open(path, err);
    return library ? game_activate(library, err) : NULL;
}

void game_destroy(Game *game) {
    if (!game) return;
    stop(game);
    if (game->module) wasm_runtime_unload(game->module);
    free(game);
}

// A trap leaves the guest's stack and allocator in an unknown state.
static bool trapped(Game *game, const char *reason, char *err) {
    fail(err, "game trapped: %s", reason);
    stop(game);
    return false;
}

#ifdef REND_SESSION
bool vm_slice(Game *game, const char *name, uint32_t words, Slice *slice, char *error) {
    if (words > UINT32_MAX / 4) return fail(error, "too many words in %s", name);
    slice->words = words;
    const uint32_t bytes = words ? words * 4 : 4;
    if (!allocate(game, name, bytes, &slice->at, error)) return false;
    memset(vm_view(game, *slice), 0, bytes);
    return true;
}

uint32_t *vm_view(Game *game, Slice slice) {
    return wasm_runtime_addr_app_to_native(game->instance, slice.at);
}

bool vm_call(Game *game, Method method, uint32_t *cells, size_t count, char *error) {
    if (!game->instance || (unsigned)method >= VM_METHODS ||
        count != methods[method].params + (uint32_t)methods[method].elapsed)
        return fail(error, "invalid session call");
    if (optional(method) && !game->methods[method]) { cells[0] = 0; return true; }
    if (!wasm_runtime_call_wasm(game->env, game->methods[method], (uint32_t)count, cells))
        return trapped(game, trap_reason(game), error);
    return true;
}
#else
bool game_frame(Game *game, const uint32_t *input, uint32_t *output, char *err) {
    if (!game->instance && !start(game, err)) return false;
    memcpy(wasm_runtime_addr_app_to_native(game->instance, game->input_at), input, INPUT_BYTES);
    uint32_t *frame = wasm_runtime_addr_app_to_native(game->instance, game->output_at);
    // Otherwise a game that writes nothing would appear to repeat its last frame.
    frame[0] = frame[COUNT] = 0;

    uint32_t args[4] = {game->input_at, REND_INPUT, game->output_at, REND_WORDS};
    if (!wasm_runtime_call_wasm(game->env, game->frame, 4, args)) return trapped(game, trap_reason(game), err);
    if (!args[0]) return trapped(game, "rend_frame returned 0", err);
    frame = wasm_runtime_addr_app_to_native(game->instance, game->output_at); // The call may have moved it.
    return accept_frame(args[0], input, frame, output, err);
}
#endif
