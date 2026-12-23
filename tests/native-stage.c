// Checks how the desktop host treats a game that sizes its own stage: frame validation, the window's
// shape, pointer mapping, keys, operations and the title. It runs the host's own loop over real pipes.
// Drawing is a stub and the dummy video driver opens no window. tests/native-stage-gl.c checks pixels.
// Build and run both with tests/native-stage.sh [GAME].
#define _GNU_SOURCE
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>

#ifdef STAND_IN
// Not a game. The first letter of its file name picks what it does: a and b play, c refuses to change
// its stage, and d has a fixed stage but takes any operation. Help asks for a pause, a key becomes a
// command, and a new game goes back to the wide stage. Checkpoints can carry a pending command, a
// word it refuses and an activation that every render repeats.
#include <dlfcn.h>
enum { HELD = 4, POINTER = 5, NEXT = 9, SUSPEND = 10, TALL = 11, DATA = 12, PENDING = 15, REFUSED, ACTS }; // DATA takes 3 words.
static char letter;

__attribute__((constructor)) static void read_name(void) {
    Dl_info info;
    if (dladdr(&letter, &info)) letter = strrchr(info.dli_fname, '/')[1];
}

int32_t blood_thread_enter(void) { return 0; }
void blood_thread_leave(void) {}
int32_t blood_last_trap_code(void) { return 0; }
const char *blood_last_trap_msg(void) { return ""; }

uint32_t rend_frame(const uint32_t *in, size_t in_len, uint32_t *out, size_t out_len) {
    if (in_len != 40 || out_len != 12328 || in[0] != 2) return 2;
    uint32_t schema = letter == 'd' ? 1 : 3, op = in[2], x = in[3], y = in[4], pointer = in[5];
    if (in[8] && in[8] != schema) return 3;
    if (in[8 + REFUSED]) return 4;
    memset(out, 0, 64 * sizeof *out);
    if (op != 4) memcpy(out, in + 8, 32 * sizeof *out);
    out[0] = schema;
    out[33] = out[ACTS];
    out[34] = out[PENDING];
    out[1] += in[1];
    if (schema == 1) out[NEXT] = 1;
    switch (op) {
    case 1: out[HELD] = 1; out[POINTER] = pointer; break;
    case 2: out[33] = out[HELD]; out[HELD] = out[POINTER] = 0; break;
    case 3: out[HELD] = out[POINTER] = 0; break;
    case 5: out[35] = 1; break;
    case 6: case 7: out[SUSPEND] = op == 6; break;
    case 8: out[DATA] = x; out[DATA + 1] = y; out[DATA + 2] = pointer; break;
    case 9:
        if (letter == 'c' || y == 0) return 6;
        out[TALL] = x < y;
        out[HELD] = out[POINTER] = 0;
        break;
    case 10: out[34] = 300 + x; break;
    default: break;
    }
    uint32_t width = out[TALL] ? 390 : 960, height = out[TALL] ? 844 : 540;
    if (schema == 3) out[36] = width, out[37] = height;
    // The whole stage in red, and its last logical pixels in green.
    const uint32_t packets[24] = {
        0, 4096, 4096, width, height, 0, 0, 0, 0, 0xff0000ff, 0, 0,
        0, 4096 + width - 40, 4096 + height - 40, 40, 40, 0, 0, 0, 0, 0x00ff00ff, 0, 0,
    };
    out[32] = 2;
    memcpy(out + 40, packets, sizeof packets);
    return 1;
}
#else
#include <fcntl.h>
#include <unistd.h>
#include <SDL3/SDL.h>
#include "stage.h"
static bool logged_frame(Game *game, const uint32_t *input, uint32_t *output, char *err);
#define SDL_GL_SwapWindow(window) ((void)(window), true)
#define game_frame logged_frame
#define main rend_host_main
#include "../platform/desktop/main.c"
#undef main
#undef game_frame

enum { TICK = 1, TALL = 11, DATA = 12, PENDING = 15, REFUSED, ACTS }; // The stand-in's own words.
static Host host;
static int commands, replies;
static char sent[1024], reply[4096], receipt[4096]; // receipt is the last reply with id 0.
static unsigned checks, draws, receipts;
static bool broken;      // Drawing fails.
static SDL_Keycode late; // Pressed during the next draw, after the host last looked for events.
static void key(SDL_Keycode code, SDL_Keymod mod, bool repeat);

