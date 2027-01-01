// The loader of the portable player with an interpreted decoder that stops once, for decoder_tests.blood. Since Blood 0.0.27 a
// module that trapped refuses every later call. Here the instance does so itself, whatever Blood made it.
//
//     loader FOLDER FILES    opens every picture in FOLDER twice. Before the second time the decoder stops in another one that
//                            nobody wants any more. Says how many pictures came and how many times the decoder began anew.
#include <wasm_export.h>

static bool call(wasm_exec_env_t env, wasm_function_inst_t entry, uint32_t count, uint32_t *args);
static wasm_module_inst_t begin(wasm_module_t module, uint32_t stack, uint32_t heap, char *error, uint32_t size);
#define wasm_runtime_call_wasm call
#define wasm_runtime_instantiate begin
#include "../../platform/export/pictures.c"
#undef wasm_runtime_call_wasm
#undef wasm_runtime_instantiate
#include <stdio.h>
#include <stdlib.h>

#define NEED(what) do { if (!(what)) { printf("line %d: %s\n", __LINE__, #what); exit(1); } } while (0)

static SDL_AtomicInt asked, waits, gone, began; // `asked`: the next picture stops the decoder, once the loader `waits`
static wasm_exec_env_t dead;
static uint64_t hash;
static unsigned rows[8];
static bool whole;

static wasm_module_inst_t begin(wasm_module_t module, uint32_t stack, uint32_t heap, char *error, uint32_t size) {
    SDL_AddAtomicInt(&began, 1);
    dead = NULL; // An address can come again.
    return wasm_runtime_instantiate(module, stack, heap, error, size);
}

static bool call(wasm_exec_env_t env, wasm_function_inst_t entry, uint32_t count, uint32_t *args) {
    if (SDL_CompareAndSwapAtomicInt(&asked, 1, 0)) {
        SDL_SetAtomicInt(&waits, 1);
        while (!SDL_GetAtomicInt(&gone)) SDL_Delay(1); // Until the player wants something else.
        dead = env;
    }
    if (env != dead) return wasm_runtime_call_wasm(env, entry, count, args);
    wasm_runtime_set_exception(wasm_runtime_get_module_inst(env), "unreachable");
    return false;
}

bool quads_places(Quads *q, unsigned first, unsigned count, char *error) { (void)q; (void)first; (void)count; (void)error; return true; }
void quads_drop(Quads *q, unsigned page) { (void)q; (void)page; }
bool quads_strip(Quads *q, unsigned page, unsigned channels, unsigned width, unsigned height, unsigned compression, unsigned level,
                 unsigned y, unsigned count, const void *pixels, bool last, int lod, char *error) {
    (void)q; (void)page; (void)height; (void)compression; (void)lod; (void)error;
    NEED(level < SDL_arraysize(rows) && y == rows[level]);
    rows[level] += count;
    const uint8_t *bytes = pixels;
    for (size_t i = 0; i < (size_t)(width >> level) * count * channels; i++) hash = (hash ^ bytes[i]) * 1099511628211u;
    whole = last;
    return true;
}

static uint64_t opened(Pictures *s, uint32_t file, char *error) {
    const uint32_t wanted[SESSION_PLACES] = {PENDING | file};
    const Uint64 end = SDL_GetTicks() + 10000;
    hash = 14695981039346656037u;
    SDL_zeroa(rows);
    whole = false;
    pictures_follow(s, wanted);
    SDL_SetAtomicInt(&gone, 1);
    while (!whole) {
        if (!pictures_upload(s, error)) { printf("picture %u: %s\n", file, error); exit(1); }
        NEED(SDL_GetTicks() < end);
        SDL_Delay(1);
    }
    return hash;
}

int main(int count, char **args) {
    NEED(count == 3 && wasm_runtime_init());
    char error[REND_ERROR] = {0};
    const unsigned files = (unsigned)atoi(args[2]);
    Pictures *s = pictures_open(args[1], NULL, error);
    NEED(s && files > 1 && files <= SESSION_PICTURES);
    for (unsigned file = 1; file <= files; file++) {
        const uint64_t right = opened(s, file, error);
        const uint32_t other[SESSION_PLACES] = {PENDING | (file % files + 1)};
        SDL_SetAtomicInt(&gone, 0);
        SDL_SetAtomicInt(&waits, 0);
        SDL_SetAtomicInt(&asked, 1);
        pictures_follow(s, other);
        while (!SDL_GetAtomicInt(&waits)) SDL_Delay(1);
        NEED(opened(s, file, error) == right);
    }
    pictures_close(s);
    printf("%u pictures, %d decoders\n", 2 * files, SDL_GetAtomicInt(&began));
    return 0;
}
