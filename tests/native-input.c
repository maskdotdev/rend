// Drives the desktop host's own event handlers with the fixed-stage input probe, and checks what reaches the game.
// Build and run with tests/native-input.sh GAME.
//
// Gamepads are SDL virtual devices, so SDL makes their events. Keys, mouse, touch and blur are pushed
// onto this process's SDL queue. The dummy video driver opens no window and takes no focus.
#include "stage.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

// The dummy driver cannot report Retina density or register a touch screen.
static bool retina_size(SDL_Window *window, int *width, int *height) {
    if (!SDL_GetWindowSize(window, width, height)) return false;
    *width *= 2;
    *height *= 2;
    return true;
}
enum { SCREEN = 7, TRACKPAD = 8 };
static bool logged_frame(Game *game, const uint32_t *input, uint32_t *output, char *err);
static SDL_TouchDeviceType touch_type(SDL_TouchID id) {
    return id == SCREEN ? SDL_TOUCH_DEVICE_DIRECT : SDL_TOUCH_DEVICE_INDIRECT_RELATIVE;
}
#define game_frame logged_frame
#define SDL_GetWindowSizeInPixels retina_size
#define SDL_GetTouchDeviceType touch_type
#define main rend_host_main
#include "../platform/desktop/main.c"
#undef main
#undef SDL_GetTouchDeviceType
#undef game_frame
#undef SDL_GetWindowSizeInPixels

// Checkpoint words from docs/preview-protocol.md.
enum { TICK = 1, SCORE = 2, HELP = 6, ROUNDS = 7, TARGET = 9 };
#define LEFT_TAP "down 345,290 #2 up 345,290 #2"
#define RIGHT_TAP "down 615,290 #2 up 615,290 #2"

static Host host = {.frame = frames[0], .next = frames[1]};
static char sent[512];
static unsigned checks;

#define CHECK(ok) do { checks++; if (!(ok)) { \
    fprintf(stderr, "native-input.c:%d: %s\n  sent: \"%s\"\n  host error: \"%s\"\n  SDL: \"%s\"\n", \
            __LINE__, #ok, sent, host.error, SDL_GetError()); exit(1); } } while (0)

// Exactly these requests since the last look, and a receipt due if there were any.
#define SENT(expected) do { CHECK(!strcmp(sent, expected)); CHECK(host.notify == !!sent[0]); \
    sent[0] = '\0'; host.notify = false; } while (0)

static bool logged_frame(Game *game, const uint32_t *in, uint32_t *output, char *err) {
    static const char *names[] = {"draw", "down", "up", "cancel", "new", "help"};
    size_t used = strlen(sent);
    char *end = sent + used;
    size_t room = sizeof sent - used;
    const char *gap = used ? " " : "";
    if (in[1]) snprintf(end, room, "%sstep %u", gap, in[1]);
    else if (!in[5]) snprintf(end, room, "%s%s", gap, names[in[2]]);
    else if (in[3] == OFFSTAGE) snprintf(end, room, "%s%s off #%u", gap, names[in[2]], in[5]);
    else snprintf(end, room, "%s%s %u,%u #%u", gap, names[in[2]], in[3], in[4], in[5]);
    return game_frame(game, in, output, err);
}

static void pump(void) {
    SDL_Event event;
    while (SDL_PollEvent(&event)) on_event(&host, &event);
}

static void push(SDL_Event event) {
    CHECK(SDL_PushEvent(&event));
    pump();
}

static void key(SDL_Keycode code, SDL_Keymod mod, bool repeat) {
    push((SDL_Event){.key = {.type = SDL_EVENT_KEY_DOWN, .key = code, .mod = mod, .down = true, .repeat = repeat}});
}

static void tap_key(SDL_Keycode code) {
    key(code, SDL_KMOD_NONE, false);
    push((SDL_Event){.key = {.type = SDL_EVENT_KEY_UP, .key = code}});
}

static void mouse(bool down, Uint8 button, float x, float y) {
    Uint32 type = down ? SDL_EVENT_MOUSE_BUTTON_DOWN : SDL_EVENT_MOUSE_BUTTON_UP;
    push((SDL_Event){.button = {.type = type, .button = button, .down = down, .clicks = 1, .x = x, .y = y}});
}

static void click(float x, float y) {
    mouse(true, SDL_BUTTON_LEFT, x, y);
    mouse(false, SDL_BUTTON_LEFT, x, y);
}