#define CHECK(ok) do { checks++; if (!(ok)) { \
    fprintf(stderr, "native-stage.c:%d: %s\n  sent: \"%s\"\n  reply: %s\n  host error: \"%s\"\n", \
            __LINE__, #ok, sent, reply, host.error); exit(1); } } while (0)

// Lets the host finish its work, then expects exactly these requests since the last look. Every
// accepted device input is one receipt.
#define SENT(expected, inputs) do { settle(); CHECK(!strcmp(sent, expected)); CHECK(receipts == (inputs)); \
    sent[0] = '\0'; receipts = 0; } while (0)
#define STAGE(w, h) do { SDL_Point stage = frame_stage(host.frame); CHECK(stage.x == (w) && stage.y == (h)); } while (0)

Renderer *renderer_create(char *err) { (void)err; return NULL; }
bool renderer_prepare(Renderer *r, const Assets *assets, char *err) { (void)r, (void)assets, (void)err; return true; }
void renderer_preview(Renderer *r) { (void)r; }
void renderer_commit(Renderer *r) { (void)r; }
void renderer_abort(Renderer *r) { (void)r; }
void renderer_destroy(Renderer *r) { (void)r; }
bool renderer_draw(Renderer *r, const uint32_t *frame, int width, int height, const char *png, char *err) {
    (void)r, (void)frame, (void)width, (void)height, (void)png;
    draws++;
    if (late) key(late, SDL_KMOD_NONE, false);
    late = 0;
    if (broken) snprintf(err, REND_ERROR, "no screen");
    return !broken;
}

static bool logged_frame(Game *game, const uint32_t *in, uint32_t *output, char *err) {
    static const char *names[] = {"draw", "down", "up", "cancel", "new", "help", "suspend", "resume", "data", "stage", "key"};
    size_t used = strlen(sent);
    char *end = sent + used;
    size_t room = sizeof sent - used;
    const char *gap = used ? " " : "";
    if (in[1]) snprintf(end, room, "%sstep %u", gap, in[1]);
    else if (in[3] == OFFSTAGE) snprintf(end, room, "%s%s off #%u", gap, names[in[2]], in[5]);
    else if (in[3] | in[4] | in[5]) snprintf(end, room, "%s%s %u,%u #%u", gap, names[in[2]], in[3], in[4], in[5]);
    else snprintf(end, room, "%s%s", gap, names[in[2]]);
    return game_frame(game, in, output, err);
}

// Runs the host until it answers a command. Device receipts on the way are counted.
static void await(void) {
    for (;;) {
        cycle(&host);
        CHECK(!host.quit);
        ssize_t got = read(replies, reply, sizeof reply - 1);
        if (got <= 0) continue;
        reply[got] = '\0';
        if (!strstr(reply, "\"type\":\"frame\",\"id\":0,")) return; // An unreadable id is rejected as 0.
        memcpy(receipt, reply, sizeof receipt);
        receipts++;
    }
}

static void call(uint32_t op, uint32_t x, uint32_t y, uint32_t pointer) {
    CHECK(dprintf(commands, "CALL 9 0 %u %u %u %u 4294967295 2 0\n", op, x, y, pointer) > 0);
    await();
}

// The host reads a command only once its events are handled, so this render comes last.
static void settle(void) {
    call(OP_RENDER, 0, 0, 0);
    size_t length = strlen(sent);
    CHECK(length >= 4 && !strcmp(sent + length - 4, "draw"));
    sent[length == 4 ? 0 : length - 5] = '\0';
}

static void load(char game, char revision) {
    char name[17] = "", version[17] = "";
    memset(name, game, 16);
    memset(version, revision, 16);
    const char *none = "0000000000000000";
    CHECK(dprintf(commands, "LOAD 7 %s %s %s %s %s %s 1 1 1 0\n", version, name, none, none, none, none) > 0);
    await();
    CHECK(strstr(reply, "\"type\":\"frame\",\"id\":7,") && !strcmp(host.revision, version));
}

static void rejected(const char *reason) { CHECK(strstr(reply, "\"type\":\"rejected\"") && strstr(reply, reason)); }

static void command(const char *line) {
    CHECK(dprintf(commands, "%s\n", line) > 0);
    await();
}

static void hold(bool held) {
    command(held ? "HOLD 8 1" : "HOLD 8 0");
    CHECK(strstr(reply, "\"type\":\"frame\",\"id\":8,") && strstr(reply, "\"activated\":0,") && host.held == held);
}

