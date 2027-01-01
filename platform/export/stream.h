// One decoder per worker. Both backends execute the same Blood entry.
// Its input, prediction history and output must never alias a game buffer.
#pragma once
#ifdef REND_BLOCKS
enum { CARRY = 4608 };
#else
enum { CARRY = 0 };
#endif
enum { PACKED = 280000, HISTORY = 4100 + 717 * 256, OUTPUT = 4096 * 16 * 85 / 64 + CARRY };

#if defined(REND_COMPILED) || defined(REND_STREAM_LIBRARY)
#ifdef REND_STREAM_LIBRARY
#include "stream_game.h"
#else
#include "game.h"
#endif
typedef struct {
    uint8_t input[PACKED], history[HISTORY];
    uint32_t output[OUTPUT];
} Decoder;

static bool decoder_open(Decoder *d) {
    (void)d;
    (void)game_thread_enter();
    return true;
}
static void decoder_close(Decoder *d) { (void)d; game_thread_leave(); }
static bool decoder_ready(Decoder *d) { (void)d; return true; } // Machine code goes on after a trap.
static uint8_t *input(Decoder *d) { return d->input; }
static uint8_t *history(Decoder *d) { return d->history; }

static const uint8_t *unpack(Decoder *d, unsigned bytes, unsigned w, unsigned h, unsigned row, unsigned codec) {
    return rend_unstrip(d->input, bytes, d->history, HISTORY, d->output, OUTPUT, w, h, row, codec) == 1 ?
        (const uint8_t *)d->output : NULL;
}
#ifdef REND_BLOCKS
static const uint8_t *encode(Decoder *d, unsigned w, unsigned h, unsigned y, unsigned format, unsigned bytes) {
    return rend_blocks(d->output, OUTPUT, w, h, y, format) == bytes ? (const uint8_t *)d->output : NULL;
}
#endif
#else
#include "wasm_export.h"
#include "stream_code.h"

// The interpreter player initialized WAMR before starting this thread.
// WAMR edits its module bytes. Keep a private copy through unload.
typedef struct {
    wasm_module_t module;
    wasm_module_inst_t instance;
    wasm_exec_env_t env;
    wasm_function_inst_t entry;
#ifdef REND_BLOCKS
    wasm_function_inst_t blocks;
#ifdef SESSION_RESIDENCY
    wasm_function_inst_t upload;
#endif
#endif
    uint32_t address;
    uint8_t code[sizeof stream_code];
} Decoder;

static bool decoder_open(Decoder *d) {
    char error[192];
    if (!wasm_runtime_init_thread_env()) return false;
    SDL_memcpy(d->code, stream_code, sizeof stream_code);
    d->module = wasm_runtime_load(d->code, sizeof d->code, error, sizeof error);
    if (!d->module) return false;
    d->instance = wasm_runtime_instantiate(d->module, 256 * 1024, 0, error, sizeof error);
    if (!d->instance) return false;
    d->env = wasm_runtime_create_exec_env(d->instance, 256 * 1024);
    d->entry = wasm_runtime_lookup_function(d->instance, "rend_unstrip");
#ifdef REND_BLOCKS
    d->blocks = wasm_runtime_lookup_function(d->instance, "rend_blocks");
    if (!d->blocks) return false;
#ifdef SESSION_RESIDENCY
    d->upload = wasm_runtime_lookup_function(d->instance, "rend_upload");
    if (!d->upload) return false;
#endif
#endif
    wasm_function_inst_t alloc = wasm_runtime_lookup_function(d->instance, "blood_alloc");
    const unsigned size = PACKED + HISTORY + OUTPUT * 4;
    uint32_t args[] = {size, 16};
    if (!d->env || !d->entry || !alloc || !wasm_runtime_call_wasm(d->env, alloc, 2, args)) return false;
    d->address = args[0];
    return d->address && wasm_runtime_validate_app_addr(d->instance, d->address, size);
}
static void decoder_close(Decoder *d) {
    if (d->env) wasm_runtime_destroy_exec_env(d->env);
    if (d->instance) wasm_runtime_deinstantiate(d->instance);
    if (d->module) wasm_runtime_unload(d->module);
    if (wasm_runtime_thread_env_inited()) wasm_runtime_destroy_thread_env();
}
// Since Blood 0.0.27 a module that trapped refuses every later call. Ask between two jobs, so that the next one gets a new
// instance and nobody still holds an address in the old one.
static bool decoder_ready(Decoder *d) {
    if (!wasm_runtime_get_exception(d->instance)) return true;
    decoder_close(d);
    SDL_zerop(d);
    return decoder_open(d);
}
static uint8_t *input(Decoder *d) { return wasm_runtime_addr_app_to_native(d->instance, d->address); }
static uint8_t *history(Decoder *d) { return input(d) + PACKED; }

