// The mouse that leaves the picture, through the real portable player with its clock stopped so that each event has a known tick. It
// first plays the gesture of tools/checks/src/hover.blood, which has to leave the very recording of a script.
#define SDL_MAIN_HANDLED 1
#ifndef PLAYER_SOURCE // the check also plays copies that lack one safeguard each
#define PLAYER_SOURCE "../../platform/export/session.c"
#endif
#include PLAYER_SOURCE
#include <assert.h>

enum { TICK = 0, HOVER = 4, MARKS, MISSES, CLICKS, PRIMARY = 1, CAME = 2, AWAY = 4, SECOND = 16 };

// The window shows two pixels for one of the stage and has bars of 60 pixels above and below.
static float across(int x) { return (float)(2 * x + 1); }
static float down(int y) { return (float)(60 + 2 * y + 1); }

static void give(Player *p, SDL_Event event) { assert(SDL_AppEvent(p, &event) == SDL_APP_CONTINUE); }
static void move(Player *p, int x, int y) { give(p, (SDL_Event){.motion = {.type = SDL_EVENT_MOUSE_MOTION, .x = across(x), .y = down(y)}}); }
static void button(Player *p, int x, int y, int which, bool press) {
    give(p, (SDL_Event){.button = {.type = press ? SDL_EVENT_MOUSE_BUTTON_DOWN : SDL_EVENT_MOUSE_BUTTON_UP, .button = (Uint8)which, .down = press, .x = across(x), .y = down(y)}});
}
static void window(Player *p, Uint32 type) { give(p, (SDL_Event){.window = {.type = type}}); }
static void finger(Player *p, Uint32 type, int x, int y) {
    give(p, (SDL_Event){.tfinger = {.type = type, .touchID = 1, .fingerID = 1, .x = across(x) / 640, .y = down(y) / 480}});
}
static void key(Player *p, SDL_Scancode code, bool press) { give(p, (SDL_Event){.key = {.type = press ? SDL_EVENT_KEY_DOWN : SDL_EVENT_KEY_UP, .scancode = code, .down = press}}); }

static uint32_t world(Player *p, unsigned at) { return vm_view(p->game, p->run)[at]; }

// Plays a tick with exactly these keys at this place.
static void tick_at(Player *p, int line, uint32_t keys, uint32_t x, uint32_t y) {
    if (!step(p)) fprintf(stderr, "%s\n", p->error), exit(1);
    if (p->out[KEYS] == keys && p->x == x && p->y == y) return;
    fprintf(stderr, "line %d: %u at %u,%u and not %u at %u,%u\n", line, p->out[KEYS], p->x, p->y, keys, x, y);
    exit(1);
}
#define NEXT(keys, x, y) tick_at(p, __LINE__, keys, x, y)
#define TAP_E() (key(p, SDL_SCANCODE_E, true), key(p, SDL_SCANCODE_E, false))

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
    assert(load_game(p) && (p->window = SDL_CreateWindow("", 640, 480, 0)));
    begin(p);
#ifdef TAPE_SCREEN
    // Another run begins at 0,0, and nothing came there. The press that asks for it counts.
    move(p, 50, 50);
    key(p, SDL_SCANCODE_X, true);
    key(p, SDL_SCANCODE_X, false);
    NEXT(CAME | 8, 50, 50);
    for (int i = 0; i < 40; i++) NEXT(0, 50, 50);
    move(p, 60, 50);
    key(p, SDL_SCANCODE_SPACE, true);
    assert(step(p) && !world(p, TICK));
    NEXT(PRIMARY | AWAY, 0, 0);
    assert(world(p, TICK) == 1 && world(p, CLICKS) == 1);
    fwrite(file, 1, bytes, stdout);
    exit(0);