static void restore_state(char revision, bool paused, const uint32_t *state) {
    char line[512], version[17] = "";
    memset(version, revision, 16);
    int used = snprintf(line, sizeof line, "RESTORE 6 %s %d", version, paused);
    for (unsigned i = 0; i < REND_STATE; i++)
        used += snprintf(line + used, sizeof line - (size_t)used, " %u", state[i]);
    command(line);
}

static void push(SDL_Event event) { CHECK(SDL_PushEvent(&event)); }

static void key(SDL_Keycode code, SDL_Keymod mod, bool repeat) {
    push((SDL_Event){.key = {.type = SDL_EVENT_KEY_DOWN, .key = code, .mod = mod, .down = true, .repeat = repeat}});
}

static void mouse(bool down, float x, float y) {
    Uint32 type = down ? SDL_EVENT_MOUSE_BUTTON_DOWN : SDL_EVENT_MOUSE_BUTTON_UP;
    push((SDL_Event){.button = {.type = type, .button = SDL_BUTTON_LEFT, .down = down, .x = x, .y = y}});
}

static void click(float x, float y) {
    mouse(true, x, y);
    mouse(false, x, y);
}

static void pad(Uint8 button) {
    push((SDL_Event){.gbutton = {.type = SDL_EVENT_GAMEPAD_BUTTON_DOWN, .button = button, .down = true}});
}

static void resize(int width, int height) { CHECK(SDL_SetWindowSize(host.window, width, height)); }

// Validation

static uint32_t in[REND_INPUT], frame[REND_WORDS], accepted[REND_WORDS];

static bool accepts(void) {
    char err[REND_ERROR] = "";
    memset(accepted, 0xee, sizeof accepted);
    bool ok = accept_frame(1, in, frame, accepted, err);
    CHECK(ok ? !memcmp(accepted, frame, 52 * sizeof *frame) : err[0] && accepted[0] == 0xeeeeeeee);
    return ok;
}

static void limits(uint32_t word, uint32_t low, uint32_t high) {
    uint32_t saved = frame[word];
    const struct { uint32_t value; bool ok; } cases[] = {
        {low, true}, {high, true}, {low - 1, false}, {high + 1, false}, {UINT32_MAX, false}};
    for (size_t i = 0; i < SDL_arraysize(cases); i++) {
        frame[word] = cases[i].value;
        CHECK(accepts() == cases[i].ok);
    }
    frame[word] = saved;
}

static void test_validation(void) {
    const uint32_t packet[12] = {0, 4096, 4096, 390, 844, 0, 0, 0, 0, 0xffffffff, 0, 0};
    memcpy(frame + 40, packet, sizeof packet);
    in[0] = ABI;
    frame[0] = DYNAMIC_SCHEMA;
    frame[32] = 1;
    frame[STAGE_W_WORD] = TALL_W;
    frame[STAGE_H_WORD] = TALL_H;
    CHECK(accepts());
    limits(STAGE_W_WORD, 1, STAGE_MAX);
    limits(STAGE_H_WORD, 1, STAGE_MAX);
    limits(SUSPENDED, 0, 1);
    limits(COMMAND, 0, 65535);
    limits(PAUSE_REQUEST, 0, 1);
    limits(38, 0, 0);
    limits(39, 0, 0);
    frame[32] = 0;
    CHECK(!accepts());
    frame[32] = 1025;
    CHECK(!accepts());
    frame[32] = 1;
    for (uint32_t i = 1; i < REND_STATE; i++) {
        if (i == SUSPENDED) continue;
        frame[i] = UINT32_MAX; // Belongs to the game.
        CHECK(accepts());
    }

    memcpy(in + HEADER, frame, REND_STATE * sizeof *in);
    CHECK(accepts());
    frame[20] = 0;
    CHECK(!accepts()); // A plain render may not change the state.
    in[1] = 1;
    CHECK(accepts());
    in[HEADER] = FIXED_SCHEMA;
    CHECK(!accepts()); // Nothing may change the schema.
    memset(in + HEADER, 0, REND_STATE * sizeof *in);
    frame[0] = 2;
    CHECK(!accepts());

    memset(frame, 0, REND_STATE * sizeof *frame);
    frame[0] = frame[9] = 1;
    CHECK(!accepts()); // A fixed stage has no size of its own.
    frame[STAGE_W_WORD] = frame[STAGE_H_WORD] = 0;
    CHECK(accepts());
    limits(COMMAND, 0, 2);
    in[HEADER] = DYNAMIC_SCHEMA;
    CHECK(!accepts());
}

