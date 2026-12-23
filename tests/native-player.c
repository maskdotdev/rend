// Drives the exported player's own events, clock and saves with a stand-in game, and checks what
// reaches the game and the disk. Build and run with tests/native-player.sh.
//
// The dummy video driver opens no window. GL, message boxes and the save folder are stand-ins too.
#include "stage.h"
#include <SDL3/SDL_main.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static const char *saves; // With a final slash, or null for no folder.
static Uint64 now_ns = 1;
static SDL_WindowFlags window_flags;
static bool refuse_swap;
static int swaps, boxes;
static char boxed[1024], title[256];

static char *pref_path(const char *org, const char *app) {
    (void)org, (void)app;
    if (saves) return SDL_strdup(saves);
    SDL_SetError("read-only");
    return NULL;
}
static Uint64 ticks_ns(void) { return now_ns; }
static Sint32 waited;
static bool wait_event(SDL_Event *event, Sint32 ms) { return (void)event, waited = ms, false; }
static SDL_WindowFlags get_flags(SDL_Window *window) { return (void)window, window_flags; }
static bool swap_window(SDL_Window *window) {
    (void)window;
    if (refuse_swap) return SDL_SetError("no surface");
    swaps++;
    return true;
}
static bool message_box(SDL_MessageBoxFlags flags, const char *name, const char *text, SDL_Window *window) {
    (void)flags, (void)name, (void)window;
    SDL_snprintf(boxed, sizeof boxed, "%s", text);
    boxes++;
    return true;
}
static bool set_title(SDL_Window *window, const char *text) {
    (void)window;
    SDL_snprintf(title, sizeof title, "%s", text);
    return true;
}
enum { SCREEN = 7, TRACKPAD = 8 };
static SDL_TouchDeviceType touch_type(SDL_TouchID id) {
    return id == SCREEN ? SDL_TOUCH_DEVICE_DIRECT : SDL_TOUCH_DEVICE_INDIRECT_RELATIVE;
}

#define SDL_GetPrefPath pref_path
#define SDL_GetTicksNS ticks_ns
#define SDL_WaitEventTimeout wait_event
#define SDL_GetWindowFlags get_flags
#define SDL_GL_SwapWindow swap_window
#define SDL_ShowSimpleMessageBox message_box
#define SDL_SetWindowTitle set_title
#define SDL_GetTouchDeviceType touch_type
#undef main
#define main player_main
#include "../platform/export/main.c"
#undef main

// Only what the player calls. The real renderer has its own tests.
Renderer *renderer_create(char *err) { return (void)err, (Renderer *)&swaps; }
bool renderer_prepare(Renderer *r, const Assets *a, char *err) { return (void)r, (void)a, (void)err, true; }
void renderer_preview(Renderer *r) { (void)r; }
void renderer_commit(Renderer *r) { (void)r; }
void renderer_destroy(Renderer *r) { (void)r; }
void renderer_forget(Renderer *r) { (void)r; }
bool renderer_draw(Renderer *r, const uint32_t *frame, int w, int h, const char *png, char *err) {
    return (void)r, (void)frame, (void)w, (void)h, (void)png, (void)err, true;
}
Game *game_load(const char *path, char *err) { return (void)path, (void)err, NULL; }
void game_destroy(Game *game) { (void)game; }

// The stand-in counts taps in word 11 and holds any contact. Word 12 is a poison: at 1 it refuses
// to load, at 2 it refuses to advance. A tap in the corner asks for a pause.
enum { TICK = 1, TAPS = 11, POISON = 12 };
static char sent[512];
static bool broken; // Refuses to advance at all.