// Stage coordinates in a 960 x 540 window. SDL reports touches as fractions of the window.
static void finger(Uint32 type, SDL_TouchID touch, SDL_FingerID id, float x, float y) {
    push((SDL_Event){.tfinger = {.type = type, .touchID = touch, .fingerID = id,
                                 .x = (x + 0.5f) / STAGE_W, .y = (y + 0.5f) / STAGE_H}});
}

static void blur(void) { push((SDL_Event){.window = {.type = SDL_EVENT_WINDOW_FOCUS_LOST}}); }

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
    CHECK(SDL_GetGamepadFromID(id)); // Only the host opens gamepads.
    return id;
}

static void pad(SDL_JoystickID id, int button, bool down) {
    CHECK(SDL_SetJoystickVirtualButton(SDL_GetGamepadJoystick(SDL_GetGamepadFromID(id)), button, down));
    pump();
}

static void tap_pad(SDL_JoystickID id, int button) {
    pad(id, button, true);
    pad(id, button, false);
}

static void boot(const char *path) {
    char err[REND_ERROR] = "";
    Game *game = game_load(path, err);
    if (!game || !restore(&host, game, err)) {
        fprintf(stderr, "native-input: %s\n", err);
        exit(1);
    }
    host.game = game;
    adopt(&host, &(Turn){0});
    sent[0] = '\0';
}

// Send alternating actions until the probe has seen both controls.
static void play_round(SDL_JoystickID id) {
    uint32_t rounds = host.frame[ROUNDS];
    for (int i = 0; host.frame[ROUNDS] == rounds; i++) {
        CHECK(i < 16);
        uint32_t target = host.frame[TARGET], score = host.frame[SCORE];
        bool left = target == 1;
        if (id) tap_pad(id, left ? SDL_GAMEPAD_BUTTON_SOUTH : SDL_GAMEPAD_BUTTON_EAST);
        else if (i % 2) tap_key(left ? SDLK_A : SDLK_D);
        else tap_key(left ? SDLK_LEFT : SDLK_RIGHT);
        CHECK(host.activated == target && host.command == target && host.frame[SCORE] > score);
        if (left) SENT(LEFT_TAP);
        else SENT(RIGHT_TAP);
    }
}

static void test_gamepads(const char *path) {
    // A pad that is there before the first revision works once the game loads.
    SDL_JoystickID first = attach();
    tap_pad(first, SDL_GAMEPAD_BUTTON_SOUTH);
    SENT("");
    boot(path);
    play_round(first);

    pad(first, SDL_GAMEPAD_BUTTON_SOUTH, true);
    SENT(LEFT_TAP);
    pump();
    SENT(""); // Holding does not repeat.
    pad(first, SDL_GAMEPAD_BUTTON_SOUTH, false);
    SENT("");

    pad(first, SDL_GAMEPAD_BUTTON_START, true);
    SENT("draw");
    CHECK(host.paused);
    pad(first, SDL_GAMEPAD_BUTTON_START, false);
    tap_pad(first, SDL_GAMEPAD_BUTTON_EAST);
    SENT(RIGHT_TAP);
    CHECK(host.paused && host.activated == 2);
    tap_pad(first, SDL_GAMEPAD_BUTTON_START);
    SENT("draw");
    CHECK(!host.paused);

    for (int i = 0; i < SDL_GAMEPAD_BUTTON_COUNT; i++)
        if (i != SDL_GAMEPAD_BUTTON_SOUTH && i != SDL_GAMEPAD_BUTTON_EAST && i != SDL_GAMEPAD_BUTTON_START)
            tap_pad(first, i);
    SENT("");

    SDL_JoystickID second = attach();
    pad(first, SDL_GAMEPAD_BUTTON_SOUTH, true);
    SENT(LEFT_TAP);
    CHECK(SDL_DetachVirtualJoystick(first));
    pump();
    SENT("");
    CHECK(!SDL_GetGamepadFromID(first));
    tap_pad(second, SDL_GAMEPAD_BUTTON_EAST);
    SENT(RIGHT_TAP);
    CHECK(SDL_DetachVirtualJoystick(second));
    pump();
    CHECK(!SDL_GetGamepadFromID(second));
}