static void test_viewport(void) {
    static const struct { SDL_Point stage; int width, height; SDL_Rect want; } fits[] = {
        {{960, 540}, 1920, 1080, {0, 0, 1920, 1080}}, {{390, 844}, 780, 1688, {0, 0, 780, 1688}},
        {{390, 844}, 1920, 1080, {710, 0, 499, 1080}}, {{960, 540}, 390, 844, {0, 312, 390, 219}},
        {{390, 844}, 390, 1000, {0, 78, 390, 844}},    {{1, 4096}, 10, 10, {4, 0, 1, 10}},
        {{4096, 1}, 16384, 16384, {0, 8190, 16384, 4}},
    };
    for (size_t i = 0; i < SDL_arraysize(fits); i++) {
        SDL_Rect view = stage_viewport(fits[i].stage, fits[i].width, fits[i].height);
        CHECK(SDL_RectsEqual(&view, &fits[i].want));
    }
}

// The host

static void begin(void) {
    if (host.game) game_destroy(host.game);
    memset(frames, 0, sizeof frames);
    host = (Host){.window = host.window, .frame = frames[0], .next = frames[1], .paused = true};
    SDL_PumpEvents();
    SDL_FlushEvents(SDL_EVENT_FIRST, SDL_EVENT_LAST);
    sent[0] = '\0';
    receipts = 0;
}

static void test_first_load(void) {
    resize(390, 844);
    begin();
    command("HOLD 8 1");
    rejected("no revision is loaded");
    CHECK(!host.held);
    load('a', '1');
    STAGE(STAGE_W, STAGE_H); // The load reports the game's own first frame.
    CHECK(!receipts && !strcmp(sent, "draw"));
    SENT("draw stage 390,844 #0", 1);
    STAGE(TALL_W, TALL_H);
    CHECK(host.paused && !strcmp(host.title, "Fractara | Rend | 1111111111111111 | Paused"));
    CHECK(!strcmp(SDL_GetWindowTitle(host.window), host.title));
    int width, height;
    CHECK(SDL_GetWindowMinimumSize(host.window, &width, &height) && width == 195 && height == 270);

    resize(960, 540);
    begin();
    load('a', '1');
    SENT("draw", 0); // Already the right shape.
}

static void test_resize(void) {
    unsigned drawn = draws;
    resize(1200, 700);
    cycle(&host);
    CHECK(draws == drawn + 1); // The same frame again, for the new size.
    SENT("", 0);
    resize(600, 600); // Not taller than wide.
    SENT("", 0);
    resize(400, 900);
    SENT("stage 390,844 #0", 1);
    STAGE(TALL_W, TALL_H);
    resize(700, 1000);
    SENT("", 0);

    // The game drops a press when its stage changes, so the release has nothing to end.
    mouse(true, 350.5f, 500.5f);
    settle();
    CHECK(host.frame[HELD_POINTER] == MOUSE);
    resize(960, 540);
    settle();
    CHECK(!host.frame[HELD_POINTER]);
    mouse(false, 350.5f, 500.5f);
    SENT("down 195,422 #1 stage 960,540 #0", 2);
    STAGE(STAGE_W, STAGE_H);
}

static void test_pointer(void) {
    resize(390, 844);
    settle();
    sent[0] = '\0', receipts = 0;
    click(0.5f, 0.5f);
    click(389.5f, 843.5f);
    SENT("down 0,0 #1 up 0,0 #1 down 389,843 #1 up 389,843 #1", 4);

    // A stage asked for by a command stays, in whatever window, until the window changes.
    resize(1920, 1080);
    SENT("stage 960,540 #0", 1);
    call(OP_STAGE, TALL_W, TALL_H, 0);
    STAGE(TALL_W, TALL_H);
    click(710.5f, 0.5f);
    click(1208.5f, 1079.5f);
    click(709.5f, 500);
    click(1209.5f, 500);
    SENT("stage 390,844 #0 down 0,0 #1 up 0,0 #1 down 389,843 #1 up 389,843 #1", 4);
}

static void test_reload(void) {
    load('b', '2'); // In the state that test_pointer left.
    STAGE(TALL_W, TALL_H);
    SENT("draw", 0);
    load('b', '3');
    SENT("draw", 0);
}

