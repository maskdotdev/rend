// A recorded turn through the real portable player. No window or clock is needed.
#define SDL_MAIN_HANDLED 1
#include <SDL3/SDL.h>
#include <assert.h>

// The dummy driver has no GL device. Supply its answers while exercising the real SDL rate hint and display events.
static SDL_DisplayMode test_mode;
static bool synced, missing;
#define SDL_GL_SetSwapInterval(interval) ((interval) == 1 && synced)
#define SDL_GetCurrentDisplayMode(id) (missing ? NULL : &test_mode)
// A failed EGL choice can leave either no window or a window without a GL context.
static int stencil, attempts;
static bool fail_context;
static SDL_Window *surface(int w, int h) {
    assert(stencil == (attempts == 0));
    if (++attempts == 1 && fail_context) {
        SDL_Window *window = SDL_CreateWindow("No context", w, h, SDL_WINDOW_HIDDEN);
        assert(window);
        return window;
    }
    SDL_SetError("No surface");
    return NULL;
}
// Exercise Android's surface lifecycle. The dummy driver accepts swaps without a real GL device.
#include "quads.h"
static unsigned swaps;
static bool draw_list(Quads *q, const uint32_t *art, uint32_t length, const uint32_t *list,
                      uint32_t words, int w, int h, char *error) {
    assert(!q && art && length && list && words && w && h && !*error);
    return true;
}
#ifdef TEST_ANDROID_SURFACE
#define SDL_PLATFORM_ANDROID 1
#endif
#define quads_draw draw_list
#define SDL_GL_SwapWindow(window) ((window) && ++swaps)
#define REND_QUAD_STENCIL 1
#define SDL_GL_SetAttribute(key, value) do { if ((key) == SDL_GL_STENCIL_SIZE) stencil = (value); } while (0)
#define SDL_CreateWindow(name, w, h, flags) ((void)(flags), surface(w, h))
#define SDL_GL_CreateContext(window) NULL
#include "../../platform/export/session.c"
#undef SDL_GL_SetAttribute
#undef SDL_CreateWindow
#undef SDL_GL_CreateContext

static void fallback(void) {
    for (int i = 0; i < 2; ++i) {
        Player p = {0};
        fail_context = i != 0;
        attempts = 0;
        stencil = -1;
        assert(!open_window(&p) && attempts == 2 && !SDL_strcmp(p.error, "No surface"));
        int count = -1;
        SDL_free(SDL_GetWindows(&count));
        assert(count == 0);
    }
}

static void restore(Player *p) {
#ifdef TEST_ANDROID_SURFACE
    const unsigned posts = 2;
#else
    const unsigned posts = 1;
#endif
    p->window = SDL_CreateWindow("Restored", 360, 640, SDL_WINDOW_HIDDEN);
    assert(p->window);
    SDL_Event background = {.type = SDL_EVENT_WILL_ENTER_BACKGROUND};
    SDL_Event foreground = {.type = SDL_EVENT_DID_ENTER_FOREGROUND};
    SDL_Event restored = {.type = SDL_EVENT_WINDOW_RESTORED};
    SDL_Event resized = {.type = SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED};
    assert(SDL_AppEvent(p, &background) == SDL_APP_CONTINUE && p->suspended);
    assert(SDL_AppEvent(p, &foreground) == SDL_APP_CONTINUE && !p->suspended);
    assert(SDL_AppEvent(p, &restored) == SDL_APP_CONTINUE);
    // Coalesce notifications. Only the Android surface needs a second post before going idle.
    for (int i = 0; i < 2; ++i) {
        if (i) assert(SDL_AppEvent(p, &resized) == SDL_APP_CONTINUE);
        swaps = 0;
        for (int callback = 1; callback <= 4; ++callback) {
            p->last = 0; // No elapsed time, step or input.
            assert(SDL_AppIterate(p) == SDL_APP_CONTINUE);
            assert(swaps == (callback == 1 ? 1u : posts));
            assert(p->played == 0 && !p->capture.length);
        }
    }
    SDL_DestroyWindow(p->window);
    p->window = NULL;
}