static const uint8_t *unpack(Decoder *d, unsigned bytes, unsigned w, unsigned h, unsigned row, unsigned codec) {
    uint32_t args[] = {d->address, bytes, d->address + PACKED, HISTORY,
                       d->address + PACKED + HISTORY, OUTPUT, w, h, row, codec};
    if (!wasm_runtime_call_wasm(d->env, d->entry, 10, args) || args[0] != 1) return NULL;
    return history(d) + HISTORY; // The guest allocator may have moved memory.
}
#ifdef REND_BLOCKS
static const uint8_t *encode(Decoder *d, unsigned w, unsigned h, unsigned y, unsigned format, unsigned bytes) {
    uint32_t args[] = {d->address + PACKED + HISTORY, OUTPUT, w, h, y, format};
    if (!wasm_runtime_call_wasm(d->env, d->blocks, 6, args) || args[0] != bytes) return NULL;
    return history(d) + HISTORY;
}
#endif
#endif

#ifdef SESSION_RESIDENCY
// Called on the decoder thread. This scalar entry cannot overwrite a
// partially decoded strip, even when the worker is waiting for queue space.
static uint32_t upload_plan(Decoder *d, uint32_t state, unsigned bytes, unsigned busy, unsigned gap, unsigned blocks) {
#if defined(REND_COMPILED) || defined(REND_STREAM_LIBRARY)
    (void)d;
    return rend_upload(state, bytes, busy, gap, blocks);
#else
    uint32_t args[] = {state, bytes, busy, gap, blocks};
    if (!wasm_runtime_call_wasm(d->env, d->upload, 5, args)) return 0;
    return args[0];
#endif
}

static const uint8_t *encode_detail(Decoder *d, unsigned w, unsigned h, unsigned y,
                                   unsigned format, unsigned base, unsigned bytes) {
#if defined(REND_COMPILED) || defined(REND_STREAM_LIBRARY)
    return rend_detail(d->output, OUTPUT, w, h, y, format, base) == bytes ? (const uint8_t *)d->output : NULL;
#else
    wasm_function_inst_t fn = wasm_runtime_lookup_function(d->instance, "rend_detail");
    uint32_t args[] = {d->address + PACKED + HISTORY, OUTPUT, w, h, y, format, base};
    if (!fn || !wasm_runtime_call_wasm(d->env, fn, 7, args) || args[0] != bytes) return NULL;
    return history(d) + HISTORY;
#endif
}

// The worker calls this only between jobs. Reuse the decoder input buffer.
static bool choose(Decoder *d, uint32_t *plan, uint32_t *guess) {
#if defined(REND_COMPILED) || defined(REND_STREAM_LIBRARY)
    (void)d;
    *guess = rend_residency(plan, 160);
#else
    wasm_function_inst_t fn = wasm_runtime_lookup_function(d->instance, "rend_residency");
    uint32_t args[] = {d->address, 160};
    SDL_memcpy(input(d), plan, 640);
    if (!fn || !wasm_runtime_call_wasm(d->env, fn, 2, args)) return false;
    SDL_memcpy(plan, input(d), 640);
    *guess = args[0];
#endif
    return true;
}
#endif