static void test_new_game(void) {
    key(SDLK_R, SDL_KMOD_NONE, false); // Wide again, which suits this window.
    SENT("new", 1);
    STAGE(STAGE_W, STAGE_H);
    resize(390, 844);
    SENT("stage 390,844 #0", 1);
    key(SDLK_R, SDL_KMOD_NONE, false);
    SENT("new stage 390,844 #0", 2);
    STAGE(TALL_W, TALL_H);
}

// Runs the host until its mode changes. Reads every receipt, so that none is mistaken for an answer.
static void until(bool paused) {
    while (host.paused != paused) {
        cycle(&host);
        while (read(replies, reply, sizeof reply - 1) > 0) {}
    }
}

static void test_keys(void) {
    static const struct { SDL_Keycode code; uint32_t sent; } keys[] = {
        {SDLK_A, 'A'}, {SDLK_B, 'B'}, {SDLK_C, 'C'}, {SDLK_I, 'I'}, {SDLK_P, 'P'}, {SDLK_T, 'T'},
        {SDLK_1, '1'}, {SDLK_2, '2'}, {SDLK_ESCAPE, 27}, {SDLK_RETURN, 13}, {SDLK_KP_ENTER, 13}};
    for (size_t i = 0; i < SDL_arraysize(keys); i++) {
        char want[32], command[32];
        key(keys[i].code, SDL_KMOD_NONE, false);
        key(keys[i].code, SDL_KMOD_NONE, true);
        key(keys[i].code, SDL_KMOD_LCTRL, false);
        key(keys[i].code, SDL_KMOD_LGUI, false);
        snprintf(want, sizeof want, "key %u,0 #0", keys[i].sent);
        snprintf(command, sizeof command, "\"command\":%u}", 300 + keys[i].sent);
        SENT(want, 1);
        CHECK(strstr(receipt, command) && strstr(receipt, "\"id\":0,"));
    }
    const SDL_Keycode unbound[] = {SDLK_D, SDLK_LEFT, SDLK_RIGHT, SDLK_3, SDLK_TAB};
    for (size_t i = 0; i < SDL_arraysize(unbound); i++) key(unbound[i], SDL_KMOD_NONE, false);
    pad(SDL_GAMEPAD_BUTTON_SOUTH);
    pad(SDL_GAMEPAD_BUTTON_EAST);
    SENT("", 0);

    key(SDLK_PERIOD, SDL_KMOD_NONE, false);
    SENT("step 1", 1);
    key(SDLK_H, SDL_KMOD_NONE, false); // The stand-in answers with a pause request.
    until(false);
    key(SDLK_H, SDL_KMOD_NONE, false);
    until(true);
    STAGE(TALL_W, TALL_H);
    settle();
    CHECK(strstr(sent, "help draw"));
    pad(SDL_GAMEPAD_BUTTON_START);
    until(false);
    key(SDLK_SPACE, SDL_KMOD_NONE, false);
    until(true);
    settle();
    sent[0] = '\0', receipts = 0;
}

static void test_operations(void) {
    call(8, 5, UINT32_MAX, UINT32_MAX);
    CHECK(strstr(reply, "\"type\":\"frame\""));
    CHECK(host.frame[DATA] == 5 && host.frame[DATA + 1] == UINT32_MAX && host.frame[DATA + 2] == UINT32_MAX);
    call(OP_KEY, 'B', 0, 0);
    CHECK(strstr(reply, "\"command\":366}"));
    call(11, 0, 0, 0);
    rejected("CALL field 3 is not an integer from 0 to 10");
    sent[0] = '\0';
}

// A game that refuses its new shape is asked once, and again when its code changes.
static void test_refusal(void) {
    resize(960, 540);
    settle();
    load('c', '4');
    settle();
    sent[0] = '\0', receipts = 0;
    resize(390, 844);
    SENT("stage 390,844 #0", 0);
    CHECK(strstr(host.error, "invalid request (operation 9"));
    STAGE(STAGE_W, STAGE_H);
    SENT("", 0);
    load('b', '5');
    SENT("draw stage 390,844 #0", 1);
    CHECK(!host.error[0]);
    STAGE(TALL_W, TALL_H);
}