static void pacing(void) {
    Player p = {0};
    // The timing estimate must survive a single missed callback without alternating between whole ticks and blends.
    assert(!fast_display(&p, 0));
    for (int i = 0; i < 8; ++i) assert(fast_display(&p, 1.0 / 120));
    assert(fast_display(&p, 1.0 / 40));
    assert(fast_display(&p, 1.0 / 120));
    assert(fast_display(&p, 1.0 / 120));
    for (int i = 0; i < 4; ++i) fast_display(&p, 1.0 / 60);
    for (int i = 0; i < 8; ++i) {
        assert(!fast_display(&p, 0.014));
        assert(!fast_display(&p, 0.019));
    }
    for (int i = 0; i < 8; ++i) {
        assert(fast_display(&p, 0.006));
        assert(fast_display(&p, 0.016));
    }
    assert(!fast_display(&p, 0));
    assert(!fast_display(&p, 1.0 / 60));
    // A single late callback and its catch-up can straddle a normal one. A 60 Hz screen stays at 60.
    const double tick = 1.0 / 60;
    for (int i = 0; i < 8; ++i) {
        assert(!fast_display(&p, tick + .004));
        assert(!fast_display(&p, tick - .004));
        for (int j = 0; j < 6; ++j) assert(!fast_display(&p, tick));
        // Following a nearly missed deadline, the catch-up and the next normal
        // callback can take less than 25 ms together on the same 60 Hz display.
        assert(!fast_display(&p, tick + .014));
        assert(!fast_display(&p, tick - .014));
        for (int j = 0; j < 6; ++j) assert(!fast_display(&p, tick));
        assert(!fast_display(&p, tick - .002));
        assert(!fast_display(&p, tick - .002));
        assert(!fast_display(&p, tick + .004));
        for (int j = 0; j < 3; ++j) assert(!fast_display(&p, tick));
    }
    for (int i = 0; i < 4; ++i) fast_display(&p, 1.0 / 75);
    assert(fast_display(&p, 1.0 / 75));
    assert(!fast_display(&p, 0.25));
    assert(!fast_display(&p, tick));
    // A variable-rate display can settle just above the simulation rate.
    // Drawing only whole steps at 64 Hz would repeat one position in sixteen.
    for (int i = 0; i < 6; ++i) fast_display(&p, 1.0 / 64);
    for (int i = 0; i < 32; ++i) assert(fast_display(&p, 1.0 / 64));
    for (int i = 0; i < 4; ++i) fast_display(&p, 1.0 / 59.94);
    assert(!fast_display(&p, 1.0 / 59.94));

    SDL_Event moved = {.type = SDL_EVENT_WINDOW_DISPLAY_CHANGED};
    SDL_Event changed = {.type = SDL_EVENT_DISPLAY_CURRENT_MODE_CHANGED};
    synced = true;
    start_pacing(&p);
    assert(SDL_AppEvent(&p, &moved) == SDL_APP_CONTINUE && !SDL_GetHint(SDL_HINT_MAIN_CALLBACK_RATE));
    synced = false;
    test_mode.refresh_rate = 59.94f;
    start_pacing(&p);
    assert(fabs(SDL_atof(SDL_GetHint(SDL_HINT_MAIN_CALLBACK_RATE)) - 59.94) < 0.001);
    test_mode.refresh_rate = 120;
    assert(SDL_AppEvent(&p, &moved) == SDL_APP_CONTINUE && SDL_atof(SDL_GetHint(SDL_HINT_MAIN_CALLBACK_RATE)) == 120);
    test_mode.refresh_rate = 0;
    assert(SDL_AppEvent(&p, &changed) == SDL_APP_CONTINUE && SDL_atof(SDL_GetHint(SDL_HINT_MAIN_CALLBACK_RATE)) == 60);
    missing = true;
    assert(SDL_ResetHint(SDL_HINT_MAIN_CALLBACK_RATE));
    start_pacing(&p);
    assert(SDL_atof(SDL_GetHint(SDL_HINT_MAIN_CALLBACK_RATE)) == 60);
    assert(SDL_SetHint(SDL_HINT_MAIN_CALLBACK_RATE, "45"));
    start_pacing(&p);
    assert(SDL_atof(SDL_GetHint(SDL_HINT_MAIN_CALLBACK_RATE)) == 45);
    assert(SDL_ResetHint(SDL_HINT_MAIN_CALLBACK_RATE));
}

#ifdef TAPE_FINGERS
static void send_finger(Player *p, SDL_EventType type, SDL_FingerID id, float x) {
    SDL_Event event = { .tfinger = { .type = type, .touchID = 1, .fingerID = id, .x = x, .y = .5f } };
    assert(SDL_AppEvent(p, &event) == SDL_APP_CONTINUE);
}

