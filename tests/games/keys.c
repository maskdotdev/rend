// The real SDL player with its clock stopped, so each key has a known tick. Built by tools/checks/src/keys.blood.
#define SDL_MAIN_HANDLED 1
#include <SDL3/SDL.h>
static unsigned saves;
// No dialog may open. The dummy driver would hand it to another program.
#define SDL_ShowSimpleMessageBox(kind, title, text, window) ((void)(title), (void)(text), saves += (kind) == SDL_MESSAGEBOX_INFORMATION, true)
#include "../../platform/export/session.c"
#include <assert.h>

static void key(Player *p, SDL_Scancode code, SDL_Keycode letter, SDL_Keymod mod, bool down, bool repeat) {
    SDL_Event event = {.key = {.type = down ? SDL_EVENT_KEY_DOWN : SDL_EVENT_KEY_UP, .scancode = code, .key = letter, .mod = mod,
                               .down = down, .repeat = repeat}};
    assert(SDL_AppEvent(p, &event) == SDL_APP_CONTINUE);
}

#ifdef TAPE_MESSAGE_WORDS
static void nobody(void *state, const uint32_t *words, uint32_t count) { (void)state, (void)words, (void)count; }
#endif

static uint32_t next(Player *p) {
    if (!step(p)) {
        fprintf(stderr, "%s\n", p->error);
        exit(1);
    }
    return p->out[KEYS];
}

#define SPACE SDL_SCANCODE_SPACE, SDLK_SPACE
#define V SDL_SCANCODE_V, SDLK_V
#define S SDL_SCANCODE_S, SDLK_S
#define LEFT_SHIFT SDL_SCANCODE_LSHIFT, SDLK_LSHIFT
#define RIGHT_SHIFT SDL_SCANCODE_RSHIFT, SDLK_RSHIFT

#undef main
int main(void) {
    Player *p = SDL_calloc(1, sizeof *p);
    assert(p);
    SDL_SetMainReady();
    assert(SDL_Init(SDL_INIT_VIDEO));
    p->access = SEEDED;
    p->source = PLAYER;
    p->seed = 7;
    p->fixed_seed = true;
    assert(load_game(p) && restart(p));
#ifdef TAPE_MESSAGE_WORDS
    rend_on_send(p, nobody);
#endif

    key(p, SPACE, 0, true, false);
    assert(next(p) == SESSION_PRIMARY);
    key(p, SPACE, 0, false, false);
    assert(next(p) == 0);
#ifdef SESSION_SAVER
    key(p, LEFT_SHIFT, SDL_KMOD_LSHIFT, true, false);
    assert(next(p) == 1);
    key(p, LEFT_SHIFT, SDL_KMOD_LSHIFT, true, true);
    key(p, RIGHT_SHIFT, SDL_KMOD_SHIFT, true, false);
    assert(next(p) == 3);
    key(p, LEFT_SHIFT, SDL_KMOD_RSHIFT, false, false);
    assert(next(p) == 2);
    key(p, SPACE, SDL_KMOD_RSHIFT, true, false);
    assert(next(p) == 10);
    key(p, SPACE, SDL_KMOD_RSHIFT, false, false);
    key(p, RIGHT_SHIFT, 0, false, false);
    assert(next(p) == 0);
    key(p, LEFT_SHIFT, SDL_KMOD_LSHIFT, true, false);
    key(p, LEFT_SHIFT, 0, false, false);
    assert(next(p) == 1 && next(p) == 0);
    // Another window takes the release with it. A repeat afterwards is no press, so the game still waits and records nothing.
    key(p, LEFT_SHIFT, SDL_KMOD_LSHIFT, true, false);
    assert(next(p) == 1);
    SDL_Event away = {.type = SDL_EVENT_WINDOW_FOCUS_LOST};
    assert(SDL_AppEvent(p, &away) == SDL_APP_CONTINUE);
    key(p, LEFT_SHIFT, SDL_KMOD_LSHIFT, true, true);
    assert(!p->down[SDL_SCANCODE_LSHIFT] && next(p) == 0);
    // A paste and other shortcuts are no press, and Ctrl+S, or Command-S, saves.
    key(p, V, SDL_KMOD_LCTRL, true, false);
    key(p, V, 0, false, false);
    key(p, S, SDL_KMOD_LALT, true, false);
    assert(!p->down[SDL_SCANCODE_V] && !saves);
    key(p, LEFT_SHIFT, SDL_KMOD_LSHIFT, true, false);
    key(p, V, SDL_KMOD_LSHIFT, true, false);
    assert(next(p) == 5 && !saves);
    key(p, V, SDL_KMOD_LSHIFT, false, false);
    key(p, LEFT_SHIFT, 0, false, false);
    assert(next(p) == 0);
    key(p, S, SHORTCUT, true, false);
    // Shift leaves a replay running.
    p->source = RECORDING;
    key(p, LEFT_SHIFT, SDL_KMOD_LSHIFT, true, false);
    key(p, LEFT_SHIFT, 0, false, false);
    assert(p->source == RECORDING);
    key(p, V, 0, true, false);
    assert(p->source == PLAYER);
#else
    key(p, LEFT_SHIFT, SDL_KMOD_LSHIFT, true, false);
    assert(p->down[SDL_SCANCODE_LSHIFT]);
    key(p, V, 0, true, false);
#endif
    assert(saves == 1);
    int count = 0;
    char **files = SDL_GlobDirectory(p->folder, "run-*", 0, &count);
    assert(files && count == 1);
    char path[REND_PATH];
    SDL_snprintf(path, sizeof path, "%s%s", p->folder, files[0]);
    size_t bytes = 0;
    void *data = SDL_LoadFile(path, &bytes);
    assert(data && fwrite(data, 1, bytes, stdout) == bytes);
    return 0;
}