// STATE8 is eight zero words of a RESTORE line.
#define STATE8 " 0 0 0 0 0 0 0 0"
static void test_private_lines(void) {
    static const struct { const char *line, *reason; } bad[] = {
        {"hold 5 1", "unknown command"},
        {"HOLD 0 1", "HOLD needs a positive 32-bit id"},
        {"HOLD 5", "HOLD needs 3 fields separated by single spaces, got 2"},
        {"HOLD 5 1 1", "HOLD needs 3 fields"},
        {"HOLD 5  1", "HOLD needs 3 fields"},
        {"HOLD 5 2", "HOLD field 2 is not an integer from 0 to 1"},
        {"HOLD 5 true", "HOLD field 2"},
        {"RESTORE 5 5555555555555555 1" STATE8 STATE8 STATE8, "RESTORE needs 36 fields separated by single spaces, got 28"},
        {"RESTORE 5 5555555555555555 1" STATE8 STATE8 STATE8 STATE8 " 0", "RESTORE needs 36 fields"},
        {"RESTORE 5 555555555555555X 1" STATE8 STATE8 STATE8 STATE8, "RESTORE field 2 is not 16 lowercase hex"},
        {"RESTORE 5 5555555555555555 2" STATE8 STATE8 STATE8 STATE8, "RESTORE field 3 is not an integer from 0 to 1"},
        {"RESTORE 5 5555555555555555 1 -1 0 0 0 0 0 0 0" STATE8 STATE8 STATE8, "RESTORE field 4"},
        {"RESTORE 5 5555555555555555 1" STATE8 STATE8 STATE8 " 0 0 0 0 0 0 0 4294967296", "RESTORE field 35"},
    };
    uint32_t hash = frame_hash(host.frame);
    for (size_t i = 0; i < SDL_arraysize(bad); i++) {
        command(bad[i].line);
        rejected(bad[i].reason);
        CHECK(!host.held && frame_hash(host.frame) == hash);
    }
}

// Starts and ends paused, on the wide stage of a game that plays.
static void test_hold(void) {
    call(OP_DOWN, 10, 10, 7);
    call(OP_UP, 10, 10, 7);
    CHECK(strstr(reply, "\"activated\":1,"));
    uint32_t state[REND_STATE];
    memcpy(state, host.frame, sizeof state);
    hold(true); // The redraw does not repeat the activation.
    hold(true);
    CHECK(!memcmp(host.frame, state, sizeof state) && host.paused);
    settle();
    sent[0] = '\0', receipts = 0;

    // Devices and the window's shape wait, commands do not.
    key(SDLK_B, SDL_KMOD_NONE, false);
    key(SDLK_R, SDL_KMOD_NONE, false);
    key(SDLK_SPACE, SDL_KMOD_NONE, false);
    key(SDLK_PERIOD, SDL_KMOD_NONE, false);
    pad(SDL_GAMEPAD_BUTTON_START);
    click(100, 100);
    resize(960, 540);
    SENT("", 0);
    STAGE(TALL_W, TALL_H);
    CHECK(host.paused && !memcmp(host.frame, state, sizeof state));
    call(OP_KEY, 'B', 0, 0);
    CHECK(strstr(reply, "\"command\":366}"));
    load('a', '7');
    CHECK(host.held);
    sent[0] = '\0';

    late = SDLK_B; // Still part of the hold.
    hold(false);
    CHECK(!late);
    STAGE(TALL_W, TALL_H);
    SENT("draw stage 960,540 #0", 1);
    hold(false);
    SENT("draw", 0);

    // The clock stops although the game is not paused, and that time never counts.
    hold(true);
    command("CALL 9 3 0 0 0 0 4294967295 0 0");
    uint32_t tick = host.frame[TICK];
    CHECK(!host.paused && tick == state[TICK] + 3);
    SDL_Delay(50);
    settle();
    CHECK(host.frame[TICK] == tick);
    Uint64 released = SDL_GetTicksNS();
    hold(false);
    CHECK(!host.paused && host.frame[TICK] == tick && host.clock >= released);
    while (host.frame[TICK] == tick) cycle(&host); // It runs again.
    command("CALL 9 0 0 0 0 0 4294967295 1 0");
    CHECK(host.paused);
    sent[0] = '\0', receipts = 0;

    // A press that ended during the hold is cancelled after it.
    mouse(true, 100, 100);
    settle();
    hold(true);
    mouse(false, 100, 100);
    settle();
    CHECK(host.frame[HELD_POINTER] == MOUSE);
    hold(false);
    CHECK(host.frame[HELD_POINTER] == MOUSE);
    SENT("down 100,100 #1 draw draw cancel off #1", 2);
    CHECK(!host.frame[HELD_POINTER]);
    // One that outlasts it ends as usual, and one that began in it never reaches the game.
    mouse(true, 100, 100);
    settle();
    hold(true);
    hold(false);
    mouse(false, 100, 100);
    SENT("down 100,100 #1 draw draw up 100,100 #1", 2);
    hold(true);
    mouse(true, 100, 100);
    settle();
    hold(false);
    mouse(false, 100, 100);
    SENT("draw draw", 0);
    // A command's own press is left alone.
    mouse(true, 100, 100);
    settle();
    hold(true);
    mouse(false, 100, 100);
    call(OP_CANCEL, 1, 1, MOUSE);
    call(OP_DOWN, 2, 2, 5);
    hold(false);
    SENT("down 100,100 #1 draw cancel 1,1 #1 down 2,2 #5 draw", 1);
    CHECK(host.frame[HELD_POINTER] == 5);
    call(OP_CANCEL, 2, 2, 5);

    broken = true;
    command("HOLD 8 1");
    rejected("no screen");
    CHECK(!host.held && host.dirty);
    broken = false;
    hold(true);
    push((SDL_Event){.type = SDL_EVENT_QUIT});
    cycle(&host);
    CHECK(host.quit);
    host.quit = false;
    hold(false);
    settle();
    sent[0] = '\0', receipts = 0;
}

