// Checks what REND_OTA changes in the desktop host: it loads .wasm files, keeps the game on the main
// thread, restores a fixed stage and names the confirmed release in its title. It runs the host's own loop over real pipes. Drawing is a stub
// and the dummy video driver opens no window. From the repository root, with a stand-in game:
//   cc -std=c11 -Wall -Wextra -Werror -DREND_OTA -DSTAND_IN -Iplatform/desktop tests/native-ota.c \
//       platform/desktop/frame.c platform/desktop/io.c $(pkg-config --cflags --libs sdl3) -o native-ota
//   ./native-ota
// To play the real Wispwake, leave out -DSTAND_IN, add platform/portable/interpreter.c, the WAMR include
// directory and libiwasm.a (with -lm -lpthread -ldl on Linux), and pass a scalar GAME.wasm.
#define _GNU_SOURCE
#include <fcntl.h>
#include <unistd.h>
#include <SDL3/SDL.h>
#define SDL_GL_SwapWindow(window) ((void)(window), true)
#define main rend_host_main
#include "../platform/desktop/main.c"
#undef main

#ifndef REND_OTA
#error "Build this test with -DREND_OTA."
#endif

enum { TICK = 1, CONTROL = 4, HELP = 6, NEXT = 9, RESERVED = 31 };
#define LOADED "1111111111111111"

static Host host = {.frame = frames[0], .next = frames[1], .paused = true};
static int commands, replies;
static char reply[4096];
static bool broken; // Drawing fails.
static unsigned checks, draws;

#define CHECK(ok) do { checks++; if (!(ok)) { \
    fprintf(stderr, "native-ota.c:%d: %s\n  reply: %s\n  host error: \"%s\"\n", __LINE__, #ok, reply, host.error); \
    exit(1); } } while (0)

#ifdef STAND_IN
// Wispwake's checkpoint and presses without its rules. Any file will do as its module.
struct Game { int unused; };
static bool opened_elsewhere;
static unsigned bad_word;

void *game_open(const char *path, char *err) {
    size_t length = strlen(path);
    if (length < 5 || strcmp(path + length - 5, ".wasm") || !SDL_GetPathInfo(path, NULL)) {
        snprintf(err, REND_ERROR, "cannot load game module: %s", path);
        return NULL;
    }
    if (!SDL_IsMainThread()) opened_elsewhere = true;
    return calloc(1, sizeof(Game));
}

Game *game_activate(void *library, char *err) {
    (void)err;
    CHECK(SDL_IsMainThread()); // WAMR belongs to the thread that starts it.
    return library;
}

void game_destroy(Game *game) {
    CHECK(SDL_IsMainThread());
    free(game);
}

bool game_frame(Game *game, const uint32_t *in, uint32_t *output, char *err) {
    static uint32_t out[REND_WORDS];
    (void)game;
    CHECK(SDL_IsMainThread());
    const uint32_t *state = in + HEADER;
    if (state[0] > FIXED_SCHEMA) return accept_frame(3, in, out, output, err);
    if (state[RESERVED] || !state[CONTROL] != !state[HELD_POINTER]) return accept_frame(4, in, out, output, err);
    memset(out, 0, sizeof out);
    memcpy(out, state, REND_STATE * sizeof *out);
    out[0] = out[NEXT] = 1;
    out[TICK] += in[1];
    if (in[2] == OP_DOWN) out[CONTROL] = 1, out[HELD_POINTER] = in[5];
    if (in[2] == OP_UP || in[2] == OP_CANCEL) {
        if (in[2] == OP_UP && out[CONTROL]) out[ACTIVATED] = out[COMMAND] = 1;
        out[CONTROL] = out[HELD_POINTER] = 0;
    }
    if (in[2] == OP_HELP) out[HELP] = !out[HELP];
    const uint32_t packet[12] = {0, 4096, 4096, STAGE_W, STAGE_H, 0, 0, 0, 0, UINT32_MAX, 0, 0};
    out[32] = 1;
    if (bad_word) out[bad_word] = 1;
    memcpy(out + 40, packet, sizeof packet);
    return accept_frame(1, in, out, output, err);
}
#endif

