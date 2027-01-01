// A controller through the real portable player. SDL attaches a virtual one, so no device, window or clock is needed.
#define SDL_MAIN_HANDLED 1
#include "../../platform/export/session.c"
#include <assert.h>

enum { CALLS = 2, STICKS = 4, TRIGGERS = 8 };
static int32_t world(Player *p, unsigned at) { return (int32_t)vm_view(p->game, p->run)[at]; }

// What the game knows of both sticks and both triggers.
static bool knows(Player *p, int lx, int ly, int rx, int ry, int lt, int rt) {
    const int32_t want[] = {lx, ly, rx, ry, lt, rt};
    for (unsigned i = 0; i < 6; i++) if (world(p, STICKS + i) != want[i]) {
        SDL_Log("%u is %d and not %d", i, world(p, STICKS + i), want[i]);
        return false;
    }
    return true;
}

// Every event of SDL goes to the player, then it looks at its controller and plays a tick, as in a callback.
static bool turn(Player *p) {
    SDL_UpdateGamepads();
    SDL_Event event;
    while (SDL_PollEvent(&event)) assert(SDL_AppEvent(p, &event) == SDL_APP_CONTINUE);
    pads(p);
    return step(p);
}

static void send(Player *p, SDL_EventType type) {
    SDL_Event event = {.type = type};
    assert(SDL_AppEvent(p, &event) == SDL_APP_CONTINUE);
}

static SDL_JoystickID attach(SDL_Joystick **stick) {
    SDL_VirtualJoystickDesc desc;
    SDL_INIT_INTERFACE(&desc);
    desc.type = SDL_JOYSTICK_TYPE_GAMEPAD;
    desc.naxes = SDL_GAMEPAD_AXIS_COUNT;
    desc.nbuttons = SDL_GAMEPAD_BUTTON_COUNT;
    const SDL_JoystickID id = SDL_AttachVirtualJoystick(&desc);
    assert(id && (*stick = SDL_OpenJoystick(id)));
    for (int i = SDL_GAMEPAD_AXIS_LEFT_TRIGGER; i <= SDL_GAMEPAD_AXIS_RIGHT_TRIGGER; i++) assert(SDL_SetJoystickVirtualAxis(*stick, i, SDL_JOYSTICK_AXIS_MIN));
    return id;
}

#undef main
int main(void) {
    static unsigned char file[1 << 16];
    size_t bytes = fread(file, 1, sizeof file, stdin);
    Player *p = SDL_calloc(1, sizeof *p);
    assert(p && tape_open(&p->watch, file, bytes));
    SDL_SetMainReady();
    assert(SDL_Init(SDL_INIT_VIDEO | SDL_INIT_GAMEPAD));
    SDL_Joystick *stick;
    SDL_JoystickID id = attach(&stick);

    // A recording plays as it was, whatever somebody pushes meanwhile. Its last stick is still pushed when it ends.
    p->access = REPLAY;
    p->source = RECORDING;
    p->seed = p->watch.seed;
    assert(load_game(p) && restart(p));
    assert(SDL_SetJoystickVirtualAxis(stick, SDL_GAMEPAD_AXIS_RIGHTX, 32767));
    while (p->source == RECORDING) assert(turn(p));
    size_t size = 0;
    const uint32_t *data = tape_bytes(&p->capture, vm_view(p->game, p->run), &size);
    assert(data && size == bytes && !memcmp(data, file, bytes) && fwrite(data, 1, size, stdout) == size);
    assert(p->controller && knows(p, 0, 0, -50, 0, 0, 9));

    // Whoever takes over waits for a press, and then only their own sticks count.
    int calls = world(p, CALLS);
    assert(turn(p) && world(p, CALLS) == calls);
    tap(p, SESSION_PRIMARY);
    assert(turn(p) && world(p, CALLS) == calls + 1 && knows(p, 0, 0, 127, 0, 0, 0));
    assert(turn(p) && turn(p) && world(p, CALLS) == calls + 1);

    // Both sticks and both triggers at once, down counts up. The left stick and a pulled trigger still press keys.
    assert(SDL_SetJoystickVirtualAxis(stick, SDL_GAMEPAD_AXIS_LEFTX, -32768) && SDL_SetJoystickVirtualAxis(stick, SDL_GAMEPAD_AXIS_LEFTY, 16500) &&
           SDL_SetJoystickVirtualAxis(stick, SDL_GAMEPAD_AXIS_RIGHTX, 0) && SDL_SetJoystickVirtualAxis(stick, SDL_GAMEPAD_AXIS_RIGHTY, -32768) &&
           SDL_SetJoystickVirtualAxis(stick, SDL_GAMEPAD_AXIS_LEFT_TRIGGER, 32767) && SDL_SetJoystickVirtualAxis(stick, SDL_GAMEPAD_AXIS_RIGHT_TRIGGER, 200));
    assert(turn(p) && knows(p, -127, 64, 0, -127, 127, 64) && (p->out[KEYS] & SESSION_LEFT) && (p->out[KEYS] & SESSION_DOWN));

    // Another run begins at rest and hears of the sticks with its first press. A direction would be one, so the left stick rests.
    assert(SDL_SetJoystickVirtualAxis(stick, SDL_GAMEPAD_AXIS_LEFTX, 0) && SDL_SetJoystickVirtualAxis(stick, SDL_GAMEPAD_AXIS_LEFTY, 0) && turn(p));
    p->access = SEEDED; // A run with the access of a replay never waits.
    assert(restart(p) && knows(p, 0, 0, 0, 0, 0, 0));
    assert(turn(p) && !p->capture.length);
    tap(p, SESSION_PRIMARY);
    assert(turn(p) && p->capture.length == 1 && p->capture.used == 6 && world(p, CALLS) == 1 && knows(p, 0, 0, 0, -127, 127, 64));

    // While another window has the focus every stick rests, even in a run that goes on. Afterwards they count again.
    send(p, SDL_EVENT_WINDOW_FOCUS_LOST);
    tap(p, SESSION_PRIMARY);
    p->out[HELD] = vm_view(p->game, p->output)[HELD] = 0;
    assert(turn(p) && knows(p, 0, 0, 0, 0, 0, 0));
    send(p, SDL_EVENT_WINDOW_FOCUS_GAINED);
    assert(turn(p) && knows(p, 0, 0, 0, -127, 127, 64));

    // A controller that is gone rests, and the next one counts.
    SDL_CloseJoystick(stick);
    assert(SDL_DetachVirtualJoystick(id));
    assert(turn(p) && !p->controller && knows(p, 0, 0, 0, 0, 0, 0));
    attach(&stick);
    assert(SDL_SetJoystickVirtualAxis(stick, SDL_GAMEPAD_AXIS_RIGHTY, 32767));
    assert(turn(p) && p->controller && knows(p, 0, 0, 0, 127, 0, 0));
    SDL_CloseJoystick(stick);
    SDL_AppQuit(p, SDL_APP_SUCCESS);
    SDL_Quit();
    return 0;
}
