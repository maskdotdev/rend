// Tests the memory limits of the REND_LIGHT interpreter, without a window. Build with
// -DREND_LIGHT -DREND_PLAYER -DREND_NATIVE -DREND_SPRITES and platform/{desktop/frame.c,portable/interpreter.c}.
// Takes a game that fits the limits, and optionally one whose memory does not.
#include "stage.h"
#include "../platform/portable/light.h"
#include "wasm_export.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

static char err[REND_ERROR], scratch[64];
static uint32_t in[REND_INPUT], out[REND_WORDS];

#define CHECK(ok) do { if (!(ok)) { \
    fprintf(stderr, "line %d: %s\nlast error: %s\n", __LINE__, #ok, err); exit(1); } } while (0)

static void remove_scratch(void) { unlink(scratch); }

// A small stand-in game

enum { UNREACHABLE = 1, RECURSE }; // Pass one as input word 3 to trap it.

static uint8_t module[LIGHT_MODULE_LIMIT + 1];
static size_t used;

static void put(const void *data, size_t size) {
    CHECK(size <= sizeof module - used);
    memcpy(module + used, data, size);
    used += size;
}
#define BYTES(...) put((const uint8_t[]){__VA_ARGS__}, sizeof (const uint8_t[]){__VA_ARGS__})

static const uint8_t alloc_body[] = { // The input goes to 2048 and the output to 4096.
    0, 0x41, 0x80, 0x10, 0x41, 0x80, 0x20, 0x20, 0, 0x41, 0xa0, 0x01, 0x46, 0x1b, 0x0b,
};
static const uint8_t frame_body[] = {
    0,
    0x41, 1, 0x40, 0, 0x41, 0x7f, 0x47, 0x04, 0x40, 0x00, 0x0b, // Growing memory must fail.
    0x20, 0, 0x28, 2, 12, 0x41, UNREACHABLE, 0x46, 0x04, 0x40, 0x00, 0x0b,
    0x20, 0, 0x28, 2, 12, 0x41, RECURSE, 0x46, 0x04, 0x40,
    0x20, 0, 0x20, 1, 0x20, 2, 0x20, 3, 0x10, 1, 0x1a, 0x0b,
    0x20, 2, 0x41, 3, 0x36, 2, 0,                // schema
    0x20, 2, 0x41, 1, 0x36, 2, 0x80, 1,          // draw count
    0x20, 2, 0x41, 0xc0, 0x07, 0x36, 2, 0x90, 1, // stage width
    0x20, 2, 0x41, 0x9c, 0x04, 0x36, 2, 0x94, 1, // stage height
    0x20, 2, 0x41, 1, 0x36, 2, 0xac, 1,          // one rectangle
    0x20, 2, 0x41, 1, 0x36, 2, 0xb0, 1,
    0x41, 1, 0x0b,
};
_Static_assert(sizeof frame_body < 128, "its size must fit in one byte");

static const uint8_t fixed[] = {5, 4, 1, 1, 2, 2}; // The only memory section allowed.

// Pads the file to an exact size with a custom section in front. 0 leaves it out.
static void write_module(const uint8_t *memory, size_t memory_size, size_t file_size) {
    enum { TYPES = 15, EXPORTS = 37, CODE = 3 + sizeof alloc_body + sizeof frame_body };
    size_t size = 8 + 2 + TYPES + 5 + memory_size + 2 + EXPORTS + 3 + CODE;
    used = 0;
    BYTES(0, 'a', 's', 'm', 1, 0, 0, 0);
    if (file_size) {
        CHECK(file_size >= size + 6);
        size_t content = file_size - size - 4;
        BYTES(0, (uint8_t)(content | 128), (uint8_t)(content >> 7 | 128), (uint8_t)(content >> 14), 1, 'p');
        CHECK(file_size <= sizeof module);
        memset(module + used, 5, content - 2); // Looks like memory sections to a careless reader.
        used += content - 2;
    }
    BYTES(1, TYPES, 2, 0x60, 2, 0x7f, 0x7f, 1, 0x7f, 0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f);
    BYTES(3, 3, 2, 0, 1);
    put(memory, memory_size);
    BYTES(7, EXPORTS, 3);
    put("\6memory\2\0", 9);
    put("\13blood_alloc\0\0", 14);
    put("\12rend_frame\0\1", 13);
    BYTES(10, CODE | 128, CODE >> 7, 2, sizeof alloc_body);
    put(alloc_body, sizeof alloc_body);
    BYTES(sizeof frame_body);
    put(frame_body, sizeof frame_body);
    CHECK(used == (file_size ? file_size : size));
    FILE *file = fopen(scratch, "wb");
    CHECK(file && fwrite(module, 1, used, file) == used && !fclose(file));
}

// Checks

static void not_loaded(const char *path, const char *reason) {
    err[0] = 0;
    CHECK(!game_load(path, err));
    CHECK(err[0] && strstr(err, reason));
}

static void bad_memory(const uint8_t *section, size_t size) {
    write_module(section, size, 0);
    not_loaded(scratch, "minimum and maximum of 2 pages");
}
#define BAD_MEMORY(...) bad_memory((const uint8_t[]){__VA_ARGS__}, sizeof (const uint8_t[]){__VA_ARGS__})

static Game *load(const char *path) {
    Game *game = game_load(path, err);
    CHECK(game);
    return game;
}

static void boot(void) {
    memset(in, 0, sizeof in);
    in[0] = 2;
    in[3] = in[4] = in[6] = UINT32_MAX;
}

static void play(Game *game, int frames) {
    boot();
    for (int i = 0; i < frames; i++) {
        in[1] = i > 0;
        CHECK(game_frame(game, in, out, err));
        memcpy(in + 8, out, REND_STATE * sizeof *in);
    }
}

static void refused(Game *game, const char *reason) {
    static uint32_t before[REND_WORDS];
    memcpy(before, out, sizeof out);
    err[0] = 0;
    CHECK(!game_frame(game, in, out, err));
    CHECK(err[0] && strstr(err, reason));
    CHECK(!memcmp(before, out, sizeof out));
}

// These measure the arena by allocating from it. WAMR's own counters drift.

static void *held[LIGHT_POOL_BYTES / 16];
static size_t holding;

static size_t largest_block(void) {
    for (uint32_t size = LIGHT_POOL_BYTES / 8 * 8; size; size -= 8) {
        void *block = wasm_runtime_malloc(size);
        if (!block) continue;
        wasm_runtime_free(block);
        return size;
    }
    return 0;
}

static void hold(size_t size) {
    CHECK(holding < REND_COUNT(held));
    CHECK((held[holding++] = wasm_runtime_malloc((uint32_t)size)));
}

static void fill_arena(void) {
    for (size_t size; (size = largest_block());) hold(size);
}

static void release(void) {
    while (holding) wasm_runtime_free(held[--holding]);
}

static void test_module(void) {
    BAD_MEMORY(5, 3, 1, 0, 2);                                // no maximum
    BAD_MEMORY(5, 4, 1, 1, 1, 2);                             // could grow
    BAD_MEMORY(5, 4, 1, 1, 2, 3);
    BAD_MEMORY(5, 4, 1, 1, 1, 1);                             // too small
    BAD_MEMORY(5, 4, 1, 1, 3, 3);                             // too large
    BAD_MEMORY(5, 8, 1, 1, 0x80, 0x80, 4, 0x80, 0x80, 4);     // 4 GiB
    BAD_MEMORY(5, 4, 1, 3, 2, 2);                             // shared
    BAD_MEMORY(5, 4, 1, 5, 2, 2);                             // 64-bit
    BAD_MEMORY(5, 1, 0);                                      // none
    BAD_MEMORY(5, 7, 2, 1, 2, 2, 1, 2, 2);                    // two
    BAD_MEMORY(5, 0xff, 0xff, 0xff, 0xff, 0x0f, 1, 1, 2, 2);  // runs past the end
    BAD_MEMORY(5, 0x80, 0x80, 0x80, 0x80, 0x80, 0, 1, 1, 2, 2);
    bad_memory(NULL, 0);
    // WAMR refuses the second section.
    write_module((const uint8_t[]){5, 4, 1, 1, 2, 2, 5, 4, 1, 1, 9, 9}, 12, 0);
    not_loaded(scratch, "");

    // A length's fifth byte holds only four bits. Dropping the rest would find the valid memory after it.
    for (int last = 16; last < 256; last++) {
        BAD_MEMORY(0, 0x82, 0x80, 0x80, 0x80, (uint8_t)last, 1, 'p', 5, 4, 1, 1, 2, 2);
        BAD_MEMORY(5, 0x84, 0x80, 0x80, 0x80, (uint8_t)last, 1, 1, 2, 2);
    }
    BAD_MEMORY(5, 0x84, 0x80, 0x80, 0x80, 15, 1, 1, 2, 2);
    // Padding a small length to five bytes is valid.
    static const uint8_t padded[] = {0, 0x82, 0x80, 0x80, 0x80, 0, 1, 'p', 5, 0x84, 0x80, 0x80, 0x80, 0, 1, 1, 2, 2};
    write_module(padded, sizeof padded, 0);
    game_destroy(load(scratch));

    // Every truncation must be refused without reading past the end or leaking.
    size_t whole = largest_block();
    write_module(fixed, sizeof fixed, 0);
    for (size_t size = used; size--;) {
        CHECK(!truncate(scratch, (off_t)size));
        not_loaded(scratch, "");
    }
    CHECK(largest_block() == whole);

    write_module(fixed, sizeof fixed, LIGHT_MODULE_LIMIT + 1);
    not_loaded(scratch, "not a file of 1 to 16384 bytes");
    write_module(fixed, sizeof fixed, LIGHT_MODULE_LIMIT);
    game_destroy(load(scratch));
}

static void test_recovery(void) {
    write_module(fixed, sizeof fixed, 0);
    Game *game = load(scratch);
    play(game, 1);
    size_t spare = 0;
    for (int i = 0; i < 1000; i++) {
        in[3] = i % 2 ? UNREACHABLE : RECURSE;
        refused(game, i % 2 ? "unreachable" : "stack overflow");
        play(game, 1);
        if (!i) spare = largest_block();
    }
    CHECK(largest_block() == spare); // Restarting neither leaks nor fragments the arena.

    // A restart that finds the arena full fails, and works once there is room.
    in[3] = UNREACHABLE;
    refused(game, "unreachable");
    fill_arena();
    boot();
    refused(game, "");
    refused(game, "");
    release();
    play(game, 1);
    CHECK(largest_block() == spare);
    game_destroy(game);
}

static void test_game(const char *path) {
    size_t whole = largest_block();
    CHECK(whole > 64 * 1024 && whole < LIGHT_POOL_BYTES);
    for (int round = 0; round < 1000; round++) {
        Game *game = load(path);
        play(game, round % 50 ? 2 : 600);
        game_destroy(game);
    }
    CHECK(largest_block() == whole);

    Game *game = load(path);
    printf("%s: %zu of %d arena bytes in one free block\n", path, largest_block(), LIGHT_POOL_BYTES);
    // A second stack does not fit. The first game plays on, even with no arena left.
    for (int i = 0; i < 100; i++) {
        not_loaded(path, "");
        play(game, 1);
    }
    fill_arena();
    not_loaded(path, "");
    play(game, 600);
    release();
    game_destroy(game);
    CHECK(largest_block() == whole);
}

// Leaves less room each time, so that every allocation in loading and starting a game gets to fail.
static void test_exhaustion(const char *path) {
    size_t whole = largest_block();
    int loads = 0, failures = 0;
    for (size_t size = 8; size <= whole; size += 40) {
        hold(size);
        err[0] = 0;
        Game *game = game_load(path, err);
        if (game) {
            play(game, 1);
            loads++;
        } else {
            CHECK(err[0]);
            failures++;
        }
        game_destroy(game);
        release();
        CHECK(largest_block() == whole);

        game = load(path); // The next game plays.
        play(game, 1);
        game_destroy(game);
    }
    CHECK(loads && failures);
}

int main(int argc, char **argv) {
    if (argc != 2 && argc != 3) return fprintf(stderr, "usage: light-runtime GAME.wasm [TOO-BIG.wasm]\n"), 2;
    snprintf(scratch, sizeof scratch, "light-runtime-%ld.wasm", (long)getpid());
    atexit(remove_scratch);
    test_module();
    test_recovery();
    test_game(argv[1]);
    if (argc == 3) not_loaded(argv[2], "minimum and maximum of 2 pages");
    test_exhaustion(argv[1]);
    puts("light runtime limits passed");
    return 0;
}
