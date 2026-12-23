// Memory limits of the REND_LIGHT player, enforced by interpreter.c.
#ifndef REND_PORTABLE_LIGHT_H
#define REND_PORTABLE_LIGHT_H
#ifndef REND_LIGHT_POOL_BYTES
#define REND_LIGHT_POOL_BYTES 114688
#endif
_Static_assert((REND_LIGHT_POOL_BYTES) > 65536 && (REND_LIGHT_POOL_BYTES) <= 114688,
               "REND_LIGHT_POOL_BYTES must be more than 65536 and at most 114688");
enum {
    LIGHT_POOL_BYTES = REND_LIGHT_POOL_BYTES, // Static arena for WAMR's own allocations and their bookkeeping.
    LIGHT_GUEST_BYTES = 128 * 1024,           // The game's linear memory. It cannot grow.
    LIGHT_MODULE_LIMIT = 16 * 1024,           // The largest game.wasm.
};
#endif
