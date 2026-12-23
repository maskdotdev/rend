// Checks the inputs in the desktop host's unsolicited receipts, using the host's own loop and SDL events.
// The game and the renderer are fakes and the dummy video driver opens no window.
// Build and run with tests/native-trail.sh.
#define _GNU_SOURCE
#include <fcntl.h>
#include <unistd.h>
#include "stage.h"
#define SDL_GL_SwapWindow(window) ((void)(window), true)
#define main rend_host_main
#include "../platform/desktop/main.c"
#undef main

enum { TICK = 1, HELD = 4, NEXT = 9, TALL = 11, KEY_B = 'B' }; // Checkpoint words, and a shortcut.
static Host host = {.frame = frames[0], .next = frames[1], .paused = true};
static uint32_t schema = DYNAMIC_SCHEMA;
static bool broken; // Drawing fails.
static int replies;
static char line[4096];
static unsigned checks;

#define CHECK(ok) do { checks++; if (!(ok)) { \
    fprintf(stderr, "native-trail.c:%d: %s\n  receipt: %s\n  host error: \"%s\"\n", __LINE__, #ok, line, host.error); \
    exit(1); } } while (0)

bool game_frame(Game *game, const uint32_t *in, uint32_t *output, char *err) {
    static uint32_t made[REND_WORDS];
    const uint32_t packet[12] = {0, 4096, 4096, 10, 10, 0, 0, 0, 0, 0xff, 0, 0};
    (void)game;
    memset(made, 0, sizeof made);
    if (in[2] != OP_NEW_GAME) memcpy(made, in + HEADER, REND_STATE * sizeof *made);
    made[0] = schema;
    made[NEXT] = 1;
    made[TICK] += in[1];
    switch (in[2]) {
    case OP_DOWN: made[HELD] = 1; made[HELD_POINTER] = in[5]; break;
    case OP_UP: case OP_CANCEL: made[HELD] = made[HELD_POINTER] = 0; break;
    case OP_HELP: made[PAUSE_REQUEST] = 1; break;
    case OP_STAGE: made[TALL] = in[3] < in[4]; break;
    default: break;
    }
    if (schema == DYNAMIC_SCHEMA) {
        made[STAGE_W_WORD] = made[TALL] ? TALL_W : STAGE_W;
        made[STAGE_H_WORD] = made[TALL] ? TALL_H : STAGE_H;
    }
    made[32] = 1;
    memcpy(made + 40, packet, sizeof packet);
    return accept_frame(1, in, made, output, err);
}
void *game_open(const char *path, char *err) { (void)path, (void)err; return NULL; }
Game *game_activate(void *library, char *err) { (void)library, (void)err; return NULL; }
void game_destroy(Game *game) { (void)game; }

Renderer *renderer_create(char *err) { (void)err; return NULL; }
bool renderer_prepare(Renderer *r, const Assets *assets, char *err) { (void)r, (void)assets, (void)err; return true; }
void renderer_preview(Renderer *r) { (void)r; }
void renderer_commit(Renderer *r) { (void)r; }
void renderer_abort(Renderer *r) { (void)r; }
void renderer_destroy(Renderer *r) { (void)r; }
bool renderer_draw(Renderer *r, const uint32_t *frame, int width, int height, const char *png, char *err) {
    (void)r, (void)frame, (void)width, (void)height, (void)png;
    if (broken) snprintf(err, REND_ERROR, "no screen");
    return !broken;
}

// Whether the host sent anything, which is then in `line`.
static bool sent(void) {
    ssize_t got = read(replies, line, sizeof line - 1);
    line[got > 0 ? got : 0] = '\0';
    return got > 0;
}

// The one receipt now waiting has this input, or none if it is null.
static bool reports(const char *input) {
    char want[128];
    if (!sent() || strchr(line, '\n') != line + strlen(line) - 1) return false;
    if (!input) return !strstr(line, "\"input\"");
    snprintf(want, sizeof want, "],\"input\":[%s],\"hash\":", input);
    return strstr(line, "{\"type\":\"frame\",\"id\":0,") == line && strstr(line, want);
}

// The receipt as it was before inputs were added, built here from the frame on screen.
static bool sent_unchanged(uint32_t id) {
    char want[sizeof line];
    int used = snprintf(want, sizeof want, "{\"type\":\"frame\",\"id\":%u,\"revision\":\"%s\",\"paused\":%s,\"state\":[",
                        id, host.revision, host.paused ? "true" : "false");
    for (unsigned i = 0; i < REND_STATE; i++)
        used += snprintf(want + used, sizeof want - (size_t)used, i ? ",%u" : "%u", host.frame[i]);
    snprintf(want + used, sizeof want - (size_t)used, "],\"hash\":%u,\"draws\":1,\"activated\":%u,\"command\":%u}\n",
             frame_hash(host.frame), host.activated, host.command);
    return sent() && !strcmp(line, want);
}

static void boot(uint32_t version) {
    char err[REND_ERROR] = "";
    schema = version;
    host.game = (Game *)&host; // Never looked into.
    host.paused = true;
    CHECK(evaluate(&host, host.game, NULL, (Request){.expected = ANY_TICK}, true, err));
    adopt(&host, &(Turn){.paused = true});
    memcpy(host.revision, "0123456789abcdef", WIRE_TOKEN);
    SDL_PumpEvents();
    SDL_FlushEvents(SDL_EVENT_FIRST, SDL_EVENT_LAST);
}

