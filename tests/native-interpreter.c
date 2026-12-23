// Tests platform/mobile/interpreter.c without a window, on a real game and on small modules built here.
// From the repository root, with WAMR's include directory and its static library:
//   cc -std=c11 -O2 -Wall -Wextra -Werror -Iplatform/desktop -I$WAMR/core/iwasm/include $(pkg-config --cflags sdl3)
//      tests/native-interpreter.c platform/mobile/interpreter.c platform/desktop/frame.c libiwasm.a -o native-interpreter
//   ./native-interpreter game.wasm      (a game built with BLOOD_CPU=-mno-simd128)
// Writes one temporary module to the working directory.
#define _DEFAULT_SOURCE
#include "stage.h"
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

static char err[REND_ERROR], scratch[64];
static uint32_t in[REND_INPUT], out[REND_WORDS], checks;

static void remove_scratch(void) { unlink(scratch); }

#define CHECK(ok) do { checks++; if (!(ok)) { \
    fprintf(stderr, "line %d: %s\nlast error: %s\n", __LINE__, #ok, err); exit(1); } } while (0)

// Stand-in modules

typedef struct { uint8_t data[2048]; uint32_t size; } Bytes;

static void put(Bytes *b, const void *data, uint32_t size) {
    CHECK(size <= sizeof b->data - b->size);
    memcpy(b->data + b->size, data, size);
    b->size += size;
}
#define CODE(b, ...) put(b, (const uint8_t[]){__VA_ARGS__}, sizeof (const uint8_t[]){__VA_ARGS__})

static void number(Bytes *b, uint32_t value) {
    for (; value > 127; value >>= 7) CODE(b, (uint8_t)(value | 128));
    CODE(b, (uint8_t)value);
}

static void constant(Bytes *b, uint32_t value) { // i32.const, always five bytes
    uint32_t top = value >> 28;
    CODE(b, 0x41, value | 128, value >> 7 | 128, value >> 14 | 128, value >> 21 | 128, top & 8 ? top | 0x70 : top);
}

static void sized(Bytes *b, const Bytes *content) {
    number(b, content->size);
    put(b, content->data, content->size);
}

static void section(Bytes *b, uint8_t id, const Bytes *content) {
    CODE(b, id);
    sized(b, content);
}

static void export(Bytes *b, const char *name, uint8_t kind, uint8_t index) {
    number(b, (uint32_t)strlen(name));
    put(b, name, (uint32_t)strlen(name));
    CODE(b, kind, index);
}

enum { UNREACHABLE = 1, OUTSIDE, RECURSE }; // Pass one as x to trap a stand-in.
enum { VOID, ALLOC, FRAME, WIDE, NO_RESULT };  // Function types.
enum { COUNTER = 1024, INPUT_AT = 2048, OUTPUT_AT = 4096, PAGES = 2 };

typedef struct {
    uint32_t input_at, output_at, status, grow;
    uint8_t alloc_type, frame_type;
    bool import, shared, silent, alloc_traps, ctors_trap;
    const char *memory, *alloc, *frame;
} Module;

static const Module sound = {
    .input_at = INPUT_AT, .output_at = OUTPUT_AT, .status = 1, .alloc_type = ALLOC, .frame_type = FRAME,
    .memory = "memory", .alloc = "blood_alloc", .frame = "rend_frame",
};

static void write_file(const void *data, size_t size) {
    FILE *file = fopen(scratch, "wb");
    CHECK(file && fwrite(data, 1, size, file) == size && !fclose(file));
}

static void bump(Bytes *b, uint8_t amount) { // Adds to the counter in guest memory.
    constant(b, COUNTER);
    constant(b, COUNTER);
    CODE(b, 0x28, 2, 0);
    constant(b, amount);
    CODE(b, 0x6a, 0x36, 2, 0);
}

static void store(Bytes *b, uint32_t word, uint32_t value) {
    CODE(b, 0x20, 2);
    constant(b, value);
    CODE(b, 0x36, 2);
    number(b, word * 4);
}

static void trap_when(Bytes *b, uint8_t x) { // Opens an if on input word 3.
    CODE(b, 0x20, 0, 0x28, 2, 12);
    constant(b, x);
    CODE(b, 0x46, 0x04, 0x40);
}

// Draws the lake. State word 20 counts frames, plus 100 for every constructor run.
static void frame_body(Bytes *b, const Module *m, uint8_t self) {
    CODE(b, 0);
    if (m->frame_type == FRAME) {
        trap_when(b, UNREACHABLE);
        CODE(b, 0x00, 0x0b);
        trap_when(b, OUTSIDE);
        constant(b, 0xfffffff0);
        CODE(b, 0x28, 2, 0, 0x1a, 0x0b);
        trap_when(b, RECURSE);
        CODE(b, 0x20, 0, 0x20, 1, 0x20, 2, 0x20, 3, 0x10, self, 0x1a, 0x0b);
        if (m->grow) {
            constant(b, m->grow);
            CODE(b, 0x40, 0, 0x1a);
        }
        bump(b, 1);
        if (!m->silent) {
            static const uint32_t words[][2] = {{0, 1}, {9, 1}, {32, 1}, {40, 2}, {41, 4096}, {42, 4096},
                                                {43, STAGE_W}, {44, STAGE_H}, {49, UINT32_MAX}};
            for (size_t i = 0; i < sizeof words / sizeof *words; i++) store(b, words[i][0], words[i][1]);
            CODE(b, 0x20, 2);
            constant(b, COUNTER);
            CODE(b, 0x28, 2, 0, 0x36, 2, 80);
        }
    }
    if (m->frame_type != NO_RESULT) constant(b, m->status);
    CODE(b, 0x0b);
}

static void write_module(const Module *m) {
    Bytes module = {0}, content = {0}, body = {0};
    uint8_t base = m->import;
    CODE(&module, 0, 'a', 's', 'm', 1, 0, 0, 0);
    CODE(&content, 5, 0x60, 0, 0, 0x60, 2, 0x7f, 0x7f, 1, 0x7f, 0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 1, 0x7f,
         0x60, 4, 0x7e, 0x7f, 0x7f, 0x7f, 1, 0x7f, 0x60, 4, 0x7f, 0x7f, 0x7f, 0x7f, 0);
    section(&module, 1, &content);
    if (m->import) {
        content.size = 0;
        CODE(&content, 1, 3, 'e', 'n', 'v', 5, 'c', 'l', 'o', 'c', 'k', 0, VOID);
        section(&module, 2, &content);
    }
    content.size = 0;
    CODE(&content, 3, VOID, m->alloc_type, m->frame_type);
    section(&module, 3, &content);
    content.size = 0;
    if (m->shared) CODE(&content, 1, 3, PAGES, PAGES);
    else CODE(&content, 1, 0, PAGES);
    section(&module, 5, &content);

    content.size = 0;
    CODE(&content, 4);
    export(&content, "__wasm_call_ctors", 0, base);
    export(&content, m->alloc, 0, base + 1);
    export(&content, m->frame, 0, base + 2);
    export(&content, m->memory, 2, 0);
    section(&module, 7, &content);

    content.size = 0;
    CODE(&content, 3);
    CODE(&body, 0);
    bump(&body, 100);
    if (m->ctors_trap) CODE(&body, 0x00);
    CODE(&body, 0x0b);
    sized(&content, &body);
    body.size = 0;
    // Tells the two buffers apart by size.
    CODE(&body, 0);
    if (m->alloc_traps) CODE(&body, 0x00);
    constant(&body, m->input_at);
    constant(&body, m->output_at);
    CODE(&body, 0x20, 0);
    constant(&body, REND_INPUT * 4);
    CODE(&body, 0x46, 0x1b, 0x0b);
    sized(&content, &body);
    body.size = 0;
    frame_body(&body, m, base + 2);
    sized(&content, &body);
    section(&module, 10, &content);
    write_file(module.data, module.size);
}

// Checks

static void boot(void) {
    memset(in, 0, sizeof in);
    in[0] = 2;
    in[3] = in[4] = in[6] = UINT32_MAX;
}

static void not_loaded(const char *path, const char *reason) {
    err[0] = 0;
    CHECK(!game_load(path, err));
    CHECK(strstr(err, reason));
}

static void bad_module(Module m, const char *reason) {
    write_module(&m);
    not_loaded(scratch, reason);
}

// The frame must fail with this diagnostic and leave the caller's last frame untouched.
static void refused(Game *game, const char *reason) {
    static uint32_t before[REND_WORDS];
    memcpy(before, out, sizeof out);
    err[0] = 0;
    CHECK(!game_frame(game, in, out, err));
    CHECK(strstr(err, reason));
    CHECK(!memcmp(before, out, sizeof out));
}

static Game *load(Module m) {
    write_module(&m);
    Game *game = game_load(scratch, err);
    CHECK(game);
    boot();
    return game;
}

static void counts(Game *game, uint32_t expected) {
    CHECK(game_frame(game, in, out, err));
    CHECK(out[20] == expected);
}

static void test_files(void) {
    not_loaded("missing-module.wasm", "No such file");
    not_loaded(".", "cannot load game module");
    write_file("", 0);
    not_loaded(scratch, "not a file of 1 to");
    write_file("abc", 3);
    not_loaded(scratch, "unexpected end");
    write_file("not a module at all", 19);
    not_loaded(scratch, "magic header");
    write_file("\0asm\1\0\0\0", 8);
    not_loaded(scratch, "does not export its memory");
    CHECK(!truncate(scratch, 8 * 1024 * 1024 + 1));
    not_loaded(scratch, "not a file of 1 to");
    game_destroy(NULL);
}

static void test_interface(void) {
    Module m = sound;
    m.import = true;
    bad_module(m, "import nothing, found env.clock");
    m = sound, m.memory = "ram";
    bad_module(m, "does not export its memory");
    m = sound, m.frame = "frame";
    bad_module(m, "does not export the function rend_frame");
    m = sound, m.alloc = "malloc";
    bad_module(m, "does not export the function blood_alloc");
    m = sound, m.alloc_type = FRAME;
    bad_module(m, "blood_alloc must take 2 i32");
    m = sound, m.frame_type = WIDE;
    bad_module(m, "rend_frame must take 4 i32");
    m = sound, m.frame_type = NO_RESULT;
    bad_module(m, "rend_frame must take 4 i32");
    m = sound, m.shared = true;
    bad_module(m, ""); // WAMR may reject this first, depending on how it was built.

    m = sound, m.ctors_trap = true;
    bad_module(m, "instantiate failed: Exception: unreachable");
    m = sound, m.alloc_traps = true;
    bad_module(m, "allocating its input buffer: Exception: unreachable");
    m = sound, m.input_at = 0;
    bad_module(m, "could not allocate its input");
    m = sound, m.output_at = 0;
    bad_module(m, "could not allocate its output");
    m = sound, m.input_at = INPUT_AT + 2;
    bad_module(m, "input buffer at 2050, unaligned");
    m = sound, m.output_at = PAGES * 65536 - REND_WORDS * 4 + 4;
    bad_module(m, "outside memory");
    m = sound, m.output_at = 0xfffffff0;
    bad_module(m, "outside memory");
    m = sound, m.input_at = OUTPUT_AT + REND_WORDS * 4 - 4;
    bad_module(m, "overlap");
}

#ifdef __APPLE__
// The hook behind malloc stack logging. Bit 1 of the type marks an allocation.
extern void (*malloc_logger)(uint32_t, uintptr_t, uintptr_t, uintptr_t, uintptr_t, uint32_t);
static uint32_t allocations;
static void count_allocation(uint32_t type, uintptr_t a, uintptr_t b, uintptr_t c, uintptr_t result, uint32_t skip) {
    (void)a, (void)b, (void)c, (void)result, (void)skip;
    if (type & 2) allocations++;
}
#endif

static void test_calls(void) {
    Game *game = load(sound);
#ifdef __APPLE__
    malloc_logger = count_allocation;
    bool drawn = game_frame(game, in, out, err);
    malloc_logger = NULL;
    CHECK(drawn && !allocations);
#else
    CHECK(game_frame(game, in, out, err));
#endif
    CHECK(out[20] == 101); // Constructors ran once.
    counts(game, 102);
    CHECK(out[32] == 1 && out[40] == 2 && out[43] == STAGE_W);
    static const char *const reasons[] = {
        [UNREACHABLE] = "game trapped: Exception: unreachable",
        [OUTSIDE] = "out of bounds memory access",
        [RECURSE] = "stack overflow",
    };
    for (uint32_t x = UNREACHABLE; x <= RECURSE; x++) {
        in[3] = x;
        refused(game, reasons[x]);
        refused(game, reasons[x]);
        in[3] = UINT32_MAX;
        counts(game, 101); // A trap must not leave anything behind.
        counts(game, 102);
    }

    // Two games from one file share nothing, and a trap in one spares the other.
    Game *staged = game_load(scratch, err);
    CHECK(staged);
    counts(staged, 101);
    counts(game, 103);
    in[3] = UNREACHABLE;
    refused(staged, "unreachable");
    in[3] = UINT32_MAX;
    counts(game, 104);
    game_destroy(game);
    counts(staged, 101);
    game_destroy(staged);

    Module m = sound;
    m.grow = 16;
    game = load(m);
    for (uint32_t i = 1; i <= 64; i++) counts(game, 100 + i);
    game_destroy(game);

    m = sound, m.silent = true;
    game = load(m);
    refused(game, "draw count");
    game_destroy(game);

    static const struct { uint32_t status; const char *reason; } statuses[] = {
        {0, "returned 0"}, {2, "ABI"}, {3, "restart explicitly"}, {4, "checkpoint"},
        {5, "stale input"}, {6, "invalid request"}, {9, "unknown status 9"},
    };
    for (size_t i = 0; i < sizeof statuses / sizeof *statuses; i++) {
        m = sound, m.status = statuses[i].status;
        game = load(m);
        refused(game, statuses[i].reason);
        refused(game, statuses[i].reason);
        game_destroy(game);
    }
}

// The real game

typedef struct { const char *path; void *library; char err[REND_ERROR]; } Opening;

static void *open_on_worker(void *data) {
    Opening *o = data;
    o->library = game_open(o->path, o->err);
    return NULL;
}

static double now_us(void) {
    struct timespec at;
    CHECK(!clock_gettime(CLOCK_MONOTONIC, &at));
    return (double)at.tv_sec * 1e6 + (double)at.tv_nsec / 1e3;
}

static void save(void) { memcpy(in + 8, out, REND_STATE * sizeof *in); }

static void step(Game *game, uint32_t ticks, uint32_t op, uint32_t x) {
    in[1] = ticks;
    in[2] = op;
    in[3] = x;
    in[4] = op ? 290 : UINT32_MAX;
    in[5] = op ? 1 : 0;
    CHECK(game_frame(game, in, out, err));
    save();
}

// Taps both spirits in turn for ten seconds of game time.
static uint32_t play(Game *game) {
    uint32_t hash = 0;
    boot();
    step(game, 0, 0, UINT32_MAX);
    for (uint32_t i = 0; i < 600; i++) {
        uint32_t beat = i % 30, x = i / 30 % 2 ? 615 : 345;
        if (beat == 10) step(game, 0, 1, x);
        if (beat == 14) step(game, 0, 2, x);
        step(game, 1, 0, UINT32_MAX);
        hash = hash * 31 + frame_hash(out);
    }
    CHECK(out[1] == 600);
    return hash;
}

static void test_game(const char *path) {
    double start = now_us();
    Game *active = game_load(path, err);
    double loaded = now_us();
    CHECK(active);
    uint32_t hash = play(active);
    double played = now_us();
    CHECK(play(active) == hash);
    double done = now_us();

    // Reload from the running state as the host does, alternating a committed and an aborted load.
    double activating = 0;
    for (int i = 0; i < 50; i++) {
        Opening opening = {.path = path};
        pthread_t worker;
        CHECK(!pthread_create(&worker, NULL, open_on_worker, &opening));
        step(active, 1, 0, UINT32_MAX);
        CHECK(!pthread_join(worker, NULL) && opening.library);
        double before = now_us();
        Game *staged = game_activate(opening.library, err);
        activating += now_us() - before;
        CHECK(staged);
        in[1] = 0;
        CHECK(game_frame(staged, in, out, err));
        CHECK(!memcmp(in + 8, out, REND_STATE * sizeof *in));
        uint32_t still = frame_hash(out);
        CHECK(game_frame(active, in, out, err) && frame_hash(out) == still);
        game_destroy(i % 2 ? staged : active);
        if (i % 2 == 0) active = staged;
    }

    in[6] = in[9] + 1;
    refused(active, "stale input");
    in[6] = UINT32_MAX;
    in[1] = 9;
    refused(active, "invalid request");
    in[1] = 0;
    in[0] = 3;
    refused(active, "ABI version 3");
    in[0] = 2;
    in[8] = 7;
    refused(active, "schema 7");
    in[8] = 1;
    CHECK(game_frame(active, in, out, err)); // Still usable after every rejection.
    CHECK(play(active) == hash);
    game_destroy(active);
    printf("game: hash %08x, load %.0f us, activate %.0f us, 641 frames at %.1f us\n", hash, loaded - start,
           activating / 50, (done - played) / 641);
}

int main(int argc, char **argv) {
    if (argc != 2) return fprintf(stderr, "usage: native-interpreter GAME.wasm\n"), 2;
    snprintf(scratch, sizeof scratch, "native-interpreter-%ld.wasm", (long)getpid());
    atexit(remove_scratch);
    test_files();
    test_interface();
    test_calls();
    test_game(argv[1]);
    printf("ok: %u checks\n", checks);
    return 0;
}