static void gestures(Player *p) {
    p->window = SDL_CreateWindow("Pinch", WIDTH, HEIGHT, SDL_WINDOW_HIDDEN);
    assert(p->window && restart(p));
    send_finger(p, SDL_EVENT_FINGER_DOWN, 42, .25f);
    send_finger(p, SDL_EVENT_FINGER_DOWN, 64, .75f);
    send_finger(p, SDL_EVENT_FINGER_DOWN, 90, .5f);
    assert(step(p) && p->capture.used == 6);
    assert(vm_view(p->game, p->run)[11] == 320);
    send_finger(p, SDL_EVENT_FINGER_MOTION, 42, .125f);
    send_finger(p, SDL_EVENT_FINGER_UP, 64, .75f);
    assert(step(p) && vm_view(p->game, p->run)[12] == 80);
    send_finger(p, SDL_EVENT_FINGER_MOTION, 90, .375f);
    assert(step(p) && p->capture.used == 12);
    send_finger(p, SDL_EVENT_FINGER_CANCELED, 42, .125f);
    assert(step(p) && vm_view(p->game, p->run)[10] == 1);
    send_finger(p, SDL_EVENT_FINGER_DOWN, 99, .5f);
    send_finger(p, SDL_EVENT_FINGER_UP, 99, .5f);
    assert(step(p) && vm_view(p->game, p->run)[9] == 1);
    assert(step(p) && vm_view(p->game, p->run)[9] == 2);
    send_finger(p, SDL_EVENT_FINGER_DOWN, 100, .25f);
    assert(step(p));
    p->suspended = true;
    leave(p);
    send_finger(p, SDL_EVENT_FINGER_DOWN, 102, .5f);
    p->suspended = false;
    assert(step(p) && vm_view(p->game, p->run)[10] == 1);
    tap(p, 1);
    assert(step(p) && vm_view(p->game, p->run)[10] == 2);
    assert(vm_view(p->game, p->run)[8] == 4);
}
#endif

#ifdef TAPE_WHEEL
static void turn(Player *p, float x, float y, SDL_MouseWheelDirection direction) {
    SDL_Event event = { .wheel = { .type = SDL_EVENT_MOUSE_WHEEL, .x = x, .y = y, .direction = direction,
                                   .mouse_x = 160, .mouse_y = 80 } };
    assert(SDL_AppEvent(p, &event) == SDL_APP_CONTINUE);
}

static void scroll(Player *p) {
    p->access = SEEDED;
    p->window = SDL_CreateWindow("Scroll", WIDTH * 2, HEIGHT * 2, 0);
    assert(p->window && restart(p));
    turn(p, 1, 1, SDL_MOUSEWHEEL_NORMAL);
    assert(step(p) && !p->capture.length);
    tap(p, 1);
    assert(step(p) && !p->capture.used);
    turn(p, 0, -1.f / 64, SDL_MOUSEWHEEL_NORMAL);
    assert(step(p) && !p->capture.used);
    turn(p, 1, -1.f / 64, SDL_MOUSEWHEEL_NORMAL);
    turn(p, .5f, 1, SDL_MOUSEWHEEL_FLIPPED);
    SDL_SetModState(SDL_KMOD_CTRL);
    turn(p, 0, 1, SDL_MOUSEWHEEL_NORMAL);
    SDL_SetModState(SDL_KMOD_NONE);
    assert(step(p) && p->capture.used == 8);
    const uint32_t expected[] = {3, 0, 1, 1, 2, 80, 40, 24, 49, 49, 48};
    assert(!memcmp(vm_view(p->game, p->run), expected, sizeof expected));
    turn(p, 1, 1, SDL_MOUSEWHEEL_NORMAL);
    leave(p);
    turn(p, 1, 1, SDL_MOUSEWHEEL_NORMAL);
    tap(p, 1);
    assert(step(p) && p->capture.used == 8);
}
#endif

#undef main
int main(void) {
    unsigned char file[4096];
    size_t bytes = fread(file, 1, sizeof file, stdin);
    Player *p = SDL_calloc(1, sizeof *p);
    assert(p && tape_open(&p->watch, file, bytes));
    SDL_SetMainReady();
    assert(SDL_Init(SDL_INIT_VIDEO));
    fallback();
    pacing();
    p->access = REPLAY;
    p->source = RECORDING;
    p->seed = p->watch.seed;
    assert(load_game(p) && restart(p));
    restore(p);
    assert(p->width == 390 && p->height == 844);
    while (p->source == RECORDING) assert(step(p));
    const uint32_t *data = tape_bytes(&p->capture, vm_view(p->game, p->run), &bytes);
    assert(data && p->capture.final_hash == p->watch.final_hash);
    assert(fwrite(data, 1, bytes, stdout) == bytes);
    assert(restart(p) && p->width == WIDTH && p->height == HEIGHT);
    tap(p, 1);
    assert(step(p) && p->capture.length == 1 && p->capture.used == 0);
#ifdef TAPE_FINGERS
    gestures(p);
#endif
#ifdef TAPE_WHEEL
    scroll(p);
#endif
    SDL_AppQuit(p, SDL_APP_SUCCESS);
    SDL_Quit();
    return 0;
}
