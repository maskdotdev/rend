// The loader of the portable player with an interpreted decoder that stops once, for decoder_tests.blood. Since Blood 0.0.27 a
// module that trapped refuses every later call. Here the instance does so itself, whatever Blood made it.
//
//     loader FOLDER FILES    opens every picture in FOLDER twice. Before the second time the decoder stops in another one that
//                            nobody wants any more. Says how many pictures came and how many times the decoder began anew.
//                            With a limit for their memory, the strips of the one that stops are still waiting for the card.
#include <wasm_export.h>
#include "cartridge.h"
#ifdef SESSION_RESIDENCY
#define REND_BLOCKS
#define REND_BAKED
#endif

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

static SDL_AtomicInt asked, waits, gone, began; // `asked`: the decoder stops in the next strip that `ripe` finds, and the loader `waits`
static Pictures *all;
static wasm_exec_env_t dead;
static uint64_t hash;
static unsigned rows[8];
static bool whole;

static wasm_module_inst_t begin(wasm_module_t module, uint32_t stack, uint32_t heap, char *error, uint32_t size) {
    SDL_AddAtomicInt(&began, 1);
    dead = NULL; // An address can come again.
    return wasm_runtime_instantiate(module, stack, heap, error, size);
}

// With a limit for their memory, strips of this picture have to wait for the card, so that its failure has to wait as well.
static bool ripe(void) {
#ifdef SESSION_RESIDENCY
    SDL_LockMutex(all->lock);
    const bool full = all->used >= 3; // One can still leave meanwhile, and two hold the loader up.
    SDL_UnlockMutex(all->lock);
    return full;
#else
    return true;
#endif
}

static bool call(wasm_exec_env_t env, wasm_function_inst_t entry, uint32_t count, uint32_t *args) {
    if (count == 10 && ripe() && SDL_CompareAndSwapAtomicInt(&asked, 1, 0)) { // Only a strip takes ten arguments.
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
    (void)q; (void)page; (void)height; (void)lod; (void)error;
    if (!y) rows[level] = 0; // The plan can begin a level again.
    NEED(level < SDL_arraysize(rows) && y == rows[level]);
    rows[level] += count;
    const uint8_t *bytes = pixels;
    for (size_t i = 0; i < (size_t)(width >> level) * count * (compression ? 1 : channels); i++) hash = (hash ^ bytes[i]) * 1099511628211u;
    whole |= last;
#ifdef SESSION_RESIDENCY
    SDL_DelayNS(2000000); // A card this slow takes one strip with each picture, on every computer.
#endif
    return true;
}
#ifdef SESSION_RESIDENCY
unsigned quads_blocks(void) { return 1; }
void quads_rebase(Quads *q, unsigned page, unsigned base, unsigned until) { (void)q; (void)page; (void)base; (void)until; }
bool quads_replacing(const Quads *q, unsigned page) { (void)q; (void)page; return false; }
void quads_undo(Quads *q, unsigned page) { (void)q; (void)page; }
void quads_park(Quads *q, unsigned page, unsigned spare) { (void)q; (void)page; (void)spare; }
void quads_unpark(Quads *q, unsigned page, unsigned spare, unsigned base) { (void)q; (void)page; (void)spare; (void)base; }
void quads_discard(Quads *q, unsigned spare) { (void)q; (void)spare; }

// The card takes a strip now and then, and the loader is faster. When the plan asks for detail is its own affair.
static void stop(Pictures *s, uint32_t file, char *error) {
    const uint32_t wanted[SESSION_PLACES] = {PENDING | file};
    const Uint64 end = SDL_GetTicks() + 60000;
    SDL_SetAtomicInt(&asked, 1);
    pictures_follow(s, wanted);
    while (!SDL_GetAtomicInt(&waits)) { NEED(pictures_upload(s, error) && SDL_GetTicks() < end); SDL_Delay(50); }
    SDL_SetAtomicInt(&gone, 1);
    SDL_Delay(30); // The loader waits for room in the queue to say that this picture failed.
    NEED(pictures_upload(s, error)); // One strip less. The loader hears how long that took and asks the decoder what to send next.
    SDL_Delay(30);
}
#else
static void stop(Pictures *s, uint32_t file, char *error) {
    const uint32_t wanted[SESSION_PLACES] = {PENDING | file};
    (void)error;
    SDL_SetAtomicInt(&asked, 1);
    pictures_follow(s, wanted);
    while (!SDL_GetAtomicInt(&waits)) SDL_Delay(1);
}
#endif

// Opens a picture and returns a hash of its pixels, or 0 where the plan decides how many of them come.
static uint64_t opened(Pictures *s, uint32_t file, char *error) {
    const uint32_t wanted[SESSION_PLACES] = {PENDING | file};
    uint32_t inbox[2 + 2 * SESSION_PLACES];
    const Uint64 end = SDL_GetTicks() + 60000;
    hash = 14695981039346656037u;
    SDL_zeroa(rows);
    whole = false;
    pictures_follow(s, wanted);
    SDL_SetAtomicInt(&gone, 1);
    while (!pictures_arrivals(s, wanted, inbox)) {
        if (!pictures_upload(s, error)) { printf("picture %u: %s\n", file, error); exit(1); }
        NEED(SDL_GetTicks() < end);
        SDL_Delay(1);
    }
#ifdef SESSION_RESIDENCY
    return 0;
#else
    return hash;
#endif
}

int main(int count, char **args) {
    NEED(count == 3 && wasm_runtime_init());
    char error[REND_ERROR] = {0};
    const unsigned files = (unsigned)atoi(args[2]);
    Pictures *s = all = pictures_open(args[1], NULL, error);
    NEED(s && files > 1 && files <= SESSION_PICTURES);
    for (unsigned file = 1; file <= files; file++) {
        const uint64_t right = opened(s, file, error);
        SDL_SetAtomicInt(&gone, 0);
        SDL_SetAtomicInt(&waits, 0);
        stop(s, file % files + 1, error);
        NEED(opened(s, file, error) == right);
    }
    pictures_close(s);
    printf("%u pictures, %d decoders\n", 2 * files, SDL_GetAtomicInt(&began));
    return 0;
}
