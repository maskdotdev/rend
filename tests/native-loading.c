// Checks that the desktop host keeps playing while a slow module opens, sleeps when it has nothing to
// do, and wakes for every command. It runs the host's own loop over real pipes. Drawing is a stub and
// the dummy video driver opens no window. On macOS, adding -DSDL_PLATFORM_IOS=1 -framework
// CoreFoundation to the second build runs the same checks on the iOS wait.
// This file builds twice, from the repository root:
//   cc -std=c11 -Wall -Wextra -Werror -DSTAND_IN -shared -fPIC tests/native-loading.c -o slow.dylib
//   cc -std=c11 -Wall -Wextra -Werror -Iplatform/desktop tests/native-loading.c platform/desktop/game.c platform/desktop/frame.c \
//      platform/desktop/io.c -o native-loading $(pkg-config --cflags --libs sdl3)   (Linux: add -ldl)
//   ./native-loading slow.dylib [real-game.dylib]
#define _GNU_SOURCE
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>
#include <time.h>

enum { OPEN_MS = 400 };

#ifdef STAND_IN
// Not a game. Its constructor makes dlopen slow, and the first letter of its file name picks what
// it does: c refuses every saved state, 5 takes far too long to open, the rest play. Each frame is
// one rectangle in that letter's color. Presses add to the score.
#include <dlfcn.h>
#include <pthread.h>
static char letter;
static int entered;
static pthread_t owner;

__attribute__((constructor)) static void open_slowly(void) {
    Dl_info info;
    if (!dladdr(&letter, &info)) return;
    letter = strrchr(info.dli_fname, '/')[1];
    struct timespec wait = {letter == '5' ? 30 : 0, OPEN_MS * 1000000};
    nanosleep(&wait, NULL);
}

int32_t blood_thread_enter(void) { entered++; owner = pthread_self(); return 0; }
void blood_thread_leave(void) { entered--; }
int32_t blood_last_trap_code(void) { return 0; }
const char *blood_last_trap_msg(void) { return ""; }

uint32_t rend_frame(const uint32_t *in, size_t in_len, uint32_t *out, size_t out_len) {
    if (in_len != 40 || out_len != 12328 || in[0] != 2) return 2;
    if (entered != 1 || !pthread_equal(owner, pthread_self())) return 99;
    if (letter == 'c' && in[8]) return 3;
    memset(out, 0, 52 * sizeof *out);
    memcpy(out, in + 8, 32 * sizeof *out);
    out[0] = out[9] = 1;
    out[1] += in[1];
    out[2] += in[2] == 1;
    if (in[2]) out[5] = in[2] == 1 ? in[5] : 0;
    out[32] = 1;
    const uint32_t packet[12] = {0, 4096, 4096, 960, 540, 0, 0, 0, 0, (uint32_t)letter, 0, 0};
    memcpy(out + 40, packet, sizeof packet);
    return 1;
}
#else
#include <fcntl.h>
#include <sys/wait.h>
#include <unistd.h>
#include <SDL3/SDL.h>
#define SDL_GL_SwapWindow(window) ((void)(window), true)
#define main rend_host_main
#include "../platform/desktop/main.c"
#undef main

enum { TICK = 1, SCORE = 2, COLOR = 49 };
static Host host = {.frame = frames[0], .next = frames[1]};
static int commands, replies;
static char reply[4096];
static uint32_t color; // Of the last frame drawn.
static bool bad_assets;
static Uint64 longest; // Host cycle, in nanoseconds.
static unsigned checks, draws, receipts;

