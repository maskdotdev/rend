// Run the actual portable player with a delayed link. A title with no
// eligible clears must be shown before the clock can consume input.
#define SDL_MAIN_NOIMPL
#include <assert.h>
#include "quads.h"

static bool hold, refuse;
static unsigned swaps;
static bool waiting(Quads *q) {
    if (hold && !quads_first(q)) return true;
    return quads_waiting(q);
}
static bool swap(SDL_Window *window) {
    swaps++;
    return SDL_GL_SwapWindow(window);
}

#define quads_waiting waiting
#define quads_first(q) (!refuse && quads_first(q))
#define SDL_GL_SwapWindow swap
#define SDL_CreateWindow(name,w,h,flags) SDL_CreateWindow(name,w,h,(flags) | SDL_WINDOW_HIDDEN)
#include "session.c"
#undef main

bool game_compiled(const Game *game) { (void)game; return true; }

int main(int argc, char **argv) {
    refuse = argc > 1;
    hold = true;
    void *state = NULL;
    char *args[] = {argv[0], "--seed", "2", NULL};
    assert(SDL_AppInit(&state, 3, args) == SDL_APP_CONTINUE);
    Player *p = state;
    assert(swaps == (refuse ? 0u : 1u));
    SDL_Event event = {.key={.type=SDL_EVENT_KEY_DOWN, .scancode=SDL_SCANCODE_SPACE, .down=true}};
    assert(SDL_AppEvent(p, &event) == SDL_APP_CONTINUE);
    event.type = SDL_EVENT_KEY_UP;
    event.key.down = false;
    assert(SDL_AppEvent(p, &event) == SDL_APP_CONTINUE);
    assert(SDL_AppIterate(p) == SDL_APP_CONTINUE);
    SDL_Delay(24);
    assert(SDL_AppIterate(p) == SDL_APP_CONTINUE);
    assert(swaps == (refuse ? 0u : 1u));
    assert(refuse ? p->capture.length == 0 : p->capture.length > 0);
    hold = false;
    const Uint64 begin = SDL_GetTicksNS();
    while (!swaps || !p->capture.length) {
        assert(SDL_GetTicksNS() - begin < 10000000000ull);
        assert(SDL_AppIterate(p) == SDL_APP_CONTINUE);
    }
    uint32_t keys, x, y;
    assert(tape_next(&p->capture, &keys, &x, &y) && keys == 1);
    size_t size = 0;
    const uint32_t *bytes = tape_bytes(&p->capture, vm_view(p->game, p->run), &size);
    assert(bytes && size && fwrite(bytes, 1, size, stdout) == size);
    SDL_AppQuit(p, SDL_APP_SUCCESS);
    SDL_Quit();
    return 0;
}
