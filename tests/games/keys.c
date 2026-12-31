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
    // Each variant starts in a fresh directory. On macOS SDL_GetPrefPath uses Application Support even with a private HOME.
    SDL_strlcpy(p->folder, "./", sizeof p->folder);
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
#ifdef SESSION_SHIFT
    // The bits are one or two, and a second side on one bit never lets go of it.
    const uint32_t left = bindings[SDL_SCANCODE_LSHIFT], right = bindings[SDL_SCANCODE_RSHIFT];
    key(p, LEFT_SHIFT, SDL_KMOD_LSHIFT, true, false);
    assert(next(p) == left);
    key(p, LEFT_SHIFT, SDL_KMOD_LSHIFT, true, true);
    key(p, RIGHT_SHIFT, SDL_KMOD_SHIFT, true, false);
    assert(next(p) == (left | right));
    key(p, LEFT_SHIFT, SDL_KMOD_RSHIFT, false, false);
    assert(next(p) == right);
    key(p, SPACE, SDL_KMOD_RSHIFT, true, false);
    assert(next(p) == (right | SESSION_PRIMARY));
    key(p, SPACE, SDL_KMOD_RSHIFT, false, false);
    key(p, RIGHT_SHIFT, 0, false, false);
    assert(next(p) == 0);
    key(p, LEFT_SHIFT, SDL_KMOD_LSHIFT, true, false);
    key(p, LEFT_SHIFT, 0, false, false);
    assert(next(p) == left && next(p) == 0);
    // A release got lost. Another key shows it, even one that the game does not bind, and so does the mouse.
    key(p, LEFT_SHIFT, SDL_KMOD_LSHIFT, true, false);
    assert(next(p) == left);
    key(p, S, 0, true, false);
    key(p, S, 0, false, false);
    assert(next(p) == 0);
    key(p, LEFT_SHIFT, SDL_KMOD_LSHIFT, true, false);
    key(p, RIGHT_SHIFT, SDL_KMOD_SHIFT, true, false);
    assert(next(p) == (left | right));
    SDL_Event mouse = {.motion = {.type = SDL_EVENT_MOUSE_MOTION}};
    SDL_SetModState(SDL_KMOD_LSHIFT);
    assert(SDL_AppEvent(p, &mouse) == SDL_APP_CONTINUE && p->down[SDL_SCANCODE_LSHIFT] && !p->down[SDL_SCANCODE_RSHIFT]);
    SDL_SetModState(SDL_KMOD_NONE);
    assert(SDL_AppEvent(p, &mouse) == SDL_APP_CONTINUE);
    assert(next(p) == 0);
    // Another window takes the release with it. A repeat afterwards is no press, so the game still waits and records nothing.
    key(p, LEFT_SHIFT, SDL_KMOD_LSHIFT, true, false);
    assert(next(p) == left);
    SDL_Event away = {.type = SDL_EVENT_WINDOW_FOCUS_LOST};
    assert(SDL_AppEvent(p, &away) == SDL_APP_CONTINUE);
    key(p, LEFT_SHIFT, SDL_KMOD_LSHIFT, true, true);
    assert(!p->down[SDL_SCANCODE_LSHIFT] && next(p) == 0);
    // In a shortcut Shift is no press, and what stays down behind it is none either.
    const SDL_Keymod others[] = {SDL_KMOD_LCTRL, SDL_KMOD_LALT, SDL_KMOD_LGUI};
    for (int i = 0; i < 3; i++) {
        key(p, LEFT_SHIFT, SDL_KMOD_LSHIFT | others[i], true, false);
        assert(!p->down[SDL_SCANCODE_LSHIFT] && next(p) == 0);
        key(p, LEFT_SHIFT, others[i], false, false);
    }
    // Shift leaves a replay running.
    p->source = RECORDING;
    key(p, LEFT_SHIFT, SDL_KMOD_LSHIFT, true, false);
    key(p, LEFT_SHIFT, 0, false, false);
    assert(p->source == RECORDING);
    p->source = PLAYER;
#endif
#if defined(SESSION_SHIFT) || defined(SESSION_SAVER)
    // A paste neither plays nor saves.
    key(p, V, SDL_KMOD_LCTRL, true, false);
    key(p, V, 0, false, false);
    assert(!p->down[SDL_SCANCODE_V] && !saves && next(p) == 0);
#endif
#ifdef SESSION_SAVER
    // V plays, and its release counts in any company.
    key(p, V, 0, true, false);
    assert(next(p) == bindings[SDL_SCANCODE_V] && !saves);
    key(p, V, SDL_KMOD_LCTRL, false, false);
    assert(next(p) == 0);
    // Only Ctrl+S, or Command-S, saves. With more keys it is another shortcut.
    const SDL_Keymod wrong[] = {SDL_KMOD_LALT, SHORTCUT | SDL_KMOD_LALT, SHORTCUT | SDL_KMOD_LSHIFT, SHORTCUT == SDL_KMOD_CTRL ? SDL_KMOD_GUI : SDL_KMOD_CTRL};
    for (int i = 0; i < 4; i++) {
        key(p, S, wrong[i], true, false);
        key(p, S, 0, false, false);
    }
    assert(!saves);
    p->source = RECORDING;
    key(p, V, 0, true, false);
    assert(p->source == PLAYER);
    key(p, V, 0, false, false);
    p->until_end = true;
    key(p, S, SDL_KMOD_LCTRL & SHORTCUT ? SDL_KMOD_LCTRL : SDL_KMOD_LGUI, true, false);
    assert(!saves);
    p->until_end = false;
#endif
    // The dialog takes the keyboard, so nothing stays down that was held when it opened.
    key(p, SPACE, 0, true, false);
    assert(next(p) == SESSION_PRIMARY);
#ifdef SESSION_SAVER
    key(p, S, SDL_KMOD_LCTRL & SHORTCUT ? SDL_KMOD_LCTRL : SDL_KMOD_LGUI, true, false);
#else
    key(p, V, 0, true, false);
#endif
#if defined(SESSION_SHIFT) || defined(SESSION_SAVER)
    assert(!p->down[SDL_SCANCODE_SPACE] && next(p) == 0);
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