static void test_keys(void) {
    play_round(0);
    key(SDLK_A, SDL_KMOD_LSHIFT, false);
    SENT(LEFT_TAP);

    const SDL_Keycode bound[] = {SDLK_A, SDLK_LEFT, SDLK_D, SDLK_RIGHT, SDLK_SPACE, SDLK_H, SDLK_ESCAPE, SDLK_R};
    const SDL_Keymod shortcuts[] = {SDL_KMOD_LCTRL, SDL_KMOD_LALT, SDL_KMOD_RGUI};
    for (size_t i = 0; i < SDL_arraysize(bound); i++) {
        key(bound[i], SDL_KMOD_NONE, true);
        for (size_t j = 0; j < SDL_arraysize(shortcuts); j++) key(bound[i], shortcuts[j], false);
    }
    tap_key(SDLK_TAB);
    tap_key(SDLK_PERIOD); // Steps only while paused.
    SENT("");

    const SDL_Keycode help[] = {SDLK_H, SDLK_ESCAPE};
    for (uint32_t i = 0; i < 2; i++) {
        tap_key(help[i]);
        SENT("help");
        CHECK(host.frame[HELP] == !i);
    }

    tap_key(SDLK_SPACE);
    SENT("draw");
    uint32_t tick = host.frame[TICK];
    tap_key(SDLK_PERIOD);
    SENT("step 1");
    CHECK(host.paused && host.frame[TICK] == tick + 1);
    CHECK(host.frame[SCORE]);
    tap_key(SDLK_R);
    SENT("new");
    CHECK(host.paused && !host.frame[SCORE] && !host.frame[TICK]);
    tap_key(SDLK_SPACE);
    SENT("draw");
    CHECK(!host.paused);
}

static void test_mouse(void) {
    click(345, 290);
    SENT("down 345,290 #1 up 345,290 #1");
    CHECK(host.activated == 1);
    mouse(true, SDL_BUTTON_RIGHT, 345, 290);
    mouse(false, SDL_BUTTON_RIGHT, 345, 290);
    mouse(false, SDL_BUTTON_LEFT, 345, 290); // Its press went elsewhere.
    SENT("");

    // The game asks for the pause, and the host draws again in the new mode.
    for (int i = 0; i < 2; i++) {
        click(906, 48);
        SENT("down 906,48 #1 up 906,48 #1 draw");
        CHECK(host.paused == !i && host.activated == 3 && !host.command);
    }

    // Sliding off a control, or off the stage, activates nothing.
    mouse(true, SDL_BUTTON_LEFT, 345, 290);
    mouse(false, SDL_BUTTON_LEFT, 615, 290);
    SENT("down 345,290 #1 up 615,290 #1");
    CHECK(!host.activated && !host.frame[HELD_POINTER]);
    mouse(true, SDL_BUTTON_LEFT, 345, 290);
    mouse(false, SDL_BUTTON_LEFT, -20, 290);
    SENT("down 345,290 #1 up off #1");
    CHECK(!host.activated && !host.frame[HELD_POINTER]);

    // Pausing, stepping and key taps all leave a held press alone.
    mouse(true, SDL_BUTTON_LEFT, 345, 290);
    tap_key(SDLK_SPACE);
    tap_key(SDLK_PERIOD);
    tap_key(SDLK_D);
    CHECK(host.paused && host.frame[HELD_POINTER] == MOUSE && !host.activated);
    tap_key(SDLK_SPACE);
    mouse(false, SDL_BUTTON_LEFT, 345, 290);
    SENT("down 345,290 #1 draw step 1 " RIGHT_TAP " draw up 345,290 #1");
    CHECK(!host.paused && host.activated == 1);
}

static void test_touch(void) {
    finger(SDL_EVENT_FINGER_DOWN, TRACKPAD, 1, 345, 290);
    finger(SDL_EVENT_FINGER_UP, TRACKPAD, 1, 345, 290);
    SENT("");

    // A second finger neither steals nor ends the first one's press.
    finger(SDL_EVENT_FINGER_DOWN, SCREEN, 50, 345, 290);
    finger(SDL_EVENT_FINGER_DOWN, SCREEN, 51, 615, 290);
    finger(SDL_EVENT_FINGER_UP, SCREEN, 51, 615, 290);
    SENT("down 345,290 #3 down 615,290 #4");
    CHECK(host.frame[HELD_POINTER] == FIRST_FINGER);
    finger(SDL_EVENT_FINGER_UP, SCREEN, 50, 345, 290);
    SENT("up 345,290 #3");
    CHECK(host.activated == 1);

    finger(SDL_EVENT_FINGER_DOWN, SCREEN, 52, 615, 290);
    finger(SDL_EVENT_FINGER_CANCELED, SCREEN, 52, 615, 290);
    finger(SDL_EVENT_FINGER_UP, SCREEN, 52, 615, 290);
    SENT("down 615,290 #3 cancel 615,290 #3");
    CHECK(!host.activated && !host.frame[HELD_POINTER]);
}