Renderer *renderer_create(char *err) { (void)err; return NULL; }
bool renderer_prepare(Renderer *r, const Assets *assets, char *err) { (void)r, (void)assets, (void)err; return true; }
void renderer_preview(Renderer *r) { (void)r; }
void renderer_commit(Renderer *r) { (void)r; }
void renderer_abort(Renderer *r) { (void)r; }
void renderer_destroy(Renderer *r) { (void)r; }
bool renderer_draw(Renderer *r, const uint32_t *frame, int width, int height, const char *png, char *err) {
    (void)r, (void)frame, (void)width, (void)height, (void)png;
    draws++;
    if (broken) snprintf(err, REND_ERROR, "no screen");
    return !broken;
}

// Sends one line, then runs the host until it answers.
static void command(const char *line) {
    CHECK(dprintf(commands, "%s\n", line) > 0);
    for (;;) {
        cycle(&host);
        CHECK(!host.quit);
        ssize_t got = read(replies, reply, sizeof reply - 1);
        if (got <= 0) continue;
        reply[got] = '\0';
        if (!strstr(reply, "\"id\":0,")) return;
    }
}

static void accepted(uint32_t id, const char *revision, const char *results) {
    char want[96];
    snprintf(want, sizeof want, "{\"type\":\"frame\",\"id\":%u,\"revision\":\"%s\",", id, revision);
    CHECK(!strncmp(reply, want, strlen(want)) && strstr(reply, results));
}

static void rejected(uint32_t id, const char *reason) {
    char want[96];
    snprintf(want, sizeof want, "{\"type\":\"rejected\",\"id\":%u,\"revision\":\"%s\",", id, host.revision);
    CHECK(!strncmp(reply, want, strlen(want)) && strstr(reply, reason));
}

static void load(uint32_t id, const char *revision, const char *game) {
    char line[256];
    const char *none = "0000000000000000";
    snprintf(line, sizeof line, "LOAD %u %s %s %s %s %s %s 1 1 1 0", id, revision, game, none, none, none, none);
    command(line);
}

static void restore_state(uint32_t id, const char *revision, bool paused, const uint32_t *state) {
    char line[512];
    int used = snprintf(line, sizeof line, "RESTORE %u %s %d", id, revision, paused);
    for (unsigned i = 0; i < REND_STATE; i++)
        used += snprintf(line + used, sizeof line - (size_t)used, " %u", state[i]);
    command(line);
}

#define IDLE "\"activated\":0,\"command\":0}"

static void test_load(void) {
    load(1, LOADED, "dddddddddddddddd");
    rejected(1, "dddddddddddddddd.wasm");
    CHECK(!host.game);
    load(2, LOADED, "aaaaaaaaaaaaaaaa");
    accepted(2, LOADED, IDLE);
    CHECK(!strcmp(host.title, "Package Test | Rend | " LOADED " | Paused"));

    // A worker reads the next module. Its first frame still runs here, from the same state.
    command("CALL 3 8 0 0 0 0 4294967295 2 0");
    load(4, "2222222222222222", "bbbbbbbbbbbbbbbb");
    accepted(4, "2222222222222222", IDLE);
    CHECK(host.frame[TICK] == 8 && !strcmp(host.title, "Package Test | Rend | 2222222222222222 | Paused"));
#ifdef STAND_IN
    CHECK(opened_elsewhere);
#endif
    load(5, "3333333333333333", "dddddddddddddddd");
    rejected(5, "dddddddddddddddd.wasm");
    CHECK(strstr(host.title, "Package Test | Rend | 2222222222222222 | Paused | Error: "));
    load(6, LOADED, "aaaaaaaaaaaaaaaa");
    accepted(6, LOADED, IDLE);
}

