// The keys of a keyboard in a word of their own through the real portable player, with its clock stopped so that each key has a known
// tick. It first plays the gesture of tools/checks/src/keyboard.blood, which has to leave the very recording of a script.
#define SDL_MAIN_HANDLED 1
#include <SDL3/SDL.h>
static unsigned saves;
// No dialog may open. The dummy driver would hand it to another program.
#define SDL_ShowSimpleMessageBox(kind, title, text, window) ((void)(title), (void)(text), saves += (kind) == SDL_MESSAGEBOX_INFORMATION, true)
#include "../../platform/export/session.c"
#include <assert.h>

enum { TICK = 0, DOWN_KEYS = 4, CALLS = 2, SECOND = 6, KEY_A = 1, KEY_B = 2, KEY_C = 4, KEY_D = 8, SHIFT = 1 << 29 };

static void send(Player *p, SDL_Scancode code, SDL_Keymod mod, bool down, bool repeat) {
    SDL_Event event = {.key = {.type = down ? SDL_EVENT_KEY_DOWN : SDL_EVENT_KEY_UP, .scancode = code, .mod = mod, .down = down, .repeat = repeat}};
    assert(SDL_AppEvent(p, &event) == SDL_APP_CONTINUE);
}
#define PRESS(name) send(p, SDL_SCANCODE_##name, 0, true, false)
#define LIFT(name) send(p, SDL_SCANCODE_##name, 0, false, false)

// Plays a tick and says whether the world now knows exactly these keys in its two words.
static bool next(Player *p, uint32_t keys, uint32_t apart) {
    if (!step(p)) {
        fprintf(stderr, "%s\n", p->error);
        exit(1);
    }
    const uint32_t *w = vm_view(p->game, p->run);
    if (p->out[KEYS] == keys && w[DOWN_KEYS] == apart) return true;
    fprintf(stderr, "tick %u has %u and %u, not %u and %u\n", w[TICK], p->out[KEYS], w[DOWN_KEYS], keys, apart);
    return false;
}
static uint32_t world(Player *p, unsigned at) { return vm_view(p->game, p->run)[at]; }

static void begin(Player *p) {
    p->access = SEEDED;
    p->source = PLAYER;
    p->seed = 7;
    p->fixed_seed = true;
    assert(restart(p));
}