static void test_restore(void) {
    static const struct { uint32_t word, value; const char *reason; } bad[] = {
        {0, 0, "unsupported state schema"},   {0, FIXED_SCHEMA, "unsupported state schema"},
        {HELD_POINTER, 1, "held contact"},    {SUSPENDED, 1, "suspended game"},
        {PENDING, 301, "pending command"},    {REFUSED, 1, "invalid checkpoint"},
        {ACTS, 1, "acted on a plain render"},
    };
    uint32_t saved[REND_STATE], changed[REND_STATE];
    call(8, 5, UINT32_MAX, 6);
    memcpy(saved, host.frame, sizeof saved);
    call(OP_STAGE, TALL_W, TALL_H, 0);
    call(8, 1, 2, 3);
    restore_state('7', true, saved);
    rejected("needs a held game");

    mouse(true, 400, 100);
    settle();
    CHECK(host.frame[HELD_POINTER] == MOUSE);
    hold(true);
    mouse(false, 400, 100);
    settle();
    sent[0] = '\0', receipts = 0;
    restore_state('7', false, saved);
    CHECK(strstr(reply, "{\"type\":\"frame\",\"id\":6,\"revision\":\"7777777777777777\",\"paused\":false,") == reply);
    CHECK(strstr(reply, "\"activated\":0,\"command\":0}"));
    CHECK(!memcmp(host.frame, saved, sizeof saved) && !host.paused && host.held);
    STAGE(STAGE_W, STAGE_H);
    SENT("draw", 0);

    uint32_t hash = frame_hash(host.frame);
#define KEPT() CHECK(frame_hash(host.frame) == hash && !host.paused && host.held)
    for (size_t i = 0; i < SDL_arraysize(bad); i++) {
        memcpy(changed, saved, sizeof changed);
        changed[TICK] = 99;
        changed[bad[i].word] = bad[i].value;
        restore_state('7', true, changed);
        rejected(bad[i].reason);
        KEPT();
    }
    restore_state('8', true, saved);
    rejected("another revision");
    KEPT();
    broken = true;
    restore_state('7', true, saved);
    rejected("no screen");
    KEPT();
    broken = false;

    // The press that this state replaced has nothing left to cancel.
    restore_state('7', true, saved);
    CHECK(host.paused);
    hold(false);
    settle();
    sent[0] = '\0';
    SENT("", 0);
    CHECK(!memcmp(host.frame, saved, sizeof saved));
}

