/* Drives the C tape player from pixel-tape.mjs, which builds one copy for each project.
   Both modes read little-endian records from standard input until it ends.
   write: version, seed, profile, count, count inputs of three words. Prints size, tape.
   read:  size, tape. Prints 0 if refused, or 1, version, seed, profile, length, final hash,
          whether a small simulation reaches that hash, then every input. */
#include <stdio.h>

#include "pixel_tape.h"

static uint8_t *input;
static size_t used, size;
static uint32_t world[TAPE_WORLD_WORDS];

static _Noreturn void fail(const char *why) {
    fprintf(stderr, "pixel-tape: %s\n", why);
    exit(1);
}

#define CHECK(condition) ((condition) ? (void)0 : fail(#condition))

static uint32_t word(void) {
    uint32_t value;
    CHECK(size - used >= sizeof value);
    memcpy(&value, input + used, sizeof value);
    used += sizeof value;
    return value;
}

static void put(uint32_t value) {
    CHECK(fwrite(&value, sizeof value, 1, stdout) == 1);
}

/* Any rule that depends on every input and its order will do. */
static void begin(uint32_t seed, uint32_t profile) {
    memset(world, 0, sizeof world);
    world[0] = seed ^ profile;
}

static void step(uint32_t version, uint32_t tick, uint32_t keys, uint32_t x, uint32_t y) {
    uint32_t *cell = &world[tick % TAPE_WORLD_WORDS];
    *cell = (*cell ^ keys) * 31 + x * 7 + y * version + world[0];
}

static void write_tapes(void) {
    while (used < size) {
        PixelTape tape = {0};
        const uint32_t version = word(), seed = word(), profile = word(), count = word();
        tape_start(&tape, seed, profile);
        CHECK(tape.version == TAPE_VERSIONS);
        tape.version = version;
        begin(seed, profile);
        for (uint32_t i = 0; i < count; i++) {
            const uint32_t keys = word(), x = word(), y = word();
            tape_append(&tape, keys, x, y);
            step(version, i, keys, x, y);
        }
        size_t bytes = 1;
        const uint32_t *file = tape_bytes(&tape, world, &bytes);
        CHECK((file == NULL) == (bytes == 0));
        put((uint32_t)bytes);
        if (file) CHECK(fwrite(file, 1, bytes, stdout) == bytes);
        tape_clear(&tape);
    }
}

static void read_tapes(void) {
    while (used < size) {
        const uint32_t bytes = word();
        CHECK(size - used >= bytes);
        /* An allocation of exactly this size lets the sanitizer see any read past the end. */
        uint8_t *file = malloc(bytes ? bytes : 1);
        CHECK(file);
        memcpy(file, input + used, bytes);
        used += bytes;
        PixelTape tape = {0};
        const bool opened = tape_open(&tape, file, bytes);
        free(file);
        put(opened);
        if (!opened) {
            CHECK(!tape.words && !tape.length);
            continue;
        }
        begin(tape.seed, tape.profile);
        uint32_t *inputs = malloc(3 * sizeof *inputs * (size_t)tape.length);
        CHECK(inputs);
        for (uint32_t i = 0; i < tape.length; i++) {
            uint32_t *at = inputs + 3 * (size_t)i;
            CHECK(tape_next(&tape, at, at + 1, at + 2));
            step(tape.version, i, at[0], at[1], at[2]);
        }
        uint32_t keys = 1, x = 2, y = 3;
        CHECK(!tape_next(&tape, &keys, &x, &y) && keys == 1 && x == 2 && y == 3);
        put(tape.version);
        put(tape.seed);
        put(tape.profile);
        put(tape.length);
        put(tape.final_hash);
        put(tape_hash(world, TAPE_WORLD_WORDS) == tape.final_hash);
        CHECK(fwrite(inputs, 3 * sizeof *inputs, tape.length, stdout) == tape.length);
        free(inputs);
        tape_clear(&tape);
    }
}

static void check_limits(void) {
    PixelTape tape = {0};
    size_t bytes = 1;
    CHECK(!tape_bytes(&tape, world, &bytes) && bytes == 0);
    tape_start(&tape, 1, 0);
    CHECK(!tape_bytes(&tape, world, &bytes) && bytes == 0);

    /* The last accepted value on each axis, then the first refused one. Refusals stick. */
    CHECK(tape_append(&tape, TAPE_MAX_KEYS, TAPE_WIDTH - 1, TAPE_HEIGHT - 1));
    CHECK(tape_bytes(&tape, world, &bytes));
    CHECK(!tape_bytes(&tape, NULL, &bytes) && bytes == 0);
    const uint32_t bad[][3] = { {0, TAPE_WIDTH, 0}, {0, 0, TAPE_HEIGHT}, {0, UINT32_MAX, 0}, {0, 0, UINT32_MAX},
                                {TAPE_MAX_KEYS + 1, 0, 0} };
    for (size_t i = 0; i < sizeof bad / sizeof *bad; i++) {
        if (i == 4 && TAPE_MAX_KEYS == UINT32_MAX) break; /* No key is reserved. */
        tape_start(&tape, 1, 0);
        CHECK(tape_append(&tape, 0, 0, 0));
        CHECK(!tape_append(&tape, bad[i][0], bad[i][1], bad[i][2]));
        CHECK(!tape_append(&tape, 0, 0, 0) && tape.length == 1 && !tape_bytes(&tape, world, &bytes));
    }
    if (TAPE_MAX_PROFILE != UINT32_MAX) {
        tape_start(&tape, 1, TAPE_MAX_PROFILE + 1);
        CHECK(!tape_append(&tape, 0, 0, 0));
    }

    tape_start(&tape, 1, 0);
    for (uint32_t i = 0; i < TAPE_MAX_TICKS; i++) CHECK(tape_append(&tape, i & 1, 0, 0));
    const uint32_t *file = tape_bytes(&tape, world, &bytes);
    CHECK(file && bytes == (TAPE_HEADER_WORDS + 2 * (size_t)TAPE_MAX_TICKS) * sizeof *file);

    /* A refused file leaves the open tape and its cursor alone. */
    PixelTape other = {0};
    uint32_t keys, x, y;
    CHECK(tape_open(&other, file, bytes) && tape_next(&other, &keys, &x, &y));
    const PixelTape before = other;
    CHECK(!tape_open(&other, file, bytes - 4) && !tape_open(&other, file, bytes - 8));
    CHECK(!tape_open(&other, NULL, bytes) && !memcmp(&before, &other, sizeof other));
    CHECK(tape_next(&other, &keys, &x, &y) && keys == 1);
    CHECK(!tape_append(&tape, 0, 0, 0) && !tape_bytes(&tape, world, &bytes));
    tape_clear(&other);
    tape_clear(&tape);
}

int main(int argc, char **argv) {
    CHECK(argc == 2);
    for (size_t capacity = 0, got = 1; got; size += got) {
        if (size == capacity) {
            capacity = capacity ? capacity * 2 : 1 << 16;
            input = realloc(input, capacity);
            CHECK(input);
        }
        got = fread(input + size, 1, capacity - size, stdin);
    }
    if (!strcmp(argv[1], "write")) write_tapes();
    else if (!strcmp(argv[1], "read")) read_tapes();
    else if (!strcmp(argv[1], "limits")) check_limits();
    else fail("unknown mode");
    free(input);
    return 0;
}