static void test_results(void) {
    command("CALL 7 0 1 345 290 1 4294967295 2 0");
    accepted(7, LOADED, IDLE);
    command("CALL 8 0 2 345 290 1 4294967295 2 0");
    accepted(8, LOADED, "\"activated\":1,\"command\":1}");
}

static void test_restore(void) {
    static const struct { uint32_t word, value; const char *reason; } bad[] = {
        {0, 0, "unsupported state schema"},    {0, DYNAMIC_SCHEMA, "unsupported state schema"},
        {HELD_POINTER, 1, "held contact"},     {SUSPENDED, 1, "suspended game"},
        {RESERVED, 1, "invalid checkpoint"},   {CONTROL, 1, "invalid checkpoint"},
    };
    uint32_t saved[REND_STATE], changed[REND_STATE];
    memcpy(saved, host.frame, sizeof saved);
    command("CALL 9 5 5 0 0 0 4294967295 2 0"); // Opens help five ticks later.
    CHECK(memcmp(host.frame, saved, sizeof saved));
    restore_state(10, LOADED, true, saved);
    rejected(10, "needs a held game");
    command("HOLD 11 1");
    accepted(11, LOADED, IDLE);

    uint32_t hash = frame_hash(host.frame);
#define KEPT() CHECK(frame_hash(host.frame) == hash && host.paused && host.held)
    for (size_t i = 0; i < SDL_arraysize(bad); i++) {
        memcpy(changed, saved, sizeof changed);
        changed[bad[i].word] = bad[i].value;
        restore_state(12, LOADED, false, changed);
        rejected(12, bad[i].reason);
        KEPT();
    }
    restore_state(13, "2222222222222222", false, saved);
    rejected(13, "another revision");
    KEPT();
    broken = true;
    restore_state(14, LOADED, false, saved);
    rejected(14, "no screen");
    KEPT();
    broken = false;

    // The results of the tap behind this state are not repeated.
    unsigned drawn = draws;
    restore_state(15, LOADED, false, saved);
    accepted(15, LOADED, IDLE);
    CHECK(draws > drawn && !memcmp(host.frame, saved, sizeof saved) && !host.paused && host.held);
    drawn = draws;
    command("HOLD 16 1");
    accepted(16, LOADED, IDLE);
    CHECK(draws == drawn);
#ifdef STAND_IN
    const unsigned invalid[] = {ACTIVATED, COMMAND, PAUSE_REQUEST};
    for (size_t i = 0; i < SDL_arraysize(invalid); i++) {
        bad_word = invalid[i];
        load(17, "2222222222222222", "bbbbbbbbbbbbbbbb");
        rejected(17, "acted on a plain render");
        CHECK(draws == drawn && host.held && !strcmp(host.revision, LOADED));
    }
    bad_word = 0;
#endif
    command("CALL 18 0 0 0 0 0 4294967295 2 0");
    accepted(18, LOADED, IDLE);
    CHECK(draws > drawn); // the independent probe is never elided
    command("HOLD 16 0");
    accepted(16, LOADED, IDLE);
    CHECK(!host.held);
}

#define TITLE(text) CHECK(!strcmp(host.title, "Package Test | Rend | " text))