// Nothing here may reach a game with a fixed stage, even one that would take it.
static void test_fixed(char game) {
    resize(390, 844);
    begin();
    load(game, '6');
    SENT("draw", 0);
    STAGE(STAGE_W, STAGE_H);
    CHECK(!strcmp(host.title, "Wispwake | Rend | 6666666666666666 | Paused"));
    resize(960, 540);
    SENT("", 0);
    uint32_t hash = frame_hash(host.frame);
    for (uint32_t op = OP_RESUME + 1; op <= WIRE_MAX_OP; op++) {
        call(op, TALL_W, TALL_H, 0);
        rejected("does not support operation");
        CHECK(frame_hash(host.frame) == hash);
    }
    hold(true);
    uint32_t state[REND_STATE];
    memcpy(state, host.frame, sizeof state);
    restore_state('6', true, state);
    rejected("does not support RESTORE");
    hold(false);
    CHECK(frame_hash(host.frame) == hash);
    sent[0] = '\0';
    key(SDLK_B, SDL_KMOD_NONE, false);
    key(SDLK_RETURN, SDL_KMOD_NONE, false);
    SENT("", 0);
    key(SDLK_A, SDL_KMOD_NONE, false);
    key(SDLK_ESCAPE, SDL_KMOD_NONE, false);
    settle();
    CHECK(!strncmp(sent, "down 345,290 #2 up 345,290 #2 help", 34));
}

static void test_names(void) {
    static const struct { const char *text; bool ok; } names[] = {
        {"Another Game", true}, {"\xc3\x89toile", true}, {"", false}, {"two\nlines", false}, {"\x7f", false},
        {"0123456789012345678901234567890123456789012345678901234567890123", true},
        {"01234567890123456789012345678901234567890123456789012345678901234", false}};
    for (size_t i = 0; i < SDL_arraysize(names); i++) {
        CHECK(!setenv("REND_GAME_TITLE", names[i].text, 1));
        const char *name = launcher_name();
        CHECK(names[i].ok ? name && !strcmp(name, names[i].text) : !name);
    }
    CHECK(!unsetenv("REND_GAME_TITLE") && !launcher_name());
    host.name = "Another Game";
    update_title(&host);
    CHECK(!strncmp(host.title, "Another Game | Rend | 6", 23));
}

static char directory[] = "/tmp/native-stage.XXXXXX";
static const char modules[] = "abcd1";

static void name_module(char *path, size_t size, char game) {
    char name[17] = "";
    memset(name, game, 16);
    snprintf(path, size, "%s/%s%s", directory, name, MODULE_SUFFIX);
}

static void copy_module(const char *from, char game) {
    char path[128];
    size_t size;
    name_module(path, sizeof path, game);
    void *data = SDL_LoadFile(from, &size);
    CHECK(data && SDL_SaveFile(path, data, size));
    SDL_free(data);
}

static void clean(void) {
    char path[128];
    for (const char *c = modules; *c; c++) {
        name_module(path, sizeof path, *c);
        unlink(path);
    }
    rmdir(directory);
}

int main(int argc, char **argv) {
    if (argc < 2) return fprintf(stderr, "usage: native-stage STAND_IN [GAME]\n"), 2;
    alarm(60); // A missed wake leaves the host asleep for good.
    CHECK(mkdtemp(directory) && !atexit(clean));
    for (const char *c = "abcd"; *c; c++) copy_module(argv[1], *c);
    if (argc > 2) copy_module(argv[2], '1');
    CHECK(!chdir(directory));

    int input[2], output[2];
    char err[REND_ERROR] = "";
    CHECK(!pipe(input) && !pipe(output));
    CHECK(dup2(input[0], STDIN_FILENO) >= 0 && dup2(output[1], STDOUT_FILENO) >= 0);
    commands = input[1];
    replies = output[0];
    CHECK(fcntl(replies, F_SETFL, O_NONBLOCK) >= 0 && wire_open(err));
    SDL_SetHintWithPriority(SDL_HINT_VIDEO_DRIVER, "dummy", SDL_HINT_OVERRIDE);
    CHECK(SDL_Init(SDL_INIT_VIDEO));
    host.window = SDL_CreateWindow("native-stage", STAGE_W, STAGE_H, SDL_WINDOW_RESIZABLE);
    CHECK(host.window && wire_watch(err));

    test_validation();
    test_viewport();
    test_first_load();
    test_resize();
    test_pointer();
    test_reload();
    test_new_game();
    test_keys();
    test_operations();
    test_refusal();
    test_private_lines();
    test_hold();
    test_restore();
    test_fixed('d');
    if (argc > 2) test_fixed('1');
    test_names();

    game_destroy(host.game);
    wire_close();
    SDL_DestroyWindow(host.window);
    SDL_Quit();
    fprintf(stderr, "ok: %u checks\n", checks);
    return 0;
}
#endif