static void push(SDL_Event event) {
    // SDL ends a poll pass at the sentinel, even if a new event has arrived.
    SDL_FlushEvent(SDL_EVENT_POLL_SENTINEL);
    CHECK(SDL_PushEvent(&event));
}
static void key(SDL_Keycode code) { push((SDL_Event){.key = {.type = SDL_EVENT_KEY_DOWN, .key = code, .down = true}}); }
static void mouse(bool down, float x, float y) {
    Uint32 type = down ? SDL_EVENT_MOUSE_BUTTON_DOWN : SDL_EVENT_MOUSE_BUTTON_UP;
    push((SDL_Event){.button = {.type = type, .button = SDL_BUTTON_LEFT, .down = down, .x = x, .y = y}});
}
static void type(SDL_Keycode code) {
    key(code);
    cycle(&host);
}

static void test_inputs(void) {
    // Two events in the queue are still two receipts.
    mouse(true, 480.5f, 270.5f);
    mouse(false, -5, 270);
    cycle(&host);
    CHECK(reports("0,1,480,270,1,1"));
    cycle(&host);
    CHECK(reports("0,2,4294967295,4294967295,1,1")); // Released off the stage.

    mouse(true, 1.5f, 2.5f);
    cycle(&host);
    CHECK(reports("0,1,1,2,1,1"));
    push((SDL_Event){.window = {.type = SDL_EVENT_WINDOW_FOCUS_LOST}});
    cycle(&host);
    CHECK(reports("0,3,4294967295,4294967295,1,1"));

    type(SDLK_B);
    CHECK(reports("0,10,66,0,0,1"));
    type(SDLK_PERIOD);
    CHECK(reports("1,0,0,0,0,1") && host.frame[TICK] == 1);
    type(SDLK_SPACE);
    CHECK(reports("0,0,0,0,0,0") && !host.paused);
    type(SDLK_SPACE);
    CHECK(reports("0,0,0,0,0,1") && host.paused);
    type(SDLK_H); // The game answers with a pause request, which only the receipt's own mode shows.
    CHECK(reports("0,5,0,0,0,1") && strstr(line, "\"paused\":false") && !host.paused);
    type(SDLK_H);
    CHECK(reports("0,5,0,0,0,0") && strstr(line, "\"paused\":true") && host.paused);

    CHECK(SDL_SetWindowSize(host.window, TALL_W, TALL_H));
    SDL_FlushEvent(SDL_EVENT_POLL_SENTINEL);
    cycle(&host);
    CHECK(reports("0,9,390,844,0,1"));
    type(SDLK_R);
    CHECK(reports("0,4,0,0,0,1"));
    cycle(&host); // The new game was wide.
    CHECK(reports("0,9,390,844,0,1"));
}

static void test_ticks(void) {
    type(SDLK_SPACE);
    CHECK(reports("0,0,0,0,0,0"));
    uint32_t tick = host.frame[TICK];
    host.clock = SDL_GetTicksNS() - 3 * TICK_NS;
    advance_clock(&host);
    CHECK(host.frame[TICK] >= tick + 3 && !host.notify && !sent());

    // Due ticks run before an input and are not part of it.
    tick = host.frame[TICK];
    host.clock = SDL_GetTicksNS() - 3 * TICK_NS;
    type(SDLK_B);
    CHECK(reports("0,10,66,0,0,0") && host.frame[TICK] >= tick + 3);
}

// Leaves the game running and tall.
static void test_background(void) {
    host.background = true;
    type(SDLK_R); // Wide, so a resize is due as well.
    cycle(&host);
    CHECK(!sent() && host.notify && host.fit == FIT_DUE);
    host.background = false;
    host.clock = SDL_GetTicksNS() - 3 * TICK_NS;
    cycle(&host);
    CHECK(reports("0,4,0,0,0,0") && host.frame[TICK] == 0);
    cycle(&host);
    CHECK(reports("0,9,390,844,0,0") && host.frame[TICK] >= 3);
}

// An input that was accepted but never reported leaves a hole that the next receipt must not hide.
static void test_gap(void) {
    broken = true;
    type(SDLK_B);
    CHECK(!sent() && host.gap);
    broken = false;
    type(SDLK_B);
    CHECK(reports(NULL) && !host.gap);
    type(SDLK_B);
    CHECK(reports("0,10,66,0,0,0"));
}

static void test_unchanged(void) {
    char err[REND_ERROR] = "";
    Command call = {.kind = COMMAND_CALL, .id = 9, .call = {.op = OP_KEY, .x = KEY_B, .expected = ANY_TICK, .paused = 1}};
    execute(&host, &call, NULL, err);
    CHECK(sent_unchanged(9));

    boot(FIXED_SCHEMA);
    type(SDLK_A); // Two requests, one receipt.
    CHECK(sent_unchanged(0));
    type(SDLK_PERIOD);
    CHECK(sent_unchanged(0));
    mouse(true, 195, 422);
    cycle(&host);
    CHECK(sent_unchanged(0) && host.frame[HELD_POINTER] == MOUSE);
}

int main(void) {
    int output[2];
    alarm(30); // A host that waits for commands here would sleep for good.
    CHECK(!pipe(output) && dup2(output[1], STDOUT_FILENO) >= 0);
    replies = output[0];
    CHECK(fcntl(replies, F_SETFL, O_NONBLOCK) >= 0);
    SDL_SetHintWithPriority(SDL_HINT_VIDEO_DRIVER, "dummy", SDL_HINT_OVERRIDE);
    CHECK(SDL_Init(SDL_INIT_VIDEO));
    host.window = SDL_CreateWindow("native-trail", STAGE_W, STAGE_H, SDL_WINDOW_RESIZABLE);
    CHECK(host.window);

    boot(DYNAMIC_SCHEMA);
    test_inputs();
    test_ticks();
    test_background();
    test_gap();
    test_unchanged();
    CHECK(!host.quit);

    SDL_DestroyWindow(host.window);
    SDL_Quit();
    fprintf(stderr, "ok: %u checks\n", checks);
    return 0;
}
