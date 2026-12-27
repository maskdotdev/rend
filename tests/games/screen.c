// A recorded turn through the real portable player. No window or clock is needed.
#define SDL_MAIN_HANDLED 1
#include "../../platform/export/session.c"
#include <assert.h>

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
    p->access = REPLAY;
    p->source = RECORDING;
    p->seed = p->watch.seed;
    assert(load_game(p) && restart(p));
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