static void test_blur(void) {
    blur();
    SENT("");
    mouse(true, SDL_BUTTON_LEFT, 345, 290);
    blur();
    blur();
    mouse(false, SDL_BUTTON_LEFT, 345, 290);
    SENT("down 345,290 #1 cancel off #1");
    CHECK(!host.activated && !host.frame[HELD_POINTER] && !host.paused);

    finger(SDL_EVENT_FINGER_DOWN, SCREEN, 60, 615, 290);
    blur();
    finger(SDL_EVENT_FINGER_UP, SCREEN, 60, 615, 290);
    SENT("down 615,290 #3 cancel off #3");
    finger(SDL_EVENT_FINGER_DOWN, SCREEN, 61, 615, 290);
    finger(SDL_EVENT_FINGER_UP, SCREEN, 61, 615, 290);
    SENT("down 615,290 #3 up 615,290 #3");
    CHECK(host.activated == 2);
}

// Clicks the middle of framebuffer pixels, which are half a point wide on a Retina display.
static void click_pixel(int x, int y) { click(((float)x + 0.5f) / 2, ((float)y + 0.5f) / 2); }

static void test_letterbox(void) {
    // Window size in points, then the stage's edges in pixels as renderer_draw places them.
    static const struct { int width, height, left, top, right, bottom; } fits[] = {
        {960, 540, 0, 0, 1920, 1080},    {480, 270, 0, 0, 960, 540},
        {1200, 540, 240, 0, 2160, 1080}, {960, 700, 0, 160, 1920, 1240},
        {1201, 540, 241, 0, 2161, 1080}, {960, 541, 0, 1, 1920, 1081},
        {1001, 700, 0, 137, 2002, 1263}, {1200, 500, 311, 0, 2088, 1000},
    };
    for (size_t i = 0; i < SDL_arraysize(fits); i++) {
        int width, height;
        CHECK(SDL_SetWindowSize(host.window, fits[i].width, fits[i].height));
        pump();
        CHECK(SDL_GetWindowSize(host.window, &width, &height));
        CHECK(width == fits[i].width && height == fits[i].height);

        int left = fits[i].left, top = fits[i].top, right = fits[i].right, bottom = fits[i].bottom;
        int middle_x = (left + right) / 2, middle_y = (top + bottom) / 2;
        click_pixel(left, top);
        SENT("down 0,0 #1");
        click_pixel(right - 1, bottom - 1);
        SENT("down 959,539 #1");
        click_pixel(left - 1, middle_y);
        click_pixel(right, middle_y);
        click_pixel(middle_x, top - 1);
        click_pixel(middle_x, bottom);
        SENT("");
        click_pixel(left + (right - left) * 345 / STAGE_W, top + (bottom - top) * 290 / STAGE_H);
        CHECK(host.activated == 1);
        sent[0] = '\0';
        host.notify = false;
    }
}

int main(int argc, char **argv) {
    if (argc != 2) return fprintf(stderr, "usage: native-input GAME\n"), 2;
    // Leave the screen and any real controller alone, whatever the environment says.
    SDL_SetHintWithPriority(SDL_HINT_VIDEO_DRIVER, "dummy", SDL_HINT_OVERRIDE);
    SDL_SetHintWithPriority(SDL_HINT_JOYSTICK_HIDAPI, "0", SDL_HINT_OVERRIDE);
    SDL_SetHintWithPriority(SDL_HINT_JOYSTICK_IOKIT, "0", SDL_HINT_OVERRIDE);
    SDL_SetHintWithPriority(SDL_HINT_JOYSTICK_MFI, "0", SDL_HINT_OVERRIDE);
    // SDL drops gamepad presses without focus, which this process never has.
    SDL_SetHintWithPriority(SDL_HINT_JOYSTICK_ALLOW_BACKGROUND_EVENTS, "1", SDL_HINT_OVERRIDE);
    CHECK(SDL_Init(SDL_INIT_VIDEO | SDL_INIT_GAMEPAD));
    host.window = SDL_CreateWindow("native-input", STAGE_W, STAGE_H, SDL_WINDOW_RESIZABLE);
    CHECK(host.window);
    pump();

    test_gamepads(argv[1]);
    test_keys();
    test_mouse();
    test_touch();
    test_blur();
    test_letterbox();
    CHECK(!host.error[0] && !host.quit);
    push((SDL_Event){.type = SDL_EVENT_QUIT});
    CHECK(host.quit);

    game_destroy(host.game);
    SDL_DestroyWindow(host.window);
    SDL_Quit();
    printf("ok: %u checks\n", checks);
    return 0;
}