#define CHECK(ok) do { checks++; if (!(ok)) { \
    fprintf(stderr, "native-loading.c:%d: %s\n  reply: %s\n  host error: \"%s\"\n  longest cycle: %.1f ms\n", \
            __LINE__, #ok, reply, host.error, (double)longest / 1e6); exit(1); } } while (0)

Renderer *renderer_create(char *err) { (void)err; return NULL; }
bool renderer_prepare(Renderer *r, const Assets *assets, char *err) {
    (void)r, (void)assets;
    if (bad_assets) snprintf(err, REND_ERROR, "bad assets");
    return !bad_assets;
}
void renderer_preview(Renderer *r) { (void)r; }
void renderer_commit(Renderer *r) { (void)r; }
void renderer_abort(Renderer *r) { (void)r; }
void renderer_destroy(Renderer *r) { (void)r; }
bool renderer_draw(Renderer *r, const uint32_t *frame, int width, int height, const char *png, char *err) {
    (void)r, (void)width, (void)height, (void)png, (void)err;
    color = frame[COLOR];
    draws++;
    return true;
}

// Runs one host cycle, which sends at most one line. True if that line answers a command.
static bool step(void) {
    Uint64 start = SDL_GetTicksNS();
    cycle(&host);
    longest = SDL_max(longest, SDL_GetTicksNS() - start);
    ssize_t got = read(replies, reply, sizeof reply - 1);
    if (got <= 0) return false;
    reply[got] = '\0';
    if (!strstr(reply, "\"id\":0,")) return true;
    receipts++;
    return false;
}

static void await(void) {
    Uint64 deadline = SDL_GetTicksNS() + SDL_SECONDS_TO_NS(20);
    while (!step()) CHECK(!host.quit && SDL_GetTicksNS() < deadline);
}

// Draws the current state again, in the current mode.
#define CALL(id) "CALL " id " 0 0 0 0 0 4294967295 2 0\n"

static void send_call(uint32_t id) { CHECK(dprintf(commands, CALL("%u"), id) > 0); }

// The revision is the id, in the 16 digits the wire asks for.
static void load(uint32_t id, char game) {
    char name[17] = "";
    memset(name, game, 16);
    const char *none = "0000000000000000";
    CHECK(dprintf(commands, "LOAD %u %016u %s %s %s %s %s 1 1 1 0\n", id, id, name, none, none, none, none) > 0);
}

static void start_load(uint32_t id, char game) {
    longest = 0;
    load(id, game);
    while (!host.opening.thread) CHECK(!step());
}

static void answered(uint32_t id, uint32_t revision, const char *error) {
    char want[96];
    snprintf(want, sizeof want, "{\"type\":\"%s\",\"id\":%u,\"revision\":\"%016u\"", error ? "rejected" : "frame", id, revision);
    CHECK(!strncmp(reply, want, strlen(want)));
    CHECK(!error || strstr(reply, error));
}

static void push(SDL_Event event) { CHECK(SDL_PushEvent(&event)); }

static void test_swap(void) {
    load(1, 'a');
    await(); // The first load runs at once, with no scene to keep playing.
    answered(1, 1, NULL);
    CHECK(host.game && color == 'a');

    start_load(2, 'b');
    send_call(3); // Must wait its turn.
    uint32_t from = host.frame[TICK], drawn = draws, last = from;
    push((SDL_Event){.button = {.type = SDL_EVENT_MOUSE_BUTTON_DOWN, .button = SDL_BUTTON_LEFT, .down = true, .x = 9, .y = 9}});
    while (!step()) {
        CHECK(color == 'a' && host.opening.thread);
        last = host.frame[TICK];
    }
    answered(2, 2, NULL);
    // The new module took over the state of that moment, not of the request, with the press held.
    CHECK(color == 'b' && host.frame[TICK] >= last && host.frame[TICK] <= last + MAX_TICKS);
    CHECK(last >= from + OPEN_MS * 60 / 1000 / 2 && draws >= drawn + 10);
    CHECK(receipts == 1 && host.frame[SCORE] == 1 && host.frame[HELD_POINTER] == MOUSE);
    CHECK(longest < SDL_MS_TO_NS(OPEN_MS / 2));
    CHECK(step());
    answered(3, 2, NULL);
}

static void test_same_module(void) {
    load(4, 'b');
    while (!step()) CHECK(!host.opening.thread);
    answered(4, 4, NULL);
}

static void test_rollback(void) {
    static const struct { char game; const char *error; } bad[] = {
        {'c', "restart required"}, {'d', "cannot load"}, {'e', "cannot load"}, {'c', "restart required"},
    };
    uint32_t id = 5;
    for (size_t i = 0; i < SDL_arraysize(bad); i++, id++) {
        Game *game = host.game;
        start_load(id, bad[i].game);
        await();
        answered(id, 4, bad[i].error);
        CHECK(host.game == game && host.error[0] && host.frame[HELD_POINTER] == MOUSE);
        uint32_t tick = host.frame[TICK];
        while (host.frame[TICK] < tick + 3) CHECK(!step());
        CHECK(color == 'b');
    }
    bad_assets = true;
    start_load(id, 'f');
    await();
    answered(id, 4, "bad assets");
    CHECK(color == 'b');
    bad_assets = false;
    start_load(++id, 'f');
    await();
    answered(id, id, NULL);
    CHECK(color == 'f' && !host.error[0] && host.frame[SCORE] == 1);
}

static void test_paused(void) {
    push((SDL_Event){.key = {.type = SDL_EVENT_KEY_DOWN, .key = SDLK_SPACE, .down = true}});
    while (!host.paused) CHECK(!step());
    uint32_t tick = host.frame[TICK];
    start_load(20, 'a');
    send_call(22);
    unsigned cycles = 1;
    while (!step()) cycles++;
    CHECK(cycles <= 6); // Neither the open nor the command behind it keeps the host awake.
    answered(20, 20, NULL);
    CHECK(color == 'a' && host.paused && host.frame[TICK] == tick);
    await();
    answered(22, 20, NULL);
}

// Acts as the service while the host sleeps. No text closes the pipe.
typedef struct {
    const char *text;
    Uint64 wait, sent;
} Late;

static int SDLCALL act_late(void *data) {
    Late *late = data;
    SDL_DelayNS(late->wait);
    late->sent = SDL_GetTicksNS();
    if (!late->text) return close(commands);
    return write(commands, late->text, strlen(late->text)) < 0;
}

// Returns the host cycles until the answer, and how long the answer took.
static unsigned answer_late(const char *text, Uint64 wait, Uint64 *took) {
    Late late = {.text = text, .wait = wait};
    SDL_Thread *thread = SDL_CreateThread(act_late, "late", &late);
    CHECK(thread);
    unsigned cycles = 1;
    while (!step()) cycles++;
    Uint64 now = SDL_GetTicksNS();
    int failed;
    SDL_WaitThread(thread, &failed);
    CHECK(!failed);
    *took = now - late.sent;
    return cycles;
}

static void test_idle(void) {
    CHECK(host.paused);
    Uint64 took, total = 0, worst = 0;
    unsigned drawn = draws;
    clock_t cpu = clock();
    unsigned cycles = answer_late(CALL("30"), SDL_NS_PER_SECOND, &took);
    cpu = clock() - cpu;
    answered(30, 20, NULL);
    CHECK(cycles <= 10 && draws == drawn + 1);

    // Many short sleeps, so that some wakes land just as the host falls asleep.
    enum { ROUNDS = 300 };
    for (int i = 0; i < ROUNDS; i++) {
        answer_late(CALL("31"), (Uint64)i * 7000, &took);
        answered(31, 20, NULL);
        total += took;
        worst = SDL_max(worst, took);
    }
    CHECK(worst < SDL_MS_TO_NS(250));
    fprintf(stderr, "idle: %u cycles and %.2f ms of CPU in 1 s, answers in %.2f ms, worst %.2f ms\n", cycles,
            (double)cpu * 1000 / CLOCKS_PER_SEC, (double)total / ROUNDS / 1e6, (double)worst / 1e6);
}

// One wake has to be enough for whatever arrived with it.
static void test_lines(void) {
    Uint64 took;
    unsigned cycles = answer_late(CALL("40") CALL("41") CALL("42") CALL("43") CALL("44"), SDL_MS_TO_NS(20), &took);
    answered(40, 20, NULL);
    for (uint32_t id = 41; id <= 44; id++) {
        while (!step()) cycles++;
        answered(id, 20, NULL);
    }
    CHECK(cycles <= 12);

    CHECK(write(commands, "CALL 45 0 0 0 ", 14) == 14);
    answer_late("0 0 4294967295 2 0\n", SDL_MS_TO_NS(20), &took);
    answered(45, 20, NULL);

    // This command is read together with the end of a line that is too long.
    char text[1100];
    memset(text, 'x', 1030);
    snprintf(text + 1030, sizeof text - 1030, "\n%s", CALL("46"));
    answer_late(text, SDL_MS_TO_NS(20), &took);
    answered(46, 20, NULL);
}

// A running host wakes for each tick, not in between, and keeps to 60 Hz.
static void test_ticks(void) {
    const SDL_Event space = {.key = {.type = SDL_EVENT_KEY_DOWN, .key = SDLK_SPACE, .down = true}};
    push(space);
    while (host.paused) CHECK(!step());
    uint32_t from = host.frame[TICK];
    Uint64 start = SDL_GetTicksNS();
    unsigned cycles = 0;
    while (host.frame[TICK] < from + 60) {
        CHECK(!step());
        cycles++;
    }
    Uint64 took = SDL_GetTicksNS() - start;
    CHECK(took > SDL_MS_TO_NS(900) && took < SDL_MS_TO_NS(1200));
    CHECK(cycles <= 200); // One to draw the tick, one to sleep, and one in case a timer fires early.
    push(space);
    while (!host.paused) CHECK(!step());
    fprintf(stderr, "playing: %u cycles for 60 ticks in %.1f ms\n", cycles, (double)took / 1e6);
}

static void test_close(void) {
    host.quit = false;
    host.paused = true;
    Late late = {.wait = SDL_MS_TO_NS(50)};
    SDL_Thread *thread = SDL_CreateThread(act_late, "late", &late);
    CHECK(thread);
    while (!host.quit) CHECK(!step());
    Uint64 now = SDL_GetTicksNS();
    SDL_WaitThread(thread, NULL);
    CHECK(now - late.sent < SDL_MS_TO_NS(250));
    wire_close();
    CHECK(SDL_GetTicksNS() - now < SDL_MS_TO_NS(250));
}

static void test_quit(void) {
    start_load(21, 'b');
    push((SDL_Event){.type = SDL_EVENT_QUIT});
    CHECK(!step() && host.quit && host.opening.thread);
    abandon_load(&host);
    memset(reply, 0, sizeof reply);
    CHECK(!host.opening.thread && read(replies, reply, sizeof reply - 1) > 0);
    answered(21, 20, "closed while loading");
}

// Real modules, to see what this machine charges for a new file.
static void test_real(void) {
    game_destroy(host.game);
    host = (Host){.window = host.window, .frame = frames[0], .next = frames[1]};
    memset(frames, 0, sizeof frames);
    load(1, '1');
    await();
    answered(1, 1, NULL);
    start_load(2, '2');
    Uint64 start = SDL_GetTicksNS();
    await();
    answered(2, 2, NULL);
    fprintf(stderr, "real module: answered in %.1f ms, longest cycle %.1f ms\n",
            (double)(SDL_GetTicksNS() - start) / 1e6, (double)longest / 1e6);
}

static void setup(void) {
    int in[2], out[2];
    char err[REND_ERROR] = "";
    CHECK(!pipe(in) && !pipe(out));
    CHECK(dup2(in[0], STDIN_FILENO) >= 0 && dup2(out[1], STDOUT_FILENO) >= 0);
    commands = in[1];
    replies = out[0];
    CHECK(fcntl(replies, F_SETFL, O_NONBLOCK) >= 0 && wire_open(err));
    // Leave the screen alone, whatever the environment says. SDL polls every millisecond under the
    // dummy driver, so set REND_TEST_VIDEO=cocoa to measure a real wait. Its window stays hidden.
    const char *video = getenv("REND_TEST_VIDEO");
    SDL_SetHintWithPriority(SDL_HINT_VIDEO_DRIVER, video ? video : "dummy", SDL_HINT_OVERRIDE);
    SDL_SetHint(SDL_HINT_MAC_BACKGROUND_APP, "1");
    CHECK(SDL_Init(SDL_INIT_VIDEO));
    host.window = SDL_CreateWindow("native-loading", STAGE_W, STAGE_H, SDL_WINDOW_HIDDEN);
    CHECK(host.window && wire_watch(err));
}

static char directory[] = "/tmp/native-loading.XXXXXX";
static const char names[] = "abcef512"; // d is missing.

static void name_module(char *path, size_t size, char game) {
    char name[17] = "";
    memset(name, game, 16);
    snprintf(path, size, "%s/%s%s", directory, name, MODULE_SUFFIX);
}

static void copy_module(const char *from, char game) {
    char path[128], buffer[65536];
    name_module(path, sizeof path, game);
    FILE *in = fopen(from, "rb"), *out = fopen(path, "wb");
    CHECK(in && out);
    size_t got;
    do {
        got = fread(buffer, 1, sizeof buffer, in);
        CHECK(fwrite(buffer, 1, got, out) == got);
    } while (got == sizeof buffer);
    CHECK(!ferror(in) && !fclose(in) && !fclose(out));
}

static void clean(void) {
    char path[128];
    for (const char *c = names; *c; c++) {
        name_module(path, sizeof path, *c);
        unlink(path);
    }
    rmdir(directory);
}

int main(int argc, char **argv) {
    if (argc < 2) return fprintf(stderr, "usage: native-loading SLOW [GAME]\n"), 2;
    alarm(90); // A missed wake leaves the host asleep for good.
    CHECK(mkdtemp(directory));
    for (const char *c = "abcf5"; *c; c++) copy_module(argv[1], *c);
    copy_module(__FILE__, 'e'); // Not a library.
    if (argc > 2) copy_module(argv[2], '1'), copy_module(argv[2], '2');
    CHECK(!chdir(directory));

    // A module that never finishes opening must not keep the process alive. This ends in _Exit(0).
    pid_t child = fork();
    if (!child) {
        setup();
        load(1, 'a');
        await();
        start_load(2, '5');
        host.quit = true;
        abandon_load(&host);
        _Exit(1);
    }
    CHECK(child > 0 && !atexit(clean));

    setup();
    test_swap();
    test_same_module();
    test_rollback();
    test_paused();
    test_idle();
    test_lines();
    test_ticks();
    test_quit();
    if (argc > 2) test_real();
    test_close();

    int status = -1;
    Uint64 start = SDL_GetTicksNS();
    while (waitpid(child, &status, WNOHANG) == 0) {
        CHECK(SDL_GetTicksNS() - start < SDL_SECONDS_TO_NS(10));
        SDL_Delay(5);
    }
    CHECK(WIFEXITED(status) && WEXITSTATUS(status) == 0);
    fprintf(stderr, "ok: %u checks\n", checks);
    return 0;
}
#endif