bool game_frame(Game *game, const uint32_t *in, uint32_t *output, char *err) {
    (void)game;
    static const char *names[] = {"draw", "down", "up", "cancel", "new", "help", "suspend", "resume"};
    static uint32_t out[REND_WORDS];
    size_t used = strlen(sent);
    const char *gap = used ? " " : "";
    char *end = sent + used;
    size_t room = sizeof sent - used;
    if (in[1]) snprintf(end, room, "%sstep %u", gap, in[1]);
    else if (!in[5]) snprintf(end, room, "%s%s", gap, names[in[2]]);
    else if (in[3] == OFFSTAGE) snprintf(end, room, "%s%s off #%u", gap, names[in[2]], in[5]);
    else snprintf(end, room, "%s%s %u,%u #%u", gap, names[in[2]], in[3], in[4], in[5]);

    memset(out, 0, sizeof out);
    memcpy(out, in + HEADER, REND_STATE * sizeof *out);
    if (!out[0] || in[2] == OP_NEW_GAME) {
        memset(out, 0, REND_STATE * sizeof *out);
        out[0] = REND_ARCADE ? DYNAMIC_SCHEMA : FIXED_SCHEMA;
        out[9] = 1;
    }
    if (REND_ARCADE) out[STAGE_W_WORD] = STAGE_W, out[STAGE_H_WORD] = STAGE_H;
    if (out[POISON] == 1) return accept_frame(4, in, out, output, err);
    if (in[1] && (broken || out[POISON] == 2)) return accept_frame(6, in, out, output, err);
    if (!out[SUSPENDED]) {
        out[TICK] += in[1];
        if (in[2] == OP_DOWN && !out[HELD_POINTER]) out[HELD_POINTER] = in[5];
        else if (in[2] == OP_UP && out[HELD_POINTER] == in[5]) {
            out[HELD_POINTER] = 0;
            if (in[3] != OFFSTAGE) out[TAPS]++;
            out[PAUSE_REQUEST] = in[3] < 10 && in[4] < 10;
        }
    }
    if (in[2] == OP_CANCEL || in[2] == OP_SUSPEND) out[HELD_POINTER] = 0;
    if (in[2] == OP_SUSPEND) out[SUSPENDED] = 1;
    if (in[2] == OP_RESUME) out[SUSPENDED] = 0;
    out[32] = 1;
    uint32_t *packet = out + 40;
    packet[1] = packet[2] = 4096;
    packet[3] = packet[4] = 1;
    return accept_frame(1, in, out, output, err);
}

static Player player;
static unsigned checks;