#undef main
int main(void) {
    static unsigned char file[1 << 16];
    const size_t bytes = fread(file, 1, sizeof file, stdin);
    Player *p = SDL_calloc(1, sizeof *p);
    assert(p);
    SDL_SetMainReady();
    assert(SDL_Init(SDL_INIT_VIDEO));
    SDL_strlcpy(p->folder, "./", sizeof p->folder);
    assert(load_game(p));
    begin(p);

    // A key starts the run. A second press lifts that key alone, and a quick tap is down for one tick.
    assert(next(p, 0, 0) && !world(p, TICK));
    PRESS(A);
    assert(next(p, 0, KEY_A) && world(p, TICK) == 1);
    PRESS(B);
    PRESS(SPACE);
    assert(next(p, 1, KEY_A | KEY_B) && next(p, 1, KEY_A | KEY_B));
    LIFT(A);
    PRESS(A);
    assert(next(p, 1, KEY_B));
    LIFT(SPACE);
    assert(next(p, 0, KEY_A | KEY_B) && next(p, 0, KEY_A | KEY_B));
    send(p, SDL_SCANCODE_LSHIFT, SDL_KMOD_LSHIFT, true, false);
    LIFT(LSHIFT);
    assert(next(p, 0, KEY_A | KEY_B | SHIFT) && next(p, 0, KEY_A | KEY_B));
    LIFT(A);
    LIFT(B);
    assert(next(p, 0, 0) && next(p, 0, 0) && next(p, 0, 0));
    PRESS(C);
    assert(next(p, 0, KEY_C) && next(p, 0, KEY_C));
    size_t size = 0;
    const uint32_t *data = tape_bytes(&p->capture, vm_view(p->game, p->run), &size);
    assert(data && size == bytes && !memcmp(data, file, bytes) && fwrite(data, 1, size, stdout) == size);

    // A controller and both buttons of a mouse beside the keyboard. A tap on a bit that the controller holds lifts nothing here.
    p->pad = 1;
    tap(p, 1);
    assert(next(p, 1, KEY_C));
    tap(p, 1 | SESSION_SECONDARY);
    send(p, SDL_SCANCODE_C, 0, true, true);
    uint32_t calls = world(p, CALLS);
    assert(next(p, SESSION_SECONDARY, KEY_C) && world(p, SECOND) == 1 && world(p, CALLS) == calls);
    p->pad = 0;
    assert(next(p, 1, KEY_C) && next(p, 0, KEY_C)); // The tap comes back behind its gap, as always.

    // A Shift whose release got lost goes up with the next key.
    send(p, SDL_SCANCODE_LSHIFT, SDL_KMOD_LSHIFT, true, false);
    assert(next(p, 0, KEY_C | SHIFT));
    PRESS(D);
    assert(next(p, 0, KEY_C | KEY_D));
    LIFT(D);
    assert(next(p, 0, KEY_C));

    // Another window takes the releases with it. The run waits, and the first tick that counts hears of them.
    SDL_Event away = {.type = SDL_EVENT_WINDOW_FOCUS_LOST}, back = {.type = SDL_EVENT_WINDOW_FOCUS_GAINED};
    assert(SDL_AppEvent(p, &away) == SDL_APP_CONTINUE);
    const uint32_t before = world(p, TICK);
    assert(next(p, 0, KEY_C) && next(p, 0, KEY_C));
    send(p, SDL_SCANCODE_C, 0, true, true);
    assert(next(p, 0, KEY_C) && world(p, TICK) == before);
    assert(SDL_AppEvent(p, &back) == SDL_APP_CONTINUE);
    PRESS(SPACE);
    assert(next(p, 1, 0) && world(p, TICK) == before + 1);
    LIFT(SPACE);
    // The very key that was down before the pause goes on too.
    PRESS(C);
    assert(next(p, 0, KEY_C));
    assert(SDL_AppEvent(p, &away) == SDL_APP_CONTINUE && SDL_AppEvent(p, &back) == SDL_APP_CONTINUE);
    assert(next(p, 0, KEY_C) && world(p, TICK) == before + 2);
    PRESS(C);
    assert(next(p, 0, KEY_C) && world(p, TICK) == before + 3);

    // The next run needs a new press, which also reaches it.
    tap(p, 2);
    assert(next(p, 2, KEY_C));
    for (int i = 0; i < 40; i++) assert(next(p, 0, KEY_C));
    PRESS(D);
    assert(step(p) && world(p, TICK) == 0 && world(p, DOWN_KEYS) == 0);
    assert(next(p, 0, KEY_C | KEY_D) && world(p, TICK) == 1 && world(p, CALLS) == 1);
    LIFT(C);
    LIFT(D);

    // A recording plays as it was whatever somebody holds. A key of the keyboard takes over, and then only their own keys count.
    assert(tape_open(&p->watch, file, bytes));
    p->access = REPLAY;
    p->source = RECORDING;
    p->seed = p->watch.seed;
    assert(restart(p) && next(p, 0, KEY_A) && next(p, 1, KEY_A | KEY_B));
    PRESS(D);
    assert(p->source == PLAYER && next(p, 0, KEY_D) && next(p, 0, KEY_D));
    LIFT(D);
    // A key that the recording held too is lifted first, so that the rules see a press.
    p->source = RECORDING;
    assert(tape_open(&p->watch, file, bytes) && restart(p) && next(p, 0, KEY_A));
    PRESS(A);
    assert(p->source == PLAYER && next(p, 0, 0) && next(p, 0, KEY_A));
    LIFT(A);
    assert(next(p, 0, 0));

    // V plays here. A paste does not, and only the shortcut of the platform saves. Neither takes over a replay.
    PRESS(V);
    assert(next(p, 0, 1 << 21) && !saves);
    LIFT(V);
    assert(next(p, 0, 0));
    send(p, SDL_SCANCODE_V, SDL_KMOD_LCTRL, true, false);
    LIFT(V);
    assert(next(p, 0, 0) && !saves);
    p->source = RECORDING;
    send(p, SDL_SCANCODE_D, SDL_KMOD_LCTRL, true, false);
    send(p, SDL_SCANCODE_LSHIFT, SDL_KMOD_LSHIFT, true, false);
    assert(p->source == RECORDING && !p->down[SDL_SCANCODE_D] && !p->down[SDL_SCANCODE_LSHIFT]);
    p->source = PLAYER;
    SDL_AppQuit(p, SDL_APP_SUCCESS);
    SDL_Quit();
    return 0;
}