static void test_release(void) {
    static const char *const bad[] = {"", "0", "-3", "+3", "3.0", "3x", "9007199254740992", "18446744073709551617"};
    const char *next = "2222222222222222";
    load(19, LOADED, "aaaaaaaaaaaaaaaa"); // Clear the preceding test's deliberate load failure.
    accepted(19, LOADED, IDLE);
    command("CALL 20 0 0 0 0 0 4294967295 1 0");
    TITLE(LOADED " | Paused"); // The HOLD before this named no release.
    command("HOLD 21 0 2");
    accepted(21, LOADED, IDLE);
    TITLE("Release 2 | Paused");

    // A trial keeps the confirmed title, whether it is refused or shown and then replaced.
    command("HOLD 22 1");
    TITLE("Release 2 | Paused");
    load(23, next, "dddddddddddddddd");
    rejected(23, "dddddddddddddddd.wasm");
    CHECK(strstr(host.title, "Package Test | Rend | Release 2 | Paused | Error: "));
    load(24, next, "bbbbbbbbbbbbbbbb");
    accepted(24, next, IDLE);
    TITLE("Release 2 | Paused");
    load(25, LOADED, "aaaaaaaaaaaaaaaa");
    command("HOLD 26 0 2");
    accepted(26, LOADED, IDLE);
    TITLE("Release 2 | Paused");

    // Only an accepted HOLD that lets go may name another.
    command("HOLD 27 1");
    load(28, next, "bbbbbbbbbbbbbbbb");
    accepted(28, next, IDLE);
    for (size_t i = 0; i < SDL_arraysize(bad); i++) {
        char line[64];
        snprintf(line, sizeof line, "HOLD 29 0 %s", bad[i]);
        command(line);
        rejected(29, "HOLD field 3 is not an integer from 1 to 9007199254740991");
    }
    command("HOLD 30 1 3");
    rejected(30, "HOLD takes a release only when it lets go");
    command("HOLD 31 0 3 4");
    rejected(31, "HOLD needs 3 fields");
    host.dirty = broken = true; // A dirty frame makes the HOLD draw.
    command("HOLD 32 0 3");
    rejected(32, "no screen");
    broken = false;
    CHECK(host.held);
    TITLE("Release 2 | Paused");

    command("HOLD 33 0 9007199254740991");
    accepted(33, next, IDLE);
    CHECK(!host.held);
    TITLE("Release 9007199254740991 | Paused");
    command("HOLD 34 0"); // The unextended line never keeps a stale release.
    accepted(34, next, IDLE);
    TITLE("2222222222222222 | Paused");
}

static char directory[] = "/tmp/native-ota.XXXXXX";
static const char *const modules[] = {"aaaaaaaaaaaaaaaa.wasm", "bbbbbbbbbbbbbbbb.wasm"};

static void clean(void) {
    for (size_t i = 0; i < SDL_arraysize(modules); i++) unlink(modules[i]);
    rmdir(directory);
}

int main(int argc, char **argv) {
#ifdef STAND_IN
    const char *game = __FILE__;
    (void)argc, (void)argv;
#else
    if (argc != 2) return fprintf(stderr, "usage: native-ota GAME.wasm\n"), 2;
    const char *game = argv[1];
#endif
    alarm(60); // A missed wake leaves the host asleep for good.
    size_t size;
    void *data = SDL_LoadFile(game, &size);
    CHECK(data && mkdtemp(directory) && !chdir(directory) && !atexit(clean));
    for (size_t i = 0; i < SDL_arraysize(modules); i++) CHECK(SDL_SaveFile(modules[i], data, size));
    SDL_free(data);

    int input[2], output[2];
    char err[REND_ERROR] = "";
    CHECK(!pipe(input) && !pipe(output));
    CHECK(dup2(input[0], STDIN_FILENO) >= 0 && dup2(output[1], STDOUT_FILENO) >= 0);
    commands = input[1];
    replies = output[0];
    CHECK(fcntl(replies, F_SETFL, O_NONBLOCK) >= 0 && wire_open(err));
    SDL_SetHintWithPriority(SDL_HINT_VIDEO_DRIVER, "dummy", SDL_HINT_OVERRIDE);
    CHECK(SDL_Init(SDL_INIT_VIDEO));
    host.window = SDL_CreateWindow("native-ota", STAGE_W, STAGE_H, SDL_WINDOW_HIDDEN);
    CHECK(host.window && wire_watch(err));
    CHECK(!setenv("REND_GAME_TITLE", "Package Test", 1));
    host.name = launcher_name();

    test_load();
    test_results();
    test_restore();
    test_release();
    wire_close();
    game_destroy(host.game);
    fprintf(stderr, "ok: %u checks\n", checks);
    return 0;
}