#define CHECK(ok) do { checks++; if (!(ok)) { \
    fprintf(stderr, "native-player.c:%d: %s\n  sent: \"%s\"\n  fatal: \"%s\"\n  box: \"%s\"\n  SDL: \"%s\"\n", \
            __LINE__, #ok, sent, player.fatal, boxed, SDL_GetError()); exit(1); } } while (0)
#define SENT(expected) do { CHECK(!strcmp(sent, expected)); sent[0] = '\0'; } while (0)

static void boot(void) {
    SDL_Window *window = player.window;
    memset(&player, 0, sizeof player);
    player.window = window;
    player.frame = player.frames[0];
    player.next = player.frames[1];
    window_flags = 0;
    sent[0] = boxed[0] = '\0';
    boxes = 0;
    char err[REND_ERROR] = "";
    CHECK(prepare_renderer(&player, err));
    player.unsaved = !save_open(&player.save, REND_ID, err);
    player.saved_at = now_ns;
    continue_game(&player);
}

static void run_cycle(void) {
    waited = 0;
    cycle(&player);
    CHECK(waited <= (running(&player) ? 17 : 1000)); // Never sleeps through a tick or a due save.
}

static void push(SDL_Event event) {
    CHECK(SDL_PushEvent(&event));
    while (SDL_PollEvent(&event)) on_event(&player, &event);
}

static void key(SDL_Keycode code, bool down) {
    push((SDL_Event){.key = {.type = down ? SDL_EVENT_KEY_DOWN : SDL_EVENT_KEY_UP, .key = code, .down = down}});
}

static void mouse(bool down, float x, float y) {
    Uint32 type = down ? SDL_EVENT_MOUSE_BUTTON_DOWN : SDL_EVENT_MOUSE_BUTTON_UP;
    push((SDL_Event){.button = {.type = type, .button = SDL_BUTTON_LEFT, .down = down, .x = x, .y = y}});
}

static void finger(Uint32 type, SDL_TouchID touch, SDL_FingerID id, float x, float y) {
    push((SDL_Event){.tfinger = {.type = type, .touchID = touch, .fingerID = id,
                                 .x = (x + 0.5f) / STAGE_W, .y = (y + 0.5f) / STAGE_H}});
}

static bool disk(const char *name, uint32_t *words) {
    char path[REND_PATH];
    size_t size = 0;
    SDL_snprintf(path, sizeof path, "%s%s", saves, name);
    void *bytes = SDL_LoadFile(path, &size);
    if (bytes && words && size == 128) memcpy(words, bytes, size);
    SDL_free(bytes);
    return bytes && size == 128;
}

static void put_save(const void *bytes, size_t size) {
    CHECK(SDL_SaveFile(player.save.file, bytes, size));
}

static void test_input(void) {
    boot();
    SENT("draw");
    mouse(true, 345, 290);
    mouse(false, 345, 290);
    SENT("down 345,290 #1 up 345,290 #1");
    mouse(false, 345, 290); // Its press went elsewhere.
    SENT("");
    mouse(true, 345, 290);
    mouse(false, -20, 290);
    // Off the stage is still on the one button of an arcade game.
    SENT(REND_ARCADE ? "down 345,290 #1 up 480,270 #1" : "down 345,290 #1 up off #1");
    mouse(true, 345, 290);
    push((SDL_Event){.window = {.type = SDL_EVENT_WINDOW_FOCUS_LOST}});
    mouse(false, 345, 290);
    SENT("down 345,290 #1 cancel off #1");

    finger(SDL_EVENT_FINGER_DOWN, TRACKPAD, 1, 345, 290);
    SENT("");
    finger(SDL_EVENT_FINGER_DOWN, SCREEN, 0, 345, 290);
    finger(SDL_EVENT_FINGER_DOWN, SCREEN, 0x7f0000001000, 615, 290); // The stand-in ignores it.
    CHECK(player.frame[HELD_POINTER] == FIRST_FINGER);
    sent[0] = '\0';
    finger(SDL_EVENT_FINGER_UP, SCREEN, 0x7f0000001000, 615, 290);
    SENT("");
    finger(SDL_EVENT_FINGER_CANCELED, SCREEN, 0, 345, 290);
    SENT("cancel 345,290 #5");

    uint32_t taps = player.frame[TAPS];
    key(SDLK_R, true);
    SENT("new");
    CHECK(taps && !player.frame[TAPS]);
#if REND_ARCADE
    key(SDLK_SPACE, true);
    key(SDLK_SPACE, false);
    key(SDLK_UP, true);
    push((SDL_Event){.key = {.type = SDL_EVENT_KEY_DOWN, .key = SDLK_UP, .down = true, .repeat = true}});
    key(SDLK_UP, false);
    SENT("down 480,270 #3 up 480,270 #3 down 480,270 #4 up 480,270 #4");
    key(SDLK_LEFT, true);
    key(SDLK_H, true);
    key(SDLK_ESCAPE, true);
    SENT("");
#else
    key(SDLK_LEFT, true);
    key(SDLK_D, true);
    SENT("down 345,290 #2 up 345,290 #2 down 615,290 #2 up 615,290 #2");
    key(SDLK_H, true);
    key(SDLK_ESCAPE, true);
    SENT("help help");
    key(SDLK_SPACE, true);
    key(SDLK_SPACE, false);
    SENT("draw");
    CHECK(player.paused);
    run_cycle();
    CHECK(!strcmp(title, REND_TITLE " | Paused"));
    key(SDLK_SPACE, true);
    CHECK(!player.paused);
    sent[0] = '\0';
    push((SDL_Event){.key = {.type = SDL_EVENT_KEY_DOWN, .key = SDLK_H, .down = true, .mod = SDL_KMOD_LGUI}});
    key(SDLK_UP, true);
    SENT("");
#endif
    // The game asks for the pause, and is drawn again in the new mode.
    for (int i = 0; i < 2; i++) {
        mouse(true, 5, 5);
        mouse(false, 5, 5);
        SENT("down 5,5 #1 up 5,5 #1 draw");
        CHECK(player.paused == !i);
    }
}

static void test_bars(void) {
    boot();
    sent[0] = '\0';
    CHECK(SDL_SetWindowSize(player.window, STAGE_W, STAGE_H * 2)); // Bars above and below.
    mouse(true, 480, 5);
    mouse(false, 480, 5);
    finger(SDL_EVENT_FINGER_DOWN, SCREEN, 0, 480, 5);
    finger(SDL_EVENT_FINGER_UP, SCREEN, 0, 480, 5);
    SENT(REND_ARCADE ? "down 480,270 #1 up 480,270 #1 down 480,270 #5 up 480,270 #5" : "");
    mouse(true, 345, STAGE_H / 2 + 290);
    mouse(false, 345, STAGE_H / 2 + 290);
    SENT("down 345,290 #1 up 345,290 #1");
    CHECK(SDL_SetWindowSize(player.window, STAGE_W, STAGE_H));
}

// Gamepads are SDL virtual devices, so SDL makes their events, including those of an unplugged one.
static void pump(void) {
    SDL_Event event;
    while (SDL_PollEvent(&event)) on_event(&player, &event);
}

static SDL_JoystickID attach(void) {
    SDL_VirtualJoystickDesc desc;
    SDL_INIT_INTERFACE(&desc);
    desc.type = SDL_JOYSTICK_TYPE_GAMEPAD;
    desc.name = "Rend test pad";
    desc.naxes = SDL_GAMEPAD_AXIS_COUNT;
    desc.nbuttons = SDL_GAMEPAD_BUTTON_COUNT;
    desc.button_mask = (1u << SDL_GAMEPAD_BUTTON_COUNT) - 1;
    SDL_JoystickID id = SDL_AttachVirtualJoystick(&desc);
    CHECK(id);
    pump();
    CHECK(SDL_GetGamepadFromID(id)); // Only the player opens gamepads.
    return id;
}

static void unplug(SDL_JoystickID id) {
    CHECK(SDL_DetachVirtualJoystick(id));
    pump();
    CHECK(!SDL_GetGamepadFromID(id));
}

static void south(SDL_JoystickID id, bool down) {
    SDL_Joystick *joystick = SDL_GetGamepadJoystick(SDL_GetGamepadFromID(id));
    CHECK(SDL_SetJoystickVirtualButton(joystick, SDL_GAMEPAD_BUTTON_SOUTH, down));
    pump();
}

static void test_gamepads(void) {
    boot();
    SDL_JoystickID first = attach(), second = attach();
    sent[0] = '\0';
#if REND_ARCADE
    char expected[128];
    south(first, true);
    pump();
    south(first, false);
    snprintf(expected, sizeof expected, "down 480,270 #%u up 480,270 #%u", FIRST_PAD + first, FIRST_PAD + first);
    SENT(expected); // Holding does not repeat.

    // Nothing else ends the press, and unplugging its own gamepad cancels it.
    south(first, true);
    key(SDLK_SPACE, true);
    key(SDLK_SPACE, false);
    south(second, true);
    south(second, false);
    south(second, true);
    unplug(second);
    CHECK(player.frame[HELD_POINTER] == FIRST_PAD + first);
    sent[0] = '\0';
    unplug(first);
    snprintf(expected, sizeof expected, "cancel off #%u", FIRST_PAD + first);
    SENT(expected);
    CHECK(!player.frame[HELD_POINTER]);

    // Nor does a gamepad, or the other key, end the press of a key.
    first = attach();
    key(SDLK_SPACE, true);
    key(SDLK_UP, true);
    key(SDLK_UP, false);
    south(first, true);
    unplug(first);
    CHECK(player.frame[HELD_POINTER] == SPACE_KEY);
    key(SDLK_SPACE, false);
    CHECK(!player.frame[HELD_POINTER]);
#else
    south(first, true);
    SENT("down 345,290 #2 up 345,290 #2");
    unplug(first);
    unplug(second);
    SENT("");
#endif
}

static void test_clock(void) {
    boot();
    run_cycle();
    SENT("draw");
    now_ns += TICK_NS - 1;
    run_cycle();
    SENT("");
    now_ns += 1;
    run_cycle();
    SENT("step 1");
    now_ns += SDL_SECONDS_TO_NS(60);
    run_cycle();
    SENT("step 8");
    run_cycle();
    SENT("");

    // Out of sight nothing runs, and the time away is dropped.
    mouse(true, 345, 290);
    int before = swaps;
    window_flags = SDL_WINDOW_MINIMIZED;
    run_cycle();
    SENT("down 345,290 #1 suspend draw resume"); // The last two are only for the save.
    CHECK(player.frame[SUSPENDED] && !player.frame[HELD_POINTER]);
    now_ns += SDL_SECONDS_TO_NS(60);
    run_cycle();
    mouse(true, 345, 290);
    CHECK(swaps == before);
    SENT("");
    window_flags = 0;
    run_cycle();
    SENT("resume");
    CHECK(!player.frame[SUSPENDED] && swaps == before + 1);
    now_ns += TICK_NS;
    run_cycle();
    SENT("step 1");
}

static void test_saves(void) {
    uint32_t words[REND_STATE] = {0};
    boot();
    SDL_RemovePath(player.save.file);
    boot();
    CHECK(!boxes && !player.notice[0]);
    run_cycle();
    CHECK(!disk("checkpoint.bin", NULL));

    // Input saves at once after a quiet second, and otherwise once per second.
    now_ns += SDL_SECONDS_TO_NS(1);
    mouse(true, 345, 290);
    run_cycle();
    CHECK(disk("checkpoint.bin", words) && player.frame[HELD_POINTER] && !words[HELD_POINTER]);
    mouse(false, 345, 290);
    run_cycle();
    CHECK(disk("checkpoint.bin", words) && !words[TAPS]);
    now_ns += SDL_SECONDS_TO_NS(1);
    run_cycle();
    CHECK(disk("checkpoint.bin", words) && words[TAPS] == 1);
    CHECK(!disk("checkpoint.tmp", NULL));

    // Time alone saves every five seconds.
    uint32_t tick = words[TICK];
    now_ns += SDL_SECONDS_TO_NS(4);
    run_cycle();
    CHECK(disk("checkpoint.bin", words) && words[TICK] == tick);
    now_ns += SDL_SECONDS_TO_NS(1);
    run_cycle();
    CHECK(disk("checkpoint.bin", words) && words[TICK] > tick);

    boot();
    CHECK(player.frame[TAPS] == 1 && player.frame[TICK] == words[TICK] && !boxes);

    // A save from elsewhere may still hold a press or a suspension.
    words[HELD_POINTER] = 9;
    put_save(words, sizeof words);
    boot();
    SENT("cancel off #9");
    CHECK(player.frame[TAPS] == 1 && !player.frame[HELD_POINTER]);
    words[HELD_POINTER] = 0;
    words[SUSPENDED] = 1;
    put_save(words, sizeof words);
    boot();
    SENT("draw resume");
    CHECK(player.frame[TAPS] == 1 && !player.frame[SUSPENDED]);
}

static void check_restart(const char *reason) {
    boot();
    CHECK(player.frame[0] && !player.frame[TAPS] && !player.fatal[0]);
    run_cycle();
    CHECK(boxes == 1 && strstr(boxed, reason));
    CHECK(!disk("checkpoint.bin", NULL));
    run_cycle();
    CHECK(boxes == 1);
}

static void test_broken_saves(void) {
    uint32_t words[REND_STATE] = {REND_ARCADE ? DYNAMIC_SCHEMA : FIXED_SCHEMA, 5, [9] = 1, [TAPS] = 7, [POISON] = 1};
    put_save(words, sizeof words);
    check_restart("invalid checkpoint");
    uint32_t kept[REND_STATE] = {0};
    CHECK(disk("checkpoint.rejected", kept) && kept[TAPS] == 7);
    put_save(words, 100);
    check_restart("the save has 100 bytes, expected 128");
    memset(words, 0, sizeof words);
    put_save(words, sizeof words);
    check_restart("the save has no schema");

    // A save that loads but cannot go on is replaced once.
    words[0] = REND_ARCADE ? DYNAMIC_SCHEMA : FIXED_SCHEMA;
    words[9] = 1;
    words[POISON] = 2;
    put_save(words, sizeof words);
    boot();
    now_ns += TICK_NS;
    run_cycle();
    CHECK(boxes == 1 && !player.frame[POISON] && !player.quit);
    broken = true;
    now_ns += TICK_NS;
    run_cycle();
    CHECK(player.quit && player.fatal[0]);
    broken = false;
}

static void test_failures(void) {
    const char *folder = saves;
    saves = NULL;
    boot();
    run_cycle();
    CHECK(player.frame[0] && !boxes && !player.quit);
    CHECK(strstr(title, "not being saved"));
    now_ns += SDL_SECONDS_TO_NS(5);
    run_cycle();
    CHECK(!player.quit);
    saves = folder;

    boot();
    SDL_RemovePath(player.save.file);
    boot();
    refuse_swap = true;
    run_cycle();
    now_ns += SDL_SECONDS_TO_NS(1);
    run_cycle();
    CHECK(!player.quit);
    refuse_swap = false;
    run_cycle();
    refuse_swap = true;
    now_ns += SDL_SECONDS_TO_NS(2);
    run_cycle();
    CHECK(!player.quit);
    now_ns += SDL_SECONDS_TO_NS(2) + 1;
    run_cycle();
    CHECK(player.quit && strstr(player.fatal, "window swap: no surface"));
    refuse_swap = false;
}

int main(int argc, char **argv) {
    if (argc != 2) return fprintf(stderr, "usage: native-player SAVES/\n"), 2;
    saves = argv[1];
    SDL_SetHintWithPriority(SDL_HINT_VIDEO_DRIVER, "dummy", SDL_HINT_OVERRIDE);
    SDL_SetLogPriorities(SDL_LOG_PRIORITY_CRITICAL); // The refusals here are deliberate.
    // Virtual gamepads only, and SDL drops their presses without focus, which this process never has.
    SDL_SetHintWithPriority(SDL_HINT_JOYSTICK_HIDAPI, "0", SDL_HINT_OVERRIDE);
    SDL_SetHintWithPriority(SDL_HINT_JOYSTICK_IOKIT, "0", SDL_HINT_OVERRIDE);
    SDL_SetHintWithPriority(SDL_HINT_JOYSTICK_MFI, "0", SDL_HINT_OVERRIDE);
    SDL_SetHintWithPriority(SDL_HINT_JOYSTICK_ALLOW_BACKGROUND_EVENTS, "1", SDL_HINT_OVERRIDE);
    if (!SDL_Init(SDL_INIT_VIDEO | SDL_INIT_GAMEPAD)) return fprintf(stderr, "native-player: %s\n", SDL_GetError()), 1;
    player.window = SDL_CreateWindow("native-player", STAGE_W, STAGE_H, SDL_WINDOW_RESIZABLE);
    CHECK(player.window);

    test_input();
    test_bars();
    test_gamepads();
    test_clock();
    test_saves();
    test_broken_saves();
    test_failures();

    SDL_DestroyWindow(player.window);
    SDL_Quit();
    printf("ok: %u checks (%s)\n", checks, REND_ARCADE ? "arcade" : "taps");
    return 0;
}