#endif

    // Without a mouse nothing is under it, and that alone starts no run.
    NEXT(AWAY, 0, 0);
    NEXT(AWAY, 0, 0);
    assert(!world(p, TICK));
    TAP_E();
    NEXT(AWAY, 0, 0);
    assert(world(p, TICK) == 1 && world(p, MISSES) == 1);
    NEXT(AWAY, 0, 0);
    move(p, 0, 0); // where the player counts from, but now the mouse is there
    NEXT(CAME, 0, 0);
    TAP_E();
    NEXT(0, 0, 0);
    assert(world(p, MARKS) == 1);
    move(p, 100, 50);
    NEXT(CAME, 100, 50);
    move(p, 100, -20); // a bar
    NEXT(AWAY, 100, 50);
    TAP_E();
    NEXT(AWAY, 100, 50);
    assert(world(p, MARKS) == 1 && world(p, MISSES) == 2);
    move(p, 100, 50); // the very same pixel
    NEXT(CAME, 100, 50);
    TAP_E();
    NEXT(0, 100, 50);
    assert(world(p, MARKS) == 2);
    // A whole click and the way out between two ticks.
    button(p, 100, 50, SDL_BUTTON_LEFT, true);
    button(p, 100, 50, SDL_BUTTON_LEFT, false);
    window(p, SDL_EVENT_WINDOW_MOUSE_LEAVE);
    NEXT(PRIMARY | CAME | AWAY, 100, 50);
    NEXT(AWAY, 100, 50);
    assert(world(p, CLICKS) == 1 && !world(p, HOVER));
    // A held button aims from outside. It lets go there.
    button(p, 100, 50, SDL_BUTTON_LEFT, true);
    NEXT(PRIMARY | CAME, 100, 50);
    move(p, 100, -20);
    NEXT(PRIMARY | CAME, 100, 0);
    NEXT(PRIMARY, 100, 0);
    button(p, 100, -20, SDL_BUTTON_LEFT, false);
    NEXT(AWAY, 100, 0);
    for (int i = 0; i < 3; i++) NEXT(AWAY, 100, 0);
    size_t size = 0;
    const uint32_t *data = tape_bytes(&p->capture, vm_view(p->game, p->run), &size);
    assert(data && fwrite(data, 1, size, stdout) == size);
    if (size != bytes || memcmp(data, file, bytes)) fprintf(stderr, "another recording than the script\n"), exit(1);

    // The same out of the window under a held button, and the other button, which aims at nothing outside.
    move(p, 20, 20);
    button(p, 20, 20, SDL_BUTTON_LEFT, true);
    NEXT(PRIMARY | CAME, 20, 20);
    window(p, SDL_EVENT_WINDOW_MOUSE_LEAVE);
    NEXT(PRIMARY, 20, 20);
    button(p, 25, -20, SDL_BUTTON_LEFT, false); // where no movement was heard of, so the last place stays
    NEXT(AWAY, 20, 20);
    move(p, 20, 20);
    NEXT(CAME, 20, 20);
    window(p, SDL_EVENT_WINDOW_PIXEL_SIZE_CHANGED); // another pixel lies under a mouse at rest
    NEXT(AWAY, 20, 20);
    move(p, 30, 30);
    button(p, 30, 30, SDL_BUTTON_RIGHT, true);
    NEXT(SECOND | CAME, 30, 30);
    move(p, 30, -20);
    NEXT(AWAY, 30, 30);

    // Keys stay down when the mouse leaves. Another window takes the keys and not the mouse, and leaving goes on with nothing.
    move(p, 30, 30);
    key(p, SDL_SCANCODE_SPACE, true);
    key(p, SDL_SCANCODE_E, true);
    NEXT(PRIMARY | CAME, 30, 30);
    window(p, SDL_EVENT_WINDOW_MOUSE_LEAVE);
    NEXT(PRIMARY | AWAY, 30, 30);
    assert(world(p, 9) == 4);
    move(p, 30, 30);
    NEXT(PRIMARY | CAME, 30, 30);
    window(p, SDL_EVENT_WINDOW_FOCUS_LOST);
    const uint32_t before = world(p, TICK);
    NEXT(0, 30, 30);
    window(p, SDL_EVENT_WINDOW_MOUSE_LEAVE);
    NEXT(AWAY, 30, 30);
    move(p, 30, 30);
    NEXT(CAME, 30, 30);
    assert(world(p, TICK) == before);
    key(p, SDL_SCANCODE_SPACE, true);
    NEXT(PRIMARY, 30, 30);
    key(p, SDL_SCANCODE_SPACE, false);
    assert(world(p, TICK) == before + 1 && world(p, HOVER));
    NEXT(0, 30, 30);

    // A finger is a mouse while it is down and points nowhere afterwards. A keyboard alone then finds nothing.
    finger(p, SDL_EVENT_FINGER_DOWN, 60, 60);
    NEXT(PRIMARY | CAME, 60, 60);
    finger(p, SDL_EVENT_FINGER_MOTION, 70, 60);
    NEXT(PRIMARY | CAME, 70, 60);
    finger(p, SDL_EVENT_FINGER_UP, 70, 60);
    NEXT(AWAY, 70, 60);
    finger(p, SDL_EVENT_FINGER_DOWN, 80, 60);
    finger(p, SDL_EVENT_FINGER_UP, 80, 60);
    NEXT(PRIMARY | CAME | AWAY, 80, 60);
    const uint32_t missed = world(p, MISSES);
    TAP_E();
    NEXT(AWAY, 80, 60);
    assert(world(p, MISSES) == missed + 1);

    // The next run goes on with the mouse where it is.
    move(p, 90, 90);
    key(p, SDL_SCANCODE_X, true);
    key(p, SDL_SCANCODE_X, false);
    NEXT(CAME | 8, 90, 90);
    for (int i = 0; i < 80; i++) move(p, 90, i & 1 ? 90 : -20), NEXT(i & 1 ? CAME : AWAY, 90, 90);
    assert(world(p, TICK) > 1);
    window(p, SDL_EVENT_WINDOW_MOUSE_LEAVE);
    button(p, 90, 90, SDL_BUTTON_LEFT, true);
    assert(step(p) && !world(p, TICK));
    button(p, 90, 90, SDL_BUTTON_LEFT, false);
    NEXT(PRIMARY | CAME, 90, 90);
    NEXT(0, 90, 90);

    // A player that begins with a recording hears of no mouse until somebody takes over, and then with its next event.
    p->pointed = false;
    assert(tape_open(&p->watch, file, bytes));
    p->access = REPLAY;
    p->source = RECORDING;
    p->seed = p->watch.seed;
    assert(restart(p));
    for (int i = 0; i < 5; i++) move(p, i, 90), assert(step(p));
    assert(world(p, HOVER));
    key(p, SDL_SCANCODE_E, true);
    NEXT(AWAY, 90, 90);
    assert(!world(p, HOVER));
    move(p, 90, 90);
    NEXT(CAME, 90, 90);
    SDL_DestroyWindow(p->window);
    p->window = NULL;
    SDL_AppQuit(p, SDL_APP_SUCCESS);
    SDL_Quit();
    return 0;
}
